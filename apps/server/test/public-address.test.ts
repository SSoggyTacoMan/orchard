import 'reflect-metadata';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clusterPublicIp, publicIpForNamespace } from '../src/kubernetes/public-address';

function registry(settings: Record<string, Record<string, string>>, envs: Record<string, string>) {
  return {
    settings: (id: string) => settings[id] ?? {},
    setting: (id: string, key: string) => settings[id]?.[key],
    clusterOf: async (ns: string) => envs[ns] ?? 'home'
  } as any;
}

test('a member cluster never falls back to the home address', async () => {
  const r = registry({ fra: {} }, { 'acme-web-aaaaaa': 'fra' });
  assert.equal(
    clusterPublicIp(r, 'fra', () => '1.1.1.1'),
    ''
  );
  assert.equal(
    clusterPublicIp(r, 'home', () => '1.1.1.1'),
    '1.1.1.1'
  );
  assert.equal(await publicIpForNamespace(r, 'acme-web-aaaaaa', null, () => '1.1.1.1'), '');
});

test('the org address wins, then the cluster address', async () => {
  const r = registry(
    { fra: { publicExposureIp: '2.2.2.2' }, home: { publicExposureIp: '3.3.3.3' } },
    { 'acme-web-aaaaaa': 'fra' }
  );
  assert.equal(await publicIpForNamespace(r, 'acme-web-aaaaaa', ' 9.9.9.9 ', () => ''), '9.9.9.9');
  assert.equal(await publicIpForNamespace(r, 'acme-web-aaaaaa', null, () => ''), '2.2.2.2');
  assert.equal(await publicIpForNamespace(r, 'other-ns', null, () => '1.1.1.1'), '3.3.3.3');
});
