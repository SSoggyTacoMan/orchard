import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { X509Certificate } from 'crypto';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { InstanceConfigService } from '../instance-config/instance-config.service';
import { EDGE } from '../instance-config/instance-config.sections';
import { LeaderElectionService } from '../events/leader-election.service';
import { ApplyQueueService } from '../apply/apply-queue.service';
import { ApplyExecutorService } from '../apply/apply-executor.service';
import { KubernetesService } from '../kubernetes/kubernetes.service';
import { gauge } from '../analytics/datadog';
import { CloudflareEdge, listReadiness } from './cloudflare-edge';
import { isPlainHost, normalizeHost } from './detect';
import {
  decideGate,
  GATE_KEYS,
  gateHash,
  recentReloads,
  renderGate,
  type GateData
} from './gate-render';
import { selectGate } from './gate';
import { EdgeEvents } from './edge-events';
import { EdgeVercelSync } from './edge-vercel-sync.service';
import { buildCloudflareRules, CUSTOM_PHASE, planRules, RATELIMIT_PHASE } from './cloudflare-rules';
import type { EdgePresets } from './edge.types';

export const EDGE_SYNC_OP = 'edge.sync';
export const EDGE_GATE_OP = 'edge.gate';
export const DEFAULT_EDGE_PORT = 8443;
export const DEFAULT_GATE_CONFIGMAP = 'network/orchard-edge';
export const DEFAULT_CERT_SECRET = 'network/orchard-edge-origin-pull';
const STATE_ID = 'edge';
const TICK_MS = 60_000;
const CERT_ACTIVE_POLL_MS = 3_000;
const CERT_ACTIVE_TRIES = 40;
const DAY_MS = 86_400_000;

function splitRef(value: string): { namespace: string; name: string } {
  const [namespace, name] = value.split('/');
  return { namespace, name };
}

export function firstPem(text: string): string | null {
  const match = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/.exec(text);
  return match ? `${match[0]}\n` : null;
}

export interface LeafCert {
  pem: string;
  key: string;
  serial: string;
  expiresAt: Date;
}

export function parseLeaf(crt: string, key: string): LeafCert | null {
  const pem = firstPem(crt);
  if (!pem || !key.includes('PRIVATE KEY')) return null;
  const x = new X509Certificate(pem);
  if (x.ca) return null;
  return { pem, key, serial: x.serialNumber, expiresAt: new Date(x.validTo) };
}

const ROW_SELECT = {
  id: true,
  ingressId: true,
  host: true,
  kind: true,
  provider: true,
  appliedProvider: true,
  lockMode: true,
  customHostnameId: true,
  rulesPaused: true,
  detectedPath: true,
  status: true,
  ingress: {
    select: {
      host: true,
      projectId: true,
      deploymentId: true,
      service: { select: { deploymentId: true } },
      project: { select: { organizationId: true } }
    }
  }
} satisfies Prisma.EdgeHostnameSelect;

type Row = Prisma.EdgeHostnameGetPayload<{ select: typeof ROW_SELECT }>;

export function dnsLeftCloudflare(row: { detectedPath: string | null; status: string }): boolean {
  return (
    row.status === 'checked' &&
    row.detectedPath !== null &&
    row.detectedPath !== 'cloudflare' &&
    row.detectedPath !== 'unknown'
  );
}

function liveHost(row: Row): string | null {
  const host = normalizeHost(row.host);
  if (normalizeHost(row.ingress.host) !== host || !isPlainHost(host)) return null;
  return host;
}

@Injectable()
export class EdgeSyncService implements OnModuleInit {
  private readonly logger = new Logger(EdgeSyncService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: InstanceConfigService,
    private readonly leader: LeaderElectionService,
    private readonly queue: ApplyQueueService,
    private readonly executor: ApplyExecutorService,
    private readonly kubernetes: KubernetesService,
    private readonly cf: CloudflareEdge,
    private readonly events: EdgeEvents,
    private readonly vercel: EdgeVercelSync
  ) {}

  onModuleInit(): void {
    this.executor.registerHandler(EDGE_SYNC_OP, async () => {
      await this.converge();
    });
    this.executor.registerHandler(EDGE_GATE_OP, async () => {
      await this.applyGate();
    });
  }

  private enabled(): boolean {
    return this.config.flag(EDGE, 'enabled');
  }

