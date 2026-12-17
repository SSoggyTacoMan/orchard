<script lang="ts">
	import { goto } from '$app/navigation';
	import { page } from '$app/stores';
	import {
		Activity,
		KeyRound,
		MoreHorizontal,
		Pencil,
		Power,
		Server,
		Star,
		Trash2
	} from 'lucide-svelte';
	import { toasts } from '$lib/stores';
	import {
		Alert,
		Badge,
		Button,
		Disclosure,
		Dropdown,
		EmptyState,
		FormActions,
		Input,
		Menu,
		MenuItem,
		MenuSeparator,
		Modal,
		RelativeTime,
		SectionCard,
		SettingRow,
		SettingsList,
		Skeleton,
		Stack,
		StatusBadge,
		Swap,
		TagInput,
		clusterStatus
	} from '$lib/components/ui';
	import MetaList from '$lib/components/ui/MetaList.svelte';
	import Snippet from '$lib/components/ui/Snippet.svelte';
	import ConfirmModal from '$lib/components/ConfirmModal.svelte';
	import RenameModal from '$lib/components/RenameModal.svelte';
	import KubeconfigField from '$lib/components/admin/KubeconfigField.svelte';
	import MessageLines from '$lib/components/admin/MessageLines.svelte';
	import {
		ClusterRequestError,
		clusterAction,
		deleteCluster,
		failureText,
		fetchCluster,
		updateCluster,
		type ClusterAction
	} from '$lib/components/admin/clusters-api';
	import {
		AUTH_LABELS,
		memberChartInstall,
		SETTING_GROUPS,
		cidrError,
		draftFromSettings,
		emptyDraft,
		fieldError,
		groupDirty,
		groupValid,
		inherits,
		joinList,
		mergeGroup,
		plural,
		settingPlaceholder,
		settingsFromDraft,
		splitList,
		type ClusterView,
		type SettingField,
		type SettingGroup,
		type SettingsDraft
	} from '$lib/components/admin/clusters';

	const POLL_MS = 3000;

	const id = $derived($page.params.id ?? '');

	let cluster = $state<ClusterView | null>(null);
	let loadError = $state<string | null>(null);
	let missing = $state(false);
	let busy = $state<ClusterAction | null>(null);

	let draft = $state<SettingsDraft>(emptyDraft());
	let saved = $state<SettingsDraft>(emptyDraft());
	let listErrors = $state<Record<string, string | null>>({});
	let savingGroup = $state<string | null>(null);

	let renameOpen = $state(false);
	let renaming = $state(false);
	let renameError = $state<string | null>(null);

	let kubeconfigOpen = $state(false);
	let kubeconfig = $state('');
	let replacing = $state(false);
	let replaceFailure = $state<string[] | null>(null);

	let deleteOpen = $state(false);
	let loadedFor: string | null = null;

	const view = $derived(cluster ? 'detail' : missing ? 'missing' : loadError ? 'error' : 'loading');

	const facts = $derived.by(() => {
		if (!cluster) return [];
		const items: { label: string; mono?: boolean }[] = [{ label: cluster.id, mono: true }];
		items.push({ label: AUTH_LABELS[cluster.auth] ?? cluster.auth });
		if (cluster.apiServer) items.push({ label: cluster.apiServer, mono: true });
		if (cluster.kubernetesVersion) items.push({ label: cluster.kubernetesVersion, mono: true });
		items.push({ label: plural(cluster.counts.organizations, 'org') });
		items.push({ label: plural(cluster.counts.environments, 'environment') });
		items.push({ label: plural(cluster.counts.nodes, 'node') });
		return items;
	});

	const problem = $derived.by(() => {
		if (!cluster) return null;
		const lines = (cluster.statusMessage ?? '')
			.split('\n')
			.map((l) => l.trim())
			.filter(Boolean);
		switch (cluster.status) {
			case 'unreachable':
				return { tone: 'error' as const, title: "Can't reach this cluster", lines };
			case 'mismatch':
				return {
					tone: 'error' as const,
					title: 'These credentials point at a different cluster',
					lines
				};
			case 'connecting':
				return lines.length
					? { tone: 'warning' as const, title: 'Not ready for apps yet', lines }
					: null;
			default:
				return null;
		}
	});

	function seed(next: ClusterView) {
		cluster = next;
		saved = draftFromSettings(next.settings);
		draft = { ...saved };
		listErrors = {};
	}

	async function load(target: string) {
		cluster = null;
		loadError = null;
		missing = false;
		try {
			const next = await fetchCluster(target);
			if (target === id) seed(next);
		} catch (e) {
			if (target !== id) return;
			if (e instanceof ClusterRequestError && e.status === 404) missing = true;
			else loadError = failureText(e, "Couldn't load the cluster");
		}
	}

	async function poll() {
		if (!cluster) return;
		try {
			const next = await fetchCluster(cluster.id);
			cluster = { ...next, settings: cluster.settings };
		} catch {
			return;
		}
	}

	$effect(() => {
		const target = id;
		if (target && target !== loadedFor) {
			loadedFor = target;
			void load(target);
		}
	});

	$effect(() => {
		if (cluster?.status !== 'connecting') return;
		const timer = setInterval(poll, POLL_MS);
		return () => clearInterval(timer);
	});

	async function run(action: ClusterAction) {
		if (!cluster) return;
		busy = action;
		try {
			const next = await clusterAction(cluster.id, action);
			cluster = { ...next, settings: cluster.settings };
			if (action === 'test') {
				const ok = next.status === 'ready';
				toasts.add({
					title: ok ? `${next.name} is reachable` : clusterStatus(next.status).label,
					description: ok ? undefined : (next.statusMessage ?? undefined),
					color: ok ? 'success' : 'error'
				});
			} else {
				const titles: Record<Exclude<ClusterAction, 'test'>, string> = {
					default: `New orgs go to ${next.name}`,
					disable: `${next.name} disabled`,
					enable: `${next.name} enabled`
				};
				toasts.add({ title: titles[action], color: 'success' });
			}
		} catch (e) {
			toasts.add({ title: failureText(e, 'Request failed'), color: 'error' });
		} finally {
			busy = null;
		}
	}

	async function rename(name: string) {
		if (!cluster) return;
		renaming = true;
		renameError = null;
		try {
			const next = await updateCluster(cluster.id, { name });
			cluster = { ...next, settings: cluster.settings };
			renameOpen = false;
		} catch (e) {
			renameError = failureText(e, "Couldn't rename the cluster");
		} finally {
			renaming = false;
		}
	}

	function openReplace() {
		kubeconfig = '';
		replaceFailure = null;
		kubeconfigOpen = true;
	}

	async function replaceKubeconfig() {
		if (!cluster || !kubeconfig.trim()) return;
		replacing = true;
		replaceFailure = null;
		try {
			const next = await updateCluster(cluster.id, { kubeconfig });
			cluster = { ...next, settings: cluster.settings };
			kubeconfigOpen = false;
			toasts.add({ title: 'Kubeconfig replaced', color: 'success' });
		} catch (e) {
			replaceFailure =
				e instanceof ClusterRequestError
					? e.lines
					: [e instanceof Error ? e.message : "Couldn't replace the kubeconfig"];
		} finally {
			replacing = false;
		}
	}

	async function remove() {
		if (!cluster) return;
		const target = cluster;
		try {
			await deleteCluster(target.id);
			toasts.add({ title: `${target.name} removed`, color: 'success' });
			goto('/admin/clusters');
		} catch (e) {
			toasts.add({
				title: `Couldn't delete ${target.name}`,
				description: failureText(e, 'Request failed'),
				color: 'error'
			});
		}
	}

	function discard(group: SettingGroup) {
		const next = { ...draft };
		for (const field of group.fields) {
			next[field.key] = saved[field.key];
			listErrors[field.key] = null;
		}
		draft = next;
	}

	async function save(group: SettingGroup) {
		if (!cluster) return;
		savingGroup = group.id;
		try {
			const settings = settingsFromDraft(mergeGroup(group, draft, saved));
			const next = await updateCluster(cluster.id, { settings });
			cluster = next;
			const fresh = draftFromSettings(next.settings);
			const merged = { ...draft };
			for (const field of group.fields) merged[field.key] = fresh[field.key];
			saved = fresh;
			draft = merged;
			toasts.add({ title: `${group.title} saved`, color: 'success' });
		} catch (e) {
			toasts.add({
				title: `Couldn't save ${group.title.toLowerCase()}`,
				description: failureText(e, 'Request failed'),
				color: 'error'
			});
		} finally {
			savingGroup = null;
		}
	}

	function toggleOptions(field: SettingField, isHome: boolean) {
		return [
			{ value: '', label: inherits(field, isHome) ? `Inherits ${field.env}` : 'Off' },
			{ value: 'on', label: 'On' },
			{ value: 'off', label: 'Off' }
		];
	}
