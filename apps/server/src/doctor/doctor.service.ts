import { Injectable, NotFoundException, Optional } from '@nestjs/common';
import type { Request } from 'express';
import { getClientIp } from '../auth/client-ip';
import { signupMode } from '../auth/signup-mode';
import { InstanceSettingsService } from '../instance-settings/instance-settings.service';
import { KubernetesService } from '../kubernetes/kubernetes.service';
import { ClusterRegistryService, HOME_CLUSTER } from '../kubernetes/cluster-registry.service';
import { KubeClusterReader, type ClusterReader } from './cluster-reader';
import { isolationOptionsFor, readIsolationFacts } from './isolation-prereqs';
import {
  PRIORITY_CLASS_NAME,
  evaluateAll,
  type DoctorInputs,
  type ProbeFact,
  type RequestFact
} from './doctor.checks';
import {
  errorMessage,
  fact,
  summarize,
  type DoctorCheck,
  type DoctorSummary,
  type Fact
} from './doctor.types';
import { SelfTestService, type SelfTestRun } from './selftest.service';
import { EnforcementProofService } from './enforcement-proof.service';

export interface DoctorReport {
  clusterId: string;
  generatedAt: string;
  summary: DoctorSummary;
  checks: DoctorCheck[];
  selftest: {
    id: string;
    finishedAt: string | null;
    summary: DoctorSummary;
    checks: DoctorCheck[];
  } | null;
}

const MISSING_CLUSTER = 'Kubernetes API not available (no kubeconfig loaded)';

const MEMBER_SKIPPED = 'Not checked on member clusters';

const METRICS_DEFAULT = 'http://victoriametrics.orchard-metrics.svc.cluster.local:8428';
const LOGS_DEFAULT = 'http://victorialogs.orchard-metrics.svc.cluster.local:9428';

export async function httpProbe(url: string, fetcher: typeof fetch = fetch): Promise<ProbeFact> {
  try {
    const res = await fetcher(url, { signal: AbortSignal.timeout(3000), redirect: 'manual' });
    return { ok: res.status < 500, detail: `HTTP ${res.status} from ${new URL(url).host}` };
  } catch (error) {
    return { ok: false, detail: errorMessage(error) };
  }
}

export function requestFact(
  req: Pick<Request, 'headers' | 'socket' | 'ip'> | null
): RequestFact | null {
  if (!req) return null;
  const forwarded = req.headers?.['x-forwarded-for'];
  return {
    socketAddress: req.socket?.remoteAddress ?? null,
    forwardedFor: (Array.isArray(forwarded) ? forwarded.join(',') : forwarded) || null,
    resolved: getClientIp(req as Request)
  };
}

@Injectable()
export class DoctorService {
  constructor(
    private readonly kubernetes: KubernetesService,
    private readonly settings: InstanceSettingsService,
    private readonly selftest: SelfTestService,
    private readonly registry: ClusterRegistryService,
    @Optional() private readonly proofs?: EnforcementProofService
  ) {}

  protected reader(clusterId: string = HOME_CLUSTER): ClusterReader | null {
    const kc = clusterId === HOME_CLUSTER ? this.kubernetes.kc : this.registry.kc(clusterId);
    return kc ? new KubeClusterReader(kc) : null;
  }

  private resolveCluster(clusterId: string | null | undefined): string {
    const id = (clusterId || '').trim() || HOME_CLUSTER;
    if (id !== HOME_CLUSTER && !this.registry.has(id)) {
      throw new NotFoundException('No such cluster');
    }
    return id;
  }

  protected fetcher: typeof fetch = (input, init) => fetch(input, init);

