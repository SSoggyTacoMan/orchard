---
title: Multiple clusters
description: Run tenant apps and databases on more than one Kubernetes cluster from one Orchard instance, connect a member cluster, and keep tenants on different clusters apart.
sidebar:
  order: 9
---

One Orchard instance can run tenant workloads on more than one Kubernetes cluster. The cluster that Orchard is installed in is the home cluster. Every other cluster is a member cluster. Only superadmins can connect, configure and remove clusters.

An instance with one cluster works the same as before. Everything on this page is optional.

## How it works

### Home and member clusters

The home cluster has the id `home`. It keeps the control plane:

- The Orchard server, its database and Redis.
- The Kubernetes leases that decide which server replica does what.
- [Builds](/deploy/builds/), image scans and the image registry.
- Metrics and log storage (VictoriaMetrics and VictoriaLogs).
- The backup proxy for databases.
- Greenhouse sandboxes.

A member cluster runs tenant namespaces only: apps, databases, jobs and their volumes. The Orchard server on the home cluster talks to the member's Kubernetes API server, the same way it talks to its own. The member never connects to the Orchard server. It only pulls images from the home cluster and sends metrics, logs and backups to it.

The home cluster also runs tenant namespaces. It is the default cluster until you choose another one.

### Placement rules

- **An organization lives on exactly one cluster.** Every environment of every project in the organization is created on that cluster.
- **The default cluster is where new organizations go.** When an organization is created, Orchard records the current default cluster on it. Changing the default later never moves an existing organization.
- **An environment stays where it was created.** Orchard records the cluster on each environment when it creates the namespace, and never changes it.
- **Nothing spans clusters.** A project does not run on two clusters. Apps on different clusters cannot reach each other over the cluster network.

So choose an organization's cluster before it creates projects. Once it has environments, it stays on that cluster.

### Clusters do not trust each other

Orchard treats a member cluster as untrusted. Its administrator may be someone other than the Orchard operator. Orchard keeps the following true:

- Anything Orchard reads from a cluster only updates rows for environments on that same cluster. An object on one cluster that claims to belong to an app on another cluster is ignored.
- Orchard only creates a namespace on a member if no namespace of that name exists, or if the existing one carries Orchard's managed label and the id of this exact environment. Otherwise it refuses.
- Tenant pods on every cluster are blocked from the API server addresses of every cluster, not just their own.
- Each member gets its own registry project, so its nodes can only pull images of organizations on that cluster.
- Each member writes metrics and logs with its own token. The home cluster labels that data with the member's id, whatever labels the member sends.

## Requirements

### On the member cluster

Install these before you connect the cluster:

- Kubernetes 1.30 or later.
- The CloudNativePG operator, if organizations on the cluster use databases.
- For HTTPS, cert-manager and a ClusterIssuer for tenant certificates, named in the cluster's certificate issuer setting. Without an issuer, apps on the cluster are served over plain HTTP. For wildcard app certificates, a DNS-01 issuer. For more information, refer to [Set up wildcard certificates](/operate/wildcard-certificates/).
- An ingress controller with its own address, running in a namespace listed in the cluster's ingress controller namespaces setting, `network` by default. Tenant namespaces only accept traffic from those namespaces, so a controller anywhere else cannot reach tenant apps and answers 503. On k3s, Traefik runs in `kube-system`: list that namespace. Orchard uses the cluster's default IngressClass unless you set one in the cluster's settings.
- A default StorageClass, or the class you set in the cluster's settings.
- A CNI that enforces NetworkPolicy. Cilium, Calico, Antrea and the kube-router enforcer are detected by name. On k3s and RKE2 the embedded policy controller is proved with a self-test instead. On plain Flannel, turn on the member chart's `networkPolicy.enforcer.enabled`.
- Credentials for the home registry on every node, for the cluster's own registry project. Orchard does not add a pull secret to app pods. For more information, refer to [Give the cluster a registry project](#give-the-cluster-a-registry-project).
- For sandboxed tenant pods, a runtime such as gVisor on every node, named in the cluster's tenant runtime class setting. A member does not use the home server's `TENANT_RUNTIME_CLASS`.

### Network paths

