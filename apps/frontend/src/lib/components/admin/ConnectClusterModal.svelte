<script lang="ts">
	import { Alert, Button, Disclosure, Field, FieldGrid, Input, Modal } from '$lib/components/ui';
	import Snippet from '$lib/components/ui/Snippet.svelte';
	import KubeconfigField from './KubeconfigField.svelte';
	import MessageLines from './MessageLines.svelte';
	import { ClusterRequestError, connectCluster } from './clusters-api';
	import {
		memberChartInstall,
		clusterIdError,
		clusterIdFrom,
		type ClusterView
	} from './clusters';

	let {
		open = $bindable(false),
		taken = [],
		onconnected
	}: {
		open?: boolean;
		taken?: string[];
		onconnected: (cluster: ClusterView) => void;
	} = $props();

	let name = $state('');
	let id = $state('');
	let idTouched = $state(false);
	let kubeconfig = $state('');
	let connecting = $state(false);
	let failure = $state<string[] | null>(null);
	let wasOpen = false;

	$effect(() => {
		if (open && !wasOpen) {
			name = '';
			id = '';
			idTouched = false;
			kubeconfig = '';
			failure = null;
		}
		wasOpen = open;
	});

	const idProblem = $derived(clusterIdError(id, taken));
	const ready = $derived(!!name.trim() && !!id && !idProblem && !!kubeconfig.trim());

	function nameInput() {
		if (!idTouched) id = clusterIdFrom(name);
	}

	async function connect() {
		if (!ready) return;
		connecting = true;
		failure = null;
		try {
			const cluster = await connectCluster({ id, name: name.trim(), kubeconfig });
			open = false;
			onconnected(cluster);
		} catch (e) {
			failure =
				e instanceof ClusterRequestError
					? e.lines
					: [e instanceof Error ? e.message : "Couldn't connect the cluster"];
		} finally {
			connecting = false;
		}
	}
</script>

<Modal bind:open title="Connect a cluster" size="lg">
	<form
		class="form"
		onsubmit={(e) => {
			e.preventDefault();
			connect();
		}}
	>
		<FieldGrid>
			<Field label="Name" for="cluster-name">
				<Input id="cluster-name" bind:value={name} oninput={nameInput} placeholder="Frankfurt" />
			</Field>
			<Field label="ID" for="cluster-id" error={idProblem}>
				<Input
					id="cluster-id"
					bind:value={id}
					mono
					error={!!idProblem}
					placeholder="fra"
					oninput={() => (idTouched = true)}
				/>
			</Field>
		</FieldGrid>

		<KubeconfigField id="cluster-kubeconfig" bind:value={kubeconfig} error={!!failure} />

		{#if failure}
			<Alert tone="error" title="Couldn't connect">
				<MessageLines lines={failure} />
			</Alert>
		{/if}

		<Disclosure title="Install the member chart">
			<Snippet command={memberChartInstall(id)} wrap />
		</Disclosure>
	</form>

	{#snippet footer()}
		<Button variant="ghost" onclick={() => (open = false)}>Cancel</Button>
		<Button variant="primary" loading={connecting} disabled={!ready} onclick={connect}>
			Connect
		</Button>
	{/snippet}
</Modal>

<style>
	.form {
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
	}
</style>
