import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { IdentityMappingService } from '../src/sso/identity-mapping.service';
import { InstanceIdentityService, slugFor } from '../src/sso/instance-identity.service';
import { InstanceSettingsService } from '../src/instance-settings/instance-settings.service';
import { SsoLoginService } from '../src/sso/sso-login.service';
import { collection as memoryCollection, type Row } from './support/memory-db';

const INSTANCE_IDP = '55555555-5555-4555-8555-555555555555';
const OTHER_IDP = '66666666-6666-4666-8666-666666666666';
const ORG_IDP = '77777777-7777-4777-8777-777777777777';
const HOME_ORG = '88888888-8888-4888-8888-888888888888';
const admin = { userId: 'root', email: 'root@example.com' };

function makeWorld() {
  const tables: Record<string, Row[]> = {
    user: [],
    organization: [],
    organizationMember: [],
    idpGroupRule: [],
    idpProjectRule: [],
    projectMember: [],
    idpAutoCreateRule: [],
    federatedIdentity: [],
    scimGroupMember: [],
    scimGroup: [],
    instanceSetting: [],
    cluster: [
      { id: 'home', isDefault: false },
      { id: 'fra', isDefault: true }
    ],
    identityProvider: [
      {
        id: INSTANCE_IDP,
        organizationId: null,
        name: 'Company',
        protocol: 'oidc',
        groupClaim: 'groups'
      },
      {
        id: OTHER_IDP,
        organizationId: null,
        name: 'Other',
        protocol: 'oidc',
        groupClaim: 'groups'
      },
      {
        id: ORG_IDP,
        organizationId: HOME_ORG,
        name: 'Tenant',
        protocol: 'saml',
        groupClaim: 'groups'
      }
    ]
  };
  const audits: Row[] = [];
  const sessionWipes: Row[] = [];
  let failClaim = false;

  const col = (name: string, defaults?: () => Row) => memoryCollection(tables, name, defaults);
  const prisma: any = {
    user: col('user'),
    organization: col('organization', () => ({ id: randomUUID() })),
    organizationMember: col('organizationMember', () => ({
      id: randomUUID(),
      managedByProviderId: null
    })),
    idpGroupRule: col('idpGroupRule', () => ({ id: randomUUID() })),
    idpProjectRule: col('idpProjectRule', () => ({ id: randomUUID() })),
    projectMember: col('projectMember', () => ({ id: randomUUID() })),
    idpAutoCreateRule: col('idpAutoCreateRule', () => ({ id: randomUUID(), organizationId: null })),
    federatedIdentity: col('federatedIdentity', () => ({
      id: randomUUID(),
      grantedSuperadmin: false
    })),
    scimGroupMember: col('scimGroupMember'),
    scimGroup: col('scimGroup'),
    identityProvider: col('identityProvider'),
    cluster: col('cluster'),
    instanceSetting: {
      findUnique: async ({ where }: any) =>
        tables.instanceSetting.find((r) => r.key === where.key) ?? null,
      upsert: async ({ where, create, update }: any) => {
        const row = tables.instanceSetting.find((r) => r.key === where.key);
        if (row) Object.assign(row, update);
        else tables.instanceSetting.push({ ...create });
      },
      deleteMany: async ({ where }: any) => {
        const i = tables.instanceSetting.findIndex((r) => r.key === where.key);
        if (i >= 0) tables.instanceSetting.splice(i, 1);
      }
    }
  };
  const realUpdateMany = prisma.idpAutoCreateRule.updateMany;
  prisma.idpAutoCreateRule.updateMany = async (args: any) =>
    failClaim ? { count: 0 } : realUpdateMany(args);
  prisma.$transaction = async (arg: any) => {
    if (typeof arg === 'function') {
      const snapshot = Object.fromEntries(
        Object.entries(tables).map(([k, v]) => [k, v.map((r) => ({ ...r }))])
      );
      try {
        return await arg(prisma);
      } catch (err) {
        for (const [k, v] of Object.entries(snapshot)) {
          tables[k].splice(0, tables[k].length, ...v);
        }
        throw err;
      }
    }
    return Promise.all(arg);
  };

  const audit = {
    log: async (e: Row) => {
      audits.push(e);
    }
  };
  const sessions = {
    revokeSignInSessions: async (p: Row) => {
      sessionWipes.push(p);
      return 0;
    }
  };
  const membershipCache = { revoked: () => {}, invalidateInternalUserId: () => {} };
  const settings = new InstanceSettingsService(prisma);
  const identity = new InstanceIdentityService(prisma, audit as any, settings, sessions as any);
  const mapping = new IdentityMappingService(
    prisma,
    audit as any,
    sessions as any,
    membershipCache as any,
    { detachMember: async () => {} } as any,
    identity
  );

  const addUser = (email: string, isSuperAdmin = false) => {
    const user = { id: randomUUID(), email, isSuperAdmin };
    tables.user.push(user);
    return user;
  };
  const bind = (userId: string, providerId = INSTANCE_IDP) =>
    tables.federatedIdentity.push({
      id: randomUUID(),
      providerId,
      userId,
      subject: `sub-${userId}`,
      grantedSuperadmin: false
    });
  const provider = (id: string) => tables.identityProvider.find((p) => p.id === id) as any;

  return {
    tables,
    prisma,
    audits,
    sessionWipes,
    settings,
    identity,
    mapping,
    addUser,
    bind,
    provider,
    breakClaim: () => {
      failClaim = true;
    }
  };
}

