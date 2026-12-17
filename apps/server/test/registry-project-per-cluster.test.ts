import 'reflect-metadata';
import test from 'node:test';
import assert from 'node:assert/strict';
import { ServiceUnavailableException } from '@nestjs/common';

import {
  homeRegistryProject,
  registryProjectClash,
  registryProjectForDeployment,
  registryProjectOf,
  registryProjects
} from '../src/docker/registry-project';
import { DockerService } from '../src/docker/docker.service';
import { ImageBuilderService } from '../src/docker/image-builder.service';
import { RegistryPruneService, platformImage } from '../src/docker/registry-prune.service';
import {
  imageAllowedInNamespace,
  registryImagePolicy
} from '../src/kubernetes/registry-image-policy';
import { RegistryImagePolicyService } from '../src/kubernetes/registry-image-policy.service';
import { assertImageOwnedByProject } from '../src/projects/image-ownership';
import { harborImageRef } from '../src/security/security-report';

process.env.KUBECONFIG = '/nonexistent';
process.env.DOCKER_REGISTRY_PULL = 'pull.example';
process.env.DOCKER_REGISTRY_PUSH = 'push.example';
delete process.env.REGISTRY_PROJECT;

const NAMESPACES: Record<string, string> = {
  'acme-web': 'home',
  'eu-shop': 'fra',
  'ams-shop': 'ams'
};

function registry(projects: Record<string, string | undefined> = { fra: 'orchard-fra' }) {
  const ids = ['home', 'fra', 'ams'];
  return {
    ids: () => ids,
    usableIds: () => ids,
    kc: () => ({}),
    status: () => 'ready',
    name: (id: string) => id.toUpperCase(),
    setting: (id: string, key: string) => (key === 'registryProject' ? projects[id] : undefined),
    clusterOf: async (namespace: string | null | undefined) => NAMESPACES[namespace ?? ''] ?? 'home'
  } as any;
}

function deployments(namespaces: Record<string, string>) {
  return {
    deployment: {
      findUnique: async ({ where }: any) =>
        namespaces[where.id] ? { namespace: namespaces[where.id] } : null
    }
  };
}

test('home keeps the project it always had when no member exists', () => {
  assert.equal(homeRegistryProject({}), 'orchard');
  assert.equal(homeRegistryProject({ REGISTRY_PROJECT: 'tenants' }), 'tenants');
  assert.equal(registryProjectOf(undefined, 'home'), 'orchard');
  assert.equal(registryProjectOf(registry(), 'home'), 'orchard');
  assert.equal(registryProjectOf(registry(), 'fra'), 'orchard-fra');
  assert.equal(registryProjectOf(registry(), 'ams'), null);
  assert.deepEqual(
    [...registryProjects(registry())],
    [
      ['orchard', 'home'],
      ['orchard-fra', 'fra']
    ]
  );
});

test("a deployment's image lives in the project of the cluster that owns its namespace", async () => {
  const docker = new DockerService({} as any, {} as any, undefined, undefined, registry());
  assert.equal(
    await docker.imagePathFor('acme-web', 'acme-web-api', 'v1'),
    'pull.example/orchard/acme-web-api:v1'
  );
  assert.equal(
    await docker.imagePathFor('eu-shop', 'eu-shop-api', 'v1'),
    'pull.example/orchard-fra/eu-shop-api:v1'
  );

  const prisma: any = {
    ...deployments({ d1: 'acme-web', d2: 'eu-shop' }),
    $executeRaw: async () => 1
  };
  const builder = new ImageBuilderService(
    prisma,
    { emit() {} } as any,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    registry()
  ) as any;
  const request = (deploymentId: string, imageName: string) =>
    builder.firecrackerRequest({
      repoUrl: 'https://github.com/example/app.git',
      branch: 'main',
      dockerfilePath: 'Dockerfile',
      imageName,
      tag: 'v1',
      deploymentId
    });
  const home = await request('d1', 'acme-web-api');
  assert.equal(home.request.repository, 'orchard/acme-web-api');
  assert.equal(home.pullRef, 'pull.example/orchard/acme-web-api:v1');
  const member = await request('d2', 'eu-shop-api');
  assert.equal(member.request.repository, 'orchard-fra/eu-shop-api');
  assert.equal(member.pullRef, 'pull.example/orchard-fra/eu-shop-api:v1');
});

