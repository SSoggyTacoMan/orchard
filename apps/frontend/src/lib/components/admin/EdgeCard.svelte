<script lang="ts">
	import ConfirmModal from '$lib/components/ConfirmModal.svelte';
	import {
		ActionRow,
		Alert,
		Button,
		CheckList,
		SectionCard,
		SettingsList,
		Skeleton,
		Stack,
		StatusBadge,
		ToggleRow,
		statusMeta,
		type CheckItem
	} from '$lib/components/ui';
	import type { EdgeStatus } from '$lib/components/deployment/edge/edge-api';
	import { formatRelativeTime } from '$lib/utils/format';

	let {
		status,
		loading = false,
		error = null,
		switching = false,
		autoProtectLocked = false,
		savingAutoProtect = false,
		onKillSwitch,
		onAutoProtect
	}: {
		status: EdgeStatus | null;
		loading?: boolean;
		error?: string | null;
		switching?: boolean;
		autoProtectLocked?: boolean;
		savingAutoProtect?: boolean;
		onKillSwitch: (enabled: boolean) => void;
		onAutoProtect: (enabled: boolean) => void;
	} = $props();

	let confirmOpen = $state(false);

	const connected = $derived(!!status && (status.configured || status.vercel.connected));
	const live = $derived(connected && !!status?.enabled);

	const headline = $derived(
		!status
			? null
			: !connected
				? statusMeta('neutral', 'Not connected')
				: !status.enabled
					? statusMeta('neutral', 'Connected, off')
					: status.killSwitch
						? statusMeta('warning', 'Kill switch on')
						: statusMeta('success', 'On')
	);

	const number = (n: number) => n.toLocaleString();

	const GATE_NAMES = {
		haproxy: 'HAProxy',
		traefik: 'Traefik',
		none: 'None'
	} as const;

	function humanize(raw: string) {
		const text = raw.replace(/_/g, ' ');
		return text.charAt(0).toUpperCase() + text.slice(1);
	}

	const checks = $derived.by((): CheckItem[] => {
		if (!status) return [];
		const items: CheckItem[] = [];
		if (status.zone) {
			items.push({
				id: 'zone',
				label: status.zone.name,
				detail: `Zone · ${status.zone.plan}`,
				meta: statusMeta('success', 'Zone connected')
			});
		}
		if (status.quota) {
			const { used, allocated, hardCap } = status.quota;
			const ratio = allocated > 0 ? used / allocated : 0;
			items.push({
				id: 'quota',
				label: 'Custom hostnames',
				detail: `Hard cap ${number(hardCap)}`,
				meta:
					used >= hardCap
						? statusMeta('error', 'At the hard cap')
						: used >= allocated
							? statusMeta('warning', 'Over the allocation')
							: statusMeta('success', 'Within quota'),
				ratio,
				value: `${number(used)} of ${number(allocated)}`
			});
		}
		if (status.fallbackOrigin) {
			const active = status.fallbackOrigin.status === 'active';
			const word = humanize(status.fallbackOrigin.status);
			items.push({
				id: 'fallback',
				label: status.fallbackOrigin.host,
				detail: 'Fallback origin',
				meta: active ? statusMeta('success', word) : statusMeta('warning', word),
				value: word
			});
		}
		if (status.cert) {
			const days = status.cert.daysLeft;
			items.push({
				id: 'cert',
				label: 'Origin certificate',
				meta:
					days === null
						? statusMeta('neutral', 'Expiry unknown')
						: days < 0
							? statusMeta('error', 'Expired')
							: days < 30
								? statusMeta('warning', 'Expires soon')
								: statusMeta('success', 'Valid'),
				value: days === null || days < 0 ? null : `${days} ${days === 1 ? 'day' : 'days'} left`
			});
		}
		items.push({
			id: 'vercel',
			label: 'Vercel',
			meta: status.vercel.connected
				? statusMeta('success', 'Connected')
				: statusMeta('neutral', 'Not connected'),
			value: status.vercel.teamId
		});
		if (status.configured)
			items.push({
				id: 'sync',
				label: 'Cloudflare sync',
				detail: status.sync.error,
				meta: status.sync.error
					? statusMeta('error', 'Sync failed')
					: status.sync.at
						? statusMeta('success', 'Synced')
						: statusMeta('neutral', 'Not synced yet'),
				value: status.sync.at ? formatRelativeTime(new Date(status.sync.at)) : null
			});
		const both = status.gate.mtls && status.gate.header;
		items.push({
			id: 'gate',
			label: GATE_NAMES[status.gate.adapter],
			detail: 'Origin gate',
			meta: both
				? statusMeta('success', 'Origin gate')
				: status.gate.mtls || status.gate.header
					? statusMeta('warning', status.gate.mtls ? 'Vercel off' : 'Cloudflare off')
					: statusMeta('warning', 'Cloudflare and Vercel off'),
			value: both ? null : 'Needs HAProxy'
		});
		return items;
	});
</script>

{#snippet headerBadge()}
	{#if headline}<StatusBadge meta={headline} />{/if}
{/snippet}

<SectionCard title="Edge protection" actions={headline ? headerBadge : undefined}>
	{#if loading && !status}
		<Skeleton height="6rem" />
	{:else if error && !status}
		<Alert tone="error" title="Couldn't load edge status">{error}</Alert>
	{:else if status && connected}
		<Stack gap="lg">
			{#if status.error}
				<Alert tone="error" title="Cloudflare rejected the request">{status.error}</Alert>
			{/if}
			<CheckList items={checks} label="Edge protection" />
			{#if live}
				<SettingsList label="Edge settings">
					{#if status.configured}
						<ToggleRow
							checked={status.autoProtect}
							label="Lock Cloudflare domains automatically"
							hint={autoProtectLocked
								? 'Set by the environment'
								: 'Domains that go through Cloudflare get locked to it, and unlocked when they stop.'}
							disabled={autoProtectLocked || savingAutoProtect}
							onchange={() => onAutoProtect(!status?.autoProtect)}
						/>
					{/if}
					<ActionRow label="Kill switch">
						<Button
							variant="secondary"
							size="sm"
							loading={switching}
							onclick={() => (confirmOpen = true)}
							>{status.killSwitch ? 'Turn off' : 'Turn on'}</Button
						>
					</ActionRow>
				</SettingsList>
			{/if}
		</Stack>
	{/if}
</SectionCard>

<ConfirmModal
	bind:open={confirmOpen}
	title={status?.killSwitch ? 'Turn off the kill switch?' : 'Turn on the kill switch?'}
	description={status?.killSwitch
		? 'Rules and locks come back.'
		: 'Rules and locks stop for every app. Traffic keeps flowing.'}
	confirmLabel={status?.killSwitch ? 'Turn off' : 'Turn on'}
	danger={false}
	onconfirm={() => onKillSwitch(!status?.killSwitch)}
	oncancel={() => (confirmOpen = false)}
/>
