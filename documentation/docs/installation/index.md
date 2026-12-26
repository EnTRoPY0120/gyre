---
sidebar_position: 3
---

# Installation

Production deployments run in-cluster. The Helm chart creates and retains encryption and metrics Secrets on first install. Keep these Secrets and persistent data across upgrades; changing encryption keys can make stored data unreadable. For production environments with managed secrets, configure `encryption.existingSecret` and `metrics.existingSecret`.

The example pins a chart version for reproducible installs. Check the [latest release](https://github.com/entropy0120/gyre/releases/latest) and update the version as needed.

Gyre needs Flux 2.7 or newer. Older versions serve some kinds only in an older API version, and Gyre then shows none of them: `OCIRepository` before Flux 2.6, and `ImageRepository`, `ImagePolicy` and `ImageUpdateAutomation` before Flux 2.7.

## Helm

```sh
helm install gyre oci://ghcr.io/entropy0120/charts/gyre \
  --version 0.9.0 \
  --namespace flux-system \
  --create-namespace
```

Use `helm upgrade` for subsequent chart updates. See the [Helm reference](./helm-reference.md) for values and the [production access guide](./production-access.md) for ingress and load balancers.

Before you expose Gyre or use it to change resources, check these defaults:

- **Read-only Kubernetes access.** `rbac.clusterRole.readOnly` defaults to `true`, so the ServiceAccount can only get, list, and watch. Creating, editing, deleting, reconciling, suspending, or resuming resources from the UI fails with `403 Permission denied` until you set `rbac.clusterRole.readOnly: false`.
- **NetworkPolicy.** `networkPolicy.enabled` defaults to `true`. It allows no inbound traffic except `kubectl port-forward`, which bypasses NetworkPolicy. An ingress controller, gateway, load balancer, or Prometheus needs a rule in `networkPolicy.ingress`. SSO providers and remote clusters need rules in `networkPolicy.egress.additionalRules`. See [Network Policy](./helm-reference.md#network-policy).
- **Origin.** Without an ingress or gateway hostname, the chart sets `ORIGIN` to `http://localhost:3000`, which matches the port-forward below. Any other URL needs `origin` set to the exact browser URL. Session cookies are `Secure`, so access through anything other than `localhost` needs HTTPS. See the [production access guide](./production-access.md).

## Flux GitOps

Add an `OCIRepository` and `HelmRelease` to the repository Flux reconciles. Set `ref.tag` to the release version:

```yaml
apiVersion: source.toolkit.fluxcd.io/v1
kind: OCIRepository
metadata:
  name: gyre
  namespace: flux-system
spec:
  interval: 1h
  url: oci://ghcr.io/entropy0120/charts/gyre
  layerSelector:
    mediaType: application/vnd.cncf.helm.chart.content.v1.tar+gzip
    operation: copy
  ref:
    tag: 0.9.0
---
apiVersion: helm.toolkit.fluxcd.io/v2
kind: HelmRelease
metadata:
  name: gyre
  namespace: flux-system
spec:
  interval: 1h
  chartRef:
    kind: OCIRepository
    name: gyre
    namespace: flux-system
```

## Local development and demos

For app development, use the [Development Guide](../development.md). To try Gyre against an existing cluster in Docker, use a flattened temporary kubeconfig copy so the container's non-root user can read it without changing the original file permissions:

```sh
# Create once and keep for container recreations.
if [ ! -f .env.gyre ]; then
  (umask 077; {
    echo "AUTH_ENCRYPTION_KEY=$(openssl rand -hex 32)"
    echo "GYRE_ENCRYPTION_KEY=$(openssl rand -hex 32)"
    echo "BACKUP_ENCRYPTION_KEY=$(openssl rand -hex 32)"
    echo "BETTER_AUTH_SECRET=$(openssl rand -hex 32)"
    echo "GYRE_METRICS_TOKEN=$(openssl rand -hex 32)"
    echo "ORIGIN=http://localhost:3000"
    echo "BETTER_AUTH_URL=http://localhost:3000"
    echo "BACKUP_DIR=/data/backups"
    printf 'ADMIN_PASSWORD=%sAa1@\n' "$(openssl rand -base64 24)"
  } > .env.gyre)
fi

(
  set -e
  kubeconfig_dir="$(mktemp -d)"
  chmod 700 "$kubeconfig_dir"
  cleanup_kubeconfig() {
    rm -f "$kubeconfig_dir/config"
    rmdir "$kubeconfig_dir"
  }
  trap cleanup_kubeconfig EXIT
  kubectl config view --raw --flatten --minify > "$kubeconfig_dir/config"
  chmod 644 "$kubeconfig_dir/config"
  docker run --rm \
    --env-file .env.gyre \
    -v gyre-data:/data \
    -v "$kubeconfig_dir/config:/app/.kube/config:ro" \
    -p 3000:3000 \
    ghcr.io/entropy0120/gyre:0.9.0
)
```

This example includes only the current Kubernetes context. For multiple clusters, set `KUBECONFIG` to a dedicated file containing only the contexts Gyre should manage and omit `--minify`.

The image tag pins a release. `latest` and `main` track the main branch, not the latest release.

The production image requires `GYRE_METRICS_TOKEN`. `ORIGIN` must match the URL in your browser; change it if you publish a different port. `BACKUP_DIR` keeps backups on the `gyre-data` volume. `ADMIN_PASSWORD` sets the first admin password: at least 8 characters with an uppercase letter, a lowercase letter, a digit, and a special character. The `Aa1@` suffix guarantees those classes. Gyre also writes the password to `/tmp/gyre-setup-token-<timestamp>.txt` inside the container and deletes that file after the first successful sign-in.

Open http://localhost:3000 and sign in as `admin` with the password from `.env.gyre`:

```sh
grep '^ADMIN_PASSWORD=' .env.gyre | cut -d= -f2-
```

Gyre then asks you to choose a new password. `ADMIN_PASSWORD` applies only when the first admin is created; changing it later does not reset the account.

Store `.env.gyre` and the `gyre-data` volume securely, reuse them when recreating the container, and ensure the Kubernetes API address is reachable from Docker. Changing encryption keys can make existing data unreadable.

To create a disposable `kind` cluster with Flux and Gyre, use the [demo script](https://github.com/entropy0120/gyre/blob/main/scripts/demo.sh):

```sh
curl -sL https://raw.githubusercontent.com/entropy0120/gyre/main/scripts/demo.sh | bash
```

## Verify and access

Check pod status, then retrieve the initial admin password and port-forward the service:

```sh
kubectl get pods -n flux-system -l app.kubernetes.io/name=gyre
kubectl get secret "${GYRE_ADMIN_SECRET_NAME:-gyre-initial-admin-secret}" -n flux-system \
  -o jsonpath='{.data.password}' | base64 -d && echo
kubectl port-forward -n flux-system svc/gyre 3000:80
```

Open http://localhost:3000 and sign in as `admin`. Use local port 3000: the default `ORIGIN` is `http://localhost:3000`, and admin form submissions from another local port fail with "Cross-site POST form submissions are forbidden". Set `admin.secretName` in Helm values when using a custom admin Secret name; the chart passes it to Gyre as `GYRE_ADMIN_SECRET_NAME`. Set the same variable in your local shell when running the `kubectl get secret` command above.

The in-cluster admin password is owned by the Secret and cannot be changed in the UI. To rotate it, see [Cannot Login](../troubleshooting.md#cannot-login).

## Next steps

- Set `rbac.clusterRole.readOnly: false` if Gyre should create, change, reconcile, or suspend resources.
- To reach Gyre through an ingress, gateway, or load balancer, set `origin`, terminate TLS in front of Gyre, and add the matching `networkPolicy.ingress` rule. See the [production access guide](./production-access.md).
- To use SSO or manage remote clusters, allow outbound HTTPS in `networkPolicy.egress.additionalRules`.
- Review the [Helm reference](./helm-reference.md) and [configuration](../configuration.md).
