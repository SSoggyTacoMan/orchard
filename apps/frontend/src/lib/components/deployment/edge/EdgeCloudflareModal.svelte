<script lang="ts">
	import {
		Alert,
		Button,
		CodeBlock,
		EdgeProviderMark,
		Modal,
		ModalIntro,
		Stack
	} from '$lib/components/ui';
	import type { DeploymentEdge, EdgeDomain } from './edge-api';

	let {
		open = $bindable(false),
		domain,
		risk,
		limits,
		saving = false,
		onConfirm
	}: {
		open: boolean;
		domain: EdgeDomain | null;
		risk: string | null;
		limits: DeploymentEdge['limits'];
		saving?: boolean;
		onConfirm: () => void;
	} = $props();

	const uid = $props.id();

	const chain = $derived(domain ? [domain.host, ...domain.cnameChain] : []);
</script>

{#snippet mark()}<EdgeProviderMark provider="cloudflare" size={22} />{/snippet}

<Modal bind:open size="md" closable={false} dismissable={!saving} labelledby="{uid}-title">
	<Stack gap="lg">
		<ModalIntro
			id="{uid}-title"
			{mark}
			tone="neutral"
			title="Use Cloudflare"
			description={domain?.host}
		>
			{limits.timeoutSeconds} s timeout, {limits.maxBodyMb} MB upload limit.
		</ModalIntro>
		{#if risk}
			<Alert tone="warning">{risk}</Alert>
			{#if chain.length > 1}
				<CodeBlock code={chain.join(' → ')} wrap />
			{/if}
		{/if}
	</Stack>
	{#snippet footer()}
		<Button variant="ghost" disabled={saving} onclick={() => (open = false)}>Cancel</Button>
		{#if risk}
			<Button variant="danger" loading={saving} onclick={onConfirm}
				>Send its traffic to Orchard</Button
			>
		{:else}
			<Button variant="primary" loading={saving} onclick={onConfirm}>Use Cloudflare</Button>
		{/if}
	{/snippet}
</Modal>