| From                                | To                                          | For                                      |
| ----------------------------------- | ------------------------------------------- | ---------------------------------------- |
| The server pods on the home cluster | The member's Kubernetes API server          | Everything Orchard does on the member.   |
| The member's nodes                  | The home registry                           | Pulling app images.                      |
| The member's metrics namespace      | The home ingest endpoint                    | Graphs and logs, if you ship them.       |
| Database pods on the member         | The backup proxy, at the cluster's endpoint | Database backups, if they use the proxy. |
| cert-manager on the member          | Let's Encrypt and your DNS provider's API   | Certificates.                            |

Only the first path goes into the member cluster. The member needs no inbound connection from the internet unless its apps are public.

### On the home cluster

- `SECRETS_ENCRYPTION_KEY` must be set on the server. Orchard refuses to store a member's kubeconfig without it.
- To receive metrics and logs from members, the home `orchard` chart needs `metrics.memberIngest`. It uses a Traefik IngressRoute, so the home cluster needs Traefik.

## Connect a member cluster

### 1. Choose an id

Choose an id for the cluster, such as `fra`. The id is 1 to 24 lowercase letters, digits or hyphens, starts with a letter and does not end with a hyphen. `home` is reserved. The id cannot change later. It appears in shard names, lease names, labels and dedupe keys.

### 2. Create the ingest token on the home cluster

Skip this step if the member will not send metrics and logs. Apps on it then have empty graphs and no logs in Orchard.

On the home cluster, create a token for the member in the metrics namespace, `orchard-metrics` by default:

```bash
INGEST_TOKEN=$(openssl rand -hex 32)
kubectl -n orchard-metrics create secret generic orchard-ingest-fra \
  --from-literal=token="$INGEST_TOKEN"
```

List the member in the home cluster's `orchard` chart values and upgrade the release:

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

