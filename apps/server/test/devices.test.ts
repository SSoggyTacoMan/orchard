import test from 'node:test';
import assert from 'node:assert/strict';
import { Logger } from '@nestjs/common';
import {
  DeviceNotOfferedError,
  deviceClasses,
  deviceRoom,
  deviceShortfallMessage,
  nodeAccepts,
  swapDeviceTolerations,
  deviceResourcesPatch,
  deviceRuntimeClassName,
  deviceRuntimeClassPatch,
  isDeviceResource,
  liveDeviceQuantities,
  parseDeviceClasses,
  sameDevices,
  storedDevices,
  validateDeviceRequest,
  withDevices
} from '../src/kubernetes/devices';
import { appResourcesPatch, applySizingTo, hasLimits } from '../src/kubernetes/resource-spec';
import { blueGreenBlocker, buildGreenDeployment } from '../src/kubernetes/rollout-strategy';
import { DeploymentsService } from '../src/projects/deployments.service';
import { WorkloadConsumer } from '../src/engine/consumers/workload.consumer';
import { DeploymentsController } from '../src/projects/projects.controller';
import { K8sWorkloadService } from '../src/kubernetes/k8s-workload.service';
import { homeRegistry } from './support/home-registry';

const parseWarnings: string[] = [];
const classes = parseDeviceClasses(
  JSON.stringify([
    { resource: 'nvidia.com/gpu', label: 'NVIDIA GPU', runtimeClassName: 'nvidia', max: 2 },
    { resource: 'squat.ai/dri' },
    { resource: 'nvidia.com/gpu', label: 'duplicate' },
    { resource: 'cpu' },
    { resource: 'kubernetes.io/fake' },
    { resource: 'example.com/x', runtimeClassName: 'Not Valid', max: 999 },
    { resource: 'example.com/y', max: 999 },
    'nvidia.com/gpu'
  ]),
  (message) => parseWarnings.push(message)
);

test('only domain-prefixed resources outside kubernetes.io count as devices', () => {
  assert.equal(isDeviceResource('nvidia.com/gpu'), true);
  assert.equal(isDeviceResource('gpu.intel.com/i915'), true);
  assert.equal(isDeviceResource('cpu'), false);
  assert.equal(isDeviceResource('memory'), false);
  assert.equal(isDeviceResource('hugepages-2Mi'), false);
  assert.equal(isDeviceResource('kubernetes.io/batteries'), false);
  assert.equal(isDeviceResource('node.kubernetes.io/x'), false);
});

test('device classes parse leniently and drop what Kubernetes would refuse', () => {
  assert.deepEqual(classes, [
    { resource: 'nvidia.com/gpu', label: 'NVIDIA GPU', max: 2, runtimeClassName: 'nvidia' },
    { resource: 'squat.ai/dri', label: 'squat.ai/dri', max: 1 },
    { resource: 'example.com/y', label: 'example.com/y', max: 16 }
  ]);
  assert.deepEqual(parseDeviceClasses(undefined), []);
  assert.deepEqual(
    parseDeviceClasses('not json', () => undefined),
    []
  );
  assert.deepEqual(
    parseDeviceClasses('{"resource":"nvidia.com/gpu"}', () => undefined),
    []
  );
});

test('every dropped device class is reported by name', () => {
  assert.equal(parseWarnings.length, 6);
  assert.match(parseWarnings[0], /"label":"duplicate".*listed twice/);
  assert.match(parseWarnings[1], /"resource":"cpu".*domain-prefixed/);
  assert.match(parseWarnings[2], /"resource":"kubernetes.io\/fake"/);
  assert.match(parseWarnings[3], /"resource":"example.com\/x".*runtimeClassName "Not Valid"/);
  assert.match(parseWarnings[4], /"resource":"example.com\/y".*above the ceiling of 16/);
  assert.match(parseWarnings[5], /"nvidia.com\/gpu" is not an object/);

  const warned: string[] = [];
  parseDeviceClasses('[{"resource": "nvidia.com/gpu",}]', (m) => warned.push(m));
  parseDeviceClasses('{"resource":"nvidia.com/gpu"}', (m) => warned.push(m));
  assert.match(warned[0], /not valid JSON/);
  assert.match(warned[1], /must be a JSON array.*nvidia.com\/gpu/);
  assert.deepEqual(
    parseDeviceClasses('[]', (m) => warned.push(m)),
    []
  );
  assert.equal(warned.length, 2);
});

test('a broken DEVICE_CLASSES is reported once, not on every read', () => {
  const env = { DEVICE_CLASSES: `[{"resource":"typo-${Math.random()}"}]` };
  const logged: string[] = [];
  const warn = Logger.prototype.warn;
  Logger.prototype.warn = function (message: unknown) {
    logged.push(String(message));
  };
  try {
    deviceClasses(env);
    deviceClasses(env);
    deviceClasses(env);
  } finally {
    Logger.prototype.warn = warn;
  }
  assert.equal(logged.length, 1);
  assert.match(logged[0], /typo-/);
});

