import { apiFetch } from '$lib/stores';
import { errorLines, type ClusterSettings, type ClusterView } from './clusters';

export class ClusterRequestError extends Error {
	constructor(
		readonly status: number,
		readonly lines: string[]
	) {
		super(lines.join(' '));
	}
}

async function request<T>(path: string, init: RequestInit, fallback: string): Promise<T> {
	const res = await apiFetch(`/apiv1/admin/clusters${path}`, {
		...init,
		headers: init.body ? { 'Content-Type': 'application/json' } : undefined
	});
	const body = await res.json().catch(() => null);
	if (!res.ok) throw new ClusterRequestError(res.status, errorLines(body, fallback));
	return body as T;
}

export async function fetchClusters(): Promise<ClusterView[]> {
	const body = await request<{ clusters: ClusterView[] }>(
		'',
		{ method: 'GET' },
		"Couldn't load clusters"
	);
	return body?.clusters ?? [];
}

export async function loadClusterList(): Promise<ClusterView[]> {
	try {
		return await fetchClusters();
	} catch {
		return [];
	}
}

export function fetchCluster(id: string) {
	return request<ClusterView>(
		`/${encodeURIComponent(id)}`,
		{ method: 'GET' },
		"Couldn't load cluster"
	);
}

export function connectCluster(input: {
	id: string;
	name: string;
	kubeconfig: string;
	settings?: ClusterSettings;
}) {
	return request<ClusterView>(
		'',
		{ method: 'POST', body: JSON.stringify(input) },
		"Couldn't connect the cluster"
	);
}

export function updateCluster(
	id: string,
	patch: { name?: string; settings?: ClusterSettings; kubeconfig?: string }
) {
	return request<ClusterView>(
		`/${encodeURIComponent(id)}`,
		{ method: 'PATCH', body: JSON.stringify(patch) },
		"Couldn't save the cluster"
	);
}

export type ClusterAction = 'default' | 'disable' | 'enable' | 'test';

const ACTION_FAILURES: Record<ClusterAction, string> = {
	default: "Couldn't make it the default",
	disable: "Couldn't disable the cluster",
	enable: "Couldn't enable the cluster",
	test: "Couldn't test the cluster"
};

export function clusterAction(id: string, action: ClusterAction) {
	return request<ClusterView>(
		`/${encodeURIComponent(id)}/${action}`,
		{ method: 'POST' },
		ACTION_FAILURES[action]
	);
}

export async function deleteCluster(id: string) {
	await request<unknown>(
		`/${encodeURIComponent(id)}`,
		{ method: 'DELETE' },
		"Couldn't delete the cluster"
	);
}

export function failureText(e: unknown, fallback: string) {
	if (e instanceof ClusterRequestError) return e.lines.join(' ');
	return e instanceof Error ? e.message : fallback;
}
