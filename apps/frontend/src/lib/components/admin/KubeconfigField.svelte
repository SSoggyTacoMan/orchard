<script lang="ts">
	import { Upload } from 'lucide-svelte';
	import { Button, Field, Textarea } from '$lib/components/ui';

	let {
		value = $bindable(''),
		id,
		label = 'Kubeconfig',
		error = false
	}: {
		value?: string;
		id: string;
		label?: string;
		error?: boolean;
	} = $props();

	let input = $state<HTMLInputElement | null>(null);
	let dragging = $state(false);
	let fileName = $state<string | null>(null);

	async function read(file: File | null | undefined) {
		if (!file) return;
		value = await file.text();
		fileName = file.name;
	}

	function pick(event: Event) {
		const target = event.currentTarget as HTMLInputElement;
		void read(target.files?.[0]);
		target.value = '';
	}

	function drop(event: DragEvent) {
		event.preventDefault();
		dragging = false;
		void read(event.dataTransfer?.files?.[0]);
	}
</script>

<Field {label} for={id}>
	{#snippet hint()}
		<span class="hint">
			<Button variant="ghost" size="sm" icon={Upload} onclick={() => input?.click()}>
				{fileName ? 'Replace file' : 'Upload file'}
			</Button>
			{#if fileName}<span class="file" title={fileName}>{fileName}</span>{/if}
		</span>
	{/snippet}
	<div
		class="drop"
		class:drop--over={dragging}
		role="group"
		aria-label="{label} drop area"
		ondragover={(e) => {
			e.preventDefault();
			dragging = true;
		}}
		ondragleave={() => (dragging = false)}
		ondrop={drop}
	>
		<Textarea
			{id}
			bind:value
			mono
			rows={8}
			{error}
			spellcheck="false"
			autocomplete="off"
			placeholder="apiVersion: v1"
			oninput={() => (fileName = null)}
		/>
	</div>
	<input bind:this={input} type="file" hidden onchange={pick} />
</Field>

<style>
	.drop {
		border-radius: calc(var(--radius-control) * var(--corner-scale));
		corner-shape: var(--corner);
		transition: box-shadow var(--fade-in) var(--curve-out);
	}
	.drop--over {
		box-shadow: 0 0 0 3px var(--focus-ring);
	}
	.hint {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		min-width: 0;
		margin-left: calc(var(--space-2) * -1);
	}
	.file {
		min-width: 0;
		overflow-x: clip;
		color: var(--text-muted);
		font-feature-settings: var(--font-features-ident);
		--rond: var(--rond-ident);
		text-overflow: ellipsis;
		white-space: nowrap;
	}
</style>
