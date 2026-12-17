<script lang="ts">
	import {
		Alert,
		Button,
		Field,
		FieldGrid,
		FormActions,
		Input,
		SecretInput,
		SectionCard,
		Stack,
		StatusBadge,
		statusMeta
	} from '$lib/components/ui';
	import type { TunnelSection } from './TunnelCard.svelte';

	let {
		section,
		connected = false,
		draft = $bindable({}),
		saving = false,
		onSave
	}: {
		section: TunnelSection | null;
		connected?: boolean;
		draft: Record<string, string>;
		saving?: boolean;
		onSave: () => void;
	} = $props();

	const FIELDS: Record<string, { label: string; hint: string }> = {
		vercelToken: { label: 'Access token', hint: 'Vercel, Account settings, Tokens' },
		vercelTeamId: { label: 'Team ID', hint: 'Team settings, General' }
	};

	const locked = (name: string) => !!section?.lockedFields.includes(name);
	const allLocked = $derived(Object.keys(FIELDS).every(locked));
</script>

{#snippet headerBadge()}
	<StatusBadge meta={statusMeta('success', 'Connected')} />
{/snippet}

<SectionCard title="Vercel" actions={connected ? headerBadge : undefined}>
	{#if section}
		{#if allLocked}
			<Alert tone="info" title="Set by the environment">
				Every field here comes from an environment variable, so you can't change it here.
			</Alert>
		{:else}
			<Stack gap="sm">
				<FieldGrid>
					{#each Object.entries(FIELDS) as [name, field] (name)}
						<Field
							label={field.label}
							for="vercel-{name}"
							hint={locked(name) ? 'Set by the environment' : field.hint}
						>
							{#if name === 'vercelToken'}
								<SecretInput
									id="vercel-{name}"
									disabled={locked(name)}
									placeholder={connected ? 'Unchanged' : ''}
									bind:value={draft[name]}
								/>
							{:else}
								<Input id="vercel-{name}" disabled={locked(name)} bind:value={draft[name]} />
							{/if}
						</Field>
					{/each}
				</FieldGrid>
				<FormActions>
					<Button variant="primary" loading={saving} onclick={onSave}>Save</Button>
				</FormActions>
			</Stack>
		{/if}
	{/if}
</SectionCard>
