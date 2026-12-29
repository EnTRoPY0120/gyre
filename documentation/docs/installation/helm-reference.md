---
sidebar_position: 2
---

# Helm Chart Reference

This guide provides a detailed reference for all configuration options available in the Gyre Helm chart.

## Global Parameters

| Parameter          | Description                                                                           | Default |
| ------------------ | ------------------------------------------------------------------------------------- | ------- |
| `nameOverride`     | Override chart name                                                                   | `""`    |
| `fullnameOverride` | Override fully qualified app name                                                     | `""`    |
| `origin`           | Public URL for `ORIGIN` and `BETTER_AUTH_URL`; must match `^https?://` when non-empty | `""`    |
| `replicaCount`     | Number of replicas (SQLite requires 1)                                                | `1`     |

`ORIGIN` and `BETTER_AUTH_URL` resolve in this order:

1. `origin` when non-empty
2. The first host of an enabled ingress: `https://` when `ingress.tls` is non-empty, otherwise `http://`
3. The first `gatewayApi.hostnames` entry of an enabled Gateway API route, using `gatewayApi.tls` to choose `http` vs `https`
4. `http://localhost:3000`, which matches `kubectl port-forward -n flux-system svc/gyre 3000:80`

Any other way of reaching Gyre, such as a LoadBalancer IP, a NodePort, or a different local port, must set `origin` to the exact URL in the browser. Otherwise admin form submissions fail with "Cross-site POST form submissions are forbidden" and SSO callbacks break.

The chart runs Gyre with `NODE_ENV=production`, so session cookies are always `Secure`. Gyre serves plain HTTP only; for any access other than `localhost`, terminate TLS at the ingress, gateway, or load balancer.

## Image Configuration

| Parameter          | Description                                | Default                    |
| ------------------ | ------------------------------------------ | -------------------------- |
| `image.repository` | Container image repository                 | `ghcr.io/entropy0120/gyre` |
| `image.tag`        | Container image tag (overrides appVersion) | `""`                       |
| `image.pullPolicy` | Image pull policy                          | `IfNotPresent`             |
| `imagePullSecrets` | Image pull secrets                         | `[]`                       |

## Service Account

| Parameter                    | Description                                       | Default |
| ---------------------------- | ------------------------------------------------- | ------- |
| `serviceAccount.create`      | Create service account                            | `true`  |
| `serviceAccount.automount`   | Automount SA token for in-cluster Kubernetes auth | `true`  |
| `serviceAccount.annotations` | SA annotations                                    | `{}`    |
| `serviceAccount.name`        | SA name (generated if empty)                      | `""`    |

## Service Configuration

| Parameter             | Description                                                   | Default     |
| --------------------- | ------------------------------------------------------------- | ----------- |
| `service.type`        | Kubernetes service type                                       | `ClusterIP` |
| `service.port`        | Service port                                                  | `80`        |
| `service.targetPort`  | Container port; also sets the container's `PORT` env var      | `3000`      |
| `service.nodePort`    | Fixed node port, used only when `service.type` is `NodePort`  | unset       |
| `service.annotations` | Service annotations, for example cloud load balancer settings | `{}`        |

## Ingress Configuration

| Parameter             | Description                 | Default         |
| --------------------- | --------------------------- | --------------- |
| `ingress.enabled`     | Enable ingress              | `false`         |
| `ingress.className`   | Ingress class name          | `""`            |
| `ingress.annotations` | Ingress annotations         | `{}`            |
| `ingress.hosts`       | Ingress hosts configuration | See values.yaml |
| `ingress.tls`         | Ingress TLS configuration   | `[]`            |

## Gateway API Configuration

| Parameter                | Description                                                                        | Default         |
| ------------------------ | ---------------------------------------------------------------------------------- | --------------- |
| `gatewayApi.enabled`     | Enable Gateway API HTTPRoute generation                                            | `false`         |
| `gatewayApi.annotations` | HTTPRoute annotations                                                              | `{}`            |
| `gatewayApi.parentRefs`  | Gateway parent references                                                          | `[]`            |
| `gatewayApi.hostnames`   | Hostnames used for HTTPRoute matching and ORIGIN derivation when `origin` is unset | See values.yaml |
| `gatewayApi.tls`         | Treat derived ORIGIN/BETTER_AUTH_URL as `https://` when the Gateway terminates TLS | `false`         |
| `gatewayApi.rules`       | Optional HTTPRoute rule overrides                                                  | `[]`            |

## Persistence

| Parameter                   | Description                                  | Default         |
| --------------------------- | -------------------------------------------- | --------------- |
| `persistence.enabled`       | Enable persistent storage                    | `true`          |
| `persistence.accessMode`    | PVC access mode                              | `ReadWriteOnce` |
| `persistence.size`          | PVC size                                     | `1Gi`           |
| `persistence.storageClass`  | Storage class name (unset = cluster default) | unset           |
| `persistence.annotations`   | PVC annotations                              | `{}`            |
| `persistence.existingClaim` | Use an existing PVC instead of creating one  | unset           |

## Pod Scheduling and Metadata