type World = ReturnType<typeof makeWorld>;

async function autoCreateOn(w: World) {
  await w.identity.setAutoCreateOrgs(true, admin);
}

async function loginWith(w: World, providerId: string, groups: string[], userId?: string) {
  const provider = w.provider(providerId);
  const ctx = await w.mapping.prepare(provider, { groups }, userId);
  await w.mapping.materialize(provider, ctx);
  return { provider, ctx };
}

test('auto-creating organizations is off until an instance admin turns it on', async () => {
  const w = makeWorld();
  assert.equal((await w.identity.getPolicy()).autoCreateOrgs.enabled, false);
  await w.identity.replaceAutoCreateRules(
    w.provider(INSTANCE_IDP),
    { rules: [{ value: 'acme-eng', role: 'admin' }] },
    admin
  );

  const { ctx } = await loginWith(w, INSTANCE_IDP, ['acme-eng']);
  assert.equal(ctx.pending.length, 0);
  assert.equal(w.tables.organization.length, 0);
  assert.equal(w.tables.idpGroupRule.length, 0);
});

test('with the switch on, a matching group creates the organization once', async () => {
  const w = makeWorld();
  await autoCreateOn(w);
  await w.identity.replaceAutoCreateRules(
    w.provider(INSTANCE_IDP),
    { rules: [{ value: 'Acme Eng', role: 'admin' }] },
    admin
  );
  const ada = w.addUser('ada@example.com');
  w.bind(ada.id);

  const first = await loginWith(w, INSTANCE_IDP, ['Acme Eng'], ada.id);
  assert.equal(first.ctx.allowed, true);
  assert.equal(w.tables.organization.length, 1);
  const org = w.tables.organization[0];
  assert.equal(org.name, 'Acme Eng');
  assert.equal(org.slug, 'acme-eng');
  assert.equal(org.clusterId, 'fra', 'a new org lands on the default cluster');
  assert.equal(w.tables.idpAutoCreateRule[0].organizationId, org.id);
  assert.equal(w.tables.idpGroupRule.length, 1);
  assert.equal(w.tables.idpGroupRule[0].organizationId, org.id);
  assert.equal(w.tables.idpGroupRule[0].role, 'admin');
  assert.equal(first.ctx.decisions.get(org.id)?.role, 'admin');

  await w.mapping.apply(first.provider, ada as any, first.ctx);
  const member = w.tables.organizationMember.find((m) => m.userId === ada.id)!;
  assert.equal(member.organizationId, org.id);
  assert.equal(member.role, 'admin');
  assert.equal(member.managedByProviderId, INSTANCE_IDP);
  assert.ok(
    w.audits.some((a) => a.action === 'org.created' && a.metadata.via === 'idp_auto_create')
  );
  assert.ok(w.audits.some((a) => a.action === 'sso.org.auto_created'));

  const second = await loginWith(w, INSTANCE_IDP, ['Acme Eng'], ada.id);
  assert.equal(second.ctx.pending.length, 0);
  assert.equal(w.tables.organization.length, 1, 'a second login creates nothing');
  assert.equal(second.ctx.decisions.get(org.id)?.role, 'admin');
});

