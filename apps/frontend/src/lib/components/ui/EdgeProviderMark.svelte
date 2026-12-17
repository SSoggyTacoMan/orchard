<script lang="ts" module>
	export type EdgeProviderId = 'direct' | 'cloudflare' | 'vercel';
</script>

<script lang="ts">
	import { ArrowRight } from 'lucide-svelte';

	let { provider, size = 16 }: { provider: EdgeProviderId; size?: number } = $props();
</script>

<span class="mark mark--{provider}" style:--size="{size}px" aria-hidden="true">
	{#if provider === 'cloudflare'}
		<svg viewBox="0 0 24 24">
			<path
				class="cf-1"
				d="M16.509 16.845c.147-.507.09-.971-.155-1.316-.225-.316-.605-.499-1.062-.52l-8.659-.113a.156.156 0 0 1-.134-.071.205.205 0 0 1-.02-.156.228.228 0 0 1 .203-.156l8.736-.112c1.035-.049 2.16-.887 2.554-1.914l.499-1.301a.312.312 0 0 0 .015-.168c-.563-2.546-2.835-4.445-5.55-4.445-2.504 0-4.628 1.617-5.388 3.861a2.531 2.531 0 0 0-1.794-.499 2.546 2.546 0 0 0-2.286 2.286c-.028.31-.007.613.063.894C1.568 13.171 0 14.775 0 16.752c0 .175.014.352.035.527a.172.172 0 0 0 .169.148h15.981a.212.212 0 0 0 .203-.155l.12-.427z"
			/>
			<path
				class="cf-2"
				d="M19.265 11.281c-.077 0-.161 0-.238.011-.057 0-.106.042-.127.098l-.338 1.174c-.147.507-.092.971.154 1.317.226.316.606.498 1.063.519l1.843.113a.159.159 0 0 1 .133.07.212.212 0 0 1 .021.157.23.23 0 0 1-.204.155l-1.921.113c-1.041.049-2.158.887-2.553 1.914l-.14.358c-.029.071.021.142.098.142h6.598a.177.177 0 0 0 .169-.126c.112-.408.176-.837.176-1.28 0-2.603-2.125-4.728-4.735-4.728"
			/>
		</svg>
	{:else if provider === 'vercel'}
		<svg viewBox="0 0 24 24" fill="currentColor">
			<path d="M24 22.525H0l12-21.05 12 21.05z" />
		</svg>
	{:else}
		<ArrowRight {size} strokeWidth={2} />
	{/if}
</span>

<style>
	.mark {
		display: inline-grid;
		flex-shrink: 0;
		place-items: center;
		width: var(--size);
		height: var(--size);
		color: var(--text-muted);
	}
	.mark svg {
		width: 100%;
		height: 100%;
	}
	.mark--vercel {
		color: var(--mark-vercel);
	}
	.mark--vercel svg {
		width: 86%;
		height: 86%;
	}
	.cf-1 {
		fill: var(--mark-cloudflare);
	}
	.cf-2 {
		fill: var(--mark-cloudflare-light);
	}
</style>
