import type { MockContext } from '../plugin.ts';
import { notFound, reply, type Router } from '../router.ts';
import { ingress } from '../serialize.ts';
import type { MockDeployment } from '../types.ts';

type EdgePath = 'cloudflare' | 'direct' | 'vercel' | 'elsewhere' | 'unresolved' | 'unknown';
type EdgeKind = 'zone' | 'saas' | 'unsupported';
type EdgeOrigin = 'orchard' | 'vercel' | 'other' | 'unknown';
type EdgeProvider = 'direct' | 'cloudflare' | 'vercel';
type LockMode = 'off' | 'observe' | 'enforce';
type RateLimitTier = 'off' | 'standard' | 'strict';
type GateAdapter = 'haproxy' | 'traefik' | 'none';

interface Presets {
	attackMode: boolean;
	botChallenge: boolean;
	managedWaf: boolean;
	blockCountries: string[];
	rateLimit: RateLimitTier;
	ipAllow: string[];
	ipDeny: string[];
}

interface Probe {
	at: string;
	ok: boolean;
	via: string | null;
	ms: number | null;
	error: string | null;
}

interface VercelRecord {
	type: string;
	name: string;
	value: string;
}

interface HostState {
	path: EdgePath;
	origin: EdgeOrigin;
	cnameChain: string[];
	seenCloudflare: boolean;
	seenVercel: boolean;
	checkedAt: string | null;
	provider: EdgeProvider;
	appliedProvider: EdgeProvider | null;
	applyError: string | null;
	riskAccepted: { at: string; origin: EdgeOrigin } | null;
	lock: LockMode;
	rulesPaused: boolean;
	vercelRecords: VercelRecord[];
	vercelDomainOk: boolean | null;
	probe: Probe | null;
}

interface ProviderOption {
	allowed: boolean;
	blockedReason: string | null;
	riskReason: string | null;
}

const REASONS = {
	gateNoMtls: 'Needs HAProxy.',
	gateNoHeader: 'Needs HAProxy.',
	cloudflareNotReady: "Cloudflare isn't connected.",
	vercelNotReady: "Vercel isn't connected.",
	kindUnsupported: 'Not available for this domain.',
	cloudflareOverVercel: 'Points at Vercel. Use one or the other.',
	vercelOverCloudflare: 'Behind Cloudflare. Use one or the other.',
	vercelGenerated: 'Needs your own domain.',
	vercelNoOrigin: 'Needs an Orchard domain that skips Cloudflare.',
	riskOther: 'Served elsewhere right now. Its Cloudflare traffic will come to Orchard instead.',
	riskUnknown: "Couldn't check where this points. Its Cloudflare traffic will come to Orchard.",
	lockNeedsProvider: 'Pick Cloudflare or Vercel first.',
	lockNeedsApplied: 'Still setting up.',
	lockNeedsProbe: 'Waiting for traffic through the provider.'
} as const;

const EDGE_TARGET = 'fallback.tier2.infra.hackclub.com';
const DIRECT_TARGET = 'a.ingress.tier2.infra.hackclub.com';
const ZONE = 'hackclub.com';
const CHECK_COOLDOWN_MS = 3_000;
const APPLY_MS = 2_500;
const PROBE_MS = 1_500;
const VERCEL_DNS_MS = 20_000;
const VERCEL_A = ['216.198.79.1', '64.29.17.1'];

const LOCK_MODES: LockMode[] = ['off', 'observe', 'enforce'];
const RATE_TIERS: RateLimitTier[] = ['off', 'standard', 'strict'];
const PROVIDERS: EdgeProvider[] = ['direct', 'cloudflare', 'vercel'];
const DOMAIN_KEYS = ['provider', 'lock', 'rulesPaused', 'acceptRisk'];

function minutesAgo(m: number) {
	return new Date(Date.now() - m * 60_000).toISOString();
}