test('a build for a member without a registry project fails and never falls back to home', async () => {
  const reg = registry();
  const db = deployments({ d3: 'ams-shop' });
  await assert.rejects(
    () => registryProjectForDeployment(db, reg, 'd3'),
    (err: any) =>
      err instanceof ServiceUnavailableException &&
      /AMS cluster has no registry project/.test((err.getResponse() as any).message)
  );
  await assert.rejects(() => registryProjectForDeployment(db, reg, 'gone'), /not found/);

  let built = false;
  const docker = new DockerService(
    db as any,
    {} as any,
    {
      buildAndPush: async () => {
        built = true;
        return 'never';
      }
    } as any,
    undefined,
    reg
  );
  await assert.rejects(
    () =>
      docker.buildAndPushFromGitHub({
        repoUrl: 'https://github.com/example/app.git',
        branch: 'main',
        dockerfilePath: 'Dockerfile',
        imageName: 'ams-shop-api',
        deploymentId: 'd3',
        buildMode: 'kubernetes'
      }),
    ServiceUnavailableException
  );
  assert.equal(built, false);
  await assert.rejects(
    () => docker.imagePathFor('ams-shop', 'ams-shop-api'),
    ServiceUnavailableException
  );
});

test('image ownership only accepts the internal registry project of the cluster', async () => {
  const prisma: any = {
    project: { findMany: async () => [] },
    environment: { findMany: async () => [] },
    deployment: { findFirst: async () => null }
  };
  const fra = { id: 'p1', namespace: 'eu-shop' };
  await assertImageOwnedByProject(
    prisma,
    'pull.example/orchard-fra/eu-shop-api:v1',
    fra,
    'orchard-fra'
  );
  await assertImageOwnedByProject(prisma, 'docker.io/library/redis:7', fra, null);
  await assert.rejects(
    () =>
      assertImageOwnedByProject(prisma, 'pull.example/orchard/eu-shop-api:v1', fra, 'orchard-fra'),
    /another project/
  );
  await assert.rejects(
    () => assertImageOwnedByProject(prisma, 'pull.example/orchard-fra/eu-shop-api:v1', fra, null),
    /another project/
  );
});

test('the tenant image policy on each cluster allows only that cluster project', async () => {
  const hosts = ['pull.example'];
  const meta = { prefix: 'eu-shop', foreign: null, own: null };
  assert.equal(
    imageAllowedInNamespace('pull.example/orchard-fra/eu-shop-api:v1', meta, hosts, 'orchard-fra'),
    true
  );
  assert.equal(
    imageAllowedInNamespace('pull.example/orchard/eu-shop-api:v1', meta, hosts, 'orchard-fra'),
    false
  );
  assert.equal(
    imageAllowedInNamespace('pull.example/orchard-fra/eu-shop-api:v1', meta, hosts, null),
    false
  );
  assert.equal(imageAllowedInNamespace('ghcr.io/acme/app:v1', meta, hosts, null), true);

  const expression = (policy: any) => policy.spec.validations[0].expression as string;
  assert.match(expression(registryImagePolicy(hosts, 'orchard-fra')), /== 'orchard-fra'/);
  assert.doesNotMatch(expression(registryImagePolicy(hosts, 'orchard-fra')), /== 'orchard'[^-]/);
  assert.doesNotMatch(expression(registryImagePolicy(hosts, null)), /split\('\/'\)\[1\] ==/);
  assert.match(expression(registryImagePolicy(hosts, null)), /&& !variables\.hosts/);

  const previous = process.env.REGISTRY_IMAGE_POLICY;
  process.env.REGISTRY_IMAGE_POLICY = 'enforce';
  try {
    const applied = new Map<string, any>();
    const reg = registry();
    reg.kc = (clusterId: string) => ({
      makeApiClient: () => ({
        listNamespace: async () => ({ body: { items: [] } }),
        getClusterCustomObject: async () => {
          throw { statusCode: 404 };
        },
        createClusterCustomObject: async (_g: string, _v: string, plural: string, body: any) => {
          if (plural === 'validatingadmissionpolicies') applied.set(clusterId, body);
          return { body };
        }
      })
    });
    const prisma: any = {
      project: { findMany: async () => [] },
      environment: { findMany: async () => [] }
    };
    await new RegistryImagePolicyService(prisma, reg, { canCoordinate: true } as any).reconcile();
    assert.match(expression(applied.get('home')), /== 'orchard'/);
    assert.doesNotMatch(expression(applied.get('home')), /orchard-fra/);
    assert.match(expression(applied.get('fra')), /== 'orchard-fra'/);
    assert.doesNotMatch(expression(applied.get('ams')), /split\('\/'\)\[1\] ==/);
  } finally {
    if (previous === undefined) delete process.env.REGISTRY_IMAGE_POLICY;
    else process.env.REGISTRY_IMAGE_POLICY = previous;
  }
});

