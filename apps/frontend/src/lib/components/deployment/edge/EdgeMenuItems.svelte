<script lang="ts">
	import { FileText, Pause, Play, RefreshCw } from 'lucide-svelte';
	import { EdgeProviderMark, MenuItem, MenuLabel, MenuSeparator } from '$lib/components/ui';
	import type { EdgeDomain } from './edge-api';
	import { lockChoices } from './edge-health';
	import type { EdgeNetwork } from './edge-network.svelte';

	let { domain, edge }: { domain: EdgeDomain; edge: EdgeNetwork } = $props();

	const locks = $derived(lockChoices(domain));
	const record = $derived(
		domain.provider === 'cloudflare' &&
			domain.path !== 'cloudflare' &&
			!!domain.records.toCloudflare
	);
</script>

{#if domain.provider !== 'direct'}
	<MenuLabel>Lock</MenuLabel>
	{#each locks as choice (choice.value)}
		<MenuItem
			checked={domain.lock === choice.value}
			disabled={choice.disabled}
			description={choice.description}
			wrap
			onclick={() => edge.setLock(domain, choice.value)}>{choice.label}</MenuItem
		>
	{/each}
	<MenuSeparator />
	{#if domain.provider === 'vercel'}
		<MenuItem plain onclick={() => edge.showVercel(domain)}>
			{#snippet leading()}<EdgeProviderMark provider="vercel" />{/snippet}
			Vercel setup
		</MenuItem>
	{/if}
	{#if record}
		<MenuItem icon={FileText} onclick={() => edge.showRecord(domain, 'cloudflare')}
			>Cloudflare record</MenuItem
		>
	{/if}
	{#if domain.rulesPaused}
		<MenuItem icon={Play} onclick={() => edge.setPaused(domain, false)}>Resume rules</MenuItem>
	{:else}
		<MenuItem icon={Pause} onclick={() => edge.setPaused(domain, true)}>Pause rules</MenuItem>
	{/if}
{/if}
<MenuItem icon={RefreshCw} onclick={() => edge.check(domain)}>Check now</MenuItem>
