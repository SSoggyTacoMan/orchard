export const HOME_CLUSTER = 'home';

export interface ClusterSettings {
  ingressClass?: string;
  ingressNamespaces?: string;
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

export type ClusterSettingKey = keyof ClusterSettings;

const SETTING_ENV: Record<ClusterSettingKey, string> = {
  ingressClass: 'K8S_INGRESS_CLASS',
  ingressNamespaces: 'TENANT_INGRESS_NAMESPACES',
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

export const CLUSTER_SETTING_KEYS = Object.keys(SETTING_ENV) as ClusterSettingKey[];

export const HOME_SETTING_DEFAULTS: Readonly<Partial<Record<ClusterSettingKey, string>>> =
  Object.freeze({
    ingressClass: 'haproxy',
    ingressNamespaces: 'network,orchard',
    certIssuer: 'letsencrypt-prod',
    cnpgOperatorNamespace: 'postgresql'
  });

export const MEMBER_SETTING_DEFAULTS: Readonly<Partial<Record<ClusterSettingKey, string>>> =
  Object.freeze({
    ingressNamespaces: 'network',
    cnpgOperatorNamespace: 'postgresql',
    publicHttpPort: '80',
    publicHttpsPort: '443'
  });

export type DefaultedClusterSettingKey = 'cnpgOperatorNamespace' | 'ingressNamespaces';

export function clusterSettingEnv(key: ClusterSettingKey): string {
  return SETTING_ENV[key];
}

const present = (value: unknown): boolean => value !== undefined && value !== null && value !== '';

export function resolveClusterSetting(
  clusterId: string,
  settings: ClusterSettings | null | undefined,
  key: DefaultedClusterSettingKey,
  env?: Record<string, string | undefined>
): string;
export function resolveClusterSetting(
  clusterId: string,
  settings: ClusterSettings | null | undefined,
  key: ClusterSettingKey,
  env?: Record<string, string | undefined>
): string | undefined;
export function resolveClusterSetting(
  clusterId: string,
  settings: ClusterSettings | null | undefined,
  key: ClusterSettingKey,
  env: Record<string, string | undefined> = process.env
): string | undefined {
  const own = settings?.[key];
  if (present(own)) return String(own);
  if (clusterId !== HOME_CLUSTER) return MEMBER_SETTING_DEFAULTS[key];
  const fromEnv = env[SETTING_ENV[key]];
  if (present(fromEnv)) return fromEnv;
  return HOME_SETTING_DEFAULTS[key];
}
