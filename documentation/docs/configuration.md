---
sidebar_position: 3
---

# Configuration

Configure Gyre through Helm values and environment variables.

## Overview

Production deployments are expected to run in-cluster via Helm/GitOps.
Out-of-cluster configuration is mainly for local development/testing.

Recommended order of precedence:

1. Helm values (`charts/gyre/values.yaml`)
2. Environment variables (directly, or injected by Helm)

## Helm Configuration

### Base Example

```yaml
replicaCount: 1

image:
  repository: ghcr.io/entropy0120/gyre
  tag: ''
  pullPolicy: IfNotPresent

service:
  type: ClusterIP
  port: 80

serviceAccount:
  create: true
  # Default keeps ServiceAccount token mounted for in-cluster auth.
  automount: true

ingress:
  enabled: false

persistence:
  enabled: true
  accessMode: ReadWriteOnce
  size: 1Gi
```

### Authentication

```yaml
auth:
  localLoginEnabled: true
  allowSignup: false
  domainAllowlist: []
  providers: []
  providersExistingSecret: ''
```

Each `auth.providers` entry needs `name`, `type`, and `clientId`. `type` is one of `oidc`, `oauth2-github`, `oauth2-google`, `oauth2-gitlab`, or `oauth2-generic`; `oidc` and `oauth2-generic` also need `issuerUrl`. See the [Helm reference](/installation/helm-reference#authentication) for all fields.
Provider objects are metadata-only and must not include `clientSecret`.

When `auth.providers` is non-empty, `auth.providersExistingSecret` is required.
Provider client secrets are read from secret keys named:

- `PROVIDER_<SANITIZED_PROVIDER_NAME>_CLIENT_SECRET`

Register `<ORIGIN>/api/v1/auth/<providerId>/callback` as the redirect URI at the identity provider (**Admin → Auth Providers** shows each provider's exact callback URL with a copy button), and allow outbound HTTPS to it in `networkPolicy.egress.additionalRules`.

### Runtime / Performance

```yaml
config:
  pollIntervalMs: 5000
  heartbeatIntervalMs: 30000
  dashboardCacheTtlMs: 30000
  settlingPeriodMs: 30000
  bodySizeLimit: 500M
  additionalConfig: {}
```

`config.additionalConfig` is passed through as extra environment variables, for example `LOG_LEVEL` or `ADDRESS_HEADER`.
Chart-owned names such as `BODY_SIZE_LIMIT`, `ORIGIN`, and `PORT` are reserved and rejected; see the [full list](/installation/helm-reference#application-configuration).

Gyre reads these settings at startup, so `helm upgrade` restarts the pod when one of them changes.

### Origin

The chart sets `ORIGIN` and `BETTER_AUTH_URL` to the same value: `origin` if set, otherwise the first ingress host (`https://` only when `ingress.tls` is non-empty), otherwise the first `gatewayApi.hostnames` entry, otherwise `http://localhost:3000` for `kubectl port-forward -n flux-system svc/gyre 3000:80`. Set `origin` to the exact browser URL for any other access, such as a load balancer or a different local port:

```yaml
origin: https://gyre.example.com
```

### Encryption and Secrets

```yaml
encryption:
  existingSecret: gyre-encryption
  autoGenerate: true
metrics:
  existingSecret: gyre-metrics
  autoGenerate: true
```

Gyre needs two Secrets in production. With the default `autoGenerate: true`, the chart creates each one if it does not exist, never overwrites it, and keeps it on uninstall.

The metrics Secret (`metrics.existingSecret`) must provide `GYRE_METRICS_TOKEN`, the bearer token for `/metrics`. Gyre does not start in production without it.

The encryption Secret (`encryption.existingSecret`) must provide:

- `GYRE_ENCRYPTION_KEY`
- `AUTH_ENCRYPTION_KEY`
- `BACKUP_ENCRYPTION_KEY`
- `BETTER_AUTH_SECRET`

## Environment Variables

### Core Runtime Variables

| Variable                         | Description                                                                    | Default / Notes                                                                                           |
| -------------------------------- | ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                   | SQLite database path                                                           | `/data/gyre.db` in-cluster, `./data/gyre.db` local fallback                                               |
| `GYRE_ENCRYPTION_KEY`            | Encryption key for stored kubeconfigs                                          | 64-char hex (32 bytes), required in production                                                            |
| `AUTH_ENCRYPTION_KEY`            | Encryption key for auth/OAuth secrets                                          | 64-char hex (32 bytes), required in production                                                            |
| `ORIGIN`                         | Public URL used for CSRF origin checks and absolute URLs such as SSO callbacks | Set by the chart (see [Origin](#origin)); if unset, adapter-node assumes `https://` plus the request host |
| `BETTER_AUTH_URL`                | Better Auth base URL                                                           | The chart sets it equal to `ORIGIN`                                                                       |
| `BETTER_AUTH_SECRET`             | Better Auth session signing secret                                             | Required in production; at least 32 characters; distinct from the encryption keys                         |
| `ADMIN_PASSWORD`                 | Initial password for the first `admin` user                                    | See below                                                                                                 |
| `GYRE_ADMIN_SECRET_NAME`         | In-cluster admin password Secret name                                          | `gyre-initial-admin-secret`; set by Helm from `admin.secretName`                                          |
| `BACKUP_ENCRYPTION_KEY`          | Backup-file encryption key                                                     | 64-char hex; required in production, optional in development                                              |
| `NODE_ENV`                       | Runtime mode                                                                   | `development` / `production`; the chart and image set `production`                                        |
| `BODY_SIZE_LIMIT`                | Adapter-level max request body size                                            | Set to `>= 500M` for kubeconfig/backup uploads                                                            |
| `PORT`                           | HTTP listen port                                                               | `3000`; the chart sets it from `service.targetPort`                                                       |
| `BACKUP_DIR`                     | Directory for backups                                                          | `/data/backups` in-cluster, `./data/backups` locally; must resolve under one of those                     |
| `MAX_SESSIONS_PER_USER`          | Sessions kept per user; older ones are revoked                                 | `10`                                                                                                      |
| `LOG_LEVEL`                      | Server log level                                                               | `info` in production, `debug` otherwise                                                                   |
| `PUBLIC_LOG_LEVEL`               | Browser console log level                                                      | `info` in production, `debug` in development                                                              |
| `FLUX_NAMESPACE`                 | Namespace of the Flux controllers, used for diffs, logs and the Flux version   | `flux-system`                                                                                             |
| `FLUX_SOURCE_CONTROLLER_SERVICE` | Source-controller Service name accepted for artifact fetches                   | `source-controller`                                                                                       |

`FLUX_NAMESPACE` applies to every cluster in Gyre. With the chart, set `networkPolicy.egress.fluxSourceController.namespace` to the same namespace; otherwise the network policy blocks the downloads for diffs.

`DATABASE_URL` must resolve under `/data` or `./data`; other paths are rejected at startup.

`ADMIN_PASSWORD` is used only when Gyre creates the first `admin` user. In-cluster with the default `admin.autoGenerate: true`, the chart creates the admin Secret with a random 24-character alphanumeric password, so `ADMIN_PASSWORD` is ignored; in-cluster it applies only if that Secret does not exist yet. Out of cluster (local or Docker), Gyre uses `ADMIN_PASSWORD` or generates a password, writes it to `gyre-setup-token-<timestamp>.txt` in the system temp directory, and asks for a new password at first login. In production, a value without 8 characters, an uppercase letter, a lowercase letter, a digit, and a special character stops startup.

### Proxy Headers

These adapter-node variables are unset by default, so Gyre ignores `X-Forwarded-*` headers. Set them with `config.additionalConfig` only behind a trusted proxy. See [Deploying Behind a Proxy](/installation/production-access#deploying-behind-a-proxy).

| Variable          | Description                                                                                         |
| ----------------- | --------------------------------------------------------------------------------------------------- |
| `ADDRESS_HEADER`  | Header with the client IP, for example `X-Forwarded-For`; used for login rate limits and audit logs |
| `XFF_DEPTH`       | Number of trusted proxies when `ADDRESS_HEADER` is `X-Forwarded-For` (default `1`)                  |
| `PROTOCOL_HEADER` | Header with the original protocol; used only when `ORIGIN` is unset                                 |
| `HOST_HEADER`     | Header with the original host; used only when `ORIGIN` is unset                                     |

### Tunable Constants

| Variable                               | Description                                                                         | Default                                                                                           |
| -------------------------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `GYRE_POLL_INTERVAL_MS`                | Kubernetes polling interval                                                         | `5000`                                                                                            |
| `GYRE_HEARTBEAT_INTERVAL_MS`           | SSE heartbeat interval                                                              | `30000`                                                                                           |
| `GYRE_DASHBOARD_CACHE_TTL_MS`          | Dashboard cache TTL                                                                 | `30000`                                                                                           |
| `GYRE_ADMIN_READINESS_CACHE_TTL_MS`    | Admin-readiness dependency cache TTL                                                | `10000`                                                                                           |
| `GYRE_SETTLING_PERIOD_MS`              | Settling period for ADDED events                                                    | `30000`                                                                                           |
| `GYRE_MAX_LOCAL_BACKUPS`               | Max local backups retained                                                          | `10`                                                                                              |
| `GYRE_METRICS_TOKEN`                   | Bearer token for `/metrics`                                                         | Required in production; optional in development; the chart reads it from `metrics.existingSecret` |
| `GYRE_SSE_MAX_CONNECTIONS_PER_SESSION` | Max SSE connections per session                                                     | `3`                                                                                               |
| `GYRE_SSE_MAX_CONNECTIONS_PER_USER`    | Max SSE connections per user                                                        | `5`                                                                                               |
| `GYRE_SSE_CONNECTION_TIMEOUT_MS`       | SSE connection lifetime (`0` disables timeout)                                      | `0`                                                                                               |
| `GYRE_SSE_ACCESS_RECHECK_INTERVAL_MS`  | How often an open SSE connection re-checks its session and permissions (min `5000`) | `60000`                                                                                           |

### Settings Overrides

| Variable                                                     | Description                                                      |
| ------------------------------------------------------------ | ---------------------------------------------------------------- |
| `GYRE_AUTH_LOCAL_LOGIN_ENABLED`                              | Enable/disable local username/password login                     |
| `GYRE_AUTH_ALLOW_SIGNUP`                                     | Allow OAuth auto-signup                                          |
| `GYRE_AUTH_DOMAIN_ALLOWLIST`                                 | JSON array of allowed signup domains                             |
| `GYRE_AUTH_PROVIDERS`                                        | JSON array used to seed auth providers (no `clientSecret` field) |
| `GYRE_AUTH_PROVIDER_<SANITIZED_PROVIDER_NAME>_CLIENT_SECRET` | Per-provider secret input for seeded providers                   |
| `GYRE_AUDIT_LOG_RETENTION_DAYS`                              | Audit-log retention period in days (default: `90`)               |

## Helm-to-Env Mapping

Helm values map directly to runtime env vars:

| Helm key                                          | Environment variable            |
| ------------------------------------------------- | ------------------------------- |
| `origin`, ingress host, or `gatewayApi.hostnames` | `ORIGIN` and `BETTER_AUTH_URL`  |
| `service.targetPort`                              | `PORT`                          |
| `metrics.existingSecret`                          | `GYRE_METRICS_TOKEN`            |
| `config.pollIntervalMs`                           | `GYRE_POLL_INTERVAL_MS`         |
| `config.heartbeatIntervalMs`                      | `GYRE_HEARTBEAT_INTERVAL_MS`    |
| `config.dashboardCacheTtlMs`                      | `GYRE_DASHBOARD_CACHE_TTL_MS`   |
| `config.settlingPeriodMs`                         | `GYRE_SETTLING_PERIOD_MS`       |
| `config.bodySizeLimit`                            | `BODY_SIZE_LIMIT`               |
| `admin.secretName`                                | `GYRE_ADMIN_SECRET_NAME`        |
| `auth.localLoginEnabled`                          | `GYRE_AUTH_LOCAL_LOGIN_ENABLED` |
| `auth.allowSignup`                                | `GYRE_AUTH_ALLOW_SIGNUP`        |
| `auth.domainAllowlist`                            | `GYRE_AUTH_DOMAIN_ALLOWLIST`    |
| `auth.providers`                                  | `GYRE_AUTH_PROVIDERS`           |

## Applying Configuration

```bash
helm upgrade gyre oci://ghcr.io/entropy0120/charts/gyre \
  --namespace flux-system \
  -f values.yaml
```