| Parameter                            | Description                                                      | Default |
| ------------------------------------ | ---------------------------------------------------------------- | ------- |
| `podAnnotations`                     | Annotations added to the pod                                     | `{}`    |
| `podLabels`                          | Labels added to the pod                                          | `{}`    |
| `nodeSelector`                       | Node selector                                                    | `{}`    |
| `tolerations`                        | Tolerations                                                      | `[]`    |
| `affinity`                           | Affinity rules                                                   | `{}`    |
| `hostNetwork`                        | Use the host network namespace                                   | `false` |
| `hostPID`                            | Use the host PID namespace                                       | `false` |
| `hostIPC`                            | Use the host IPC namespace                                       | `false` |
| `podDisruptionBudget.enabled`        | Create a PodDisruptionBudget                                     | `false` |
| `podDisruptionBudget.minAvailable`   | Minimum available pods; the PDB uses `1` when neither is set     | unset   |
| `podDisruptionBudget.maxUnavailable` | Maximum unavailable pods; cannot be combined with `minAvailable` | unset   |

With a single SQLite replica, a PDB with `minAvailable: 1` blocks voluntary evictions such as node drains.

## Security Context

| Parameter                                  | Description                | Default          |
| ------------------------------------------ | -------------------------- | ---------------- |
| `podSecurityContext.runAsNonRoot`          | Run as non-root            | `true`           |
| `podSecurityContext.runAsUser`             | User ID                    | `1001`           |
| `podSecurityContext.fsGroup`               | Filesystem group           | `1001`           |
| `podSecurityContext.seccompProfile.type`   | Seccomp profile            | `RuntimeDefault` |
| `securityContext.allowPrivilegeEscalation` | Allow privilege escalation | `false`          |
| `securityContext.capabilities.drop`        | Drop capabilities          | `["ALL"]`        |
| `securityContext.readOnlyRootFilesystem`   | Read-only root FS          | `true`           |

## Resource Limits

| Parameter                              | Description               | Default |
| -------------------------------------- | ------------------------- | ------- |
| `resources.limits.cpu`                 | CPU limit                 | `500m`  |
| `resources.limits.memory`              | Memory limit              | `1Gi`   |
| `resources.limits.ephemeral-storage`   | Ephemeral storage limit   | `1Gi`   |
| `resources.requests.cpu`               | CPU request               | `100m`  |
| `resources.requests.memory`            | Memory request            | `128Mi` |
| `resources.requests.ephemeral-storage` | Ephemeral storage request | `256Mi` |

## Health Checks

| Parameter                            | Description       | Default          |
| ------------------------------------ | ----------------- | ---------------- |
| `livenessProbe.httpGet.path`         | Liveness path     | `/api/v1/health` |
| `livenessProbe.httpGet.port`         | Liveness port     | `http`           |
| `livenessProbe.initialDelaySeconds`  | Initial delay     | `30`             |
| `livenessProbe.periodSeconds`        | Check period      | `30`             |
| `livenessProbe.timeoutSeconds`       | Timeout           | `10`             |
| `livenessProbe.failureThreshold`     | Failure threshold | `3`              |
| `readinessProbe.httpGet.path`        | Readiness path    | `/api/v1/ready`  |
| `readinessProbe.httpGet.port`        | Readiness port    | `http`           |
| `readinessProbe.initialDelaySeconds` | Initial delay     | `10`             |
| `readinessProbe.periodSeconds`       | Check period      | `10`             |
| `readinessProbe.timeoutSeconds`      | Timeout           | `5`              |
| `readinessProbe.failureThreshold`    | Failure threshold | `3`              |

The probes use the named container port `http`, which follows `service.targetPort`. `/api/v1/ready` stays unavailable until Gyre initialization completes and remains unavailable after fatal startup failures.

## RBAC

| Parameter                                        | Description                                                                                         | Default |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------- | ------- |
| `rbac.create`                                    | Create RBAC resources                                                                               | `true`  |
| `rbac.clusterRole.create`                        | Create ClusterRole                                                                                  | `true`  |
| `rbac.clusterRole.readOnly`                      | Grant only `get`, `list`, and `watch`; set `false` to add `create`, `update`, `patch`, and `delete` | `true`  |
| `rbac.clusterRole.rules`                         | Additional RBAC rules                                                                               | `[]`    |
| `rbac.clusterRole.managedObjects.enabled`        | Read the objects Kustomizations and HelmReleases manage (see below)                                 | `false` |
| `rbac.clusterRole.managedObjects.extraResources` | More kinds to read when `managedObjects.enabled` is on: a list of `{apiGroups, resources}`          | `[]`    |
| `rbac.clusterRole.diffPreview.enabled`           | Let the Diff tab compare workloads, Services and ConfigMaps (see below)                             | `false` |

With the default `readOnly: true`, creating, editing, deleting, reconciling, suspending, and resuming resources from the UI fail with `403 Permission denied`.

### Managed objects

Gyre shows the objects each Kustomization and HelmRelease applied, with their live health. By default the ClusterRole can read Namespaces, Events, Pods, Services, ConfigMaps, Deployments, StatefulSets, DaemonSets, ReplicaSets and every Flux kind, so other kinds show as "no access".

`rbac.clusterRole.managedObjects.enabled: true` adds `get`, `list` and `watch`, never writes, on:

