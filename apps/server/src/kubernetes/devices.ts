import { Logger } from '@nestjs/common';
import type * as k8s from '@kubernetes/client-node';

export interface DeviceClass {
  resource: string;
  label: string;
  runtimeClassName?: string;
  max: number;
}

export type DeviceRequest = Record<string, number>;

const DEFAULT_MAX = 1;
const MAX_CEILING = 16;
const RESOURCE_NAME =
  /^(?=.{1,253}\/)[a-z0-9]([-a-z0-9]*[a-z0-9])?(\.[a-z0-9]([-a-z0-9]*[a-z0-9])?)*\/[A-Za-z0-9]([-A-Za-z0-9_.]{0,61}[A-Za-z0-9])?$/;
const RUNTIME_CLASS_NAME = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?(\.[a-z0-9]([-a-z0-9]*[a-z0-9])?)*$/;

export const isDeviceResource = (name: string): boolean => {
  if (!RESOURCE_NAME.test(name)) return false;
  const domain = name.slice(0, name.indexOf('/'));
  return domain !== 'kubernetes.io' && !domain.endsWith('.kubernetes.io');
};

const logger = new Logger('DeviceClasses');
const warnedFor = new Set<string>();

const describe = (entry: unknown): string => {
  try {
    return JSON.stringify(entry) ?? String(entry);
  } catch {
    return String(entry);
  }
};

export function parseDeviceClasses(
  raw: string | undefined,
  warn: (message: string) => void = (message) => logger.warn(message)
): DeviceClass[] {
  const text = raw?.trim();
  if (!text) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    warn(
      `DEVICE_CLASSES is not valid JSON, so no devices are offered: ${(error as Error).message}`
    );
    return [];
  }
  if (!Array.isArray(parsed)) {
    warn(`DEVICE_CLASSES must be a JSON array, so no devices are offered. Got ${describe(parsed)}`);
    return [];
  }
  const out: DeviceClass[] = [];
  const seen = new Set<string>();
  for (const entry of parsed) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      warn(`DEVICE_CLASSES entry ${describe(entry)} is not an object and was dropped`);
      continue;
    }
    const e = entry as Record<string, unknown>;
    const resource = typeof e.resource === 'string' ? e.resource.trim() : '';
    if (!isDeviceResource(resource)) {
      warn(
        `DEVICE_CLASSES entry ${describe(entry)} was dropped: resource must be a domain-prefixed extended resource outside kubernetes.io, such as nvidia.com/gpu`
      );
      continue;
    }
    if (seen.has(resource)) {
      warn(`DEVICE_CLASSES entry ${describe(entry)} was dropped: ${resource} is listed twice`);
      continue;
    }
    let runtimeClassName: string | undefined;
    if (e.runtimeClassName != null && e.runtimeClassName !== '') {
      const candidate = typeof e.runtimeClassName === 'string' ? e.runtimeClassName.trim() : '';
      if (RUNTIME_CLASS_NAME.test(candidate)) {
        runtimeClassName = candidate;
      } else {
        warn(
          `DEVICE_CLASSES entry ${describe(entry)} was dropped: runtimeClassName ${describe(e.runtimeClassName)} is not a valid RuntimeClass name`
        );
        continue;
      }
    }
    let max = DEFAULT_MAX;
    if (e.max != null) {
      const asked = typeof e.max === 'string' && /^\d+$/.test(e.max.trim()) ? Number(e.max) : e.max;
      if (typeof asked === 'number' && Number.isInteger(asked) && asked >= 1) {
        max = Math.min(asked, MAX_CEILING);
        if (asked > MAX_CEILING) {
          warn(
            `DEVICE_CLASSES entry ${describe(entry)} has max ${asked}, above the ceiling of ${MAX_CEILING}, so it uses ${MAX_CEILING}`
          );
        }
      } else {
        warn(
          `DEVICE_CLASSES entry ${describe(entry)} has max ${describe(e.max)}, which is not a whole number of at least 1, so it uses ${DEFAULT_MAX}`
        );
      }
    }
    const label = typeof e.label === 'string' && e.label.trim() ? e.label.trim() : resource;
    seen.add(resource);
    out.push({ resource, label, max, ...(runtimeClassName ? { runtimeClassName } : {}) });
  }
  return out;
}

