import { test } from 'node:test';
import assert from 'node:assert/strict';
import { countryProblem, ipProblem } from './edge-input.ts';

test('accepts IPv4 and IPv6 addresses and ranges', () => {
	for (const ok of [
		'203.0.113.7',
		'10.0.0.0/8',
		'0.0.0.0/0',
		'2001:db8::1',
		'2001:db8::/32',
		'::1',
		'::ffff:192.0.2.1',
		'1:2:3:4:5:6:7:8'
	]) {
		assert.equal(ipProblem(ok), null, ok);
	}
});

test('rejects anything that is not an address or range', () => {
	for (const bad of [
		'256.1.1.1',
		'10.0.0',
		'10.0.0.0/33',
		'2001:db8::/129',
		'example.com',
		'1::2::3',
		'1:2:3:4:5:6:7:8:9',
		'10.0.0.0/8/1',
		'10.0.0.0/'
	]) {
		assert.notEqual(ipProblem(bad), null, bad);
	}
});

test('country codes are two capital letters', () => {
	assert.equal(countryProblem('RU'), null);
	assert.notEqual(countryProblem('RUS'), null);
	assert.notEqual(countryProblem('r1'), null);
});