function probeOk(via: string, ms: number): Probe {
	return { at: minutesAgo(2), ok: true, via, ms, error: null };
}

function isApex(host: string) {
	return host.split('.').length === 2;
}

function vercelRecordsFor(host: string): VercelRecord[] {
	const records: VercelRecord[] = isApex(host)
		? VERCEL_A.map((value) => ({ type: 'A', name: host, value }))
		: [{ type: 'CNAME', name: host, value: 'cname.vercel-dns.com' }];
	if (!host.endsWith(`.${ZONE}`))
		records.push({
			type: 'TXT',
			name: `_vercel.${host.split('.').slice(-2).join('.')}`,
			value: `vc-domain-verify=${host},4c1d0e2f9a7b3c58`
		});
	return records;
}

const SEEDED: Record<string, Partial<HostState>> = {
	'something.hackclub.com': {
		path: 'cloudflare',
		origin: 'orchard',
		seenCloudflare: true,
		provider: 'cloudflare',
		appliedProvider: 'cloudflare',
		lock: 'observe',
		probe: probeOk('cloudflare', 38)
	},
	'events.hackclub.com': {
		path: 'cloudflare',
		origin: 'other',
		seenCloudflare: true,
		cnameChain: ['hackclub-events.netlify.app']
	},
	'shop.example.com': {
		path: 'vercel',
		origin: 'vercel',
		seenVercel: true,
		cnameChain: ['cname.vercel-dns.com'],
		provider: 'vercel',
		appliedProvider: 'vercel',
		vercelRecords: vercelRecordsFor('shop.example.com'),
		vercelDomainOk: true,
		probe: probeOk('vercel', 41)
	},
	'mercury.hackclub.com': { path: 'direct', origin: 'orchard' },
	'api.flavortown.hackclub.com': { path: 'unknown', origin: 'unknown' },
	'worker-arcade-leaderboard.orchard.my': { path: 'unresolved', origin: 'unknown' }
};

function defaultPresets(): Presets {
	return {
		attackMode: false,
		botChallenge: false,
		managedWaf: false,
		blockCountries: [],
		rateLimit: 'off',
		ipAllow: [],
		ipDeny: []
	};
}

const SEEDED_PRESETS: Record<string, Partial<Presets>> = {
	web: {
		botChallenge: true,
		rateLimit: 'standard',
		blockCountries: ['RU', 'KP'],
		ipAllow: ['203.0.113.7']
	}
};

const RULE_SUPPORT = {
	attackMode: { cloudflare: 'yes', vercel: 'yes' },
	botChallenge: { cloudflare: 'yes', vercel: 'yes' },
	managedWaf: { cloudflare: 'always', vercel: 'yes' },
	blockCountries: { cloudflare: 'yes', vercel: 'yes' },
	rateLimit: { cloudflare: 'yes', vercel: 'yes' },
	ipAllow: { cloudflare: 'yes', vercel: 'yes' },
	ipDeny: { cloudflare: 'yes', vercel: 'yes' }
} as const;

const RULES_APPLY_MS = 3_000;

function gateFor(adapter: GateAdapter) {
	const full = adapter === 'haproxy';
	return { adapter, mtls: full, header: full };
}

const ALLOWED: ProviderOption = { allowed: true, blockedReason: null, riskReason: null };
const blocked = (reason: string): ProviderOption => ({
	allowed: false,
	blockedReason: reason,
	riskReason: null
});
const risky = (reason: string): ProviderOption => ({
	allowed: true,
	blockedReason: null,
	riskReason: reason
});

function probeMatches(provider: EdgeProvider, via: string | null) {
	if (!via) return false;
	if (provider === 'cloudflare') return via === 'cloudflare' || via === 'cloudflare-o2o';
	return via === provider;
}