export const deviceClasses = (env: NodeJS.ProcessEnv = process.env): DeviceClass[] => {
  const raw = env.DEVICE_CLASSES;
  const firstParse = raw != null && !warnedFor.has(raw);
  if (raw != null) warnedFor.add(raw);
  return parseDeviceClasses(raw, firstParse ? undefined : () => undefined);
};

export function validateDeviceRequest(
  input: unknown,
  classes: DeviceClass[] = deviceClasses(),
  stored: DeviceRequest = {}
): DeviceRequest {
  if (input == null) return {};
  if (typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Devices must be an object of resource name to count');
  }
  const out = new Map<string, number>();
  for (const [resource, count] of Object.entries(input as Record<string, unknown>)) {
    if (!isDeviceResource(resource)) {
      throw new Error(`${resource} isn't a device resource name, such as nvidia.com/gpu`);
    }
    const cls = classes.find((c) => c.resource === resource);
    const label = cls?.label ?? resource;
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 0) {
      throw new Error(`${label} takes a whole number of devices`);
    }
    if (count === 0) continue;
    if (!cls) {
      if (stored[resource] === count) {
        out.set(resource, count);
        continue;
      }
      throw new Error(`${resource} isn't a device this instance offers`);
    }
    if (count > cls.max && stored[resource] !== count) {
      throw new Error(`${label} takes a whole number from 0 to ${cls.max}`);
    }
    out.set(resource, count);
  }
  const runtimes = new Set(
    classes.filter((c) => out.has(c.resource)).map((c) => c.runtimeClassName ?? '')
  );
  if (runtimes.size > 1) {
    throw new Error(
      `${[...out.keys()].join(' and ')} need different runtimes, so they can't be attached together`
    );
  }
  return Object.fromEntries(out);
}

export function storedDevices(value: unknown): DeviceRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out: DeviceRequest = {};
  for (const [resource, raw] of Object.entries(value as Record<string, unknown>)) {
    const count = Math.trunc(Number(raw));
    if (isDeviceResource(resource) && Number.isFinite(count) && count > 0) out[resource] = count;
  }
  return out;
}

export function deviceQuantities(devices: DeviceRequest): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [resource, count] of Object.entries(devices)) {
    if (count > 0) out[resource] = String(count);
  }
  return out;
}

export function liveDeviceQuantities(
  resources?: { limits?: Record<string, unknown> | null } | null
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(resources?.limits ?? {})) {
    if (isDeviceResource(key) && value != null) out[key] = String(value);
  }
  return out;
}

export class DeviceNotOfferedError extends Error {
  constructor(readonly resource: string) {
    super(
      `${resource} is attached to this app, but the instance no longer offers it. Detach it in Settings > Resources, or ask an admin to add it back to DEVICE_CLASSES.`
    );
    this.name = 'DeviceNotOfferedError';
  }
}

export function deviceRuntimeClassName(
  resources: Iterable<string>,
  tenantRuntimeClass: string | undefined,
  classes: DeviceClass[] = deviceClasses()
): string | undefined {
  let runtimeClassName: string | undefined;
  for (const resource of resources) {
    const cls = classes.find((c) => c.resource === resource);
    if (!cls) throw new DeviceNotOfferedError(resource);
    runtimeClassName ??= cls.runtimeClassName;
  }
  return runtimeClassName ?? (tenantRuntimeClass || undefined);
}

export function deviceRuntimeClassPatch(
  resources: Iterable<string>,
  tenantRuntimeClass: string | undefined,
  classes: DeviceClass[] = deviceClasses()
): { runtimeClassName?: string | null } {
  const all = [...resources];
  const offered = all.filter((r) => classes.some((c) => c.resource === r));
  const explicit = offered
    .map((r) => classes.find((c) => c.resource === r)?.runtimeClassName)
    .find(Boolean);
  if (offered.length < all.length && !explicit) return {};
  return { runtimeClassName: deviceRuntimeClassName(offered, tenantRuntimeClass, classes) ?? null };
}

export const holdsDevices = (
  resources?: { limits?: Record<string, unknown> | null } | null
): boolean => Object.keys(liveDeviceQuantities(resources)).length > 0;

