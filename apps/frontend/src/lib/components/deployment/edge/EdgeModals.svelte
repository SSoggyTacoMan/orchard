<script lang="ts">
	import ConfirmModal from '$lib/components/ConfirmModal.svelte';
	import EdgeCloudflareModal from './EdgeCloudflareModal.svelte';
	import EdgeRecordModal from './EdgeRecordModal.svelte';
	import EdgeVercelModal from './EdgeVercelModal.svelte';
	import { PROVIDER_NAMES } from './edge-health';
	import type { EdgeNetwork } from './edge-network.svelte';

	let { edge }: { edge: EdgeNetwork } = $props();

	const direct = $derived(edge.domain(edge.directId));
	const cloudflare = $derived(edge.domain(edge.cloudflareId));
</script>

{#if edge.data}
	<EdgeRecordModal
		bind:open={edge.recordOpen}
		domain={edge.domain(edge.recordId)}
		mode={edge.recordMode}
	/>
	<EdgeCloudflareModal
		bind:open={edge.cloudflareOpen}
		domain={cloudflare}
		risk={edge.cloudflareRisk}
		limits={edge.data.limits}
		saving={!!cloudflare && edge.busyId === cloudflare.ingressId}
		onConfirm={() => edge.confirmCloudflare()}
	/>
	<EdgeVercelModal bind:open={edge.vercelOpen} domain={edge.domain(edge.vercelId)} />
	<ConfirmModal
		bind:open={edge.directOpen}
		title={direct ? `Stop using ${PROVIDER_NAMES[direct.provider]}?` : ''}
		description={direct?.provider === 'vercel'
			? 'Orchard removes it from Vercel. Point its DNS back at Orchard.'
			: 'Its rules and lock stop.'}
		confirmLabel="Go direct"
		danger={false}
		onconfirm={() => edge.confirmDirect()}
		oncancel={() => (edge.directOpen = false)}
	/>
{/if}
