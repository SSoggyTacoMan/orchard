import { Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { PrismaService } from '../prisma/prisma.service';
import { InstanceConfigService } from '../instance-config/instance-config.service';
import { EDGE, INGRESS } from '../instance-config/instance-config.sections';
import { LeaderElectionService } from '../events/leader-election.service';
import { gauge } from '../analytics/datadog';
import {
  EDGE_PROBE_PATH,
  httpsProbe,
  isProbeableAddress,
  lookupHost,
  normalizeHost,
  originAddresses,
  systemDns,
  type DnsLookup,
  type HttpProbe
} from './detect';
import { probeMatches } from './policy';
import type { EdgeProvider, LockMode } from './edge.types';
import { EdgeEvents, type EdgeEventTarget } from './edge-events';

export const EDGE_PROBE_INTERVAL_MS = 5 * 60_000;
const CONCURRENCY = 6;

export interface ProbeOutcome {
  ok: boolean;
  via: string | null;
  ms: number | null;
  error: string | null;
}

export interface ProbeTarget {
  host: string;
  provider: EdgeProvider;
  lockMode: LockMode;
  originHost: string | null;
}

export async function probeTarget(
  target: ProbeTarget,
  originIps: string[],
  dns: DnsLookup,
  probe: HttpProbe
): Promise<ProbeOutcome> {
  const front = target.host;
  const answers = await lookupHost(front, dns);
  const address = answers.addresses.find(isProbeableAddress);
  if (!address) {
    return { ok: false, via: null, ms: null, error: answers.error ?? `${front} doesn't resolve` };
  }
  const through = await probe(normalizeHost(front), address, EDGE_PROBE_PATH);
  if (through.error && !through.status) {
    return { ok: false, via: null, ms: through.ms, error: through.error };
  }
  if (!probeMatches(target.provider, through.via)) {
    const seen = through.via ? `arrived ${through.via}` : `answered ${through.status ?? 'nothing'}`;
    return {
      ok: false,
      via: through.via,
      ms: through.ms,
      error: `Traffic through ${target.provider === 'vercel' ? 'Vercel' : 'Cloudflare'} ${seen}.`
    };
  }
  if (target.lockMode === 'enforce') {
    const origin = originIps.find(isProbeableAddress);
    if (!origin) {
      return {
        ok: false,
        via: through.via,
        ms: through.ms,
        error: "Couldn't find the origin address to check that it refuses direct traffic."
      };
    }
    const directHost =
      target.provider === 'vercel' && target.originHost ? target.originHost : target.host;
    const direct = await probe(normalizeHost(directHost), origin, EDGE_PROBE_PATH);
    if (direct.status !== 403) {
      return {
        ok: false,
        via: through.via,
        ms: through.ms,
        error: `The origin still answers this domain directly (${direct.status ?? direct.error ?? 'no answer'}).`
      };
    }
  }
  return { ok: true, via: through.via, ms: through.ms, error: null };
}

@Injectable()
export class EdgeProbeService {
  private readonly logger = new Logger(EdgeProbeService.name);

  private readonly dns = systemDns();

  private running = false;

  private suspect: ((ingressIds: string[]) => Promise<unknown>) | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: InstanceConfigService,
    private readonly leader: LeaderElectionService,
    private readonly events: EdgeEvents
  ) {}

  @Interval(EDGE_PROBE_INTERVAL_MS)
  async tick(): Promise<void> {
    if (!this.leader.isLeader() || this.running) return;
    this.running = true;
    try {
      await this.config.fresh();
      if (!this.config.flag(EDGE, 'enabled')) return;
      await this.runAll(httpsProbe);
    } catch (e) {
      this.logger.warn(`edge probes failed: ${(e as Error).message}`);
    } finally {
      this.running = false;
    }
  }

  onLockFailing(handler: (ingressIds: string[]) => Promise<unknown>): void {
    this.suspect = handler;
  }

  async runFor(ingressIds: string[], probe: HttpProbe = httpsProbe): Promise<void> {
    if (ingressIds.length === 0) return;
    await this.runAll(probe, ingressIds);
  }

  async runAll(probe: HttpProbe, ingressIds?: string[]): Promise<void> {
    const rows = await this.prisma.edgeHostname.findMany({
      where: {
        provider: { not: 'direct' },
        ...(ingressIds ? { ingressId: { in: ingressIds } } : {})
      },
      select: {
        id: true,
        ingressId: true,
        host: true,
        provider: true,
        lockMode: true,
        probeOk: true,
        probeVia: true,
        probeError: true,
        ingress: {
          select: {
            host: true,
            projectId: true,
            deploymentId: true,
            service: { select: { deploymentId: true } },
            project: { select: { organizationId: true } }
          }
        }
      }
    });
    const changed: EdgeEventTarget[] = [];
    const failingLocks: string[] = [];
    const directTarget =
      (this.config.value(EDGE, 'directTarget') || '').trim() ||
      (this.config.value(INGRESS, 'cname') || '').trim() ||
      null;
    const origin = await originAddresses([directTarget, this.config.defaultPublicIp()], this.dns);

    const projects = await this.prisma.edgeVercelProject.findMany({
      select: { deploymentId: true, originHost: true }
    });
    const origins = new Map(
      projects.filter((p) => p.originHost).map((p) => [p.deploymentId, p.originHost as string])
    );
    let next = 0;
    const work = rows.filter((r) => normalizeHost(r.ingress.host) === normalizeHost(r.host));
    await Promise.all(
      Array.from({ length: Math.min(CONCURRENCY, work.length) }, async () => {
        while (next < work.length) {
          const row = work[next++];
          const outcome = await probeTarget(
            {
              host: row.host,
              provider: row.provider,
              lockMode: row.lockMode,
              originHost:
                origins.get(row.ingress.deploymentId ?? row.ingress.service?.deploymentId ?? '') ??
                null
            },
            origin.addresses,
            this.dns,
            probe
          );
          await this.prisma.edgeHostname.update({
            where: { id: row.id },
            data: {
              probeAt: new Date(),
              probeOk: outcome.ok,
              probeVia: outcome.via,
              probeMs: outcome.ms,
              probeError: outcome.error
            }
          });
          if (
            row.probeOk !== outcome.ok ||
            row.probeVia !== outcome.via ||
            row.probeError !== outcome.error
          ) {
            changed.push(row.ingress);
          }
          if (!outcome.ok && row.lockMode === 'enforce') failingLocks.push(row.ingressId);
          const tags = [`edge_host:${normalizeHost(row.host)}`, `edge_provider:${row.provider}`];
          gauge('orchard.edge.probe_ok', outcome.ok ? 1 : 0, tags);
          if (outcome.ms !== null) gauge('orchard.edge.probe_ms', outcome.ms, tags);
        }
      })
    );
    this.events.emitEdge(changed);
    if (failingLocks.length > 0 && this.suspect) {
      await this.suspect(failingLocks).catch((e: Error) =>
        this.logger.warn(`edge recheck after failed probes failed: ${e.message}`)
      );
    }
  }
}
