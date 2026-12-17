import type { ClusterReader } from './cluster-reader';
import { EXPECTED_POLICIES, type AdmissionFacts, type DaemonSetFact } from './doctor.checks';

export const ENFORCER_GROUPS: Record<string, string> = {
  'cilium.io': 'Cilium',
  'crd.projectcalico.org': 'Calico',
  'crd.antrea.io': 'Antrea'
};

export const ENFORCER_DAEMONSET = 'kube-router';

export interface IsolationFacts {
  admission: AdmissionFacts;
  apiGroups: string[];
  daemonSets: DaemonSetFact[];
  tenantSecretsRole: { name: string; exists: boolean };
  runtimeClass: { name: string; exists: boolean } | null;
}

export interface IsolationPrereqs {
  ok: boolean;
  missing: string[];
}

export function tenantSecretsRoleName(env: Record<string, string | undefined> = process.env) {
  return (env.TENANT_SECRETS_CLUSTER_ROLE || '').trim() || 'orchard-tenant-secrets';
}

export function tenantRuntimeClassName(
  env: Record<string, string | undefined> = process.env
): string | null {
  return (env.TENANT_RUNTIME_CLASS || '').trim() || null;
}

export function isolationOptionsFor(
  registry: { setting(clusterId: string, key: 'tenantRuntimeClass'): string | undefined },
  clusterId: string
): { runtimeClass: string | null } {
  return { runtimeClass: (registry.setting(clusterId, 'tenantRuntimeClass') || '').trim() || null };
}

export function isolationGaps(facts: IsolationFacts): string[] {
  const gaps: string[] = [];
  const policies = new Set(facts.admission.policies);
  const bound = new Set(facts.admission.bindings.map((b) => b.policyName));
  const missingPolicies = EXPECTED_POLICIES.filter((p) => !policies.has(p));
  const unbound = EXPECTED_POLICIES.filter((p) => policies.has(p) && !bound.has(p));
  if (missingPolicies.length) gaps.push(`admission policies ${missingPolicies.join(', ')}`);
  if (unbound.length) gaps.push(`admission policy bindings for ${unbound.join(', ')}`);
  const groupEnforcer = facts.apiGroups.some((g) => g in ENFORCER_GROUPS);
  const routerEnforcer = facts.daemonSets.some((d) => d.name === ENFORCER_DAEMONSET && d.ready > 0);
  if (!groupEnforcer && !routerEnforcer) {
    gaps.push(
      "a NetworkPolicy enforcer (Cilium, or the chart's kube-router enforcer with networkPolicy.enforcer.enabled=true)"
    );
  }
  if (!facts.tenantSecretsRole.exists) {
    gaps.push(`the ${facts.tenantSecretsRole.name} ClusterRole`);
  }
  if (facts.runtimeClass && !facts.runtimeClass.exists) {
    gaps.push(`the ${facts.runtimeClass.name} RuntimeClass`);
  }
  return gaps;
}

export async function readIsolationFacts(
  reader: ClusterReader,
  opts: { tenantSecretsRole?: string; runtimeClass?: string | null } = {}
): Promise<IsolationFacts> {
  const roleName = opts.tenantSecretsRole ?? tenantSecretsRoleName();
  const runtimeName =
    opts.runtimeClass === undefined ? tenantRuntimeClassName() : opts.runtimeClass;
  const [admission, apiGroups, daemonSets, roleExists, runtimeExists] = await Promise.all([
    reader.admission(),
    reader.apiGroups(),
    reader.daemonSets(),
    reader.clusterRoleExists(roleName),
    runtimeName ? reader.runtimeClassExists(runtimeName) : Promise.resolve(true)
  ]);
  return {
    admission,
    apiGroups,
    daemonSets,
    tenantSecretsRole: { name: roleName, exists: roleExists },
    runtimeClass: runtimeName ? { name: runtimeName, exists: runtimeExists } : null
  };
}

export async function checkIsolationPrereqs(
  reader: ClusterReader,
  opts: { tenantSecretsRole?: string; runtimeClass?: string | null } = {}
): Promise<IsolationPrereqs> {
  const missing = isolationGaps(await readIsolationFacts(reader, opts));
  return { ok: missing.length === 0, missing };
}
