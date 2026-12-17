import { Injectable, Logger } from '@nestjs/common';
import * as k8s from '@kubernetes/client-node';
import { SharedCache } from '../cache/shared-cache.service';
import { LeaseService } from '../coordination/lease.service';
import { ClusterRegistryService, HOME_CLUSTER } from '../kubernetes/cluster-registry.service';
import { errorMessage } from './doctor.types';
import type { EnforcementProof } from './isolation-prereqs';
import type { EnforcementVerdictStatus } from './selftest.enforcement';
import { SelfTestService } from './selftest.service';

export const ENFORCEMENT_TTL_MS = 24 * 60 * 60 * 1000;
export const ENFORCEMENT_REFRESH_MS = 20 * 60 * 60 * 1000;
export const ENFORCEMENT_RETRY_MS = 10 * 60 * 1000;
const IDENTITY_TIMEOUT_MS = 10_000;
const CLOCK_SKEW_MS = 5 * 60 * 1000;

export interface EnforcementSubject {
  clusterId: string;
  kubeSystemUid: string;
  credential: string | null;
}

export type EnforcementMode = 'read' | 'start' | 'force';

export interface EnforcementRecord {
  status: EnforcementVerdictStatus;
  reason: string;
  runId: string | null;
  finishedAt: string;
  credential: string | null;
}

export function enforcementKey(clusterId: string, kubeSystemUid: string): string {
  return `cluster-enforcement:v1:${clusterId}:${kubeSystemUid}`;
}

export function usableRecord(
  record: EnforcementRecord | null,
  subject: EnforcementSubject,
  now: number
): record is EnforcementRecord {
  if (!record || record.credential !== subject.credential) return false;
  const at = Date.parse(record.finishedAt);
  return Number.isFinite(at) && at - now < CLOCK_SKEW_MS && now - at < ENFORCEMENT_TTL_MS;
}

