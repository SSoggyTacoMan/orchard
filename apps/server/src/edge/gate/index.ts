import { haproxyGate } from './haproxy';
import { noGate } from './none';
import { traefikGate } from './traefik';
import type { EdgeGate } from './types';

export * from './types';

export const EDGE_GATES: readonly EdgeGate[] = [haproxyGate, traefikGate, noGate];

export function edgeGate(id: string | null | undefined): EdgeGate | null {
  const key = (id ?? '').trim().toLowerCase();
  return EDGE_GATES.find((g) => g.id === key) ?? null;
}

export function guessedGate(env: NodeJS.ProcessEnv = process.env): EdgeGate {
  const cls = (env.K8S_INGRESS_CLASS || env.INGRESS_CLASS || 'haproxy').toLowerCase();
  return EDGE_GATES.find((g) => g.matchesIngressClass(cls)) ?? noGate;
}

export function selectGate(
  override: string | null | undefined,
  env: NodeJS.ProcessEnv = process.env
): EdgeGate {
  return edgeGate(override) ?? guessedGate(env);
}
