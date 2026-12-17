import type { EdgeGate } from './types';

export const traefikGate: EdgeGate = {
  id: 'traefik',
  label: 'Traefik',
  matchesIngressClass: (cls) => cls.includes('traefik'),
  supports: () => ({ mtls: false, header: false, observe: false })
};
