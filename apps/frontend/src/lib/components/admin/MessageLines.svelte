<script lang="ts">
	let { lines }: { lines: string[] } = $props();
</script>

{#if lines.length === 1}
	{lines[0]}
{:else}
	<ul class="lines">
		{#each lines as line, i (i)}<li>{line}</li>{/each}
	</ul>
{/if}

<style>
	.lines {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
		padding-left: var(--space-4);
		list-style: disc;
	}
</style>
