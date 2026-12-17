-- CreateEnum
CREATE TYPE "cluster_auth" AS ENUM ('in_cluster', 'kubeconfig', 'oidc');

-- DropIndex
DROP INDEX "k8s_objects_kind_namespace_name_api_version_key";

-- DropIndex
DROP INDEX "nodes_name_key";

-- AlterTable
ALTER TABLE "organizations" ADD COLUMN     "cluster_id" VARCHAR(24) NOT NULL DEFAULT 'home';

-- AlterTable
ALTER TABLE "environments" ADD COLUMN     "cluster_id" VARCHAR(24) NOT NULL DEFAULT 'home';

-- AlterTable
ALTER TABLE "k8s_objects" ADD COLUMN     "cluster_id" VARCHAR(24) NOT NULL DEFAULT 'home',
ALTER COLUMN "shard" SET DATA TYPE VARCHAR(64);

-- AlterTable
ALTER TABLE "k8s_object_tombstones" ALTER COLUMN "shard" SET DATA TYPE VARCHAR(64);

-- AlterTable
ALTER TABLE "k8s_mirror_heartbeats" DROP CONSTRAINT "k8s_mirror_heartbeats_pkey",
ALTER COLUMN "shard" SET DATA TYPE VARCHAR(64),
ADD CONSTRAINT "k8s_mirror_heartbeats_pkey" PRIMARY KEY ("shard");

-- AlterTable
ALTER TABLE "k8s_apply_queue" ADD COLUMN     "cluster_id" VARCHAR(24);

-- AlterTable
ALTER TABLE "nodes" ADD COLUMN     "cluster_id" VARCHAR(24) NOT NULL DEFAULT 'home';

-- AlterTable
ALTER TABLE "node_pools" ADD COLUMN     "cluster_id" VARCHAR(24);

-- CreateTable
CREATE TABLE "clusters" (
    "id" VARCHAR(24) NOT NULL,
    "name" VARCHAR(255) NOT NULL,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "auth" "cluster_auth" NOT NULL DEFAULT 'kubeconfig',
    "api_server" VARCHAR(500),
    "kubeconfig" TEXT,
    "kube_system_uid" VARCHAR(64),
    "kubernetes_version" VARCHAR(40),
    "status" VARCHAR(20) NOT NULL DEFAULT 'connecting',
    "status_message" TEXT,
    "last_seen_at" TIMESTAMP(6),
    "settings" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(6) NOT NULL,

    CONSTRAINT "clusters_pkey" PRIMARY KEY ("id")
);

-- SeedHomeCluster
INSERT INTO "clusters" ("id", "name", "is_default", "auth", "status", "updated_at")
VALUES ('home', 'Home', true, 'in_cluster', 'ready', CURRENT_TIMESTAMP);

-- CreateIndex
CREATE INDEX "idx_organizations_cluster" ON "organizations"("cluster_id");

-- CreateIndex
CREATE INDEX "idx_environments_cluster" ON "environments"("cluster_id");

-- CreateIndex
CREATE UNIQUE INDEX "k8s_objects_cluster_id_kind_namespace_name_api_version_key" ON "k8s_objects"("cluster_id", "kind", "namespace", "name", "api_version");

-- CreateIndex
CREATE UNIQUE INDEX "nodes_cluster_id_name_key" ON "nodes"("cluster_id", "name");

-- CreateIndex
CREATE INDEX "idx_node_pools_cluster" ON "node_pools"("cluster_id");

-- AddForeignKey
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_cluster_id_fkey" FOREIGN KEY ("cluster_id") REFERENCES "clusters"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "environments" ADD CONSTRAINT "environments_cluster_id_fkey" FOREIGN KEY ("cluster_id") REFERENCES "clusters"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "k8s_objects" ADD CONSTRAINT "k8s_objects_cluster_id_fkey" FOREIGN KEY ("cluster_id") REFERENCES "clusters"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "k8s_apply_queue" ADD CONSTRAINT "k8s_apply_queue_cluster_id_fkey" FOREIGN KEY ("cluster_id") REFERENCES "clusters"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "nodes" ADD CONSTRAINT "nodes_cluster_id_fkey" FOREIGN KEY ("cluster_id") REFERENCES "clusters"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "node_pools" ADD CONSTRAINT "node_pools_cluster_id_fkey" FOREIGN KEY ("cluster_id") REFERENCES "clusters"("id") ON DELETE CASCADE ON UPDATE CASCADE;

