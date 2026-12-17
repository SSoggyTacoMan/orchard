import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import {
  registerOwnedClasses,
  setGraftRecords,
  type GraftRecord
} from '../src/grafts/graft-registry';
import { ProjectsDoorV1, ProjectsDoorV2 } from '../src/grafts/doors/projects.door';
import { describeDoors } from '../src/grafts/doors';
import { ProjectsController } from '../src/projects/projects.controller';

const USERS: Record<string, { id: string }> = {
  clerk_alice: { id: 'u-alice' },
  'u-alice': { id: 'u-alice' },
  clerk_viewer: { id: 'u-viewer' },
  clerk_mallory: { id: 'u-mallory' }
};

const DEPLOYMENTS: Record<
  string,
  { id: string; namespace: string; projectId: string; createdByGraft: string | null }
> = {
  'dep-graft': { id: 'dep-graft', namespace: 'ns-a', projectId: 'p-a', createdByGraft: 'g' },
  'dep-user': { id: 'dep-user', namespace: 'ns-a', projectId: 'p-a', createdByGraft: null },
  'dep-other': { id: 'dep-other', namespace: 'ns-a', projectId: 'p-a', createdByGraft: 'other' }
};

function harness() {
  class Parent {}
  setGraftRecords([
    {
      id: 'g',
      dir: '/tmp/g',
      status: 'loaded',
      warnings: [],
      manifest: { capabilities: ['projects.read', 'projects.write'] }
    } as unknown as GraftRecord
  ]);
  registerOwnedClasses('g', [Parent]);

  const calls: string[] = [];
  const branchWrites: unknown[] = [];
  const access = (projectId: string, userId: string) => {
    if (projectId !== 'p-a') return null;
    if (userId === 'u-alice') return { canView: true, canEdit: true };
    if (userId === 'u-viewer') return { canView: true, canEdit: false };
    return null;
  };
  const services: Record<string, unknown> = {
    UsersService: {
      findByIdOrExternalAuthId: async (identifier: string) => USERS[identifier] ?? null
    },
    AuthorizationService: {
      requireProjectView: async (projectId: string, userId: string) => {
        const a = access(projectId, userId);
        if (!a?.canView) throw new NotFoundException('Project not found');
        return a;
      },
      requireProjectEdit: async (projectId: string, userId: string, action: string) => {
        const a = access(projectId, userId);
        if (!a?.canView) throw new NotFoundException('Project not found');
        if (!a.canEdit) throw new ForbiddenException(`Your role doesn't allow you to ${action}`);
        return a;
      }
    },
    DeploymentsService: {
      rebuildDeployment: async (id: string, user: string) => {
        calls.push(`rebuild:${id}:${user}`);
        return { id };
      },
      updateDeploymentImage: async (id: string, image: string, userId: string) => {
        calls.push(`image:${id}:${image}:${userId}`);
        return { id };
      },
      getDeploymentPods: async (id: string, userId?: string) => {
        calls.push(`pods:${id}:${userId}`);
        return [];
      }
    },
    ClusterRegistryService: {
      clusterOf: async () => 'home',
      kcFor: async () => {
        calls.push('kube');
        throw new Error('kube reached');
      }
    },
    K8sWorkloadService: {
      getPodLogs: async (pod: string) => {
        calls.push(`logs:${pod}`);
        return { logs: '' };
      }
    }
  };
  const moduleRef = {
    get: (cls: { name: string }) => {
      const svc = services[cls.name];
      if (!svc) throw new Error(`unexpected service ${cls.name}`);
      return svc;
    }
  };
  const prisma = {
    deployment: {
      findUnique: async ({ where }: { where: { id: string } }) => DEPLOYMENTS[where.id] ?? null,
      update: async (args: unknown) => {
        branchWrites.push(args);
        return args;
      }
    },
    k8sObject: {
      findFirst: async ({ where }: { where: { deploymentId: string; name: string } }) =>
        where.name === 'pod-1' ? { name: 'pod-1' } : null
    }
  };
  const v1 = new ProjectsDoorV1(new Parent(), moduleRef as never, prisma as never);
  const v2 = new ProjectsDoorV2(new Parent(), moduleRef as never, prisma as never);
  return { v1, v2, calls, branchWrites };
}

