---
sidebar_position: 7
---

# API Reference

Gyre exposes versioned HTTP endpoints under `/api/v1/*`.

## Overview

Base URL: `https://<host>/api/v1`

Authentication: Session cookie. Production uses `__Secure-gyre_session`; development uses `gyre_session`.

Content-Type: `application/json`

CSRF: requests with a session that use `POST`, `PUT`, `PATCH`, or `DELETE` must send the value of the `gyre_csrf` cookie in the `x-csrf-token` header, or in a `_csrf` field for form submissions. Gyre sets `gyre_csrf` on authenticated requests. Missing or wrong tokens return `403` with `Invalid or missing CSRF token`. Public routes such as login are exempt.

Compatibility note: unversioned `/api/*` paths are internally rewritten to `/api/v1/*` for backward compatibility (`src/hooks.ts`). The documented contract is `/api/v1/*`.

## Process Health and Readiness

```http
GET /api/v1/health
GET /api/v1/ready
```

`/api/v1/health` is a lightweight liveness endpoint and returns `200 { "status": "ok" }` when the process can answer HTTP requests.

`/api/v1/ready` reports initialization readiness. It returns `200 { "status": "ready" }` after startup initialization completes, `503 { "status": "initializing", "message": "Gyre initialization has not completed" }` while startup is still in progress, and `503 { "status": "failed", "message": "Gyre initialization failed" }` after a fatal initialization error.

## Authentication

### Login

```http
POST /api/v1/auth/login
Content-Type: application/json

{
  "username": "admin",
  "password": "your-password"
}
```

### Logout

```http
POST /api/v1/auth/logout
```

### Change Password

```http
POST /api/v1/auth/change-password
Content-Type: application/json

{
  "currentPassword": "old-password",
  "newPassword": "new-password"
}
```

### OAuth / OIDC

```http
GET /api/v1/auth/{providerId}/login
GET /api/v1/auth/{providerId}/callback
```

## Flux Resources

### List Resources

```http
GET /api/v1/flux/{resourceType}?limit=50&offset=0&sortBy=name&sortOrder=asc
```

The cluster-wide endpoint requires explicit cluster-wide read permission.

### List Resources in a Namespace

```http
GET /api/v1/flux/{resourceType}/{namespace}
```

The namespace-scoped endpoint returns all resources of the requested type in that namespace and requires read permission for that resource type and namespace.

### Create Resource

```http
POST /api/v1/flux/{resourceType}
Content-Type: application/json

{
  "apiVersion": "source.toolkit.fluxcd.io/v1",
  "kind": "GitRepository",
  "metadata": {
    "name": "app-config",
    "namespace": "flux-system"
  },
  "spec": {
    "interval": "1m",
    "url": "https://github.com/org/repo"
  }
}
```

### Get / Update / Delete Resource

```http
GET /api/v1/flux/{resourceType}/{namespace}/{name}
PUT /api/v1/flux/{resourceType}/{namespace}/{name}
DELETE /api/v1/flux/{resourceType}/{namespace}/{name}
```

Creating and updating answer `422` when an integer between 2^53 and 2^63 would be saved rounded.

### Resource Actions

```http
POST /api/v1/flux/{resourceType}/{namespace}/{name}/reconcile
POST /api/v1/flux/{resourceType}/{namespace}/{name}/suspend
POST /api/v1/flux/{resourceType}/{namespace}/{name}/resume
POST /api/v1/flux/{resourceType}/{namespace}/{name}/rollback
```

`reconcile` takes an optional JSON body, like the flags of `flux reconcile`:

| Field        | Effect                                                                          |
| ------------ | ------------------------------------------------------------------------------- |
| `withSource` | Reconcile the source first. Needs write access to the source as well.           |
| `force`      | HelmRelease only: run a Helm upgrade even if nothing changed.                   |
| `reset`      | HelmRelease only: clear the count of failed attempts, so that Flux tries again. |

### Batch Actions

```http
POST /api/v1/flux/batch/reconcile
POST /api/v1/flux/batch/suspend
POST /api/v1/flux/batch/resume
POST /api/v1/flux/batch/delete
```

The body lists the resources, for example `{"resources": [{"type": "Kustomization", "namespace": "flux-system", "name": "apps"}]}`. A request takes up to 100 resources, and each user can send 60 batch requests a minute. The response has a result for every resource; one that fails does not stop the others.

The optional `X-Gyre-Cluster` header names the cluster the request is meant for, by its URL-encoded ID (`in-cluster` for the default one). When another cluster is selected by then, the answer is `409 Conflict` and nothing is done. All other endpoints take the header too. Without the header, a request runs against the selected cluster.

### Resource Diagnostics

