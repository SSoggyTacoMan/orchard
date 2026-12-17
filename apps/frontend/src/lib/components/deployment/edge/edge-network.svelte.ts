import { createQuery } from '@tanstack/svelte-query';
import { queryClient } from '$lib/query';
import { toasts } from '$lib/stores';
import {
	checkEdge,
	edgeErrorCode,
	edgeKey,
	edgeQueryOptions,
	saveEdgePresets,
	updateEdgeDomain,
	type DeploymentEdge,
	type EdgeDomain,
	type EdgeDomainPatch,
	type EdgePresets,
	type EdgeProvider,
	type LockMode
} from './edge-api';
import { PROVIDER_NAMES, providerStep, recordAfterSwitch, usesProvider } from './edge-health';

function message(err: unknown) {
	return err instanceof Error ? err.message : undefined;
}

function fail(title: string, err: unknown) {
	toasts.add({ title, description: message(err), color: 'error' });
}

export class EdgeNetwork {
	#deploymentId: () => string;
	#query: { readonly data: unknown; refetch: () => Promise<unknown> };

	busyId = $state<string | null>(null);
	checkingId = $state<string | null>(null);
	pending = $state<{ ingressId: string; provider: EdgeProvider } | null>(null);

	recordOpen = $state(false);
	recordId = $state<string | null>(null);
	recordMode = $state<'cloudflare' | 'direct'>('cloudflare');

	cloudflareOpen = $state(false);
	cloudflareId = $state<string | null>(null);
	cloudflareRisk = $state<string | null>(null);

	directOpen = $state(false);
	directId = $state<string | null>(null);

	vercelOpen = $state(false);
	vercelId = $state<string | null>(null);

	#autoChecked = new Set<string>();

	constructor(deploymentId: () => string) {
		this.#deploymentId = deploymentId;
		this.#query = createQuery(() => edgeQueryOptions(deploymentId()));
		$effect(() => {
			const data = this.data;
			const id = deploymentId();
			if (!data || this.#autoChecked.has(id)) return;
			if (!data.domains.some((d) => d.checkedAt === null)) return;
			this.#autoChecked.add(id);
			void this.#quietCheck(id);
		});
	}

	async #quietCheck(id: string) {
		try {
			queryClient.setQueryData(edgeKey(id), await checkEdge(id));
		} catch {
			return;
		}
	}

	get data(): DeploymentEdge | null {
		const edge = this.#query.data as DeploymentEdge | undefined;
		return edge?.available ? edge : null;
	}

	get showRules(): boolean {
		return !!this.data && usesProvider(this.data);
	}

	domain(ingressId: string | null): EdgeDomain | null {
		if (!ingressId) return null;
		return this.data?.domains.find((d) => d.ingressId === ingressId) ?? null;
	}

	providerOf(d: EdgeDomain): EdgeProvider {
		return this.pending?.ingressId === d.ingressId ? this.pending.provider : d.provider;
	}

	#store(next: DeploymentEdge) {
		queryClient.setQueryData(edgeKey(this.#deploymentId()), next);
	}

	showRecord(d: EdgeDomain, mode: 'cloudflare' | 'direct') {
		this.recordId = d.ingressId;
		this.recordMode = mode;
		this.recordOpen = true;
	}

	showVercel(d: EdgeDomain) {
		this.vercelId = d.ingressId;
		this.vercelOpen = true;
	}

	async check(d: EdgeDomain) {
		if (this.checkingId) return;
		this.checkingId = d.ingressId;
		try {
			this.#store(await checkEdge(this.#deploymentId()));
		} catch (err) {
			fail("Couldn't check", err);
		} finally {
			this.checkingId = null;
		}
	}

	async patch(d: EdgeDomain, patch: EdgeDomainPatch): Promise<boolean> {
		this.busyId = d.ingressId;
		try {
			this.#store(await updateEdgeDomain(this.#deploymentId(), d.ingressId, patch));
			return true;
		} catch (err) {
			const code = edgeErrorCode(err);
			if (code === 'edge_risk_unconfirmed') {
				this.cloudflareId = d.ingressId;
				this.cloudflareRisk = message(err) ?? null;
				this.cloudflareOpen = true;
			} else {
				fail("Couldn't update the domain", err);
			}
			if (code) void this.#query.refetch();
			return false;
		} finally {
			this.busyId = null;
		}
	}

	setLock(d: EdgeDomain, lock: LockMode) {
		if (lock !== d.lock) void this.patch(d, { lock });
	}

	setPaused(d: EdgeDomain, rulesPaused: boolean) {
		void this.patch(d, { rulesPaused });
	}

	async #switch(d: EdgeDomain, provider: EdgeProvider, acceptRisk = false) {
		this.pending = { ingressId: d.ingressId, provider };
		const ok = await this.patch(d, acceptRisk ? { provider, acceptRisk } : { provider });
		this.pending = null;
		return ok;
	}

	#followUp(d: EdgeDomain, provider: EdgeProvider) {
		const record = recordAfterSwitch(d, provider);
		if (record) this.showRecord(d, record.mode);
		else if (provider === 'vercel') this.showVercel(d);
	}

	choose(d: EdgeDomain, next: EdgeProvider) {
		const step = providerStep(d, next);
		if (step.kind === 'same') return;
		if (step.kind === 'blocked') {
			toasts.add({
				title: `Can't use ${PROVIDER_NAMES[next]}`,
				description: step.reason,
				color: 'error'
			});
			return;
		}
		if (step.kind === 'cloudflare') {
			this.cloudflareId = d.ingressId;
			this.cloudflareRisk = step.risk;
			this.cloudflareOpen = true;
			return;
		}
		if (step.kind === 'direct') {
			this.directId = d.ingressId;
			this.directOpen = true;
			return;
		}
		void this.#switch(d, 'vercel').then((ok) => ok && this.#followUp(d, 'vercel'));
	}

	async confirmCloudflare() {
		const d = this.domain(this.cloudflareId);
		if (!d) return;
		const before = this.cloudflareRisk;
		const ok = await this.#switch(d, 'cloudflare', !!before);
		if (!ok && this.cloudflareRisk !== before) return;
		this.cloudflareOpen = false;
		if (ok) this.#followUp(d, 'cloudflare');
	}

	async confirmDirect() {
		const d = this.domain(this.directId);
		if (d && (await this.#switch(d, 'direct'))) this.#followUp(d, 'direct');
	}

	async saveRules(patch: Partial<EdgePresets>): Promise<boolean> {
		const key = edgeKey(this.#deploymentId());
		const before = queryClient.getQueryData<DeploymentEdge>(key);
		if (before) {
			queryClient.setQueryData<DeploymentEdge>(key, {
				...before,
				presets: { ...before.presets, ...patch },
				applied: false,
				rulesError: null
			});
		}
		try {
			this.#store(await saveEdgePresets(this.#deploymentId(), patch));
			return true;
		} catch (err) {
			if (before) queryClient.setQueryData(key, before);
			fail("Couldn't save the rules", err);
			return false;
		}
	}
}