export function deviceResourcesPatch(
  desired: DeviceRequest,
  live: Record<string, string>
): { requests: Record<string, string | null>; limits: Record<string, string | null> } {
  const quantities: Record<string, string | null> = {};
  for (const key of Object.keys(live)) quantities[key] = null;
  Object.assign(quantities, deviceQuantities(desired));
  return { requests: { ...quantities }, limits: { ...quantities } };
}

export function withDevices<
  T extends { requests?: Record<string, string>; limits?: Record<string, string> }
>(resources: T | undefined, devices: Record<string, string>): T | undefined {
  if (Object.keys(devices).length === 0) return resources;
  return {
    ...(resources ?? ({} as T)),
    requests: { ...(resources?.requests ?? {}), ...devices },
    limits: { ...(resources?.limits ?? {}), ...devices }
  };
}

export function sameDevices(a: DeviceRequest, b: DeviceRequest): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) if ((a[key] ?? 0) !== (b[key] ?? 0)) return false;
  return true;
}

const DEVICE_TOLERATION_EFFECT = 'NoSchedule';

export const deviceToleration = (resource: string): k8s.V1Toleration => ({
  key: resource,
  operator: 'Exists',
  effect: DEVICE_TOLERATION_EFFECT
});

const isDeviceToleration = (t: k8s.V1Toleration, resource: string): boolean =>
  t.key === resource &&
  t.operator === 'Exists' &&
  t.effect === DEVICE_TOLERATION_EFFECT &&
  t.value == null &&
  t.tolerationSeconds == null;

export function withDeviceTolerations(
  tolerations: k8s.V1Toleration[] | undefined,
  resources: Iterable<string>
): k8s.V1Toleration[] | undefined {
  const out = [...(tolerations ?? [])];
  for (const resource of resources) {
    if (!out.some((t) => isDeviceToleration(t, resource))) out.push(deviceToleration(resource));
  }
  return out.length > 0 ? out : undefined;
}

export function swapDeviceTolerations(
  tolerations: k8s.V1Toleration[] | undefined,
  previous: Iterable<string>,
  desired: Iterable<string>
): k8s.V1Toleration[] {
  const want = new Set(desired);
  const dropped = [...previous].filter((resource) => !want.has(resource));
  const kept = (tolerations ?? []).filter(
    (t) => !dropped.some((resource) => isDeviceToleration(t, resource))
  );
  return withDeviceTolerations(kept, want) ?? [];
}

export interface DevicePlacement {
  nodeSelector?: Record<string, string>;
  affinity?: k8s.V1Affinity;
  tolerations?: k8s.V1Toleration[];
}

const tolerates = (tolerations: k8s.V1Toleration[], taint: k8s.V1Taint): boolean =>
  tolerations.some((t) => {
    if (t.effect && t.effect !== taint.effect) return false;
    if (!t.key) return t.operator === 'Exists';
    if (t.key !== taint.key) return false;
    if (t.operator === 'Exists') return true;
    return (t.value ?? '') === (taint.value ?? '');
  });

const matchesRequirement = (
  values: Record<string, string>,
  req: k8s.V1NodeSelectorRequirement
): boolean => {
  const has = Object.prototype.hasOwnProperty.call(values, req.key);
  const value = values[req.key];
  switch (req.operator) {
    case 'In':
      return has && (req.values ?? []).includes(value);
    case 'NotIn':
      return !has || !(req.values ?? []).includes(value);
    case 'Exists':
      return has;
    case 'DoesNotExist':
      return !has;
    case 'Gt':
    case 'Lt': {
      const left = Number.parseInt(value ?? '', 10);
      const right = Number.parseInt(req.values?.[0] ?? '', 10);
      if (!has || Number.isNaN(left) || Number.isNaN(right)) return false;
      return req.operator === 'Gt' ? left > right : left < right;
    }
    default:
      return false;
  }
};

const matchesTerm = (node: k8s.V1Node, term: k8s.V1NodeSelectorTerm): boolean => {
  const exprs = term.matchExpressions ?? [];
  const fields = term.matchFields ?? [];
  if (exprs.length === 0 && fields.length === 0) return false;
  const labels = node.metadata?.labels ?? {};
  const nodeFields = { 'metadata.name': node.metadata?.name ?? '' };
  return (
    exprs.every((req) => matchesRequirement(labels, req)) &&
    fields.every((req) => matchesRequirement(nodeFields, req))
  );
};

