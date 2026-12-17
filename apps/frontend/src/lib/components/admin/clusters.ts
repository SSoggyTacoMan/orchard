import type { ClusterStatus } from '../ui/status';

export const HOME_CLUSTER = 'home';

export const CLUSTER_ID_PATTERN = /^[a-z]([a-z0-9-]{0,22}[a-z0-9])?$/;

export function memberChartInstall(clusterId: string): string {
	return [
		'helm install orchard-member oci://ghcr.io/hackclub/orchard/charts/orchard-member \\',
		'  --namespace orchard --create-namespace \\',
		`  --set clusterId=${clusterId || '<id>'}`
	].join('\n');
}

export interface ClusterSettings {
	ingressClass?: string;
	ingressNamespaces?: string;
	storageClass?: string;
	certIssuer?: string;
	appDomain?: string;
	publicDeploymentDomain?: string;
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
	registryProject?: string;
}

export type ClusterSettingKey = keyof ClusterSettings;

export type ClusterAuth = 'in_cluster' | 'kubeconfig' | 'oidc';

export interface ClusterView {
	id: string;
	name: string;
	isDefault: boolean;
	isHome: boolean;
	auth: ClusterAuth;
	apiServer: string | null;
	status: ClusterStatus;
	statusMessage: string | null;
	kubernetesVersion: string | null;
	lastSeenAt: string | null;
	settings: ClusterSettings;
	counts: { organizations: number; environments: number; nodes: number };
}

export type SettingKind = 'text' | 'port' | 'list' | 'toggle';

export interface SettingField {
	key: ClusterSettingKey;
	label: string;
	kind: SettingKind;
	env: string;
	memberDefault?: string;
	example: string;
	mono?: boolean;
}

export interface SettingGroup {
	id: string;
	title: string;
	fields: SettingField[];
}

