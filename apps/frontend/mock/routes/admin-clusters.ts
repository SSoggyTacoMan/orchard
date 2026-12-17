import { ago } from '../ids.ts';
import { notFound, reply, type Router } from '../router.ts';

type ClusterStatus = 'connecting' | 'ready' | 'unreachable' | 'mismatch' | 'disabled';
type Scenario = 'ok' | 'empty' | 'error';

export interface MockCluster {
	id: string;
	name: string;
	isDefault: boolean;
	isHome: boolean;
	auth: 'in_cluster' | 'kubeconfig' | 'oidc';
	apiServer: string | null;
	status: ClusterStatus;
	statusMessage: string | null;
	kubernetesVersion: string | null;
	lastSeenAt: string | null;
	settings: Record<string, string | number | boolean>;
	readyAt?: number;
	pendingMessage?: string | null;
}

interface Deps {
	scenario: () => Scenario;
	orgs: { id: string; name: string; clusterId: string }[];
	nodes: { clusterId: string }[];
	environments: (orgId: string) => number;
}

export const HOME = 'home';

const ID_PATTERN = /^[a-z]([a-z0-9-]{0,22}[a-z0-9])?$/;

const SETTING_KEYS = new Set([
	'ingressClass',
	'ingressNamespaces',
	'storageClass',
	'certIssuer',
	'appDomain',
	'publicDeploymentDomain',
	'wildcardDomains',
	'wildcardTlsSourceNamespace',
	'publicExposureIp',
	'ingressCname',
	'publicHttpPort',
	'publicHttpsPort',
	'cnpgOperatorNamespace',
	'backupProxyEndpoint',
	'ciliumEnabled',
	'extraDenyCidrs',
	'tenantRuntimeClass',
	'registryProject'
]);

const PREREQUISITES = [
	'ValidatingAdmissionPolicy orchard-registry-images is missing. Install the orchard-member chart.',
	'Network policies are not enforced: no CNI with NetworkPolicy support answered.'
].join('\n');

export function seedClusters(): MockCluster[] {
	return [
		{
			id: HOME,
			name: 'Helsinki',
			isDefault: true,
			isHome: true,
			auth: 'in_cluster',
			apiServer: 'https://10.96.0.1:443',
			status: 'ready',
			statusMessage: null,
			kubernetesVersion: 'v1.37.2',
			lastSeenAt: ago(0.4),
			settings: {}
		},
		{
			id: 'fra',
			name: 'Frankfurt',
			isDefault: false,
			isHome: false,
			auth: 'kubeconfig',
			apiServer: 'https://fra-cp.orchard.my:6443',
			status: 'ready',
			statusMessage: null,
			kubernetesVersion: 'v1.36.4',
			lastSeenAt: ago(0.6),
			settings: {
				appDomain: 'fra.orchard.my',
				publicDeploymentDomain: 'fra.orchard.app',
				wildcardDomains: 'fra.orchard.my=wildcard-fra-tls',
				ingressCname: 'lb.fra.orchard.my',
				ingressClass: 'traefik',
				ingressNamespaces: 'traefik',
				certIssuer: 'letsencrypt-prod',
				storageClass: 'hcloud-volumes',
				backupProxyEndpoint: 'https://backups.orchard.my',
				tenantRuntimeClass: 'gvisor',
				registryProject: 'orchard-fra'
			}
		},
		{
			id: 'sjc',
			name: 'San Jose',
			isDefault: false,
			isHome: false,
			auth: 'kubeconfig',
			apiServer: 'https://198.51.100.20:6443',
			status: 'unreachable',
			statusMessage: 'dial tcp 198.51.100.20:6443: i/o timeout',
			kubernetesVersion: 'v1.35.1',
			lastSeenAt: ago(190),
			settings: { appDomain: 'sjc.orchard.my' }
		},
		{
			id: 'ams',
			name: 'Amsterdam',
			isDefault: false,
			isHome: false,
			auth: 'kubeconfig',
			apiServer: 'https://ams-cp.orchard.my:6443',
			status: 'connecting',
			statusMessage: PREREQUISITES,
			kubernetesVersion: 'v1.37.0',
			lastSeenAt: ago(0.8),
			settings: {},
			pendingMessage: PREREQUISITES
		},
		{
			id: 'lab',
			name: 'Lab',
			isDefault: false,
			isHome: false,
			auth: 'kubeconfig',
			apiServer: 'https://10.20.0.5:6443',
			status: 'disabled',
			statusMessage: null,
			kubernetesVersion: 'v1.36.0',
			lastSeenAt: ago(60 * 26),
			settings: {}
		}
	];
}