export function edgeRoutes(r: Router, { store }: MockContext) {
	const status = {
		configured: true,
		enabled: true,
		zone: { id: '6628a240fab6aca5d2cecdbaee025b45', name: ZONE, plan: 'Enterprise Website' },
		quota: { allocated: 50_000, used: 3, hardCap: 100_000 },
		fallbackOrigin: { host: EDGE_TARGET, status: 'active' },
		gate: gateFor('haproxy'),
		killSwitch: false,
		edgeTarget: EDGE_TARGET as string | null,
		directTarget: DIRECT_TARGET as string | null,
		vercel: { connected: true, teamId: 'team_gUyibHqOWrQfv3PDfEUpB45J' as string | null },
		cert: {
			serial: '4f1c09d2a7b38e65',
			expiresAt: new Date(Date.now() + 21 * 86_400_000).toISOString(),
			daysLeft: 21
		} as { serial: string | null; expiresAt: string | null; daysLeft: number | null } | null,
		sync: { at: minutesAgo(1) as string | null, error: null as string | null },
		error: null as string | null
	};
	let vercelConnected = true;
	const rulesPending = new Set<string>();
	const rulesErrors = new Map<string, string>();
	const forcedRulesError = { value: null as string | null };

	const presets = new Map<string, Presets>();
	const kinds = new Map<string, EdgeKind>();
	const hosts = new Map<string, HostState>();
	const lastCheck = new Map<string, number>();
	const timers = new Map<string, ReturnType<typeof setTimeout>[]>();

	const cloudflareReady = () => status.configured && status.enabled;
	const vercelReady = () => status.enabled && vercelConnected;
	const available = () => (status.configured || vercelReady()) && status.enabled;

	function kindOf(host: string): EdgeKind {
		const forced = kinds.get(host);
		if (forced) return forced;
		if (host === ZONE || host.endsWith(`.${ZONE}`)) return 'zone';
		return status.fallbackOrigin?.status === 'active' ? 'saas' : 'unsupported';
	}

	function isAuto(host: string) {
		return host.endsWith('.orchard.my') || host.endsWith('.k.hackclub.dev');
	}

	function hostState(ingressId: string, host: string): HostState {
		let h = hosts.get(ingressId);
		if (!h) {
			const zone = kindOf(host) === 'zone';
			h = {
				path: zone ? 'cloudflare' : 'direct',
				origin: 'orchard',
				cnameChain: [],
				seenCloudflare: zone,
				seenVercel: false,
				checkedAt: minutesAgo(7 + (host.length % 11)),
				provider: 'direct',
				appliedProvider: 'direct',
				applyError: null,
				riskAccepted: null,
				lock: 'off',
				rulesPaused: false,
				vercelRecords: [],
				vercelDomainOk: null,
				probe: null,
				...SEEDED[host]
			};
			hosts.set(ingressId, h);
		}
		return h;
	}

	function vercelOrigin(d: MockDeployment): string | null {
		for (const i of ingress(d)) {
			if (!isAuto(i.host)) continue;
			const h = hostState(i.id, i.host);
			if (h.provider === 'direct' && h.path === 'direct') return i.host;
		}
		return null;
	}

	function options(
		h: HostState,
		host: string,
		origin: string | null
	): Record<EdgeProvider, ProviderOption> {
		const kind = kindOf(host);
		const atVercel = h.seenVercel || h.origin === 'vercel' || h.path === 'vercel';
		const behindCf = h.seenCloudflare || h.path === 'cloudflare';
		let cloudflare: ProviderOption;
		if (!status.gate.mtls) cloudflare = blocked(REASONS.gateNoMtls);
		else if (!cloudflareReady()) cloudflare = blocked(REASONS.cloudflareNotReady);
		else if (kind === 'unsupported') cloudflare = blocked(REASONS.kindUnsupported);
		else if (atVercel) cloudflare = blocked(REASONS.cloudflareOverVercel);
		else if (h.origin === 'orchard' || h.path === 'unresolved') cloudflare = ALLOWED;
		else if (h.origin === 'unknown') cloudflare = risky(REASONS.riskUnknown);
		else cloudflare = risky(REASONS.riskOther);
		let vercel: ProviderOption;
		if (!status.gate.header) vercel = blocked(REASONS.gateNoHeader);
		else if (!vercelReady()) vercel = blocked(REASONS.vercelNotReady);
		else if (isAuto(host)) vercel = blocked(REASONS.vercelGenerated);
		else if (behindCf) vercel = blocked(REASONS.vercelOverCloudflare);
		else if (!origin || origin === host) vercel = blocked(REASONS.vercelNoOrigin);
		else vercel = ALLOWED;
		return { direct: ALLOWED, cloudflare, vercel };
	}

	function lockAvailability(h: HostState, target: LockMode) {
		const no = (reason: string) => ({ available: false, reason });
		if (target === 'off') return { available: true, reason: null };
		if (h.provider === 'direct') return no(REASONS.lockNeedsProvider);
		if (h.provider === 'cloudflare' && !status.gate.mtls) return no(REASONS.gateNoMtls);
		if (h.provider === 'vercel' && !status.gate.header) return no(REASONS.gateNoHeader);
		if (h.appliedProvider !== h.provider) return no(REASONS.lockNeedsApplied);
		if (target === 'enforce' && !(h.probe?.ok && probeMatches(h.provider, h.probe.via)))
			return no(REASONS.lockNeedsProbe);
		return { available: true, reason: null };
	}

	function records(host: string) {
		const kind = kindOf(host);
		if (kind === 'zone') {
			const where = ZONE === 'hackclub.com' ? ('hackclub-dns' as const) : ('your-dns' as const);
			const direct = status.directTarget;
			if (!direct) return { toCloudflare: null, toDirect: null };
			const base = { type: 'CNAME' as const, name: host, value: direct, where };
			return { toCloudflare: { ...base, proxied: true }, toDirect: { ...base, proxied: false } };
		}
		const where = isAuto(host) ? ('instance-admin' as const) : ('your-dns' as const);
		const edge = status.edgeTarget;
		const direct = status.directTarget;
		return {
			toCloudflare:
				kind === 'saas' && edge
					? { type: 'CNAME' as const, name: host, value: edge, proxied: null, where }
					: null,
			toDirect: direct
				? { type: 'CNAME' as const, name: host, value: direct, proxied: null, where }
				: null
		};
	}

	function domainView(i: { id: string; host: string }, origin: string | null) {
		const h = hostState(i.id, i.host);
		const lock = lockAvailability(h, 'observe');
		const enforce = lockAvailability(h, 'enforce');
		return {
			ingressId: i.id,
			host: i.host,
			isAutoGenerated: isAuto(i.host),
			kind: kindOf(i.host),
			path: h.path,
			origin: h.origin,
			cnameChain: h.cnameChain,
			seenCloudflare: h.seenCloudflare,
			seenVercel: h.seenVercel,
			checkedAt: h.checkedAt,
			provider: h.provider,
			appliedProvider: h.appliedProvider,
			applyError: h.applyError,
			options: options(h, i.host, origin),
			riskAccepted: h.riskAccepted,
			lock: h.lock,
			lockAvailable: lock.available,
			lockUnavailableReason: lock.reason,
			enforceAvailable: enforce.available,
			enforceUnavailableReason: enforce.reason,
			rulesPaused: h.rulesPaused,
			vercel:
				h.provider === 'vercel'
					? {
							origin,
							records: h.vercelRecords,
							domainOk: h.vercelDomainOk,
							where: (i.host.toLowerCase().endsWith(`.${ZONE}`) ? 'hackclub-dns' : 'your-dns') as
								| 'hackclub-dns'
								| 'your-dns'
						}
					: null,
			probe: h.probe,
			records: records(i.host)
		};
	}

	function presetsOf(d: MockDeployment): Presets {
		let p = presets.get(d.id);
		if (!p) {
			p = { ...defaultPresets(), ...SEEDED_PRESETS[d.name] };
			presets.set(d.id, p);
		}
		return p;
	}

	function serialize(d: MockDeployment) {
		const base = {
			presets: presetsOf(d),
			ruleSupport: RULE_SUPPORT,
			rulesError: rulesErrors.get(d.id) ?? null,
			limits: { maxBodyMb: 500, timeoutSeconds: 125 }
		};
		if (!available()) {
			return {
				...base,
				available: false,
				applied: false,
				unavailableReason: !status.enabled
					? 'Edge protection is turned off on this instance.'
					: "Cloudflare isn't connected on this instance.",
				domains: []
			};
		}
		const origin = vercelOrigin(d);
		const domains = ingress(d).map((i) => domainView(i, origin));
		return {
			...base,
			available: true,
			unavailableReason: null,
			applied: !rulesPending.has(d.id),
			domains
		};
	}

	function changed(d: MockDeployment) {
		store.emit('deployment.changed', d.projectId, d.id, { edge: 'refresh' });
	}

	function vercelLive(h: HostState) {
		h.vercelDomainOk = true;
		h.path = 'vercel';
		h.origin = 'vercel';
		h.seenVercel = true;
	}

	function schedule(d: MockDeployment, ingressId: string, h: HostState) {
		for (const t of timers.get(ingressId) ?? []) clearTimeout(t);
		const host = ingress(d).find((i) => i.id === ingressId)?.host ?? '';
		const list: ReturnType<typeof setTimeout>[] = [];
		const later = (ms: number, fn: () => void) =>
			list.push(
				setTimeout(() => {
					fn();
					changed(d);
				}, ms)
			);
		later(APPLY_MS, () => {
			if (h.provider === 'direct') return;
			h.appliedProvider = h.provider;
			h.applyError = null;
			status.sync.at = new Date().toISOString();
			if (h.provider === 'cloudflare') {
				h.path = 'cloudflare';
				h.seenCloudflare = true;
			}
			if (h.provider === 'vercel') {
				h.vercelRecords = vercelRecordsFor(host);
				h.vercelDomainOk = false;
			}
		});
		if (h.provider === 'cloudflare') {
			later(APPLY_MS + PROBE_MS, () => {
				if (h.provider !== 'cloudflare') return;
				h.probe = probeOk('cloudflare', 30 + Math.floor(Math.random() * 60));
				h.probe.at = new Date().toISOString();
			});
		}
		if (h.provider === 'vercel') {
			later(APPLY_MS + VERCEL_DNS_MS, () => {
				if (h.provider !== 'vercel') return;
				vercelLive(h);
				h.probe = probeOk('vercel', 30 + Math.floor(Math.random() * 60));
				h.probe.at = new Date().toISOString();
			});
		}
		timers.set(ingressId, list);
	}

	const bad = (message: string) => reply(400, { statusCode: 400, message, error: 'Bad Request' });
	const conflict = (error: string, message: string) =>
		reply(409, { statusCode: 409, error, message });
	const unavailable = () =>
		conflict(
			'edge_unavailable',
			!status.enabled
				? 'Edge protection is turned off on this instance.'
				: "Cloudflare isn't connected on this instance."
		);

	r.get('/edge/status', () => status);

	r.put('/edge/kill-switch', ({ body }) => {
		if (typeof body?.enabled !== 'boolean') return bad('enabled must be true or false');
		status.killSwitch = body.enabled;
		return status;
	});

	r.get('/deployments/:id/edge', ({ params }) => {
		const d = store.deployment(params.id);
		if (!d) return notFound();
		return serialize(d);
	});

	r.post('/deployments/:id/edge/check', ({ params }) => {
		const d = store.deployment(params.id);
		if (!d) return notFound();
		if (!available()) return serialize(d);
		const last = lastCheck.get(d.id) ?? 0;
		if (Date.now() - last < CHECK_COOLDOWN_MS)
			return reply(429, {
				statusCode: 429,
				message: 'Checked a moment ago. Try again in a few seconds.'
			});
		lastCheck.set(d.id, Date.now());
		const now = new Date().toISOString();
		for (const i of ingress(d)) {
			const h = hostState(i.id, i.host);
			h.checkedAt = now;
			if (h.probe) h.probe = { ...h.probe, at: now };
		}
		return serialize(d);
	});

	r.put('/deployments/:id/edge/presets', ({ params, body }) => {
		const d = store.deployment(params.id);
		if (!d) return notFound();
		if (!available()) return unavailable();
		const next = { ...presetsOf(d) };
		for (const key of ['attackMode', 'botChallenge', 'managedWaf'] as const) {
			if (body?.[key] === undefined) continue;
			if (typeof body[key] !== 'boolean') return bad(`${key} must be true or false`);
			next[key] = body[key];
		}
		if (body?.rateLimit !== undefined) {
			if (!RATE_TIERS.includes(body.rateLimit))
				return bad('rateLimit must be off, standard or strict');
			next.rateLimit = body.rateLimit;
		}
		for (const key of ['blockCountries', 'ipAllow', 'ipDeny'] as const) {
			if (body?.[key] === undefined) continue;
			if (!Array.isArray(body[key]) || body[key].some((v: unknown) => typeof v !== 'string'))
				return bad(`${key} must be a list of strings`);
			next[key] = [...new Set<string>(body[key])];
		}
		if (next.blockCountries.some((c) => !/^[A-Z]{2}$/.test(c)))
			return bad('Country codes are two capital letters');
		presets.set(d.id, next);
		rulesPending.add(d.id);
		rulesErrors.delete(d.id);
		setTimeout(() => {
			rulesPending.delete(d.id);
			if (forcedRulesError.value) rulesErrors.set(d.id, forcedRulesError.value);
			changed(d);
		}, RULES_APPLY_MS);
		return serialize(d);
	});

	r.put('/deployments/:id/edge/domains/:ingressId', ({ params, body }) => {
		const d = store.deployment(params.id);
		if (!d) return notFound();
		const i = ingress(d).find((x) => x.id === params.ingressId);
		if (!i) return reply(404, { statusCode: 404, message: 'Domain not found' });
		if (!available()) return unavailable();
		if (!body || typeof body !== 'object' || Array.isArray(body))
			return bad('Send the domain settings to change as an object');
		const unknown = Object.keys(body).filter((k) => !DOMAIN_KEYS.includes(k));
		if (unknown.length > 0) return bad(`Unknown setting: ${unknown.join(', ')}`);
		if (body.provider !== undefined && !PROVIDERS.includes(body.provider))
			return bad(`provider must be one of ${PROVIDERS.join(', ')}`);
		if (body.lock !== undefined && !LOCK_MODES.includes(body.lock))
			return bad(`lock must be one of ${LOCK_MODES.join(', ')}`);
		if (body.rulesPaused !== undefined && typeof body.rulesPaused !== 'boolean')
			return bad('rulesPaused must be true or false');
		if (body.acceptRisk !== undefined && typeof body.acceptRisk !== 'boolean')
			return bad('acceptRisk must be true or false');

		const h = hostState(i.id, i.host);
		const previous = h.provider;
		const provider: EdgeProvider = body.provider ?? previous;
		const changedProvider = provider !== previous;
		let riskOrigin: EdgeOrigin | null = null;

		if (changedProvider && provider !== 'direct') {
			const option = options(h, i.host, vercelOrigin(d))[provider];
			if (!option.allowed) return conflict('edge_provider_blocked', option.blockedReason ?? '');
			if (option.riskReason && body.acceptRisk !== true)
				return conflict('edge_risk_unconfirmed', option.riskReason);
			riskOrigin = option.riskReason ? h.origin : null;
		}

		const previousLock: LockMode = changedProvider ? 'off' : h.lock;
		if (body.lock !== undefined && body.lock !== previousLock && body.lock !== 'off') {
			if (changedProvider)
				return conflict(
					'edge_lock_unavailable',
					"Change the provider first, then lock it once it's set up."
				);
			const availability = lockAvailability(h, body.lock);
			if (!availability.available)
				return conflict('edge_lock_unavailable', availability.reason ?? '');
		}

		if (changedProvider) {
			for (const t of timers.get(i.id) ?? []) clearTimeout(t);
			h.provider = provider;
			h.lock = 'off';
			h.appliedProvider = provider === 'direct' ? 'direct' : null;
			h.applyError = null;
			h.probe = null;
			h.vercelRecords = [];
			h.vercelDomainOk = null;
			h.riskAccepted =
				provider === 'direct' || !riskOrigin
					? null
					: { at: new Date().toISOString(), origin: riskOrigin };
			if (provider === 'direct' && previous === 'cloudflare' && h.origin === 'orchard') {
				const zone = kindOf(i.host) === 'zone';
				h.path = zone ? 'cloudflare' : 'direct';
				h.seenCloudflare = zone;
			}
			if (provider !== 'direct') schedule(d, i.id, h);
		}
		if (body.lock !== undefined) h.lock = body.lock;
		if (body.rulesPaused !== undefined) h.rulesPaused = body.rulesPaused;
		return serialize(d);
	});

	r.get('/__mock/edge', () => ({ ...status, vercelConnected, rulesError: forcedRulesError.value }));
	r.post('/__mock/edge', ({ body }) => {
		if (typeof body?.configured === 'boolean') status.configured = body.configured;
		if (typeof body?.enabled === 'boolean') status.enabled = body.enabled;
		if (body?.rulesError !== undefined) {
			forcedRulesError.value = typeof body.rulesError === 'string' ? body.rulesError : null;
			for (const d of store.state.deployments) {
				if (!presets.has(d.id)) continue;
				if (forcedRulesError.value) rulesErrors.set(d.id, forcedRulesError.value);
				else rulesErrors.delete(d.id);
				changed(d);
			}
		}
		if (typeof body?.vercel === 'boolean') vercelConnected = body.vercel;
		if (body?.gate === 'haproxy' || body?.gate === 'traefik' || body?.gate === 'none')
			status.gate = gateFor(body.gate);
		if (typeof body?.certDays === 'number') {
			status.cert = {
				serial: status.cert?.serial ?? '4f1c09d2a7b38e65',
				expiresAt: new Date(Date.now() + body.certDays * 86_400_000).toISOString(),
				daysLeft: body.certDays
			};
		}
		if (body?.syncError !== undefined)
			status.sync.error = typeof body.syncError === 'string' ? body.syncError : null;
		if (typeof body?.host === 'string') {
			if (body.kind === 'zone' || body.kind === 'saas' || body.kind === 'unsupported')
				kinds.set(body.host, body.kind);
			else if (body.kind === null) kinds.delete(body.host);
		}
		if (typeof body?.ingressId === 'string') {
			const h = hosts.get(body.ingressId);
			if (h) {
				if (body.path) h.path = body.path;
				if (body.origin) h.origin = body.origin;
				if (typeof body.applyError === 'string' || body.applyError === null)
					h.applyError = body.applyError;
				if (body.vercelDomainOk === true && h.provider === 'vercel') vercelLive(h);
				if (body.vercelDomainOk === false && h.provider === 'vercel') h.vercelDomainOk = false;
				const d = store.state.deployments.find((x) =>
					ingress(x).some((i) => i.id === body.ingressId)
				);
				if (d) changed(d);
			}
		}
		return { ...status, vercelConnected, rulesError: forcedRulesError.value };
	});
}