function sentence(text: string): string {
  const trimmed = text.trim();
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

export function describeRecord(record: EnforcementRecord): EnforcementProof {
  const run = `${record.runId ? `Isolation self-test ${record.runId}` : 'The isolation self-test'} (finished ${record.finishedAt})`;
  const base = { runId: record.runId, finishedAt: record.finishedAt };
  if (record.status === 'pass') {
    return {
      ...base,
      status: 'pass',
      message: `${run} proved enforcement: ${sentence(record.reason)}`
    };
  }
  if (record.status === 'fail') {
    return {
      ...base,
      status: 'fail',
      message: `${run} failed: ${sentence(record.reason)} Make sure k3s or RKE2 was not started with --disable-network-policy.`
    };
  }
  return {
    ...base,
    status: 'inconclusive',
    message: `${run} was inconclusive, so it does not count: ${sentence(record.reason)} It runs again within ${Math.round(ENFORCEMENT_RETRY_MS / 60_000)} minutes, or test the cluster to run it now.`
  };
}

const RUNNING: EnforcementProof = {
  status: 'pending',
  message: 'The isolation self-test is running on this cluster now; this updates when it finishes.'
};

const NOT_RUN: EnforcementProof = {
  status: 'pending',
  message:
    'The isolation self-test has not run on this cluster yet. It starts on the next health check.'
};

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms / 1000}s`)), ms);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

@Injectable()
export class EnforcementProofService {
  private readonly logger = new Logger(EnforcementProofService.name);

  private readonly running = new Map<string, Promise<void>>();

  now: () => number = () => Date.now();

  constructor(
    private readonly selftest: SelfTestService,
    private readonly cache: SharedCache,
    private readonly registry: ClusterRegistryService,
    private readonly lease: LeaseService
  ) {}

  subjectFor(clusterId: string): EnforcementSubject | null {
    const kubeSystemUid = this.registry.kubeSystemUid(clusterId);
    if (!kubeSystemUid) return null;
    return {
      clusterId,
      kubeSystemUid,
      credential: this.registry.credentialFingerprint(clusterId)
    };
  }

  async lookup(subject: EnforcementSubject): Promise<EnforcementRecord | null> {
    const record = await this.cache.get<EnforcementRecord>(
      enforcementKey(subject.clusterId, subject.kubeSystemUid)
    );
    return usableRecord(record, subject, this.now()) ? record : null;
  }

  async proof(
    subject: EnforcementSubject,
    mode: EnforcementMode = 'read'
  ): Promise<EnforcementProof> {
    try {
      const record = await this.lookup(subject);
      if (mode !== 'read' && this.due(record, mode)) this.start(subject);
      if (record?.status === 'pass') return describeRecord(record);
      if (this.running.has(subject.clusterId)) return RUNNING;
      return record ? describeRecord(record) : NOT_RUN;
    } catch (error) {
      return {
        status: 'inconclusive',
        message: `Orchard could not read the isolation self-test result: ${sentence(errorMessage(error))}`
      };
    }
  }

  isRunning(clusterId: string): boolean {
    return this.running.has(clusterId);
  }

  whenSettled(clusterId: string): Promise<void> {
    return this.running.get(clusterId) ?? Promise.resolve();
  }

  private due(record: EnforcementRecord | null, mode: EnforcementMode): boolean {
    if (mode === 'force' || !record) return true;
    const age = this.now() - Date.parse(record.finishedAt);
    return age >= (record.status === 'pass' ? ENFORCEMENT_REFRESH_MS : ENFORCEMENT_RETRY_MS);
  }

  start(subject: EnforcementSubject): boolean {
    const { clusterId } = subject;
    if (clusterId === HOME_CLUSTER || this.running.has(clusterId)) return false;
    if (!this.lease.canCoordinate || !this.registry.kc(clusterId)) return false;
    if (this.registry.kubeSystemUid(clusterId) !== subject.kubeSystemUid) return false;
    if (this.registry.credentialFingerprint(clusterId) !== subject.credential) return false;
    const task = this.run(subject)
      .catch((error) =>
        this.logger.warn(
          `isolation self-test on cluster ${clusterId} did not record a result: ${errorMessage(error)}`
        )
      )
      .finally(() => this.running.delete(clusterId));
    this.running.set(clusterId, task);
    return true;
  }

  private async run(subject: EnforcementSubject): Promise<void> {
    const record = await this.execute(subject);
    if (!record) return;
    await this.cache.set(
      enforcementKey(subject.clusterId, subject.kubeSystemUid),
      record,
      ENFORCEMENT_TTL_MS
    );
    const line = `isolation self-test on cluster ${subject.clusterId}: ${record.status} (${record.reason})`;
    if (record.status === 'pass') this.logger.log(line);
    else this.logger.warn(line);
  }

  private async execute(subject: EnforcementSubject): Promise<EnforcementRecord | null> {
    const conclude = (
      status: EnforcementVerdictStatus,
      reason: string,
      runId: string | null = null
    ): EnforcementRecord => ({
      status,
      reason,
      runId,
      finishedAt: new Date(this.now()).toISOString(),
      credential: subject.credential
    });
    try {
      const uid = await this.liveUid(subject.clusterId);
      if (uid !== subject.kubeSystemUid) {
        return conclude(
          'inconclusive',
          `the server's connection to this cluster reached kube-system uid ${uid}, not ${subject.kubeSystemUid}`
        );
      }
    } catch (error) {
      return conclude('inconclusive', `the cluster could not be reached: ${errorMessage(error)}`);
    }
    let started;
    try {
      started = this.selftest.start(null, { clusterId: subject.clusterId, scope: 'enforcement' });
    } catch (error) {
      this.logger.warn(
        `isolation self-test on cluster ${subject.clusterId} not started: ${errorMessage(error)}`
      );
      return null;
    }
    await this.selftest.whenDone(started.id);
    const run = this.selftest.get(started.id) ?? started;
    const verdict = run.enforcement ?? {
      status: 'inconclusive' as const,
      reason: run.error
        ? `the self-test failed: ${run.error}`
        : 'the self-test ended without a verdict'
    };
    return conclude(verdict.status, verdict.reason, run.id);
  }

  protected async liveUid(clusterId: string): Promise<string> {
    const { body } = await withTimeout(
      this.registry.require(clusterId).makeApiClient(k8s.CoreV1Api).readNamespace('kube-system'),
      IDENTITY_TIMEOUT_MS
    );
    const uid = body.metadata?.uid;
    if (!uid) throw new Error('the kube-system namespace has no uid');
    return uid;
  }
}