export function visibleClusters(clusters: MockCluster[], scenario: Scenario) {
	return scenario === 'empty' ? clusters.filter((c) => c.id === HOME) : clusters;
}

function settle(cluster: MockCluster) {
	if (cluster.status === 'connecting' && cluster.readyAt && Date.now() >= cluster.readyAt) {
		cluster.readyAt = undefined;
		if (cluster.pendingMessage) {
			cluster.statusMessage = cluster.pendingMessage;
		} else {
			cluster.status = 'ready';
			cluster.statusMessage = null;
			cluster.kubernetesVersion = cluster.kubernetesVersion ?? 'v1.36.4';
		}
	}
	if (cluster.status === 'ready' || cluster.status === 'connecting') cluster.lastSeenAt = ago(0.3);
}

function cleanSettings(input: unknown) {
	const out: Record<string, string | number | boolean> = {};
	if (!input || typeof input !== 'object') return out;
	for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
		if (!SETTING_KEYS.has(key)) continue;
		if (value === null || value === undefined || value === '') continue;
		if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
			out[key] = value;
		}
	}
	return out;
}

function kubeconfigProblems(kubeconfig: string): string[] {
	const problems: string[] = [];
	if (!/apiVersion:\s*v1/.test(kubeconfig) || !/clusters:/.test(kubeconfig)) {
		problems.push("This doesn't look like a kubeconfig: no apiVersion or clusters.");
	}
	if (/^\s*exec:/m.test(kubeconfig)) {
		problems.push(
			'The user runs an exec plugin, which the server cannot run. Use a token or client certificate.'
		);
	}
	if (/unreachable|i\/o timeout/i.test(kubeconfig)) {
		problems.push("Couldn't reach https://203.0.113.9:6443: i/o timeout.");
	}
	if (/forbidden|readonly/i.test(kubeconfig)) {
		problems.push('Missing permissions: create namespaces, patch networkpolicies, list nodes.');
	}
	return problems;
}

function serverOf(kubeconfig: string) {
	return kubeconfig.match(/server:\s*(\S+)/)?.[1] ?? null;
}

