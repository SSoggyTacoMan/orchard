import { tenantIngressAnnotations } from '../kubernetes/ingress-annotations';
import {
  Injectable,
  NotFoundException,
  BadRequestException,
  Inject,
  forwardRef,
  Logger,
  OnModuleInit
} from '@nestjs/common';
import * as dns from 'dns';
import { promisify } from 'util';
import { randomUUID, randomBytes } from 'crypto';
import * as bcrypt from 'bcrypt';
import { Prisma, IngressProtectionMode } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { KubernetesService } from '../kubernetes/kubernetes.service';
import { K8sNetworkService } from '../kubernetes/k8s-network.service';
import { UsersService } from '../users/users.service';
import { AuthorizationService } from '../auth/authorization.service';
import { normalizeBypassPath } from '../auth/protection.service';
import { AuditService } from '../audit/audit.service';
import { ProjectAccessService } from './project-access.service';
import { beginHostClaim } from './host-claim';
import { DeploymentsService } from './deployments.service';
import { FaviconService } from './favicon.service';
import { ProjectsService } from './projects.service';
import { generatedHostLabel } from './generated-host';
import { autoUrlProtection, type AutoUrlChoice } from './auto-url';
import {
  formatSlug,
  scrubIngress,
  ingressTlsEnabled,
  ingressPublicUrl,
  truncateK8sName,
  clusterWildcardDomains,
  desiredWildcardTls,
  setPublicPortsResolver,
  OWN_CERT_PREFIX,
  type PublicPorts,
  type WildcardDomain
} from './projects.utils';
import { ClusterRegistryService, HOME_CLUSTER } from '../kubernetes/cluster-registry.service';
import { InstanceConfigService } from '../instance-config/instance-config.service';
import { INGRESS } from '../instance-config/instance-config.sections';
import { SecretCryptoService } from '../crypto/secret-crypto.service';

const MEMBER_NAMESPACE_REFRESH_MS = 30_000;

export interface IngressProfile {
  clusterId: string;
  ingressClass: string | undefined;
  issuer: string | null;
  wildcards: WildcardDomain[];
  ports: PublicPorts;
}

export function ingressServesTls(profile: IngressProfile, host: string, requested: boolean) {
  return requested && (!!profile.issuer || !!wildcardTlsSecretFor(host, profile.wildcards));
}

// "Sign in with Orchard" bounces visitors of a tenant host to the control
// plane's login and requires project membership, so it only makes sense when
// the people being gated already have Orchard accounts. Off unless the chart
// opts in (protection.orchardLogin). Gating selection only, never enforcement:
// an operator who forgets the flag on upgrade should not have every already
// protected host fall open. Basic auth and shared-password are always offered.
const ORCHARD_LOGIN_PROTECTION_ENABLED = process.env.PROTECTION_ORCHARD_LOGIN === 'true';

const REDIRECT_STATUSES = new Set([301, 302, 307, 308]);

function normalizeRedirectTarget(value: string, sourceHost: string): string {
  const raw = String(value || '').trim();
  if (!raw) throw new BadRequestException('Redirect destination is required');

  let target: URL;
  try {
    target = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    throw new BadRequestException('Redirect destination is invalid');
  }

  if (
    !['http:', 'https:'].includes(target.protocol) ||
    target.username ||
    target.password ||
    (target.pathname && target.pathname !== '/') ||
    target.search ||
    target.hash
  ) {
    throw new BadRequestException('Redirect destination must be an HTTP or HTTPS domain');
  }

  if (target.hostname.toLowerCase() === sourceHost) {
    throw new BadRequestException('Redirect destination must be different from the source domain');
  }

  return target.origin;
}

type BasicAuthPlan =
  | { via: 'none' }
  | { via: 'cilium' }
  | { via: 'proxy'; username: string; passwordHash: string };

function wildcardTlsSecretFor(host: string, wildcards: WildcardDomain[]): string | null {
  return wildcards.find((w) => host.endsWith(w.suffix))?.secret ?? null;
}

function isWildcardTlsSecret(name: string | null, wildcards: WildcardDomain[]): boolean {
  return !!name && wildcards.some((w) => w.secret === name);
}

import { ingressLimitReached, ingressLimits } from './ingress-limits';
import { LeaderElectionService } from '../events/leader-election.service';

export type DnsRecordHint = { type: 'CNAME' | 'A' | 'TXT'; name: string; value: string };

export const MIN_PROTECTION_PASSWORD_LENGTH = 8;

export function assertProtectionPassword(password: string): void {
  if (password.length < MIN_PROTECTION_PASSWORD_LENGTH) {
    throw new BadRequestException(
      `Password must be at least ${MIN_PROTECTION_PASSWORD_LENGTH} characters`
    );
  }
}

@Injectable()
export class IngressService implements OnModuleInit {
  private readonly logger = new Logger(IngressService.name);

  private memberNamespaces = new Map<string, string>();

  onModuleInit(): void {
    this.instanceConfig.onWildcardChange(() => this.reconcileWildcardTls());
    this.leaderElection.onAcquired(() => {
      void this.reconcileWildcardTls();
    });
    setPublicPortsResolver((namespace) =>
      this.portsFor(
        this.registry.knownClusterOf(namespace) ??
          this.memberNamespaces.get(namespace) ??
          HOME_CLUSTER
      )
    );
    void this.refreshMemberNamespaces();
    setInterval(() => {
      void this.refreshMemberNamespaces();
    }, MEMBER_NAMESPACE_REFRESH_MS).unref?.();
  }

  private async refreshMemberNamespaces(): Promise<void> {
    try {
      const rows = await this.prisma.environment.findMany({
        where: { clusterId: { not: HOME_CLUSTER } },
        select: { namespace: true, clusterId: true }
      });
      this.memberNamespaces = new Map(rows.map((r) => [r.namespace, r.clusterId]));
    } catch (e: any) {
      this.logger.warn(`couldn't load member cluster namespaces: ${e?.message ?? e}`);
    }
  }

  portsFor(clusterId: string): PublicPorts {
    return {
      http: this.registry.setting(clusterId, 'publicHttpPort') ?? null,
      https: this.registry.setting(clusterId, 'publicHttpsPort') ?? null
    };
  }

  cnameFor(clusterId: string): string {
    return clusterId === HOME_CLUSTER
      ? this.instanceConfig.value(INGRESS, 'cname') || ''
      : this.registry.setting(clusterId, 'ingressCname') || '';
  }

  profileForCluster(clusterId: string): IngressProfile {
    return {
      clusterId,
      ingressClass: this.registry.setting(clusterId, 'ingressClass'),
      issuer: this.registry.setting(clusterId, 'certIssuer') ?? null,
      wildcards: clusterWildcardDomains(this.registry, clusterId),
      ports: this.portsFor(clusterId)
    };
  }

  async profileFor(namespace: string): Promise<IngressProfile> {
    const clusterId = await this.registry.clusterOf(namespace);
    if (clusterId !== HOME_CLUSTER) this.memberNamespaces.set(namespace, clusterId);
    return this.profileForCluster(clusterId);
  }

  constructor(
    private readonly prisma: PrismaService,
    private readonly kubernetesService: KubernetesService,
    private readonly k8sNetwork: K8sNetworkService,
    private readonly usersService: UsersService,
    private readonly authz: AuthorizationService,
    private readonly audit: AuditService,
    private readonly access: ProjectAccessService,
    @Inject(forwardRef(() => DeploymentsService))
    private readonly deployments: DeploymentsService,
    @Inject(forwardRef(() => ProjectsService))
    private readonly projects: ProjectsService,
    private readonly faviconService: FaviconService,
    private readonly instanceConfig: InstanceConfigService,
    private readonly crypto: SecretCryptoService,
    private readonly leaderElection: LeaderElectionService,
    private readonly registry: ClusterRegistryService
  ) {}

  /**
   * Bring existing ingresses in line with the current wildcard configuration.
   *
   * The wildcard secret is chosen when an ingress is created, so an instance
   * that adds a wildcard afterwards keeps issuing a certificate per app against
   * the 50-per-week limit until something repoints them, and one that removes a
   * wildcard leaves ingresses referencing a secret that no longer exists.
   *
   * Only the TLS block moves. An ingress already holding a per-host certificate
   * that is still correct is left alone, so this is safe to run on every boot.
   */
  private async assertIngressCapacity(projectId: string, deploymentId?: string): Promise<void> {
    const [project, deployment] = await Promise.all([
      this.prisma.ingress.count({ where: { projectId } }),
      deploymentId
        ? this.prisma.ingress.count({ where: { deploymentId } })
        : Promise.resolve(undefined)
    ]);
    const reason = ingressLimitReached({ project, deployment }, ingressLimits(process.env));
    if (reason) throw new BadRequestException(reason);
  }

  async reconcileWildcardTls(): Promise<{ checked: number; repointed: number }> {
    if (!this.leaderElection.isLeader()) return { checked: 0, repointed: 0 };
    const ingresses = await this.prisma.ingress.findMany({
      select: {
        id: true,
        name: true,
        namespace: true,
        host: true,
        tlsSecretName: true,
        tlsHosts: true,
        clusterIssuer: true
      }
    });

    let repointed = 0;

    for (const ingress of ingresses) {
      if (!ingress.tlsSecretName) continue;

      const clusterId = await this.registry.clusterOf(ingress.namespace);
      if (!this.registry.kc(clusterId)) continue;
      const profile = this.profileForCluster(clusterId);
      const decision = desiredWildcardTls(
        ingress.host,
        ingress.tlsSecretName,
        profile.issuer,
        profile.wildcards
      );
      if (!decision) continue;

      const nextSecret = decision.secretName ?? `${OWN_CERT_PREFIX}${randomUUID()}`;
      const nextIssuer = decision.clusterIssuer;
      const hosts = ingress.tlsHosts.length ? ingress.tlsHosts : [ingress.host];

      try {
        await this.k8sNetwork.patchIngressTls(
          ingress.namespace,
          ingress.name,
          { secretName: nextSecret, hosts },
          nextIssuer
        );
      } catch (e: any) {
        // A missing Ingress is not a failure worth aborting the sweep for: the
        // row outlives the object during teardown.
        if (e?.response?.statusCode !== 404) {
          this.logger.warn(
            `couldn't repoint TLS for ${ingress.namespace}/${ingress.name}: ${e?.message}`
          );
        }
        continue;
      }

      await this.prisma.ingress.update({
        where: { id: ingress.id },
        data: { tlsSecretName: nextSecret, clusterIssuer: nextIssuer }
      });
      repointed += 1;
    }

    if (repointed) {
      this.logger.log(`repointed ${repointed} ingress(es) after a wildcard configuration change`);
    }
    return { checked: ingresses.length, repointed };
  }

  /**
   * Fire-and-forget favicon (re)fetch for a freshly created or updated
   * ingress host, so dashboard icons appear without waiting for the daily
   * refresh job. Deliberately not awaited: ingress mutations must never
   * fail or slow down because a favicon fetch is slow.
   */
  private warmFavicon(host?: string | null) {
    const domain = host?.split('/')[0]?.trim().toLowerCase();
    if (!domain) return;
    // Slight delay so the site behind a brand-new ingress has a chance to
    // start answering before we probe it.
    setTimeout(() => {
      this.faviconService.refreshFavicon(domain).catch(() => {});
    }, 10_000);
  }

  private async settleServiceDomains(namespace: string, oldHost: string) {
    if (!oldHost) return;
    const services = await this.prisma.service.findMany({
      where: { domain: oldHost, deployment: { namespace } },
      select: { id: true, deploymentId: true }
    });
    for (const svc of services) {
      const routes = await this.prisma.ingress.findMany({
        where: {
          namespace,
          OR: [{ serviceId: svc.id }, { serviceId: null, deploymentId: svc.deploymentId }]
        },
        select: { host: true },
        orderBy: { createdAt: 'asc' }
      });
      if (routes.some((r) => r.host === oldHost)) continue;
      await this.prisma.service.update({
        where: { id: svc.id },
        data: { domain: routes[0]?.host ?? null }
      });
    }
  }

  async dnsRecordsFor(domain: string, clusterId: string = HOME_CLUSTER): Promise<DnsRecordHint[]> {
    const target = (this.cnameFor(clusterId) || '').toLowerCase().replace(/\.$/, '');
    const host = domain.trim().toLowerCase().replace(/\.$/, '');
    if (!target || !host) return [];
    const labels = host.split('.');
    if (labels.length > 2) {
      return [{ type: 'CNAME', name: labels.slice(0, -2).join('.'), value: target }];
    }
    const ips = await promisify(dns.resolve4)(target).catch(() => [] as string[]);
    return ips.map((ip) => ({ type: 'A' as const, name: '@', value: ip }));
  }

