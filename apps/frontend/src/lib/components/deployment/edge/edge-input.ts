const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

function isIpv6(value: string): boolean {
	if (!/^[0-9a-f:.]+$/i.test(value) || !value.includes(':')) return false;
	const parts = value.split('::');
	if (parts.length > 2) return false;
	const groups = (s: string) => (s ? s.split(':') : []);
	const head = groups(parts[0]);
	const tail = parts.length === 2 ? groups(parts[1]) : [];
	const all = [...head, ...tail];
	const last = all[all.length - 1];
	const v4Tail = last !== undefined && last.includes('.');
	if (v4Tail && !IPV4.test(last)) return false;
	const hex = v4Tail ? all.slice(0, -1) : all;
	if (!hex.every((g) => /^[0-9a-f]{1,4}$/i.test(g))) return false;
	const count = hex.length + (v4Tail ? 2 : 0);
	return parts.length === 2 ? count < 8 : count === 8;
}

export function ipProblem(raw: string): string | null {
	const [addr, prefix, extra] = raw.split('/');
	if (extra !== undefined) return `${raw} isn't an IP address or range`;
	const v4 = IPV4.test(addr);
	const v6 = !v4 && isIpv6(addr);
	if (!v4 && !v6) return `${raw} isn't an IP address or range`;
	if (prefix === undefined) return null;
	const max = v4 ? 32 : 128;
	if (!/^\d{1,3}$/.test(prefix) || Number(prefix) > max)
		return `${raw} needs a range from /0 to /${max}`;
	return null;
}

export function countryProblem(raw: string): string | null {
	return /^[A-Z]{2}$/.test(raw) ? null : `${raw} isn't a two-letter country code`;
}
