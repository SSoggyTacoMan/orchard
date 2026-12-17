import { Injectable } from '@nestjs/common';
import * as k8s from '@kubernetes/client-node';
import { KubeClusterReader } from '../doctor/cluster-reader';
import {
  checkIsolationPrereqs,
  tenantSecretsRoleName,
  type EnforcementLookup
} from '../doctor/isolation-prereqs';

const IDENTITY_NAMESPACE = 'kube-system';

const PROBE_TIMEOUT_MS = 10_000;

const CNPG_GROUP = 'postgresql.cnpg.io';

export interface ClusterIdentity {
  kubeSystemUid: string;
  kubernetesVersion: string | null;
}

interface AccessCheck {
  verb: string;
  resource: string;
  group?: string;
  subresource?: string;
  name?: string;
}

const REQUIRED_ACCESS: AccessCheck[] = [
  { verb: 'create', resource: 'namespaces' },
  { verb: 'delete', resource: 'namespaces' },
  { verb: 'create', resource: 'networkpolicies', group: 'networking.k8s.io' },
  { verb: 'patch', resource: 'networkpolicies', group: 'networking.k8s.io' },
  { verb: 'create', resource: 'deployments', group: 'apps' },
  { verb: 'patch', resource: 'deployments', group: 'apps' },
  { verb: 'create', resource: 'services' },
  { verb: 'patch', resource: 'services' },
  { verb: 'create', resource: 'ingresses', group: 'networking.k8s.io' },
  { verb: 'patch', resource: 'ingresses', group: 'networking.k8s.io' },
  { verb: 'create', resource: 'rolebindings', group: 'rbac.authorization.k8s.io' },
  { verb: 'watch', resource: 'pods' },
  { verb: 'create', resource: 'pods', subresource: 'exec' }
];

const CNPG_ACCESS: AccessCheck[] = [
  { verb: 'create', resource: 'clusters', group: CNPG_GROUP },
  { verb: 'patch', resource: 'clusters', group: CNPG_GROUP }
];

export function requiredAccess(tenantSecretsRole: string = tenantSecretsRoleName()): AccessCheck[] {
  return [
    ...REQUIRED_ACCESS,
    {
      verb: 'bind',
      resource: 'clusterroles',
      group: 'rbac.authorization.k8s.io',
      name: tenantSecretsRole
    }
  ];
}

export function describeAccess(check: AccessCheck): string {
  const resource = check.subresource ? `${check.resource}/${check.subresource}` : check.resource;
  const qualified = check.group ? `${resource}.${check.group}` : resource;
  return `${check.verb} ${qualified}${check.name ? ` ${check.name}` : ''}`;
}

export function describeProbeError(err: any): string {
  const status = err?.statusCode ?? err?.response?.statusCode;
  const reason = err?.body?.message ?? err?.body?.reason;
  if (status === 401) return 'the cluster rejected these credentials (401)';
  if (status === 403)
    return `the credentials are not allowed to do this (403)${reason ? `: ${reason}` : ''}`;
  if (status) return `the API server answered ${status}${reason ? `: ${reason}` : ''}`;
  const code = err?.code ?? err?.cause?.code;
  const message = err?.message ?? String(err);
  return code && !String(message).includes(code) ? `${message} (${code})` : String(message);
}

export function withTimeout<T>(promise: Promise<T>, ms = PROBE_TIMEOUT_MS): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms / 1000}s`)), ms);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

export function apiServerOf(kc: k8s.KubeConfig): string | null {
  return kc.getCurrentCluster()?.server ?? null;
}

@Injectable()
export class ClusterProbeService {
  async identify(kc: k8s.KubeConfig): Promise<ClusterIdentity> {
    const [version, namespace] = await withTimeout(
      Promise.all([
        kc.makeApiClient(k8s.VersionApi).getCode(),
        kc.makeApiClient(k8s.CoreV1Api).readNamespace(IDENTITY_NAMESPACE)
      ])
    );
    const uid = namespace.body.metadata?.uid;
    if (!uid) throw new Error(`the ${IDENTITY_NAMESPACE} namespace has no uid`);
    return { kubeSystemUid: uid, kubernetesVersion: version.body.gitVersion ?? null };
  }

  async missingAccess(kc: k8s.KubeConfig): Promise<string[]> {
    const checks = requiredAccess();
    const groups = await withTimeout(kc.makeApiClient(k8s.ApisApi).getAPIVersions());
    if ((groups.body.groups ?? []).some((g) => g.name === CNPG_GROUP)) checks.push(...CNPG_ACCESS);
    const authz = kc.makeApiClient(k8s.AuthorizationV1Api);
    const results = await withTimeout(
      Promise.all(
        checks.map(async (check) => {
          const review = await authz.createSelfSubjectAccessReview({
            apiVersion: 'authorization.k8s.io/v1',
            kind: 'SelfSubjectAccessReview',
            spec: {
              resourceAttributes: {
                verb: check.verb,
                resource: check.resource,
                ...(check.group ? { group: check.group } : {}),
                ...(check.subresource ? { subresource: check.subresource } : {}),
                ...(check.name ? { name: check.name } : {})
              }
            }
          });
          return review.body.status?.allowed === true ? null : describeAccess(check);
        })
      )
    );
    return results.filter((r): r is string => r !== null);
  }

  async isolationGaps(
    kc: k8s.KubeConfig,
    runtimeClass: string | null,
    enforcement?: EnforcementLookup
  ): Promise<string[]> {
    const result = await withTimeout(
      checkIsolationPrereqs(new KubeClusterReader(kc), { runtimeClass, enforcement })
    );
    return result.missing;
  }
}
