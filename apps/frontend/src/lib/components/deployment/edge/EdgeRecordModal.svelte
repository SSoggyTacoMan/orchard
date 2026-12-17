<script lang="ts">
	import {
		Button,
		DnsRecord,
		EdgeProviderMark,
		Modal,
		ModalIntro,
		Stack
	} from '$lib/components/ui';
	import type { EdgeDomain } from './edge-api';

	let {
		open = $bindable(false),
		domain,
		mode
	}: {
		open: boolean;
		domain: EdgeDomain | null;
		mode: 'cloudflare' | 'direct';
	} = $props();

	const uid = $props.id();

	const hint = $derived(
		domain ? (mode === 'cloudflare' ? domain.records.toCloudflare : domain.records.toDirect) : null
	);
	const where = $derived(
		hint?.where === 'hackclub-dns'
			? 'Add it in hackclub/dns.'
			: hint?.where === 'instance-admin'
				? 'Ask your instance admin to add it.'
				: undefined
	);
</script>

{#snippet mark()}<EdgeProviderMark
		provider={mode}
		size={mode === 'cloudflare' ? 22 : 20}
	/>{/snippet}

<Modal
	bind:open
	size={typeof hint?.proxied === 'boolean' ? 'xl' : 'lg'}
	closable={false}
	dismissable
	labelledby="{uid}-title"
>
	<Stack gap="lg">
		<ModalIntro
			id="{uid}-title"
			{mark}
			tone="neutral"
			title={mode === 'cloudflare' ? 'Add this record' : 'Point it at Orchard'}
			description={where}
		/>
		{#if hint}
			<DnsRecord
				records={[{ type: hint.type, name: hint.name, value: hint.value, proxied: hint.proxied }]}
				label="Record for {hint.name}"
			/>
		{/if}
	</Stack>
	{#snippet footer()}
		<Button variant="primary" onclick={() => (open = false)}>Done</Button>
	{/snippet}
</Modal>
