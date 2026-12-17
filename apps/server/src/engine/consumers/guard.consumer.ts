import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { KubernetesService } from '../../kubernetes/kubernetes.service';
import { ClusterRegistryService, HOME_CLUSTER } from '../../kubernetes/cluster-registry.service';
import { AuditService } from '../../audit/audit.service';
import { EngineEventType, EngineObjectKey } from '../core/informer';
import { GuardKind, GuardManifest, fingerprint, missingLabels, specDrift } from '../guard/compare';
import { GuardCluster, GuardKey, K8sGuardCluster, statusOf } from '../guard/cluster';
import {
  DATABASE_PLATFORM_POLICY,
  TENANT_DENY_POLICY,
  clusterIngressNamespaces,
  cnpgOperatorNamespace,
  tenantIngressNamespaces
} from '../../kubernetes/security-policies';
import { DesiredObject, GuardDesired, PrismaGuardDesired } from '../guard/desired';
import { RestoreLimiter } from '../guard/restore-limiter';

export const GUARD_REASON = 'enforced by orchard';
export const GUARD_AUDIT_ACTION = 'security.policy.restored';

const SETTLE_MS = 10_000;
const CONFLICT_RETRY_MS = 5_000;
export const FULL_VERIFY_INTERVAL_MS = 30 * 60 * 1000;
export const ROLLOUT_DEFER_ALERT_MS = 20 * 60 * 1000;

type Outcome = 'ok' | 'pending';

const ADDRESS_BOUND_POLICIES = new Set([TENANT_DENY_POLICY, DATABASE_PLATFORM_POLICY]);

const VERIFIED_KINDS: GuardKind[] = ['NetworkPolicy', 'CiliumNetworkPolicy'];

interface Verdict {
  ok: boolean;
  specChanges: string[];
  labelChanges: string[];
}

export class RestorePending extends Error {}

function idOf(key: GuardKey): string {
  return `${key.kind}/${key.namespace}/${key.name}`;
}

@Injectable()
export class GuardConsumer implements OnModuleDestroy {
  private readonly logger = new Logger(GuardConsumer.name);

  protected desired: GuardDesired;

  protected cluster: GuardCluster;

  protected limiter = new RestoreLimiter();

  protected settleMs = SETTLE_MS;

  protected fullVerifyIntervalMs = FULL_VERIFY_INTERVAL_MS;

  protected rolloutDeferAlertMs = ROLLOUT_DEFER_ALERT_MS;

  protected now: () => number = () => Date.now();

  protected clusterAddresses: () => Promise<string[]>;

  private lastAddresses: string | null = null;

  private lastFullVerifyAt: number | null = null;

  private deferredSince: number | null = null;

  private verificationEpoch = 0;

  private checkInFlight: {
    promise: Promise<void>;
    rollForwardReady: boolean;
    epoch: number;
  } | null = null;

  private readonly firstDrift = new Map<string, number>();

  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();

  private readonly chains = new Map<string, Promise<Outcome>>();

  private readonly accepted = new Map<string, { desired: string; live: string }>();

  private readonly hints = new Map<string, GuardManifest>();

  private readonly members = new Map<string, GuardConsumer>();

  private clusterId = HOME_CLUSTER;

  constructor(
    private readonly prisma: PrismaService,
    private readonly kubernetes: KubernetesService,
    private readonly audit: AuditService,
    private readonly registry?: ClusterRegistryService
  ) {
    this.cluster = new K8sGuardCluster(() => {
      kubernetes.ensureKubeConfig();
      return kubernetes.kc!;
    });
    this.clusterAddresses = () => kubernetes.tenantExceptCidrs({ refresh: true });
    this.desired = new PrismaGuardDesired(
      prisma,
      () => kubernetes.isCiliumAvailable(),
      this.cluster,
      () => kubernetes.apiserverEndpoints(),
      () => kubernetes.tenantExceptCidrs(),
      HOME_CLUSTER,
      () => registry?.setting(HOME_CLUSTER, 'cnpgOperatorNamespace') ?? cnpgOperatorNamespace(),
      () =>
        registry ? clusterIngressNamespaces(registry, HOME_CLUSTER) : tenantIngressNamespaces()
    );
  }

  forCluster(clusterId: string): GuardConsumer {
    if (clusterId === this.clusterId) return this;
    if (clusterId === HOME_CLUSTER || this.clusterId !== HOME_CLUSTER) {
      throw new Error(`the guard for ${this.clusterId} cannot hand out ${clusterId}`);
    }
    let member = this.members.get(clusterId);
    if (!member) {
      member = new GuardConsumer(this.prisma, this.kubernetes, this.audit, this.registry);
      member.bindMember(clusterId);
      this.members.set(clusterId, member);
    }
    return member;
  }