  private port(): number {
    const raw = Number((this.config.value(EDGE, 'edgePort') || '').trim());
    return Number.isInteger(raw) && raw > 0 && raw <= 65535 ? raw : DEFAULT_EDGE_PORT;
  }

  private gateRef() {
    return splitRef(
      (this.config.value(EDGE, 'gateConfigMap') || '').trim() || DEFAULT_GATE_CONFIGMAP
    );
  }

  private certRef() {
    return splitRef((this.config.value(EDGE, 'certSecret') || '').trim() || DEFAULT_CERT_SECRET);
  }

  async kick(): Promise<void> {
    await this.queue.enqueue({ dedupeKey: 'edge:sync', opType: EDGE_SYNC_OP });
    await this.queue.enqueue({ dedupeKey: 'edge:gate', opType: EDGE_GATE_OP });
  }

  @Interval(TICK_MS)
  async tick(): Promise<void> {
    if (!this.leader.isLeader()) return;
    await this.config.fresh();
    if (!this.enabled()) return;
    try {
      await this.kick();
    } catch (e) {
      this.logger.warn(`edge sync enqueue failed: ${(e as Error).message}`);
    }
  }

  private async state() {
    return this.prisma.edgeState.upsert({
      where: { id: STATE_ID },
      create: { id: STATE_ID },
      update: {}
    });
  }

  async readLeaf(): Promise<LeafCert | null> {
    const { namespace, name } = this.certRef();
    let secret: any;
    try {
      secret = (await this.kubernetes.getCoreV1Api().readNamespacedSecret(name, namespace)).body;
    } catch (e: any) {
      if ((e?.response?.statusCode ?? e?.statusCode) === 404) return null;
      throw e;
    }
    const crt = Buffer.from(secret?.data?.['tls.crt'] ?? '', 'base64').toString('utf8');
    const key = Buffer.from(secret?.data?.['tls.key'] ?? '', 'base64').toString('utf8');
    return parseLeaf(crt, key);
  }

  private async waitActive(certId: string): Promise<void> {
    for (let i = 0; i < CERT_ACTIVE_TRIES; i++) {
      const cert = await this.cf.aopCert(certId);
      if (cert?.status === 'active') return;
      await new Promise((r) => setTimeout(r, CERT_ACTIVE_POLL_MS));
    }
    throw new Error('origin pull certificate did not become active in time');
  }

  async syncCert(cfHosts: string[]): Promise<string | null> {
    const state = await this.state();
    const leaf = await this.readLeaf();
    if (!leaf) {
      throw new Error(
        `origin pull certificate secret ${this.certRef().namespace}/${this.certRef().name} is missing or not a leaf certificate`
      );
    }
    gauge(
      'orchard.edge.cert_days_left',
      Math.floor((leaf.expiresAt.getTime() - Date.now()) / DAY_MS)
    );

    let certId = state.cfCertId;
    if (state.cfCertSerial !== leaf.serial || !certId || !(await this.cf.aopCert(certId))) {
      const uploaded = await this.cf.uploadAopCert(leaf.pem, leaf.key);
      await this.waitActive(uploaded.id);
      const previous = state.cfCertId && state.cfCertId !== uploaded.id ? state.cfCertId : null;
      if (cfHosts.length > 0) {
        await this.cf.setAopAssociations(
          cfHosts.map((hostname) => ({ hostname, cert_id: uploaded.id, enabled: true }))
        );
      }
      await this.prisma.edgeState.update({
        where: { id: STATE_ID },
        data: {
          cfCertId: uploaded.id,
          cfCertSerial: leaf.serial,
          cfCertExpiresAt: leaf.expiresAt,
          cfCertPrevId: previous ?? state.cfCertPrevId
        }
      });
      this.logger.log(`edge origin pull certificate ${leaf.serial} uploaded as ${uploaded.id}`);
      certId = uploaded.id;
    }

    const fresh = await this.state();
    if (fresh.cfCertPrevId && fresh.cfCertPrevId !== certId) {
      try {
        await this.cf.deleteAopCert(fresh.cfCertPrevId);
        await this.prisma.edgeState.update({
          where: { id: STATE_ID },
          data: { cfCertPrevId: null }
        });
      } catch (e) {
        this.logger.warn(`old origin pull certificate not deleted yet: ${(e as Error).message}`);
      }
    }
    return certId;
  }

