---
title: Multiple clusters
description: Run tenant apps and databases on more than one Kubernetes cluster from one Orchard instance, and connect a member cluster.
sidebar:
  order: 9
---

One Orchard instance can run tenant workloads on more than one Kubernetes cluster. The cluster that Orchard is installed in is the home cluster. Every other cluster is a member cluster. You must be a superadmin.

## How it works

The home cluster keeps the control plane:

- The Orchard server, its database and Redis.
- [Builds](/deploy/builds/) and the image registry.
- Metrics and log storage.
- The backup proxy for databases.

A member cluster runs tenant namespaces only: apps, databases, jobs and their volumes. The Orchard server on the home cluster talks to the member's Kubernetes API, the same way it talks to its own.

Placement follows these rules:

- **An organization lives on exactly one cluster.** Every project and environment of the organization is created there. An organization that is not pinned to a cluster uses the default cluster.
- **An environment stays where it was created.** Orchard does not move environments between clusters, so choose an organization's cluster before it creates projects.
- **Nothing spans clusters.** A project does not run on two clusters, and apps on different clusters cannot reach each other over the cluster network.

The home cluster is also the default cluster until you choose another one. An instance with one cluster works the same as before.

## Requirements

Network paths that must be open:

| From                                | To                                        | For                                      |
| ----------------------------------- | ----------------------------------------- | ---------------------------------------- |
| The server pods on the home cluster | The member's Kubernetes API server        | Everything Orchard does on the member.   |
| The member's nodes                  | The home registry                         | Pulling app images.                      |
| The member's metrics namespace      | The home metrics and log ingest endpoints | Graphs and logs, if you ship them.       |
| Database pods on the member         | The home backup proxy                     | Database backups, if they use the proxy. |

On the member cluster, install the same prerequisites as for the home cluster:

- The CloudNativePG operator.
- cert-manager and a ClusterIssuer.
- An ingress controller with its own public address.
- A default StorageClass.
- Credentials for the home registry on every node. Orchard does not add a pull secret to app pods.
- If the home cluster runs apps under gVisor, the gVisor runtime on every node.

## Connect a member cluster

1. Go to **Instance admin** > **Clusters**, and choose an id for the cluster, such as `fra`. The id cannot change later.
2. To send the member's metrics and logs to the home cluster, give it an ingest token. Skip this step if you leave metrics and logs out. On the home cluster, create the token in the metrics namespace, `orchard-metrics` by default:

   ```bash
   INGEST_TOKEN=$(openssl rand -hex 32)
   kubectl -n orchard-metrics create secret generic orchard-ingest-fra \
     --from-literal=token="$INGEST_TOKEN"
   ```

   Then list the member in the home cluster's `orchard` chart values and upgrade the release:

   ```yaml
   metrics:
     memberIngest:
       enabled: true
       ingress:
         host: ingest.example.com
         tls:
           issuerRef: { name: <CLUSTER_ISSUER> }
       clusters:
         - clusterId: fra
           tokenSecretRef: { name: orchard-ingest-fra, key: token }
   ```

   The home cluster labels every series and log line it receives with this token as coming from `fra`, whatever labels the member sends. So a member cannot write data that shows up for apps on another cluster. Each member needs its own token. The member's ingest URLs are `https://ingest.example.com/api/v1/write` for `<REMOTE_WRITE_URL>` and `https://ingest.example.com` for `<LOGS_URL>`, and `$INGEST_TOKEN` is `<INGEST_TOKEN>` in the next step.

   To rotate a token, update the Secret and restart the ingest endpoint with `kubectl -n orchard-metrics rollout restart deployment/vmauth`. To cut a member off, remove it from `clusters` and upgrade. If it was the last member, set `enabled: false` instead.

3. On the member cluster, install the `orchard-member` Helm chart with that id, at the same version as the home cluster's `orchard` chart. Install it in the namespace that Orchard runs in on the home cluster, `orchard` by default.

   ```bash
   helm install orchard-member oci://ghcr.io/hackclub/orchard/charts/orchard-member \
     --version <ORCHARD_VERSION> \
     --namespace orchard \
     --set clusterId=fra \
     --set tenant.ingressClass=<INGRESS_CLASS> \
     --set tenant.certClusterIssuer=<CLUSTER_ISSUER> \
     --set home.metricsRemoteWriteUrl=<REMOTE_WRITE_URL> \
     --set home.logsUrl=<LOGS_URL> \
     --set-string home.ingestToken=<INGEST_TOKEN>
   ```

   To leave out metrics and logs, set `metrics.enabled=false` and `logs.enabled=false` instead of the `home.*` values. The chart's README lists every value.

   The chart installs the tenant admission policies, the RuntimeClasses and PriorityClass, and a ServiceAccount for Orchard with a long-lived token. It also installs the agents that send metrics and logs to the home cluster.

4. Build a kubeconfig from the ServiceAccount token. The chart prints the commands when the install finishes. The kubeconfig must embed the certificate authority and the token. Orchard does not accept file paths or `exec` plugins.

   The `server` address in the kubeconfig must be one that the home server pods can reach. If `kubectl` on your machine uses `127.0.0.1` or a private address, replace it.

5. In **Instance admin** > **Clusters**, paste the kubeconfig. Orchard checks that it can reach the cluster and records the cluster's identity. If the kubeconfig later points at a different cluster, Orchard stops using it.
6. Set the cluster settings. A member cluster does not inherit the home cluster's domains, public address or backup proxy endpoint, so set them for each cluster:
   - Ingress class, storage class and certificate issuer. Use the values you gave the chart.
   - The app domain and wildcard domains for generated URLs.
   - The public IP address or CNAME target of the member's ingress controller. Orchard shows this as the DNS record to add for a custom domain.
   - The backup proxy endpoint, as an address the member's database pods can reach.
   - Whether the member runs Cilium.
7. Send organizations to the cluster:
   - To place one organization, go to **Instance admin** > **Organizations**, select the organization, and choose the cluster. Do this before the organization creates projects.
   - To place every new organization that is not pinned, make the cluster the default.

## When a member cluster is down

If Orchard cannot reach a member cluster, it marks the cluster unreachable. Apps on the cluster keep running. Orchard does not treat anything on that cluster as deleted, and it does not change or remove rows for that cluster until it can reach it again. Changes to apps on that cluster fail or wait in the queue until it is back.

## Not supported yet

- Moving an organization or an environment to another cluster.
- Transferring a project to an organization on another cluster.
- Connecting a cluster with OIDC. Use a ServiceAccount token.
- Clusters whose API server the home cluster cannot reach.
- Builds or Greenhouse sandboxes on a member cluster. They run on the home cluster.