  dropCluster(clusterId: string): void {
    const member = this.members.get(clusterId);
    if (!member) return;
    member.onModuleDestroy();
    this.members.delete(clusterId);
  }

  private bindMember(clusterId: string): void {
    const registry = this.registry;
    if (!registry) throw new Error(`no cluster registry to guard ${clusterId} with`);
    const kubernetes = this.kubernetes;
    this.clusterId = clusterId;
    this.cluster = new K8sGuardCluster(() => registry.require(clusterId));
    this.clusterAddresses = () => kubernetes.tenantExceptCidrs({ refresh: true, clusterId });
    this.desired = new PrismaGuardDesired(
      this.prisma,
      () => kubernetes.isCiliumAvailable(clusterId),
      this.cluster,
      () => kubernetes.apiserverEndpoints(clusterId),
      () => kubernetes.tenantExceptCidrs({ clusterId }),
      clusterId,
      () => registry.setting(clusterId, 'cnpgOperatorNamespace'),
      () => clusterIngressNamespaces(registry, clusterId)
    );
  }

  onModuleDestroy() {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    for (const member of this.members.values()) member.onModuleDestroy();
  }

  async onEvent(kind: GuardKind, type: EngineEventType, obj: GuardManifest): Promise<void> {
    const namespace = obj?.metadata?.namespace;
    const name = obj?.metadata?.name;
    if (!namespace || !name) return;
    const key: GuardKey = { kind, namespace, name };
    if (type !== 'delete') {
      const want = await this.desired.desired(key, obj);
      if (!want || this.verdict(key, want, obj).ok) {
        this.settled(key);
        return;
      }
    }
    const outcome = await this.enforce(key, obj);
    if (outcome === 'pending') {
      throw new RestorePending(
        `${kind} ${namespace}/${name} differs from what orchard enforces; restore pending`
      );
    }
  }

  async sweep(kind: GuardKind, seen: EngineObjectKey[]): Promise<void> {
    const live = new Set(seen.map((key) => `${key.namespace}/${key.name}`));
    const expected = await this.desired.expected(kind);
    for (const key of expected) {
      if (live.has(`${key.namespace}/${key.name}`)) continue;
      await this.enforce(key, null).catch((err) =>
        this.logger.warn(`could not check ${idOf(key)}: ${(err as Error)?.message ?? err}`)
      );
    }
  }

  onLeaderAcquired(): void {
    for (const member of this.members.values()) member.onLeaderAcquired();
    this.verificationEpoch += 1;
    this.lastFullVerifyAt = null;
    this.lastAddresses = null;
    this.deferredSince = null;
  }

  async checkTenantPolicies(
    opts: { rollForwardReady?: boolean; mismatchedReplicas?: string[] } = {}
  ): Promise<void> {
    const rollForwardReady = opts.rollForwardReady ?? true;
    while (this.checkInFlight) {
      const active = this.checkInFlight;
      await active.promise.catch(() => {});
      if (
        active.epoch === this.verificationEpoch &&
        (active.rollForwardReady || !rollForwardReady)
      ) {
        return;
      }
    }
    const epoch = this.verificationEpoch;
    const promise = this.runCheckTenantPolicies(rollForwardReady, epoch, opts.mismatchedReplicas);
    this.checkInFlight = { promise, rollForwardReady, epoch };
    try {
      await promise;
    } finally {
      if (this.checkInFlight?.promise === promise) this.checkInFlight = null;
    }
  }

  private logRollForwardDeferred(
    scope: 'full policy verification' | 'address-bound policy roll-forward',
    now: number,
    mismatchedReplicas?: string[]
  ): void {
    if (this.deferredSince === null) this.deferredSince = now;
    const elapsedMs = now - this.deferredSince;
    const detail = mismatchedReplicas?.length ? ` (${mismatchedReplicas.join(', ')})` : '';
    if (elapsedMs >= this.rolloutDeferAlertMs) {
      const mins = Math.round(elapsedMs / 60_000);
      this.logger.error(
        `still deferring ${scope} after ${mins}m because replicas disagree on policy config${detail}; check server and worker env parity`
      );
      return;
    }
    this.logger.log(`deferring ${scope} while replicas run different policy configs${detail}`);
  }

