import { Injectable, Logger, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import * as k8s from '@kubernetes/client-node';
import { ClusterRegistryService, HOME_CLUSTER } from './cluster-registry.service';
import { LeaderElectionService } from '../events/leader-election.service';
import { NodesService } from '../nodes/nodes.service';
import { mapNodeToRow } from '../nodes/node-mapping';

const NODE_REMOVE_AFTER_MS = 30 * 60_000;
const RECONCILE_MS = 30_000;

interface ClusterWatch {
  clusterId: string;
  kc: k8s.KubeConfig;
  informer: k8s.Informer<k8s.V1Node> & k8s.ObjectCache<k8s.V1Node>;
  backoffMs: number;
  stopped: boolean;
  restartTimer?: ReturnType<typeof setTimeout>;
}

@Injectable()
export class K8sNodeInformerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(K8sNodeInformerService.name);

  private readonly watches = new Map<string, ClusterWatch>();

  private stopped = false;

  private reconciling: Promise<void> | null = null;

  private warnedNoHome = false;

  private reconcileTimer?: ReturnType<typeof setInterval>;

  private readonly pendingRemovals = new Map<string, ReturnType<typeof setTimeout>>();

  protected removeAfterMs = NODE_REMOVE_AFTER_MS;

  constructor(
    private readonly registry: ClusterRegistryService,
    private readonly leader: LeaderElectionService,
    private readonly nodes: NodesService
  ) {}

  async onModuleInit() {
    await this.reconcile();
    this.reconcileTimer = setInterval(() => {
      void this.reconcile();
    }, RECONCILE_MS);
    this.reconcileTimer.unref?.();
  }

  async onModuleDestroy() {
    this.stopped = true;
    if (this.reconcileTimer) clearInterval(this.reconcileTimer);
    for (const timer of this.pendingRemovals.values()) clearTimeout(timer);
    this.pendingRemovals.clear();
    await Promise.all([...this.watches.keys()].map((id) => this.stopWatch(id)));
  }

  watchedClusters(): string[] {
    return [...this.watches.keys()];
  }

  reconcile(): Promise<void> {
    if (!this.reconciling) {
      this.reconciling = this.reconcileOnce().finally(() => {
        this.reconciling = null;
      });
    }
    return this.reconciling;
  }

  private async reconcileOnce() {
    if (this.stopped) return;
    const wanted = new Map<string, k8s.KubeConfig>();
    for (const id of this.registry.usableIds()) {
      const kc = this.registry.kc(id);
      if (kc) wanted.set(id, kc);
    }
    if (!wanted.has(HOME_CLUSTER) && !this.warnedNoHome) {
      this.warnedNoHome = true;
      this.logger.warn('No kubeconfig for the home cluster; its node informer is disabled');
    }
    for (const id of [...this.watches.keys()]) {
      const watch = this.watches.get(id)!;
      const kc = wanted.get(id);
      if (!kc || kc !== watch.kc) await this.stopWatch(id);
    }
    for (const [id, kc] of wanted) {
      if (!this.watches.has(id)) this.startWatch(id, kc);
    }
  }

  protected makeInformer(kc: k8s.KubeConfig) {
    const coreApi = kc.makeApiClient(k8s.CoreV1Api);
    return k8s.makeInformer(kc, '/api/v1/nodes', () => coreApi.listNode());
  }

  private startWatch(clusterId: string, kc: k8s.KubeConfig) {
    if (this.stopped) return;
    const informer = this.makeInformer(kc);
    const watch: ClusterWatch = { clusterId, kc, informer, backoffMs: 1000, stopped: false };
    informer.on('add', (n) => this.onNodeEvent('add', n, clusterId));
    informer.on('update', (n) => this.onNodeEvent('update', n, clusterId));
    informer.on('delete', (n) => this.onNodeEvent('delete', n, clusterId));
    informer.on('connect', () => {
      watch.backoffMs = 1000;
    });
    informer.on('error', (err) => {
      this.logger.warn(
        `node informer error on cluster ${clusterId}: ${(err as Error)?.message ?? err}; restarting in ${watch.backoffMs}ms`
      );
      this.scheduleRestart(watch);
    });
    this.watches.set(clusterId, watch);
    void this.run(watch);
  }

  private async stopWatch(clusterId: string) {
    const watch = this.watches.get(clusterId);
    if (!watch) return;
    this.watches.delete(clusterId);
    watch.stopped = true;
    if (watch.restartTimer) clearTimeout(watch.restartTimer);
    try {
      await watch.informer.stop();
    } catch {}
    this.logger.log(`node informer stopped for cluster ${clusterId}`);
  }

  private async run(watch: ClusterWatch) {
    if (this.stopped || watch.stopped) return;
    try {
      await watch.informer.start();
      this.logger.log(`node informer started for cluster ${watch.clusterId}`);
    } catch (err) {
      this.logger.warn(
        `node informer start failed on cluster ${watch.clusterId}: ${(err as Error)?.message ?? err}`
      );
      this.scheduleRestart(watch);
    }
  }

  private scheduleRestart(watch: ClusterWatch) {
    if (this.stopped || watch.stopped || watch.restartTimer) return;
    const delay = watch.backoffMs;
    watch.backoffMs = Math.min(watch.backoffMs * 2, 30_000);
    watch.restartTimer = setTimeout(() => {
      watch.restartTimer = undefined;
      void this.run(watch);
    }, delay);
  }

  private async onNodeEvent(
    type: 'add' | 'update' | 'delete',
    node: k8s.V1Node,
    clusterId = HOME_CLUSTER
  ) {
    if (!this.leader.isLeader()) return;
    const name = node.metadata?.name;
    if (!name) return;
    try {
      if (type === 'delete') {
        this.scheduleRemoval(clusterId, name);
        return;
      }
      this.cancelRemoval(clusterId, name);
      await this.nodes.upsertNodeRow(mapNodeToRow(node), new Date(), clusterId);
    } catch (err) {
      this.logger.warn(
        `node ${type} sync failed for ${clusterId}/${name}: ${(err as Error)?.message ?? err}`
      );
    }
  }

  private removalKey(clusterId: string, name: string) {
    return `${clusterId}/${name}`;
  }

  private scheduleRemoval(clusterId: string, name: string) {
    const key = this.removalKey(clusterId, name);
    if (this.pendingRemovals.has(key)) return;
    this.logger.warn(
      `node ${name} left cluster ${clusterId}; its row and org assignments are kept for ${Math.round(this.removeAfterMs / 60000)} minutes in case it re-registers`
    );
    const timer = setTimeout(() => {
      this.pendingRemovals.delete(key);
      void this.removeIfStillGone(clusterId, name);
    }, this.removeAfterMs);
    timer.unref?.();
    this.pendingRemovals.set(key, timer);
  }

  private cancelRemoval(clusterId: string, name: string) {
    const key = this.removalKey(clusterId, name);
    const timer = this.pendingRemovals.get(key);
    if (!timer) return;
    clearTimeout(timer);
    this.pendingRemovals.delete(key);
    this.logger.log(
      `node ${name} came back on cluster ${clusterId}; keeping its row and org assignments`
    );
  }

  protected async liveNode(
    clusterId: string,
    name: string
  ): Promise<'present' | 'absent' | 'unknown'> {
    const kc = this.registry.kc(clusterId);
    if (!kc) return 'unknown';
    try {
      await kc.makeApiClient(k8s.CoreV1Api).readNode(name);
      return 'present';
    } catch (err: any) {
      const code = err?.response?.statusCode ?? err?.statusCode;
      return code === 404 ? 'absent' : 'unknown';
    }
  }

  private async removeIfStillGone(clusterId: string, name: string) {
    if (this.stopped || !this.leader.isLeader()) return;
    const state = await this.liveNode(clusterId, name);
    if (state === 'present') return;
    if (state === 'unknown') {
      this.scheduleRemoval(clusterId, name);
      return;
    }
    try {
      await this.nodes.removeNodeByName(name, clusterId);
      this.logger.warn(
        `node ${name} has been gone from cluster ${clusterId} for a while; removed its row`
      );
    } catch (err) {
      this.logger.warn(
        `removing node ${clusterId}/${name} failed: ${(err as Error)?.message ?? err}`
      );
    }
  }
}
