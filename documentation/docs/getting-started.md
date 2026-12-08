---
sidebar_position: 2
---

# Getting Started

Gyre is a web interface for Flux resources in Kubernetes. Production installs run in-cluster through Helm or Flux; local mode is intended for development and testing.

## Install

Follow the [Installation guide](/installation) for Helm and GitOps setup, supported local workflows, and production access. The chart creates and retains encryption and metrics Secrets by default. For production, use externally managed Secrets when your deployment process requires them.

## First login

After the Gyre pod is ready, read the initial admin password from the configured Secret. The default name is `gyre-initial-admin-secret`; if you configured another name in Helm, set `GYRE_ADMIN_SECRET_NAME` in your shell to that same value before running the command.

```sh
kubectl get secret "${GYRE_ADMIN_SECRET_NAME:-gyre-initial-admin-secret}" -n flux-system \
  -o jsonpath='{.data.password}' | base64 -d && echo
kubectl port-forward -n flux-system svc/gyre 3000:80
```

Open http://localhost:3000 and sign in as `admin`. Keep local port 3000: the chart's default `ORIGIN` is `http://localhost:3000`, and other ports break admin form submissions. In-cluster admin passwords are managed by the Kubernetes Secret and cannot be changed in the UI; rotate one through the [troubleshooting steps](/troubleshooting#cannot-login). Local accounts can change their password from the account menu after signing in; doing so signs that account out everywhere else.

For the Docker demo, see [Local development and demos](/installation#local-development-and-demos); the admin password comes from `ADMIN_PASSWORD` in `.env.gyre`, and Gyre asks you to change it at first login.

## Write access is off by default

The chart installs a read-only ClusterRole (`rbac.clusterRole.readOnly: true`). You can browse resources, but creating, editing, deleting, reconciling, suspending, or resuming them fails with `403 Permission denied`. To allow changes, upgrade with:

```yaml
rbac:
  clusterRole:
    readOnly: false
```

Gyre's own RBAC still decides which users may make those changes.

## Next steps

- [Expose Gyre beyond port-forward](/installation/production-access): set `origin`, put HTTPS in front of Gyre, and allow the traffic in the NetworkPolicy
- [Configure Gyre](/configuration)
- [Explore features](/features)
- [Create a Flux resource](/user-guide/resource-wizard)
- [Troubleshoot an installation](/troubleshooting)
