import {
  BadRequestException,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  ServiceUnavailableException
} from '@nestjs/common';
import * as k8s from '@kubernetes/client-node';
import { createHash } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { SecretCryptoService } from '../crypto/secret-crypto.service';
import { KubernetesService } from './kubernetes.service';

export const HOME_CLUSTER = 'home';

export const CLUSTER_ID_PATTERN = /^[a-z]([a-z0-9-]{0,22}[a-z0-9])?$/;

export interface ClusterSettings {
  ingressClass?: string;
  storageClass?: string;
  certIssuer?: string;
  appDomain?: string;
  wildcardDomains?: string;
  wildcardTlsSourceNamespace?: string;
  publicExposureIp?: string;
  ingressCname?: string;
  publicHttpPort?: number;
  publicHttpsPort?: number;
  cnpgOperatorNamespace?: string;
  backupProxyEndpoint?: string;
  ciliumEnabled?: boolean;
  extraDenyCidrs?: string;
  tenantRuntimeClass?: string;
  publicDeploymentDomain?: string;
  registryProject?: string;
}

const SETTING_ENV: Record<keyof ClusterSettings, string> = {
  ingressClass: 'K8S_INGRESS_CLASS',
  storageClass: 'K8S_STORAGE_CLASS',
  certIssuer: 'CERT_CLUSTER_ISSUER',
  appDomain: 'APP_DOMAIN',
  wildcardDomains: 'PLATFORM_WILDCARD_DOMAINS',
  wildcardTlsSourceNamespace: 'WILDCARD_TLS_SOURCE_NAMESPACE',
  publicExposureIp: 'PUBLIC_EXPOSURE_IP',
  ingressCname: 'INGRESS_CNAME',
  publicHttpPort: 'PUBLIC_HTTP_PORT',
  publicHttpsPort: 'PUBLIC_HTTPS_PORT',
  cnpgOperatorNamespace: 'CNPG_OPERATOR_NAMESPACE',
  backupProxyEndpoint: 'BACKUP_PROXY_ENDPOINT',
  ciliumEnabled: 'CILIUM_ENABLED',
  extraDenyCidrs: 'PLATFORM_EXTRA_DENY_CIDRS',
  tenantRuntimeClass: 'TENANT_RUNTIME_CLASS',
  publicDeploymentDomain: 'PUBLIC_DEPLOYMENT_DOMAIN',
  registryProject: 'REGISTRY_PROJECT'
};

export const CLUSTER_SETTING_KEYS = Object.keys(SETTING_ENV) as (keyof ClusterSettings)[];

export const CLUSTER_LOCAL_SETTINGS = new Set<keyof ClusterSettings>([
  'appDomain',
  'wildcardDomains',
  'wildcardTlsSourceNamespace',
  'publicExposureIp',
  'ingressCname',
  'backupProxyEndpoint',
  'extraDenyCidrs',
  'publicDeploymentDomain',
  'registryProject'
]);

export type ClusterStatus = 'connecting' | 'ready' | 'unreachable' | 'mismatch' | 'disabled';

interface ClusterRuntime {
  id: string;
  name: string;
  isDefault: boolean;
  status: string;
  kubeSystemUid: string | null;
  settings: ClusterSettings;
  kc: k8s.KubeConfig | null;
  credentialStamp: string | null;
}

const REFRESH_MS = 30_000;
const PLATFORM_NAMESPACES = new Set([
  'kube-system',
  'kube-public',
  'kube-node-lease',
  'default',
  'orchard'
]);

export function credentialFingerprint(stored: string | null | undefined): string | null {
  if (!stored) return null;
  return createHash('sha256').update(stored).digest('hex').slice(0, 32);
}

