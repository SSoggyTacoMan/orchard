import { Injectable, Logger, Optional } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import type { Cluster } from '@prisma/client';
import * as k8s from '@kubernetes/client-node';
import { PrismaService } from '../prisma/prisma.service';
import { SecretCryptoService } from '../crypto/secret-crypto.service';
import { AuditService } from '../audit/audit.service';
import { LeaseService } from '../coordination/lease.service';
import { LeaderElectionService } from '../events/leader-election.service';
import {
  ClusterRegistryService,
  HOME_CLUSTER,
  credentialFingerprint,
  parseMemberKubeConfig,
  type ClusterSettings
} from '../kubernetes/cluster-registry.service';
import { isolationOptionsFor } from '../doctor/isolation-prereqs';
import {
  EnforcementProofService,
  type EnforcementMode,
  type EnforcementSubject
} from '../doctor/enforcement-proof.service';
import {
  effectiveRegistryProject,
  REGISTRY_PROJECT_GAP,
  registryProjectGap
} from '../docker/registry-project';
import { ClusterIdentity, ClusterProbeService, describeProbeError } from './cluster-probe.service';

export const CLUSTER_PROBE_INTERVAL_MS = 30_000;

export type IsolationOutcome = { gaps: string[] } | { error: string } | null;

export interface IsolationProof {
  subject: EnforcementSubject;
  mode: EnforcementMode;
}

export type ProbeOutcome =
  | { ok: true; identity: ClusterIdentity; isolation: IsolationOutcome }
  | { ok: false; error: string };

export function isolationMessage(isolation: IsolationOutcome): string | null {
  if (!isolation) return null;
  if ('error' in isolation) {
    return `Orchard couldn't verify tenant isolation on this cluster, so no organization can be placed on it yet: ${isolation.error}`;
  }
  if (!isolation.gaps.length) return null;
  return [
    'Not ready for organizations yet. This cluster is missing:',
    ...isolation.gaps
  ].join('\n');
}

export interface NextClusterState {
  status: string;
  statusMessage: string | null;
  kubeSystemUid: string | null;
  kubernetesVersion: string | null;
  seen: boolean;
}

export function nextClusterState(
  row: Pick<Cluster, 'id' | 'kubeSystemUid' | 'kubernetesVersion'>,
  outcome: ProbeOutcome
): NextClusterState {
  if ('error' in outcome) {
    return {
      status: 'unreachable',
      statusMessage: outcome.error,
      kubeSystemUid: row.kubeSystemUid,
      kubernetesVersion: row.kubernetesVersion,
      seen: false
    };
  }
  const { kubeSystemUid, kubernetesVersion } = outcome.identity;
  if (row.kubeSystemUid && row.kubeSystemUid !== kubeSystemUid) {
    if (row.id === HOME_CLUSTER) {
      return {
        status: 'ready',
        statusMessage: `kube-system uid is ${kubeSystemUid}, but ${row.kubeSystemUid} was recorded for this cluster`,
        kubeSystemUid: row.kubeSystemUid,
        kubernetesVersion,
        seen: true
      };
    }
    return {
      status: 'mismatch',
      statusMessage: `These credentials now reach a different cluster (kube-system uid ${kubeSystemUid}, expected ${row.kubeSystemUid}). Orchard stopped using it until a kubeconfig for the original cluster is saved.`,
      kubeSystemUid: row.kubeSystemUid,
      kubernetesVersion: row.kubernetesVersion,
      seen: false
    };
  }
  const blocked = isolationMessage(outcome.isolation);
  return {
    status: blocked ? 'connecting' : 'ready',
    statusMessage: blocked,
    kubeSystemUid,
    kubernetesVersion,
    seen: true
  };
}