export function nodeAccepts(node: k8s.V1Node, placement: DevicePlacement): boolean {
  if (node.spec?.unschedulable) return false;
  const ready = (node.status?.conditions ?? []).find((c) => c.type === 'Ready');
  if (ready?.status !== 'True') return false;
  const labels = node.metadata?.labels ?? {};
  for (const [key, value] of Object.entries(placement.nodeSelector ?? {})) {
    if (labels[key] !== value) return false;
  }
  const terms =
    placement.affinity?.nodeAffinity?.requiredDuringSchedulingIgnoredDuringExecution
      ?.nodeSelectorTerms;
  if (terms && terms.length > 0 && !terms.some((term) => matchesTerm(node, term))) return false;
  const tolerations = placement.tolerations ?? [];
  return (node.spec?.taints ?? []).every(
    (taint) =>
      (taint.effect !== 'NoSchedule' && taint.effect !== 'NoExecute') ||
      tolerates(tolerations, taint)
  );
}

const deviceCount = (value: unknown): number => {
  const count = Math.floor(Number(value));
  return Number.isFinite(count) && count > 0 ? count : 0;
};

const containerUse = (container: k8s.V1Container, resource: string): number =>
  deviceCount(container.resources?.requests?.[resource] ?? container.resources?.limits?.[resource]);

export function podDeviceUse(pod: k8s.V1Pod, resource: string): number {
  const running = (pod.spec?.containers ?? []).reduce((n, c) => n + containerUse(c, resource), 0);
  const init = Math.max(
    0,
    ...(pod.spec?.initContainers ?? []).map((c) => containerUse(c, resource))
  );
  return Math.max(running, init);
}

export const podHoldsNode = (pod: k8s.V1Pod): boolean =>
  pod.status?.phase !== 'Succeeded' && pod.status?.phase !== 'Failed';

export function deviceRoom(input: {
  devices: DeviceRequest;
  nodes: k8s.V1Node[];
  pods: k8s.V1Pod[];
  placement: DevicePlacement;
}): number {
  const wanted = Object.entries(input.devices).filter(([, count]) => count > 0);
  if (wanted.length === 0) return Number.POSITIVE_INFINITY;
  let room = 0;
  for (const node of input.nodes) {
    if (!nodeAccepts(node, input.placement)) continue;
    const name = node.metadata?.name;
    const onNode = input.pods.filter((p) => p.spec?.nodeName === name && podHoldsNode(p));
    let fits = Number.POSITIVE_INFINITY;
    for (const [resource, count] of wanted) {
      const allocatable = deviceCount(node.status?.allocatable?.[resource]);
      const used = onNode.reduce((n, p) => n + podDeviceUse(p, resource), 0);
      fits = Math.min(fits, Math.floor(Math.max(0, allocatable - used) / count));
    }
    room += fits;
  }
  return room;
}

export type DeviceDemandAction = 'attach' | 'create' | 'scale';

const SHORTFALL_OUTCOME: Record<DeviceDemandAction, string> = {
  attach: 'attaching it would stop the app and leave it waiting',
  create: 'the app would wait for one and never start',
  scale: 'the app would wait for one and never start'
};

export function deviceShortfallMessage(
  devices: DeviceRequest,
  replicas: number,
  room: number,
  classes: DeviceClass[] = deviceClasses(),
  action: DeviceDemandAction = 'attach'
): string {
  const ask = Object.entries(devices)
    .filter(([, count]) => count > 0)
    .map(([resource, count]) => {
      const label = classes.find((c) => c.resource === resource)?.label ?? resource;
      return `${count} ${label}`;
    })
    .join(' and ');
  const fix = 'Free a device or add a node with one, then try again.';
  if (replicas <= 1 || room === 0) {
    return `No node this app can run on has ${ask} free, so ${SHORTFALL_OUTCOME[action]}. ${fix}`;
  }
  const runs = action === 'attach' ? 'runs' : 'would run';
  return `This app ${runs} ${replicas} replicas and each needs ${ask}, but the nodes it can run on only have room for ${room}. Lower the replicas, or ${fix.charAt(0).toLowerCase()}${fix.slice(1)}`;
}