test('a user in no mapped group is denied and creates nothing', async () => {
  const w = makeWorld();
  await autoCreateOn(w);
  await w.identity.replaceAutoCreateRules(
    w.provider(INSTANCE_IDP),
    { rules: [{ value: 'acme-eng', role: 'member' }] },
    admin
  );
  const { ctx } = await loginWith(w, INSTANCE_IDP, ['someone-else']);
  assert.equal(ctx.hasRules, true);
  assert.equal(ctx.allowed, false);
  assert.equal(w.tables.organization.length, 0);
});

test('the environment pin outranks the stored switch', async () => {
  const w = makeWorld();
  const before = process.env.IDP_AUTO_CREATE_ORGS;
  process.env.IDP_AUTO_CREATE_ORGS = 'false';
  try {
    await assert.rejects(() => w.identity.setAutoCreateOrgs(true, admin), /IDP_AUTO_CREATE_ORGS/);
    assert.equal((await w.identity.getPolicy()).autoCreateOrgs.enabled, false);
  } finally {
    if (before === undefined) delete process.env.IDP_AUTO_CREATE_ORGS;
    else process.env.IDP_AUTO_CREATE_ORGS = before;
  }
});

test('an organization identity provider can never create organizations', async () => {
  const w = makeWorld();
  await autoCreateOn(w);
  await assert.rejects(
    () =>
      w.identity.replaceAutoCreateRules(
        w.provider(ORG_IDP),
        { rules: [{ value: 'acme-eng', role: 'admin' }] },
        admin
      ),
    /Only instance identity providers/
  );

  w.tables.idpAutoCreateRule.push({
    id: randomUUID(),
    providerId: ORG_IDP,
    value: 'acme-eng',
    role: 'admin',
    organizationId: null
  });
  const { ctx } = await loginWith(w, ORG_IDP, ['acme-eng']);
  assert.equal(ctx.pending.length, 0);
  assert.equal(w.tables.organization.length, 0);
});

test('auto-create rules refuse owner and bad names', async () => {
  const w = makeWorld();
  await assert.rejects(
    () =>
      w.identity.replaceAutoCreateRules(
        w.provider(INSTANCE_IDP),
        { rules: [{ value: 'acme', role: 'owner' }] },
        admin
      ),
    /never owner/
  );
  await assert.rejects(
    () =>
      w.identity.replaceAutoCreateRules(
        w.provider(INSTANCE_IDP),
        { rules: [{ value: 'аcme-eng', role: 'member' }] },
        admin
      ),
    /mixes/
  );
});

test('losing the claim race creates no organization', async () => {
  const w = makeWorld();
  await autoCreateOn(w);
  await w.identity.replaceAutoCreateRules(
    w.provider(INSTANCE_IDP),
    { rules: [{ value: 'acme-eng', role: 'member' }] },
    admin
  );
  const provider = w.provider(INSTANCE_IDP);
  const ctx = await w.mapping.prepare(provider, { groups: ['acme-eng'] });
  w.breakClaim();
  await w.mapping.materialize(provider, ctx);
  assert.equal(w.tables.organization.length, 0);
  assert.equal(w.tables.idpGroupRule.length, 0);
});

test('slugs avoid reserved names', () => {
  assert.equal(slugFor('Admin'), 'admin-org');
  assert.equal(slugFor('Acme Eng!'), 'acme-eng');
  assert.equal(slugFor('???'), 'org');
});

test('the superadmin rule is off by default and takes only an instance provider', async () => {
  const w = makeWorld();
  assert.equal((await w.identity.getPolicy()).superadminRule, null);
  await assert.rejects(
    () => w.identity.setSuperadminRule({ providerId: ORG_IDP, value: 'root' }, admin),
    /instance identity provider/
  );
  await assert.rejects(
    () => w.identity.setSuperadminRule({ providerId: INSTANCE_IDP, value: 'bad\u0000' }, admin),
    /Group names/
  );
});

