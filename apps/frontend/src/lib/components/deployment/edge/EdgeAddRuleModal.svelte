<script lang="ts">
	import { ListPlus } from 'lucide-svelte';
	import {
		Button,
		Field,
		Input,
		Modal,
		ModalIntro,
		SearchPicker,
		SegmentedControl,
		Stack,
		type DropdownOption
	} from '$lib/components/ui';
	import type { EdgePresets } from './edge-api';
	import { accessProblem, countries, normalizeIp, type AccessRule } from './rules-levels';

	let {
		open = $bindable(false),
		presets,
		onAdd
	}: {
		open: boolean;
		presets: EdgePresets;
		onAdd: (rule: AccessRule) => void;
	} = $props();

	const uid = $props.id();

	let action = $state<'block' | 'allow'>('block');
	let target = $state<'country' | 'ip'>('country');
	let country = $state('');
	let ip = $state('');
	let touched = $state(false);
	let wasOpen = false;

	$effect(() => {
		if (open && !wasOpen) {
			action = 'block';
			target = 'country';
			country = '';
			ip = '';
			touched = false;
		}
		wasOpen = open;
	});

	const byCountry = $derived(action === 'block' && target === 'country');
	const rule = $derived<AccessRule>(
		byCountry
			? { kind: 'country', value: country }
			: { kind: action === 'allow' ? 'allow' : 'deny', value: normalizeIp(ip) }
	);
	const problem = $derived(accessProblem(presets, rule));

	const countryOptions = $derived<DropdownOption[]>(
		countries()
			.filter((c) => !presets.blockCountries.includes(c.code))
			.map((c) => ({
				value: c.code,
				label: c.name,
				description: c.code
			}))
	);

	const ACTIONS = [
		{ value: 'block', label: 'Block' },
		{ value: 'allow', label: 'Allow' }
	];
	const TARGETS = [
		{ value: 'country', label: 'Country' },
		{ value: 'ip', label: 'IP' }
	];

	function add(e?: SubmitEvent) {
		e?.preventDefault();
		touched = true;
		if (problem) return;
		onAdd(rule);
		open = false;
	}
</script>

<Modal bind:open size="sm" closable={false} dismissable labelledby="{uid}-title">
	<form onsubmit={add}>
		<Stack gap="lg">
			<ModalIntro id="{uid}-title" icon={ListPlus} tone="accent" title="Add rule" />
			<SegmentedControl
				label="Block or allow"
				options={ACTIONS}
				bind:value={() => action, (v) => (action = v as 'block' | 'allow')}
				grow
			/>
			{#if action === 'block'}
				<SegmentedControl
					label="What to block"
					options={TARGETS}
					bind:value={() => target, (v) => (target = v as 'country' | 'ip')}
					grow
				/>
			{/if}
			{#if byCountry}
				<Field label="Country" error={touched ? problem : null}>
					<SearchPicker
						block
						bind:value={country}
						options={countryOptions}
						placeholder="Pick a country"
						searchPlaceholder="Search countries"
					/>
				</Field>
			{:else}
				<Field label="IP or range" for="{uid}-ip" error={touched && ip ? problem : null}>
					<Input
						id="{uid}-ip"
						bind:value={ip}
						mono
						autocomplete="off"
						spellcheck={false}
						error={touched && !!ip && !!problem}
						oninput={() => (touched = true)}
					/>
				</Field>
			{/if}
		</Stack>
	</form>
	{#snippet footer()}
		<Button variant="ghost" onclick={() => (open = false)}>Cancel</Button>
		<Button variant="primary" disabled={!!problem} onclick={() => add()}>Add</Button>
	{/snippet}
</Modal>