  async converge(): Promise<void> {
    await this.config.fresh();
    if (!this.enabled()) return;
    const errors: Error[] = [];
    if (this.cf.isConfigured()) {
      try {
        await this.convergeCloudflare();
      } catch (e) {
        errors.push(e as Error);
      }
    }
    if (this.vercel.isConfigured()) {
      try {
        this.events.emitEdge(await this.vercel.converge(this.config.flag(EDGE, 'killSwitch')));
      } catch (e) {
        errors.push(e as Error);
      }
    }
    if (errors.length > 0) throw errors[0];
  }

  async convergeCloudflare(): Promise<void> {
    const gate = selectGate(this.config.value(EDGE, 'gateAdapter'));
    const rows = await this.prisma.edgeHostname.findMany({ select: ROW_SELECT });
    const desired = new Map<string, Row>();
    for (const row of rows) {
      const host = liveHost(row);
      if (host && row.provider === 'cloudflare' && gate.supports().mtls) desired.set(host, row);
    }
    try {
      const listId = await this.cf.ensureList();
      const items = await this.cf.listItems(listId);
      const listed = new Map(items.map((i) => [i.hostname, i.id]));

      const toRemove = items.filter((i) => !desired.has(i.hostname));
      if (toRemove.length > 0) {
        await this.cf.removeListItems(
          listId,
          toRemove.map((i) => i.id)
        );
      }

      for (const row of rows) {
        if (row.provider === 'cloudflare' || !row.customHostnameId) continue;
        if (!dnsLeftCloudflare(row)) continue;
        await this.cf.deleteCustomHostname(row.customHostnameId);
        await this.prisma.edgeHostname.update({
          where: { id: row.id },
          data: { customHostnameId: null, customHostnameOk: null }
        });
      }

      const certId = await this.syncCert([...desired.keys()].filter((h) => listed.has(h)));
      await this.cf.ensureOriginRule(this.port());

      for (const [host, row] of desired) {
        if (row.kind !== 'saas') continue;
        const existing = row.customHostnameId ? null : await this.cf.findCustomHostname(host);
        if (!row.customHostnameId && !existing) {
          const created = await this.cf.createCustomHostname(host);
          await this.prisma.edgeHostname.update({
            where: { id: row.id },
            data: { customHostnameId: created.id, customHostnameOk: created.status === 'active' }
          });
        } else if (existing) {
          await this.prisma.edgeHostname.update({
            where: { id: row.id },
            data: { customHostnameOk: existing.status === 'active' }
          });
        }
      }

      const onList = new Set(listed.keys());
      const toAdd = [...desired.keys()].filter((h) => !listed.has(h));
      if (toAdd.length > 0 && certId) {
        const attached = new Map(
          (await this.cf.aopAssociations()).map((a) => [normalizeHost(a.hostname), a])
        );
        const { attach, ready } = listReadiness(toAdd, attached, certId, Date.now());
        if (attach.length > 0) {
          await this.cf.setAopAssociations(
            attach.map((hostname) => ({ hostname, cert_id: certId, enabled: true }))
          );
        }
        if (ready.length > 0) {
          await this.cf.addListItems(listId, ready);
          for (const host of ready) onList.add(host);
        }
      }

      const now = new Date();
      const changed: Row[] = [];
      for (const row of rows) {
        const host = liveHost(row);
        const applied =
          row.provider === 'cloudflare'
            ? host && desired.has(host) && onList.has(host) && certId
              ? 'cloudflare'
              : null
            : row.provider === 'vercel'
              ? row.appliedProvider
              : 'direct';
        if (applied !== row.appliedProvider) {
          await this.prisma.edgeHostname.update({
            where: { id: row.id },
            data: { appliedProvider: applied, appliedAt: now, applyError: null }
          });
          changed.push(row);
        }
      }
      this.events.emitEdge(changed.map((r) => r.ingress));
      await this.applyCloudflareRules(desired);
      await this.prisma.edgeState.update({
        where: { id: STATE_ID },
        data: { listId, syncedAt: now, syncError: null }
      });
      gauge('orchard.edge.sync_ok', 1);
    } catch (e) {
      const message = (e as Error).message;
      gauge('orchard.edge.sync_ok', 0);
      await this.prisma.edgeState.upsert({
        where: { id: STATE_ID },
        create: { id: STATE_ID, syncError: message },
        update: { syncError: message }
      });
      throw e;
    }
  }

