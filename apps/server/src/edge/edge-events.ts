import { Injectable } from '@nestjs/common';
import { OrgEventsService } from '../events/org-events.service';

export interface EdgeEventTarget {
  projectId: string;
  deploymentId: string | null;
  service: { deploymentId: string | null } | null;
  project: { organizationId: string };
}

@Injectable()
export class EdgeEvents {
  constructor(private readonly orgEvents: OrgEventsService) {}

  emitEdge(targets: EdgeEventTarget[]): void {
    const seen = new Set<string>();
    for (const target of targets) {
      const deploymentId = target.deploymentId ?? target.service?.deploymentId ?? null;
      const key = deploymentId ?? `project:${target.projectId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      this.orgEvents.emit(
        deploymentId
          ? {
              organizationId: target.project.organizationId,
              type: 'deployment.changed',
              id: deploymentId,
              projectId: target.projectId,
              payload: { edge: 'refresh' }
            }
          : {
              organizationId: target.project.organizationId,
              type: 'project.changed',
              id: target.projectId,
              projectId: target.projectId,
              payload: { edge: 'refresh' }
            }
      );
    }
  }
}