  async validateIngressDns(
    domain: string,
    projectId: string
  ): Promise<{ valid: boolean; message: string; records: DnsRecordHint[] }> {
    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
      select: { organizationId: true }
    });
    const clusterId = project
      ? await this.registry.clusterForOrg(project.organizationId)
      : HOME_CLUSTER;
    const result = await this.checkIngressDns(domain, clusterId);
    const proof = await this.access.domainProofStatus(domain, projectId);
    if (!proof) return result;
    return {
      valid: result.valid && proof.found,
      message: proof.found ? result.message : `Add the TXT record to prove you own this domain.`,
      records: [...result.records, proof.record]
    };
  }

  private async checkIngressDns(
    domain: string,
    clusterId: string = HOME_CLUSTER
  ): Promise<{ valid: boolean; message: string; records: DnsRecordHint[] }> {
    const profile = this.profileForCluster(clusterId);
    const expectedCname = this.cnameFor(clusterId);
    const domainToCheck = domain.trim().toLowerCase().replace(/\.$/, '');

    // Generic failure message: do NOT echo resolved DNS records back to the
    // caller. Returning resolved CNAME / A records turns this endpoint into a
    // DNS oracle for arbitrary internet domains.
    const records = await this.dnsRecordsFor(domainToCheck, clusterId);
    const genericFailure = {
      valid: false,
      message: "DNS records don't point to the target.",
      records
    };

    if (!domainToCheck) {
      return { valid: false, message: 'Domain is required', records };
    }

    const platform = profile.wildcards.find((w) => domainToCheck.endsWith(w.suffix));
    if (platform) {
      const wildcard = `*${platform.suffix}`;
      const [v4, v6] = await Promise.all([
        promisify(dns.resolve4)(domainToCheck).catch(() => [] as string[]),
        promisify(dns.resolve6)(domainToCheck).catch(() => [] as string[])
      ]);
      if (v4.length || v6.length) {
        return {
          valid: true,
          message: `Covered by the wildcard ${wildcard}`,
          records: []
        };
      }
      return {
        valid: false,
        message: `Nothing answers for this host. Point the wildcard DNS record ${wildcard} at this instance.`,
        records: []
      };
    }

    if (!expectedCname) {
      return {
        valid: false,
        message: 'This instance has no custom-domain CNAME target configured (INGRESS_CNAME).',
        records
      };
    }

    const normalizedExpected = expectedCname.toLowerCase().replace(/\.$/, '');
    if (normalizedExpected.endsWith('.cfargotunnel.com')) {
      const proxied = await promisify(dns.resolve4)(domainToCheck).catch(() => [] as string[]);
      if (proxied.length === 0) return genericFailure;
      return {
        valid: true,
        message:
          "This hostname resolves. Cloudflare hides proxied records, so Orchard can't check the target. Route the hostname to the tunnel in the Cloudflare dashboard.",
        records
      };
    }
    const cnames = await promisify(dns.resolveCname)(domainToCheck).catch(() => [] as string[]);
    const hasValidCname = cnames.some((record) => {
      const normalizedRecord = record.toLowerCase().replace(/\.$/, '');
      return (
        normalizedRecord === normalizedExpected ||
        normalizedRecord.endsWith(`.${normalizedExpected}`)
      );
    });
    if (hasValidCname) {
      return { valid: true, message: 'CNAME record is correct', records };
    }

    const expectedIps = new Set(records.filter((r) => r.type === 'A').map((r) => r.value));
    if (expectedIps.size === 0) {
      const ips = await promisify(dns.resolve4)(normalizedExpected).catch(() => [] as string[]);
      ips.forEach((ip) => expectedIps.add(ip));
    }
    const addresses = await promisify(dns.resolve4)(domainToCheck).catch(() => [] as string[]);
    if (addresses.length > 0 && addresses.every((ip) => expectedIps.has(ip))) {
      return { valid: true, message: 'A records are correct', records };
    }
    return genericFailure;
  }

  async createDeploymentIngress(
    deploymentId: string,
    data: {
      host: string;
      path?: string;
      serviceName?: string;
      servicePort?: number;
      tlsEnabled?: boolean;
      annotations?: Record<string, string>;
      routes?: { path: string; serviceName: string; servicePort: number }[];
      basicAuth?: {
        enabled: boolean;
        username: string;
        password: string;
      };
    },
    clerkId: string,
    userData?: {
      email?: string;
      username?: string;
      firstName?: string;
      lastName?: string;
      imageUrl?: string;
    }
  ) {
    const user = await this.usersService.findOrCreateByClerkId(clerkId, userData);

    if (!user) {
      throw new NotFoundException('User not found');
    }

    const deployment = await this.prisma.deployment.findUnique({
      where: { id: deploymentId },
      include: {
        project: {
          include: {
            organization: true
          }
        },
        services: {
          include: {
            ports: true
          }
        },
        ingresses: true
      }
    });

    if (!deployment) {
      throw new NotFoundException(`Deployment ${deploymentId} not found`);
    }

    await this.authz.requireProjectEdit(deployment.project.id, user.id, 'manage ingress resources');

    const rawHost = String(data.host || '')
      .trim()
      .toLowerCase();

    if (!rawHost) {
      throw new BadRequestException('Host is required');
    }

    if (rawHost.length > 253) {
      throw new BadRequestException('Host exceeds maximum length');
    }

    const hostPattern =
      /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;

    if (!hostPattern.test(rawHost)) {
      throw new BadRequestException('Host is invalid');
    }

    const routesInput = Array.isArray(data.routes) ? data.routes : [];
    const useMultiRoute = routesInput.length >= 2;

    if (useMultiRoute) {
      return this.createDeploymentIngressMultiRoute(
        deploymentId,
        { ...data, host: rawHost, routes: routesInput },
        clerkId,
        userData
      );
    }

    return this.createDeploymentIngressCore(deployment, rawHost, data, {
      id: user.id,
      email: user.email
    });
  }

  /**
   * Post-authz single-route ingress creation. Callers must have loaded the
   * deployment (with project.organization, services.ports, ingresses) and
   * verified the actor can edit the project. `opts` lets platform-generated
   * ingresses mark themselves and start life behind the protection proxy.
   */
  private async createDeploymentIngressCore(
    deployment: any,
    rawHost: string,
    data: {
      path?: string;
      serviceName?: string;
      servicePort?: number;
      tlsEnabled?: boolean;
      annotations?: Record<string, string>;
      routes?: { path: string; serviceName: string; servicePort: number }[];
      basicAuth?: {
        enabled: boolean;
        username: string;
        password: string;
      };
    },
    user: { id: string; email?: string | null },
    opts?: {
      isAutoGenerated?: boolean;
      protectionMode?: IngressProtectionMode;
    }
  ) {
    const routesInput = Array.isArray(data.routes) ? data.routes : [];

    let path: string;
    let requestedServiceName: string;
    let requestedPort: number | null;

    if (routesInput.length === 1) {
      const r = routesInput[0];
      path = String(r.path || '/').trim() || '/';
      if (!path.startsWith('/')) path = `/${path}`;
      requestedServiceName = String(r.serviceName || '').trim();
      requestedPort = Number(r.servicePort);
    } else {
      path = String(data.path || '/').trim();
      if (!path) path = '/';
      if (!path.startsWith('/')) path = `/${path}`;
      requestedServiceName = String(data.serviceName || '').trim();
      requestedPort =
        data.servicePort !== undefined && data.servicePort !== null
          ? Number(data.servicePort)
          : null;
    }

    if (path.length > 255) {
      throw new BadRequestException('Path exceeds maximum length');
    }
    const pathPattern = /^\/[A-Za-z0-9\-._/]*$/;
    if (!pathPattern.test(path)) {
      throw new BadRequestException('Path contains invalid characters');
    }

    const duplicate = deployment.ingresses.find(
      (entry) => entry.host === rawHost && entry.path === path
    );

    if (duplicate) {
      throw new BadRequestException('A domain with this host and path already exists');
    }

    const profile = await this.profileFor(deployment.namespace);
    const ingressClassName = profile.ingressClass;

    const tlsEnabled = ingressServesTls(profile, rawHost, data.tlsEnabled !== false);
    const wildcardSecret = wildcardTlsSecretFor(rawHost, profile.wildcards);
    let tlsSecretName: string | null = null;
    if (tlsEnabled) {
      tlsSecretName = wildcardSecret ?? `${OWN_CERT_PREFIX}${randomUUID()}`;
      if (tlsSecretName.length > 255) {
        throw new BadRequestException('TLS secret name is too long');
      }
    }

    const clusterIssuer = tlsEnabled && !wildcardSecret ? profile.issuer : null;

    const entrypoints = tlsEnabled ? ['websecure'] : ['web'];

    const annotationsInput =
      data.annotations && typeof data.annotations === 'object' ? data.annotations : {};

    const sanitizedAnnotations: Record<string, string> = tenantIngressAnnotations(annotationsInput);

    if (tlsEnabled) {
      sanitizedAnnotations['acme.cert-manager.io/http01-edit-in-place'] = 'true';
    }

    if (clusterIssuer) {
      sanitizedAnnotations['cert-manager.io/cluster-issuer'] = clusterIssuer;
    }

    const basicAuthPlan = await this.planBasicAuth(data.basicAuth, deployment.namespace);

    const protectionMode: IngressProtectionMode = opts?.protectionMode ?? 'none';
    const protectionBypassSecret =
      protectionMode !== 'none' ? randomBytes(32).toString('hex') : null;

    if (protectionMode !== 'none') {
      await this.k8sNetwork.assertProtectionProxyAvailable(deployment.namespace);
      sanitizedAnnotations['orchard.my/protection'] = protectionMode;
    }

    // An explicit protectionMode already puts this host behind the proxy, and
    // stacking a second challenge on top of it helps nobody.
    if (basicAuthPlan.via === 'proxy' && protectionMode !== 'none') {
      throw new BadRequestException(
        "This domain already uses Orchard protection, so it can't also use basic auth."
      );
    }

    const services = Array.isArray(deployment.services) ? deployment.services : [];

    if (services.length === 0) {
      throw new BadRequestException('This app has no ports to attach a domain to');
    }

    if (requestedPort !== null) {
      if (!Number.isInteger(requestedPort) || requestedPort <= 0) {
        throw new BadRequestException('Port must be a positive integer');
      }
    }

    let targetService =
      requestedServiceName.length > 0
        ? services.find((service) => service.name === requestedServiceName)
        : null;

    if (requestedServiceName.length > 0 && !targetService) {
      throw new BadRequestException('Selected port not found');
    }

    if (!targetService) {
      if (requestedPort !== null) {
        targetService = services.find((service) => {
          const ports = Array.isArray((service as any).ports) ? (service as any).ports : [];
          if (ports.some((port) => port.port === requestedPort)) {
            return true;
          }
          if (Number(service.port) === requestedPort) {
            return true;
          }
          return false;
        });
      }
    }

    if (!targetService) {
      targetService = services[0];
    }

    const servicePorts = Array.isArray((targetService as any).ports)
      ? (targetService as any).ports
      : [];

    let selectedPort = null as {
      port: number;
      targetPort: number;
    } | null;

    if (requestedPort !== null) {
      selectedPort = servicePorts.find((port) => Number(port.port) === requestedPort) || null;
      if (!selectedPort && Number(targetService.port) === requestedPort) {
        selectedPort = {
          port: Number(targetService.port),
          targetPort:
            targetService.targetPort !== null && targetService.targetPort !== undefined
              ? Number(targetService.targetPort)
              : Number(targetService.port)
        };
      }
    }

    if (!selectedPort) {
      if (servicePorts.length > 0) {
        const firstPort = servicePorts[0];
        selectedPort = {
          port: Number(firstPort.port),
          targetPort:
            firstPort.targetPort !== null && firstPort.targetPort !== undefined
              ? Number(firstPort.targetPort)
              : Number(firstPort.port)
        };
      } else {
        selectedPort = {
          port: Number(targetService.port),
          targetPort:
            targetService.targetPort !== null && targetService.targetPort !== undefined
              ? Number(targetService.targetPort)
              : Number(targetService.port)
        };
      }
    }

    if (
      !Number.isInteger(selectedPort.port) ||
      selectedPort.port <= 0 ||
      !Number.isInteger(selectedPort.targetPort) ||
      selectedPort.targetPort <= 0
    ) {
      throw new BadRequestException('Selected port is invalid');
    }

    const hostSlug = rawHost
      .split('.')
      .map((segment) => formatSlug(segment))
      .filter((segment) => segment.length > 0)
      .join('-');
    const pathSlug = path !== '/' ? formatSlug(path.replace(/\//g, '-')) : '';

    const nameSource = [deployment.name, hostSlug, pathSlug]
      .filter((segment) => segment.length > 0)
      .join('-');

    let baseName = formatSlug(nameSource);
    if (!baseName) {
      baseName = formatSlug(`${deployment.name}-ingress`);
    }
    if (!baseName) {
      baseName = `ingress-${Math.floor(Date.now() / 1000)}`;
    }

    baseName = truncateK8sName(baseName, 48) || `ingress-${Math.floor(Date.now() / 1000)}`;

    let ingressName = baseName;
    let suffixCounter = 1;

    while (true) {
      const existing = await this.prisma.ingress.findFirst({
        where: {
          namespace: deployment.namespace,
          name: ingressName
        }
      });

      if (!existing) {
        break;
      }

      ingressName = truncateK8sName(`${baseName}-${suffixCounter++}`);

      if (suffixCounter > 50) {
        throw new BadRequestException("Couldn't generate a unique domain name");
      }
    }

    const tlsHosts = tlsSecretName ? [rawHost] : [];

    await this.assertIngressCapacity(deployment.projectId, deployment.id);
    await this.access.assertHostnameAvailable(rawHost, deployment.projectId);

    const claim = await this.claimHost(rawHost, deployment.projectId);
    try {
      const ingressResult = await this.k8sNetwork.createIngress({
        namespace: deployment.namespace,
        name: ingressName,
        host: rawHost,
        path,
        pathType: 'Prefix',
        serviceName: targetService.name,
        servicePort: selectedPort.port,
        serviceTargetPort: selectedPort.targetPort,
        tlsSecretName: tlsSecretName || undefined,
        tlsHosts,
        ingressClassName,
        entrypoints,
        annotations: sanitizedAnnotations,
        basicAuth: basicAuthPlan.via === 'cilium' ? data.basicAuth : undefined
      });

      const statusRecord = Array.isArray(ingressResult.status?.loadBalancer?.ingress)
        ? ingressResult.status?.loadBalancer?.ingress?.[0] || null
        : null;

      const statusAddress = statusRecord?.ip || statusRecord?.hostname || null;

      const annotationsPayload =
        Object.keys(sanitizedAnnotations).length > 0
          ? (sanitizedAnnotations as Prisma.JsonObject)
          : undefined;

      await claim.tx.ingress.create({
        data: {
          projectId: deployment.projectId,
          deploymentId: deployment.id,
          serviceId: targetService.id,
          name: ingressName,
          namespace: deployment.namespace,
          host: rawHost,
          path,
          pathType: 'Prefix',
          tlsSecretName,
          tlsHosts,
          ingressClass: ingressClassName,
          entrypoints,
          clusterIssuer,
          annotations: annotationsPayload,
          statusAddress,
          protectionMode,
          protectionBypassSecret: this.crypto.seal(protectionBypassSecret),
          servicePort: selectedPort.port,
          isAutoGenerated: opts?.isAutoGenerated ?? false
        }
      });
      await claim.close(true);
    } catch (claimError) {
      await claim.close(false);
      throw claimError;
    }

    if (basicAuthPlan.via === 'proxy') {
      try {
        await this.enableProxyBasicAuth(deployment.namespace, ingressName, basicAuthPlan);
      } catch (error) {
        try {
          await this.k8sNetwork.deleteIngress(deployment.namespace, ingressName);
        } catch {
          /* ignore */
        }
        await this.prisma.ingress.deleteMany({
          where: { namespace: deployment.namespace, name: ingressName }
        });
        throw error;
      }
    }

    if (protectionMode !== 'none') {
      // Reconciler re-applies protection every 10 minutes, so a failure here
      // only delays the auth wall: it must not fail ingress creation.
      try {
        const result = await this.k8sNetwork.enableProtectionProxy(
          deployment.namespace,
          ingressName
        );
        if (result !== 'applied') {
          this.logger.error(
            `Protection proxy not applied to ${deployment.namespace}/${ingressName} (${result}); ` +
              'Orchard retries within 10 minutes'
          );
        }
      } catch (error) {
        this.logger.error(
          `Failed to enable protection proxy for ${deployment.namespace}/${ingressName}: ${error.message}`
        );
      }
    }

    if (!targetService.domain) {
      await this.prisma.service.update({
        where: { id: targetService.id },
        data: {
          domain: rawHost
        }
      });
    }

    const result = await this.prisma.deployment.findUnique({
      where: { id: deployment.id },
      include: {
        pods: true,
        services: {
          include: {
            ports: true
          }
        },
        envVars: true,
        ingresses: {
          include: {
            service: true
          }
        },
        project: {
          include: {
            organization: true
          }
        }
      }
    });

    this.warmFavicon(rawHost);

    void this.audit.log({
      action: 'ingress.created',
      actorUserId: user.id,
      actorEmail: user.email,
      organizationId: deployment.project.organizationId,
      projectId: deployment.projectId,
      deploymentId: deployment.id,
      targetType: 'ingress',
      targetLabel: rawHost + path,
      metadata: {
        host: rawHost,
        path,
        tls: tlsEnabled,
        service: targetService.name,
        ...(opts?.isAutoGenerated ? { auto: true, protection: protectionMode } : {})
      }
    });

    return this.deployments.addInternalUrlsToDeployment(result);
  }

  /**
   * Give a freshly created deployment a generated URL on the platform
   * wildcard domain, protected by org-member auth from birth. Returns the
   * refreshed deployment (with a convenience `url` field) or null when the
   * platform has no wildcard domain, the deployment is template/compose
   * managed, or it already has an ingress. Collisions on the generated host
   * retry with a different hash.
   */
  async createAutoIngressForDeployment(
    deploymentId: string,
    clerkId: string,
    userData?: {
      email?: string;
      username?: string;
      firstName?: string;
      lastName?: string;
      imageUrl?: string;
    },
    choice: AutoUrlChoice = {}
  ) {
    const user = await this.usersService.findOrCreateByClerkId(clerkId, userData);
    if (!user) return null;

    const deployment = await this.prisma.deployment.findUnique({
      where: { id: deploymentId },
      include: {
        project: { include: { organization: true } },
        services: { include: { ports: true } },
        ingresses: true
      }
    });

    if (!deployment) return null;
    if (deployment.templateInstanceId || (deployment.composeStackId && !choice.composePort)) {
      return null;
    }
    if (!Array.isArray(deployment.services) || deployment.services.length === 0) return null;
    if (deployment.ingresses.length > 0) return null;

    const profile = await this.profileFor(deployment.namespace);
    const wildcard = profile.wildcards[0];
    if (!wildcard) {
      this.logger.warn(
        profile.clusterId === HOME_CLUSTER
          ? `No app domain configured (APP_DOMAIN / PLATFORM_WILDCARD_DOMAINS), so ${deploymentId} gets no generated URL`
          : `Cluster ${profile.clusterId} has no app domain, so ${deploymentId} gets no generated URL`
      );
      return null;
    }

    await this.authz.requireProjectEdit(deployment.project.id, user.id, 'manage ingress resources');

    let lastError: unknown = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      const label = generatedHostLabel({
        deploymentId: deployment.id,
        deploymentName: deployment.name,
        projectSlug: deployment.project.slug || deployment.project.name,
        attempt
      });
      const host = `${label}${wildcard.suffix}`;

      try {
        const result = await this.createDeploymentIngressCore(
          deployment,
          host,
          choice.servicePort ? { servicePort: choice.servicePort } : {},
          { id: user.id, email: user.email },
          {
            isAutoGenerated: true,
            protectionMode: autoUrlProtection(choice, deployment.services)
          }
        );
        if (result) {
          const created = ((result as any).ingresses ?? []).find((i: any) => i.host === host);
          (result as any).url = created?.url || `https://${host}`;
        }
        return result;
      } catch (error) {
        lastError = error;
        if (error instanceof BadRequestException) continue;
        throw error;
      }
    }

    this.logger.warn(
      `Failed to create auto ingress for deployment ${deployment.id}: ${(lastError as any)?.message}`
    );
    return null;
  }

  private async createDeploymentIngressMultiRoute(
    deploymentId: string,
    data: {
      host: string;
      tlsEnabled?: boolean;
      annotations?: Record<string, string>;
      routes: { path: string; serviceName: string; servicePort: number }[];
      basicAuth?: {
        enabled: boolean;
        username: string;
        password: string;
      };
    },
    clerkId: string,
    userData?: {
      email?: string;
      username?: string;
      firstName?: string;
      lastName?: string;
      imageUrl?: string;
    }
  ) {
    const deployment = await this.prisma.deployment.findUnique({
      where: { id: deploymentId },
      include: {
        project: { include: { organization: true } },
        services: { include: { ports: true } },
        ingresses: true
      }
    });

    if (!deployment) {
      throw new NotFoundException(`Deployment ${deploymentId} not found`);
    }

    const user = await this.usersService.findOrCreateByClerkId(clerkId, userData);
    if (!user) {
      throw new NotFoundException('User not found');
    }

    await this.authz.requireProjectEdit(deployment.project.id, user.id, 'manage ingress resources');

    const rawHost = data.host;
    const services = Array.isArray(deployment.services) ? deployment.services : [];

    if (services.length === 0) {
      throw new BadRequestException('This app has no ports to attach a domain to');
    }

    const pathPattern = /^\/[A-Za-z0-9\-._/]*$/;
    const pathBackends: {
      path: string;
      pathType: string;
      serviceName: string;
      servicePort: number;
    }[] = [];

    for (const route of data.routes) {
      let path = String(route.path || '/').trim() || '/';
      if (!path.startsWith('/')) {
        path = `/${path}`;
      }
      if (path.length > 255) {
        throw new BadRequestException(`Path ${path} exceeds maximum length`);
      }
      if (!pathPattern.test(path)) {
        throw new BadRequestException(`Path ${path} contains invalid characters`);
      }

      const existing = deployment.ingresses.find((e) => e.host === rawHost && e.path === path);
      if (existing) {
        throw new BadRequestException(`A domain for ${rawHost}${path} already exists`);
      }

      const targetService = services.find((s) => s.name === String(route.serviceName || '').trim());
      if (!targetService) {
        throw new BadRequestException(`Service ${route.serviceName} not found in deployment`);
      }

      const port = Number(route.servicePort);
      if (!Number.isInteger(port) || port <= 0) {
        throw new BadRequestException(`Invalid service port for ${route.serviceName}`);
      }

      const servicePorts = Array.isArray((targetService as any).ports)
        ? (targetService as any).ports
        : [];
      const hasPort =
        servicePorts.some((p: any) => Number(p.port) === port) ||
        Number(targetService.port) === port;
      if (!hasPort) {
        throw new BadRequestException(`Port ${port} not found on service ${route.serviceName}`);
      }

      pathBackends.push({
        path,
        pathType: 'Prefix',
        serviceName: targetService.name,
        servicePort: port
      });
    }

    const profile = await this.profileFor(deployment.namespace);
    const tlsEnabled = ingressServesTls(profile, rawHost, data.tlsEnabled !== false);
    const wildcardSecret = wildcardTlsSecretFor(rawHost, profile.wildcards);
    let tlsSecretName: string | null = null;
    if (tlsEnabled) {
      tlsSecretName = wildcardSecret ?? `${OWN_CERT_PREFIX}${randomUUID()}`;
    }
    const tlsHosts = tlsSecretName ? [rawHost] : [];
    const clusterIssuer = tlsEnabled && !wildcardSecret ? profile.issuer : null;
    const entrypoints = tlsEnabled ? ['websecure'] : ['web'];

    const sanitizedAnnotations: Record<string, string> = tenantIngressAnnotations(data.annotations);
    if (tlsEnabled) {
      sanitizedAnnotations['acme.cert-manager.io/http01-edit-in-place'] = 'true';
    }
    if (clusterIssuer) {
      sanitizedAnnotations['cert-manager.io/cluster-issuer'] = clusterIssuer;
    }

    const hostSlug = rawHost
      .split('.')
      .map((s) => formatSlug(s))
      .filter((s) => s.length > 0)
      .join('-');
    const baseName =
      truncateK8sName(formatSlug(`${deployment.name}-${hostSlug}`), 48) ||
      `ingress-${Math.floor(Date.now() / 1000)}`;
    let ingressName = baseName;
    let suffixCounter = 1;

    while (true) {
      const existing = await this.prisma.ingress.findFirst({
        where: { namespace: deployment.namespace, name: ingressName }
      });
      if (!existing) break;
      ingressName = truncateK8sName(`${baseName}-${suffixCounter++}`);
      if (suffixCounter > 50) {
        throw new BadRequestException("Couldn't generate a unique domain name");
      }
    }

    await this.assertIngressCapacity(deployment.projectId, deployment.id);
    await this.access.assertHostnameAvailable(rawHost, deployment.projectId);

    const basicAuthPlan = await this.planBasicAuth(data.basicAuth, deployment.namespace);

    const firstRoute = pathBackends[0];
    const firstService = services.find((s) => s.name === firstRoute.serviceName)!;

    const claim = await this.claimHost(rawHost, deployment.projectId);
    try {
      const ingressResult = await this.k8sNetwork.createIngress({
        namespace: deployment.namespace,
        name: ingressName,
        host: rawHost,
        paths: pathBackends,
        tlsSecretName: tlsSecretName || undefined,
        tlsHosts,
        ingressClassName: profile.ingressClass,
        entrypoints,
        annotations: sanitizedAnnotations,
        basicAuth: basicAuthPlan.via === 'cilium' ? data.basicAuth : undefined
      });

      const statusRecord = Array.isArray(ingressResult.status?.loadBalancer?.ingress)
        ? ingressResult.status?.loadBalancer?.ingress?.[0] || null
        : null;
      const statusAddress = statusRecord?.ip || statusRecord?.hostname || null;

      await claim.tx.ingress.create({
        data: {
          projectId: deployment.projectId,
          deploymentId: deployment.id,
          serviceId: firstService.id,
          name: ingressName,
          namespace: deployment.namespace,
          host: rawHost,
          path: firstRoute.path,
          pathType: 'Prefix',
          tlsSecretName,
          tlsHosts,
          ingressClass: profile.ingressClass,
          entrypoints,
          clusterIssuer,
          annotations:
            Object.keys(sanitizedAnnotations).length > 0
              ? (sanitizedAnnotations as Prisma.JsonObject)
              : undefined,
          statusAddress
        }
      });
      await claim.close(true);
    } catch (claimError) {
      await claim.close(false);
      throw claimError;
    }

    if (basicAuthPlan.via === 'proxy') {
      try {
        await this.enableProxyBasicAuth(deployment.namespace, ingressName, basicAuthPlan);
      } catch (error) {
        try {
          await this.k8sNetwork.deleteIngress(deployment.namespace, ingressName);
        } catch {
          /* ignore */
        }
        await this.prisma.ingress.deleteMany({
          where: { namespace: deployment.namespace, name: ingressName }
        });
        throw error;
      }
    }

    if (!firstService.domain) {
      await this.prisma.service.update({
        where: { id: firstService.id },
        data: { domain: rawHost }
      });
    }

    const result = await this.prisma.deployment.findUnique({
      where: { id: deployment.id },
      include: {
        project: { include: { organization: true } },
        pods: true,
        services: { include: { ports: true } },
        envVars: true,
        ingresses: { include: { service: true } }
      }
    });

    this.warmFavicon(rawHost);

    void this.audit.log({
      action: 'ingress.created',
      actorUserId: user.id,
      actorEmail: user.email,
      organizationId: deployment.project.organizationId,
      projectId: deployment.projectId,
      deploymentId: deployment.id,
      targetType: 'ingress',
      targetLabel: rawHost,
      metadata: { host: rawHost, routes: data.routes.map((r) => r.path).join(','), tls: tlsEnabled }
    });

    return this.deployments.addInternalUrlsToDeployment(result);
  }

  private async redirectIngressSpec(
    project: { slug: string; namespace: string },
    rawHost: string,
    tlsRequested: boolean
  ) {
    await this.k8sNetwork.assertProtectionProxyAvailable(project.namespace);
    const profile = await this.profileFor(project.namespace);
    const tlsEnabled = ingressServesTls(profile, rawHost, tlsRequested);
    const wildcardSecret = wildcardTlsSecretFor(rawHost, profile.wildcards);
    const tlsSecretName = tlsEnabled
      ? (wildcardSecret ?? `${OWN_CERT_PREFIX}${randomUUID()}`)
      : null;
    const tlsHosts = tlsSecretName ? [rawHost] : [];
    const clusterIssuer = tlsEnabled && !wildcardSecret ? profile.issuer : null;
    const entrypoints = tlsEnabled ? ['websecure'] : ['web'];
    const annotations: Record<string, string> = {};
    if (tlsEnabled) annotations['acme.cert-manager.io/http01-edit-in-place'] = 'true';
    if (clusterIssuer) annotations['cert-manager.io/cluster-issuer'] = clusterIssuer;

    const hostSlug = rawHost
      .split('.')
      .map((segment) => formatSlug(segment))
      .filter(Boolean)
      .join('-');
    const baseName =
      truncateK8sName(formatSlug(`${project.slug}-${hostSlug}-redirect`), 48) ||
      `redirect-${Math.floor(Date.now() / 1000)}`;
    let ingressName = baseName;
    let suffixCounter = 1;
    while (
      await this.prisma.ingress.findFirst({
        where: { namespace: project.namespace, name: ingressName }
      })
    ) {
      ingressName = truncateK8sName(`${baseName}-${suffixCounter++}`);
      if (suffixCounter > 50) {
        throw new BadRequestException("Couldn't generate a unique domain name");
      }
    }
    return { ingressName, tlsSecretName, tlsHosts, clusterIssuer, entrypoints, annotations };
  }

  private claimHost(rawHost: string, projectId: string) {
    return beginHostClaim(this.prisma, (tx) =>
      this.access.assertHostnameUnclaimed(rawHost, projectId, tx)
    );
  }

  private async applyRedirectIngress(
    namespace: string,
    rawHost: string,
    spec: Awaited<ReturnType<IngressService['redirectIngressSpec']>>
  ): Promise<string | null> {
    const proxyServicePort = parseInt(process.env.ORCHARD_SERVER_PORT || '3001', 10);
    const profile = await this.profileFor(namespace);
    const ingressResult = await this.k8sNetwork.createIngress({
      namespace,
      name: spec.ingressName,
      host: rawHost,
      path: '/',
      pathType: 'Prefix',
      serviceName: 'orchard-protection-proxy',
      servicePort: proxyServicePort,
      tlsSecretName: spec.tlsSecretName || undefined,
      tlsHosts: spec.tlsHosts,
      ingressClassName: profile.ingressClass,
      entrypoints: spec.entrypoints,
      annotations: spec.annotations
    });
    const statusRecord = Array.isArray(ingressResult.status?.loadBalancer?.ingress)
      ? ingressResult.status?.loadBalancer?.ingress?.[0] || null
      : null;
    const proxyResult = await this.k8sNetwork.enableProtectionProxy(namespace, spec.ingressName);
    if (proxyResult !== 'applied') {
      try {
        await this.k8sNetwork.deleteIngress(namespace, spec.ingressName);
      } catch {}
      throw new BadRequestException("Couldn't set up the redirect. Try again in a moment.");
    }
    return statusRecord?.ip || statusRecord?.hostname || null;
  }

  private async createProjectRedirectIngress(
    project: any,
    rawHost: string,
    data: {
      tlsEnabled?: boolean;
      deploymentId?: string;
      redirectTarget?: string;
      redirectStatus?: number;
    },
    user: { id: string; email?: string | null },
    clerkId: string,
    userData?: {
      email?: string;
      username?: string;
      firstName?: string;
      lastName?: string;
      imageUrl?: string;
    }
  ) {
    const redirectTarget = normalizeRedirectTarget(data.redirectTarget || '', rawHost);
    const redirectStatus = Number(data.redirectStatus ?? 307);
    if (!REDIRECT_STATUSES.has(redirectStatus)) {
      throw new BadRequestException('Redirect status must be 301, 302, 307, or 308');
    }

    const existing = project.deployments
      .flatMap((deployment) => deployment.ingresses ?? [])
      .find((ingress) => ingress.host === rawHost);
    if (existing) {
      throw new BadRequestException('This domain is already in use by the project');
    }

    const deployment = data.deploymentId
      ? project.deployments.find((entry) => entry.id === data.deploymentId)
      : project.deployments[0];
    if (!deployment) {
      throw new BadRequestException('Select an app for this redirect');
    }

    await this.assertIngressCapacity(project.id);
    await this.access.assertHostnameAvailable(rawHost, project.id);
    const profile = await this.profileFor(project.namespace);
    const claim = await this.claimHost(rawHost, project.id);
    let created;
    try {
      const spec = await this.redirectIngressSpec(project, rawHost, data.tlsEnabled !== false);
      const statusAddress = await this.applyRedirectIngress(project.namespace, rawHost, spec);

      try {
        created = await claim.tx.ingress.create({
          data: {
            projectId: project.id,
            deploymentId: deployment.id,
            name: spec.ingressName,
            namespace: project.namespace,
            host: rawHost,
            path: '/',
            pathType: 'Prefix',
            tlsSecretName: spec.tlsSecretName,
            tlsHosts: spec.tlsHosts,
            ingressClass: profile.ingressClass,
            entrypoints: spec.entrypoints,
            clusterIssuer: spec.clusterIssuer,
            annotations: Object.keys(spec.annotations).length
              ? (spec.annotations as Prisma.JsonObject)
              : undefined,
            statusAddress,
            redirectTarget,
            redirectStatus
          }
        });
      } catch (error) {
        try {
          await this.k8sNetwork.deleteIngress(project.namespace, spec.ingressName);
        } catch {}
        throw error;
      }
      await claim.close(true);
    } catch (claimError) {
      await claim.close(false);
      throw claimError;
    }

    void this.audit.log({
      action: 'ingress.created',
      actorUserId: user.id,
      actorEmail: user.email,
      organizationId: project.organizationId,
      projectId: project.id,
      deploymentId: deployment.id,
      targetType: 'ingress',
      targetId: created.id,
      targetLabel: rawHost,
      metadata: { host: rawHost, redirectTarget, redirectStatus }
    });

    return this.projects.getProject(project.id, clerkId, userData);
  }

  async updateProjectRedirectIngress(
    ingress: {
      id: string;
      host: string;
      name: string;
      namespace: string;
      redirectTarget: string | null;
      redirectStatus: number | null;
      tlsSecretName: string | null;
    },
    project: any,
    data: { host?: string; redirectTarget?: string; redirectStatus?: number; tlsEnabled?: boolean },
    user: { id: string; email?: string | null }
  ) {
    const nextHost = String(data.host ?? ingress.host)
      .trim()
      .toLowerCase();
    if (!nextHost) throw new BadRequestException('Host is required');
    const target = normalizeRedirectTarget(
      data.redirectTarget ?? ingress.redirectTarget ?? '',
      nextHost
    );
    const status = Number(data.redirectStatus ?? ingress.redirectStatus ?? 307);
    if (!REDIRECT_STATUSES.has(status)) {
      throw new BadRequestException('Redirect status must be 301, 302, 307, or 308');
    }

    const hostChanged = nextHost !== ingress.host;
    let renamed: { name: string; tlsSecretName: string | null } | null = null;
    if (hostChanged) {
      const taken = project.deployments
        .flatMap((deployment) => deployment.ingresses ?? [])
        .find((entry) => entry.host === nextHost && entry.id !== ingress.id);
      if (taken) throw new BadRequestException('This domain is already in use by the project');
      await this.access.assertHostnameAvailable(nextHost, project.id);

      const claim = await this.claimHost(nextHost, project.id);
      try {
        const tlsEnabled = data.tlsEnabled ?? Boolean(ingress.tlsSecretName);
        const spec = await this.redirectIngressSpec(project, nextHost, tlsEnabled);
        const statusAddress = await this.applyRedirectIngress(project.namespace, nextHost, spec);
        await claim.tx.ingress.update({
          where: { id: ingress.id },
          data: {
            host: nextHost,
            name: spec.ingressName,
            tlsSecretName: spec.tlsSecretName,
            tlsHosts: spec.tlsHosts,
            entrypoints: spec.entrypoints,
            clusterIssuer: spec.clusterIssuer,
            annotations: Object.keys(spec.annotations).length
              ? (spec.annotations as Prisma.JsonObject)
              : undefined,
            statusAddress,
            redirectTarget: target,
            redirectStatus: status
          }
        });
        renamed = { name: spec.ingressName, tlsSecretName: spec.tlsSecretName };
        await claim.close(true);
      } catch (claimError) {
        await claim.close(false);
        throw claimError;
      }
      try {
        await this.k8sNetwork.deleteIngress(project.namespace, ingress.name);
      } catch (error) {
        this.logger.warn(
          `old redirect ingress ${project.namespace}/${ingress.name} wasn't removed after renaming to ${nextHost}: ${error?.message}`
        );
      }
    } else {
      await this.prisma.ingress.update({
        where: { id: ingress.id },
        data: { redirectTarget: target, redirectStatus: status }
      });
    }

    void this.audit.log({
      action: 'ingress.updated',
      actorUserId: user.id,
      actorEmail: user.email,
      organizationId: project.organizationId,
      projectId: project.id,
      targetType: 'ingress',
      targetId: ingress.id,
      targetLabel: nextHost,
      metadata: {
        host: [ingress.host, nextHost],
        redirectTarget: [ingress.redirectTarget, target],
        redirectStatus: [ingress.redirectStatus, status],
        ingressName: renamed ? [ingress.name, renamed.name] : undefined
      }
    });
  }

  async createProjectIngress(
    projectId: string,
    data: {
      host: string;
      tlsEnabled?: boolean;
      routes?: { path: string; serviceName: string; servicePort: number }[];
      deploymentId?: string;
      redirectTarget?: string;
      redirectStatus?: number;
      basicAuth?: {
        enabled: boolean;
        username: string;
        password: string;
      };
      templateInstanceId?: string;
    },
    clerkId: string,
    userData?: {
      email?: string;
      username?: string;
      firstName?: string;
      lastName?: string;
      imageUrl?: string;
    }
  ) {
    const user = await this.usersService.findOrCreateByClerkId(clerkId, userData);
    if (!user) {
      throw new NotFoundException('User not found');
    }

    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
      include: {
        organization: true,
        deployments: {
          include: {
            services: { include: { ports: true } },
            ingresses: true
          }
        }
      }
    });

    if (!project) {
      throw new NotFoundException(`Project ${projectId} not found`);
    }

    await this.authz.requireProjectEdit(project.id, user.id, 'manage ingress resources');

    const rawHost = String(data.host || '')
      .trim()
      .toLowerCase();
    if (!rawHost) {
      throw new BadRequestException('Host is required');
    }
    if (rawHost.length > 253) {
      throw new BadRequestException('Host exceeds maximum length');
    }
    const hostPattern =
      /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
    if (!hostPattern.test(rawHost)) {
      throw new BadRequestException('Host is invalid');
    }

    if (data.redirectTarget) {
      return this.createProjectRedirectIngress(project, rawHost, data, user, clerkId, userData);
    }

    const routes = Array.isArray(data.routes) && data.routes.length > 0 ? data.routes : null;
    if (!routes || routes.length === 0) {
      throw new BadRequestException('At least one route is required');
    }

    const allServices = project.deployments.flatMap((d) =>
      (d.services ?? []).map((s) => ({ ...s, deploymentId: d.id }))
    );
    const allIngresses = project.deployments.flatMap((d) => d.ingresses ?? []);

    if (allServices.length === 0) {
      throw new BadRequestException('This project has no apps with ports');
    }

    const pathPattern = /^\/[A-Za-z0-9\-._/]*$/;
    const pathBackends: {
      path: string;
      pathType: string;
      serviceName: string;
      servicePort: number;
      serviceId: string;
      deploymentId: string;
    }[] = [];

    for (const route of routes) {
      let path = String(route.path || '/').trim() || '/';
      if (!path.startsWith('/')) {
        path = `/${path}`;
      }
      if (path.length > 255) {
        throw new BadRequestException(`Path ${path} exceeds maximum length`);
      }
      if (!pathPattern.test(path)) {
        throw new BadRequestException(`Path ${path} contains invalid characters`);
      }

      const targetService = allServices.find(
        (s) => s.name === String(route.serviceName || '').trim()
      );
      if (!targetService) {
        throw new BadRequestException(`Service ${route.serviceName} not found in project`);
      }

      const port = Number(route.servicePort);
      if (!Number.isInteger(port) || port <= 0) {
        throw new BadRequestException(`Invalid service port for ${route.serviceName}`);
      }

      const servicePorts = Array.isArray((targetService as any).ports)
        ? (targetService as any).ports
        : [];
      const hasPort =
        servicePorts.some((p: any) => Number(p.port) === port) ||
        Number(targetService.port) === port;
      if (!hasPort) {
        throw new BadRequestException(`Port ${port} not found on service ${route.serviceName}`);
      }

      pathBackends.push({
        path,
        pathType: 'Prefix',
        serviceName: targetService.name,
        servicePort: port,
        serviceId: targetService.id,
        deploymentId: (targetService as any).deploymentId
      });
    }

    const existingForHost = allIngresses.filter((e) => e.host === rawHost);
    const mergeTarget = existingForHost[0] ?? null;

    const profile = await this.profileFor(project.namespace);
    if (mergeTarget) {
      const k8sIngress = await this.k8sNetwork.readIngress(mergeTarget.namespace, mergeTarget.name);
      const existingPaths: {
        path: string;
        pathType: string;
        serviceName: string;
        servicePort: number;
      }[] = (k8sIngress?.spec?.rules?.[0]?.http?.paths ?? []).map((p: any) => ({
        path: p.path || '/',
        pathType: p.pathType || 'Prefix',
        serviceName: p.backend?.service?.name || '',
        servicePort: p.backend?.service?.port?.number || 0
      }));

      // Check for path collisions. A path that exists in k8s but has no
      // matching DB row is an orphan (e.g. from a previous failed create) and
      // can be safely overwritten.
      const dbPaths = new Set(existingForHost.map((e) => e.path || '/'));
      for (const pb of pathBackends) {
        const inK8s = existingPaths.some((ep) => ep.path === pb.path);
        const inDb = dbPaths.has(pb.path);
        if (inK8s && inDb) {
          throw new BadRequestException(
            `Domain ${rawHost} already routes ${pb.path} to another app. Use a different path.`
          );
        }
      }

      // Replace orphaned k8s paths, keep the rest
      const replacedPaths = new Set(pathBackends.map((pb) => pb.path));
      const mergedPaths = [
        ...existingPaths.filter((ep) => !replacedPaths.has(ep.path)),
        ...pathBackends.map((pb) => ({
          path: pb.path,
          pathType: pb.pathType,
          serviceName: pb.serviceName,
          servicePort: pb.servicePort
        }))
      ].sort((a, b) => b.path.length - a.path.length);

      const existingAnnotations = (mergeTarget.annotations as Record<string, string> | null) ?? {};
      const existingEntrypoints = Array.isArray(mergeTarget.entrypoints)
        ? mergeTarget.entrypoints
        : [];
      const mergedTlsEnabled = !!mergeTarget.tlsSecretName;
      const walled = existingForHost.find((e) => e.protectionMode !== 'none');

      await this.k8sNetwork.updateIngress({
        namespace: mergeTarget.namespace,
        name: mergeTarget.name,
        host: rawHost,
        paths: mergedPaths,
        tlsSecretName: mergeTarget.tlsSecretName || undefined,
        tlsHosts: mergeTarget.tlsHosts ?? (mergedTlsEnabled ? [rawHost] : []),
        ingressClassName: profile.ingressClass,
        entrypoints: existingEntrypoints,
        annotations: existingAnnotations
      });

      for (const pb of pathBackends) {
        await this.prisma.ingress.create({
          data: {
            projectId: project.id,
            deploymentId: pb.deploymentId,
            serviceId: pb.serviceId,
            name: mergeTarget.name,
            namespace: mergeTarget.namespace,
            host: rawHost,
            path: pb.path,
            pathType: pb.pathType,
            tlsSecretName: mergeTarget.tlsSecretName,
            tlsHosts: mergeTarget.tlsHosts ?? [],
            ingressClass: profile.ingressClass,
            entrypoints: existingEntrypoints,
            clusterIssuer: mergeTarget.clusterIssuer,
            annotations:
              Object.keys(existingAnnotations).length > 0
                ? (existingAnnotations as Prisma.JsonObject)
                : undefined,
            statusAddress: mergeTarget.statusAddress,
            servicePort: pb.servicePort,
            templateInstanceId: data.templateInstanceId ?? null,
            ...(walled
              ? {
                  protectionMode: walled.protectionMode,
                  protectionUsername: walled.protectionUsername,
                  protectionPasswordHash: walled.protectionPasswordHash,
                  protectionBypassSecret: walled.protectionBypassSecret,
                  protectionBypassPaths: walled.protectionBypassPaths
                }
              : {})
          }
        });

        const svc = allServices.find((s) => s.id === pb.serviceId);
        if (svc && !svc.domain) {
          await this.prisma.service.update({
            where: { id: pb.serviceId },
            data: { domain: rawHost }
          });
        }
      }

      if (walled) {
        const result = await this.k8sNetwork.enableProtectionProxy(
          mergeTarget.namespace,
          mergeTarget.name
        );
        if (result !== 'applied') {
          this.logger.error(
            `Protection proxy not applied to ${mergeTarget.namespace}/${mergeTarget.name} (${result}); ` +
              'Orchard retries within 10 minutes'
          );
        }
      }

      this.warmFavicon(rawHost);

      void this.audit.log({
        action: 'ingress.updated',
        actorUserId: user.id,
        actorEmail: user.email,
        organizationId: project.organizationId,
        projectId,
        targetType: 'ingress',
        targetLabel: rawHost,
        metadata: {
          host: rawHost,
          addedPaths: pathBackends.map((p) => p.path).join(','),
          scope: 'project_merge'
        }
      });

      return this.projects.getProject(projectId, clerkId, userData);
    }

    const tlsEnabled = ingressServesTls(profile, rawHost, data.tlsEnabled !== false);
    const wildcardSecret = wildcardTlsSecretFor(rawHost, profile.wildcards);
    let tlsSecretName: string | null = null;
    if (tlsEnabled) {
      tlsSecretName = wildcardSecret ?? `${OWN_CERT_PREFIX}${randomUUID()}`;
    }
    const tlsHosts = tlsSecretName ? [rawHost] : [];
    const clusterIssuer = tlsEnabled && !wildcardSecret ? profile.issuer : null;
    const entrypoints = tlsEnabled ? ['websecure'] : ['web'];

    const sanitizedAnnotations: Record<string, string> = {};
    if (tlsEnabled) {
      sanitizedAnnotations['acme.cert-manager.io/http01-edit-in-place'] = 'true';
    }
    if (clusterIssuer) {
      sanitizedAnnotations['cert-manager.io/cluster-issuer'] = clusterIssuer;
    }

    const hostSlug = rawHost
      .split('.')
      .map((s) => formatSlug(s))
      .filter((s) => s.length > 0)
      .join('-');
    const baseName =
      truncateK8sName(formatSlug(`${project.slug}-${hostSlug}`), 48) ||
      `ingress-${Math.floor(Date.now() / 1000)}`;
    let ingressName = baseName;
    let suffixCounter = 1;

    while (true) {
      const existing = await this.prisma.ingress.findFirst({
        where: { namespace: project.namespace, name: ingressName }
      });
      if (!existing) break;
      ingressName = truncateK8sName(`${baseName}-${suffixCounter++}`);
      if (suffixCounter > 50) {
        throw new BadRequestException("Couldn't generate a unique domain name");
      }
    }

    await this.assertIngressCapacity(project.id);
    await this.access.assertHostnameAvailable(rawHost, project.id);

    const basicAuthPlan = await this.planBasicAuth(data.basicAuth, project.namespace);

    const claim = await this.claimHost(rawHost, project.id);
    try {
      const ingressResult = await this.k8sNetwork.createIngress({
        namespace: project.namespace,
        name: ingressName,
        host: rawHost,
        paths: pathBackends.map((pb) => ({
          path: pb.path,
          pathType: pb.pathType,
          serviceName: pb.serviceName,
          servicePort: pb.servicePort
        })),
        tlsSecretName: tlsSecretName || undefined,
        tlsHosts,
        ingressClassName: profile.ingressClass,
        entrypoints,
        annotations: sanitizedAnnotations,
        basicAuth: basicAuthPlan.via === 'cilium' ? data.basicAuth : undefined
      });

      const statusRecord = Array.isArray(ingressResult.status?.loadBalancer?.ingress)
        ? ingressResult.status?.loadBalancer?.ingress?.[0] || null
        : null;
      const statusAddress = statusRecord?.ip || statusRecord?.hostname || null;

      try {
        for (const pb of pathBackends) {
          await claim.tx.ingress.create({
            data: {
              projectId: project.id,
              deploymentId: pb.deploymentId,
              serviceId: pb.serviceId,
              name: ingressName,
              namespace: project.namespace,
              host: rawHost,
              path: pb.path,
              pathType: pb.pathType,
              tlsSecretName,
              tlsHosts,
              ingressClass: profile.ingressClass,
              entrypoints,
              clusterIssuer,
              annotations:
                Object.keys(sanitizedAnnotations).length > 0
                  ? (sanitizedAnnotations as Prisma.JsonObject)
                  : undefined,
              statusAddress,
              servicePort: pb.servicePort,
              templateInstanceId: data.templateInstanceId ?? null
            }
          });

          const svc = allServices.find((s) => s.id === pb.serviceId);
          if (svc && !svc.domain) {
            await this.prisma.service.update({
              where: { id: pb.serviceId },
              data: { domain: rawHost }
            });
          }
        }

        await claim.close(true);

        if (basicAuthPlan.via === 'proxy') {
          await this.enableProxyBasicAuth(project.namespace, ingressName, basicAuthPlan);
        }
      } catch (e) {
        try {
          await this.k8sNetwork.deleteIngress(project.namespace, ingressName);
        } catch {
          /* ignore */
        }
        await this.prisma.ingress.deleteMany({
          where: { namespace: project.namespace, name: ingressName }
        });
        throw e;
      }
      await claim.close(true);
    } catch (claimError) {
      await claim.close(false);
      throw claimError;
    }

    this.warmFavicon(rawHost);

    void this.audit.log({
      action: 'ingress.created',
      actorUserId: user.id,
      actorEmail: user.email,
      organizationId: project.organizationId,
      projectId,
      targetType: 'ingress',
      targetLabel: rawHost,
      metadata: {
        host: rawHost,
        routes: pathBackends.map((p) => p.path).join(','),
        tls: tlsEnabled,
        scope: 'project'
      }
    });

    return this.projects.getProject(projectId, clerkId, userData);
  }

  async getIngressById(
    ingressId: string,
    clerkId: string,
    userData?: {
      email?: string;
      username?: string;
      firstName?: string;
      lastName?: string;
      imageUrl?: string;
    }
  ) {
    const user = await this.usersService.findOrCreateByClerkId(clerkId, userData);
    if (!user) {
      throw new NotFoundException('User not found');
    }

    const ingress = await this.prisma.ingress.findUnique({
      where: { id: ingressId },
      include: {
        project: {
          include: {
            organization: true,
            deployments: {
              select: {
                id: true,
                name: true,
                displayName: true,
                status: true,
                services: { include: { ports: true } }
              }
            }
          }
        },
        deployment: { select: { id: true, name: true, displayName: true, status: true } },
        service: true
      }
    });

    if (!ingress) {
      throw new NotFoundException(`Domain ${ingressId} not found`);
    }

    await this.access.assertProjectAccess(
      ingress.project.id,
      user.id,
      ingress.project.organizationId
    );

    let k8sRoutes: { path: string; serviceName: string; servicePort: number }[] = [];
    try {
      const k8sIngress = await this.mirroredIngress(ingress.namespace, ingress.name);
      const rules = k8sIngress?.spec?.rules ?? [];
      if (rules.length > 0 && rules[0].http?.paths) {
        k8sRoutes = rules[0].http.paths.map((p: any) => ({
          path: p.path || '/',
          serviceName: p.backend?.service?.name || '',
          servicePort: p.backend?.service?.port?.number || 0
        }));
      }
    } catch {
      k8sRoutes = [
        {
          path: ingress.path,
          serviceName: ingress.service?.name || '',
          servicePort: ingress.service?.port || 0
        }
      ];
    }

    return {
      ...scrubIngress(ingress),
      address: ingress.statusAddress,
      routes: k8sRoutes
    };
  }

  async getProjectIngress(
    projectId: string,
    ingressId: string,
    clerkId: string,
    userData?: {
      email?: string;
      username?: string;
      firstName?: string;
      lastName?: string;
      imageUrl?: string;
    }
  ) {
    const user = await this.usersService.findOrCreateByClerkId(clerkId, userData);
    if (!user) {
      throw new NotFoundException('User not found');
    }

    const ingress = await this.prisma.ingress.findFirst({
      where: { id: ingressId, projectId },
      include: {
        project: {
          include: {
            organization: true,
            deployments: {
              select: {
                id: true,
                name: true,
                displayName: true,
                status: true,
                services: { include: { ports: true } }
              }
            }
          }
        },
        service: true
      }
    });

    if (!ingress || !ingress.project) {
      throw new NotFoundException('Domain not found');
    }

    try {
      await this.access.assertProjectAccess(
        ingress.project.id,
        user.id,
        ingress.project.organizationId
      );
    } catch (e) {
      if (e instanceof NotFoundException) {
        throw new NotFoundException('Domain not found');
      }
      throw e;
    }

    let k8sRoutes: { path: string; serviceName: string; servicePort: number }[] = [];
    try {
      const k8sIngress = await this.mirroredIngress(ingress.namespace, ingress.name);
      const rules = k8sIngress?.spec?.rules ?? [];
      if (rules.length > 0 && rules[0].http?.paths) {
        k8sRoutes = rules[0].http.paths.map((p: any) => ({
          path: p.path || '/',
          serviceName: p.backend?.service?.name || '',
          servicePort: p.backend?.service?.port?.number || 0
        }));
      }
    } catch (error) {
      // If we can't read K8s, fall back to DB record
      k8sRoutes = [
        {
          path: ingress.path,
          serviceName: ingress.service?.name || '',
          servicePort: ingress.service?.port || 0
        }
      ];
    }

    // Two enforcement points, one answer: the annotation marks the Cilium
    // Envoy filter, `basic` marks the protection proxy doing the same job.
    const hasBasicAuth =
      ingress.protectionMode === 'basic' ||
      (typeof ingress.annotations === 'object' &&
        ingress.annotations !== null &&
        (ingress.annotations as any)['orchard.my/basic-auth'] === 'true');

    return {
      id: ingress.id,
      name: ingress.name,
      host: ingress.host,
      path: ingress.path,
      tlsEnabled: ingressTlsEnabled(ingress),
      url: ingressPublicUrl(ingress),
      routes: k8sRoutes,
      basicAuthEnabled: hasBasicAuth,
      protectionMode: ingress.protectionMode,
      protectionBypassPaths: ingress.protectionBypassPaths ?? [],
      project: ingress.project
    };
  }

  async updateProjectIngress(
    projectId: string,
    ingressId: string,
    data: {
      host: string;
      tlsEnabled?: boolean;
      routes?: { path: string; serviceName: string; servicePort: number }[];
      redirectTarget?: string;
      redirectStatus?: number;
      basicAuth?: {
        enabled: boolean;
        username: string;
        password: string;
      };
    },
    clerkId: string,
    userData?: {
      email?: string;
      username?: string;
      firstName?: string;
      lastName?: string;
      imageUrl?: string;
    }
  ) {
    const user = await this.usersService.findOrCreateByClerkId(clerkId, userData);
    if (!user) {
      throw new NotFoundException('User not found');
    }

    const ingress = await this.prisma.ingress.findFirst({
      where: { id: ingressId, projectId },
      include: {
        project: {
          include: {
            organization: true,
            deployments: {
              include: {
                services: { include: { ports: true } },
                ingresses: true
              }
            }
          }
        }
      }
    });

    if (!ingress || !ingress.project) {
      throw new NotFoundException('Domain not found');
    }

    const project = ingress.project;

    await this.authz.requireProjectEdit(project.id, user.id, 'manage ingress resources');

    const rawHost = String(data.host || '')
      .trim()
      .toLowerCase();
    if (!rawHost) {
      throw new BadRequestException('Host is required');
    }
    if (rawHost.length > 253) {
      throw new BadRequestException('Host exceeds maximum length');
    }
    const hostPattern =
      /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
    if (!hostPattern.test(rawHost)) {
      throw new BadRequestException('Host is invalid');
    }

    if (ingress.redirectTarget) {
      await this.updateProjectRedirectIngress(ingress, project, { ...data, host: rawHost }, user);
      return this.projects.getProject(project.id, clerkId, userData);
    }

    if (rawHost !== ingress.host) {
      await this.access.assertHostnameAvailable(rawHost, project.id);
    }

    const routes = Array.isArray(data.routes) && data.routes.length > 0 ? data.routes : null;
    if (!routes || routes.length === 0) {
      throw new BadRequestException('At least one route is required');
    }

    const allServices = project.deployments.flatMap((d) =>
      (d.services ?? []).map((s) => ({ ...s, deploymentId: d.id }))
    );

    if (allServices.length === 0) {
      throw new BadRequestException('This project has no apps with ports');
    }

    const pathPattern = /^\/[A-Za-z0-9\-._/]*$/;
    const pathBackends: {
      path: string;
      pathType: string;
      serviceName: string;
      servicePort: number;
      serviceId: string;
      deploymentId: string;
    }[] = [];

    for (const route of routes) {
      let path = String(route.path || '/').trim() || '/';
      if (!path.startsWith('/')) {
        path = `/${path}`;
      }
      if (path.length > 255) {
        throw new BadRequestException(`Path ${path} exceeds maximum length`);
      }
      if (!pathPattern.test(path)) {
        throw new BadRequestException(`Path ${path} contains invalid characters`);
      }

      const targetService = allServices.find(
        (s) => s.name === String(route.serviceName || '').trim()
      );
      if (!targetService) {
        throw new BadRequestException(`Service ${route.serviceName} not found in project`);
      }

      const port = Number(route.servicePort);
      if (!Number.isInteger(port) || port <= 0) {
        throw new BadRequestException(`Invalid service port for ${route.serviceName}`);
      }

      const servicePorts = Array.isArray((targetService as any).ports)
        ? (targetService as any).ports
        : [];
      const hasPort =
        servicePorts.some((p: any) => Number(p.port) === port) ||
        Number(targetService.port) === port;
      if (!hasPort) {
        throw new BadRequestException(`Port ${port} not found on service ${route.serviceName}`);
      }

      pathBackends.push({
        path,
        pathType: 'Prefix',
        serviceName: targetService.name,
        servicePort: port,
        serviceId: targetService.id,
        deploymentId: (targetService as any).deploymentId
      });
    }

    const profile = await this.profileFor(ingress.namespace);
    const tlsEnabled = ingressServesTls(profile, rawHost, data.tlsEnabled !== false);
    const wildcardSecret = wildcardTlsSecretFor(rawHost, profile.wildcards);
    let tlsSecretName: string | null = ingress.tlsSecretName;
    if (tlsEnabled) {
      if (wildcardSecret) {
        tlsSecretName = wildcardSecret;
      } else if (!tlsSecretName || isWildcardTlsSecret(tlsSecretName, profile.wildcards)) {
        tlsSecretName = `${OWN_CERT_PREFIX}${randomUUID()}`;
      }
    } else {
      tlsSecretName = null;
    }
    const tlsHosts = tlsSecretName ? [rawHost] : [];
    const clusterIssuer = tlsEnabled && !wildcardSecret ? profile.issuer : null;
    const entrypoints = tlsEnabled ? ['websecure'] : ['web'];

    const sanitizedAnnotations: Record<string, string> = {};
    if (tlsEnabled) {
      sanitizedAnnotations['acme.cert-manager.io/http01-edit-in-place'] = 'true';
    }
    if (clusterIssuer) {
      sanitizedAnnotations['cert-manager.io/cluster-issuer'] = clusterIssuer;
    }

    const basicAuthPlan = await this.planBasicAuth(data.basicAuth, ingress.namespace, 'update');
    const clearBasicAuth = data.basicAuth?.enabled === false;

    let basicAuth;
    if (basicAuthPlan.via === 'cilium') {
      basicAuth = data.basicAuth;
    } else if (clearBasicAuth) {
      basicAuth = { enabled: false, username: '', password: '' };
    }

    const claim = rawHost !== ingress.host ? await this.claimHost(rawHost, project.id) : null;
    try {
      try {
        await this.k8sNetwork.updateIngress({
          namespace: ingress.namespace,
          name: ingress.name,
          host: rawHost,
          paths: pathBackends.map((pb) => ({
            path: pb.path,
            pathType: pb.pathType,
            serviceName: pb.serviceName,
            servicePort: pb.servicePort
          })),
          tlsSecretName: tlsSecretName || undefined,
          tlsHosts,
          ingressClassName: profile.ingressClass,
          entrypoints,
          annotations: sanitizedAnnotations,
          basicAuth
        });
      } catch (error) {
        if (error instanceof BadRequestException) {
          throw error;
        }
        throw new BadRequestException(`Couldn't update the domain in Kubernetes: ${error.message}`);
      }

      const firstRoute = pathBackends[0];

      await this.syncBasicAuthOnUpdate(ingress, basicAuthPlan, clearBasicAuth);

      await (claim?.tx ?? this.prisma).ingress.update({
        where: { id: ingressId },
        data: {
          deploymentId: firstRoute.deploymentId,
          serviceId: firstRoute.serviceId,
          servicePort: firstRoute.servicePort,
          host: rawHost,
          path: firstRoute.path,
          tlsSecretName,
          tlsHosts,
          entrypoints,
          clusterIssuer,
          annotations:
            Object.keys(sanitizedAnnotations).length > 0
              ? (sanitizedAnnotations as Prisma.JsonObject)
              : undefined
        }
      });
      await claim?.close(true);
    } catch (claimError) {
      await claim?.close(false);
      throw claimError;
    }

    for (const pb of pathBackends) {
      const svc = allServices.find((s) => s.id === pb.serviceId);
      if (svc && !svc.domain) {
        await this.prisma.service.update({
          where: { id: pb.serviceId },
          data: { domain: rawHost }
        });
      }
    }

    await this.settleServiceDomains(ingress.namespace, ingress.host);

    this.warmFavicon(rawHost);

    void this.audit.log({
      action: 'ingress.updated',
      actorUserId: user.id,
      actorEmail: user.email,
      organizationId: project.organizationId,
      projectId,
      targetType: 'ingress',
      targetId: ingressId,
      targetLabel: rawHost,
      metadata: {
        host: [ingress.host, rawHost],
        path: [ingress.path, pathBackends[0]?.path ?? null],
        tls: [Boolean(ingress.tlsSecretName), tlsEnabled]
      }
    });

    return this.projects.getProject(projectId, clerkId, userData);
  }

  private async mirroredIngress(namespace: string, name: string): Promise<any | null> {
    const row = await this.prisma.k8sObject.findFirst({
      where: { kind: 'Ingress', namespace, name },
      select: { manifest: true }
    });
    return row?.manifest ?? null;
  }

  async deleteDeploymentIngress(
    deploymentId: string,
    ingressId: string,
    clerkId: string,
    userData?: {
      email?: string;
      username?: string;
      firstName?: string;
      lastName?: string;
      imageUrl?: string;
    }
  ) {
    const user = await this.usersService.findOrCreateByClerkId(clerkId, userData);

    if (!user) {
      throw new NotFoundException('User not found');
    }

    const ingress = await this.prisma.ingress.findFirst({
      where: { id: ingressId, deploymentId },
      include: {
        deployment: {
          include: {
            project: {
              include: {
                organization: true
              }
            }
          }
        }
      }
    });

    if (!ingress || !ingress.deployment) {
      throw new NotFoundException('Domain not found');
    }

    await this.authz.requireProjectEdit(
      ingress.deployment.project.id,
      user.id,
      'manage ingress resources'
    );

    try {
      await this.k8sNetwork.deleteIngress(ingress.namespace, ingress.name);
    } catch (error) {
      if (error instanceof BadRequestException) {
        throw error;
      }
    }

    try {
      await this.prisma.ingress.delete({ where: { id: ingressId } });
    } catch (error) {
      if ((error as { code?: string })?.code !== 'P2025') throw error;
    }

    await this.settleServiceDomains(ingress.namespace, ingress.host);

    const result = await this.prisma.deployment.findUnique({
      where: { id: deploymentId },
      include: {
        project: {
          include: {
            organization: true
          }
        },
        pods: true,
        services: {
          include: {
            ports: true
          }
        },
        envVars: true,
        ingresses: {
          include: {
            service: true
          }
        }
      }
    });

    void this.audit.log({
      action: 'ingress.deleted',
      actorUserId: user.id,
      actorEmail: user.email,
      organizationId: ingress.deployment.project.organizationId,
      projectId: ingress.deployment.projectId,
      deploymentId,
      targetType: 'ingress',
      targetId: ingressId,
      targetLabel: ingress.host + ingress.path
    });

    return this.deployments.addInternalUrlsToDeployment(result);
  }

  async deleteProjectIngress(
    projectId: string,
    ingressId: string,
    clerkId: string,
    userData?: {
      email?: string;
      username?: string;
      firstName?: string;
      lastName?: string;
      imageUrl?: string;
    }
  ) {
    const user = await this.usersService.findOrCreateByClerkId(clerkId, userData);

    if (!user) {
      throw new NotFoundException('User not found');
    }

    const ingress = await this.prisma.ingress.findFirst({
      where: { id: ingressId, projectId },
      include: {
        project: {
          include: {
            organization: true
          }
        }
      }
    });

    if (!ingress || !ingress.project) {
      throw new NotFoundException('Domain not found');
    }

    await this.authz.requireProjectEdit(ingress.project.id, user.id, 'manage ingress resources');

    const siblings = await this.prisma.ingress.findMany({
      where: {
        namespace: ingress.namespace,
        name: ingress.name,
        id: { not: ingress.id }
      }
    });

    const profile = await this.profileFor(ingress.namespace);
    if (siblings.length > 0) {
      try {
        const k8sIngress = await this.k8sNetwork.readIngress(ingress.namespace, ingress.name);
        const remainingPaths = (k8sIngress?.spec?.rules?.[0]?.http?.paths ?? [])
          .filter((p: any) => (p.path || '/') !== ingress.path)
          .map((p: any) => ({
            path: p.path || '/',
            pathType: p.pathType || 'Prefix',
            serviceName: p.backend?.service?.name || '',
            servicePort: p.backend?.service?.port?.number || 0
          }));

        if (remainingPaths.length > 0) {
          const existingAnnotations = (ingress.annotations as Record<string, string> | null) ?? {};
          const existingEntrypoints = Array.isArray(ingress.entrypoints) ? ingress.entrypoints : [];

          await this.k8sNetwork.updateIngress({
            namespace: ingress.namespace,
            name: ingress.name,
            host: ingress.host,
            paths: remainingPaths,
            tlsSecretName: ingress.tlsSecretName || undefined,
            tlsHosts: ingress.tlsHosts ?? [],
            ingressClassName: profile.ingressClass,
            entrypoints: existingEntrypoints,
            annotations: existingAnnotations
          });
        }
      } catch (error) {
        if (error instanceof BadRequestException) {
          throw error;
        }
      }
    } else {
      try {
        await this.k8sNetwork.deleteIngress(ingress.namespace, ingress.name);
      } catch (error) {
        if (error instanceof BadRequestException) {
          throw error;
        }
      }
    }

    try {
      await this.prisma.ingress.delete({ where: { id: ingressId } });
    } catch (error) {
      if ((error as { code?: string })?.code !== 'P2025') throw error;
    }

    await this.settleServiceDomains(ingress.namespace, ingress.host);

    void this.audit.log({
      action: 'ingress.deleted',
      actorUserId: user.id,
      actorEmail: user.email,
      organizationId: ingress.project.organizationId,
      projectId,
      targetType: 'ingress',
      targetId: ingressId,
      targetLabel: ingress.host + ingress.path,
      metadata: { scope: 'project' }
    });

    return { success: true };
  }

  async updateDeploymentIngress(
    deploymentId: string,
    ingressId: string,
    data: {
      host: string;
      path?: string;
      serviceName?: string;
      servicePort?: number;
      tlsEnabled?: boolean;
      annotations?: Record<string, string>;
      basicAuth?: {
        enabled: boolean;
        username?: string;
        password?: string;
      };
    },
    clerkId: string,
    userData?: {
      email?: string;
      username?: string;
      firstName?: string;
      lastName?: string;
      imageUrl?: string;
    }
  ) {
    const user = await this.usersService.findOrCreateByClerkId(clerkId, userData);

    if (!user) {
      throw new NotFoundException('User not found');
    }

    const ingress = await this.prisma.ingress.findFirst({
      where: { id: ingressId, deploymentId },
      include: {
        deployment: {
          include: {
            project: {
              include: {
                organization: true
              }
            },
            services: {
              include: {
                ports: true
              }
            },
            ingresses: true
          }
        }
      }
    });

    if (!ingress || !ingress.deployment) {
      throw new NotFoundException('Domain not found');
    }

    const deployment = ingress.deployment;

    await this.authz.requireProjectEdit(deployment.project.id, user.id, 'manage ingress resources');

    const rawHost = String(data.host || '')
      .trim()
      .toLowerCase();

    if (!rawHost) {
      throw new BadRequestException('Host is required');
    }

    if (rawHost.length > 253) {
      throw new BadRequestException('Host exceeds maximum length');
    }

    const hostPattern =
      /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;

    if (!hostPattern.test(rawHost)) {
      throw new BadRequestException('Host is invalid');
    }

    if (rawHost !== ingress.host) {
      await this.access.assertHostnameAvailable(rawHost, deployment.project.id);
    }

    let path = String(data.path || '/').trim();
    if (!path) {
      path = '/';
    }
    if (!path.startsWith('/')) {
      path = `/${path}`;
    }
    if (path.length > 255) {
      throw new BadRequestException('Path exceeds maximum length');
    }
    const pathPattern = /^\/[A-Za-z0-9\-._/]*$/;
    if (!pathPattern.test(path)) {
      throw new BadRequestException('Path contains invalid characters');
    }

    const duplicate = deployment.ingresses.find(
      (entry) => entry.id !== ingressId && entry.host === rawHost && entry.path === path
    );

    if (duplicate) {
      throw new BadRequestException('A domain with this host and path already exists');
    }

    const profile = await this.profileFor(ingress.namespace);
    const ingressClassName = profile.ingressClass;

    const tlsEnabled = ingressServesTls(profile, rawHost, data.tlsEnabled !== false);
    const wildcardSecret = wildcardTlsSecretFor(rawHost, profile.wildcards);
    let tlsSecretName: string | null = ingress.tlsSecretName;
    if (tlsEnabled) {
      if (wildcardSecret) {
        tlsSecretName = wildcardSecret;
      } else if (!tlsSecretName || isWildcardTlsSecret(tlsSecretName, profile.wildcards)) {
        tlsSecretName = `${OWN_CERT_PREFIX}${randomUUID()}`;
        if (tlsSecretName.length > 255) {
          throw new BadRequestException('TLS secret name is too long');
        }
      }
    } else {
      tlsSecretName = null;
    }

    const clusterIssuer = tlsEnabled && !wildcardSecret ? profile.issuer : null;

    const entrypoints = tlsEnabled ? ['websecure'] : ['web'];

    const annotationsInput =
      data.annotations && typeof data.annotations === 'object' ? data.annotations : {};

    const sanitizedAnnotations: Record<string, string> = tenantIngressAnnotations(annotationsInput);

    if (tlsEnabled) {
      sanitizedAnnotations['acme.cert-manager.io/http01-edit-in-place'] = 'true';
    }

    if (clusterIssuer) {
      sanitizedAnnotations['cert-manager.io/cluster-issuer'] = clusterIssuer;
    }

    const services = Array.isArray(deployment.services) ? deployment.services : [];

    if (services.length === 0) {
      throw new BadRequestException('This app has no ports to attach a domain to');
    }

    const requestedServiceName = String(data.serviceName || '').trim();
    const requestedPort =
      data.servicePort !== undefined && data.servicePort !== null ? Number(data.servicePort) : null;

    if (requestedPort !== null) {
      if (!Number.isInteger(requestedPort) || requestedPort <= 0) {
        throw new BadRequestException('Port must be a positive integer');
      }
    }

    let targetService =
      requestedServiceName.length > 0
        ? services.find((service) => service.name === requestedServiceName)
        : null;

    if (requestedServiceName.length > 0 && !targetService) {
      throw new BadRequestException('Selected port not found');
    }

    if (!targetService) {
      if (requestedPort !== null) {
        targetService = services.find((service) => {
          const ports = Array.isArray((service as any).ports) ? (service as any).ports : [];
          if (ports.some((port) => port.port === requestedPort)) {
            return true;
          }
          if (Number(service.port) === requestedPort) {
            return true;
          }
          return false;
        });
      }
    }

    if (!targetService) {
      targetService = ingress.serviceId
        ? services.find((s) => s.id === ingress.serviceId) || services[0]
        : services[0];
    }

    const servicePorts = Array.isArray((targetService as any).ports)
      ? (targetService as any).ports
      : [];

    let selectedPort = null as {
      port: number;
      targetPort: number;
    } | null;

    if (requestedPort !== null) {
      selectedPort = servicePorts.find((port) => Number(port.port) === requestedPort) || null;
      if (!selectedPort && Number(targetService.port) === requestedPort) {
        selectedPort = {
          port: Number(targetService.port),
          targetPort:
            targetService.targetPort !== null && targetService.targetPort !== undefined
              ? Number(targetService.targetPort)
              : Number(targetService.port)
        };
      }
    }

    if (!selectedPort) {
      if (servicePorts.length > 0) {
        const firstPort = servicePorts[0];
        selectedPort = {
          port: Number(firstPort.port),
          targetPort:
            firstPort.targetPort !== null && firstPort.targetPort !== undefined
              ? Number(firstPort.targetPort)
              : Number(firstPort.port)
        };
      } else {
        selectedPort = {
          port: Number(targetService.port),
          targetPort:
            targetService.targetPort !== null && targetService.targetPort !== undefined
              ? Number(targetService.targetPort)
              : Number(targetService.port)
        };
      }
    }

    if (
      !Number.isInteger(selectedPort.port) ||
      selectedPort.port <= 0 ||
      !Number.isInteger(selectedPort.targetPort) ||
      selectedPort.targetPort <= 0
    ) {
      throw new BadRequestException('Selected port is invalid');
    }

    const tlsHosts = tlsSecretName ? [rawHost] : [];

    const basicAuthPlan = await this.planBasicAuth(data.basicAuth, ingress.namespace, 'update');
    const clearBasicAuth = data.basicAuth?.enabled === false;

    const claim =
      rawHost !== ingress.host ? await this.claimHost(rawHost, deployment.project.id) : null;
    try {
      try {
        let basicAuthConfig;
        if (basicAuthPlan.via === 'cilium') {
          basicAuthConfig = data.basicAuth;
        } else if (clearBasicAuth) {
          basicAuthConfig = { enabled: false, username: '', password: '' };
        }

        await this.k8sNetwork.updateIngress({
          namespace: ingress.namespace,
          name: ingress.name,
          host: rawHost,
          path,
          pathType: 'Prefix',
          serviceName: targetService.name,
          servicePort: selectedPort.port,
          serviceTargetPort: selectedPort.targetPort,
          tlsSecretName: tlsSecretName || undefined,
          tlsHosts,
          ingressClassName,
          entrypoints,
          annotations: sanitizedAnnotations,
          basicAuth: basicAuthConfig as any
        });
      } catch (error) {
        if (error instanceof BadRequestException) {
          throw error;
        }
        throw new BadRequestException(`Couldn't update the domain in Kubernetes: ${error.message}`);
      }

      await this.syncBasicAuthOnUpdate(ingress, basicAuthPlan, clearBasicAuth);

      const annotationsPayload =
        Object.keys(sanitizedAnnotations).length > 0
          ? (sanitizedAnnotations as Prisma.JsonObject)
          : undefined;

      await (claim?.tx ?? this.prisma).ingress.update({
        where: { id: ingressId },
        data: {
          serviceId: targetService.id,
          servicePort: selectedPort.port,
          host: rawHost,
          path,
          tlsSecretName,
          tlsHosts,
          entrypoints,
          clusterIssuer,
          annotations: annotationsPayload
        }
      });
      await claim?.close(true);
    } catch (claimError) {
      await claim?.close(false);
      throw claimError;
    }

    if (!targetService.domain) {
      await this.prisma.service.update({
        where: { id: targetService.id },
        data: {
          domain: rawHost
        }
      });
    }

    await this.settleServiceDomains(ingress.namespace, ingress.host);

    const result = await this.prisma.deployment.findUnique({
      where: { id: deploymentId },
      include: {
        pods: true,
        services: {
          include: {
            ports: true
          }
        },
        envVars: true,
        ingresses: {
          include: {
            service: true
          }
        },
        project: {
          include: {
            organization: true
          }
        }
      }
    });

    this.warmFavicon(rawHost);

    void this.audit.log({
      action: 'ingress.updated',
      actorUserId: user.id,
      actorEmail: user.email,
      organizationId: deployment.project.organizationId,
      projectId: deployment.projectId,
      deploymentId,
      targetType: 'ingress',
      targetId: ingressId,
      targetLabel: rawHost,
      metadata: { host: [ingress.host, rawHost], path: [ingress.path, path] }
    });

    return this.deployments.addInternalUrlsToDeployment(result);
  }

  /**
   * Basic auth has two enforcement points and the cluster decides which. With
   * Cilium it is an Envoy filter bound to the Service, which is stronger: it
   * also covers traffic that never passed the ingress controller. Without it,
   * the same credentials are enforced by the protection proxy, which needs
   * nothing from the CNI. Either way the caller's `basicAuth` request is
   * honoured, so the API behaves the same on a self-hosted k3s box.
   */
  private async planBasicAuth(
    basicAuth: { enabled?: boolean; username?: string; password?: string } | undefined,
    namespace: string,
    context: 'create' | 'update' = 'create'
  ): Promise<BasicAuthPlan> {
    if (!basicAuth?.enabled) return { via: 'none' };

    const username = String(basicAuth.username || '').trim();
    const password = String(basicAuth.password || '');
    if (!username || !password) {
      // On update, `{ enabled: true }` with no credentials is how a caller says
      // "leave the existing wall alone" while changing something else. On
      // create there is nothing to leave alone, and quietly publishing a host
      // the caller asked to protect is the bug this whole path exists to fix.
      if (context === 'update') return { via: 'none' };
      throw new BadRequestException('Basic auth requires a username and a password');
    }
    assertProtectionPassword(password);
    if (await this.kubernetesService.isCiliumAvailableFor(namespace)) return { via: 'cilium' };
    await this.k8sNetwork.assertProtectionProxyAvailable(namespace);

    // RFC 7617 credentials are colon-delimited, so a colon in the username
    // makes the split ambiguous. The Envoy filter has the same constraint but
    // never validated it.
    if (username.includes(':')) {
      throw new BadRequestException("Basic auth username can't contain a colon");
    }
    return { via: 'proxy', username, passwordHash: await bcrypt.hash(password, 10) };
  }

  /**
   * Repoint an already-created Ingress at the protection proxy and record the
   * credentials. Throws if the repoint did not take: unlike the reconciler-
   * backed modes, a caller who asked for a password must not be told the host
   * is protected while it still serves the app directly.
   *
   * The host is public for the moment between `createIngress` and this call.
   * The Cilium path has no such window, since the Envoy filter is installed
   * before the Ingress exists.
   */
  private async enableProxyBasicAuth(
    namespace: string,
    ingressName: string,
    plan: { username: string; passwordHash: string },
    onlyPath?: string | null
  ): Promise<void> {
    const where = {
      namespace,
      name: ingressName,
      ...(onlyPath === undefined ? {} : { path: onlyPath })
    };
    const rows = await this.prisma.ingress.findMany({ where, select: { path: true } });
    const result = await this.k8sNetwork.enableProtectionProxy(
      namespace,
      ingressName,
      rows.map((row) => row.path || '/')
    );
    if (result !== 'applied') {
      throw new BadRequestException(
        "Couldn't put this domain behind basic auth, so it would have no password. " +
          "Orchard didn't create anything. Try again in a moment."
      );
    }

    await this.prisma.ingress.updateMany({
      where,
      data: {
        protectionMode: 'basic',
        protectionUsername: plan.username,
        protectionPasswordHash: plan.passwordHash,
        protectionBypassSecret: this.crypto.seal(randomBytes(32).toString('hex'))
      }
    });
  }

  /**
   * Called after `updateIngress`, which rewrites every path backend to the app
   * itself. Any host that was behind the protection proxy is served directly
   * from that moment until something puts it back, so re-applying here rather
   * than waiting out the ten-minute reconciler is the difference between a
   * blip and ten minutes of an unprotected host.
   */
  private async syncBasicAuthOnUpdate(
    ingress: {
      id: string;
      namespace: string;
      name: string;
      path: string | null;
      protectionMode: IngressProtectionMode;
    },
    plan: BasicAuthPlan,
    disableRequested: boolean
  ): Promise<void> {
    if (plan.via === 'proxy') {
      await this.enableProxyBasicAuth(ingress.namespace, ingress.name, plan, ingress.path);
      return;
    }

    if (disableRequested && ingress.protectionMode === 'basic') {
      await this.prisma.ingress.update({
        where: { id: ingress.id },
        data: {
          protectionMode: 'none',
          protectionUsername: null,
          protectionPasswordHash: null,
          protectionBypassSecret: null
        }
      });
      await this.k8sNetwork.disableProtectionProxy(ingress.namespace, ingress.name);
      return;
    }

    if (ingress.protectionMode === 'none') {
      const walledSiblings = await this.prisma.ingress.count({
        where: {
          namespace: ingress.namespace,
          name: ingress.name,
          id: { not: ingress.id },
          OR: [{ protectionMode: { not: 'none' } }, { redirectTarget: { not: null } }]
        }
      });
      if (walledSiblings === 0) return;
    }

    const result = await this.k8sNetwork.enableProtectionProxy(ingress.namespace, ingress.name);
    if (result === 'applied') return;

    if (ingress.protectionMode === 'basic') {
      throw new BadRequestException(
        "The domain was updated but couldn't be put back behind basic auth, so it has no password. " +
          'Retry the update, or Orchard restores it within 10 minutes.'
      );
    }
    this.logger.error(
      `Protection proxy not re-applied to ${ingress.namespace}/${ingress.name} after update (${result}); ` +
        'Orchard retries within 10 minutes'
    );
  }

  async updateIngressProtection(
    projectId: string,
    ingressId: string,
    userId: string,
    mode: IngressProtectionMode,
    password?: string,
    bypassPaths?: string[],
    username?: string
  ) {
    await this.authz.requireProjectEdit(projectId, userId, 'manage ingress protection');

    if (mode === 'orchard' && !ORCHARD_LOGIN_PROTECTION_ENABLED) {
      throw new BadRequestException(
        '"Sign in with Orchard" protection is off on this instance. ' +
          'Use basic auth or a shared password instead, or set protection.orchardLogin=true in the chart.'
      );
    }

    const ingress = await this.prisma.ingress.findFirst({
      where: { id: ingressId, projectId },
      include: {
        service: { include: { ports: true } },
        project: { include: { organization: true } }
      }
    });

    if (!ingress) throw new NotFoundException('Domain not found');
    if (ingress.redirectTarget) {
      throw new BadRequestException("Redirect domains can't use protection");
    }

    const wasProtected = ingress.protectionMode !== 'none';
    const willProtect = mode !== 'none';

    let protectionPasswordHash: string | null = null;
    let protectionUsername: string | null = null;
    let protectionBypassSecret = this.crypto.open(ingress.protectionBypassSecret);

    if (mode === 'password') {
      if (!password) throw new BadRequestException('Password is required for password protection');
      assertProtectionPassword(password);
      protectionPasswordHash = await bcrypt.hash(password, 10);
    }

    if (mode === 'basic') {
      const cleanUsername = String(username || '').trim();
      if (!cleanUsername) throw new BadRequestException('Username is required for basic auth');
      if (!password) throw new BadRequestException('Password is required for basic auth');
      assertProtectionPassword(password);
      // RFC 7617 credentials are colon-delimited, so a colon in the username
      // makes the split ambiguous and the account unusable.
      if (cleanUsername.includes(':')) {
        throw new BadRequestException("Basic auth username can't contain a colon");
      }
      protectionUsername = cleanUsername;
      protectionPasswordHash = await bcrypt.hash(password, 10);
    }

    if (willProtect && !protectionBypassSecret) {
      protectionBypassSecret = randomBytes(32).toString('hex');
    }

    if (!willProtect) {
      protectionBypassSecret = null;
      protectionPasswordHash = null;
      protectionUsername = null;
    }

    let normalizedBypassPaths = ingress.protectionBypassPaths;
    if (bypassPaths !== undefined) {
      if (!Array.isArray(bypassPaths)) {
        throw new BadRequestException('Bypass paths must be a list');
      }
      if (bypassPaths.length > 20) {
        throw new BadRequestException('At most 20 bypass paths are allowed');
      }
      const seen = new Set<string>();
      for (const raw of bypassPaths) {
        const normalized = normalizeBypassPath(raw);
        if (!normalized) {
          throw new BadRequestException(
            `Invalid bypass path: ${String(raw)}. Paths must start with / and can't be / itself.`
          );
        }
        seen.add(normalized);
      }
      normalizedBypassPaths = Array.from(seen);
    }
    if (!willProtect) {
      normalizedBypassPaths = [];
    }

    if (willProtect) {
      const result = await this.k8sNetwork.enableProtectionProxy(ingress.namespace, ingress.name, [
        ingress.path || '/'
      ]);
      if (result === 'failed') {
        // Saying "protected" while the app is still served directly is the one
        // outcome worth failing the request over. The 10-minute reconciler
        // would eventually fix it, but the user should not be told it is done.
        throw new BadRequestException(
          "Couldn't protect this domain, so it's still public. " +
            "Orchard didn't save the setting. Try again in a moment."
        );
      }
    }

    const annotations = (ingress.annotations as Record<string, string>) || {};
    if (willProtect) {
      annotations['orchard.my/protection'] = mode;
    } else {
      delete annotations['orchard.my/protection'];
    }

    await this.prisma.ingress.update({
      where: { id: ingressId },
      data: {
        protectionMode: mode,
        protectionUsername,
        protectionPasswordHash,
        protectionBypassSecret: this.crypto.seal(protectionBypassSecret),
        protectionBypassPaths: normalizedBypassPaths,
        annotations: annotations as Prisma.JsonObject
      }
    });

    if (wasProtected && !willProtect) {
      await this.k8sNetwork.disableProtectionProxy(ingress.namespace, ingress.name);
    }

    void this.audit.log({
      action: willProtect ? 'ingress.protection.enabled' : 'ingress.protection.disabled',
      actorUserId: userId,
      organizationId: ingress.project.organizationId,
      projectId,
      targetType: 'ingress',
      targetId: ingressId,
      targetLabel: ingress.host,
      metadata: { mode }
    });

    return {
      protectionMode: mode,
      protectionBypassSecret: willProtect ? protectionBypassSecret : null,
      protectionBypassPaths: normalizedBypassPaths,
      openPaths: await this.openPathsBeside(projectId, ingress.host, ingressId)
    };
  }

  private async openPathsBeside(projectId: string, host: string, ingressId: string) {
    const rows = await this.prisma.ingress.findMany({
      where: {
        projectId,
        host,
        id: { not: ingressId },
        protectionMode: 'none',
        redirectTarget: null
      },
      select: { path: true }
    });
    return rows.map((row) => row.path || '/').sort();
  }

  async getIngressProtection(projectId: string, ingressId: string, userId: string) {
    await this.authz.requireProjectEdit(projectId, userId, 'view ingress protection');

    const ingress = await this.prisma.ingress.findFirst({
      where: { id: ingressId, projectId },
      select: {
        host: true,
        protectionMode: true,
        protectionUsername: true,
        protectionBypassSecret: true,
        project: { select: { organizationId: true } }
      }
    });

    if (!ingress) throw new NotFoundException('Domain not found');

    if (ingress.protectionMode !== 'none' && ingress.protectionBypassSecret) {
      void this.audit.log({
        action: 'ingress.protection.secret.revealed',
        actorUserId: userId,
        organizationId: ingress.project.organizationId,
        projectId,
        targetType: 'ingress',
        targetId: ingressId,
        targetLabel: ingress.host
      });
    }

    return {
      protectionMode: ingress.protectionMode,
      protectionUsername: ingress.protectionMode === 'basic' ? ingress.protectionUsername : null,
      protectionBypassSecret:
        ingress.protectionMode !== 'none' ? this.crypto.open(ingress.protectionBypassSecret) : null,
      openPaths: await this.openPathsBeside(projectId, ingress.host, ingressId)
    };
  }
}