export const SETTING_GROUPS: SettingGroup[] = [
	{
		id: 'networking',
		title: 'Networking',
		fields: [
			{
				key: 'ingressClass',
				label: 'Ingress class',
				kind: 'text',
				env: 'K8S_INGRESS_CLASS',
				memberDefault: 'Cluster default',
				example: 'traefik',
				mono: true
			},
			{
				key: 'ingressNamespaces',
				label: 'Ingress controller namespaces',
				kind: 'list',
				env: 'TENANT_INGRESS_NAMESPACES',
				memberDefault: 'network',
				example: 'network'
			},
			{
				key: 'certIssuer',
				label: 'Certificate issuer',
				kind: 'text',
				env: 'CERT_CLUSTER_ISSUER',
				memberDefault: 'None (HTTP only)',
				example: 'letsencrypt-prod',
				mono: true
			},
			{
				key: 'appDomain',
				label: 'App domain',
				kind: 'text',
				env: 'APP_DOMAIN',
				example: 'fra.orchard.my',
				mono: true
			},
			{
				key: 'publicDeploymentDomain',
				label: 'Public deployment domain',
				kind: 'text',
				env: 'PUBLIC_DEPLOYMENT_DOMAIN',
				example: 'fra.orchard.app',
				mono: true
			},
			{
				key: 'wildcardDomains',
				label: 'Wildcard certificates',
				kind: 'list',
				env: 'PLATFORM_WILDCARD_DOMAINS',
				example: 'fra.orchard.my=wildcard-tls'
			},
			{
				key: 'wildcardTlsSourceNamespace',
				label: 'Wildcard certificate namespace',
				kind: 'text',
				env: 'WILDCARD_TLS_SOURCE_NAMESPACE',
				example: 'cert-manager',
				mono: true
			},
			{
				key: 'publicExposureIp',
				label: 'Public IP',
				kind: 'text',
				env: 'PUBLIC_EXPOSURE_IP',
				example: '203.0.113.10',
				mono: true
			},
			{
				key: 'ingressCname',
				label: 'Ingress CNAME',
				kind: 'text',
				env: 'INGRESS_CNAME',
				example: 'lb.fra.orchard.my',
				mono: true
			},
			{
				key: 'publicHttpPort',
				label: 'HTTP port',
				kind: 'port',
				env: 'PUBLIC_HTTP_PORT',
				memberDefault: '80',
				example: '80',
				mono: true
			},
			{
				key: 'publicHttpsPort',
				label: 'HTTPS port',
				kind: 'port',
				env: 'PUBLIC_HTTPS_PORT',
				memberDefault: '443',
				example: '443',
				mono: true
			}
		]
	},
	{
		id: 'storage',
		title: 'Storage',
		fields: [
			{
				key: 'storageClass',
				label: 'Storage class',
				kind: 'text',
				env: 'K8S_STORAGE_CLASS',
				memberDefault: 'Cluster default',
				example: 'fast-ssd',
				mono: true
			}
		]
	},
	{
		id: 'registry',
		title: 'Registry',
		fields: [
			{
				key: 'registryProject',
				label: 'Registry project',
				kind: 'text',
				env: 'REGISTRY_PROJECT',
				example: 'orchard-fra',
				mono: true
			}
		]
	},
	{
		id: 'databases',
		title: 'Databases',
		fields: [
			{
				key: 'cnpgOperatorNamespace',
				label: 'CloudNativePG namespace',
				kind: 'text',
				env: 'CNPG_OPERATOR_NAMESPACE',
				memberDefault: 'postgresql',
				example: 'cnpg-system',
				mono: true
			},
			{
				key: 'backupProxyEndpoint',
				label: 'Backup proxy',
				kind: 'text',
				env: 'BACKUP_PROXY_ENDPOINT',
				example: 'https://backups.orchard.my',
				mono: true
			}
		]
	},
	{
		id: 'security',
		title: 'Security',
		fields: [
			{
				key: 'ciliumEnabled',
				label: 'Cilium policies',
				kind: 'toggle',
				env: 'CILIUM_ENABLED',
				memberDefault: 'Auto-detect',
				example: ''
			},
			{
				key: 'tenantRuntimeClass',
				label: 'Tenant runtime class',
				kind: 'text',
				env: 'TENANT_RUNTIME_CLASS',
				memberDefault: 'Cluster default',
				example: 'gvisor',
				mono: true
			},
			{
				key: 'extraDenyCidrs',
				label: 'Extra denied ranges',
				kind: 'list',
				env: 'PLATFORM_EXTRA_DENY_CIDRS',
				example: '203.0.113.0/24'
			}
		]
	}
];

export const SETTING_FIELDS: SettingField[] = SETTING_GROUPS.flatMap((g) => g.fields);

export type SettingsDraft = Record<ClusterSettingKey, string>;

export function settingPlaceholder(field: SettingField, isHome: boolean): string {
	if (isHome) return `Inherits ${field.env}`;
	return field.memberDefault ?? field.example;
}

export function emptyDraft(): SettingsDraft {
	return Object.fromEntries(SETTING_FIELDS.map((f) => [f.key, ''])) as SettingsDraft;
}

export function draftFromSettings(settings: ClusterSettings | null | undefined): SettingsDraft {
	const draft = emptyDraft();
	for (const field of SETTING_FIELDS) {
		const value = settings?.[field.key];
		if (value === undefined || value === null) continue;
		if (field.kind === 'toggle') draft[field.key] = value ? 'on' : 'off';
		else draft[field.key] = String(value);
	}
	return draft;
}

export function splitList(value: string): string[] {
	return value
		.split(',')
		.map((v) => v.trim())
		.filter(Boolean);
}

export function joinList(values: string[]): string {
	return values
		.map((v) => v.trim())
		.filter(Boolean)
		.join(',');
}

export function parsePort(value: string): number | null {
	const trimmed = value.trim();
	if (!/^\d+$/.test(trimmed)) return null;
	const n = Number(trimmed);
	return n >= 1 && n <= 65535 ? n : null;
}

export const REGISTRY_PROJECT_PATTERN = /^[a-z0-9][a-z0-9._-]{0,254}$/;