test('a matching group makes an instance user superadmin and losing it revokes only that grant', async () => {
  const w = makeWorld();
  await w.identity.setSuperadminRule({ providerId: INSTANCE_IDP, value: 'platform-root' }, admin);
  const keeper = w.addUser('keeper@example.com', true);
  const ada = w.addUser('ada@example.com');
  w.bind(ada.id);

  const granted = await w.identity.syncSuperadmin(
    w.provider(INSTANCE_IDP),
    ada,
    new Set(['platform-root']),
    true
  );
  assert.equal(granted, true);
  assert.equal(w.tables.user.find((u) => u.id === ada.id)!.isSuperAdmin, true);
  assert.equal(w.tables.federatedIdentity[0].grantedSuperadmin, true);
  assert.ok(w.audits.some((a) => a.action === 'sso.superadmin.granted'));

  const adaNow = w.tables.user.find((u) => u.id === ada.id)! as any;
  const still = await w.identity.syncSuperadmin(w.provider(INSTANCE_IDP), adaNow, new Set(), true);
  assert.equal(still, false);
  assert.equal(adaNow.isSuperAdmin, false);
  assert.ok(w.sessionWipes.length >= 1);
  assert.ok(w.audits.some((a) => a.action === 'sso.superadmin.revoked'));
  assert.equal(w.tables.user.find((u) => u.id === keeper.id)!.isSuperAdmin, true);
});

test('a hand-made superadmin is never demoted by the rule', async () => {
  const w = makeWorld();
  await w.identity.setSuperadminRule({ providerId: INSTANCE_IDP, value: 'platform-root' }, admin);
  const root = w.addUser('root@example.com', true);
  w.addUser('second@example.com', true);
  w.bind(root.id);

  assert.equal(
    await w.identity.syncSuperadmin(w.provider(INSTANCE_IDP), root, new Set(), true),
    true
  );
  assert.equal(root.isSuperAdmin, true);
});

test('the last superadmin is kept even when the grant disappears', async () => {
  const w = makeWorld();
  await w.identity.setSuperadminRule({ providerId: INSTANCE_IDP, value: 'platform-root' }, admin);
  const ada = w.addUser('ada@example.com');
  w.bind(ada.id);
  await w.identity.syncSuperadmin(w.provider(INSTANCE_IDP), ada, new Set(['platform-root']), true);
  const now = w.tables.user.find((u) => u.id === ada.id)! as any;

  assert.equal(
    await w.identity.syncSuperadmin(w.provider(INSTANCE_IDP), now, new Set(), true),
    true
  );
  assert.equal(now.isSuperAdmin, true);
});

const OVERAGE: Array<[string, Record<string, unknown>]> = [
  ['oidc', { hasgroups: true }],
  ['oidc', { _claim_names: { groups: 'src1' }, _claim_sources: {} }],
  [
    'saml',
    {
      'http://schemas.microsoft.com/claims/groups.link':
        'https://graph.windows.net/tenant/users/user/getMemberObjects'
    }
  ]
];

async function overageSync(w: World, user: any, claims: Record<string, unknown>) {
  const provider = w.provider(INSTANCE_IDP);
  const ctx = await w.mapping.prepare(provider, claims, user.id);
  assert.deepEqual(ctx.groups, { kind: 'unknown', reason: 'overage' });
  return w.mapping.syncSuperadmin(provider, user, ctx, true);
}

test('group overage never grants superadmin', async () => {
  for (const [protocol, claims] of OVERAGE) {
    const w = makeWorld();
    w.provider(INSTANCE_IDP).protocol = protocol;
    await w.identity.setSuperadminRule({ providerId: INSTANCE_IDP, value: 'platform-root' }, admin);
    const ada = w.addUser('ada@example.com');
    w.bind(ada.id);
    assert.equal(await overageSync(w, ada, claims), false);
    assert.equal(ada.isSuperAdmin, false);
    assert.equal(w.tables.federatedIdentity[0].grantedSuperadmin, false);
    assert.ok(!w.audits.some((a) => a.action === 'sso.superadmin.granted'));
  }
});