@Injectable()
export class ClusterHealthService {
  private readonly logger = new Logger(ClusterHealthService.name);

  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: ClusterRegistryService,
    private readonly crypto: SecretCryptoService,
    private readonly probe: ClusterProbeService,
    private readonly audit: AuditService,
    private readonly lease: LeaseService,
    private readonly leader: LeaderElectionService,
    @Optional() private readonly proofs?: EnforcementProofService
  ) {}

  canProbe(): boolean {
    return this.lease.canCoordinate && this.leader.isLeader();
  }

  @Interval(CLUSTER_PROBE_INTERVAL_MS)
  async tick(): Promise<void> {
    if (this.running || !this.canProbe()) return;
    this.running = true;
    try {
      const rows = await this.prisma.cluster.findMany({
        where: { status: { notIn: ['disabled', 'mismatch'] } }
      });
      for (const row of rows) {
        await this.check(row).catch((err) =>
          this.logger.warn(`cluster ${row.id}: health check failed: ${err?.message ?? err}`)
        );
      }
    } catch (err: any) {
      this.logger.warn(`cluster health pass failed: ${err?.message ?? err}`);
    } finally {
      this.running = false;
    }
  }

  kubeconfigFor(row: Pick<Cluster, 'id' | 'kubeconfig'>): k8s.KubeConfig {
    if (row.id === HOME_CLUSTER) {
      const home = this.registry.home();
      if (!home) throw new Error("the server's own kubeconfig isn't loaded");
      return home;
    }
    if (!row.kubeconfig) throw new Error('no kubeconfig is stored for this cluster');
    return parseMemberKubeConfig(this.crypto.decrypt(row.kubeconfig));
  }

  async probeRow(
    row: Pick<Cluster, 'id' | 'kubeconfig' | 'kubeSystemUid'>,
    mode: EnforcementMode = 'read'
  ): Promise<ProbeOutcome> {
    let kc: k8s.KubeConfig;
    try {
      kc = this.kubeconfigFor(row);
    } catch (err: any) {
      return { ok: false, error: `kubeconfig unusable: ${err?.message ?? err}` };
    }
    let identity: ClusterIdentity;
    try {
      identity = await this.probe.identify(kc);
    } catch (err) {
      return { ok: false, error: describeProbeError(err) };
    }
    const pinned = !row.kubeSystemUid || row.kubeSystemUid === identity.kubeSystemUid;
    const proof: IsolationProof = {
      subject: {
        clusterId: row.id,
        kubeSystemUid: identity.kubeSystemUid,
        credential: credentialFingerprint(row.kubeconfig)
      },
      mode: pinned ? mode : 'read'
    };
    return { ok: true, identity, isolation: await this.isolationOf(row.id, kc, undefined, proof) };
  }

  async isolationOf(
    clusterId: string,
    kc: k8s.KubeConfig,
    settings?: ClusterSettings,
    proof?: IsolationProof
  ): Promise<IsolationOutcome> {
    if (clusterId === HOME_CLUSTER) return null;
    const runtimeClass = settings
      ? (settings.tenantRuntimeClass ?? '').trim() ||
        (process.env.TENANT_RUNTIME_CLASS ?? '').trim() ||
        null
      : isolationOptionsFor(this.registry, clusterId).runtimeClass;
    const registryGap = settings
      ? effectiveRegistryProject(clusterId, settings)
        ? null
        : REGISTRY_PROJECT_GAP
      : registryProjectGap(this.registry, clusterId);
    const proofs = this.proofs;
    const enforcement = proof && proofs ? () => proofs.proof(proof.subject, proof.mode) : undefined;
    try {
      const gaps = await this.probe.isolationGaps(kc, runtimeClass, enforcement);
      return { gaps: registryGap ? [...gaps, registryGap] : gaps };
    } catch (err) {
      return { error: describeProbeError(err) };
    }
  }

  async check(row: Cluster, opts: { force?: boolean } = {}): Promise<Cluster> {
    if (row.status === 'disabled') return row;
    if (row.status === 'mismatch' && !opts.force) return row;
    const before = { ...row };
    const mode: EnforcementMode = opts.force ? 'force' : this.canProbe() ? 'start' : 'read';
    const outcome = await this.probeRow(row, mode);
    const next = nextClusterState(row, outcome);
    const now = new Date();
    const changed =
      next.status !== row.status ||
      next.statusMessage !== row.statusMessage ||
      next.kubeSystemUid !== row.kubeSystemUid;
    if (!changed) {
      if (!next.seen) return row;
      const seen = { lastSeenAt: now, kubernetesVersion: next.kubernetesVersion };
      await this.prisma.cluster.updateMany({
        where: { id: row.id, status: row.status },
        data: seen
      });
      return { ...row, ...seen };
    }
    const data = {
      status: next.status,
      statusMessage: next.statusMessage,
      kubeSystemUid: next.kubeSystemUid,
      ...(next.seen ? { lastSeenAt: now, kubernetesVersion: next.kubernetesVersion } : {})
    };
    const written = await this.prisma.cluster.updateMany({
      where: { id: row.id, updatedAt: row.updatedAt },
      data
    });
    if (written.count === 0) {
      return (await this.prisma.cluster.findUnique({ where: { id: row.id } })) ?? row;
    }
    await this.registry.refresh();
    this.reportTransition(before, next);
    return { ...before, ...data };
  }

  private reportTransition(row: Cluster, next: NextClusterState): void {
    const action = transitionAction(row.status, next.status);
    if (!action) return;
    if (action === 'cluster.recovered') this.logger.log(`cluster ${row.id} is ready again`);
    else this.logger.warn(`cluster ${row.id} is ${next.status}: ${next.statusMessage ?? ''}`);
    void this.audit.log({
      action,
      targetType: 'cluster',
      targetId: row.id,
      targetLabel: row.name,
      metadata: { from: row.status, to: next.status, message: next.statusMessage }
    });
  }
}

export function transitionAction(from: string, to: string): string | null {
  if (from === to) return null;
  if (to === 'mismatch') return 'cluster.mismatch';
  if (from === 'ready' && to === 'unreachable') return 'cluster.unreachable';
  if (from === 'ready' && to === 'connecting') return 'cluster.isolation_missing';
  if (to === 'ready' && from !== 'connecting' && from !== 'disabled') return 'cluster.recovered';
  return null;
}