```http
GET /api/v1/flux/{resourceType}/{namespace}/{name}/events
GET /api/v1/flux/{resourceType}/{namespace}/{name}/history
GET /api/v1/flux/{resourceType}/{namespace}/{name}/logs
GET /api/v1/flux/{resourceType}/{namespace}/{name}/diff
GET /api/v1/flux/{resourceType}/{namespace}/{name}/managed
GET /api/v1/flux/{resourceType}/{namespace}/{name}/used-by
```

`history` returns the newest 100 entries, and after them the older versions that a rollback may
need. With `limit`, `status` or `since` it returns only the newest entries that match: at most 100,
or as many as `limit` says (up to 1000).

`managed` is for `kustomizations` and `helmreleases`. It lists the objects in the resource's
`status.inventory` (at most 500) with their live health, and expands Deployments, StatefulSets,
DaemonSets and Jobs down to their Pods. Secrets are listed by name only and never read, and so are
the objects of a resource with `spec.kubeConfig`, which live in another cluster. Objects that Gyre's Kubernetes identity may not read come back with health `no-access`.

`used-by` lists the Flux resources that point at this one: as their source, included
repository, dependency, image repository or notification provider, or as something an Alert or Receiver covers. Resources that the
user may not read are left out.

### Overview / Health / Version

```http
GET /api/v1/flux/overview
GET /api/v1/flux/events
GET /api/v1/flux/health
GET /api/v1/flux/version
```

`/api/v1/flux/overview` returns the counts for each kind and, in `failures`, the failed resources
with their reason and message (most recent first, at most 50).

`/api/v1/flux/events` returns the newest Flux events, up to `limit` (20 by default, at most 1000).
Kubernetes cannot sort events by time, so Gyre reads them page by page and leaves out those about
Pods, Deployments and other built-in kinds. If it cannot read them all, for example because that
takes more than 20 seconds on a very large cluster, it returns what it found with
`incomplete: true`. Newer events can then be missing.

`/api/v1/flux/health` is public and does not require a session.

## SSE Stream

Use Server-Sent Events for real-time updates:

```javascript
const events = new EventSource('/api/v1/events');

events.onmessage = (event) => {
	const payload = JSON.parse(event.data);
	console.log('SSE event:', payload);
};
```

Each event has a `type`: `CONNECTED`, `SYNCED`, `ADDED`, `MODIFIED`, `DELETED`, `HEARTBEAT` or `SHUTDOWN`.
Resources that already exist are not sent. Load them from the API after the `SYNCED` event of their
`resourceType`; changes are reported from then on. In a browser, use `fetch(url, { cache: 'no-store' })`,
because these answers may be cached for a few seconds.

A new resource is reported once it has existed for `GYRE_SETTLING_PERIOD_MS` (30 seconds by default).
Changes to it before that, or its removal, are not reported.

## Admin Endpoints

These routes require an authenticated admin user:

```http
GET /api/v1/admin/settings
PATCH /api/v1/admin/settings

GET /api/v1/admin/auth-providers
POST /api/v1/admin/auth-providers
GET /api/v1/admin/auth-providers/{id}
PATCH /api/v1/admin/auth-providers/{id}
DELETE /api/v1/admin/auth-providers/{id}

GET /api/v1/admin/backups
POST /api/v1/admin/backups
DELETE /api/v1/admin/backups?filename=<name>
GET /api/v1/admin/backups/download?filename=<name>
POST /api/v1/admin/backups/restore

POST /api/v1/admin/k8s/clear-client-pool
```

`POST /api/v1/admin/backups/restore` takes `multipart/form-data` with the backup in a `file` field.

`PATCH /api/v1/admin/settings` is all-or-nothing. Unknown fields, invalid value types, invalid `auditRetentionDays`, and non-string `domainAllowlist` entries return `400` without persisting any setting. Settings locked by environment variables return `409` and name the locked field and owning env var instead of being silently ignored.

## User Endpoints

### Active Cluster

These endpoints require an authenticated user. `GET` returns the current cluster selection and selectable clusters. `PUT` selects a cluster using a JSON body such as `{ "clusterId": "production" }`. `DELETE` clears the selection and returns to the in-cluster context.

```http
GET /api/v1/user/cluster
PUT /api/v1/user/cluster
DELETE /api/v1/user/cluster
```

### UI Preferences

```http
POST /api/v1/user/preferences
```

## API Explorer

Interactive OpenAPI explorer for signed-in users. `/api/docs` is the entry point; it loads the spec from `/api/docs/openapi.json`:

```http
GET /api/docs
GET /api/docs/openapi.json
```

## Error Handling

Errors are returned as JSON with an HTTP status code. API error bodies have a `message`; `error` and `code` appear only on some responses. Example:

```json
{
	"error": "Forbidden",
	"message": "Permission denied"
}
```

---

For implementation details, inspect `src/routes/api/v1/`.