export function parseMemberKubeConfig(raw: string): k8s.KubeConfig {
  const kc = new k8s.KubeConfig();
  try {
    kc.loadFromString(raw);
  } catch (err: any) {
    throw new BadRequestException(`kubeconfig could not be parsed: ${err?.message ?? err}`);
  }
  const context = kc.getCurrentContext();
  const ctx = kc.getContextObject(context);
  if (!ctx) throw new BadRequestException('kubeconfig has no current context');
  const cluster = kc.getCluster(ctx.cluster);
  if (!cluster?.server) throw new BadRequestException('kubeconfig context has no cluster server');
  const user = kc.getUser(ctx.user);
  if (!user) throw new BadRequestException('kubeconfig context has no user');
  if ((user as any).exec || (user as any).authProvider) {
    throw new BadRequestException(
      'kubeconfig users that run an exec or auth-provider plugin are not supported; use a token or client certificate'
    );
  }
  if (!user.token && !user.certData && !user.certFile && !user.password) {
    throw new BadRequestException('kubeconfig user has no token or client certificate');
  }
  if (user.certFile || user.keyFile || cluster.caFile) {
    throw new BadRequestException(
      'kubeconfig must embed certificates (client-certificate-data, certificate-authority-data), not reference files'
    );
  }
  return kc;
}