- core: ServiceAccounts, PersistentVolumeClaims, PersistentVolumes, ReplicationControllers, ResourceQuotas, LimitRanges, Endpoints, PodTemplates
- `discovery.k8s.io`: EndpointSlices
- `apiregistration.k8s.io`: APIServices
- `node.k8s.io`: RuntimeClasses
- `batch`: Jobs, CronJobs
- `autoscaling`: HorizontalPodAutoscalers
- `policy`: PodDisruptionBudgets
- `networking.k8s.io`: Ingresses, IngressClasses, NetworkPolicies
- `rbac.authorization.k8s.io`: Roles, RoleBindings, ClusterRoles, ClusterRoleBindings
- `apiextensions.k8s.io`: CustomResourceDefinitions
- `admissionregistration.k8s.io`: mutating and validating webhook configurations
- `storage.k8s.io`: StorageClasses, CSIDrivers
- `scheduling.k8s.io`: PriorityClasses

Secrets are never granted. Gyre lists them by name from the inventory and does not read them. To read CRDs your apps ship, add them to `extraResources`. These rules are read-only too. The schema accepts only plain resource names: it rejects `secrets`, `*` and sub-resources such as `pods/exec` or `nodes/proxy`, which can run commands even with `get`. Setting `extraResources` without `enabled: true` fails the install:

```yaml
rbac:
  clusterRole:
    managedObjects:
      enabled: true
      extraResources:
        - apiGroups: ['cert-manager.io']
          resources: ['certificates', 'issuers']
```

Anyone who can see a Kustomization or HelmRelease in Gyre can see the objects it manages, even in namespaces their Gyre policies do not cover. For remote clusters, the kubeconfig's own permissions decide what Gyre can read.

### Diff preview

The Diff tab of a Kustomization compares what Git describes with what runs in the cluster. For an exact answer, Gyre sends the Git version to Kubernetes as a server-side dry run, which saves nothing. Kubernetes still asks for the `patch` permission, so by default the tab says that Gyre is not allowed to preview these resources. `readOnly: false` does not change that, because it only covers Flux resources.

`rbac.clusterRole.diffPreview.enabled: true` adds `patch` on Deployments, StatefulSets, DaemonSets, Services and ConfigMaps:

```yaml
rbac:
  clusterRole:
    diffPreview:
      enabled: true
```

**This is a powerful permission.** Kubernetes has no permission for dry runs only, so `patch` also allows real edits, in every namespace. Anyone who takes over the Gyre pod or its ServiceAccount token could run code in your workloads and gain control of the cluster. Turn it on only if you would trust Gyre with `cluster-admin`.

To compare other kinds, grant `get` and `patch` on them with `rbac.clusterRole.rules`:

```yaml
rbac:
  clusterRole:
    rules:
      - apiGroups: ['networking.k8s.io']
        resources: ['ingresses']
        verbs: ['get', 'patch']
```

Gyre never compares Secrets. A resource that is in Git but not in the cluster shows as new.

What a user sees also depends on their Gyre policies:

- The running version of a resource shows once Flux has applied it for this Kustomization, or when the user's policies let them read that kind in its namespace. Cluster-scoped kinds need a policy that reads everything in the cluster. Otherwise only the Git version shows.
- A source in another namespace needs read access there, unless Flux has already applied the source's current revision with the current version of the Kustomization.

Gyre cannot preview a Kustomization that loads remote files, such as `https://` entries in `resources`, deploys to another cluster with `spec.kubeConfig`, or has links in its source. The tab says which of these applies.

Gyre builds one preview at a time. A build can use up to 384 MiB of memory and 30 seconds; the tab shows an error when it needs more.

Variables from ConfigMaps in `substituteFrom` are filled in when the user may read ConfigMaps in the Kustomization's namespace. Secrets are never read: a resource that uses a variable which a Secret can define is listed, but not compared. In Flux, a later entry of `substituteFrom` replaces an earlier one. The variables of a ConfigMap are therefore only certain when it comes after the Secrets, so that order lets Gyre compare more resources.

#### Diff preview of remote clusters

The kubeconfig of a remote cluster needs the permissions above, and one more. Gyre cannot reach the source-controller of another cluster directly, so it downloads the source through that cluster's Kubernetes API server:

```yaml
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: gyre-source-download
  namespace: flux-system
rules:
  - apiGroups: ['']
    resources: ['services/proxy']
    resourceNames: ['source-controller:80']
    verbs: ['get']
```

Create it in the remote cluster with a RoleBinding to the user or ServiceAccount of the kubeconfig. It gives access to every source that Flux has downloaded there. `FLUX_NAMESPACE` and `FLUX_SOURCE_CONTROLLER_SERVICE` apply to all clusters: if you changed them, use your values in `namespace` and `resourceNames`.

The API server of the remote cluster must also be able to reach the source-controller on port 9090. Flux's default NetworkPolicy `allow-egress` only admits pods from Flux's own namespace, and some network plugins apply it to the API server too. The Diff tab then fails with a timeout, and the remote cluster needs a NetworkPolicy that allows this port.

In its own cluster, Gyre downloads directly from the source-controller and does not need this Role. If that download fails, check that network policies allow it. The chart's own policy does, unless you turned off `networkPolicy.egress.fluxSourceController.enabled`.

## Admin Configuration

| Parameter            | Description                                                                    | Default                     |
| -------------------- | ------------------------------------------------------------------------------ | --------------------------- |
| `admin.autoGenerate` | Create the admin password Secret (24 random alphanumeric characters) if absent | `true`                      |
| `admin.secretName`   | Admin password Secret name, passed to Gyre as `GYRE_ADMIN_SECRET_NAME`         | `gyre-initial-admin-secret` |