  private async runCheckTenantPolicies(
    rollForwardReady: boolean,
    epoch: number,
    mismatchedReplicas?: string[]
  ): Promise<void> {
    const addresses = (await this.clusterAddresses()).join(',');
    const now = this.now();
    if (rollForwardReady) this.deferredSince = null;
    const isPeriodic = this.lastFullVerifyAt !== null;
    const fullVerifyDue =
      this.lastFullVerifyAt === null || now - this.lastFullVerifyAt >= this.fullVerifyIntervalMs;
    const addressesChanged = this.lastAddresses !== null && this.lastAddresses !== addresses;

    if (fullVerifyDue) {
      if (rollForwardReady) {
        const ok = await this.verifyEverything(isPeriodic);
        if (ok && this.verificationEpoch === epoch) {
          this.lastFullVerifyAt = this.now();
          this.lastAddresses = addresses;
        }
        return;
      }
      this.logRollForwardDeferred('full policy verification', now, mismatchedReplicas);
    }

    const expected = await this.desired.expected('NetworkPolicy');
    if (addressesChanged) {
      if (rollForwardReady) {
        const keys = expected.filter((key) => ADDRESS_BOUND_POLICIES.has(key.name));
        this.logger.log(
          `cluster addresses changed; rolling ${keys.length} address-bound polic${keys.length === 1 ? 'y' : 'ies'} forward`
        );
        const ok = await this.rollForward(keys, false);
        if (ok && this.verificationEpoch === epoch) {
          this.lastAddresses = addresses;
        }
        return;
      }
      if (!fullVerifyDue) {
        this.logRollForwardDeferred('address-bound policy roll-forward', now, mismatchedReplicas);
      }
    }

    const live = await this.liveDenyPolicies();
    for (const key of expected) {
      if (key.name !== TENANT_DENY_POLICY || live?.has(key.namespace)) continue;
      await this.enforce(key, null).catch((err) =>
        this.logger.warn(`could not check ${idOf(key)}: ${(err as Error)?.message ?? err}`)
      );
    }
  }

  private async verifyEverything(periodic = false): Promise<boolean> {
    const keys: GuardKey[] = [];
    for (const kind of VERIFIED_KINDS) {
      keys.push(...(await this.desired.expected(kind)).filter((key) => key.kind === kind));
    }
    this.logger.log(`checking ${keys.length} guarded policies against what this server enforces`);
    return this.rollForward(keys, periodic);
  }

  private async rollForward(keys: GuardKey[], periodic = false): Promise<boolean> {
    let ok = true;
    for (const key of keys) {
      try {
        const outcome = await this.enforce(key, null, true, periodic);
        if (outcome !== 'ok') ok = false;
      } catch (err) {
        ok = false;
        this.logger.warn(`could not check ${idOf(key)}: ${(err as Error)?.message ?? err}`);
      }
    }
    return ok;
  }

  protected async liveDenyPolicies(): Promise<Set<string> | null> {
    return this.cluster.namespacesWithPolicy
      ? this.cluster.namespacesWithPolicy(TENANT_DENY_POLICY)
      : null;
  }

  enforce(
    key: GuardKey,
    hint: GuardManifest | null,
    rollForward = false,
    periodic = false
  ): Promise<Outcome> {
    const id = idOf(key);
    const prev = this.chains.get(id) ?? Promise.resolve<Outcome>('ok');
    const next = prev.then(
      () => this.runEnforce(key, hint, rollForward, periodic),
      () => this.runEnforce(key, hint, rollForward, periodic)
    );
    this.chains.set(id, next);
    const clear = () => {
      if (this.chains.get(id) === next) this.chains.delete(id);
    };
    next.then(clear, clear);
    return next;
  }

