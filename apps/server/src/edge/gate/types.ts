import type { GateAdapterId } from '../edge.types';

export interface EdgeGateSupport {
  mtls: boolean;
  header: boolean;
  observe: boolean;
}

export interface EdgeGate {
  id: GateAdapterId;
  label: string;
  matchesIngressClass(cls: string): boolean;
  supports(): EdgeGateSupport;
}