The Secret owns the in-cluster `admin` password. It cannot be changed in the UI; update the Secret's `password` key and restart the pod. See [Cannot Login](../troubleshooting.md#cannot-login).

## Authentication

| Parameter                      | Description                                                                                                                               | Default |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| `auth.localLoginEnabled`       | Allow local username/password sign-in                                                                                                     | `true`  |
| `auth.allowSignup`             | Create users on first SSO sign-in; when `false`, only existing users can sign in                                                          | `false` |
| `auth.domainAllowlist`         | Email domains allowed for SSO sign-up (empty = all). The IdP must mark the email verified unless the provider sets `trustUnverifiedEmail` | `[]`    |
| `auth.providers`               | SSO providers to seed at startup; see below                                                                                               | `[]`    |
| `auth.providersExistingSecret` | Secret with provider client secrets; required when `auth.providers` is set                                                                | `""`    |

Each `auth.providers` entry accepts these fields. Seeded providers are created if no provider with the same name exists; later changes in the admin UI are not overwritten.

| Field                                                    | Description                                                                                                                                                            | Default                         |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| `name`                                                   | Display name; also determines the client secret key (required)                                                                                                         |                                 |
| `type`                                                   | `oidc`, `oauth2-github`, `oauth2-google`, `oauth2-gitlab`, or `oauth2-generic` (required)                                                                              |                                 |
| `clientId`                                               | OAuth client ID (required)                                                                                                                                             |                                 |
| `enabled`                                                | Show the provider on the login page                                                                                                                                    | `true`                          |
| `issuerUrl`                                              | OIDC issuer; required for `oidc` and `oauth2-generic`. For `oauth2-gitlab`, the GitLab base URL                                                                        | `https://gitlab.com` for GitLab |
| `authorizationUrl`, `tokenUrl`, `userInfoUrl`, `jwksUrl` | Accepted and stored; endpoints are discovered from `issuerUrl`                                                                                                         |                                 |
| `autoProvision`                                          | Create a Gyre user on first sign-in                                                                                                                                    | `true`                          |
| `trustUnverifiedEmail`                                   | With `auth.domainAllowlist` set, provision users whose email the IdP doesn't mark verified. Only for IdPs that never send `email_verified`, such as Microsoft Entra ID | `false`                         |
| `defaultRole`                                            | `viewer` or `editor`: the role of new users, and of users in no mapped group. `admin` counts as `editor` here; grant it with `roleMapping`                             | `viewer`                        |
| `roleClaim`                                              | Claim holding group or role names, for example `groups`; use dots for a nested one, such as `realm_access.roles`                                                       | `groups`                        |
| `roleMapping`                                            | Map of role to claim values, as an object or JSON string. Sets the role at every sign-in; without it, a role changed in Gyre stays                                     |                                 |
| `usernameClaim`                                          | Claim used for the username                                                                                                                                            | `preferred_username`            |
| `emailClaim`                                             | Claim used for the email address                                                                                                                                       | `email`                         |
| `scopes`                                                 | Space-separated scopes. For `oauth2-gitlab`, Gyre adds `read_user`, or `read_api` with a `roleMapping`; allow it in the GitLab application                             | `openid profile email`          |
| `usePkce`                                                | Deprecated and ignored; PKCE is always on                                                                                                                              |                                 |

Register `<ORIGIN>/api/v1/auth/<providerId>/callback` as the redirect URI at the identity provider. A seeded provider's ID has the form `provider-<16 hex characters>` and is assigned when Gyre first starts. **Admin → Auth Providers** shows each provider's full callback URL with a copy button.

## Metrics & Monitoring

| Parameter                                 | Description                                         | Default        |
| ----------------------------------------- | --------------------------------------------------- | -------------- |
| `metrics.enabled`                         | Deprecated and ignored; `/metrics` is always served | `true`         |
| `metrics.existingSecret`                  | Secret containing `GYRE_METRICS_TOKEN`              | `gyre-metrics` |
| `metrics.autoGenerate`                    | Generate the metrics Secret if absent               | `true`         |
| `metrics.serviceMonitor.enabled`          | Create a Prometheus ServiceMonitor                  | `false`        |
| `metrics.serviceMonitor.interval`         | Scraping interval                                   | `30s`          |
| `metrics.serviceMonitor.path`             | Metrics path                                        | `/metrics`     |
| `metrics.serviceMonitor.additionalLabels` | Additional labels for ServiceMonitor                | `{}`           |

`/metrics` requires `Authorization: Bearer $GYRE_METRICS_TOKEN`; a signed-in admin can also open it. The ServiceMonitor sends the token from the `GYRE_METRICS_TOKEN` key of `metrics.existingSecret` through `authorization.credentials`; the Prometheus Operator reads it from the release namespace. With the NetworkPolicy enabled, Prometheus also needs an ingress rule; see the example below.

## Network Policy

