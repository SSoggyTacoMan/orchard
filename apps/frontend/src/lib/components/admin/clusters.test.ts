import test from 'node:test';
import assert from 'node:assert/strict';
import {
	SETTING_GROUPS,
	cidrError,
	clusterIdError,
	clusterIdFrom,
	draftFromSettings,
	emptyDraft,
	errorLines,
	fieldError,
	groupDirty,
	mergeGroup,
	settingPlaceholder,
	settingsFromDraft,
	SETTING_FIELDS
} from './clusters.ts';

const field = (key: string) => SETTING_FIELDS.find((f) => f.key === key)!;
const group = (id: string) => SETTING_GROUPS.find((g) => g.id === id)!;

test('settings round trip through the draft', () => {
	const settings = {
		ingressClass: 'traefik',
		publicDeploymentDomain: 'fra.orchard.app',
		publicHttpsPort: 8443,
		tenantRuntimeClass: 'gvisor',
		ciliumEnabled: false,
		extraDenyCidrs: '203.0.113.0/24,198.51.100.0/24'
	};
	assert.deepEqual(settingsFromDraft(draftFromSettings(settings)), settings);
});

test('empty fields are left out so they inherit', () => {
	const draft = emptyDraft();
	draft.ingressClass = '   ';
	draft.storageClass = 'fast-ssd';
	assert.deepEqual(settingsFromDraft(draft), { storageClass: 'fast-ssd' });
});

test('toggle drafts map to booleans and blank inherits', () => {
	const draft = emptyDraft();
	draft.ciliumEnabled = 'on';
	assert.equal(settingsFromDraft(draft).ciliumEnabled, true);
	draft.ciliumEnabled = '';
	assert.equal('ciliumEnabled' in settingsFromDraft(draft), false);
});

test('ingress controller namespaces sit in the networking card as a list', () => {
	assert.ok(group('networking').fields.some((f) => f.key === 'ingressNamespaces'));
	const draft = emptyDraft();
	draft.ingressNamespaces = ' kube-system , network ,';
	assert.equal(settingsFromDraft(draft).ingressNamespaces, 'kube-system,network');
});

test('lists are trimmed and drop blank entries', () => {
	const draft = emptyDraft();
	draft.wildcardDomains = ' a.example=tls-a , ,b.example=tls-b ';
	assert.equal(settingsFromDraft(draft).wildcardDomains, 'a.example=tls-a,b.example=tls-b');
});

test('ports are validated', () => {
	assert.equal(fieldError(field('publicHttpPort'), ''), null);
	assert.equal(fieldError(field('publicHttpPort'), '8080'), null);
	assert.ok(fieldError(field('publicHttpPort'), '70000'));
	assert.ok(fieldError(field('publicHttpPort'), '80a'));
});

test('cidr validation', () => {
	assert.equal(cidrError('10.0.0.0/8'), null);
	assert.equal(cidrError('2001:db8::/32'), null);
	assert.ok(cidrError('10.0.0.0'));
	assert.ok(cidrError('10.0.0.0/40'));
});

test('placeholders say what home inherits', () => {
	assert.equal(settingPlaceholder(field('appDomain'), true), 'Inherits APP_DOMAIN');
	assert.equal(settingPlaceholder(field('ingressClass'), true), 'Inherits K8S_INGRESS_CLASS');
	assert.equal(
		settingPlaceholder(field('publicDeploymentDomain'), true),
		'Inherits PUBLIC_DEPLOYMENT_DOMAIN'
	);
	assert.equal(
		settingPlaceholder(field('tenantRuntimeClass'), true),
		'Inherits TENANT_RUNTIME_CLASS'
	);
	assert.equal(settingPlaceholder(field('ciliumEnabled'), true), 'Inherits CILIUM_ENABLED');
	assert.equal(
		settingPlaceholder(field('ingressNamespaces'), true),
		'Inherits TENANT_INGRESS_NAMESPACES'
	);
});

test('member placeholders show the member default, never an inherited env var', () => {
	const expected: Record<string, string> = {
		ingressClass: 'Cluster default',
		ingressNamespaces: 'network',
		storageClass: 'Cluster default',
		tenantRuntimeClass: 'Cluster default',
		certIssuer: 'None (HTTP only)',
		publicHttpPort: '80',
		publicHttpsPort: '443',
		cnpgOperatorNamespace: 'postgresql',
		ciliumEnabled: 'Auto-detect',
		appDomain: 'fra.orchard.my',
		publicDeploymentDomain: 'fra.orchard.app'
	};
	for (const [key, placeholder] of Object.entries(expected)) {
		assert.equal(settingPlaceholder(field(key), false), placeholder, key);
	}
	for (const f of SETTING_FIELDS) {
		assert.doesNotMatch(settingPlaceholder(f, false), /Inherits/, f.key);
	}
});

test('saving one group keeps the other groups at their saved values', () => {
	const saved = draftFromSettings({ ingressClass: 'nginx', storageClass: 'standard' });
	const draft = { ...saved, ingressClass: 'traefik', storageClass: 'fast-ssd' };
	assert.equal(groupDirty(group('storage'), draft, saved), true);
	const merged = settingsFromDraft(mergeGroup(group('storage'), draft, saved));
	assert.deepEqual(merged, { ingressClass: 'nginx', storageClass: 'fast-ssd' });
});

test('cluster ids come from names', () => {
	assert.equal(clusterIdFrom('Frankfurt'), 'frankfurt');
	assert.equal(clusterIdFrom('Zürich 2'), 'zurich-2');
	assert.equal(clusterIdFrom('1st rack'), 'st-rack');
	assert.equal(clusterIdFrom('A very long cluster name that goes on'), 'a-very-long-cluster-name');
	assert.equal(clusterIdError('fra'), null);
	assert.ok(clusterIdError('Fra'));
	assert.ok(clusterIdError('fra-'));
	assert.ok(clusterIdError('home', ['home']));
});

test('server messages become lines', () => {
	assert.deepEqual(errorLines({ message: 'a\nb' }, 'x'), ['a', 'b']);
	assert.deepEqual(errorLines({ message: ['a', 'b'] }, 'x'), ['a', 'b']);
	assert.deepEqual(errorLines(null, 'x'), ['x']);
});

test('a member sets its own registry project instead of inheriting home', () => {
	assert.equal(settingPlaceholder(field('registryProject'), true), 'Inherits REGISTRY_PROJECT');
	assert.equal(settingPlaceholder(field('registryProject'), false), 'orchard-fra');
	assert.equal(fieldError(field('registryProject'), 'orchard-fra'), null);
	assert.equal(fieldError(field('registryProject'), ''), null);
	assert.ok(fieldError(field('registryProject'), '-fra'));
	assert.ok(fieldError(field('registryProject'), 'orchard/fra'));
	const saved = draftFromSettings({ registryProject: 'orchard-fra' });
	assert.deepEqual(settingsFromDraft(saved), { registryProject: 'orchard-fra' });
	assert.equal(groupDirty(group('registry'), { ...saved, registryProject: 'x' }, saved), true);
});