test('group overage demotes an SSO-granted superadmin on OIDC and SAML', async () => {
  for (const [protocol, claims] of OVERAGE) {
    const w = makeWorld();
    w.provider(INSTANCE_IDP).protocol = protocol;
    await w.identity.setSuperadminRule({ providerId: INSTANCE_IDP, value: 'platform-root' }, admin);
    const keeper = w.addUser('keeper@example.com', true);
    const ada = w.addUser('ada@example.com');
    w.bind(ada.id);
    await w.identity.syncSuperadmin(
      w.provider(INSTANCE_IDP),
      ada,
      new Set(['platform-root']),
      true
    );
    const now = w.tables.user.find((u) => u.id === ada.id)! as any;
    assert.equal(now.isSuperAdmin, true);

    assert.equal(await overageSync(w, now, claims), false);
    assert.equal(now.isSuperAdmin, false);
    assert.equal(w.tables.federatedIdentity[0].grantedSuperadmin, false);
    assert.ok(w.sessionWipes.some((s) => s.userIds?.includes(ada.id)));
    assert.ok(w.audits.some((a) => a.action === 'sso.superadmin.revoked'));
    assert.equal(keeper.isSuperAdmin, true);
  }
});

test('group overage leaves a hand-made superadmin alone and never removes the last one', async () => {
  for (const [protocol, claims] of OVERAGE) {
    const w = makeWorld();
    w.provider(INSTANCE_IDP).protocol = protocol;
    await w.identity.setSuperadminRule({ providerId: INSTANCE_IDP, value: 'platform-root' }, admin);
    const root = w.addUser('root@example.com', true);
    w.addUser('second@example.com', true);
    w.bind(root.id);
    assert.equal(await overageSync(w, root, claims), true);
    assert.equal(root.isSuperAdmin, true);
    assert.equal(w.sessionWipes.length, 0);

    const v = makeWorld();
    v.provider(INSTANCE_IDP).protocol = protocol;
    await v.identity.setSuperadminRule({ providerId: INSTANCE_IDP, value: 'platform-root' }, admin);
    const ada = v.addUser('ada@example.com');
    v.bind(ada.id);
    await v.identity.syncSuperadmin(
      v.provider(INSTANCE_IDP),
      ada,
      new Set(['platform-root']),
      true
    );
    const last = v.tables.user.find((u) => u.id === ada.id)! as any;
    assert.equal(await overageSync(v, last, claims), true);
    assert.equal(last.isSuperAdmin, true);
    assert.ok(!v.audits.some((a) => a.action === 'sso.superadmin.revoked'));
  }
});

test('the last SSO superadmin stays SSO-granted and is demoted once another superadmin exists', async () => {
  const w = makeWorld();
  await w.identity.setSuperadminRule({ providerId: INSTANCE_IDP, value: 'platform-root' }, admin);
  const ada = w.addUser('ada@example.com');
  w.bind(ada.id);
  await w.identity.syncSuperadmin(w.provider(INSTANCE_IDP), ada, new Set(['platform-root']), true);
  const now = w.tables.user.find((u) => u.id === ada.id)! as any;

  assert.equal(
    await w.identity.syncSuperadmin(w.provider(INSTANCE_IDP), now, new Set(), true),
    true
  );
  assert.equal(now.isSuperAdmin, true);
  assert.equal(w.tables.federatedIdentity[0].grantedSuperadmin, true);

  w.addUser('second@example.com', true);
  assert.equal(
    await w.identity.syncSuperadmin(w.provider(INSTANCE_IDP), now, new Set(), true),
    false
  );
  assert.equal(now.isSuperAdmin, false);
  assert.equal(w.tables.federatedIdentity[0].grantedSuperadmin, false);
  assert.ok(w.audits.some((a) => a.action === 'sso.superadmin.revoked'));
});

test('no grant without a verified email or a bound identity', async () => {
  const w = makeWorld();
  await w.identity.setSuperadminRule({ providerId: INSTANCE_IDP, value: 'platform-root' }, admin);
  const unbound = w.addUser('unbound@example.com');
  const unverified = w.addUser('unverified@example.com');
  w.bind(unverified.id);
  const groups = new Set(['platform-root']);

  assert.equal(
    await w.identity.syncSuperadmin(w.provider(INSTANCE_IDP), unbound, groups, true),
    false
  );
  assert.equal(
    await w.identity.syncSuperadmin(w.provider(INSTANCE_IDP), unverified, groups, false),
    false
  );
});

