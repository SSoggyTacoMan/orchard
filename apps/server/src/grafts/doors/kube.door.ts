import { Inject, Injectable, Scope } from '@nestjs/common';
import { INQUIRER, ModuleRef } from '@nestjs/core';
import type { KubeConfig } from '@kubernetes/client-node';
import { LeaderElectionService } from '../../events/leader-election.service';
import { K8sCnpgService } from '../../kubernetes/k8s-cnpg.service';
import { KubernetesService } from '../../kubernetes/kubernetes.service';
import { ClusterRegistryService, HOME_CLUSTER } from '../../kubernetes/cluster-registry.service';
import { registerEngineShard, type EngineShardBuilder } from '../../engine/shards';
import type { GraftRecord } from '../graft-registry';
import { assertClaimed, bindGraft, type DoorMeta } from './door';

@Injectable({ scope: Scope.TRANSIENT })
export class KubeDoorV1 {
  static readonly meta: DoorMeta = {
    name: 'kube',
    version: 1,
    status: 'stable',
    capability: 'kube.read'
  };
  private readonly graft: GraftRecord;

  constructor(
    @Inject(INQUIRER) parent: unknown,
    @Inject(ModuleRef) private readonly moduleRef: ModuleRef,
    @Inject(LeaderElectionService) private readonly leader: LeaderElectionService
  ) {
    this.graft = bindGraft(parent, KubeDoorV1.meta);
  }

  private get kubernetes(): KubernetesService {
    return this.moduleRef.get(KubernetesService, { strict: false });
  }

  get kc(): KubeConfig | null {
    return this.kubernetes.kc ?? null;
  }

  isLeader(): boolean {
    return this.leader.isLeader();
  }

  onLeaderAcquired(listener: () => void): void {
    this.leader.onAcquired(listener);
  }

  registerEngineShard(build: EngineShardBuilder): void {
    if (!this.graft.manifest!.capabilities.includes('kube.informers')) {
      throw new Error(
        `graft ${this.graft.id} needs the "kube.informers" capability to watch resources`
      );
    }
    registerEngineShard(async () => {
      const shard = await build();
      if (!shard) return null;
      assertClaimed(this.graft, 'engineShards', shard.name, 'engine shard');
      return shard;
    });
  }

  registerMirrorShard(build: EngineShardBuilder): void {
    this.registerEngineShard(build);
  }

  databaseTlsHostname(namespace: string, clusterName: string): string | null {
    try {
      return this.moduleRef
        .get(K8sCnpgService, { strict: false })
        .publicTlsHostname(namespace, clusterName);
    } catch {
      return null;
    }
  }
}

interface KubeDoorV2State {
  graft: GraftRecord;
  moduleRef: ModuleRef;
  leader: LeaderElectionService;
}

const kubeDoorV2State = new WeakMap<object, KubeDoorV2State>();

function v2(door: object): KubeDoorV2State {
  return kubeDoorV2State.get(door)!;
}

function clusterRegistry(door: object): ClusterRegistryService {
  return v2(door).moduleRef.get(ClusterRegistryService, { strict: false });
}

@Injectable({ scope: Scope.TRANSIENT })
export class KubeDoorV2 {
  static readonly meta: DoorMeta = {
    name: 'kube',
    version: 2,
    status: 'stable',
    capability: 'kube.read'
  };

  constructor(
    @Inject(INQUIRER) parent: unknown,
    @Inject(ModuleRef) moduleRef: ModuleRef,
    @Inject(LeaderElectionService) leader: LeaderElectionService
  ) {
    kubeDoorV2State.set(this, { graft: bindGraft(parent, KubeDoorV2.meta), moduleRef, leader });
  }

  get kc(): KubeConfig | null {
    return v2(this).moduleRef.get(KubernetesService, { strict: false }).kc ?? null;
  }

  get homeClusterId(): string {
    return HOME_CLUSTER;
  }

  clusterIds(): string[] {
    return clusterRegistry(this).ids();
  }

  connectedClusterIds(): string[] {
    return clusterRegistry(this).usableIds();
  }

  clusterKc(clusterId: string): KubeConfig | null {
    return clusterRegistry(this).kc(clusterId);
  }

  async clusterOf(namespace: string): Promise<string> {
    return clusterRegistry(this).clusterOf(namespace);
  }

  async kcFor(namespace: string): Promise<KubeConfig | null> {
    return clusterRegistry(this).kcForOrNull(namespace);
  }

  isLeader(): boolean {
    return v2(this).leader.isLeader();
  }

  onLeaderAcquired(listener: () => void): void {
    v2(this).leader.onAcquired(listener);
  }

  registerEngineShard(build: EngineShardBuilder): void {
    const { graft } = v2(this);
    if (!graft.manifest!.capabilities.includes('kube.informers')) {
      throw new Error(`graft ${graft.id} needs the "kube.informers" capability to watch resources`);
    }
    registerEngineShard(async () => {
      const shard = await build();
      if (!shard) return null;
      assertClaimed(graft, 'engineShards', shard.name, 'engine shard');
      return shard;
    });
  }

  registerMirrorShard(build: EngineShardBuilder): void {
    this.registerEngineShard(build);
  }

  databaseTlsHostname(namespace: string, clusterName: string): string | null {
    try {
      return v2(this)
        .moduleRef.get(K8sCnpgService, { strict: false })
        .publicTlsHostname(namespace, clusterName);
    } catch {
      return null;
    }
  }
}