describe('projects@2 checks the acting user', () => {
  const outsiders = ['clerk_mallory', 'nobody'];

  test('exec, files, logs and console answer 404 to a user without project access', async () => {
    const { v2, calls } = harness();
    const attempts = (user: string) => [
      () => v2.execInPod('dep-graft', 'pod-1', 'id', user),
      () => v2.listPodFiles('dep-graft', 'pod-1', '/', user),
      () => v2.readPodFile('dep-graft', 'pod-1', '/etc/passwd', user),
      () => v2.writePodFile('dep-graft', 'pod-1', '/tmp/x', 'x', user),
      () => v2.deletePodFile('dep-graft', 'pod-1', '/tmp/x', user),
      () => v2.attachConsole('dep-graft', 'pod-1', user),
      () => v2.getPodLogs('dep-graft', 'pod-1', user),
      () => v2.getDeploymentPods('dep-graft', user),
      () => v2.getDeployment('dep-graft', user)
    ];
    for (const user of outsiders) {
      for (const attempt of attempts(user)) {
        await assert.rejects(attempt, NotFoundException);
      }
    }
    assert.deepEqual(calls, []);
  });

  test('authorization runs before input validation', async () => {
    const { v2 } = harness();
    await assert.rejects(
      () => v2.readPodFile('dep-graft', 'pod-1', 'relative', 'clerk_mallory'),
      NotFoundException
    );
    await assert.rejects(
      () => v2.execInPod('dep-graft', 'pod-1', '', 'clerk_mallory'),
      NotFoundException
    );
  });

  test('a viewer can read logs but cannot exec', async () => {
    const { v2, calls } = harness();
    await v2.getPodLogs('dep-graft', 'pod-1', 'clerk_viewer');
    await assert.rejects(
      () => v2.execInPod('dep-graft', 'pod-1', 'id', 'clerk_viewer'),
      ForbiddenException
    );
    await assert.rejects(
      () => v2.attachConsole('dep-graft', 'pod-1', 'clerk_viewer'),
      ForbiddenException
    );
    assert.deepEqual(calls, ['logs:pod-1']);
  });

  test('a project editor reaches the pod', async () => {
    const { v2, calls } = harness();
    await assert.rejects(
      () => v2.execInPod('dep-graft', 'pod-1', 'id', 'clerk_alice'),
      /kube reached/
    );
    await assert.rejects(
      () => v2.readPodFile('dep-graft', 'pod-1', '/etc/hostname', 'clerk_alice'),
      /kube reached/
    );
    assert.deepEqual(calls, ['kube', 'kube']);
  });

  test('an editor still cannot reach a deployment the graft did not create', async () => {
    const { v2, calls } = harness();
    for (const id of ['dep-user', 'dep-other']) {
      await assert.rejects(
        () => v2.execInPod(id, 'pod-1', 'id', 'clerk_alice'),
        /did not create deployment/
      );
    }
    await assert.rejects(
      () => v2.execInPod('missing', 'pod-1', 'id', 'clerk_alice'),
      NotFoundException
    );
    assert.deepEqual(calls, []);
  });
});

