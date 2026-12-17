import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { EdgePresets } from './edge-api.ts';
import {
	LEVEL_ORDER,
	accessProblem,
	accessRules,
	addRulePatch,
	levelOf,
	levelPatch,
	removeRulePatch
} from './rules-levels.ts';

const base: EdgePresets = {
	attackMode: false,
	botChallenge: false,
	managedWaf: false,
	blockCountries: [],
	rateLimit: 'off',
	ipAllow: [],
	ipDeny: []
};

test('every level round-trips through its presets', () => {
	for (const level of LEVEL_ORDER) {
		assert.equal(levelOf({ ...base, ...levelPatch(level) }), level);
	}
});

test('levels write the full protection set', () => {
	assert.deepEqual(levelPatch('standard'), {
		attackMode: false,
		botChallenge: true,
		managedWaf: false,
		rateLimit: 'standard'
	});
	assert.deepEqual(levelPatch('attack'), {
		attackMode: true,
		botChallenge: true,
		managedWaf: true,
		rateLimit: 'strict'
	});
});

test('a mix that matches no level is custom', () => {
	assert.equal(levelOf({ ...base, botChallenge: true }), null);
	assert.equal(levelOf({ ...base, ...levelPatch('strict'), rateLimit: 'standard' }), null);
});

test('access rules list allows first and patch only their own field', () => {
	const p = { ...base, blockCountries: ['RU'], ipDeny: ['10.0.0.0/8'], ipAllow: ['203.0.113.7'] };
	assert.deepEqual(
		accessRules(p).map((r) => r.kind),
		['allow', 'country', 'deny']
	);
	assert.deepEqual(addRulePatch(p, { kind: 'country', value: 'KP' }), {
		blockCountries: ['RU', 'KP']
	});
	assert.deepEqual(removeRulePatch(p, { kind: 'deny', value: '10.0.0.0/8' }), { ipDeny: [] });
});

test('access problems catch duplicates, overlap and bad input', () => {
	const p = { ...base, blockCountries: ['RU'], ipAllow: ['203.0.113.7'] };
	assert.equal(accessProblem(p, { kind: 'country', value: 'RU' }), 'Already blocked');
	assert.equal(accessProblem(p, { kind: 'country', value: '' }), 'Pick a country');
	assert.equal(
		accessProblem(p, { kind: 'deny', value: '203.0.113.7' }),
		"Can't be allowed and blocked"
	);
	assert.equal(accessProblem(p, { kind: 'allow', value: '203.0.113.7' }), 'Already allowed');
	assert.equal(
		accessProblem(p, { kind: 'deny', value: 'nope' }),
		"nope isn't an IP address or range"
	);
	assert.equal(accessProblem(p, { kind: 'deny', value: '198.51.100.0/24' }), null);
});
