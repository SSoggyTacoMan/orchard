import { createHash } from 'crypto';
import {
  ciliumDenyPolicy,
  ciliumIngressPolicy,
  cnpgApiserverPolicy,
  cnpgOperatorNamespace,
  cnpgOperatorPolicy,
  databasePlatformPolicy,
  projectDatabasePolicy,
  publicDatabasePolicy,
  publicDeploymentPolicy,
  tenantDenyPolicy,
  tenantIngressNamespaces
} from '../../kubernetes/security-policies';
import { canonicalSpec } from './compare';

export function policyConfigFingerprint(): string {
  const probeNs = 'probe-ns';
  const probeCidrs = ['198.51.100.1/32'];
  const probeApiserver = { ips: ['198.51.100.2'], ports: [6443] };
  const extraDenyCidrs = [
    ...new Set(
      (process.env.PLATFORM_EXTRA_DENY_CIDRS || '')
        .split(',')
        .map((entry) => entry.trim())
        .filter(Boolean)
    )
  ].sort();
  const ciliumOverride = process.env.CILIUM_ENABLED;
  const payload = {
    tenantDeny: canonicalSpec(
      'NetworkPolicy',
      tenantDenyPolicy(probeNs, {
        ingressNamespaces: tenantIngressNamespaces(),
        allowProtectionProxy: false,
        clusterExcepts: [...probeCidrs, ...extraDenyCidrs]
      }).spec
    ),
    tenantDenyProtected: canonicalSpec(
      'NetworkPolicy',
      tenantDenyPolicy(probeNs, {
        ingressNamespaces: tenantIngressNamespaces(),
        allowProtectionProxy: true,
        clusterExcepts: [...probeCidrs, ...extraDenyCidrs]
      }).spec
    ),
    databasePlatform: canonicalSpec(
      'NetworkPolicy',
      databasePlatformPolicy(probeNs, {
        apiserver: probeApiserver,
        operatorNamespace: cnpgOperatorNamespace()
      }).spec
    ),
    projectDatabases: canonicalSpec(
      'NetworkPolicy',
      projectDatabasePolicy(probeNs, [probeNs, 'probe-ns-preview']).spec
    ),
    ciliumIngress: canonicalSpec('CiliumNetworkPolicy', ciliumIngressPolicy(probeNs).spec),
    ciliumDeny: canonicalSpec('CiliumNetworkPolicy', ciliumDenyPolicy(probeNs).spec),
    cnpgApiserver: canonicalSpec('CiliumNetworkPolicy', cnpgApiserverPolicy(probeNs).spec),
    cnpgOperator: canonicalSpec('CiliumNetworkPolicy', cnpgOperatorPolicy(probeNs).spec),
    publicDatabase: canonicalSpec('NetworkPolicy', publicDatabasePolicy(probeNs, 'probe-db').spec),
    publicDeployment: canonicalSpec(
      'NetworkPolicy',
      publicDeploymentPolicy(probeNs, 'probe-app', [{ port: 8080, protocol: 'TCP' }]).spec
    ),
    ciliumEnabled: ciliumOverride === 'true' || ciliumOverride === 'false' ? ciliumOverride : ''
  };
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 16);
}
