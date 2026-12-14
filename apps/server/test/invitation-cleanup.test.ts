import 'reflect-metadata';
import test from 'node:test';
import assert from 'node:assert/strict';
import { InvitationCleanupService } from '../src/organizations/invitation-cleanup.service';

function setup(rows: Array<{ id: string; expiresAt: Date }>, holder = true) {
  const state = { rows: [...rows] };
  const prisma: any = {
    organizationInvitation: {
      findMany: async ({ where, take }: any) =>
        state.rows.filter((r) => r.expiresAt < where.expiresAt.lt).slice(0, take),
      deleteMany: async ({ where }: any) => {
        const before = state.rows.length;
        state.rows = state.rows.filter(
          (r) => !(where.id.in.includes(r.id) && r.expiresAt < where.expiresAt.lt)
        );
        return { count: before - state.rows.length };
      }
    }
  };
  const lease: any = { canCoordinate: true, isHolder: () => holder };
  return { service: new InvitationCleanupService(prisma, lease), state };
}

const past = new Date(Date.now() - 60_000);
const future = new Date(Date.now() + 60_000);

test('expired invitations are swept and live ones stay', async () => {
  const { service, state } = setup([
    { id: 'old', expiresAt: past },
    { id: 'live', expiresAt: future }
  ]);
  assert.equal(await service.cleanupExpired(), 1);
  assert.deepEqual(
    state.rows.map((r) => r.id),
    ['live']
  );
});

test('only the lease holder sweeps', async () => {
  const { service, state } = setup([{ id: 'old', expiresAt: past }], false);
  await service.tick();
  assert.equal(state.rows.length, 1);

  const leader = setup([{ id: 'old', expiresAt: past }]);
  await leader.service.tick();
  assert.equal(leader.state.rows.length, 0);
});