  async gather(
    req: Pick<Request, 'headers' | 'socket' | 'ip'> | null,
    env: Record<string, string | undefined> = process.env,
    clusterId: string = HOME_CLUSTER
  ): Promise<DoctorInputs> {
    if (clusterId !== HOME_CLUSTER) return this.gatherMember(clusterId, env);
    const reader = this.reader();
    const cluster = <T>(read: (r: ClusterReader) => Promise<T>): Promise<Fact<T>> =>
      reader ? fact(() => read(reader)) : Promise.resolve({ ok: false, error: MISSING_CLUSTER });
    const tenantClass = (env.TENANT_RUNTIME_CLASS || '').trim();
    const builderClass = (env.BUILDER_RUNTIME_CLASS || '').trim();
    const issuer = (env.CERT_CLUSTER_ISSUER || '').trim() || 'letsencrypt-prod';
    const metricsUrl = (env.VICTORIAMETRICS_URL || METRICS_DEFAULT).replace(/\/$/, '');
    const logsUrl = (env.VICTORIALOGS_URL || LOGS_DEFAULT).replace(/\/$/, '');

    const [
      apiGroups,
      daemonSets,
      nodes,
      namespaces,
      denyPolicies,
      quotas,
      tenantRuntimeClass,
      builderRuntimeClass,
      admission,
      priorityClass,
      clusterIssuer,
      settings,
      metrics,
      logs
    ] = await Promise.all([
      cluster((r) => r.apiGroups()),
      cluster((r) => r.daemonSets()),
      cluster((r) => r.nodes()),
      cluster((r) => r.managedNamespaces()),
      cluster((r) => r.denyPolicyNamespaces()),
      cluster((r) => r.quotas()),
      tenantClass ? cluster((r) => r.runtimeClassExists(tenantClass)) : Promise.resolve(null),
      builderClass ? cluster((r) => r.runtimeClassExists(builderClass)) : Promise.resolve(null),
      cluster((r) => r.admission()),
      cluster((r) => r.priorityClassExists(PRIORITY_CLASS_NAME)),
      cluster((r) => r.clusterIssuer(issuer)),
      fact(async () => ({
        signupMode: signupMode(),
        customDomainVerification: await this.settings.isCustomDomainVerificationRequired()
      })),
      fact(() => httpProbe(`${metricsUrl}/health`, this.fetcher)),
      fact(() => httpProbe(`${logsUrl}/health`, this.fetcher))
    ]);

    return {
      env,
      request: requestFact(req),
      apiGroups,
      daemonSets,
      nodes,
      namespaces,
      denyPolicies,
      quotas,
      tenantRuntimeClass,
      builderRuntimeClass,
      admission,
      priorityClass,
      issuer: clusterIssuer,
      settings,
      metrics,
      logs,
      selftest: this.lastSelfTest()
    };
  }

  private async gatherMember(
    clusterId: string,
    baseEnv: Record<string, string | undefined>
  ): Promise<DoctorInputs> {
    const reader = this.reader(clusterId);
    const missing = `Cluster ${this.registry.name(clusterId)} is not connected (${this.registry.status(clusterId) ?? 'unknown'})`;
    const cluster = <T>(read: (r: ClusterReader) => Promise<T>): Promise<Fact<T>> =>
      reader ? fact(() => read(reader)) : Promise.resolve({ ok: false, error: missing });
    const skipped = { ok: false, error: MEMBER_SKIPPED } as const;
    const issuer = this.registry.setting(clusterId, 'certIssuer');
    const { runtimeClass: tenantClass } = isolationOptionsFor(this.registry, clusterId);
    const env = {
      ...baseEnv,
      CERT_CLUSTER_ISSUER: issuer,
      TENANT_RUNTIME_CLASS: tenantClass ?? undefined
    };
    const proofs = this.proofs;
    const subject = proofs?.subjectFor(clusterId) ?? null;
    const enforcement = proofs && subject ? () => proofs.proof(subject, 'read') : undefined;

    const [
      apiGroups,
      daemonSets,
      nodes,
      namespaces,
      denyPolicies,
      quotas,
      tenantRuntimeClass,
      admission,
      clusterIssuer,
      isolation
    ] = await Promise.all([
      cluster((r) => r.apiGroups()),
      cluster((r) => r.daemonSets()),
      cluster((r) => r.nodes()),
      cluster((r) => r.managedNamespaces()),
      cluster((r) => r.denyPolicyNamespaces()),
      cluster((r) => r.quotas()),
      tenantClass ? cluster((r) => r.runtimeClassExists(tenantClass)) : Promise.resolve(null),
      cluster((r) => r.admission()),
      cluster(async (r) => (issuer ? r.clusterIssuer(issuer) : null)),
      cluster((r) => readIsolationFacts(r, { runtimeClass: tenantClass, enforcement }))
    ]);

    return {
      env,
      request: null,
      apiGroups,
      daemonSets,
      nodes,
      namespaces,
      denyPolicies,
      quotas,
      tenantRuntimeClass,
      builderRuntimeClass: null,
      admission,
      priorityClass: skipped,
      issuer: clusterIssuer,
      settings: skipped,
      metrics: skipped,
      logs: skipped,
      selftest: null,
      member: true,
      isolation,
      enforcement: isolation.ok ? (isolation.value.enforcement ?? null) : null
    };
  }

  async report(
    req: Pick<Request, 'headers' | 'socket' | 'ip'> | null,
    cluster?: string | null
  ): Promise<DoctorReport> {
    const clusterId = this.resolveCluster(cluster);
    const checks = evaluateAll(await this.gather(req, process.env, clusterId));
    return {
      clusterId,
      generatedAt: new Date().toISOString(),
      summary: summarize(checks),
      checks,
      selftest: clusterId === HOME_CLUSTER ? this.lastSelfTest() : null
    };
  }

  private lastSelfTest(): DoctorReport['selftest'] {
    const run: SelfTestRun | null = this.selftest.latestFinished();
    if (!run) return null;
    return {
      id: run.id,
      finishedAt: run.finishedAt,
      summary: run.summary,
      checks: run.checks
    };
  }
}