test('registry prune only owns repositories in the project of the cluster that references them', async () => {
  const owned = new Set(['orchard', 'orchard-fra']);
  assert.equal(
    platformImage('pull.example/orchard-fra/eu-shop-api:v1', process.env, owned)?.repository,
    'orchard-fra/eu-shop-api'
  );
  assert.equal(platformImage('pull.example/stranger/eu-shop-api:v1', process.env, owned), null);
  assert.equal(platformImage('pull.example/orchard-fra/eu-shop-api:v1'), null);

  const prisma: any = {
    imageHistory: {
      findMany: async () => [
        {
          image: 'pull.example/orchard/acme-web-api:v20261101T00000',
          deployment: { namespace: 'acme-web' }
        },
        {
          image: 'pull.example/orchard-fra/eu-shop-api:v20261101T00000',
          deployment: { namespace: 'eu-shop' }
        },
        {
          image: 'pull.example/orchard-fra/eu-other-api:v20261101T00000',
          deployment: { namespace: 'acme-web' }
        },
        {
          image: 'pull.example/orchard/acme-web-api:v20261102T00000',
          deployment: { namespace: 'eu-shop' }
        },
        {
          image: 'pull.example/orchard-ams/ams-shop-api:v20261101T00000',
          deployment: { namespace: 'ams-shop' }
        },
        { image: 'pull.example/stranger/acme-web-api:v1', deployment: { namespace: 'acme-web' } }
      ]
    },
    deployment: {
      findMany: async () => [
        { image: 'pull.example/orchard-fra/eu-shop-api:v20261103T00000', namespace: 'eu-shop' }
      ]
    },
    release: { findMany: async () => [] },
    k8sWorkload: {
      findMany: async () => [
        { observedImage: 'pull.example/orchard-fra/eu-other-api:v20261101T00000' }
      ]
    },
    jobStep: { findMany: async () => [] }
  };
  const prune = new RegistryPruneService(
    prisma,
    { isLeader: () => true } as any,
    { canCoordinate: true } as any,
    registry()
  );
  const { owned: repositories, keep } = await prune.references();
  assert.deepEqual(repositories, ['orchard-fra/eu-shop-api', 'orchard/acme-web-api']);
  assert.ok(keep.get('orchard-fra/eu-other-api')?.tags.has('v20261101T00000'));
  assert.ok(keep.get('orchard/acme-web-api')?.tags.has('v20261102T00000'));
  assert.equal(keep.has('stranger/acme-web-api'), false);
  assert.equal(keep.has('orchard-ams/ams-shop-api'), false);
});

test('Harbor scans address the project of the image cluster', () => {
  const config = { registries: ['pull.example'], project: 'orchard-fra' };
  assert.equal(
    harborImageRef('pull.example/orchard-fra/eu-shop-api:v1', config)?.project,
    'orchard-fra'
  );
  assert.equal(harborImageRef('pull.example/orchard/eu-shop-api:v1', config), null);
});

test('a member project must differ from home and from every other member', () => {
  const others = [
    { id: 'home', name: 'Home', settings: {} },
    { id: 'fra', name: 'Frankfurt', settings: { registryProject: 'orchard-fra' } },
    { id: 'ams', name: 'Amsterdam', settings: {} }
  ];
  assert.match(
    registryProjectClash('ams', 'orchard', others, {})!,
    /home cluster's registry project/
  );
  assert.match(
    registryProjectClash('ams', 'tenants', others, { REGISTRY_PROJECT: 'Tenants' })!,
    /home cluster's registry project/
  );
  assert.match(registryProjectClash('ams', 'orchard-fra', others, {})!, /Frankfurt already uses/);
  assert.equal(registryProjectClash('fra', 'orchard-fra', others, {}), null);
  assert.equal(registryProjectClash('ams', 'orchard-ams', others, {}), null);
  assert.match(registryProjectClash('home', 'orchard-fra', others, {})!, /Frankfurt already uses/);
});