</script>

{#snippet control(field: SettingField, c: ClusterView)}
	{@const inputId = `cluster-setting-${field.key}`}
	{@const placeholder = settingPlaceholder(field, c.isHome)}
	{#if field.kind === 'toggle'}
		<SettingRow label={field.label} for={inputId}>
			<Dropdown
				id={inputId}
				size="sm"
				bind:value={draft[field.key]}
				options={toggleOptions(field, c.isHome)}
			/>
		</SettingRow>
	{:else if field.kind === 'list'}
		<SettingRow label={field.label} hint={listErrors[field.key] ?? undefined} wide stack>
			<TagInput
				label={field.label}
				{placeholder}
				validate={field.key === 'extraDenyCidrs' ? cidrError : () => null}
				bind:error={() => listErrors[field.key] ?? null, (v) => (listErrors[field.key] = v)}
				bind:values={
					() => splitList(draft[field.key] ?? ''), (v) => (draft[field.key] = joinList(v))
				}
			/>
		</SettingRow>
	{:else}
		{@const error = fieldError(field, draft[field.key] ?? '')}
		<SettingRow label={field.label} for={inputId} hint={error ?? undefined} wide>
			<Input
				id={inputId}
				size="sm"
				mono={field.mono}
				width={field.kind === 'port' ? 'short' : 'full'}
				inputmode={field.kind === 'port' ? 'numeric' : undefined}
				error={!!error}
				{placeholder}
				bind:value={draft[field.key]}
			/>
		</SettingRow>
	{/if}
{/snippet}

<Swap key={view}>
	{#if view === 'loading'}
		<Stack gap="sm">
			<Skeleton height="7rem" />
			<Skeleton height="14rem" />
		</Stack>
	{:else if view === 'missing'}
		<SectionCard>
			<EmptyState title="No cluster called {id}">
				{#snippet icon()}<Server size={20} />{/snippet}
				<Button href="/admin/clusters">All clusters</Button>
			</EmptyState>
		</SectionCard>
	{:else if view === 'error'}
		<Alert tone="error" title="Couldn't load the cluster">
			{loadError}
			{#snippet actions()}
				<Button size="sm" onclick={() => load(id)}>Retry</Button>
			{/snippet}
		</Alert>
	{:else if cluster}
		{@const c = cluster}
		<Stack gap="lg">
			<SectionCard title={c.name}>
				{#snippet actions()}
					<Button
						size="sm"
						icon={Activity}
						loading={busy === 'test'}
						disabled={c.status === 'disabled'}
						onclick={() => run('test')}
					>
						Test connection
					</Button>
					<Menu>
						{#snippet trigger(attrs)}
							<Button
								{...attrs}
								variant="ghost"
								size="sm"
								icon={MoreHorizontal}
								loading={busy !== null && busy !== 'test'}
								label="More for {c.name}"
							/>
						{/snippet}
						<MenuItem icon={Pencil} onclick={() => (renameOpen = true)}>Rename</MenuItem>
						{#if !c.isDefault}
							<MenuItem icon={Star} disabled={c.status !== 'ready'} onclick={() => run('default')}>
								Put new orgs here
							</MenuItem>
						{/if}
						{#if !c.isHome}
							<MenuItem icon={KeyRound} onclick={openReplace}>Replace kubeconfig</MenuItem>
							<MenuItem
								icon={Power}
								disabled={c.isDefault && c.status !== 'disabled'}
								onclick={() => run(c.status === 'disabled' ? 'enable' : 'disable')}
							>
								{c.status === 'disabled' ? 'Enable' : 'Disable'}
							</MenuItem>
							<MenuSeparator />
							<MenuItem danger icon={Trash2} onclick={() => (deleteOpen = true)}>Delete</MenuItem>
						{/if}
					</Menu>
				{/snippet}

				<div class="overview">
					<div class="state">
						<StatusBadge meta={clusterStatus(c.status)} />
						{#if c.isDefault}<Badge tone="accent">New orgs</Badge>{/if}
						{#if c.lastSeenAt}
							<span class="seen">Seen <RelativeTime date={c.lastSeenAt} /></span>
						{/if}
					</div>
					<MetaList items={facts} />
					{#if problem}
						<Alert tone={problem.tone} title={problem.title}>
							{#if problem.lines.length}<MessageLines lines={problem.lines} />{/if}
							{#snippet actions()}
								{#if c.status === 'mismatch' && !c.isHome}
									<Button size="sm" onclick={openReplace}>Replace kubeconfig</Button>
								{:else}
									<Button size="sm" loading={busy === 'test'} onclick={() => run('test')}>
										Check again
									</Button>
								{/if}
							{/snippet}
						</Alert>
					{/if}
					{#if c.status === 'connecting' && !c.isHome}
						<Disclosure title="Install the member chart">
							<Snippet command={memberChartInstall(c.id)} wrap />
						</Disclosure>
					{/if}
				</div>
			</SectionCard>

			{#each SETTING_GROUPS as group (group.id)}
				{@const dirty = groupDirty(group, draft, saved)}
				<SectionCard title={group.title}>
					<div class="group">
						<SettingsList label={group.title}>
							{#each group.fields as field (field.key)}
								{@render control(field, c)}
							{/each}
						</SettingsList>
						{#if dirty}
							<FormActions>
								<Button
									variant="ghost"
									disabled={savingGroup === group.id}
									onclick={() => discard(group)}
								>
									Discard
								</Button>
								<Button
									variant="primary"
									loading={savingGroup === group.id}
									disabled={!groupValid(group, draft) ||
										group.fields.some((f) => !!listErrors[f.key])}
									onclick={() => save(group)}
								>
									Save
								</Button>
							</FormActions>
						{/if}
					</div>
				</SectionCard>
			{/each}
		</Stack>
	{/if}
</Swap>

<RenameModal
	bind:open={renameOpen}
	title="Rename cluster"
	value={cluster?.name ?? ''}
	saving={renaming}
	error={renameError}
	onSave={rename}
/>

<Modal bind:open={kubeconfigOpen} title="Replace kubeconfig" size="lg">
	<div class="form">
		<KubeconfigField id="replace-kubeconfig" bind:value={kubeconfig} error={!!replaceFailure} />
		{#if replaceFailure}
			<Alert tone="error" title="Couldn't use this kubeconfig">
				<MessageLines lines={replaceFailure} />
			</Alert>
		{/if}
	</div>
	{#snippet footer()}
		<Button variant="ghost" onclick={() => (kubeconfigOpen = false)}>Cancel</Button>
		<Button
			variant="primary"
			loading={replacing}
			disabled={!kubeconfig.trim()}
			onclick={replaceKubeconfig}
		>
			Replace
		</Button>
	{/snippet}
</Modal>

<ConfirmModal
	bind:open={deleteOpen}
	title="Delete {cluster?.name ?? 'this cluster'}?"
	description="Orchard forgets this cluster and its credentials. Nothing on the cluster itself is removed."
	confirmLabel="Delete"
	confirmText={cluster?.id ?? null}
	onconfirm={remove}
	oncancel={() => undefined}
/>

<style>
	.overview {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
	}
	.state {
		display: flex;
		align-items: center;
		gap: var(--space-2);
	}
	.seen {
		margin-left: auto;
		color: var(--text-muted);
		font-size: var(--text-callout);
	}
	.group {
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
	}
	.form {
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
	}
</style>
