import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException
} from '@nestjs/common';
import type { Cluster, Prisma } from '@prisma/client';
import * as k8s from '@kubernetes/client-node';
import { PrismaService } from '../prisma/prisma.service';
import { SecretCryptoService } from '../crypto/secret-crypto.service';
import { AuditService } from '../audit/audit.service';
import {
  ClusterRegistryService,
  HOME_CLUSTER,
  credentialFingerprint,
  parseMemberKubeConfig,
  type ClusterSettings
} from '../kubernetes/cluster-registry.service';
import {
  apiServerOf,
  ClusterIdentity,
  ClusterProbeService,
  describeProbeError
} from './cluster-probe.service';
import { ClusterHealthService, nextClusterState } from './cluster-health.service';
import { isPlaceableRow, placeabilityError } from './cluster-placement';
import { effectiveRegistryProject, registryProjectClash } from '../docker/registry-project';
import {
  ClusterView,
  CreateClusterBody,
  UpdateClusterBody,
  mergeClusterSettings,
  replaceClusterSettings,
  validateClusterId,
  validateClusterName,
  validateKubeconfig
} from './dto/cluster.dto';

type Counts = ClusterView['counts'];

type SettingsTx = Pick<Prisma.TransactionClient, 'cluster' | 'environment' | '$queryRaw'>;

function tally(rows: { clusterId: string; _count: { _all: number } }[]): Map<string, number> {
  return new Map(rows.map((r) => [r.clusterId, r._count._all]));
}