test('a request names only offered devices, within their max', () => {
  assert.deepEqual(validateDeviceRequest({ 'nvidia.com/gpu': 2, 'squat.ai/dri': 0 }, classes), {
    'nvidia.com/gpu': 2
  });
  assert.deepEqual(validateDeviceRequest(null, classes), {});
  assert.throws(() => validateDeviceRequest({ 'nvidia.com/gpu': 3 }, classes), /0 to 2/);
  assert.throws(() => validateDeviceRequest({ 'nvidia.com/gpu': 1.5 }, classes), /whole number/);
  assert.throws(() => validateDeviceRequest({ 'amd.com/gpu': 1 }, classes), /isn't a device/);
  assert.throws(() => validateDeviceRequest({ cpu: 1 }, classes), /isn't a device/);
  assert.throws(() => validateDeviceRequest(['nvidia.com/gpu'], classes), /object/);
});

test('a count of 0 detaches a device the instance no longer offers', () => {
  assert.deepEqual(validateDeviceRequest({ 'amd.com/gpu': 0 }, classes), {});
  assert.deepEqual(validateDeviceRequest({ 'amd.com/gpu': 0 }, classes, { 'amd.com/gpu': 1 }), {});
  assert.throws(() => validateDeviceRequest({ 'not a name': 0 }, classes), /resource name/);
});

test('a stale device already on the app can ride along while another is attached', () => {
  assert.deepEqual(
    validateDeviceRequest({ 'amd.com/gpu': 1, 'nvidia.com/gpu': 1 }, classes, {
      'amd.com/gpu': 1
    }),
    { 'amd.com/gpu': 1, 'nvidia.com/gpu': 1 }
  );
  assert.throws(
    () => validateDeviceRequest({ 'amd.com/gpu': 1, 'nvidia.com/gpu': 1 }, classes),
    /amd.com\/gpu isn't a device this instance offers/
  );
  assert.throws(
    () => validateDeviceRequest({ 'amd.com/gpu': 2 }, classes, { 'amd.com/gpu': 1 }),
    /isn't a device this instance offers/
  );
});

test('a stale device keeps the live runtime class unless an offered one names its own', () => {
  assert.deepEqual(deviceRuntimeClassPatch(['amd.com/gpu', 'squat.ai/dri'], 'gvisor', classes), {});
  assert.deepEqual(deviceRuntimeClassPatch(['amd.com/gpu', 'nvidia.com/gpu'], 'gvisor', classes), {
    runtimeClassName: 'nvidia'
  });
  assert.deepEqual(deviceRuntimeClassPatch(['nvidia.com/gpu'], 'gvisor', classes), {
    runtimeClassName: 'nvidia'
  });
  assert.deepEqual(deviceRuntimeClassPatch([], undefined, classes), { runtimeClassName: null });
});

test('a count must be a real number, not a boolean, string or null', () => {
  for (const value of [true, '1', null, undefined, Number.NaN]) {
    assert.throws(
      () => validateDeviceRequest({ 'nvidia.com/gpu': value }, classes),
      /whole number/,
      String(value)
    );
  }
});

test('a device the instance stopped offering fails loudly instead of losing its runtime', () => {
  assert.throws(
    () => deviceRuntimeClassName(['amd.com/gpu'], 'gvisor', classes),
    (e: unknown) =>
      e instanceof DeviceNotOfferedError &&
      e.resource === 'amd.com/gpu' &&
      /amd\.com\/gpu .*no longer offers it/.test(e.message)
  );
});

test('blue/green refuses an app that holds a device', () => {
  const blocker = blueGreenBlocker({
    spec: {
      selector: {},
      template: {
        spec: { containers: [{ name: 'web', resources: { limits: { 'nvidia.com/gpu': '1' } } }] }
      }
    }
  });
  assert.match(blocker ?? '', /device/);
  assert.equal(
    blueGreenBlocker({
      spec: { selector: {}, template: { spec: { containers: [{ name: 'web' }] } } }
    }),
    null
  );
});

test('a pod attaching a device runs under its class runtime, otherwise the tenant one', () => {
  assert.equal(deviceRuntimeClassName(['nvidia.com/gpu'], 'gvisor', classes), 'nvidia');
  assert.equal(deviceRuntimeClassName(['squat.ai/dri'], 'gvisor', classes), 'gvisor');
  assert.equal(deviceRuntimeClassName([], 'gvisor', classes), 'gvisor');
  assert.equal(deviceRuntimeClassName([], undefined, classes), undefined);
});

test('the device patch sets requests and limits together and clears removed ones', () => {
  assert.deepEqual(deviceResourcesPatch({ 'squat.ai/dri': 1 }, { 'nvidia.com/gpu': '1' }), {
    requests: { 'nvidia.com/gpu': null, 'squat.ai/dri': '1' },
    limits: { 'nvidia.com/gpu': null, 'squat.ai/dri': '1' }
  });
  assert.deepEqual(deviceResourcesPatch({}, {}), { requests: {}, limits: {} });
});

test('live devices are read from limits and stored as counts', () => {
  const live = liveDeviceQuantities({
    limits: { cpu: '1', memory: '1Gi', 'nvidia.com/gpu': '1' }
  });
  assert.deepEqual(live, { 'nvidia.com/gpu': '1' });
  assert.deepEqual(storedDevices(live), { 'nvidia.com/gpu': 1 });
  assert.deepEqual(storedDevices({ 'nvidia.com/gpu': 0, cpu: 4, junk: 'x' }), {});
  assert.equal(sameDevices({ 'nvidia.com/gpu': 1 }, { 'nvidia.com/gpu': 1 }), true);
  assert.equal(sameDevices({ 'nvidia.com/gpu': 1 }, {}), false);
});

test('devices merge into both requests and limits', () => {
  assert.deepEqual(withDevices({ requests: { cpu: '100m' } }, { 'nvidia.com/gpu': '1' }), {
    requests: { cpu: '100m', 'nvidia.com/gpu': '1' },
    limits: { 'nvidia.com/gpu': '1' }
  });
  assert.equal(withDevices(undefined, {}), undefined);
});

test('turning limits off removes cpu and memory but leaves a GPU attached', () => {
  const patch = appResourcesPatch({
    cpuMilli: 500,
    memoryBytes: 256 * 1024 * 1024,
    noLimits: { cpuMilli: 50, memoryBytes: 64 * 1024 * 1024 }
  });
  assert.deepEqual(patch.limits, { cpu: null, memory: null });
});

test('a GPU limit alone does not count as resource limits', () => {
  assert.equal(hasLimits({ limits: { 'nvidia.com/gpu': '1' } }), false);
  assert.equal(hasLimits({ limits: { cpu: '1', 'nvidia.com/gpu': '1' } }), true);
});

test('resizing a cloned deployment keeps its devices', () => {
  const deployment = {
    metadata: {},
    spec: {
      template: {
        spec: {
          containers: [{ name: 'web', resources: { limits: { cpu: '1', 'nvidia.com/gpu': '1' } } }]
        }
      }
    }
  };
  applySizingTo(deployment, { cpuMilli: 2000, memoryBytes: 512 * 1024 * 1024 });
  const resources = deployment.spec.template.spec.containers[0].resources as any;
  assert.equal(resources.limits['nvidia.com/gpu'], '1');
  assert.equal(resources.requests['nvidia.com/gpu'], '1');
  assert.equal(resources.limits.cpu, '2000m');
});

test('a blue/green clone keeps the device runtime class', () => {
  const previous = process.env.DEVICE_CLASSES;
  process.env.DEVICE_CLASSES = JSON.stringify([
    { resource: 'nvidia.com/gpu', runtimeClassName: 'nvidia' }
  ]);
  try {
    const green = buildGreenDeployment(
      {
        metadata: { name: 'web' },
        spec: {
          selector: {},
          template: {
            spec: {
              runtimeClassName: 'nvidia',
              containers: [
                { name: 'web', image: 'a', resources: { limits: { 'nvidia.com/gpu': '1' } } }
              ]
            }
          }
        }
      },
      { image: 'b', tenantRuntimeClass: 'gvisor' }
    );
    assert.equal(green.spec?.template.spec?.runtimeClassName, 'nvidia');
  } finally {
    if (previous === undefined) delete process.env.DEVICE_CLASSES;
    else process.env.DEVICE_CLASSES = previous;
  }
});

function gpuWorkload() {
  const patches: any[] = [];
  const api = {
    readNamespacedDeployment: async () => ({
      body: {
        spec: {
          strategy: { type: 'RollingUpdate' },
          template: {
            spec: {
              runtimeClassName: 'nvidia',
              containers: [
                {
                  name: 'web',
                  resources: {
                    requests: { 'nvidia.com/gpu': '1' },
                    limits: { 'nvidia.com/gpu': '1' }
                  }
                }
              ]
            }
          }
        }
      }
    }),
    patchNamespacedDeployment: async (_n: string, _ns: string, patch: any) => {
      patches.push(patch);
    }
  };
  const service = Object.create(K8sWorkloadService.prototype) as any;
  service.clusters = homeRegistry({
    get kc() {
      return service.kubernetes?.kc;
    }
  });
  service.kubernetes = { kc: { makeApiClient: () => api }, ensureKubeConfig: () => undefined };
  service.logger = { warn: () => undefined };
  service.prisma = {
    project: { findFirst: async () => null },
    deployment: { updateMany: async () => ({}) }
  };
  return { service, patches };
}

function withDeviceEnv(fn: () => Promise<void>) {
  return async () => {
    const previous = process.env.DEVICE_CLASSES;
    process.env.DEVICE_CLASSES = JSON.stringify([
      { resource: 'nvidia.com/gpu', runtimeClassName: 'nvidia' },
      { resource: 'squat.ai/dri' }
    ]);
    try {
      await fn();
    } finally {
      if (previous === undefined) delete process.env.DEVICE_CLASSES;
      else process.env.DEVICE_CLASSES = previous;
    }
  };
}

test(
  'a redeploy keeps the runtime class of an attached GPU',
  withDeviceEnv(async () => {
    const { service, patches } = gpuWorkload();
    await service.updateDeploymentImage('web', 'project', 'example/web:v2');
    assert.equal(patches[0].spec.template.spec.runtimeClassName, 'nvidia');
  })
);

test(
  'swapping a GPU for a DRI device clears the GPU and the runtime class',
  withDeviceEnv(async () => {
    const previous = process.env.TENANT_RUNTIME_CLASS;
    delete process.env.TENANT_RUNTIME_CLASS;
    try {
      const { service, patches } = gpuWorkload();
      await service.updateDeploymentDevices('web', 'project', { 'squat.ai/dri': 1 });
      const spec = patches[0].spec.template.spec;
      assert.equal(spec.runtimeClassName, null);
      assert.deepEqual(spec.containers, [
        {
          name: 'web',
          resources: {
            requests: { 'nvidia.com/gpu': null, 'squat.ai/dri': '1' },
            limits: { 'nvidia.com/gpu': null, 'squat.ai/dri': '1' }
          }
        }
      ]);
    } finally {
      if (previous !== undefined) process.env.TENANT_RUNTIME_CLASS = previous;
    }
  })
);

test(
  'a redeploy of a GPU app rolls out with Recreate so the old pod frees the GPU first',
  withDeviceEnv(async () => {
    const { service, patches } = gpuWorkload();
    await service.updateDeploymentImage('web', 'project', 'example/web:v2');
    assert.equal(patches[0].spec.strategy.type, 'Recreate');
  })
);

test(
  'a redeploy fails and names a device the instance stopped offering',
  withDeviceEnv(async () => {
    process.env.DEVICE_CLASSES = JSON.stringify([{ resource: 'squat.ai/dri' }]);
    const { service, patches } = gpuWorkload();
    await assert.rejects(
      service.updateDeploymentImage('web', 'project', 'example/web:v2'),
      (e: any) => /nvidia\.com\/gpu .*no longer offers it/.test(JSON.stringify(e.getResponse()))
    );
    assert.equal(patches.length, 0);
  })
);

test(
  'attaching a device switches the live object to Recreate',
  withDeviceEnv(async () => {
    const { service, patches } = gpuWorkload();
    await service.updateDeploymentDevices('web', 'project', { 'nvidia.com/gpu': 1 });
    assert.equal(patches[0].spec.strategy.type, 'Recreate');
    patches.length = 0;
    await service.updateDeploymentDevices('web', 'project', {});
    assert.equal(patches[0].spec.strategy, undefined);
  })
);

test(
  'a new app with a device is created with Recreate',
  withDeviceEnv(async () => {
    const created: any[] = [];
    const api = new Proxy(
      {},
      {
        get:
          (_t, method: string) =>
          async (...args: any[]) => {
            if (method === 'createNamespacedDeployment') created.push(args[1]);
            if (method === 'readNamespacedService') return { body: { spec: { ports: [] } } };
            return { body: {} };
          }
      }
    );
    const service = Object.create(K8sWorkloadService.prototype) as any;
    service.clusters = homeRegistry({
      get kc() {
        return service.kubernetes?.kc;
      }
    });
    service.kubernetes = { kc: { makeApiClient: () => api }, ensureKubeConfig: () => undefined };
    service.logger = { warn: () => undefined };
    service.upsertEnvSecret = async () => undefined;
    await service.createDeployment({
      namespace: 'project',
      name: 'web',
      image: 'example/web:v1',
      ports: [{ name: 'http', containerPort: 8080, servicePort: 80, protocol: 'TCP' }],
      devices: { 'nvidia.com/gpu': 1 }
    });
    assert.equal(created[0].spec.strategy.type, 'Recreate');
    assert.equal(created[0].spec.template.spec.runtimeClassName, 'nvidia');
    assert.deepEqual(created[0].spec.template.spec.tolerations, [
      { key: 'nvidia.com/gpu', operator: 'Exists', effect: 'NoSchedule' }
    ]);
  })
);

function deploymentsService(row: Record<string, unknown>) {
  const updates: any[] = [];
  const service = Object.create(DeploymentsService.prototype) as any;
  service.prisma = {
    deployment: {
      findUnique: async () => ({ volumes: [], ...row }),
      update: async (args: any) => {
        updates.push(args.data);
        return { ...row, ...args.data };
      }
    },
    project: { findUnique: async () => null }
  };
  service.authz = { requireProjectEdit: async () => undefined };
  service.audit = { log: async () => undefined };
  service.k8sWorkload = {
    getKubernetesDeployment: async () => ({}),
    updateDeploymentDevices: async () => undefined,
    updateDeploymentStrategy: async () => undefined
  };
  return { service, updates };
}

const ROW = { id: 'd1', name: 'web', namespace: 'project', projectId: 'p1' };

test(
  'attaching a device pins the stored strategy to Recreate',
  withDeviceEnv(async () => {
    const { service, updates } = deploymentsService({
      ...ROW,
      deployStrategy: 'blueGreen',
      devices: {}
    });
    await service.updateDeploymentDevices('d1', { 'nvidia.com/gpu': 1 }, 'u1');
    assert.deepEqual(updates[0], { devices: { 'nvidia.com/gpu': 1 }, deployStrategy: 'recreate' });
  })
);

test(
  'an app with a device cannot switch to rolling or blue/green updates',
  withDeviceEnv(async () => {
    const { service, updates } = deploymentsService({
      ...ROW,
      deployStrategy: 'recreate',
      devices: { 'nvidia.com/gpu': 1 }
    });
    for (const strategy of ['rollingUpdate', 'blueGreen']) {
      await assert.rejects(service.updateDeploymentStrategy('d1', strategy, 'u1'), /device/);
    }
    await service.updateDeploymentStrategy('d1', 'recreate', 'u1');
    assert.deepEqual(updates, [{ deployStrategy: 'recreate' }]);
  })
);

test('the devices route needs an explicit devices key, and only null detaches everything', async () => {
  const calls: unknown[] = [];
  const controller = Object.create(DeploymentsController.prototype) as any;
  controller.projectAccess = {
    assertDeploymentView: async () => ({ user: { id: 'u1' }, access: { canEdit: true } })
  };
  controller.deployments = {
    updateDeploymentDevices: async (_id: string, devices: unknown) => {
      calls.push(devices);
      return {};
    }
  };
  const req = { user: { sub: 'u1' } };
  for (const body of [{}, undefined, { device: { 'nvidia.com/gpu': 1 } }]) {
    await assert.rejects(controller.updateDeploymentDevices('d1', body, req), /Send devices/);
  }
  await controller.updateDeploymentDevices('d1', { devices: null }, req);
  assert.deepEqual(calls, [null]);
});

test(
  'a redeploy whose live read fails leaves the runtime class alone',
  withDeviceEnv(async () => {
    const previous = process.env.TENANT_RUNTIME_CLASS;
    process.env.TENANT_RUNTIME_CLASS = 'gvisor';
    try {
      const { service, patches } = gpuWorkload();
      service.kubernetes.kc.makeApiClient().readNamespacedDeployment = async () => {
        throw new Error('connection reset');
      };
      await service.updateDeploymentImage('web', 'project', 'example/web:v2');
      assert.equal('runtimeClassName' in patches[0].spec.template.spec, false);
    } finally {
      if (previous === undefined) delete process.env.TENANT_RUNTIME_CLASS;
      else process.env.TENANT_RUNTIME_CLASS = previous;
    }
  })
);

test(
  'the devices route accepts a stale device the app already has',
  withDeviceEnv(async () => {
    const { service, updates } = deploymentsService({
      ...ROW,
      deployStrategy: 'recreate',
      devices: { 'amd.com/gpu': 1 }
    });
    await service.updateDeploymentDevices('d1', { 'amd.com/gpu': 1, 'nvidia.com/gpu': 1 }, 'u1');
    assert.deepEqual(updates[0], { devices: { 'amd.com/gpu': 1, 'nvidia.com/gpu': 1 } });
    await service.updateDeploymentDevices('d1', { 'amd.com/gpu': 0 }, 'u1');
    assert.deepEqual(updates[1], { devices: {} });
  })
);

test('a max that is not a whole number of at least 1 is reported by entry', () => {
  const warned: string[] = [];
  const parsed = parseDeviceClasses(
    JSON.stringify([
      { resource: 'a.example/zero', max: 0 },
      { resource: 'b.example/neg', max: -3 },
      { resource: 'c.example/word', max: 'abc' },
      { resource: 'd.example/half', max: 1.5 },
      { resource: 'e.example/text', max: '2' },
      { resource: 'f.example/plain' }
    ]),
    (m) => warned.push(m)
  );
  assert.deepEqual(
    parsed.map((c) => [c.resource, c.max]),
    [
      ['a.example/zero', 1],
      ['b.example/neg', 1],
      ['c.example/word', 1],
      ['d.example/half', 1],
      ['e.example/text', 2],
      ['f.example/plain', 1]
    ]
  );
  assert.equal(warned.length, 4);
  assert.match(warned[0], /"a.example\/zero".*max 0,/);
  assert.match(warned[1], /"b.example\/neg".*max -3,/);
  assert.match(warned[2], /"c.example\/word".*max "abc",/);
  assert.match(warned[3], /"d.example\/half".*max 1.5,/);
});

test('an app keeps a count above a lowered max while another device changes', () => {
  const lowered = parseDeviceClasses(
    JSON.stringify([
      { resource: 'nvidia.com/gpu', max: 1 },
      { resource: 'squat.ai/dri', max: 1 }
    ])
  );
  assert.deepEqual(
    validateDeviceRequest({ 'nvidia.com/gpu': 2, 'squat.ai/dri': 1 }, lowered, {
      'nvidia.com/gpu': 2
    }),
    { 'nvidia.com/gpu': 2, 'squat.ai/dri': 1 }
  );
  assert.throws(
    () => validateDeviceRequest({ 'nvidia.com/gpu': 2 }, lowered, { 'nvidia.com/gpu': 1 }),
    /from 0 to 1/
  );
  assert.throws(
    () => validateDeviceRequest({ 'nvidia.com/gpu': 3 }, lowered, { 'nvidia.com/gpu': 2 }),
    /from 0 to 1/
  );
  assert.deepEqual(
    validateDeviceRequest({ 'nvidia.com/gpu': 1 }, lowered, { 'nvidia.com/gpu': 2 }),
    { 'nvidia.com/gpu': 1 }
  );
});

function adoptingConsumer(row: Record<string, unknown>) {
  const updates: any[] = [];
  const consumer = Object.create(WorkloadConsumer.prototype) as any;
  consumer.prisma = {
    deployment: {
      findUnique: async () => ({
        replicas: 1,
        stopped: false,
        image: 'example/web:v1',
        cpuRequestMilli: null,
        memoryRequestBytes: null,
        deployStrategy: 'recreate',
        imagePullPolicy: null,
        buildStatus: 'succeeded',
        envObservedHash: null,
        ...row
      }),
      update: async (args: any) => {
        updates.push(args.data);
      }
    },
    k8sApplyItem: { count: async () => 0 }
  };
  consumer.adoptEnv = async () => undefined;
  consumer.logger = { log: () => undefined, warn: () => undefined };
  return { consumer, updates };
}

const GPU_ROW = { name: 'web', devices: { 'nvidia.com/gpu': 1 } };

test('adoption never wipes stored devices when the app container is missing', async () => {
  const { consumer, updates } = adoptingConsumer(GPU_ROW);
  await consumer.adoptWorkloadSpec('d1', {
    spec: { replicas: 1, template: { spec: { containers: [] } } }
  });
  await consumer.adoptWorkloadSpec('d1', {
    spec: { replicas: 1, template: { spec: {} } }
  });
  await consumer.adoptWorkloadSpec('d1', {
    spec: {
      replicas: 1,
      template: { spec: { containers: [{ name: 'other', image: 'example/web:v1' }] } }
    }
  });
  assert.deepEqual(updates, []);
});

test('adoption reads devices from the app container even when it is not first', async () => {
  const { consumer, updates } = adoptingConsumer(GPU_ROW);
  await consumer.adoptWorkloadSpec('d1', {
    spec: {
      replicas: 1,
      template: {
        spec: {
          containers: [
            { name: 'sidecar', image: 'example/web:v1' },
            {
              name: 'web',
              image: 'example/web:v1',
              resources: { limits: { 'nvidia.com/gpu': '1' } }
            }
          ]
        }
      }
    }
  });
  assert.deepEqual(updates, []);

  await consumer.adoptWorkloadSpec('d1', {
    spec: {
      replicas: 1,
      template: {
        spec: {
          containers: [
            { name: 'sidecar', image: 'example/web:v1' },
            {
              name: 'web',
              image: 'example/web:v1',
              resources: { limits: { 'nvidia.com/gpu': '2' } }
            }
          ]
        }
      }
    }
  });
  assert.deepEqual(updates, [{ devices: { 'nvidia.com/gpu': 2 } }]);
});

test('devices that need different runtimes are refused together', () => {
  const classes = [
    { resource: 'nvidia.com/gpu', label: 'GPU', runtimeClassName: 'nvidia', max: 1 },
    { resource: 'squat.ai/dri', label: 'DRI', max: 1 }
  ];
  assert.throws(
    () => validateDeviceRequest({ 'nvidia.com/gpu': 1, 'squat.ai/dri': 1 }, classes),
    /different runtimes/
  );
  assert.deepEqual(validateDeviceRequest({ 'nvidia.com/gpu': 1, 'squat.ai/dri': 0 }, classes), {
    'nvidia.com/gpu': 1
  });
});

const READY = [{ type: 'Ready', status: 'True' }];

function gpuNode(name: string, gpus: number, extra: Record<string, any> = {}) {
  return {
    metadata: { name, labels: { 'kubernetes.io/hostname': name, ...(extra.labels ?? {}) } },
    spec: { taints: extra.taints ?? [], unschedulable: extra.unschedulable ?? false },
    status: {
      conditions: extra.conditions ?? READY,
      allocatable: { cpu: '8', 'nvidia.com/gpu': String(gpus) }
    }
  } as any;
}

function gpuPod(nodeName: string, gpus: number, extra: Record<string, any> = {}) {
  return {
    metadata: {
      name: `p-${Math.random()}`,
      namespace: extra.namespace ?? 'other',
      labels: extra.labels ?? {}
    },
    spec: {
      nodeName,
      containers: [{ name: 'c', resources: { limits: { 'nvidia.com/gpu': String(gpus) } } }]
    },
    status: { phase: extra.phase ?? 'Running' }
  } as any;
}

const GPU_TAINT = { key: 'nvidia.com/gpu', value: 'present', effect: 'NoSchedule' };

test('a GPU node tainted for its device takes a pod that attaches it, and nothing else', () => {
  const node = gpuNode('gpu-1', 1, { taints: [GPU_TAINT] });
  assert.equal(nodeAccepts(node, {}), false);
  const tolerations = swapDeviceTolerations(undefined, [], ['nvidia.com/gpu']);
  assert.deepEqual(tolerations, [
    { key: 'nvidia.com/gpu', operator: 'Exists', effect: 'NoSchedule' }
  ]);
  assert.equal(nodeAccepts(node, { tolerations }), true);
  assert.equal(
    nodeAccepts(
      gpuNode('gpu-2', 1, { taints: [{ key: 'dedicated', value: 'ml', effect: 'NoSchedule' }] }),
      {
        tolerations
      }
    ),
    false
  );
});

test('detaching drops only the device toleration and keeps the pool ones', () => {
  const pool = { key: 'pool', operator: 'Equal', value: 'gpu', effect: 'NoSchedule' };
  const attached = swapDeviceTolerations([pool], [], ['nvidia.com/gpu']);
  assert.equal(attached.length, 2);
  assert.deepEqual(swapDeviceTolerations(attached, ['nvidia.com/gpu'], []), [pool]);
  assert.deepEqual(
    swapDeviceTolerations(attached, ['nvidia.com/gpu'], ['nvidia.com/gpu']),
    attached
  );
});

test('nodes that are cordoned, not ready or outside the placement do not count', () => {
  const placement = {
    affinity: {
      nodeAffinity: {
        requiredDuringSchedulingIgnoredDuringExecution: {
          nodeSelectorTerms: [
            { matchExpressions: [{ key: 'pool', operator: 'In', values: ['ml'] }] }
          ]
        }
      }
    }
  } as any;
  assert.equal(nodeAccepts(gpuNode('a', 1, { labels: { pool: 'ml' } }), placement), true);
  assert.equal(nodeAccepts(gpuNode('b', 1, { labels: { pool: 'web' } }), placement), false);
  assert.equal(
    nodeAccepts(gpuNode('c', 1, { labels: { pool: 'ml' }, unschedulable: true }), placement),
    false
  );
  assert.equal(
    nodeAccepts(
      gpuNode('d', 1, { labels: { pool: 'ml' }, conditions: [{ type: 'Ready', status: 'False' }] }),
      placement
    ),
    false
  );
  assert.equal(nodeAccepts(gpuNode('e', 1), { nodeSelector: { pool: 'ml' } }), false);
});

test('room counts free devices per node, minus what running pods hold', () => {
  const nodes = [gpuNode('a', 2), gpuNode('b', 1)];
  const devices = { 'nvidia.com/gpu': 1 };
  assert.equal(deviceRoom({ devices, nodes, pods: [], placement: {} }), 3);
  assert.equal(
    deviceRoom({
      devices,
      nodes,
      pods: [gpuPod('a', 1), gpuPod('b', 1), gpuPod('b', 1, { phase: 'Succeeded' })],
      placement: {}
    }),
    1
  );
  assert.equal(deviceRoom({ devices: { 'nvidia.com/gpu': 2 }, nodes, pods: [], placement: {} }), 1);
});

test('the refusal says how many replicas need a device and how many fit', () => {
  const classes = [{ resource: 'nvidia.com/gpu', label: 'NVIDIA GPU', max: 1 }];
  assert.match(
    deviceShortfallMessage({ 'nvidia.com/gpu': 1 }, 1, 0, classes),
    /^No node this app can run on has 1 NVIDIA GPU free/
  );
  assert.match(
    deviceShortfallMessage({ 'nvidia.com/gpu': 1 }, 3, 1, classes),
    /runs 3 replicas and each needs 1 NVIDIA GPU, but the nodes it can run on only have room for 1/
  );
});

function attachWorkload(options: {
  nodes: any[];
  pods?: any[];
  replicas?: number;
  tolerations?: any[];
  failList?: boolean;
  failRead?: boolean;
  gpus?: number;
}) {
  const patches: any[] = [];
  const api = {
    readNamespacedDeployment: async () => {
      if (options.failRead) throw new Error('connection reset');
      const limits: Record<string, string> = { cpu: '1' };
      if (options.gpus) limits['nvidia.com/gpu'] = String(options.gpus);
      return {
        body: {
          metadata: { name: 'web', namespace: 'project' },
          spec: {
            replicas: options.replicas ?? 1,
            selector: { matchLabels: { app: 'web' } },
            strategy: { type: 'RollingUpdate' },
            template: {
              spec: {
                tolerations: options.tolerations,
                containers: [{ name: 'web', resources: { limits } }]
              }
            }
          }
        }
      };
    },
    listNode: async () => {
      if (options.failList) throw new Error('connection reset');
      return { body: { items: options.nodes } };
    },
    listPodForAllNamespaces: async (_a: unknown, _b: unknown, field: string) => ({
      body: {
        items: (options.pods ?? []).filter((p) => field === `spec.nodeName=${p.spec.nodeName}`)
      }
    }),
    readRuntimeClass: async () => ({ body: { handler: 'nvidia' } }),
    patchNamespacedDeployment: async (_n: string, _ns: string, patch: any) => {
      patches.push(patch);
    }
  };
  const service = Object.create(K8sWorkloadService.prototype) as any;
  service.clusters = homeRegistry({
    get kc() {
      return service.kubernetes?.kc;
    }
  });
  service.kubernetes = { kc: { makeApiClient: () => api }, ensureKubeConfig: () => undefined };
  service.logger = { warn: () => undefined };
  return { service, patches };
}

test(
  'attaching a GPU with none free is refused before the app is touched',
  withDeviceEnv(async () => {
    const { service, patches } = attachWorkload({
      nodes: [gpuNode('gpu-1', 1)],
      pods: [gpuPod('gpu-1', 1)]
    });
    await assert.rejects(
      service.updateDeploymentDevices('web', 'project', { 'nvidia.com/gpu': 1 }),
      (e: any) =>
        e.getStatus() === 409 && /No node this app can run on/.test(e.getResponse().message)
    );
    assert.equal(patches.length, 0);
  })
);

test(
  "the app's own pods do not count against the GPU it is about to take",
  withDeviceEnv(async () => {
    const { service, patches } = attachWorkload({
      nodes: [gpuNode('gpu-1', 1, { taints: [GPU_TAINT] })],
      pods: [gpuPod('gpu-1', 1, { namespace: 'project', labels: { app: 'web' } })]
    });
    await service.updateDeploymentDevices('web', 'project', { 'nvidia.com/gpu': 1 });
    assert.equal(patches.length, 1);
    assert.deepEqual(patches[0].spec.template.spec.tolerations, [
      { key: 'nvidia.com/gpu', operator: 'Exists', effect: 'NoSchedule' }
    ]);
  })
);

test(
  'every replica needs its own GPU',
  withDeviceEnv(async () => {
    const { service, patches } = attachWorkload({ nodes: [gpuNode('gpu-1', 1)], replicas: 2 });
    await assert.rejects(
      service.updateDeploymentDevices('web', 'project', { 'nvidia.com/gpu': 1 }),
      (e: any) => /runs 2 replicas/.test(e.getResponse().message)
    );
    assert.equal(patches.length, 0);
  })
);

test(
  'a capacity read that fails does not block attaching',
  withDeviceEnv(async () => {
    const { service, patches } = attachWorkload({ nodes: [], failList: true });
    await service.updateDeploymentDevices('web', 'project', { 'nvidia.com/gpu': 1 });
    assert.equal(patches.length, 1);
  })
);

test(
  'a stopped app can attach a GPU without one being free',
  withDeviceEnv(async () => {
    const { service, patches } = attachWorkload({ nodes: [], replicas: 0 });
    await service.updateDeploymentDevices('web', 'project', { 'nvidia.com/gpu': 1 });
    assert.equal(patches.length, 1);
  })
);

test(
  'creating an app with a GPU and none free is refused before anything is applied',
  withDeviceEnv(async () => {
    const { service } = attachWorkload({
      nodes: [gpuNode('gpu-1', 1)],
      pods: [gpuPod('gpu-1', 1)]
    });
    await assert.rejects(
      service.assertDeviceRoomToCreate({
        name: 'web',
        namespace: 'project',
        replicas: 1,
        devices: { 'nvidia.com/gpu': 1 },
        affinity: null,
        tolerations: undefined
      }),
      (e: any) =>
        e.getStatus() === 409 &&
        /the app would wait for one and never start/.test(e.getResponse().message)
    );
  })
);

test(
  'creating an app without devices never reads the nodes',
  withDeviceEnv(async () => {
    const { service } = attachWorkload({ nodes: [], failList: true });
    await service.assertDeviceRoomToCreate({
      name: 'web',
      namespace: 'project',
      replicas: 3,
      devices: {},
      affinity: null,
      tolerations: undefined
    });
  })
);

test(
  'scaling a GPU app up past the free GPUs is refused, counting what it already holds',
  withDeviceEnv(async () => {
    const { service } = attachWorkload({
      nodes: [gpuNode('gpu-1', 2)],
      pods: [gpuPod('gpu-1', 1, { namespace: 'project', labels: { app: 'web' } })],
      replicas: 1,
      gpus: 1
    });
    await service.assertDeviceRoomForReplicas('web', 'project', 2);
    await assert.rejects(
      service.assertDeviceRoomForReplicas('web', 'project', 3),
      (e: any) => e.getStatus() === 409 && /would run 3 replicas/.test(e.getResponse().message)
    );
  })
);

test(
  'scaling down or staying put never checks capacity',
  withDeviceEnv(async () => {
    const { service } = attachWorkload({ nodes: [], failList: true, replicas: 3, gpus: 1 });
    await service.assertDeviceRoomForReplicas('web', 'project', 3);
    await service.assertDeviceRoomForReplicas('web', 'project', 1);
  })
);

test(
  'a scale whose deployment cannot be read goes ahead',
  withDeviceEnv(async () => {
    const { service } = attachWorkload({ nodes: [], failRead: true, gpus: 1 });
    await service.assertDeviceRoomForReplicas('web', 'project', 5);
  })
);