Each member needs its own token. For how the endpoint uses it, refer to [Metrics and logs](#metrics-and-logs).

### 3. Install the orchard-member chart

On the member cluster, install the `orchard-member` chart. Use the same version as the home cluster's `orchard` chart, and install it in the namespace Orchard runs in on the home cluster, `orchard` by default:

```bash
helm install orchard-member oci://ghcr.io/hackclub/orchard/charts/orchard-member \
  --version <ORCHARD_VERSION> \
  --namespace orchard --create-namespace \
  --set clusterId=fra \
  --set tenant.ingressClass=<INGRESS_CLASS> \
  --set tenant.certClusterIssuer=<CLUSTER_ISSUER> \
  --set home.metricsRemoteWriteUrl=https://ingest.example.com/api/v1/write \
  --set home.logsUrl=https://ingest.example.com \
  --set-string home.ingestToken="$INGEST_TOKEN"
```

Without metrics and logs, set `metrics.enabled=false` and `logs.enabled=false` instead of the `home.*` values.

The chart installs:

- The tenant admission policies and their bindings.
- The `orchard-tenant-secrets` ClusterRole that the server binds into each tenant namespace.
- The `orchard-platform` PriorityClass, and the gVisor or Kata RuntimeClass if you turn them on.
- An `orchard-server` ServiceAccount, its ClusterRole and a long-lived token for it.
- vmagent, kube-state-metrics, node-exporter and Vector, which send metrics and logs to the home cluster.
- Optionally, the kube-router policy enforcer.

It does not install a server, a database, builders, a registry or metrics storage. The server writes the tenant network policies, quotas and per-namespace RBAC itself when it creates each namespace. The chart's README lists every value.

### 4. Build the kubeconfig

When the install finishes, the chart prints the commands that build a kubeconfig from the ServiceAccount token:

```bash
SERVER=$(kubectl config view --minify -o jsonpath='{.clusters[0].cluster.server}')
CA=$(kubectl -n orchard get secret orchard-server-token -o jsonpath='{.data.ca\.crt}')
TOKEN=$(kubectl -n orchard get secret orchard-server-token -o jsonpath='{.data.token}' | base64 -d)
```

They write `orchard-fra.kubeconfig`, with one cluster, one user and one context. Orchard accepts a kubeconfig only if:

- Its current context names a cluster with a `server` and a user.
- The user has a token or a client certificate. Orchard does not accept `exec` or `auth-provider` plugins, because the server image cannot run them.
- Certificates are embedded as `certificate-authority-data` and `client-certificate-data`. File paths are refused.

The `server` address must be one the home server pods can reach. If `kubectl` on your machine uses `127.0.0.1`, `localhost` or a private address the home cluster cannot route to, replace it. If that address serves a certificate from another CA, replace the CA too. The address must be in the API server certificate's names.

Delete the local file after you paste it. It is a credential for the cluster.

### 5. Connect it in Orchard

Go to **Instance admin** > **Clusters** and connect a cluster. Enter the id, a display name and the kubeconfig. You can set the [cluster settings](#cluster-settings) now or later.

Orchard then:

1. Reaches the API server and reads the uid of the `kube-system` namespace. That uid is the cluster's identity. Orchard refuses a cluster that is already connected under another id, and refuses the home cluster.
2. Checks with SelfSubjectAccessReviews that the credentials can create and delete namespaces, create and patch network policies, deployments, services, ingresses and secrets, watch pods and exec into them. If CloudNativePG is installed, it also checks access to its clusters. A missing permission refuses the kubeconfig and names it.
3. Stores the kubeconfig encrypted. No API returns it.
4. Runs the [isolation gate](#the-isolation-gate). The cluster is `ready` if nothing is missing, and `connecting` with a list of what is missing otherwise.

To replace the credentials later, paste a new kubeconfig on the cluster's page. Orchard refuses one that reaches a different cluster.

### 6. Set the cluster settings

A member never inherits the home server's environment variables. An empty setting uses the member default, such as the cluster's own default StorageClass, or plain HTTP when no certificate issuer is set. Set the domains, public address, backup endpoint, deny list, registry project and anything else that differs from those defaults for each cluster. For the full list, refer to [Cluster settings](#cluster-settings).

### 7. Place organizations

Refer to [Place organizations](#place-organizations).

## The isolation gate

Orchard does not place an organization on a member until the member passes the isolation gate. The gate runs when you connect the cluster, when you press **Test**, and on every health check, every 30 seconds. While anything is missing, the cluster stays `connecting` and its status message lists the gaps.

The gate checks that the member has:

- Every tenant admission policy Orchard expects, and a binding for each: `orchard-tenant-pods`, `orchard-tenant-pods-hardening`, `orchard-tenant-services`, `orchard-tenant-endpointslices`, `orchard-tenant-ingresses`, `orchard-tenant-pvcs`, `orchard-tenant-networkpolicies`, `orchard-tenant-rolebindings`, `orchard-tenant-cnpg-clusters` and `orchard-managed-namespaces`.
- A NetworkPolicy enforcer. Orchard accepts the `cilium.io`, `crd.projectcalico.org` or `crd.antrea.io` API group, or a ready `kube-router` DaemonSet.
- The tenant secrets ClusterRole, named by `TENANT_SECRETS_CLUSTER_ROLE` on the home server (`orchard-tenant-secrets` by default).
- The tenant RuntimeClass, if the cluster's tenant runtime class setting names one.
- A registry project. For more information, refer to [Give the cluster a registry project](#give-the-cluster-a-registry-project).

### The self-test on k3s and RKE2

k3s and RKE2 enforce NetworkPolicy with a controller built into their own binary. Orchard cannot see that controller from the API, and k3s can be started with `--disable-network-policy`. So when a member's nodes run k3s or RKE2 and none of the enforcers above is present, Orchard proves enforcement with an isolation self-test on that cluster:

1. It creates two temporary tenant namespaces through its normal namespace path, so each gets the managed label and `default-deny-all`.
2. It starts a listener in each, and checks that a probe reaches the listener in its own namespace.
3. It checks that a probe in one namespace cannot reach the listener in the other.
4. It removes `default-deny-all` from the second namespace and checks that the same connection now succeeds. This shows the block came from the policy and not from something else.
5. It deletes both namespaces.

The cluster passes only if every step gives a clear answer. A connection that gets through fails the gate. Anything unclear, such as a pod that does not start, is inconclusive and counts as not proved.

The result is tied to the cluster's identity and its current credentials, and is kept for 24 hours. A passing result is renewed after 20 hours. A failed or inconclusive result is retried after 10 minutes. **Test** on the cluster's page runs it again at once. While it runs, the cluster stays `connecting`.

The probe pods must be able to pull their images on the member. If the member cannot pull the default images, set `DOCTOR_PROBE_IMAGE` and `DOCTOR_LISTENER_IMAGE` on the home server to images it can pull.

## Cluster settings

Each cluster has its own settings, on its page in **Instance admin** > **Clusters**. Each one replaces an environment variable that configures the home cluster.

The home server's environment variables describe the home cluster's install, so a member never uses them:

- **Home:** an empty setting uses the home server's environment variable, then Orchard's built-in default.
- **Member:** an empty setting uses the member default in the table below. A member never uses the home server's environment variables or the values set on the home cluster's page.

For the home cluster, keep using the environment variables.

| Setting                        | Key                          | Environment variable            | Member default   | What it does                                                                                                                                                                                                                                                                                                          |
| ------------------------------ | ---------------------------- | ------------------------------- | ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ingress class                  | `ingressClass`               | `K8S_INGRESS_CLASS`             | Cluster default  | The ingress class on tenant Ingresses. Empty leaves `ingressClassName` out, so the cluster's default IngressClass applies. Match the member chart's `tenant.ingressClass`.                                                                                                                                            |
| Ingress controller namespaces  | `ingressNamespaces`          | `TENANT_INGRESS_NAMESPACES`     | `network`        | Comma-separated namespaces that may send traffic into tenant namespaces. Run the cluster's ingress controller in one of them. The home default is `network,orchard`.                                                                                                                                                  |
| Certificate issuer             | `certIssuer`                 | `CERT_CLUSTER_ISSUER`           | None (HTTP only) | The ClusterIssuer for tenant certificates. Empty turns TLS off on the cluster: tenant Ingresses get no certificate and no `tls` block, app URLs start with `http://`, and certificate checks report TLS as off. Hosts under a wildcard certificate still use it. Match the member chart's `tenant.certClusterIssuer`. |
| App domain                     | `appDomain`                  | `APP_DOMAIN`                    | None             | The parent of generated app URLs on this cluster, such as `fra.apps.example.com`. Empty means apps on this cluster get no generated URL.                                                                                                                                                                              |
| Public deployment domain       | `publicDeploymentDomain`     | `PUBLIC_DEPLOYMENT_DOMAIN`      | None             | The parent of hostnames for publicly exposed deployment ports.                                                                                                                                                                                                                                                        |
| Wildcard certificates          | `wildcardDomains`            | `PLATFORM_WILDCARD_DOMAINS`     | None             | Comma-separated `domain=secretName` pairs for wildcard certificates you manage. When set, it replaces the entry derived from the app domain.                                                                                                                                                                          |
| Wildcard certificate namespace | `wildcardTlsSourceNamespace` | `WILDCARD_TLS_SOURCE_NAMESPACE` | None             | The namespace on this cluster that holds the wildcard Secrets. Orchard copies them into the tenant namespaces that use them. Empty means it does not copy them. Grant read access with the member chart's `wildcardTls.*`.                                                                                            |
| Public IP                      | `publicExposureIp`           | `PUBLIC_EXPOSURE_IP`            | None             | The address of this cluster's public ports. An organization's own address still wins.                                                                                                                                                                                                                                 |
| Ingress CNAME                  | `ingressCname`               | `INGRESS_CNAME`                 | None             | The CNAME target that users point custom domains at. Orchard shows it as the DNS record to add.                                                                                                                                                                                                                       |
| HTTP port                      | `publicHttpPort`             | `PUBLIC_HTTP_PORT`              | `80`             | The port of this cluster's ingress for HTTP, used in the URLs the API returns. Apps cannot take it as a public port.                                                                                                                                                                                                  |
| HTTPS port                     | `publicHttpsPort`            | `PUBLIC_HTTPS_PORT`             | `443`            | The same for HTTPS.                                                                                                                                                                                                                                                                                                   |
| Storage class                  | `storageClass`               | `K8S_STORAGE_CLASS`             | Cluster default  | The StorageClass for volumes and database disks. Empty leaves `storageClassName` out, so the cluster's default StorageClass applies.                                                                                                                                                                                  |
| CloudNativePG namespace        | `cnpgOperatorNamespace`      | `CNPG_OPERATOR_NAMESPACE`       | `postgresql`     | The namespace of the CloudNativePG operator. Database network policies let it in.                                                                                                                                                                                                                                     |
| Backup proxy                   | `backupProxyEndpoint`        | `BACKUP_PROXY_ENDPOINT`         | None             | The backup proxy address that database pods on this cluster use. Empty means databases on this cluster cannot turn on proxied backups.                                                                                                                                                                                |
| Cilium policies                | `ciliumEnabled`              | `CILIUM_ENABLED`                | Auto-detect      | On or off skips the Cilium probe. Empty probes the cluster.                                                                                                                                                                                                                                                           |
| Tenant runtime class           | `tenantRuntimeClass`         | `TENANT_RUNTIME_CLASS`          | Cluster default  | The RuntimeClass tenant pods run under, such as `gvisor`. Empty leaves `runtimeClassName` out, so pods use the node's default runtime. The isolation gate checks that a named class exists.                                                                                                                           |
| Extra denied ranges            | `extraDenyCidrs`             | `PLATFORM_EXTRA_DENY_CIDRS`     | None             | More CIDRs that tenant pods may not reach, such as this cluster's load balancer or service CIDR. Tenant pods on every other cluster are also blocked from these ranges.                                                                                                                                               |
| Registry project               | `registryProject`            | `REGISTRY_PROJECT`              | None             | The registry project that images for this cluster are pushed to and pulled from. Required on a member.                                                                                                                                                                                                                |

Saving the settings replaces the whole set, so a field you clear is removed.

## Metrics and logs

The home cluster stores every cluster's metrics and logs. Each member ships its own with vmagent and Vector, installed by the member chart.

The home `orchard` chart runs vmauth as the ingest endpoint when `metrics.memberIngest.enabled` is on. It accepts remote write at `/api/v1/write` and VictoriaLogs JSON lines at `/insert/jsonline`. Each member authenticates with its own bearer token. vmauth stamps `orchard_cluster=<clusterId>` on every series and log line that token writes, and replaces any value the member sent. Data from the home cluster has no `orchard_cluster` label.

Orchard filters every metrics and logs read for an app by the cluster its environment is on. So a member cannot write data that appears for apps on another cluster, even if it copies their namespace names.

While the home endpoint is unreachable, vmagent buffers samples on disk, up to `metrics.vmagent.maxDiskUsage` (512 MB by default).

To rotate a member's token, update the Secret on the home cluster and restart vmauth:

```bash
kubectl -n orchard-metrics rollout restart deployment/vmauth
```

Then update the token on the member and restart Vector there. To cut a member off, remove it from `metrics.memberIngest.clusters` and upgrade. If it was the last member, set `enabled: false` instead.

## Backups

Databases on a member back up through the same backup proxy as the home cluster, which runs on the home cluster. Set the member's **Backup proxy** setting to an address of the proxy that database pods on the member can reach. The default `http://r2-proxy.orchard-r2-proxy.svc.cluster.local:9000` only works on the home cluster.

The chart does not expose the backup proxy outside the home cluster. To expose it, put it behind an ingress or load balancer of your own, over HTTPS. The `r2-proxy-ingress` NetworkPolicy only lets in tenant namespaces, the control plane, the CloudNativePG operator and builders, so also allow the ingress controller's namespace on TCP 9000. The proxy still checks each database's own credentials, which only reach that database's prefix.

Tenant pods on a member are blocked from every cluster's API server addresses and extra denied ranges. Do not put the backup proxy's public address in any cluster's extra denied ranges, or backups from other clusters cannot reach it.

If a member has no backup proxy setting, turning on proxied backups for a database on it fails and says so. Restore drills only run for databases on the home cluster.

## Give the cluster a registry project

Builds stay on the home cluster, and every image goes to the home registry. Each cluster has its own registry project:

- Images for organizations on a cluster are pushed to that cluster's project.
- The registry image policy on each cluster only admits images from that cluster's project.
- Two clusters cannot share a project. The home cluster's project is `REGISTRY_PROJECT`, `orchard` by default.
- A cluster's project cannot change while environments run on it, because their pods pull their images from it.

A member without a registry project cannot take organizations, and Orchard refuses to build images for it.

To set one up in Harbor:

1. Create a private project for the cluster, such as `orchard-fra`.
2. Give the registry account the server uses (`HARBOR_USERNAME`) pull, push and delete on it. Orchard does not create the project.
3. Create a robot account with pull access to that project only.
4. Give every node of the member cluster the robot account as credentials for the registry host. On k3s, that is `/etc/rancher/k3s/registries.yaml`. For other distributions, refer to their documentation on node registry credentials.
5. Set the cluster's **Registry project** setting to the project name.

With a pull-only robot scoped to one project, a member's nodes cannot pull images of organizations on other clusters, even if someone on the member tries.

## Place organizations

To place one organization, go to **Instance admin** > **Organizations**, edit the organization, and choose the cluster. Orchard only offers clusters that are `ready`. It refuses the change if the organization has environments on another cluster.

To send every new organization to a cluster, make it the default on its page in **Instance admin** > **Clusters**. Only a ready cluster can be the default, and there is always exactly one. Organizations that already exist stay where they are.

Organizations created by a superadmin and by instance SSO provisioning get the default cluster when they are created.

## Cluster status

Orchard checks every cluster that is not disabled or mismatched every 30 seconds.

| Status        | Meaning                                                                                                   | What Orchard does                                                                                                                        |
| ------------- | --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `connecting`  | Orchard reaches the cluster, but the isolation gate found something missing. The status message lists it. | Mirrors the cluster. Does not place organizations on it or create anything new there.                                                    |
| `ready`       | Orchard reaches the cluster and the gate passes.                                                          | Everything works.                                                                                                                        |
| `unreachable` | The last check could not reach the API server. The status message has the error.                          | Keeps checking. Creates and deletes on the cluster are refused. Nothing on it is treated as gone.                                        |
| `mismatch`    | The credentials now reach a cluster with a different `kube-system` uid than the one recorded.             | Stops using the cluster at once and stops checking it. Save a kubeconfig for the original cluster to clear it. **Test** checks it again. |
| `disabled`    | A superadmin disabled it.                                                                                 | Stops using the cluster and stops checking it. **Enable** sets it back to `connecting` and checks it.                                    |

The home cluster is `ready` while the server has its own kubeconfig. If the home cluster's `kube-system` uid changes, it stays `ready` and shows a message.

You cannot disable the default cluster. Make another cluster the default first.

## When a member cluster is down

When a member is unreachable, mismatched or disabled, apps on it keep running. Orchard treats everything on it as unknown:

- **Nothing is deleted.** Orchard does not remove or change rows for that cluster because it cannot see them. Only a live answer from that cluster that an object is gone counts. Pages keep showing the last state Orchard saw.
- **Deletes are refused.** Deleting an environment, a project or an organization with anything on that cluster fails until the cluster is back, so nothing is left running there without a record.
- **New things are refused.** Creating a project or an environment for an organization on that cluster fails, and nothing is half created.
- **Changes wait in the queue.** Changes to apps on that cluster go to the apply queue. While the cluster is disabled or mismatched, they wait until it is back. While it is unreachable, they retry with backoff for about 40 minutes, then show as failed and can be retried.
- **Live reads fail.** Logs streams, exec and terminals for that cluster fail.
- **Other clusters are not affected.** Orchard never uses another cluster's credentials, including the home cluster's, for a namespace on that cluster.

## Remove a cluster

You cannot remove the home cluster or the default cluster. Orchard also refuses to remove a cluster that still has organizations or environments on it.

1. Delete the environments, projects and organizations on the cluster. An organization with no environments left can be moved to another cluster instead.
2. In **Instance admin** > **Clusters**, remove the cluster. Orchard deletes its mirror rows, its nodes, its node pools and its queued changes.
3. On the home cluster, remove it from `metrics.memberIngest.clusters` and upgrade.
4. On the member cluster, uninstall the chart. This deletes the token Secret, so the old kubeconfig stops working.

   ```bash
   helm uninstall orchard-member --namespace orchard
   ```

5. In Harbor, delete the cluster's robot account and, when you no longer need its images, its project.

## Limits

- An organization cannot move to another cluster once it has environments.
- A project cannot be transferred to an organization on another cluster.
- A database cannot be copied or forked into an environment on another cluster.
- Orchard connects to a member only with a kubeconfig. OIDC is not supported yet.
- The home cluster must be able to reach every member's API server. A member that can only dial out is not supported.
- Builds, image scans, Greenhouse sandboxes and grafts' engine shards run on the home cluster only.
- Password and Orchard login protection for apps only work on the home cluster. Basic auth works on a member that runs Cilium.
- Public database certificates on a member need one certificate per database: set `publicTls.db.mode: perDatabase` in both the home chart and the member chart. The shared wildcard database certificate never leaves the home cluster.

## Recipe: an office cluster on a private network

This example runs a member cluster on a mini PC in an office. The mini PC has no public address and no inbound port forwarding. Apps on it serve the office network under `*.office.example.com` with a real wildcard certificate. The home cluster reaches the mini PC's API server over Tailscale.

Example values used below:

| Value                  | Example                                     |
| ---------------------- | ------------------------------------------- |
| Cluster id             | `office`                                    |
| Mini PC LAN address    | `192.168.1.50`                              |
| Mini PC tailnet name   | `office-pc.tail1234.ts.net`                 |
| App domain             | `office.example.com`                        |
| Egress Service on home | `office-apiserver` in namespace `tailscale` |

### Connect the mini PC to the tailnet

On the mini PC, install Tailscale and log in, so it gets a MagicDNS name such as `office-pc.tail1234.ts.net`.

On the home cluster, install the [Tailscale Kubernetes operator](https://tailscale.com/kb/1236/kubernetes-operator). Make sure your tailnet policy lets the operator's proxies reach the mini PC on TCP 6443.

### Expose the mini PC's API server inside the home cluster

Create an egress Service on the home cluster. The operator runs a proxy for it and points the Service at that proxy:

```yaml
apiVersion: v1
kind: Service
metadata:
  name: office-apiserver
  namespace: tailscale
  annotations:
    tailscale.com/tailnet-fqdn: office-pc.tail1234.ts.net
spec:
  type: ExternalName
  externalName: placeholder
  ports:
    - name: https
      port: 6443
      protocol: TCP
```

- `tailscale.com/tailnet-fqdn` must be the full MagicDNS name, not only the host name.
- `externalName: placeholder` is correct. The operator replaces it.
- List every port you need explicitly. The proxy only forwards the ports listed.
- For more than one proxy replica, create an egress ProxyGroup and add the `tailscale.com/proxy-group` annotation. For more information, refer to Tailscale's [cluster egress](https://tailscale.com/kb/1438/kubernetes-operator-cluster-egress) guide.

Wait until the Service is ready:

```bash
kubectl -n tailscale wait svc office-apiserver --for=condition=TailscaleEgressSvcReady=true --timeout=5m
```

Pods on the home cluster, including the Orchard server, can now reach the mini PC's API server at `office-apiserver.tailscale.svc.cluster.local:6443`. The proxy forwards TCP, so TLS runs end to end between the server and k3s.

### Install k3s

Install k3s on the mini PC, and add the egress Service's cluster-local name to the API server certificate. Otherwise the server refuses the certificate, because it does not contain the name the server connects to:

```bash
curl -sfL https://get.k3s.io | INSTALL_K3S_EXEC="server --tls-san office-apiserver.tailscale.svc.cluster.local" sh -
```

Do not pass `--disable-network-policy`. Orchard relies on k3s's built-in NetworkPolicy controller and proves it with the [self-test](#the-self-test-on-k3s-and-rke2).

k3s ships Traefik as its ingress controller, bound to ports 80 and 443 on the mini PC, and the `local-path` StorageClass. Install cert-manager and the CloudNativePG operator.

### Give the nodes registry credentials

Create the cluster's registry project and pull-only robot account as in [Give the cluster a registry project](#give-the-cluster-a-registry-project). Then add the robot account to `/etc/rancher/k3s/registries.yaml` on the mini PC:

```yaml
configs:
  'registry.example.com':
    auth:
      username: <ROBOT_NAME>
      password: <ROBOT_SECRET>
```

Restart k3s to load it: `sudo systemctl restart k3s`.

### Issue a wildcard certificate with DNS-01

The office network is not reachable from the internet, so Let's Encrypt cannot use HTTP-01. Use a DNS-01 issuer. This example uses Cloudflare. For other providers, refer to the cert-manager documentation.

```yaml
apiVersion: cert-manager.io/v1
kind: ClusterIssuer
metadata:
  name: letsencrypt-dns
spec:
  acme:
    server: https://acme-v02.api.letsencrypt.org/directory
    email: ops@example.com
    privateKeySecretRef: { name: letsencrypt-dns }
    solvers:
      - dns01:
          cloudflare:
            apiTokenSecretRef: { name: cloudflare-api-token, key: api-token }
---
apiVersion: cert-manager.io/v1
kind: Certificate
metadata:
  name: office-wildcard
  namespace: cert-manager
spec:
  secretName: office-wildcard-tls
  issuerRef: { name: letsencrypt-dns, kind: ClusterIssuer }
  dnsNames: ['*.office.example.com']
```

Create the `cloudflare-api-token` Secret in the `cert-manager` namespace first.

Custom domains on this cluster also get certificates from `letsencrypt-dns`, so they must be in a zone the issuer can edit.

### Point DNS at the mini PC

In public DNS, add a wildcard record that points at the mini PC's LAN address:

```
*.office.example.com.  A  192.168.1.50
```

Anyone can look the record up, but only devices on the office network can connect to it.

Many routers have DNS rebinding protection, which drops public answers that point at a private address. Common examples are FRITZ!Box, OpenWrt (`rebind_protection` in dnsmasq), pfSense and OPNsense. Add `office.example.com` to the router's exceptions. Otherwise names under it do not resolve on the office network. You can also serve the record from the office's own DNS server instead.

### Install the member chart and connect

Install the chart with the wildcard Secret readable by the server:

```bash
helm install orchard-member oci://ghcr.io/hackclub/orchard/charts/orchard-member \
  --version <ORCHARD_VERSION> \
  --namespace orchard --create-namespace \
  --set clusterId=office \
  --set tenant.ingressClass=traefik \
  --set tenant.certClusterIssuer=letsencrypt-dns \
  --set wildcardTls.sourceNamespace=cert-manager \
  --set 'wildcardTls.secretNames={office-wildcard-tls}' \
  --set home.metricsRemoteWriteUrl=https://ingest.example.com/api/v1/write \
  --set home.logsUrl=https://ingest.example.com \
  --set-string home.ingestToken="$INGEST_TOKEN"
```

Build the kubeconfig with the commands the chart prints, and set `server` to `https://office-apiserver.tailscale.svc.cluster.local:6443`. Keep the CA from the token Secret. It is k3s's own CA, which signed the certificate with the new name.

Connect the cluster with the id `office`, and set these settings:

| Setting                        | Value                                    |
| ------------------------------ | ---------------------------------------- |
| Ingress class                  | `traefik`                                |
| Ingress controller namespaces  | `kube-system`                            |
| Certificate issuer             | `letsencrypt-dns`                        |
| Storage class                  | `local-path`                             |
| App domain                     | `office.example.com`                     |
| Wildcard certificates          | `office.example.com=office-wildcard-tls` |
| Wildcard certificate namespace | `cert-manager`                           |
| Public IP                      | `192.168.1.50`                           |
| Registry project               | `orchard-office`                         |
| Backup proxy                   | Your exposed backup proxy, if any        |

The cluster stays `connecting` until the self-test has proved that NetworkPolicy is enforced, then becomes `ready`.

### What the mini PC needs to reach

The mini PC needs no inbound connection from the internet. It makes these outbound connections:

- Tailscale's coordination servers and peers, for the tunnel that carries the home server's API traffic.
- The home registry, to pull images.
- The home ingest endpoint, for metrics and logs.
- Let's Encrypt and your DNS provider's API, for certificates.
- The backup proxy, if databases back up through it.
- Whatever the apps themselves call.