| Parameter                                             | Description                                                                     | Default       |
| ----------------------------------------------------- | ------------------------------------------------------------------------------- | ------------- |
| `networkPolicy.enabled`                               | Enable NetworkPolicy                                                            | `true`        |
| `networkPolicy.dnsNamespace`                          | Namespace of the `k8s-app: kube-dns` pods allowed for DNS egress                | `kube-system` |
| `networkPolicy.apiServerNamespace`                    | Deprecated fallback namespace for Kubernetes API egress                         | `default`     |
| `networkPolicy.ingress.podSelector`                   | Pods allowed to reach Gyre                                                      | `{}`          |
| `networkPolicy.ingress.namespaceSelector`             | Namespaces allowed to reach Gyre; combined with `podSelector` when both are set | `{}`          |
| `networkPolicy.ingress.additionalRules`               | Additional ingress rules                                                        | `[]`          |
| `networkPolicy.egress.apiServer.namespaceSelector`    | Namespace selector for Kubernetes API egress targets                            | `{}`          |
| `networkPolicy.egress.apiServer.podSelector`          | Optional pod selector paired with the API-server namespace selector             | `{}`          |
| `networkPolicy.egress.apiServer.ipBlocks`             | CIDRs for Kubernetes API endpoints                                              | `[]`          |
| `networkPolicy.egress.apiServer.ports`                | Allowed TCP ports for Kubernetes API egress                                     | `[443,6443]`  |
| `networkPolicy.egress.fluxSourceController.enabled`   | Allow egress to the Flux source-controller for artifact and diff fetches        | `true`        |
| `networkPolicy.egress.fluxSourceController.namespace` | Namespace of the Flux source-controller                                         | `flux-system` |
| `networkPolicy.egress.fluxSourceController.port`      | source-controller container port                                                | `9090`        |
| `networkPolicy.egress.additionalRules`                | Additional egress rules                                                         | `[]`          |

The default policy allows:

- **Ingress:** nothing. `kubectl port-forward` still works because it bypasses NetworkPolicy. An ingress controller, gateway, load balancer, or Prometheus needs `networkPolicy.ingress.podSelector` and/or `namespaceSelector`, or `additionalRules`. A `namespaceSelector` alone allows all pods in the matching namespaces. Rules from selectors allow TCP `service.targetPort` (3000).
- **DNS egress** to `kube-dns` in `networkPolicy.dnsNamespace`.
- **Kubernetes API egress.** When `networkPolicy.egress.apiServer` has no targets, the chart looks up the `default/kubernetes` Endpoints at install time and allows those IPs on `networkPolicy.egress.apiServer.ports`. If the lookup returns nothing, as with `helm template` or tools without cluster access, it falls back to the deprecated `apiServerNamespace` rule. Managed control planes whose endpoint IP can change should set `networkPolicy.egress.apiServer.ipBlocks`.
- **Flux source-controller egress** to pods labelled `app: source-controller` in `networkPolicy.egress.fluxSourceController.namespace` on `networkPolicy.egress.fluxSourceController.port`.

Everything else is denied, including SSO providers (GitHub, Google, GitLab, your OIDC issuer) and the API servers of remote clusters added in Gyre.

Allow ingress-nginx:

```yaml
networkPolicy:
  ingress:
    namespaceSelector:
      matchLabels:
        kubernetes.io/metadata.name: ingress-nginx
    podSelector:
      matchLabels:
        app.kubernetes.io/name: ingress-nginx
```

Allow Prometheus in the `monitoring` namespace:

```yaml
networkPolicy:
  ingress:
    additionalRules:
      - from:
          - namespaceSelector:
              matchLabels:
                kubernetes.io/metadata.name: monitoring
            podSelector:
              matchLabels:
                app.kubernetes.io/name: prometheus
        ports:
          - protocol: TCP
            port: 3000
```

Allow outbound HTTPS for SSO providers and remote cluster API servers. Replace `0.0.0.0/0` with tighter CIDRs when you know them, and add other ports such as 6443 if a remote API server uses them:

```yaml
networkPolicy:
  egress:
    additionalRules:
      - to:
          - ipBlock:
              cidr: 0.0.0.0/0
        ports:
          - protocol: TCP
            port: 443
```

## Application Configuration

| Parameter                    | Description                                                         | Default |
| ---------------------------- | ------------------------------------------------------------------- | ------- |
| `config.create`              | Create ConfigMap for app configuration                              | `true`  |
| `config.pollIntervalMs`      | Kubernetes API polling interval (ms)                                | `5000`  |
| `config.heartbeatIntervalMs` | SSE heartbeat interval (ms)                                         | `30000` |
| `config.dashboardCacheTtlMs` | Dashboard cache TTL (ms)                                            | `30000` |
| `config.settlingPeriodMs`    | Settling period for ADDED events (ms)                               | `30000` |
| `config.bodySizeLimit`       | Adapter request-body ceiling (`N`, `NK`, `NM`, `NG`, or `Infinity`) | `500M`  |
| `config.additionalConfig`    | Additional environment variables (key/value)                        | `{}`    |

Helm config keys map to these runtime env vars:

| Helm key                     | Environment variable            |
| ---------------------------- | ------------------------------- |
| `config.pollIntervalMs`      | `GYRE_POLL_INTERVAL_MS`         |
| `config.heartbeatIntervalMs` | `GYRE_HEARTBEAT_INTERVAL_MS`    |
| `config.dashboardCacheTtlMs` | `GYRE_DASHBOARD_CACHE_TTL_MS`   |
| `config.settlingPeriodMs`    | `GYRE_SETTLING_PERIOD_MS`       |
| `config.bodySizeLimit`       | `BODY_SIZE_LIMIT`               |
| `config.additionalConfig`    | Pass-through key/value env vars |

