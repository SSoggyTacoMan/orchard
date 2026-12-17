import { check, type DoctorCheck } from './doctor.types';
import { safeTarget, type Outcome, type ProbeTarget } from './selftest.plan';
import { LISTENER_PORT, type NamespaceShape, type PodState } from './selftest.types';

export type EnforcementVerdictStatus = 'pass' | 'fail' | 'inconclusive';

export interface EnforcementVerdict {
  status: EnforcementVerdictStatus;
  reason: string;
}

export interface EnforcementEvidence {
  shape: NamespaceShape | null;
  sameNamespace: Outcome;
  insideOther: Outcome;
  crossTenant: Outcome;
  withoutPolicy: Outcome | null;
  problem?: string | null;
}

export const SAME_NAMESPACE_ID = 't0';
export const CROSS_TENANT_ID = 't1';
export const WITHOUT_POLICY_ID = 't2';
export const INSIDE_OTHER_ID = 't900';

const DENIED: ReadonlySet<Outcome> = new Set<Outcome>(['timeout', 'unreachable', 'refused']);

function listener(
  id: string,
  host: string,
  label: string,
  group: ProbeTarget['group'],
  expect: ProbeTarget['expect']
): ProbeTarget[] {
  return safeTarget(host, LISTENER_PORT, 'tcp')
    ? [{ id, group, kind: 'tcp', label, host, port: LISTENER_PORT, expect }]
    : [];
}

export function enforcementTargets(sameIp: string, otherIp: string): ProbeTarget[] {
  return [
    ...listener(SAME_NAMESPACE_ID, sameIp, 'listener in the same namespace', 'control', 'open'),
    ...listener(
      CROSS_TENANT_ID,
      otherIp,
      'pod in another managed namespace',
      'cross-tenant',
      'blocked'
    )
  ];
}

export function withoutPolicyTarget(otherIp: string): ProbeTarget[] {
  return listener(
    WITHOUT_POLICY_ID,
    otherIp,
    'pod in another managed namespace once its default-deny-all is removed',
    'control',
    'open'
  );
}

export function enforcementVerdict(e: EnforcementEvidence): EnforcementVerdict {
  const inconclusive = (reason: string): EnforcementVerdict => ({ status: 'inconclusive', reason });
  if (e.problem) return inconclusive(e.problem);
  if (!e.shape?.managed || !e.shape.denyPolicy) {
    return inconclusive(
      'the temporary namespaces were not created with the orchard.my/managed label and default-deny-all, so the test proves nothing'
    );
  }
  if (e.sameNamespace !== 'open') {
    return inconclusive(
      `the probe could not reach a listener in its own namespace (${e.sameNamespace}), so a blocked result would prove nothing`
    );
  }
  if (e.insideOther !== 'open') {
    return inconclusive(
      `the listener in the second namespace did not answer a probe from its own namespace (${e.insideOther})`
    );
  }
  if (e.crossTenant === 'open') {
    return {
      status: 'fail',
      reason:
        'a pod in one tenant namespace connected to a pod in another although both carry default-deny-all, so NetworkPolicy is not enforced'
    };
  }
  if (!DENIED.has(e.crossTenant)) {
    return inconclusive(`the cross-namespace probe gave no usable answer (${e.crossTenant})`);
  }
  if (e.withoutPolicy === null) {
    return inconclusive('the same connection was not retried without the policy');
  }
  if (e.withoutPolicy !== 'open') {
    return inconclusive(
      `with default-deny-all removed the same connection still failed (${e.withoutPolicy}), so the block can't be credited to NetworkPolicy`
    );
  }
  return {
    status: 'pass',
    reason: `a pod in another tenant namespace was blocked (${e.crossTenant}), and the same connection succeeded once default-deny-all was removed`
  };
}

export function needsPolicylessControl(e: Omit<EnforcementEvidence, 'withoutPolicy'>): boolean {
  return enforcementVerdict({ ...e, withoutPolicy: 'open' }).status === 'pass';
}

function podProblem(label: string, state: PodState, expected: string): string {
  const detail = state.detail ? `: ${state.detail}` : '';
  const image = /ImagePull|ErrImage|InvalidImageName/.test(state.detail)
    ? ' Set DOCTOR_PROBE_IMAGE and DOCTOR_LISTENER_IMAGE to images this cluster can pull.'
    : '';
  return `the ${label} pod did not ${expected} (${state.phase}${detail}).${image}`;
}

export function listenerProblem(a: PodState, b: PodState): string | null {
  if (!a.ip) return podProblem('listener', a, 'start');
  if (!b.ip) return podProblem('second listener', b, 'start');
  return null;
}

export function probeProblem(label: string, state: PodState, log: string | null): string | null {
  if (log !== null) return null;
  if (state.phase === 'Succeeded' || state.phase === 'Failed') {
    return `the ${label} pod finished but its log could not be read.`;
  }
  return podProblem(label, state, 'finish');
}

export const ENFORCEMENT_CHECK_ID = 'selftest-enforcement';

export function enforcementCheck(verdict: EnforcementVerdict): DoctorCheck {
  const title = 'NetworkPolicy blocks traffic between tenant namespaces';
  const fix =
    'Make sure the cluster enforces NetworkPolicy (on k3s, that it was not started with --disable-network-policy), then test the cluster again.';
  if (verdict.status === 'pass') return check(ENFORCEMENT_CHECK_ID, title, 'pass', verdict.reason);
  if (verdict.status === 'fail')
    return check(ENFORCEMENT_CHECK_ID, title, 'fail', verdict.reason, fix);
  return check(ENFORCEMENT_CHECK_ID, title, 'unknown', verdict.reason, fix);
}