test('an organization identity provider can never mint a superadmin', async () => {
  const w = makeWorld();
  await w.identity.setSuperadminRule({ providerId: INSTANCE_IDP, value: 'platform-root' }, admin);
  const mallory = w.addUser('mallory@tenant.example');
  w.bind(mallory.id, ORG_IDP);

  const result = await w.identity.syncSuperadmin(
    w.provider(ORG_IDP),
    mallory,
    new Set(['platform-root']),
    true
  );
  assert.equal(result, false);
  assert.equal(mallory.isSuperAdmin, false);

  w.tables.instanceSetting.push(
    { key: 'idp_superadmin_provider_id', value: ORG_IDP },
    { key: 'idp_superadmin_group', value: 'platform-root' }
  );
  assert.equal(
    await w.identity.syncSuperadmin(w.provider(ORG_IDP), mallory, new Set(['platform-root']), true),
    false
  );
});

test('another instance provider cannot use the rule bound to the first', async () => {
  const w = makeWorld();
  await w.identity.setSuperadminRule({ providerId: INSTANCE_IDP, value: 'platform-root' }, admin);
  const eve = w.addUser('eve@example.com');
  w.bind(eve.id, OTHER_IDP);
  assert.equal(
    await w.identity.syncSuperadmin(w.provider(OTHER_IDP), eve, new Set(['platform-root']), true),
    false
  );
});

test('clearing or moving the rule demotes everyone it granted', async () => {
  const w = makeWorld();
  await w.identity.setSuperadminRule({ providerId: INSTANCE_IDP, value: 'platform-root' }, admin);
  w.addUser('keeper@example.com', true);
  const ada = w.addUser('ada@example.com');
  w.bind(ada.id);
  await w.identity.syncSuperadmin(w.provider(INSTANCE_IDP), ada, new Set(['platform-root']), true);
  assert.equal(w.tables.user.find((u) => u.id === ada.id)!.isSuperAdmin, true);

  await w.identity.setSuperadminRule(null, admin);
  assert.equal(w.tables.user.find((u) => u.id === ada.id)!.isSuperAdmin, false);
  assert.equal((await w.identity.getPolicy()).superadminRule, null);
  const audit = w.audits.findLast((a) => a.action === 'admin.sso.superadmin_rule_updated');
  assert.equal(audit?.metadata.demoted, 1);
});

test('a superadmin group lets the user through when other rules would deny them', async () => {
  const w = makeWorld();
  await w.identity.setSuperadminRule({ providerId: INSTANCE_IDP, value: 'platform-root' }, admin);
  w.tables.organization.push({ id: HOME_ORG });
  w.tables.idpGroupRule.push({
    id: randomUUID(),
    providerId: INSTANCE_IDP,
    organizationId: HOME_ORG,
    value: 'acme',
    role: 'member'
  });
  const ctx = await w.mapping.prepare(w.provider(INSTANCE_IDP), { groups: ['platform-root'] });
  assert.equal(ctx.hasRules, true);
  assert.equal(ctx.allowed, true);

  const denied = await w.mapping.prepare(w.provider(INSTANCE_IDP), { groups: ['nope'] });
  assert.equal(denied.allowed, false);
});

const ENTRA_GROUPS = 'http://schemas.microsoft.com/ws/2008/06/identity/claims/groups';
const GROUPS_LINK = 'http://schemas.microsoft.com/claims/groups.link';

const PROTOCOLS = [
  {
    protocol: 'oidc',
    groupClaim: 'groups',
    claims: (groups: string[]) => ({ groups }),
    overage: { hasgroups: true }
  },
  {
    protocol: 'saml',
    groupClaim: ENTRA_GROUPS,
    claims: (groups: string[]) => ({ [ENTRA_GROUPS]: groups }),
    overage: { [GROUPS_LINK]: 'https://graph.windows.net/t/users/u/getMemberObjects' }
  }
];

