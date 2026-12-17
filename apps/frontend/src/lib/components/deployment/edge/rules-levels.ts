import type { EdgePresets } from './edge-api';
import { ipProblem } from './edge-input';

export type RulesLevel = 'off' | 'standard' | 'strict' | 'attack';

export type LevelPresets = Pick<
	EdgePresets,
	'attackMode' | 'botChallenge' | 'managedWaf' | 'rateLimit'
>;

export const LEVELS: Record<RulesLevel, LevelPresets> = {
	off: { attackMode: false, botChallenge: false, managedWaf: false, rateLimit: 'off' },
	standard: { attackMode: false, botChallenge: true, managedWaf: false, rateLimit: 'standard' },
	strict: { attackMode: false, botChallenge: true, managedWaf: true, rateLimit: 'strict' },
	attack: { attackMode: true, botChallenge: true, managedWaf: true, rateLimit: 'strict' }
};

export const LEVEL_ORDER: readonly RulesLevel[] = ['off', 'standard', 'strict', 'attack'];

export function levelOf(p: EdgePresets): RulesLevel | null {
	for (const level of LEVEL_ORDER) {
		const want = LEVELS[level];
		if (
			p.attackMode === want.attackMode &&
			p.botChallenge === want.botChallenge &&
			p.managedWaf === want.managedWaf &&
			p.rateLimit === want.rateLimit
		)
			return level;
	}
	return null;
}

export function levelPatch(level: RulesLevel): LevelPresets {
	return { ...LEVELS[level] };
}

export type AccessKind = 'country' | 'deny' | 'allow';

export interface AccessRule {
	kind: AccessKind;
	value: string;
}

export function accessRules(p: EdgePresets): AccessRule[] {
	return [
		...p.ipAllow.map((value) => ({ kind: 'allow' as const, value })),
		...p.blockCountries.map((value) => ({ kind: 'country' as const, value })),
		...p.ipDeny.map((value) => ({ kind: 'deny' as const, value }))
	];
}

const FIELD: Record<AccessKind, 'blockCountries' | 'ipDeny' | 'ipAllow'> = {
	country: 'blockCountries',
	deny: 'ipDeny',
	allow: 'ipAllow'
};

export function addRulePatch(p: EdgePresets, rule: AccessRule): Partial<EdgePresets> {
	const field = FIELD[rule.kind];
	return { [field]: [...p[field], rule.value] };
}

export function removeRulePatch(p: EdgePresets, rule: AccessRule): Partial<EdgePresets> {
	const field = FIELD[rule.kind];
	return { [field]: p[field].filter((v) => v !== rule.value) };
}

export function normalizeIp(raw: string): string {
	return raw.trim().toLowerCase();
}

export function accessProblem(p: EdgePresets, rule: AccessRule): string | null {
	if (rule.kind === 'country') {
		if (!/^[A-Z]{2}$/.test(rule.value)) return 'Pick a country';
		return p.blockCountries.includes(rule.value) ? 'Already blocked' : null;
	}
	const ip = normalizeIp(rule.value);
	if (!ip) return 'Enter an IP or range';
	const bad = ipProblem(ip);
	if (bad) return bad;
	const own = rule.kind === 'allow' ? p.ipAllow : p.ipDeny;
	const other = rule.kind === 'allow' ? p.ipDeny : p.ipAllow;
	if (own.includes(ip)) return rule.kind === 'allow' ? 'Already allowed' : 'Already blocked';
	if (other.includes(ip)) return "Can't be allowed and blocked";
	return null;
}

const CODES =
	'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW'.split(
		' '
	);

let names: Intl.DisplayNames | null = null;

export function countryName(code: string): string {
	try {
		names ??= new Intl.DisplayNames(['en'], { type: 'region' });
		return names.of(code) ?? code;
	} catch {
		return code;
	}
}

export function countries(): { code: string; name: string }[] {
	return CODES.map((code) => ({ code, name: countryName(code) })).sort((a, b) =>
		a.name.localeCompare(b.name)
	);
}