describe('rebuild and branch changes need graft ownership', () => {
  test('projects@2 refuses deployments the graft does not own', async () => {
    const { v2, calls, branchWrites } = harness();
    for (const id of ['dep-user', 'dep-other']) {
      await assert.rejects(
        () => v2.rebuildDeployment(id, 'clerk_alice'),
        /did not create deployment/
      );
      await assert.rejects(
        () => v2.setDeploymentBranch(id, 'main', 'clerk_alice'),
        /did not create deployment/
      );
    }
    assert.deepEqual(calls, []);
    assert.deepEqual(branchWrites, []);
  });

  test('projects@2 refuses a user without access with 404', async () => {
    const { v2, calls, branchWrites } = harness();
    await assert.rejects(
      () => v2.rebuildDeployment('dep-graft', 'clerk_mallory'),
      NotFoundException
    );
    await assert.rejects(
      () => v2.setDeploymentBranch('dep-graft', 'main', 'clerk_mallory'),
      NotFoundException
    );
    await assert.rejects(
      () => v2.setDeploymentBranch('dep-graft', 'main', 'clerk_viewer'),
      ForbiddenException
    );
    assert.deepEqual(calls, []);
    assert.deepEqual(branchWrites, []);
  });

  test('projects@2 rebuilds and rebranches its own deployment for an editor', async () => {
    const { v2, calls, branchWrites } = harness();
    await v2.setDeploymentBranch('dep-graft', 'feature/x', 'clerk_alice');
    await v2.rebuildDeployment('dep-graft', 'clerk_alice');
    assert.equal(branchWrites.length, 1);
    assert.deepEqual(calls, ['rebuild:dep-graft:clerk_alice']);
  });

  test('projects@1 refuses deployments the graft does not own', async () => {
    const { v1, calls, branchWrites } = harness();
    for (const id of ['dep-user', 'dep-other', 'missing']) {
      await assert.rejects(
        () => v1.rebuildDeployment(id, 'clerk_alice'),
        /did not create deployment/
      );
      await assert.rejects(() => v1.setDeploymentBranch(id, 'main'), /did not create deployment/);
    }
    assert.deepEqual(calls, []);
    assert.deepEqual(branchWrites, []);
    await v1.setDeploymentBranch('dep-graft', 'main');
    await v1.rebuildDeployment('dep-graft', 'clerk_alice');
    assert.equal(branchWrites.length, 1);
    assert.deepEqual(calls, ['rebuild:dep-graft:clerk_alice']);
  });
});

describe('updateDeploymentImage', () => {
  test('hands the service the internal user id, not the external one', async () => {
    const { v1, v2, calls } = harness();
    await v1.updateDeploymentImage('dep-graft', 'nginx:1', 'clerk_alice');
    await v2.updateDeploymentImage('dep-graft', 'nginx:2', 'clerk_alice');
    assert.deepEqual(calls, ['image:dep-graft:nginx:1:u-alice', 'image:dep-graft:nginx:2:u-alice']);
  });

  test('refuses an unknown or unauthorized user', async () => {
    const { v1, calls } = harness();
    await assert.rejects(
      () => v1.updateDeploymentImage('dep-graft', 'nginx:1', 'nobody'),
      NotFoundException
    );
    await assert.rejects(
      () => v1.updateDeploymentImage('dep-graft', 'nginx:1', 'clerk_mallory'),
      NotFoundException
    );
    assert.deepEqual(calls, []);
  });
});

test('projects@1 keeps its shape and projects@2 sits beside it', () => {
  const doors = describeDoors();
  assert.equal(doors['projects@1'].status, 'deprecated');
  assert.equal(doors['projects@1'].removeIn, '3.0.0');
  assert.equal(doors['projects@1'].methods.setDeploymentBranch, 2);
  assert.equal(doors['projects@1'].methods.rebuildDeployment, 0);
  assert.equal(doors['projects@1'].methods.execInPod, 3);
  assert.equal(doors['projects@2'].status, 'stable');
  assert.equal(doors['projects@2'].methods.setDeploymentBranch, 3);
  assert.equal(doors['projects@2'].methods.execInPod, 4);
  assert.ok(!('legacyExec' in doors['projects@1'].methods));
});

test('POST from-github ignores createdByGraft in the body', async () => {
  const seen: any[] = [];
  const controller = Object.create(ProjectsController.prototype) as any;
  controller.deployments = {
    createDeploymentFromGitHub: async (_id: string, data: any) => {
      seen.push(data);
      return { id: 'dep', services: [] };
    }
  };
  controller.ingress = { createAutoIngressForDeployment: async () => null };
  await controller.createDeploymentFromGitHub(
    'p-a',
    {
      name: 'web',
      gitConnectionId: 'conn',
      repoUrl: 'https://github.com/acme/web',
      branch: 'main',
      buildType: 'dockerfile',
      autoUrl: false,
      createdByGraft: 'g',
      composeStackId: 'stack',
      composeServiceName: 'svc',
      templateInstanceId: 'tpl'
    },
    { user: { sub: 'u-alice', email: 'a@example.test' } }
  );
  assert.equal(seen.length, 1);
  assert.equal(seen[0].name, 'web');
  for (const key of [
    'createdByGraft',
    'composeStackId',
    'composeServiceName',
    'templateInstanceId'
  ]) {
    assert.ok(!(key in seen[0]), `${key} reached the service`);
  }
});