  private async runEnforce(
    key: GuardKey,
    hint: GuardManifest | null,
    rollForward = false,
    periodic = false
  ): Promise<Outcome> {
    const id = idOf(key);
    if (hint) this.hints.set(id, hint);
    const want = await this.desired.desired(key, hint ?? this.hints.get(id) ?? null);
    if (!want) {
      this.settled(key);
      return 'ok';
    }
    if (!(await this.cluster.namespaceActive(key.namespace))) {
      this.settled(key);
      return 'ok';
    }
    const live = await this.cluster.read(key);
    const verdict: Verdict =
      live.state === 'present'
        ? this.verdict(key, want, live.obj)
        : { ok: false, specChanges: ['deleted'], labelChanges: [] };
    if (verdict.ok) {
      this.settled(key);
      return 'ok';
    }

    const missingDeny =
      live.state === 'absent' && key.kind === 'NetworkPolicy' && key.name === TENANT_DENY_POLICY;
    if (missingDeny) {
      this.logger.error(
        `${id} is missing, so ${key.namespace} has no default-deny network policy; recreating it now`
      );
    }
    const urgent = missingDeny || rollForward;

    const now = this.now();
    const first = this.firstDrift.get(id) ?? now;
    this.firstDrift.set(id, first);
    if (!urgent && now - first < this.settleMs) {
      this.schedule(key, first + this.settleMs - now);
      return 'pending';
    }

    const gate = urgent
      ? { allowed: true, backingOff: false, retryAt: now }
      : this.limiter.check(id);
    if (!gate.allowed) {
      if (gate.backingOff) {
        this.logger.error(
          `${id} keeps being changed away from what orchard enforces; backing off, next restore at ${new Date(gate.retryAt).toISOString()}`
        );
      }
      this.schedule(key, gate.retryAt - now);
      return 'pending';
    }

    let written: GuardManifest;
    try {
      written =
        live.state === 'present'
          ? await this.cluster.replace(key, {
              ...want.manifest,
              metadata: {
                ...want.manifest.metadata,
                resourceVersion: live.obj.metadata?.resourceVersion
              }
            })
          : await this.cluster.create(key, want.manifest);
    } catch (err) {
      const code = statusOf(err);
      if (code === 409 || code === 404) {
        if (!rollForward) this.schedule(key, CONFLICT_RETRY_MS);
        return 'pending';
      }
      throw err;
    }

    this.firstDrift.delete(id);
    this.rememberNormalisation(key, want.manifest, written);
    if (rollForward && !missingDeny) {
      if (periodic && verdict.specChanges.length > 0) {
        this.logger.warn(
          `periodic verification reconciled drifted ${id} (${verdict.specChanges.join(', ')})`
        );
      } else {
        this.logger.log(`brought ${id} up to date with what this server enforces`);
      }
      return 'ok';
    }
    const state = this.limiter.record(id);

    const deleted = live.state === 'absent';
    if (verdict.specChanges.length === 0) {
      this.logger.log(
        `relabelled ${id} (${verdict.labelChanges.join(', ')}) so the guard keeps watching it`
      );
    } else {
      this.logger.warn(
        `restored ${id} (${deleted ? 'deleted' : verdict.specChanges.join(', ')}): ${GUARD_REASON}`
      );
      void this.audit.log({
        action: GUARD_AUDIT_ACTION,
        organizationId: want.scope.organizationId,
        projectId: want.scope.projectId,
        targetType: 'security_policy',
        targetLabel: `${key.kind} ${key.namespace}/${key.name}`,
        metadata: {
          kind: key.kind,
          namespace: key.namespace,
          name: key.name,
          change: deleted ? 'deleted' : 'modified',
          changed: deleted ? ['deleted'] : [...verdict.specChanges, ...verdict.labelChanges],
          reason: GUARD_REASON
        }
      });
    }
    if (state.backingOff) {
      this.logger.error(
        `${id} has been restored ${state.restores} times in the last hour; something keeps changing it. Backing off until ${new Date(state.nextAllowedAt).toISOString()}`
      );
    }
    return 'ok';
  }

  private verdict(key: GuardKey, want: DesiredObject, live: GuardManifest): Verdict {
    const id = idOf(key);
    let specChanges = specDrift(key.kind, want.manifest.spec, live.spec);
    if (specChanges.length > 0) {
      const known = this.accepted.get(id);
      if (
        known &&
        known.desired === fingerprint(key.kind, want.manifest.spec) &&
        known.live === fingerprint(key.kind, live.spec)
      ) {
        specChanges = [];
      }
    }
    const labelChanges = missingLabels(want.manifest.metadata?.labels, live.metadata?.labels).map(
      (label) => `metadata.labels.${label}`
    );
    return {
      ok: specChanges.length === 0 && labelChanges.length === 0,
      specChanges,
      labelChanges
    };
  }

  private rememberNormalisation(key: GuardKey, desired: GuardManifest, written: GuardManifest) {
    const id = idOf(key);
    const drift = specDrift(key.kind, desired.spec, written.spec);
    if (drift.length === 0) {
      this.accepted.delete(id);
      return;
    }
    this.accepted.set(id, {
      desired: fingerprint(key.kind, desired.spec),
      live: fingerprint(key.kind, written.spec)
    });
    this.logger.warn(
      `the apiserver stores ${id} differently from what orchard sends (${drift.join(', ')}); accepting its form`
    );
  }

  private schedule(key: GuardKey, delayMs: number) {
    const id = idOf(key);
    if (this.timers.has(id)) return;
    const timer = setTimeout(
      () => {
        this.timers.delete(id);
        void this.enforce(key, null).catch((err) =>
          this.logger.warn(`restore of ${id} failed: ${(err as Error)?.message ?? err}`)
        );
      },
      Math.max(0, delayMs) + 50
    );
    timer.unref?.();
    this.timers.set(id, timer);
  }

  private settled(key: GuardKey) {
    const id = idOf(key);
    this.firstDrift.delete(id);
    this.hints.delete(id);
    const timer = this.timers.get(id);
    if (timer) clearTimeout(timer);
    this.timers.delete(id);
  }
}