async function signInWorld(protocol: (typeof PROTOCOLS)[number]) {
  const w = makeWorld();
  Object.assign(w.provider(INSTANCE_IDP), {
    protocol: protocol.protocol,
    groupClaim: protocol.groupClaim,
    allowedDomains: [],
    requireVerifiedEmail: false
  });
  await w.identity.setSuperadminRule({ providerId: INSTANCE_IDP, value: 'platform-root' }, admin);
  w.tables.organization.push({ id: HOME_ORG });
  w.tables.idpGroupRule.push({
    id: randomUUID(),
    providerId: INSTANCE_IDP,
    organizationId: HOME_ORG,
    value: 'acme',
    role: 'member'
  });
  const login = Object.create(SsoLoginService.prototype) as any;
  login.prisma = w.prisma;
  login.mapping = w.mapping;
  login.authz = {
    assertSsoNotEnforced: async () => {},
    assertSsoNotEnforcedForEmail: async () => {}
  };
  login.legacyAllowedDomains = () => null;
  login.hasSignupAccess = async () => true;
  login.issueSession = async (_p: any, user: any) => ({ token: 'session', userId: user.id });
  const addUser = (email: string, isSuperAdmin: boolean, granted: boolean) => {
    const user = { id: randomUUID(), email, isSuperAdmin, emailScope: 'account' };
    w.tables.user.push(user);
    w.bind(user.id);
    w.tables.federatedIdentity.at(-1)!.grantedSuperadmin = granted;
    return user;
  };
  const signIn = (user: Row, claims: Record<string, unknown>) =>
    login.completeLogin(w.provider(INSTANCE_IDP), {
      email: user.email,
      name: 'Someone',
      emailVerified: true,
      subject: `sub-${user.id}`,
      claims
    });
  const superadmin = (user: Row) => w.tables.user.find((u) => u.id === user.id)!.isSuperAdmin;
  return { w, addUser, signIn, superadmin };
}

test('a superadmin demoted at sign-in is denied when no rule lets them in', async () => {
  for (const p of PROTOCOLS) {
    for (const claims of [p.claims(['nope']), p.overage]) {
      const { w, addUser, signIn, superadmin } = await signInWorld(p);
      addUser('keeper@example.com', true, false);
      const ada = addUser('ada@example.com', true, true);
      await assert.rejects(
        () => signIn(ada, claims),
        (e: any) => e.message === 'sso_not_mapped'
      );
      assert.equal(superadmin(ada), false, `${p.protocol} demotes`);
      assert.ok(w.audits.some((a) => a.action === 'sso.superadmin.revoked'));
      assert.ok(w.audits.some((a) => a.action === 'sso.login.denied'));
    }
  }
});

test('a demoted superadmin who matches a rule still signs in as a member', async () => {
  for (const p of PROTOCOLS) {
    const { w, addUser, signIn, superadmin } = await signInWorld(p);
    addUser('keeper@example.com', true, false);
    const ada = addUser('ada@example.com', true, true);
    const out = await signIn(ada, p.claims(['acme']));
    assert.equal(out.token, 'session');
    assert.equal(superadmin(ada), false);
    assert.equal(
      w.tables.organizationMember.find((m) => m.userId === ada.id)?.role,
      'member',
      p.protocol
    );
  }
});

test('a superadmin who stays superadmin is never denied by the rules', async () => {
  for (const p of PROTOCOLS) {
    for (const claims of [p.claims(['nope']), p.overage]) {
      const hand = await signInWorld(p);
      hand.addUser('second@example.com', true, false);
      const root = hand.addUser('root@example.com', true, false);
      assert.equal((await hand.signIn(root, claims)).token, 'session');
      assert.equal(hand.superadmin(root), true);
      assert.ok(!hand.w.audits.some((a) => a.action === 'sso.login.denied'));

      const last = await signInWorld(p);
      const ada = last.addUser('ada@example.com', true, true);
      assert.equal((await last.signIn(ada, claims)).token, 'session');
      assert.equal(last.superadmin(ada), true);
      assert.ok(!last.w.audits.some((a) => a.action === 'sso.login.denied'));
    }
    const member = await signInWorld(p);
    member.addUser('keeper@example.com', true, false);
    const ada = member.addUser('ada@example.com', true, true);
    assert.equal((await member.signIn(ada, p.claims(['platform-root']))).token, 'session');
    assert.equal(member.superadmin(ada), true);
  }
});
