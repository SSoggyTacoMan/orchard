import type {
	DeploymentEdge,
	EdgeDomain,
	EdgeOrigin,
	EdgePresets,
	EdgeProvider,
	EdgeRecordHint,
	LockMode
} from './edge-api';

export const PROVIDER_NAMES: Record<EdgeProvider, string> = {
	direct: 'Direct',
	cloudflare: 'Cloudflare',
	vercel: 'Vercel'
};

export const ORIGIN_NAMES: Record<EdgeOrigin, string> = {
	orchard: 'Orchard',
	vercel: 'Vercel',
	other: 'somewhere else',
	unknown: 'unknown'
};

export type EdgeHealth =
	| 'direct'
	| 'failed'
	| 'setup'
	| 'applying'
	| 'unverified'
	| 'ok'
	| 'failing';

export function probeMatches(provider: EdgeProvider, via: string | null): boolean {
	if (!via) return false;
	if (provider === 'cloudflare') return via === 'cloudflare' || via === 'cloudflare-o2o';
	return via === provider;
}

export function vercelNeedsDns(d: EdgeDomain): boolean {
	return (
		d.provider === 'vercel' &&
		d.appliedProvider === 'vercel' &&
		!d.applyError &&
		d.vercel?.domainOk !== true
	);
}

export function domainApplying(d: EdgeDomain): boolean {
	if (d.provider === 'direct' || d.applyError) return false;
	return d.appliedProvider !== d.provider;
}

export function domainHealth(d: EdgeDomain): { state: EdgeHealth; detail: string | null } {
	if (d.provider === 'direct') return { state: 'direct', detail: null };
	if (d.applyError) return { state: 'failed', detail: d.applyError };
	if (d.appliedProvider !== d.provider) return { state: 'applying', detail: null };
	if (vercelNeedsDns(d)) return { state: 'setup', detail: null };
	if (!d.probe) return { state: 'unverified', detail: null };
	if (d.probe.ok && probeMatches(d.provider, d.probe.via)) {
		return { state: 'ok', detail: d.probe.ms === null ? null : `${d.probe.ms} ms` };
	}
	return { state: 'failing', detail: d.probe.error };
}

export type ProviderStep =
	| { kind: 'same' }
	| { kind: 'blocked'; reason: string }
	| { kind: 'cloudflare'; risk: string | null }
	| { kind: 'direct' }
	| { kind: 'vercel' };

export function providerStep(d: EdgeDomain, next: EdgeProvider): ProviderStep {
	if (next === d.provider) return { kind: 'same' };
	const option = d.options[next];
	if (!option.allowed) {
		return { kind: 'blocked', reason: option.blockedReason ?? 'Not available for this domain.' };
	}
	if (next === 'cloudflare') return { kind: 'cloudflare', risk: option.riskReason };
	if (next === 'direct') return { kind: 'direct' };
	return { kind: 'vercel' };
}

export interface LockChoice {
	value: LockMode;
	label: string;
	description?: string;
	disabled?: boolean;
}

export function lockChoices(d: EdgeDomain): LockChoice[] {
	return [
		{ value: 'off', label: 'Off' },
		{
			value: 'observe',
			label: 'Watch',
			description: d.lockAvailable ? "Log, don't block" : (d.lockUnavailableReason ?? undefined),
			disabled: !d.lockAvailable
		},
		{
			value: 'enforce',
			label: `Only ${PROVIDER_NAMES[d.provider]}`,
			description: d.enforceAvailable ? undefined : (d.enforceUnavailableReason ?? undefined),
			disabled: !d.enforceAvailable
		}
	];
}

export function recordAfterSwitch(
	d: EdgeDomain,
	next: EdgeProvider
): { mode: 'cloudflare' | 'direct'; hint: EdgeRecordHint } | null {
	if (next === 'cloudflare' && d.path !== 'cloudflare' && d.records.toCloudflare) {
		return { mode: 'cloudflare', hint: d.records.toCloudflare };
	}
	if (
		next === 'direct' &&
		d.provider === 'cloudflare' &&
		d.path === 'cloudflare' &&
		!d.riskAccepted &&
		d.records.toDirect
	) {
		return { mode: 'direct', hint: d.records.toDirect };
	}
	return null;
}

export function usesProvider(edge: Pick<DeploymentEdge, 'domains'>): boolean {
	return edge.domains.some((d) => d.provider !== 'direct');
}

export function rulesOn(p: EdgePresets): boolean {
	return (
		p.attackMode ||
		p.botChallenge ||
		p.managedWaf ||
		p.rateLimit !== 'off' ||
		p.blockCountries.length > 0 ||
		p.ipAllow.length > 0 ||
		p.ipDeny.length > 0
	);
}

export type RulesState = 'error' | 'applying' | 'off' | 'live';

export function rulesState(
	edge: Pick<DeploymentEdge, 'applied' | 'rulesError' | 'presets'>
): RulesState {
	if (edge.rulesError) return 'error';
	if (!edge.applied) return 'applying';
	return rulesOn(edge.presets) ? 'live' : 'off';
}
