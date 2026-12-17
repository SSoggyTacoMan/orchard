import type { EdgeGate } from './types';

export const haproxyGate: EdgeGate = {
  id: 'haproxy',
  label: 'HAProxy',
  matchesIngressClass: (cls) => cls.includes('haproxy'),
  supports: () => ({ mtls: true, header: true, observe: true })
};
