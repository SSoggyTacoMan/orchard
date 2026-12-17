import { HttpException, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import * as k8s from '@kubernetes/client-node';
import { ClusterRegistryService, HOME_CLUSTER } from '../kubernetes/cluster-registry.service';

export interface ApplyItemInput {
  dedupeKey: string;
  opType: string;
  manifest: unknown;
  deploymentId: string | null;
  subjectId?: string | null;
  clusterId?: string | null;
}

export type ApplyHandler = (item: ApplyItemInput) => Promise<void>;

export interface ApplyResult {
  ok: boolean;
  terminal?: boolean;
  unavailable?: boolean;
  error?: string;
}

@Injectable()
export class ApplyExecutorService {
  private readonly logger = new Logger(ApplyExecutorService.name);

  private readonly handlers = new Map<string, ApplyHandler>();

  constructor(private readonly registry: ClusterRegistryService) {}

  registerHandler(opType: string, handler: ApplyHandler): void {
    this.handlers.set(opType, handler);
  }

  async clusterFor(manifest: unknown, clusterId?: string | null): Promise<string> {
    if (clusterId) return clusterId;
    const namespace = (manifest as k8s.KubernetesObject | null)?.metadata?.namespace;
    return this.registry.clusterOf(namespace);
  }

  async ssaApply(
    manifest: k8s.KubernetesObject,
    clusterId?: string | null
  ): Promise<k8s.KubernetesObject> {
    const kc = this.registry.require(await this.clusterFor(manifest, clusterId));
    const api = k8s.KubernetesObjectApi.makeApiClient(kc);
    const res = await api.patch(manifest, undefined, undefined, 'orchard', true, {
      headers: { 'content-type': k8s.PatchUtils.PATCH_FORMAT_APPLY_YAML }
    });
    return res.body;
  }

  private clusterDown(clusterId: string): boolean {
    if (!this.registry.kc(clusterId)) return true;
    return clusterId !== HOME_CLUSTER && this.registry.status(clusterId) === 'unreachable';
  }

  async execute(item: ApplyItemInput): Promise<ApplyResult> {
    let clusterId: string | null = null;
    try {
      clusterId = await this.clusterFor(item.manifest, item.clusterId);
      if (this.clusterDown(clusterId)) {
        const error = `cluster ${this.registry.name(clusterId)} is not reachable`;
        this.logger.warn(`apply ${item.dedupeKey} waiting: ${error}`);
        return { ok: false, unavailable: true, error };
      }
      if (item.opType === 'ssa') {
        await this.ssaApply(item.manifest as k8s.KubernetesObject, clusterId);
        return { ok: true };
      }
      const handler = this.handlers.get(item.opType);
      if (!handler) {
        return { ok: false, terminal: true, error: `no handler for op type ${item.opType}` };
      }
      await handler(item);
      return { ok: true };
    } catch (error) {
      const status = error as { response?: { statusCode?: number }; statusCode?: number };
      const code =
        error instanceof HttpException
          ? error.getStatus()
          : (status.response?.statusCode ?? status.statusCode);
      const httpBody = error instanceof HttpException ? error.getResponse() : null;
      const message =
        (typeof httpBody === 'object' && httpBody && 'message' in httpBody
          ? String((httpBody as { message?: unknown }).message)
          : null) ??
        (error as { response?: { body?: { message?: string } } }).response?.body?.message ??
        (error as Error)?.message ??
        String(error);
      const terminal = code === 400 || code === 422;
      this.logger.warn(`apply ${item.dedupeKey} failed (${code ?? 'n/a'}): ${message}`);
      return {
        ok: false,
        terminal,
        unavailable:
          clusterId !== null &&
          ((error instanceof ServiceUnavailableException && this.clusterDown(clusterId)) ||
            (clusterId !== HOME_CLUSTER && code === undefined)),
        error: message
      };
    }
  }
}
