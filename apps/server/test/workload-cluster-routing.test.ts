import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { ServiceUnavailableException } from '@nestjs/common';
import * as k8s from '@kubernetes/client-node';
import { K8sWorkloadService } from '../src/kubernetes/k8s-workload.service';
import { homeRegistry } from './support/home-registry';

function fakeKc(label: string, calls: string[], pods: { namespace: string; name: string }[] = []) {
  const core = {
    readNamespacedPod: async (name: string, namespace: string) => {
      calls.push(`${label}:read:${namespace}/${name}`);
      return { body: { metadata: { name, namespace } } };
    },
    listPodForAllNamespaces: async () => {
      calls.push(`${label}:list`);
      return {
        body: {
          items: pods.map((p) => ({
            metadata: { namespace: p.namespace, name: p.name, labels: { from: label } }
          }))
        }
      };
    }
  };
  return {
    makeApiClient: (type: unknown) => {
      if (type === k8s.CoreV1Api) return core;
      throw new Error(`unexpected client on ${label}`);
    }
  };
}

function service(opts: {
  homePods?: { namespace: string; name: string }[];
  memberPods?: { namespace: string; name: string }[];
  memberStatus?: string;
  namespaces?: Record<string, string>;
}) {
  const calls: string[] = [];
  const kubernetes = { kc: fakeKc('home', calls, opts.homePods) };
  const namespaces = opts.namespaces ?? {};
  const registry = homeRegistry(kubernetes, {
    namespaces,
    members: { fra: { kc: fakeKc('fra', calls, opts.memberPods), status: opts.memberStatus } }
  });
  const prisma = {
    environment: {
      findMany: async ({ where }: { where: { namespace: { in: string[] } } }) =>
        where.namespace.in
          .filter((ns) => namespaces[ns])
          .map((ns) => ({ namespace: ns, clusterId: namespaces[ns] }))
    }
  };
  const svc = new K8sWorkloadService(
    prisma as never,
    kubernetes as never,
    {} as never,
    {} as never,
    registry
  );
  return { svc, calls };
}

test('a pod in a member namespace is read from that member', async () => {
  const { svc, calls } = service({ namespaces: { 'tenant-fra': 'fra' } });
  await svc.getPod('web', 'tenant-fra');
  assert.deepEqual(calls, ['fra:read:tenant-fra/web']);
});

test('a pod in a home namespace never touches a member', async () => {
  const { svc, calls } = service({ namespaces: { 'tenant-fra': 'fra', 'tenant-home': 'home' } });
  await svc.getPod('web', 'tenant-home');
  assert.deepEqual(calls, ['home:read:tenant-home/web']);
});

test('a down member is a 503, never a fallback to home', async () => {
  const { svc, calls } = service({
    namespaces: { 'tenant-fra': 'fra' },
    memberStatus: 'unreachable'
  });
  await assert.rejects(() => svc.getPod('web', 'tenant-fra'), ServiceUnavailableException);
  assert.deepEqual(calls, []);
});

test('cluster-wide pod labels merge clusters and drop pods a member reports for namespaces it does not own', async () => {
  const { svc } = service({
    namespaces: { 'tenant-fra': 'fra', 'tenant-home': 'home' },
    homePods: [{ namespace: 'tenant-home', name: 'a' }],
    memberPods: [
      { namespace: 'tenant-fra', name: 'b' },
      { namespace: 'tenant-home', name: 'forged' },
      { namespace: 'kube-system', name: 'forged-platform' }
    ]
  });
  const labels = await svc.getAllPodLabels();
  assert.deepEqual([...labels.keys()].sort(), ['tenant-fra/b', 'tenant-home/a']);
  assert.equal(labels.get('tenant-fra/b')?.from, 'fra');
  assert.equal(labels.get('tenant-home/a')?.from, 'home');
});

test('cluster-wide pod labels skip a down member without failing', async () => {
  const { svc, calls } = service({
    namespaces: { 'tenant-fra': 'fra' },
    memberStatus: 'unreachable',
    homePods: [{ namespace: 'tenant-home', name: 'a' }]
  });
  const labels = await svc.getAllPodLabels();
  assert.deepEqual([...labels.keys()], ['tenant-home/a']);
  assert.deepEqual(calls, ['home:list']);
});
