import type { ClusterReader } from './cluster-reader';
import {
  EXPECTED_POLICIES,
  type AdmissionFacts,
  type DaemonSetFact,
  type NodeFact
} from './doctor.checks';

export const ENFORCER_GROUPS: Record<string, string> = {
  'cilium.io': 'Cilium',
  'crd.projectcalico.org': 'Calico',
  'crd.antrea.io': 'Antrea'
};

export const ENFORCER_DAEMONSET = 'kube-router';

export const EMBEDDED_POLICY_KUBELET = /k3s|rke2/i;

export function embeddedPolicyNodes(nodes: Pick<NodeFact, 'kubelet'>[]): boolean {
  return nodes.some((n) => EMBEDDED_POLICY_KUBELET.test(n.kubelet));
}

export type EnforcementStatus = 'pass' | 'fail' | 'inconclusive' | 'pending';

export interface EnforcementProof {
  status: EnforcementStatus;
  message: string;
  runId?: string | null;
  finishedAt?: string | null;
}

export type EnforcementLookup = () => Promise<EnforcementProof | null>;

export interface IsolationFacts {
  admission: AdmissionFacts;
  apiGroups: string[];
  daemonSets: DaemonSetFact[];
  tenantSecretsRole: { name: string; exists: boolean };
  runtimeClass: { name: string; exists: boolean } | null;
  embeddedPolicy?: boolean;
  enforcement?: EnforcementProof | null;
}

export interface IsolationOptions {
  tenantSecretsRole?: string;
  runtimeClass?: string | null;
  enforcement?: EnforcementLookup;
}

const ENFORCER_GAP =
  "a NetworkPolicy enforcer (Cilium, or the chart's kube-router enforcer with networkPolicy.enforcer.enabled=true)";

const EMBEDDED_ENFORCER_GAP =
  'proof that NetworkPolicy is enforced. These are k3s or RKE2 nodes, whose embedded NetworkPolicy controller cannot be seen passively, so Orchard proves enforcement with an isolation self-test on this cluster';

export function passiveEnforcer(facts: Pick<IsolationFacts, 'apiGroups' | 'daemonSets'>): boolean {
  return (
    facts.apiGroups.some((g) => g in ENFORCER_GROUPS) ||
    facts.daemonSets.some((d) => d.name === ENFORCER_DAEMONSET && d.ready > 0)
  );
}

function enforcerGap(facts: IsolationFacts): string {
  if (!facts.embeddedPolicy) return ENFORCER_GAP;
  const proof = facts.enforcement;
  if (!proof) return `${EMBEDDED_ENFORCER_GAP}, which has not run yet.`;
  return `${EMBEDDED_ENFORCER_GAP}. ${proof.message}`;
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
  if (!passiveEnforcer(facts) && facts.enforcement?.status !== 'pass') {
    gaps.push(enforcerGap(facts));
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
  opts: IsolationOptions = {}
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
  const facts: IsolationFacts = {
    admission,
    apiGroups,
    daemonSets,
    tenantSecretsRole: { name: roleName, exists: roleExists },
    runtimeClass: runtimeName ? { name: runtimeName, exists: runtimeExists } : null
  };
  if (passiveEnforcer(facts)) return facts;
  facts.embeddedPolicy = embeddedPolicyNodes(await reader.nodes());
  if (facts.embeddedPolicy && opts.enforcement) facts.enforcement = await opts.enforcement();
  return facts;
}

export async function checkIsolationPrereqs(
  reader: ClusterReader,
  opts: IsolationOptions = {}
): Promise<IsolationPrereqs> {
  const missing = isolationGaps(await readIsolationFacts(reader, opts));
  return { ok: missing.length === 0, missing };
}