export function fieldError(field: SettingField, value: string): string | null {
	if (field.kind === 'port' && value.trim() && parsePort(value) === null) {
		return 'Use a whole number from 1 to 65535.';
	}
	if (
		field.key === 'registryProject' &&
		value.trim() &&
		!REGISTRY_PROJECT_PATTERN.test(value.trim().toLowerCase())
	) {
		return 'Use letters, numbers, dots, dashes or underscores, starting with a letter or number.';
	}
	return null;
}

export function cidrError(value: string): string | null {
	const match = value.match(/^([0-9a-fA-F:.]+)\/(\d{1,3})$/);
	if (!match) return 'Use a range such as 203.0.113.0/24.';
	const bits = Number(match[2]);
	const v6 = match[1].includes(':');
	if (bits > (v6 ? 128 : 32)) return 'That prefix is too long.';
	return null;
}

export function settingsFromDraft(draft: SettingsDraft): ClusterSettings {
	const out: Record<string, string | number | boolean> = {};
	for (const field of SETTING_FIELDS) {
		const raw = (draft[field.key] ?? '').trim();
		if (!raw) continue;
		if (field.kind === 'toggle') {
			if (raw === 'on') out[field.key] = true;
			else if (raw === 'off') out[field.key] = false;
		} else if (field.kind === 'port') {
			const port = parsePort(raw);
			if (port !== null) out[field.key] = port;
		} else if (field.kind === 'list') {
			const joined = joinList(splitList(raw));
			if (joined) out[field.key] = joined;
		} else {
			out[field.key] = raw;
		}
	}
	return out as ClusterSettings;
}

export function groupDirty(group: SettingGroup, draft: SettingsDraft, saved: SettingsDraft) {
	return group.fields.some((f) => (draft[f.key] ?? '').trim() !== (saved[f.key] ?? '').trim());
}

export function groupValid(group: SettingGroup, draft: SettingsDraft) {
	return group.fields.every((f) => !fieldError(f, draft[f.key] ?? ''));
}

export function mergeGroup(
	group: SettingGroup,
	draft: SettingsDraft,
	saved: SettingsDraft
): SettingsDraft {
	const next = { ...saved };
	for (const field of group.fields) next[field.key] = draft[field.key] ?? '';
	return next;
}

export function clusterIdFrom(name: string): string {
	const slug = name
		.normalize('NFKD')
		.replace(/[̀-ͯ]/g, '')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^[^a-z]+/, '')
		.slice(0, 24)
		.replace(/-+$/, '');
	return slug;
}

export function clusterIdError(id: string, taken: string[] = []): string | null {
	if (!id) return null;
	if (!CLUSTER_ID_PATTERN.test(id)) {
		return 'Lowercase letters, numbers and dashes, starting with a letter, 24 at most.';
	}
	if (taken.includes(id)) return 'Another cluster already uses this ID.';
	return null;
}

export function errorLines(body: unknown, fallback: string): string[] {
	const message = (body as { message?: unknown } | null)?.message;
	const raw = Array.isArray(message) ? message : typeof message === 'string' ? [message] : [];
	const lines = raw
		.flatMap((m) => String(m).split('\n'))
		.map((m) => m.trim())
		.filter(Boolean);
	return lines.length ? lines : [fallback];
}

export function clusterName(clusters: ClusterView[], id: string | null | undefined): string {
	if (!id) return '';
	return clusters.find((c) => c.id === id)?.name ?? id;
}

export function defaultCluster(clusters: ClusterView[]): ClusterView | undefined {
	return clusters.find((c) => c.isDefault) ?? clusters.find((c) => c.isHome);
}

export function clusterFacts(cluster: ClusterView): string[] {
	const counts = [
		plural(cluster.counts.organizations, 'org'),
		plural(cluster.counts.environments, 'environment'),
		plural(cluster.counts.nodes, 'node')
	];
	return cluster.kubernetesVersion ? [cluster.kubernetesVersion, ...counts] : counts;
}

export function plural(n: number, one: string, many = `${one}s`) {
	return `${n} ${n === 1 ? one : many}`;
}

export const AUTH_LABELS: Record<ClusterAuth, string> = {
	in_cluster: 'In-cluster',
	kubeconfig: 'Kubeconfig',
	oidc: 'OIDC'
};
