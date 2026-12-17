import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import * as k8s from '@kubernetes/client-node';
import { JobsSyncService } from '../src/jobs/jobs-sync.service';
import { K8sJobInformerService } from '../src/jobs/k8s-job-informer.service';
import { LABEL_JOB_ID, LABEL_RUN_ID } from '../src/jobs/jobs-orchestrator.service';
import { homeRegistry } from './support/home-registry';

const done = { conditions: [{ type: 'Complete', status: 'True' }] };

function k8sJob(namespace: string, name: string, labels: Record<string, string>, terminal = false) {
  return {
    metadata: { namespace, name, uid: `uid-${namespace}-${name}`, labels },
    status: terminal ? done : {}
  };
}

function cluster(label: string, calls: string[], jobs: unknown[] = []) {
  const batch = {
    listJobForAllNamespaces: async () => {
      calls.push(`${label}:listJobs`);
      return { body: { items: jobs } };
    },
    readNamespacedJob: async (name: string, namespace: string) => {
      calls.push(`${label}:readJob:${namespace}/${name}`);
      throw Object.assign(new Error('not found'), { statusCode: 404 });
    }
  };
  const core = {
    deleteNamespacedConfigMap: async (name: string, namespace: string) => {
      calls.push(`${label}:deleteConfigMap:${namespace}/${name}`);
    },
    deleteNamespacedSecret: async (name: string, namespace: string) => {
      calls.push(`${label}:deleteSecret:${namespace}/${name}`);
    }
  };
  return {
    makeApiClient: (type: unknown) => (type === k8s.BatchV1Api ? batch : core)
  };
}

function harness(opts: {
  memberJobs?: unknown[];
  memberStatus?: string;
  runs?: unknown[];
  jobs?: Record<string, string>;
  steps?: Record<string, string>;
}) {
  const calls: string[] = [];
  const namespaces = { 'tenant-fra': 'fra', 'tenant-home': 'home', 'other-fra': 'fra' };
  const registry = homeRegistry(
    { kc: cluster('home', calls) },
    {
      namespaces,
      members: {
        fra: { kc: cluster('fra', calls, opts.memberJobs), status: opts.memberStatus }
      }
    }
  );
  const jobs = opts.jobs ?? {};
  const steps = opts.steps ?? {};
  const prisma = {
    jobRun: {
      findMany: async () => opts.runs ?? [],
      findUnique: async ({ where }: { where: { id: string } }) =>
        ({ 'run-of-job-a': { jobId: 'job-a' }, 'run-of-job-b': { jobId: 'job-b' } })[where.id] ??
        null
    },
    jobRunStep: {
      findUnique: async ({ where }: { where: { k8sJobUid: string } }) =>
        steps[where.k8sJobUid]
          ? {
              id: 'step',
              status: 'succeeded',
              run: {
                id: 'run-1',
                status: 'succeeded',
                job: { project: { namespace: steps[where.k8sJobUid] } }
              }
            }
          : null,
      updateMany: async () => {
        calls.push('db:updateStep');
        return { count: 1 };
      }
    },
    job: {
      findUnique: async ({ where }: { where: { id: string } }) =>
        jobs[where.id] ? { id: where.id, project: { namespace: jobs[where.id] } } : null,
      findMany: async () => []
    }
  };
  const orchestrator = {
    deleteK8sJob: async (namespace: string, name: string) => {
      calls.push(`orchestrator:deleteJob:${namespace}/${name}`);
    },
    finishRun: async () => {
      calls.push('orchestrator:finishRun');
    }
  };
  const informer = {
    processJob: async (_type: string, job: any) => {
      calls.push(`informer:${job.metadata.namespace}/${job.metadata.name}`);
    }
  };
  const svc = new JobsSyncService(
    prisma as never,
    registry,
    { isLeader: () => true } as never,
    orchestrator as never,
    informer as never
  );
  return { svc, calls };
}