`config.additionalConfig` is rejected at render time when it contains a chart-owned env var. The reserved names are `DATABASE_URL`, `NODE_ENV`, `PORT`, `ORIGIN`, `BETTER_AUTH_URL`, `BODY_SIZE_LIMIT`, `GYRE_POLL_INTERVAL_MS`, `GYRE_HEARTBEAT_INTERVAL_MS`, `GYRE_DASHBOARD_CACHE_TTL_MS`, `GYRE_SETTLING_PERIOD_MS`, `GYRE_ADMIN_SECRET_NAME`, `GYRE_ENCRYPTION_KEY`, `AUTH_ENCRYPTION_KEY`, `BACKUP_ENCRYPTION_KEY`, `BETTER_AUTH_SECRET`, `GYRE_METRICS_TOKEN`, `GYRE_AUTH_LOCAL_LOGIN_ENABLED`, `GYRE_AUTH_ALLOW_SIGNUP`, `GYRE_AUTH_DOMAIN_ALLOWLIST`, `GYRE_AUTH_PROVIDERS`, and any `GYRE_AUTH_PROVIDER_*_CLIENT_SECRET`. Use the matching chart value or secret setting instead. `config.additionalConfig` is only applied when `config.create` is `true`.

## Encryption Configuration

| Parameter                     | Description                                                                 | Default           |
| ----------------------------- | --------------------------------------------------------------------------- | ----------------- |
| `encryption.existingSecret`   | Secret with the encryption keys                                             | `gyre-encryption` |
| `encryption.autoGenerate`     | Generate the encryption Secret if absent                                    | `true`            |
| `encryption.allowInline`      | Create the Secret from the inline keys below when `existingSecret` is empty | `false`           |
| `encryption.gyreKey`          | Deprecated. Inline key for encrypting cluster kubeconfigs                   | `""`              |
| `encryption.authKey`          | Deprecated. Inline key for encrypting OAuth client secrets                  | `""`              |
| `encryption.backupKey`        | Deprecated. Inline key for encrypting backup files                          | `""`              |
| `encryption.betterAuthSecret` | Deprecated. Inline Better Auth session signing secret                       | `""`              |

`encryption.existingSecret` must include all of:

- `GYRE_ENCRYPTION_KEY`
- `AUTH_ENCRYPTION_KEY`
- `BACKUP_ENCRYPTION_KEY`
- `BETTER_AUTH_SECRET`

When `encryption.autoGenerate` is enabled, the chart creates the referenced Secret if it does not exist. It generates all four keys, never overwrites an existing Secret, and retains a generated Secret when the Helm release is uninstalled. The same behavior applies to `metrics.autoGenerate` and `metrics.existingSecret`.

The inline keys are used only when the chart creates the Secret for the first time: with `autoGenerate` and no existing Secret, or with `allowInline: true` and an empty `existingSecret` (all four keys required). Once the Secret exists, changing them has no effect. On first install, `gyreKey`, `authKey`, and `backupKey` must be 64-character hex strings (`openssl rand -hex 32`), and `betterAuthSecret` must be at least 32 characters and differ from the other three. Inline values are visible in `helm get values` and the release history; prefer an externally managed Secret.

Generated encryption keys are stored in Kubernetes and Helm release state. Back them up securely; losing them makes encrypted cluster credentials, OAuth secrets, and backups unreadable. Production installations may disable auto-generation and use Secrets managed by an external secret system.

## Auth Provider Secret Convention

`auth.providers` entries are metadata-only and must not include `clientSecret`.
When `auth.providers` is non-empty, `auth.providersExistingSecret` is required.
Each provider secret must use the provider-name convention shared by Helm and the runtime:

- Secret key format: `PROVIDER_<SANITIZED_PROVIDER_NAME>_CLIENT_SECRET`
- Env var format: `GYRE_AUTH_PROVIDER_<SANITIZED_PROVIDER_NAME>_CLIENT_SECRET`
- Sanitization: uppercase the provider name and replace every non-`[A-Z0-9]` character with `_`

Examples:

- `GitHub` -> `PROVIDER_GITHUB_CLIENT_SECRET`
- `Corporate SSO` -> `PROVIDER_CORPORATE_SSO_CLIENT_SECRET`
- `oauth2.generic` -> `PROVIDER_OAUTH2_GENERIC_CLIENT_SECRET`

## Upgrade Procedure

To upgrade Gyre, keep the existing encryption Secret and its values. When the chart manages the Secret, it preserves the generated values across upgrades. When using an externally managed Secret, ensure it contains all four required encryption keys before upgrading.

`BETTER_AUTH_SECRET` must differ from `AUTH_ENCRYPTION_KEY`, `GYRE_ENCRYPTION_KEY`, and `BACKUP_ENCRYPTION_KEY`. Changing this signing secret invalidates existing Better Auth sessions, so users must sign in again.

```bash
helm upgrade gyre oci://ghcr.io/entropy0120/charts/gyre \
  --namespace flux-system
```

### Upgrading from 0.8.x to 0.9.0

0.9.0 contains security fixes, so upgrade soon. Read these points first:

