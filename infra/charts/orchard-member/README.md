# Orchard member chart

Installs what a member cluster needs so that an Orchard instance on another cluster (the home cluster) can run tenant namespaces on it. Do not install it on the home cluster: the main `orchard` chart already installs the same pieces there.

The home cluster keeps the control plane: the server, builds, the registry, metrics and log storage, and the backup proxy. A member runs tenant apps and databases only. For the full picture, refer to [Multiple clusters](https://docs.orchard.hackclub.com/operate/multiple-clusters/).

## What it installs

| Piece | Where | Toggle |
| --- | --- | --- |
| `orchard-server` ServiceAccount, its ClusterRole and ClusterRoleBinding, and a long-lived token Secret | release namespace, cluster scoped | always |
| `orchard-tenant-secrets` ClusterRole, which the server binds into each tenant namespace | cluster scoped | always |
| Read access to wildcard TLS Secrets | `wildcardTls.sourceNamespace` | `wildcardTls.secretNames` |
| Tenant admission policies, their bindings and the `orchard-tenant-policy` parameter ConfigMap | cluster scoped, release namespace | `admissionPolicies.enabled` |
| MutatingAdmissionPolicy that puts database pods in a RuntimeClass | cluster scoped | `databases.runtimeClassName` |
| `orchard-platform` PriorityClass | cluster scoped | `priorityClasses.enabled` |
| gVisor RuntimeClass | cluster scoped | `tenantSandbox.enabled` |
| Kata RuntimeClass | cluster scoped | `kata.enabled` |
| kube-router policy enforcer DaemonSet | `networkPolicy.enforcer.namespace` | `networkPolicy.enforcer.enabled` |
| vmagent, kube-state-metrics, node-exporter, shipping to home | `metrics.namespace` | `metrics.enabled` |
| Vector DaemonSet, shipping to home | `metrics.namespace` | `logs.enabled` |
| Ingress NetworkPolicy that keeps tenant namespaces away from the metrics agents | `metrics.namespace` | `networkPolicy.platform.enabled` |

It does not install a server, a database, builders, a registry, VictoriaMetrics or VictoriaLogs.

Tenant egress policies, the default-deny policy and the per-namespace RBAC are not in this chart. The Orchard server writes them into each tenant namespace when it creates the namespace, the same as on the home cluster.

## Prerequisites

Install these yourself, the same as for the main chart:

- Kubernetes 1.30 or later (ValidatingAdmissionPolicy). `databases.runtimeClassName` also needs the MutatingAdmissionPolicy API.
- The CloudNativePG operator.
- cert-manager and a ClusterIssuer for tenant certificates. For wildcard app certificates, a DNS-01 issuer and the wildcard Secret.
- An ingress controller, with its own load balancer or public address.
- A default StorageClass, or the class you set in the cluster's settings in Orchard.
- A CNI that enforces NetworkPolicy. Orchard detects Cilium, Calico, Antrea and the kube-router enforcer by name. On k3s and RKE2 it proves the built-in policy controller with an isolation self-test on the cluster instead. On plain Flannel, turn on `networkPolicy.enforcer.enabled`.
- A registry project for this cluster in the home registry, and a robot account that can only pull from it. Orchard does not add a pull secret to app pods, so give every node the robot account as credentials for the registry host, and make sure the host resolves and is reachable from the nodes. Set the project as the cluster's registry project in Orchard. With that robot account, this cluster's nodes can only pull images of organizations placed on this cluster.
- If you use `tenantSandbox` or devices with a RuntimeClass, the runtime on every node.

Network paths:

- The Orchard server pods on the home cluster must reach this cluster's apiserver.
- Member nodes must reach the home registry.
- With `metrics.enabled` or `logs.enabled`, the metrics namespace must reach the home ingest endpoints in `home.*`.
- If databases back up through the home backup proxy, tenant database pods must reach it. Set its address as the cluster's backup proxy endpoint in Orchard.

## Install

1. Pick an id for the cluster, for example `fra`. If you ship metrics and logs, create an ingest token for it on the home cluster and list it under `metrics.memberIngest.clusters` in the home `orchard` chart. That chart's README describes the values.
2. Install the chart into the namespace that Orchard runs in on the home cluster (`orchard` by default):

   ```bash
   helm install orchard-member oci://ghcr.io/hackclub/orchard/charts/orchard-member \
     --version <ORCHARD_VERSION> \
     --namespace orchard --create-namespace \
     --set clusterId=fra \
     --set tenant.ingressClass=traefik \
     --set tenant.certClusterIssuer=letsencrypt \
     --set home.metricsRemoteWriteUrl=https://ingest.orchard.example.com/api/v1/write \
     --set home.logsUrl=https://ingest.orchard.example.com \
     --set-string home.ingestToken="$INGEST_TOKEN"
   ```

   Without metrics and logs, use `--set metrics.enabled=false --set logs.enabled=false` instead of the `home.*` values.

3. Follow the commands that the chart prints to build a kubeconfig from the ServiceAccount token. Set `server` to an address the home server pods can reach, and paste the kubeconfig in **Instance admin** > **Clusters**.
4. Set the cluster's settings in Orchard: at least the app domain and registry project, plus the ingress class, certificate issuer, storage class and tenant runtime class if the cluster's defaults are not what you want. A member never inherits the home server's environment variables. Without a certificate issuer, apps on the cluster are served over plain HTTP.

Orchard places no organization on the cluster until it passes the isolation gate: the admission policies and their bindings, a NetworkPolicy enforcer, the tenant secrets ClusterRole, the tenant RuntimeClass if one is configured, and a registry project.

## Values

| Key | Default | Description |
| --- | --- | --- |
| `clusterId` | `""` | Required. The id of this cluster in Orchard. Lowercase letters, digits and dashes, at most 24 characters, not `home`. |
| `namespace` | `orchard` | Namespace for the ServiceAccount, its token and the admission parameters. Use the same name as the Orchard namespace on the home cluster. |
| `createNamespace` | `true` | Render the release namespace and the metrics namespace. |
| `identity.serviceAccount` | `orchard-server` | The ServiceAccount Orchard uses. Keep the default: the server binds tenant secrets to `orchard-server` in its own namespace name. |
| `identity.tenantSecretsRole` | `orchard-tenant-secrets` | ClusterRole the server binds into each tenant namespace. Must equal `TENANT_SECRETS_CLUSTER_ROLE` on the home server (`<home release>-tenant-secrets`). |
| `identity.tokenSecretName` | `orchard-server-token` | The `kubernetes.io/service-account-token` Secret. |
| `cilium.enabled` | `false` | Grant the `cilium.io` policy and Envoy config kinds. Set it when Cilium is the CNI, and set the cluster's Cilium setting in Orchard to match. |
| `tenant.ingressClass` | `""` | Ingress class tenant Ingresses must use. Match the cluster's ingress class setting. |
| `tenant.certClusterIssuer` | `""` | ClusterIssuer tenant Ingresses may use. Match the cluster's certificate issuer setting. |
| `tenant.nodePortExposure` | `true` | `false` refuses NodePort Services in tenant namespaces. |
| `publicTls.db.mode` | `wildcard` | `perDatabase` lets the server write cert-manager Certificates. `wildcard` only reads them. |
| `wildcardTls.sourceNamespace` / `secretNames` | `""` / `[]` | Grant `get` and `watch` on these Secrets only, for the wildcard certificates the server copies into tenant namespaces. |
| `admissionPolicies.*` | as in the main chart | Same keys and meaning as the main chart. `serverUser` defaults to `system:serviceaccount:<namespace>:<identity.serviceAccount>`. `protectionProxyIPs` has no lookup here: empty skips the address pin. |
| `databases.runtimeClassName` | `""` | RuntimeClass set on CloudNativePG and Tailscale pods at admission. |
| `databases.clientNamespaces` | `[]` | Namespaces treated as untrusted by the metrics ingress policy. |
| `tenantSandbox.enabled` / `runtimeClassName` | `false` / `gvisor` | Render the gVisor RuntimeClass. Turn it on when the home server sets `TENANT_RUNTIME_CLASS` or the cluster's tenant runtime class setting names it, because tenant pods on this cluster ask for it. |
| `kata.enabled` / `runtimeClassName` / `handler` | `false` / `kata` / `kata` | Render a Kata RuntimeClass, for device classes that name it. |
| `devices.classes` | `[]` | Copy from the home chart, for the admission parameter. |
| `priorityClasses.enabled` | `true` | Render `orchard-platform` and use it for the agents. |
| `networkPolicy.platform.enabled` | `true` | Tenant namespaces cannot connect to pods in the metrics namespace. |
| `networkPolicy.platform.untrustedNamespaces` | `[]` | More namespaces to keep out. |
| `networkPolicy.enforcer.*` | as in the main chart | kube-router in policy-only mode. |
| `home.metricsRemoteWriteUrl` | `""` | Remote-write URL of the home ingest endpoint. Required with `metrics.enabled`. |
| `home.logsUrl` | `""` | Base URL of the home log ingest endpoint. Vector appends `/insert/jsonline`. Required with `logs.enabled`. |
| `home.ingestTokenSecret.name` / `key` | `orchard-ingest-token` / `token` | Secret in `metrics.namespace` with this cluster's ingest token. vmagent and Vector send it as a bearer token. |
| `home.ingestToken` | `""` | When set, the chart writes the Secret above. Leave empty to manage the Secret yourself. |
| `home.insecureSkipVerify` | `false` | Skip TLS verification of the ingest endpoints. For testing only. |
| `metrics.enabled` | `true` | vmagent, kube-state-metrics and node-exporter. |
| `metrics.namespace` | `orchard-metrics` | Namespace for the agents and the ingest token. |
| `metrics.ingress.*` | as in the main chart | Which ingress controller pods vmagent scrapes. Set the namespaces and labels of this cluster's controller. |
| `metrics.vmagent.maxDiskUsage` | `512MB` | Disk buffer for samples while home is unreachable. |
| `metrics.*.image`, `resources` | as in the main chart | Same pinned images. |
| `logs.enabled` | `true` | Vector DaemonSet. |
| `logs.vector.*` | as in the main chart | Same image, buffer and per-namespace throttle. |

## Metrics and logs

vmagent and Vector use the same scrape jobs, relabeling, log parsing and stream fields as the main chart, so the existing queries by namespace keep working on the home cluster. They send to the home ingest endpoint with this cluster's token. The endpoint checks the token and sets the `orchard_cluster` label to this cluster's id itself, replacing any value sent, so a member cannot write series or log lines as another cluster. Orchard filters every read by that label. vmagent also sets `cluster: <clusterId>` as an external label, but Orchard does not rely on it.

The ingest token lives only in `metrics.namespace`. Tenant namespaces have no RBAC on this cluster, and `networkPolicy.platform` keeps their pods from connecting to the agents. Vector reads the token at start, so restart the DaemonSet after you rotate it.

While the home endpoint is unreachable, vmagent buffers samples on disk, up to `metrics.vmagent.maxDiskUsage`.

## The access identity

The ClusterRole is the home server's ClusterRole without the parts that only the home cluster needs: leases, builders, the registry, Greenhouse sandboxes, image scans and the control-plane namespace. Like on the home cluster, it grants no Secret or ConfigMap access outside tenant namespaces. The server gets that per namespace through a RoleBinding to `orchard-tenant-secrets`, and may `bind` only that ClusterRole.

The token Secret does not expire. To rotate it, delete the Secret and run `helm upgrade` to create a new one, then paste the new kubeconfig in Orchard. Deleting the Secret revokes the old token.

## Policies file

`policies/orchard-tenant-policies.yaml` is a symbolic link to the main chart's file, so both charts install the same policies. Helm prints a notice about the link. `helm package` stores the file's contents.

## Uninstall

First delete the environments and organizations on the cluster, and remove the cluster in **Instance admin** > **Clusters**. Orchard refuses to remove a cluster that still has either. Remove it from `metrics.memberIngest.clusters` on the home cluster. Then:

```bash
helm uninstall orchard-member --namespace orchard
```

Uninstalling deletes the token Secret, so Orchard loses access to the cluster at once. Delete the cluster's robot account in the registry too.
