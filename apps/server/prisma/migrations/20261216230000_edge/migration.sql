-- CreateEnum
CREATE TYPE "EdgeKind" AS ENUM ('zone', 'saas', 'unsupported');

-- CreateEnum
CREATE TYPE "EdgePath" AS ENUM ('cloudflare', 'direct', 'vercel', 'elsewhere', 'unresolved', 'unknown');

-- CreateEnum
CREATE TYPE "EdgeProvider" AS ENUM ('direct', 'cloudflare', 'vercel');

-- CreateEnum
CREATE TYPE "EdgeOrigin" AS ENUM ('orchard', 'vercel', 'other', 'unknown');

-- CreateEnum
CREATE TYPE "EdgeLockMode" AS ENUM ('off', 'observe', 'enforce');

-- CreateEnum
CREATE TYPE "EdgeRateLimit" AS ENUM ('off', 'standard', 'strict');

-- CreateTable
CREATE TABLE "edge_hostnames" (
    "id" UUID NOT NULL,
    "ingress_id" UUID NOT NULL,
    "host" VARCHAR(255) NOT NULL,
    "kind" "EdgeKind" NOT NULL DEFAULT 'unsupported',
    "detected_path" "EdgePath",
    "checked_at" TIMESTAMP(6),
    "lock_mode" "EdgeLockMode" NOT NULL DEFAULT 'off',
    "rules_paused" BOOLEAN NOT NULL DEFAULT false,
    "status" VARCHAR(32) NOT NULL DEFAULT 'pending',
    "last_error" TEXT,
    "provider" "EdgeProvider" NOT NULL DEFAULT 'direct',
    "detected_origin" "EdgeOrigin",
    "seen_cloudflare" BOOLEAN NOT NULL DEFAULT false,
    "seen_vercel" BOOLEAN NOT NULL DEFAULT false,
    "cname_chain" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "risk_accepted_at" TIMESTAMP(6),
    "risk_accepted_by" UUID,
    "risk_origin" "EdgeOrigin",
    "vercel_domain_ok" BOOLEAN,
    "vercel_records" JSONB,
    "custom_hostname_id" VARCHAR(64),
    "custom_hostname_ok" BOOLEAN,
    "applied_provider" "EdgeProvider",
    "applied_at" TIMESTAMP(6),
    "apply_error" TEXT,
    "probe_at" TIMESTAMP(6),
    "probe_ok" BOOLEAN,
    "probe_via" VARCHAR(32),
    "probe_ms" INTEGER,
    "probe_error" TEXT,
    "created_at" TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(6) NOT NULL,

    CONSTRAINT "edge_hostnames_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "edge_vercel_projects" (
    "id" UUID NOT NULL,
    "deployment_id" UUID NOT NULL,
    "team_id" VARCHAR(64),
    "project_id" VARCHAR(64),
    "origin_host" VARCHAR(255),
    "token_sealed" TEXT,
    "token_hash" VARCHAR(64),
    "deployed_hash" VARCHAR(64),
    "deployed_at" TIMESTAMP(6),
    "firewall_hash" VARCHAR(64),
    "status" VARCHAR(32) NOT NULL DEFAULT 'pending',
    "error" TEXT,
    "created_at" TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(6) NOT NULL,

    CONSTRAINT "edge_vercel_projects_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "edge_state" (
    "id" VARCHAR(16) NOT NULL DEFAULT 'edge',
    "list_id" VARCHAR(64),
    "origin_rule_id" VARCHAR(64),
    "cf_cert_id" VARCHAR(64),
    "cf_cert_serial" VARCHAR(128),
    "cf_cert_expires_at" TIMESTAMP(6),
    "cf_cert_prev_id" VARCHAR(64),
    "gate_data" JSONB,
    "gate_hash" VARCHAR(64),
    "gate_applied_at" TIMESTAMP(6),
    "gate_reloads" TIMESTAMP(6)[] DEFAULT ARRAY[]::TIMESTAMP(6)[],
    "synced_at" TIMESTAMP(6),
    "sync_error" TEXT,
    "updated_at" TIMESTAMP(6) NOT NULL,

    CONSTRAINT "edge_state_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "edge_settings" (
    "id" UUID NOT NULL,
    "deployment_id" UUID NOT NULL,
    "attack_mode" BOOLEAN NOT NULL DEFAULT false,
    "bot_challenge" BOOLEAN NOT NULL DEFAULT false,
    "managed_waf" BOOLEAN NOT NULL DEFAULT false,
    "block_countries" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "rate_limit" "EdgeRateLimit" NOT NULL DEFAULT 'off',
    "ip_allow" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "ip_deny" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "applied_at" TIMESTAMP(6),
    "apply_error" TEXT,
    "created_at" TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(6) NOT NULL,

    CONSTRAINT "edge_settings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "edge_hostnames_ingress_id_key" ON "edge_hostnames"("ingress_id");

-- CreateIndex
CREATE INDEX "idx_edge_hostnames_host" ON "edge_hostnames"("host");

-- CreateIndex
CREATE INDEX "idx_edge_hostnames_provider" ON "edge_hostnames"("provider");

-- CreateIndex
CREATE UNIQUE INDEX "edge_vercel_projects_deployment_id_key" ON "edge_vercel_projects"("deployment_id");

-- CreateIndex
CREATE UNIQUE INDEX "edge_settings_deployment_id_key" ON "edge_settings"("deployment_id");

-- AddForeignKey
ALTER TABLE "edge_hostnames" ADD CONSTRAINT "edge_hostnames_ingress_id_fkey" FOREIGN KEY ("ingress_id") REFERENCES "ingresses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "edge_settings" ADD CONSTRAINT "edge_settings_deployment_id_fkey" FOREIGN KEY ("deployment_id") REFERENCES "deployments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