- **Back up first**, as before every upgrade.
- **Review your access policies.** Policies limited to one resource type had no effect when they were created in the UI. They work now, so they start to grant access. Also, 0.8.x gave users the default policies of their role again at each SSO sign-in and restart. 0.9.0 no longer does that, but policies that came back before the upgrade stay until you remove them.
- **Clusters.** An uploaded kubeconfig must hold its own credentials, such as a ServiceAccount token or embedded certificates. Clusters whose kubeconfig runs a command (`exec`), points to files, or uses an auth provider other than plain `oidc` stop connecting. Upload a new kubeconfig for them. The connection test in **Admin → Clusters** shows the reason.
- **Domain allowlist.** With `auth.domainAllowlist` set, new SSO users need an email that the identity provider marks as verified. If yours never does, as Microsoft Entra ID, set `trustUnverifiedEmail` for that provider. Existing users are not affected.
- **SSO roles.** Without a role mapping, a role that an admin changes in Gyre now stays. With one, the provider still sets the role at every sign-in.
- **Sessions.** Changing a password signs the user out everywhere else. A new password in the admin Secret ends the `admin` user's sessions at the next restart.
- **Metrics.** `/metrics` needs the bearer token or the admin role. A policy with the `admin` action is no longer enough.
- **Diff tab.** The preview needs the `patch` permission, which the chart does not grant by default. See [Diff preview](#diff-preview) before you turn on `rbac.clusterRole.diffPreview.enabled`: it is almost as powerful as `cluster-admin`. Kustomizations that load remote files have no preview.
- **Managed objects.** The new tab shows Deployments, Services and other common kinds without any change. Set `rbac.clusterRole.managedObjects.enabled` to give Gyre read access to more kinds.

### Upgrading from 0.7.x to 0.8.0

- **Back up first.** On first start, 0.8.0 drops the unused `auth_providers.use_pkce` column. 0.7.x cannot run against the migrated database, so going back requires restoring the pre-upgrade backup.
- **Reserved keys.** `config.additionalConfig` can no longer set `PORT` or `GYRE_ADMIN_SECRET_NAME`; `helm upgrade` fails until you remove them. Use `service.targetPort` and `admin.secretName` instead.
- **Custom `admin.secretName`.** 0.7.x ignored it and used `gyre-initial-admin-secret`. 0.8.0 reads the configured Secret, so the in-cluster admin password becomes the one stored there.
- **Origin fallback.** Without `origin` or an ingress or gateway hostname, `ORIGIN` is now `http://localhost:3000` instead of the in-cluster Service URL. If users reach Gyre through a LoadBalancer IP or NodePort, set `origin`.
- **NetworkPolicy.** With `networkPolicy.egress.apiServer` unset, API server egress now allows the `default/kubernetes` Endpoints IPs, and a new rule allows the Flux source-controller. Explicit `apiServer` targets are unchanged.
- **SSO.** Sign-in now sends the absolute redirect URI `<origin>/api/v1/auth/<providerId>/callback`; make sure the identity provider has exactly that URL registered.
- **Deprecated values.** `auth.providers[].usePkce` (PKCE is always on) and `metrics.enabled` (`/metrics` is always served and token-protected) are accepted and ignored.

### Upgrade with Backup

Back up the database first. In **Admin → Backups**, select **Create Backup** and download the new file. The backup is stored on the Gyre volume, encrypted with `BACKUP_ENCRYPTION_KEY`, and can be restored from the same page.

From the command line, take a consistent online copy with SQLite's backup API and copy it out. Do not copy `/data/gyre.db` alone: recent writes can still be in `gyre.db-wal`.

```bash
# 1. Back up the database
kubectl exec -n flux-system deploy/gyre -- node -e "require('better-sqlite3')('/data/gyre.db',{readonly:true}).backup('/data/gyre-pre-upgrade.db').then(()=>console.log('backup written'))"
POD=$(kubectl get pod -n flux-system -l app.kubernetes.io/name=gyre -o jsonpath='{.items[0].metadata.name}')
kubectl cp flux-system/$POD:/data/gyre-pre-upgrade.db ./gyre-backup-$(date +%Y%m%d).db

# 2. Perform upgrade
helm upgrade gyre oci://ghcr.io/entropy0120/charts/gyre --namespace flux-system

# 3. Verify
kubectl rollout status deployment/gyre -n flux-system
```

### Rollback

Gyre can run one-way database migrations at startup. After rolling back to an older chart, restore the database you backed up before the upgrade; an older release may not start against a migrated database.

```bash
# View history
helm history gyre -n flux-system

# Rollback to previous version
helm rollback gyre -n flux-system

# Rollback to specific revision
helm rollback gyre 2 -n flux-system
```

## Troubleshooting

Common Helm installation issues:

### Pod Not Starting

**Symptoms**: Pod stuck in `Pending`, `CrashLoopBackOff`, `CreateContainerConfigError`, or `ImagePullBackOff`

```bash
# Check pod status
kubectl get pods -n flux-system -l app.kubernetes.io/name=gyre

# Describe pod for events
kubectl describe pod -n flux-system -l app.kubernetes.io/name=gyre

# Check logs
kubectl logs -n flux-system -l app.kubernetes.io/name=gyre --tail=100
```

**Common Issues**:

- PVC not bound: Check `StorageClass` and `PV` availability.
- Image pull errors: Verify `image.repository` and `imagePullSecrets`.
- `CreateContainerConfigError`: a referenced Secret or key is missing, for example `encryption.existingSecret`, `metrics.existingSecret`, or `auth.providersExistingSecret`.
- Insufficient resources: Check node capacity.

### Database Issues

**Check PVC status**:

```bash
kubectl get pvc -n flux-system
kubectl describe pvc gyre-data -n flux-system
```

### RBAC Permission Errors

**Test ServiceAccount permissions**:

```bash
# Check if SA can list FluxCD resources
kubectl auth can-i list gitrepositories.source.toolkit.fluxcd.io \
  --as=system:serviceaccount:flux-system:gyre \
  --all-namespaces
```

## Backup and Restore

### Automated Backup Script

```bash
#!/bin/bash
# backup-gyre.sh

NAMESPACE="flux-system"
BACKUP_DIR="./backups"
DATE=$(date +%Y%m%d-%H%M%S)

mkdir -p $BACKUP_DIR

POD=$(kubectl get pod -n $NAMESPACE -l app.kubernetes.io/name=gyre -o jsonpath='{.items[0].metadata.name}')

if [ -z "$POD" ]; then
  echo "Error: No Gyre pod found"
  exit 1
fi

echo "Backing up database from pod: $POD"
# Online copy that includes data still in the WAL file
kubectl exec -n $NAMESPACE $POD -- node -e "require('better-sqlite3')('/data/gyre.db',{readonly:true}).backup('/data/gyre-cli-backup.db').then(()=>console.log('backup written'))"
kubectl cp $NAMESPACE/$POD:/data/gyre-cli-backup.db $BACKUP_DIR/gyre-$DATE.db
kubectl exec -n $NAMESPACE $POD -- rm -f /data/gyre-cli-backup.db

echo "Backup completed: $BACKUP_DIR/gyre-$DATE.db"

# Keep only last 10 backups
ls -t $BACKUP_DIR/gyre-*.db | tail -n +11 | xargs -r rm
```

### Restore from Backup

In **Admin → Backups**, uploaded SQLite backups are checked in an isolated temporary file and upgraded with the same migrations used at startup. Supported layouts include the current schema, accounts from before issuer fields were introduced, and legacy password/SSO tables. Invalid or unsupported schemas, broken foreign-key references, and corrupt databases are rejected before creating the safety backup or replacing live data.

Only one restore can run at a time. After validation, Gyre creates a safety backup and atomically replaces the live database. A busy checkpoint or failed swap aborts the restore. Restart Gyre after a successful restore. Keep the original encryption keys to read the restored encrypted credentials and encrypted backup files.

Prefer restoring through **Admin → Backups**. The following manual procedure is for a compatible, decrypted SQLite backup. It removes the old `gyre.db-wal` and `gyre.db-shm` files; leaving them next to the restored database can corrupt it or replay old writes.

```bash
#!/bin/bash
# restore-gyre.sh

NAMESPACE="flux-system"
BACKUP_FILE=$1
PVC_NAME="gyre-data" # Adjust if your PVC name is different

if [ -z "$BACKUP_FILE" ]; then
  echo "Usage: $0 <backup-file>"
  exit 1
fi

if [ ! -f "$BACKUP_FILE" ]; then
  echo "Error: Backup file $BACKUP_FILE not found"
  exit 1
fi

# Scale down
echo "Scaling down Gyre deployment..."
kubectl scale deployment gyre -n $NAMESPACE --replicas=0
kubectl wait --for=delete pod -l app.kubernetes.io/name=gyre -n $NAMESPACE --timeout=60s

# Create helper pod to mount the PVC
echo "Creating restore helper pod..."
cat <<EOF | kubectl apply -f -
apiVersion: v1
kind: Pod
metadata:
  name: gyre-restore-helper
  namespace: $NAMESPACE
spec:
  # Match the Gyre pod's user so the restored database stays writable by Gyre.
  securityContext:
    runAsNonRoot: true
    runAsUser: 1001
    runAsGroup: 1001
    fsGroup: 1001
    seccompProfile:
      type: RuntimeDefault
  containers:
  - name: helper
    image: alpine:3.23
    securityContext:
      allowPrivilegeEscalation: false
      capabilities:
        drop: ["ALL"]
    command: ["sleep", "3600"]
    volumeMounts:
    - name: data
      mountPath: /data
  volumes:
  - name: data
    persistentVolumeClaim:
      claimName: $PVC_NAME
EOF

kubectl wait --for=condition=ready pod gyre-restore-helper -n $NAMESPACE --timeout=60s

# Restore database and remove stale WAL/SHM files
echo "Copying database file..."
kubectl exec -n $NAMESPACE gyre-restore-helper -- rm -f /data/gyre.db-wal /data/gyre.db-shm
kubectl cp $BACKUP_FILE $NAMESPACE/gyre-restore-helper:/data/gyre.db

# Cleanup helper
echo "Removing helper pod..."
kubectl delete pod gyre-restore-helper -n $NAMESPACE

# Scale up
echo "Scaling up Gyre deployment..."
kubectl scale deployment gyre -n $NAMESPACE --replicas=1
kubectl wait --for=condition=ready pod -l app.kubernetes.io/name=gyre -n $NAMESPACE --timeout=120s

echo "Database restored successfully from: $BACKUP_FILE"
```
