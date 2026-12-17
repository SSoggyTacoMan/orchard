import { BadRequestException } from '@nestjs/common';
import {
  CLUSTER_ID_PATTERN,
  CLUSTER_SETTING_KEYS,
  HOME_CLUSTER,
  type ClusterSettings
} from '../../kubernetes/cluster-registry.service';
import { REGISTRY_PROJECT_PATTERN } from '../../docker/registry-project';

export interface CreateClusterBody {
  id: string;
  name: string;
  kubeconfig: string;
  settings?: Partial<ClusterSettings>;
}

export interface UpdateClusterBody {
  name?: string;
  settings?: Partial<ClusterSettings>;
  kubeconfig?: string;
}

export interface ClusterView {
  id: string;
  name: string;
  isDefault: boolean;
  isHome: boolean;
  auth: string;
  apiServer: string | null;
  status: string;
  statusMessage: string | null;
  kubernetesVersion: string | null;
  lastSeenAt: Date | null;
  settings: ClusterSettings;
  counts: { organizations: number; environments: number; nodes: number };
}

const NUMBER_SETTINGS = new Set<keyof ClusterSettings>(['publicHttpPort', 'publicHttpsPort']);
const BOOLEAN_SETTINGS = new Set<keyof ClusterSettings>(['ciliumEnabled']);
const MAX_SETTING_LENGTH = 1000;
const DOMAIN_PATTERN =
  /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;
const DNS_SUBDOMAIN_PATTERN =
  /^(?=.{1,253}$)[a-z0-9]([-a-z0-9]*[a-z0-9])?(\.[a-z0-9]([-a-z0-9]*[a-z0-9])?)*$/;
const NAMESPACE_PATTERN = /^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/;
const PATTERN_SETTINGS: Partial<Record<keyof ClusterSettings, { pattern: RegExp; hint: string }>> =
  {
    publicDeploymentDomain: {
      pattern: DOMAIN_PATTERN,
      hint: 'a domain name such as fra.apps.example.com'
    },
    tenantRuntimeClass: {
      pattern: DNS_SUBDOMAIN_PATTERN,
      hint: 'a RuntimeClass name such as gvisor'
    },
    registryProject: {
      pattern: REGISTRY_PROJECT_PATTERN,
      hint: 'a registry project name of 1 to 255 lowercase letters, digits, dots, dashes or underscores, starting with a letter or digit, such as orchard-fra'
    }
  };
const LOWERCASE_SETTINGS = new Set<keyof ClusterSettings>([
  'publicDeploymentDomain',
  'registryProject'
]);
const MAX_NAME_LENGTH = 255;

export function validateClusterId(raw: unknown): string {
  const id = typeof raw === 'string' ? raw.trim() : '';
  if (!id) throw new BadRequestException('Cluster id is required');
  if (id === HOME_CLUSTER) {
    throw new BadRequestException(`"${HOME_CLUSTER}" is reserved for the cluster Orchard runs in`);
  }
  if (!CLUSTER_ID_PATTERN.test(id)) {
    throw new BadRequestException(
      'Cluster id must be 1 to 24 lowercase letters, digits or hyphens, start with a letter and not end with a hyphen'
    );
  }
  return id;
}

export function validateClusterName(raw: unknown): string {
  const name = typeof raw === 'string' ? raw.trim() : '';
  if (!name) throw new BadRequestException('Cluster name is required');
  if (name.length > MAX_NAME_LENGTH) {
    throw new BadRequestException(`Cluster name must be at most ${MAX_NAME_LENGTH} characters`);
  }
  return name;
}

export function validateKubeconfig(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new BadRequestException('A kubeconfig is required');
  }
  return raw;
}

export function replaceClusterSettings(
  current: ClusterSettings,
  next: unknown
): { settings: ClusterSettings; changed: (keyof ClusterSettings)[] } {
  const { settings } = mergeClusterSettings({}, next);
  const keys = new Set([...Object.keys(current), ...Object.keys(settings)]) as Set<
    keyof ClusterSettings
  >;
  const changed = [...keys].filter((k) => current[k] !== settings[k]);
  return { settings, changed };
}

export function mergeClusterSettings(
  current: ClusterSettings,
  patch: unknown
): { settings: ClusterSettings; changed: (keyof ClusterSettings)[] } {
  if (patch === undefined || patch === null) return { settings: { ...current }, changed: [] };
  if (typeof patch !== 'object' || Array.isArray(patch)) {
    throw new BadRequestException('settings must be an object');
  }
  const allowed = new Set<string>(CLUSTER_SETTING_KEYS);
  const next: Record<string, unknown> = { ...current };
  const changed: (keyof ClusterSettings)[] = [];
  for (const [key, value] of Object.entries(patch as Record<string, unknown>)) {
    if (!allowed.has(key)) throw new BadRequestException(`Unknown cluster setting "${key}"`);
    const k = key as keyof ClusterSettings;
    const normalized = normalizeSetting(k, value);
    const before = next[k];
    if (normalized === undefined) delete next[k];
    else next[k] = normalized;
    if (before !== normalized) changed.push(k);
  }
  return { settings: next as ClusterSettings, changed };
}

function normalizeSetting(key: keyof ClusterSettings, value: unknown): unknown {
  if (value === null || value === undefined) return undefined;
  if (NUMBER_SETTINGS.has(key)) {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 65535) {
      throw new BadRequestException(`${key} must be a port number between 1 and 65535`);
    }
    return value;
  }
  if (BOOLEAN_SETTINGS.has(key)) {
    if (typeof value !== 'boolean') throw new BadRequestException(`${key} must be true or false`);
    return value;
  }
  if (typeof value !== 'string') throw new BadRequestException(`${key} must be a string`);
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > MAX_SETTING_LENGTH) {
    throw new BadRequestException(`${key} must be at most ${MAX_SETTING_LENGTH} characters`);
  }
  if (key === 'ingressNamespaces') {
    const names = trimmed
      .split(',')
      .map((n) => n.trim().toLowerCase())
      .filter(Boolean);
    if (!names.length || !names.every((n) => NAMESPACE_PATTERN.test(n))) {
      throw new BadRequestException(
        `${key} must be a comma-separated list of namespace names such as network,kube-system`
      );
    }
    return names.join(',');
  }
  const shaped = PATTERN_SETTINGS[key];
  if (shaped) {
    const lowered = LOWERCASE_SETTINGS.has(key) ? trimmed.toLowerCase() : trimmed;
    const normalized = key === 'publicDeploymentDomain' ? lowered.replace(/\.$/, '') : lowered;
    if (!shaped.pattern.test(normalized))
      throw new BadRequestException(`${key} must be ${shaped.hint}`);
    return normalized;
  }
  return trimmed;
}
