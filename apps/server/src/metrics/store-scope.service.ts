import { Injectable } from '@nestjs/common';
import { ClusterRegistryService } from '../kubernetes/cluster-registry.service';
import { clusterScope, type StoreScope } from './store-scope';

@Injectable()
export class StoreScopeService {
  constructor(private readonly registry: ClusterRegistryService) {}

  async forNamespace(namespace: string | null | undefined): Promise<StoreScope> {
    return clusterScope(await this.registry.clusterOf(namespace));
  }
}