  private async applyCloudflareRules(desired: Map<string, Row>): Promise<void> {
    const started = new Date();
    const byDeployment = new Map<string, string[]>();
    for (const [host, row] of desired) {
      if (row.rulesPaused) continue;
      const deploymentId = row.ingress.deploymentId ?? row.ingress.service?.deploymentId;
      if (!deploymentId) continue;
      byDeployment.set(deploymentId, [...(byDeployment.get(deploymentId) ?? []), host]);
    }
    const settings = await this.prisma.edgeSettings.findMany({
      where: { deploymentId: { in: [...byDeployment.keys()] } }
    });
    const apps = settings.map((row) => ({
      deploymentId: row.deploymentId,
      hosts: byDeployment.get(row.deploymentId) ?? [],
      presets: {
        attackMode: row.attackMode,
        botChallenge: row.botChallenge,
        managedWaf: row.managedWaf,
        blockCountries: row.blockCountries,
        rateLimit: row.rateLimit,
        ipAllow: row.ipAllow,
        ipDeny: row.ipDeny
      } satisfies EdgePresets
    }));
    const built = buildCloudflareRules(apps, this.config.flag(EDGE, 'killSwitch'));
    const ids = settings.map((r) => r.deploymentId);
    try {
      for (const [phase, rules] of [
        [CUSTOM_PHASE, built.custom],
        [RATELIMIT_PHASE, built.ratelimit]
      ] as const) {
        const current = await this.cf.phaseRules(phase);
        await this.cf.applyRulePlan(phase, planRules(current.rules, rules), current.rulesetId);
      }
    } catch (e) {
      this.logger.warn(`edge cloudflare rules failed: ${(e as Error).message}`);
      await this.prisma.edgeSettings.updateMany({
        where: { deploymentId: { in: ids } },
        data: {
          applyError: "Couldn't apply the rules on Cloudflare. Your instance admin can see why."
        }
      });
      throw e;
    }
    await this.prisma.edgeSettings.updateMany({
      where: { deploymentId: { in: ids }, updatedAt: { lte: started } },
      data: { appliedAt: new Date(), applyError: null }
    });
  }

  async applyGate(): Promise<void> {
    await this.config.fresh();
    if (!this.enabled()) return;
    const gate = selectGate(this.config.value(EDGE, 'gateAdapter'));
    if (gate.id !== 'haproxy') return;
    const rows = await this.prisma.edgeHostname.findMany({ select: ROW_SELECT });
    const live = rows.filter((r) => liveHost(r));
    const projects = await this.prisma.edgeVercelProject.findMany({
      where: { deployedHash: { not: null } }
    });
    const vercel = projects
      .filter((p) => p.originHost && p.tokenHash)
      .map((p) => ({
        originHost: p.originHost as string,
        tokenHash: p.tokenHash as string,
        domains: live
          .filter(
            (r) =>
              r.provider === 'vercel' &&
              r.appliedProvider === 'vercel' &&
              (r.ingress.deploymentId ?? r.ingress.service?.deploymentId) === p.deploymentId
          )
          .map((r) => ({ host: r.host, lockMode: r.lockMode }))
      }));
    const next = renderGate(
      live.map((r) => ({
        host: r.host,
        provider: r.provider,
        appliedProvider: r.appliedProvider,
        lockMode: r.lockMode
      })),
      vercel,
      this.config.flag(EDGE, 'killSwitch')
    );
    const state = await this.state();
    const prev = (state.gateData as GateData | null) ?? null;
    const now = new Date();
    const decision = decideGate({
      prev,
      next,
      prevHash: state.gateHash,
      lastAppliedAt: state.gateAppliedAt,
      reloads: state.gateReloads,
      now
    });
    gauge('orchard.edge.gate_reloads_hour', recentReloads(state.gateReloads, now).length);
    if (!decision.apply) return;

    const { namespace, name } = this.gateRef();
    const data: Record<string, string> = {};
    for (const key of GATE_KEYS) data[key] = next[key];
    await this.executor.ssaApply({
      apiVersion: 'v1',
      kind: 'ConfigMap',
      metadata: {
        name,
        namespace,
        labels: { 'app.kubernetes.io/managed-by': 'orchard', 'orchard.my/component': 'edge-gate' }
      },
      data
    } as any);
    await this.prisma.edgeState.update({
      where: { id: STATE_ID },
      data: {
        gateData: next as unknown as Prisma.InputJsonValue,
        gateHash: gateHash(next),
        gateAppliedAt: now,
        gateReloads: [...recentReloads(state.gateReloads, now), now]
      }
    });
    this.logger.log(`edge gate lists applied (${decision.reason})`);
  }
}