test('adoption on a member only touches namespaces that member owns', async () => {
  const { svc, calls } = harness({
    jobs: { 'job-a': 'tenant-fra', 'job-home': 'tenant-home' },
    memberJobs: [
      k8sJob('tenant-fra', 'orphan', { [LABEL_JOB_ID]: 'gone' }),
      k8sJob('tenant-home', 'forged-home', { [LABEL_JOB_ID]: 'gone' }),
      k8sJob('tenant-fra', 'borrowed', { [LABEL_JOB_ID]: 'job-home' }),
      k8sJob('tenant-fra', 'wrong-run', {
        [LABEL_JOB_ID]: 'job-a',
        [LABEL_RUN_ID]: 'run-of-job-b'
      }),
      k8sJob('tenant-fra', 'mine', { [LABEL_JOB_ID]: 'job-a' })
    ]
  });
  await svc.sweep();
  assert.ok(calls.includes('orchestrator:deleteJob:tenant-fra/orphan'));
  assert.ok(calls.includes('informer:tenant-fra/mine'));
  assert.ok(!calls.some((c) => c.includes('forged-home')));
  assert.ok(!calls.some((c) => c.includes('borrowed')));
  assert.ok(!calls.some((c) => c.includes('wrong-run')));
});

test('a run on a down member is left alone', async () => {
  const { svc, calls } = harness({
    memberStatus: 'unreachable',
    runs: [
      {
        id: 'r1',
        createdAt: new Date(0),
        startedAt: new Date(0),
        steps: [{ stepOrder: 1, status: 'running', k8sJobName: 'j', startedAt: new Date(0) }],
        job: {
          id: 'job-a',
          runTimeoutSeconds: 1,
          project: { id: 'p', namespace: 'tenant-fra', organizationId: 'o' }
        }
      }
    ]
  });
  await svc.sweep();
  assert.ok(!calls.includes('orchestrator:finishRun'));
  assert.ok(!calls.includes('db:updateStep'));
  assert.ok(!calls.some((c) => c.startsWith('fra:')));
});

test('finished-job cleanup on a member skips jobs whose run lives in another namespace', async () => {
  const kept = k8sJob('tenant-fra', 'kept', { [LABEL_JOB_ID]: 'job-a' }, true);
  const cleaned = k8sJob('tenant-fra', 'cleaned', { [LABEL_JOB_ID]: 'job-a' }, true);
  const { svc, calls } = harness({
    jobs: { 'job-a': 'tenant-fra' },
    memberJobs: [kept, cleaned],
    steps: { [kept.metadata.uid]: 'tenant-home', [cleaned.metadata.uid]: 'tenant-fra' }
  });
  await svc.sweep();
  assert.ok(calls.includes('orchestrator:deleteJob:tenant-fra/cleaned'));
  assert.ok(!calls.includes('orchestrator:deleteJob:tenant-fra/kept'));
});

test('the legacy home informer ignores jobs in member namespaces', async () => {
  const calls: string[] = [];
  const registry = homeRegistry({ kc: null }, { namespaces: { 'tenant-fra': 'fra' } });
  const prisma = {
    jobRunStep: {
      findUnique: async () => {
        calls.push('db:step');
        return null;
      }
    }
  };
  const orchestrator = {
    materializeCronRun: async () => {
      calls.push('materialize');
    }
  };
  const informer = new K8sJobInformerService(
    { kc: null } as never,
    prisma as never,
    { isLeader: () => true } as never,
    orchestrator as never,
    registry
  );
  await informer.processJob(
    'delete',
    k8sJob('tenant-fra', 'j', { [LABEL_JOB_ID]: 'job-a' }) as never
  );
  await informer.processJob('add', k8sJob('tenant-fra', 'j', { [LABEL_JOB_ID]: 'job-a' }) as never);
  assert.deepEqual(calls, []);
  await informer.processJob(
    'add',
    k8sJob('tenant-home', 'j', { [LABEL_JOB_ID]: 'job-a' }) as never
  );
  assert.deepEqual(calls, ['db:step', 'materialize']);
});
