import { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import { EngineRefs, EngineRow, EngineStore, StoredRow, Tombstone } from './core/store';
import { HOME_CLUSTER } from '../kubernetes/cluster-registry.service';
import { namespaceClusterSql, shardClusterSql } from './clusters';

export const CLUSTER_IDENTITY_NAMESPACE = 'kube-system';

const PRESENCE_LIKE = 'replica:%';

const REF_COLUMNS = ['deploymentId', 'projectId', 'databaseId', 'jobId'] as const;

function refsOf(row: Record<(typeof REF_COLUMNS)[number], string | null>): EngineRefs {
  const refs: EngineRefs = {};
  for (const key of REF_COLUMNS) refs[key] = row[key];
  return refs;
}

export class PrismaEngineStore implements EngineStore {
  constructor(
    private readonly prisma: PrismaService,
    readonly clusterId: string = HOME_CLUSTER
  ) {}

  async listStart(): Promise<string> {
    const rows = await this.prisma.$queryRaw<{ ts: string }[]>`
      SELECT to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS.US') AS "ts"
    `;
    return rows[0]?.ts ?? '1970-01-01 00:00:00';
  }

  async current(entries: { uid: string; resourceVersion: string }[]): Promise<Set<string>> {
    if (entries.length === 0) return new Set();
    const uids = entries.map((e) => e.uid);
    const versions = entries.map((e) => e.resourceVersion);
    const rows = await this.prisma.$queryRaw<{ uid: string }[]>`
      SELECT o."uid"
      FROM "k8s_objects" AS o
      JOIN unnest(${uids}::varchar[], ${versions}::varchar[]) AS v("uid", "rv")
        ON o."uid" = v."uid" AND o."resource_version" = v."rv"
      WHERE o."cluster_id" = ${this.clusterId}
    `;
    return new Set(rows.map((r) => r.uid));
  }

  async load(shard: string, kind: string): Promise<StoredRow[]> {
    const rows = await this.prisma.k8sObject.findMany({
      where: { shard, kind, clusterId: this.clusterId },
      select: {
        uid: true,
        resourceVersion: true,
        derivedVersion: true,
        deploymentId: true,
        projectId: true,
        databaseId: true,
        jobId: true
      }
    });
    return rows.map((row) => ({
      uid: row.uid,
      resourceVersion: row.resourceVersion,
      derivedVersion: row.derivedVersion,
      refs: refsOf(row)
    }));
  }

  async write(rows: EngineRow[], since?: string): Promise<void> {
    if (rows.length === 0) return;
    const cutoff = since ? Prisma.sql`${since}::timestamp` : Prisma.sql`'infinity'::timestamp`;
    const ref = (r: EngineRow, key: (typeof REF_COLUMNS)[number]) => r.refs[key] ?? null;
    const cluster = this.clusterId;
    // `k8s_objects` is keyed by uid but also carries a unique index on the
    // natural key. Deleting a resource and recreating it under the same name
    // yields a new uid for the same natural key, so the upsert-by-uid alone
    // would trip that index and wedge the informer. Clear the displaced row in
    // the same transaction as the insert.
    const naturalKeys = Prisma.join(
      rows.map(
        (r) =>
          Prisma.sql`(${r.kind}::varchar, ${r.namespace}::varchar, ${r.name}::varchar, ${r.apiVersion}::varchar, ${r.uid}::varchar)`
      )
    );
    const values = Prisma.join(
      rows.map(
        (r) => Prisma.sql`(
          ${r.uid}::varchar, ${cluster}::varchar, ${r.apiVersion}::varchar, ${r.kind}::varchar, ${r.namespace}::varchar,
          ${r.name}::varchar, ${r.resourceVersion}::varchar, ${r.derivedVersion}::varchar,
          ${r.shard}::varchar,
          ${JSON.stringify(r.manifest)}::jsonb, ${ref(r, 'deploymentId')}::uuid,
          ${ref(r, 'projectId')}::uuid, ${ref(r, 'databaseId')}::uuid, ${ref(r, 'jobId')}::uuid,
          (NOW() AT TIME ZONE 'UTC')
        )`
      )
    );
    const uids = rows.map((r) => r.uid);

    await this.prisma.$transaction([
      this.prisma.$executeRaw`
        DELETE FROM "k8s_objects" AS o
        USING (VALUES ${naturalKeys}) AS v("kind", "namespace", "name", "api_version", "uid")
        WHERE o."cluster_id" = ${cluster}
          AND o."kind" = v."kind"
          AND o."namespace" = v."namespace"
          AND o."name" = v."name"
          AND o."api_version" = v."api_version"
          AND o."uid" <> v."uid"
          AND o."synced_at" < ${cutoff}
      `,
      this.prisma.$executeRaw`
        INSERT INTO "k8s_objects" (
          "uid", "cluster_id", "api_version", "kind", "namespace", "name", "resource_version",
          "derived_version", "shard",
          "manifest", "deployment_id", "project_id", "database_id", "job_id", "synced_at"
        )
        SELECT v.*
        FROM (VALUES ${values}) AS v(
          "uid", "cluster_id", "api_version", "kind", "namespace", "name", "resource_version",
          "derived_version", "shard",
          "manifest", "deployment_id", "project_id", "database_id", "job_id", "synced_at"
        )
        WHERE NOT EXISTS (
          SELECT 1 FROM "k8s_object_tombstones" AS t
          WHERE t."uid" = v."uid" AND t."buried_at" >= ${cutoff}
        )
        AND NOT EXISTS (
          SELECT 1 FROM "k8s_objects" AS o
          WHERE o."cluster_id" = v."cluster_id"
            AND o."kind" = v."kind"
            AND o."namespace" = v."namespace"
            AND o."name" = v."name"
            AND o."api_version" = v."api_version"
            AND o."uid" <> v."uid"
        )
        ON CONFLICT ("uid") DO UPDATE SET
          "api_version" = EXCLUDED."api_version",
          "kind" = EXCLUDED."kind",
          "namespace" = EXCLUDED."namespace",
          "name" = EXCLUDED."name",
          "resource_version" = EXCLUDED."resource_version",
          "derived_version" = EXCLUDED."derived_version",
          "shard" = EXCLUDED."shard",
          "manifest" = EXCLUDED."manifest",
          "deployment_id" = EXCLUDED."deployment_id",
          "project_id" = EXCLUDED."project_id",
          "database_id" = EXCLUDED."database_id",
          "job_id" = EXCLUDED."job_id",
          "synced_at" = EXCLUDED."synced_at"
        WHERE "k8s_objects"."synced_at" < ${cutoff}
          AND "k8s_objects"."cluster_id" = EXCLUDED."cluster_id"
      `,
      this.prisma.$executeRaw`
        DELETE FROM "k8s_object_tombstones"
        WHERE "uid" = ANY(${uids}::varchar[]) AND "buried_at" < ${cutoff}
          AND ${this.ownShard()}
      `
    ]);
  }

  async markDerived(
    entries: { uid: string; resourceVersion: string; derivedVersion: string }[]
  ): Promise<void> {
    if (entries.length === 0) return;
    const uids = entries.map((e) => e.uid);
    const versions = entries.map((e) => e.resourceVersion);
    const marks = entries.map((e) => e.derivedVersion);
    // Matching on resource_version too, so a newer manifest that landed while
    // the handler ran is not credited with a derivation it never got.
    await this.prisma.$executeRaw`
      UPDATE "k8s_objects" AS o
      SET "derived_version" = v."mark"
      FROM unnest(${uids}::varchar[], ${versions}::varchar[], ${marks}::varchar[])
        AS v("uid", "rv", "mark")
      WHERE o."uid" = v."uid" AND o."resource_version" = v."rv"
        AND o."cluster_id" = ${this.clusterId}
    `;
  }

  async bury(
    shard: string,
    kind: string,
    obj: { uid: string; manifest: unknown },
    keepTombstone: boolean
  ): Promise<void> {
    const remove = this.prisma
      .$executeRaw`DELETE FROM "k8s_objects" WHERE "uid" = ${obj.uid} AND "shard" = ${shard}`;
    if (!keepTombstone) {
      await remove;
      return;
    }
    await this.prisma.$transaction([
      this.prisma.$executeRaw`
        INSERT INTO "k8s_object_tombstones" ("uid", "shard", "kind", "manifest", "buried_at")
        VALUES (
          ${obj.uid}, ${shard}, ${kind}, ${JSON.stringify(obj.manifest)}::jsonb,
          (NOW() AT TIME ZONE 'UTC')
        )
        ON CONFLICT ("uid") DO UPDATE SET "manifest" = EXCLUDED."manifest"
        WHERE "k8s_object_tombstones"."shard" = EXCLUDED."shard"
      `,
      remove
    ]);
  }

  // `= ANY($1)` binds the whole set as a single array parameter: an
  // `IN (...)` list would bind one parameter per object and fall off the
  // 65535-parameter cliff on a large cluster.
  async buryMissing(
    shard: string,
    kind: string,
    seenUids: string[],
    keepTombstones: boolean,
    retryAfterMs: number,
    since: string
  ): Promise<Tombstone[]> {
    if (!keepTombstones) {
      return this.prisma.$queryRaw<Tombstone[]>`
        DELETE FROM "k8s_objects"
        WHERE "shard" = ${shard}
          AND "kind" = ${kind}
          AND NOT ("uid" = ANY(${seenUids}::varchar[]))
        AND "synced_at" < ${since}::timestamp
        RETURNING "uid", "manifest"
      `;
    }
    const retrySeconds = Math.max(0, Math.round(retryAfterMs / 1000));
    const results = await this.prisma.$transaction([
      this.prisma.$executeRaw`
        INSERT INTO "k8s_object_tombstones" ("uid", "shard", "kind", "manifest", "buried_at")
        SELECT "uid", "shard", "kind", "manifest", (NOW() AT TIME ZONE 'UTC')
        FROM "k8s_objects"
        WHERE "shard" = ${shard}
          AND "kind" = ${kind}
          AND NOT ("uid" = ANY(${seenUids}::varchar[]))
          AND "synced_at" < ${since}::timestamp
        ON CONFLICT ("uid") DO NOTHING
      `,
      this.prisma.$executeRaw`
        DELETE FROM "k8s_objects"
        WHERE "shard" = ${shard}
          AND "kind" = ${kind}
          AND NOT ("uid" = ANY(${seenUids}::varchar[]))
          AND "synced_at" < ${since}::timestamp
      `,
      this.prisma.$executeRaw`
        DELETE FROM "k8s_object_tombstones"
        WHERE "shard" = ${shard}
          AND "kind" = ${kind}
          AND "uid" = ANY(${seenUids}::varchar[])
      `,
      this.prisma.$queryRaw<Tombstone[]>`
        SELECT "uid", "manifest"
        FROM "k8s_object_tombstones"
        WHERE "shard" = ${shard}
          AND "kind" = ${kind}
          AND (
            "buried_at" = (NOW() AT TIME ZONE 'UTC')
            OR "buried_at" < (NOW() AT TIME ZONE 'UTC') - make_interval(secs => ${retrySeconds}::double precision)
          )
        ORDER BY "buried_at"
      `
    ]);
    return results[3] as Tombstone[];
  }

  async forget(uid: string): Promise<void> {
    await this.prisma.$executeRaw`
      DELETE FROM "k8s_object_tombstones" WHERE "uid" = ${uid} AND ${this.ownShard()}
    `;
  }

  private ownShard(): Prisma.Sql {
    return Prisma.sql`${shardClusterSql(Prisma.sql`"shard"`)} = ${this.clusterId}`;
  }

  async mirroredIdentity(): Promise<string | null> {
    const row = await this.prisma.k8sObject.findFirst({
      where: {
        clusterId: this.clusterId,
        kind: 'Namespace',
        apiVersion: 'v1',
        namespace: '',
        name: CLUSTER_IDENTITY_NAMESPACE
      },
      select: { uid: true }
    });
    return row?.uid ?? null;
  }

  async dropForeignMirror(clusterUid: string): Promise<boolean> {
    if (this.clusterId !== HOME_CLUSTER) {
      throw new Error(`only the home mirror is ever discarded, not ${this.clusterId}`);
    }
    const home = this.clusterId;
    return this.prisma.$transaction(
      async (tx) => {
        const foreign = await tx.$executeRaw`
          DELETE FROM "k8s_objects"
          WHERE "cluster_id" = ${home}
            AND "kind" = 'Namespace'
            AND "api_version" = 'v1'
            AND "namespace" = ''
            AND "name" = ${CLUSTER_IDENTITY_NAMESPACE}
            AND "uid" <> ${clusterUid}
        `;
        if (foreign === 0) return false;
        await tx.k8sObject.deleteMany({ where: { clusterId: home } });
        await tx.$executeRaw`
          DELETE FROM "k8s_object_tombstones"
          WHERE ${shardClusterSql(Prisma.sql`"shard"`)} = ${home}
        `;
        await tx.$executeRaw`
          DELETE FROM "k8s_workloads" AS w
          USING "deployments" AS d
          WHERE w."deployment_id" = d."id"
            AND ${namespaceClusterSql(Prisma.sql`d."namespace"`)} = ${home}
        `;
        await tx.$executeRaw`
          DELETE FROM "k8s_mirror_heartbeats"
          WHERE strpos("shard", '/') = 0 AND "shard" NOT LIKE ${PRESENCE_LIKE}
        `;
        return true;
      },
      { timeout: 120_000 }
    );
  }
}

export async function observedInMirror(
  prisma: PrismaService,
  clusterId: string,
  kind: string,
  keys: { namespace: string; name: string }[]
): Promise<Set<string>> {
  if (keys.length === 0) return new Set();
  const namespaces = keys.map((k) => k.namespace);
  const names = keys.map((k) => k.name);
  const rows = await prisma.$queryRaw<{ namespace: string; name: string }[]>`
    SELECT o."namespace", o."name"
    FROM "k8s_objects" AS o
    JOIN unnest(${namespaces}::varchar[], ${names}::varchar[]) AS k("namespace", "name")
      ON o."namespace" = k."namespace" AND o."name" = k."name"
    WHERE o."kind" = ${kind} AND o."cluster_id" = ${clusterId}
    UNION
    SELECT k."namespace", k."name"
    FROM "k8s_object_tombstones" AS t
    JOIN unnest(${namespaces}::varchar[], ${names}::varchar[]) AS k("namespace", "name")
      ON coalesce(t."manifest"->'metadata'->>'namespace', '') = k."namespace"
      AND t."manifest"->'metadata'->>'name' = k."name"
    WHERE t."kind" = ${kind} AND ${shardClusterSql(Prisma.sql`t."shard"`)} = ${clusterId}
  `;
  return new Set(rows.map((r) => `${r.namespace}/${r.name}`));
}