@Injectable()
export class ClustersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: ClusterRegistryService,
    private readonly crypto: SecretCryptoService,
    private readonly probe: ClusterProbeService,
    private readonly health: ClusterHealthService,
    private readonly audit: AuditService
  ) {}

  private async counts(): Promise<(id: string, isDefault: boolean) => Counts> {
    const [orgs, envs, nodes] = await Promise.all([
      this.prisma.organization.groupBy({ by: ['clusterId'], _count: { _all: true } }),
      this.prisma.environment.groupBy({ by: ['clusterId'], _count: { _all: true } }),
      this.prisma.node.groupBy({ by: ['clusterId'], _count: { _all: true } })
    ]);
    const o = tally(orgs as any);
    const e = tally(envs as any);
    const n = tally(nodes as any);
    return (id) => ({
      organizations: o.get(id) ?? 0,
      environments: e.get(id) ?? 0,
      nodes: n.get(id) ?? 0
    });
  }

  toView(row: Cluster, counts: Counts): ClusterView {
    const isHome = row.id === HOME_CLUSTER;
    return {
      id: row.id,
      name: row.name,
      isDefault: row.isDefault,
      isHome,
      auth: row.auth,
      apiServer: row.apiServer,
      status: isHome && !this.registry.home() ? 'unreachable' : row.status,
      statusMessage: row.statusMessage,
      kubernetesVersion: row.kubernetesVersion,
      lastSeenAt: row.lastSeenAt,
      settings: (row.settings ?? {}) as ClusterSettings,
      counts
    };
  }

  private async view(row: Cluster): Promise<ClusterView> {
    const counts = await this.counts();
    return this.toView(row, counts(row.id, row.isDefault));
  }

  private async findOrThrow(id: string): Promise<Cluster> {
    const row =
      typeof id === 'string' && id ? await this.prisma.cluster.findUnique({ where: { id } }) : null;
    if (!row) throw new NotFoundException('Cluster not found');
    return row;
  }

  async list(): Promise<{ clusters: ClusterView[] }> {
    const [rows, counts] = await Promise.all([
      this.prisma.cluster.findMany({ orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }] }),
      this.counts()
    ]);
    rows.sort((a, b) => Number(b.id === HOME_CLUSTER) - Number(a.id === HOME_CLUSTER));
    return { clusters: rows.map((r) => this.toView(r, counts(r.id, r.isDefault))) };
  }

  async get(id: string): Promise<ClusterView> {
    return this.view(await this.findOrThrow(id));
  }

  private requireEncryption(): void {
    if (!this.crypto.enabled) {
      throw new BadRequestException(
        "SECRETS_ENCRYPTION_KEY isn't set, and Orchard won't store a cluster kubeconfig in plaintext. Set it and restart the server first."
      );
    }
  }

  private async connect(
    raw: string
  ): Promise<{ kc: k8s.KubeConfig; identity: ClusterIdentity; apiServer: string | null }> {
    const kc = parseMemberKubeConfig(raw);
    const apiServer = apiServerOf(kc);
    let identity: ClusterIdentity;
    try {
      identity = await this.probe.identify(kc);
    } catch (err) {
      throw new BadRequestException(
        `Couldn't reach the cluster at ${apiServer ?? 'the kubeconfig server'}: ${describeProbeError(err)}`
      );
    }
    let missing: string[];
    try {
      missing = await this.probe.missingAccess(kc);
    } catch (err) {
      throw new BadRequestException(
        `Couldn't check what these credentials may do: ${describeProbeError(err)}`
      );
    }
    if (missing.length) {
      throw new BadRequestException({
        statusCode: 400,
        error: 'Bad Request',
        message: [
          ...missing.map((m) => `These credentials can't ${m}.`),
          'Install the orchard-member chart and use the kubeconfig it prints.'
        ],
        missing
      });
    }
    return { kc, identity, apiServer };
  }

  private async homeUid(): Promise<string | null> {
    const home = await this.prisma.cluster.findUnique({
      where: { id: HOME_CLUSTER },
      select: { kubeSystemUid: true }
    });
    if (home?.kubeSystemUid) return home.kubeSystemUid;
    const kc = this.registry.home();
    if (!kc) return null;
    try {
      return (await this.probe.identify(kc)).kubeSystemUid;
    } catch {
      return null;
    }
  }

  private async assertNotConnected(uid: string, exceptId: string | null): Promise<void> {
    const other = await this.prisma.cluster.findFirst({
      where: { kubeSystemUid: uid, ...(exceptId ? { id: { not: exceptId } } : {}) },
      select: { id: true, name: true }
    });
    if (other) {
      throw new ConflictException(
        `This kubeconfig points at a cluster that's already connected as ${other.name}`
      );
    }
    if (exceptId !== HOME_CLUSTER && (await this.homeUid()) === uid) {
      throw new ConflictException(
        'This kubeconfig points at the cluster Orchard runs in, which is already connected as the home cluster'
      );
    }
  }

  async create(body: CreateClusterBody, actorUserId: string | null): Promise<ClusterView> {
    const id = validateClusterId(body?.id);
    const name = validateClusterName(body?.name);
    const raw = validateKubeconfig(body?.kubeconfig);
    const { settings } = mergeClusterSettings({}, body?.settings);
    this.requireEncryption();
    if (await this.prisma.cluster.findUnique({ where: { id }, select: { id: true } })) {
      throw new ConflictException(`A cluster with id "${id}" already exists`);
    }
    const { kc, identity, apiServer } = await this.connect(raw);
    await this.assertNotConnected(identity.kubeSystemUid, null);
    const kubeconfig = this.crypto.encrypt(raw);
    const state = nextClusterState(
      { id, kubeSystemUid: null, kubernetesVersion: null },
      {
        ok: true,
        identity,
        isolation: await this.health.isolationOf(id, kc, settings, {
          subject: {
            clusterId: id,
            kubeSystemUid: identity.kubeSystemUid,
            credential: credentialFingerprint(kubeconfig)
          },
          mode: 'read'
        })
      }
    );
    let row: Cluster;
    try {
      row = await this.prisma.$transaction(async (tx) => {
        await this.guardRegistryProject(tx, id, null, settings);
        return tx.cluster.create({
          data: {
            id,
            name,
            isDefault: false,
            auth: 'kubeconfig',
            apiServer,
            kubeconfig,
            kubeSystemUid: state.kubeSystemUid,
            kubernetesVersion: state.kubernetesVersion,
            status: state.status,
            statusMessage: state.statusMessage,
            lastSeenAt: new Date(),
            settings: settings as any
          }
        });
      });
    } catch (err: any) {
      if (err?.code === 'P2002')
        throw new ConflictException(`A cluster with id "${id}" already exists`);
      throw err;
    }
    await this.registry.refresh();
    void this.audit.log({
      action: 'cluster.created',
      actorUserId,
      targetType: 'cluster',
      targetId: id,
      targetLabel: name,
      metadata: { status: row.status, kubernetesVersion: row.kubernetesVersion }
    });
    return this.view(row);
  }

  async update(
    id: string,
    body: UpdateClusterBody,
    actorUserId: string | null
  ): Promise<ClusterView> {
    const row = await this.findOrThrow(id);
    const data: Record<string, unknown> = {};
    const meta: Record<string, any> = {};
    if (body?.name !== undefined) {
      const name = validateClusterName(body.name);
      if (name !== row.name) {
        data.name = name;
        meta.name = [row.name, name];
      }
    }
    if (body?.settings !== undefined) {
      const { settings, changed } = replaceClusterSettings(
        (row.settings ?? {}) as ClusterSettings,
        body.settings
      );
      if (changed.length) {
        data.settings = settings;
        meta.settingsChanged = changed;
      }
    }
    if (body?.kubeconfig !== undefined) {
      if (row.id === HOME_CLUSTER) {
        throw new BadRequestException(
          "The home cluster uses the server's own credentials and can't be given a kubeconfig"
        );
      }
      const raw = validateKubeconfig(body.kubeconfig);
      this.requireEncryption();
      const { kc, identity, apiServer } = await this.connect(raw);
      if (row.kubeSystemUid && row.kubeSystemUid !== identity.kubeSystemUid) {
        throw new BadRequestException('This kubeconfig points at a different cluster');
      }
      await this.assertNotConnected(identity.kubeSystemUid, row.id);
      const kubeconfig = this.crypto.encrypt(raw);
      const state = nextClusterState(row, {
        ok: true,
        identity,
        isolation: await this.health.isolationOf(
          row.id,
          kc,
          (data.settings ?? row.settings ?? {}) as ClusterSettings,
          {
            subject: {
              clusterId: row.id,
              kubeSystemUid: identity.kubeSystemUid,
              credential: credentialFingerprint(kubeconfig)
            },
            mode: 'read'
          }
        )
      });
      Object.assign(data, {
        kubeconfig,
        apiServer,
        kubeSystemUid: state.kubeSystemUid,
        kubernetesVersion: state.kubernetesVersion,
        lastSeenAt: new Date(),
        ...(row.status === 'disabled'
          ? {}
          : { status: state.status, statusMessage: state.statusMessage })
      });
      meta.kubeconfigReplaced = true;
    }
    if (!Object.keys(data).length) return this.view(row);
    const projectTouched =
      data.settings !== undefined && (meta.settingsChanged ?? []).includes('registryProject');
    let updated = projectTouched
      ? await this.prisma.$transaction(async (tx) => {
          await this.guardRegistryProject(
            tx,
            row.id,
            (row.settings ?? {}) as ClusterSettings,
            data.settings as ClusterSettings
          );
          return tx.cluster.update({ where: { id: row.id }, data: data as any });
        })
      : await this.prisma.cluster.update({ where: { id: row.id }, data: data as any });
    await this.registry.refresh();
    if (
      projectTouched &&
      updated.id !== HOME_CLUSTER &&
      updated.status !== 'disabled' &&
      updated.status !== 'mismatch'
    ) {
      updated = await this.health.check(updated);
      await this.registry.refresh();
    }
    void this.audit.log({
      action: 'cluster.updated',
      actorUserId,
      targetType: 'cluster',
      targetId: row.id,
      targetLabel: updated.name,
      metadata: meta
    });
    return this.view(updated);
  }

  private async guardRegistryProject(
    tx: SettingsTx,
    clusterId: string,
    current: ClusterSettings | null,
    next: ClusterSettings
  ): Promise<void> {
    await tx.$queryRaw`SELECT id FROM clusters ORDER BY id FOR UPDATE`;
    const locked = current
      ? ((await tx.cluster.findUnique({ where: { id: clusterId }, select: { settings: true } }))
          ?.settings as ClusterSettings | null | undefined)
      : null;
    const before = current ? effectiveRegistryProject(clusterId, locked ?? current) : null;
    const after = effectiveRegistryProject(clusterId, next);
    if (current && before === after) return;
    if (before !== null) {
      const environments = await tx.environment.count({ where: { clusterId } });
      if (environments > 0) {
        throw new ConflictException(
          `This cluster runs ${environments} environment${environments === 1 ? '' : 's'} whose images live in the registry project ${before}. Changing the registry project would stop their pods from pulling their images, so it can't change while environments run on this cluster.`
        );
      }
    }
    if (!after) return;
    const others = await tx.cluster.findMany({ select: { id: true, name: true, settings: true } });
    const clash = registryProjectClash(
      clusterId,
      after,
      others.map((o) => ({ ...o, settings: o.settings as ClusterSettings | null }))
    );
    if (clash) throw new ConflictException(clash);
  }

  async makeDefault(id: string, actorUserId: string | null): Promise<ClusterView> {
    const homeConnected = Boolean(this.registry.home());
    const { row, previous } = await this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<
        {
          id: string;
          name: string;
          status: string;
          status_message: string | null;
          is_default: boolean;
          settings: unknown;
        }[]
      >`SELECT id, name, status, status_message, is_default, settings FROM clusters ORDER BY id FOR UPDATE`;
      const target = locked.find((r) => r.id === id);
      if (!target) throw new NotFoundException('Cluster not found');
      const previous = locked.filter((r) => r.is_default && r.id !== id).map((r) => r.id);
      const placement = {
        id: target.id,
        name: target.name,
        status: target.status,
        statusMessage: target.status_message,
        settings: target.settings
      };
      if (!isPlaceableRow(placement, homeConnected)) {
        throw new ConflictException(
          `${placeabilityError(placement)} It can't be the default until it is ready.`
        );
      }
      await tx.cluster.updateMany({
        where: { id: { not: id }, isDefault: true },
        data: { isDefault: false }
      });
      const row = await tx.cluster.update({ where: { id }, data: { isDefault: true } });
      return { row, previous };
    });
    await this.registry.refresh();
    if (previous.length) {
      void this.audit.log({
        action: 'cluster.default_changed',
        actorUserId,
        targetType: 'cluster',
        targetId: id,
        targetLabel: row.name,
        metadata: { from: previous }
      });
    }
    return this.view(row);
  }

  private notHome(id: string, verb: string): void {
    if (id === HOME_CLUSTER) throw new BadRequestException(`The home cluster can't be ${verb}`);
  }

  async disable(id: string, actorUserId: string | null): Promise<ClusterView> {
    this.notHome(id, 'disabled');
    const row = await this.findOrThrow(id);
    if (row.isDefault) {
      throw new ConflictException('Make another cluster the default before disabling this one');
    }
    if (row.status === 'disabled') return this.view(row);
    const updated = await this.prisma.cluster.update({
      where: { id },
      data: { status: 'disabled', statusMessage: null }
    });
    await this.registry.refresh();
    void this.audit.log({
      action: 'cluster.disabled',
      actorUserId,
      targetType: 'cluster',
      targetId: id,
      targetLabel: row.name,
      metadata: { from: row.status }
    });
    return this.view(updated);
  }

  async enable(id: string, actorUserId: string | null): Promise<ClusterView> {
    this.notHome(id, 'enabled');
    const row = await this.findOrThrow(id);
    if (row.status !== 'disabled') return this.view(await this.health.check(row, { force: true }));
    const pending = await this.prisma.cluster.update({
      where: { id },
      data: { status: 'connecting', statusMessage: null }
    });
    const checked = await this.health.check(pending, { force: true });
    await this.registry.refresh();
    void this.audit.log({
      action: 'cluster.enabled',
      actorUserId,
      targetType: 'cluster',
      targetId: id,
      targetLabel: row.name,
      metadata: { status: checked.status }
    });
    return this.view(checked);
  }

  async test(id: string): Promise<ClusterView> {
    const row = await this.findOrThrow(id);
    if (row.status === 'disabled') {
      throw new ConflictException('This cluster is disabled. Enable it to test it.');
    }
    return this.view(await this.health.check(row, { force: true }));
  }

  async remove(id: string, actorUserId: string | null): Promise<{ success: true }> {
    this.notHome(id, 'removed');
    const row = await this.findOrThrow(id);
    if (row.isDefault) {
      throw new ConflictException('Make another cluster the default before removing this one');
    }
    const [environments, organizations] = await Promise.all([
      this.prisma.environment.count({ where: { clusterId: id } }),
      this.prisma.organization.count({ where: { clusterId: id } })
    ]);
    if (environments > 0 || organizations > 0) {
      const parts = [
        organizations ? `${organizations} organization${organizations === 1 ? '' : 's'}` : null,
        environments ? `${environments} environment${environments === 1 ? '' : 's'}` : null
      ].filter(Boolean);
      throw new ConflictException(
        `${row.name} still has ${parts.join(' and ')} on it. Delete them, or empty the organizations, before removing the cluster.`
      );
    }
    try {
      await this.prisma.cluster.delete({ where: { id } });
    } catch (err: any) {
      if (err?.code === 'P2003') {
        throw new ConflictException(
          `${row.name} is still in use. Delete what runs on it before removing the cluster.`
        );
      }
      throw err;
    }
    await this.registry.refresh();
    void this.audit.log({
      action: 'cluster.deleted',
      actorUserId,
      targetType: 'cluster',
      targetId: id,
      targetLabel: row.name,
      metadata: { apiServer: row.apiServer }
    });
    return { success: true };
  }
}