@Injectable()
export class ClusterRegistryService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ClusterRegistryService.name);

  private readonly clusters = new Map<string, ClusterRuntime>();

  private readonly namespaces = new Map<string, string>();

  private defaultId = HOME_CLUSTER;

  private timer: NodeJS.Timeout | null = null;

  private loaded = false;

  constructor(
    private readonly kubernetes: KubernetesService,
    private readonly prisma: PrismaService,
    private readonly crypto: SecretCryptoService
  ) {
    this.clusters.set(HOME_CLUSTER, {
      id: HOME_CLUSTER,
      name: 'Home',
      isDefault: true,
      status: 'ready',
      kubeSystemUid: null,
      settings: {},
      kc: null,
      credentialStamp: null
    });
  }

  async onModuleInit(): Promise<void> {
    await this.refresh();
    this.timer = setInterval(() => {
      void this.refresh();
    }, REFRESH_MS);
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async refresh(): Promise<void> {
    let rows;
    try {
      rows = await this.prisma.cluster.findMany();
    } catch (err: any) {
      this.logger.warn(`could not load clusters: ${err?.message ?? err}`);
      return;
    }
    const seen = new Set<string>([HOME_CLUSTER]);
    let defaultId = HOME_CLUSTER;
    for (const row of rows) {
      seen.add(row.id);
      if (row.isDefault) defaultId = row.id;
      const existing = this.clusters.get(row.id);
      const settings = (row.settings ?? {}) as ClusterSettings;
      if (row.id === HOME_CLUSTER) {
        this.clusters.set(HOME_CLUSTER, {
          id: HOME_CLUSTER,
          name: row.name,
          isDefault: row.isDefault,
          status: this.kubernetes.kc ? 'ready' : 'unreachable',
          kubeSystemUid: row.kubeSystemUid,
          settings,
          kc: null,
          credentialStamp: null
        });
        continue;
      }
      const stamp = row.kubeconfig ?? '';
      let kc = existing?.credentialStamp === stamp ? existing.kc : null;
      if (!kc && row.kubeconfig && row.status !== 'disabled') {
        try {
          kc = parseMemberKubeConfig(this.crypto.decrypt(row.kubeconfig));
        } catch (err: any) {
          this.logger.warn(`cluster ${row.id}: kubeconfig unusable: ${err?.message ?? err}`);
          kc = null;
        }
      }
      const usable = row.status !== 'disabled' && row.status !== 'mismatch';
      this.clusters.set(row.id, {
        id: row.id,
        name: row.name,
        isDefault: row.isDefault,
        status: row.status,
        kubeSystemUid: row.kubeSystemUid,
        settings,
        kc: usable ? kc : null,
        credentialStamp: stamp
      });
    }
    for (const id of [...this.clusters.keys()]) {
      if (!seen.has(id)) this.clusters.delete(id);
    }
    this.defaultId = defaultId;
    this.loaded = true;
  }

  get ready(): boolean {
    return this.loaded;
  }

  ids(): string[] {
    return [...this.clusters.keys()];
  }

  memberIds(): string[] {
    return this.ids().filter((id) => id !== HOME_CLUSTER);
  }

  usableIds(): string[] {
    return this.ids().filter((id) => this.kc(id) !== null);
  }

  defaultClusterId(): string {
    return this.defaultId;
  }

  has(clusterId: string): boolean {
    return this.clusters.has(clusterId);
  }

  name(clusterId: string): string {
    return this.clusters.get(clusterId)?.name ?? clusterId;
  }

  status(clusterId: string): string | null {
    return this.clusters.get(clusterId)?.status ?? null;
  }

  kubeSystemUid(clusterId: string): string | null {
    return this.clusters.get(clusterId)?.kubeSystemUid ?? null;
  }

  credentialFingerprint(clusterId: string): string | null {
    return credentialFingerprint(this.clusters.get(clusterId)?.credentialStamp);
  }

  home(): k8s.KubeConfig | null {
    return this.kubernetes.kc;
  }

  kc(clusterId: string): k8s.KubeConfig | null {
    if (clusterId === HOME_CLUSTER) return this.kubernetes.kc;
    return this.clusters.get(clusterId)?.kc ?? null;
  }

  require(clusterId: string): k8s.KubeConfig {
    const kc = this.kc(clusterId);
    if (!kc) {
      throw new ServiceUnavailableException({
        error: 'Kubernetes API not available',
        message:
          clusterId === HOME_CLUSTER
            ? "Kubeconfig couldn't be loaded. Check server logs for details."
            : `Cluster ${this.name(clusterId)} is not connected.`
      });
    }
    return kc;
  }

  async clusterOf(namespace: string | null | undefined): Promise<string> {
    if (!namespace || PLATFORM_NAMESPACES.has(namespace)) return HOME_CLUSTER;
    const cached = this.namespaces.get(namespace);
    if (cached) return cached;
    const env = await this.prisma.environment.findUnique({
      where: { namespace },
      select: { clusterId: true }
    });
    if (!env) return HOME_CLUSTER;
    this.namespaces.set(namespace, env.clusterId);
    return env.clusterId;
  }

  async kcFor(namespace: string | null | undefined): Promise<k8s.KubeConfig> {
    return this.require(await this.clusterOf(namespace));
  }

  async kcForOrNull(namespace: string | null | undefined): Promise<k8s.KubeConfig | null> {
    return this.kc(await this.clusterOf(namespace));
  }

  remember(namespace: string, clusterId: string): void {
    this.namespaces.set(namespace, clusterId);
  }

  forget(namespace: string): void {
    this.namespaces.delete(namespace);
  }

  async clusterForOrg(organizationId: string): Promise<string> {
    const org = await this.prisma.organization.findUniqueOrThrow({
      where: { id: organizationId },
      select: { clusterId: true }
    });
    return org.clusterId;
  }

  settings(clusterId: string): ClusterSettings {
    return this.clusters.get(clusterId)?.settings ?? {};
  }

  setting(clusterId: string, key: keyof ClusterSettings): string | undefined {
    const own = this.settings(clusterId)[key];
    if (own !== undefined && own !== null && own !== '') return String(own);
    if (clusterId !== HOME_CLUSTER && CLUSTER_LOCAL_SETTINGS.has(key)) return undefined;
    const env = process.env[SETTING_ENV[key]];
    return env === undefined || env === '' ? undefined : env;
  }

  async settingFor(
    namespace: string | null | undefined,
    key: keyof ClusterSettings
  ): Promise<string | undefined> {
    return this.setting(await this.clusterOf(namespace), key);
  }

  static envFor(key: keyof ClusterSettings): string {
    return SETTING_ENV[key];
  }
}
