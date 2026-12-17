import 'reflect-metadata';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeAccess, requiredAccess } from '../src/clusters/cluster-probe.service';

test('connect checks per-namespace secret access through the tenant secrets role, never cluster-wide secrets', () => {
  const checks = requiredAccess('orchard-tenant-secrets');
  assert.ok(!checks.some((c) => c.resource === 'secrets'));
  const bind = checks.find((c) => c.verb === 'bind');
  assert.deepEqual(bind, {
    verb: 'bind',
    resource: 'clusterroles',
    group: 'rbac.authorization.k8s.io',
    name: 'orchard-tenant-secrets'
  });
  assert.ok(checks.some((c) => c.verb === 'create' && c.resource === 'rolebindings'));
  assert.equal(
    describeAccess(bind!),
    'bind clusterroles.rbac.authorization.k8s.io orchard-tenant-secrets'
  );
});