export function adminClusterRoutes(r: Router, clusters: MockCluster[], deps: Deps) {
	const visible = () => visibleClusters(clusters, deps.scenario());
	const find = (id: string) => visible().find((c) => c.id === id);

	const view = (c: MockCluster) => {
		settle(c);
		const orgs = deps.orgs.filter((o) => o.clusterId === c.id);
		const { readyAt: _readyAt, pendingMessage: _pending, ...rest } = c;
		return {
			...rest,
			counts: {
				organizations: orgs.length,
				environments: orgs.reduce((sum, o) => sum + deps.environments(o.id), 0),
				nodes: deps.nodes.filter((n) => n.clusterId === c.id).length
			}
		};
	};

	const bad = (message: string | string[]) =>
		reply(400, { statusCode: 400, message: Array.isArray(message) ? message.join('\n') : message });

	r.get('/admin/clusters', () => {
		if (deps.scenario() === 'error') {
			return reply(500, { statusCode: 500, message: 'Internal server error' });
		}
		return { clusters: visible().map(view) };
	});

	r.get('/admin/clusters/:id', ({ params }) => {
		const c = find(params.id);
		return c ? view(c) : notFound('Cluster not found');
	});

	r.post('/admin/clusters', ({ body }) => {
		const id = String(body?.id ?? '').trim();
		const name = String(body?.name ?? '').trim();
		const kubeconfig = String(body?.kubeconfig ?? '');
		const missing: string[] = [];
		if (!ID_PATTERN.test(id)) missing.push('ID must be lowercase letters, numbers and dashes.');
		if (!name) missing.push('Name is required.');
		if (!kubeconfig.trim()) missing.push('Kubeconfig is required.');
		if (missing.length) return bad(missing);
		if (clusters.some((c) => c.id === id)) {
			return reply(409, { statusCode: 409, message: `A cluster called ${id} already exists.` });
		}
		const problems = kubeconfigProblems(kubeconfig);
		if (problems.length) return bad(problems);
		const created: MockCluster = {
			id,
			name,
			isDefault: false,
			isHome: false,
			auth: 'kubeconfig',
			apiServer: serverOf(kubeconfig),
			status: 'connecting',
			statusMessage: null,
			kubernetesVersion: null,
			lastSeenAt: null,
			settings: cleanSettings(body?.settings),
			readyAt: Date.now() + 5000,
			pendingMessage: /prereq/i.test(kubeconfig) ? PREREQUISITES : null
		};
		clusters.push(created);
		return view(created);
	});

	r.patch('/admin/clusters/:id', ({ params, body }) => {
		const c = find(params.id);
		if (!c) return notFound('Cluster not found');
		if (body?.name !== undefined) {
			const name = String(body.name).trim();
			if (!name) return bad('Name is required.');
			c.name = name;
		}
		if (body?.settings !== undefined) c.settings = cleanSettings(body.settings);
		if (body?.kubeconfig !== undefined) {
			if (c.isHome) return bad('The home cluster uses its in-cluster service account.');
			const problems = kubeconfigProblems(String(body.kubeconfig));
			if (problems.length) return bad(problems);
			if (/other-cluster|mismatch/i.test(String(body.kubeconfig))) {
				c.status = 'mismatch';
				c.statusMessage =
					'kube-system UID is 6f1c0a2e, but this cluster was connected as 9b44d7e1.';
				return view(c);
			}
			c.apiServer = serverOf(String(body.kubeconfig)) ?? c.apiServer;
			c.status = 'connecting';
			c.statusMessage = null;
			c.pendingMessage = null;
			c.readyAt = Date.now() + 4000;
		}
		return view(c);
	});

	r.post('/admin/clusters/:id/default', ({ params }) => {
		const c = find(params.id);
		if (!c) return notFound('Cluster not found');
		if (c.status !== 'ready') {
			return bad(`${c.name} is ${c.status}. Only a ready cluster can take new organizations.`);
		}
		if (!c.isHome && !c.settings.registryProject) {
			return bad(`${c.name} has no registry project. Set a registry project for this cluster.`);
		}
		for (const other of clusters) other.isDefault = other.id === c.id;
		return view(c);
	});

	r.post('/admin/clusters/:id/disable', ({ params }) => {
		const c = find(params.id);
		if (!c) return notFound('Cluster not found');
		if (c.isHome) return bad("The home cluster can't be disabled.");
		if (c.isDefault) return bad('New organizations go to this cluster. Pick another one first.');
		c.status = 'disabled';
		c.statusMessage = null;
		c.readyAt = undefined;
		return view(c);
	});

	r.post('/admin/clusters/:id/enable', ({ params }) => {
		const c = find(params.id);
		if (!c) return notFound('Cluster not found');
		c.status = 'connecting';
		c.readyAt = Date.now() + 3000;
		return view(c);
	});

	r.post('/admin/clusters/:id/test', ({ params }) => {
		const c = find(params.id);
		if (!c) return notFound('Cluster not found');
		if (c.status === 'unreachable') {
			c.statusMessage = 'dial tcp 198.51.100.20:6443: i/o timeout';
			return view(c);
		}
		if (c.status === 'connecting' && !c.readyAt) c.readyAt = Date.now();
		if (c.status !== 'disabled' && c.status !== 'mismatch') c.lastSeenAt = ago(0);
		return view(c);
	});

	r.delete('/admin/clusters/:id', ({ params }) => {
		const c = find(params.id);
		if (!c) return notFound('Cluster not found');
		if (c.isHome) {
			return reply(409, { statusCode: 409, message: "The home cluster can't be removed." });
		}
		if (c.isDefault) {
			return reply(409, {
				statusCode: 409,
				message: 'New organizations go to this cluster. Pick another one first.'
			});
		}
		const orgs = deps.orgs.filter((o) => o.clusterId === c.id);
		if (orgs.length) {
			const envs = orgs.reduce((sum, o) => sum + deps.environments(o.id), 0);
			return reply(409, {
				statusCode: 409,
				message: `${orgs.length} ${orgs.length === 1 ? 'organization lives' : 'organizations live'} here with ${envs} ${envs === 1 ? 'environment' : 'environments'}. Move them before removing ${c.name}.`
			});
		}
		clusters.splice(clusters.indexOf(c), 1);
		return { success: true };
	});
}
