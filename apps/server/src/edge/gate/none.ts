import type { EdgeGate } from './types';

export const noGate: EdgeGate = {
  id: 'none',
  label: 'None',
  matchesIngressClass: () => false,
  supports: () => ({ mtls: false, header: false, observe: false })
};
