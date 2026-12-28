---
sidebar_position: 5
---

# Features

Gyre provides a comprehensive set of features for managing FluxCD and Kubernetes resources.

## Dashboard

### Overview

The main dashboard provides a high-level view of the active cluster's health and Flux resource status using built-in overview cards.

### Built-in Panels

- **Cluster Connectivity** - Current API connectivity status for the active cluster
- **Resource Group Totals** - Aggregated totals/health per Flux resource group
- **Inventory Architecture** - Group-level breakdown of managed resources
- **Admin Readiness** - State-driven setup status for cluster access, auth, and backups
- **System Shortcuts** - Quick navigation to common operational pages

## Resource Management

### Supported FluxCD Resources

Gyre manages these 13 supported GitOps Toolkit resources:

**Source Controller:**

- GitRepositories
- HelmRepositories
- HelmCharts
- Buckets
- OCIRepositories

**Kustomize Controller:**

- Kustomizations

**Helm Controller:**

- HelmReleases

**Notification Controller:**

- Alerts
- Providers
- Receivers

**Image Automation Controllers:**

- ImageRepositories
- ImagePolicies
- ImageUpdateAutomations

### Resource Views

**List View:**

- Search (fuzzy or regex) and filter by namespace, status, and labels
- Sort by name, age, or status
- Bulk actions
- Real-time updates via SSE

**Detail View:**

- Full resource YAML
- Live status and conditions
- Related resources
- Event history
- Version history with rollback, see [Version History](#version-history)
- Managed objects (Kustomizations and HelmReleases): every object in the inventory with its live health, Deployments down to their ReplicaSets and Pods, refreshed every 15 seconds while the tab is open. Kinds outside Gyre's ClusterRole show as "No access"; see [Managed objects](./installation/helm-reference.md#managed-objects) to grant read access. Secrets are listed by name and never read.
- Action buttons (suspend, resume, reconcile)

### Actions

- **Reconcile** - Trigger immediate reconciliation
- **Reconcile with source** - Check the source for a new version first (Kustomization, HelmRelease and HelmChart). Needs write access to the source as well, and the source must not be suspended.
- **Retry after failures** - Clear the count of failed attempts of a HelmRelease, so that Flux tries again
- **Force upgrade** - Run a Helm upgrade of a HelmRelease even if nothing changed (with confirmation)
- **Suspend** - Pause automated reconciliation
- **Resume** - Resume automated reconciliation
- **Delete** - Remove resource (with confirmation)

### Version History

The **History** tab lists the versions of a resource that Gyre has seen, and rolls back to one of them. A rollback restores the whole `spec`.

- Gyre records a version when its outcome is known, and again when it fails or recovers later. Alerts, Providers and OCI HelmRepositories have no status, so for these it records an edit as soon as it sees it, with the status "Unknown".
- Gyre looks for changes while it is open in a browser. Of the changes made in between, it records only the last one.
- Every night Gyre deletes successful entries that it recorded more than 90 days ago, failed entries that it recorded more than 365 days ago, and all but the newest 100 entries of each resource.
- This cleanup never deletes the current version and the last 10 versions that did not fail, however old they are, also when the resource itself is deleted. Several entries with the same `spec` count as one version, and only the newest of them is safe from the cleanup. Failed versions do not count towards the 10.

## Real-time Updates

### Server-Sent Events (SSE)

- Live resource status updates
- Event streaming
- Automatic reconnection, also after a long interruption such as an upgrade
- Notifications for what changes while a browser is connected. Changes during an interruption are shown afterwards, but not notified
- Efficient state synchronization

### Benefits

- No manual refresh needed
- See changes immediately
- Track reconciliation progress
- Monitor resource health

## Multi-Cluster Support

### Cluster Management

- Add clusters by uploading a kubeconfig in **Admin → Clusters**. Its current context needs its credentials in the file itself, such as a ServiceAccount token or embedded certificates (`kubectl config view --raw --flatten --minify`). Gyre refuses `exec` commands, file paths and auth providers other than `oidc`
- Switch the active cluster in the UI. This counts for all tabs of the browser: a tab that still shows another cluster refuses to change anything, says so and switches over. An open editor keeps its text, and saves only to the cluster it was opened for
- Dashboard and resource views show the active cluster
- Cluster-specific RBAC

Remote clusters need network access from the Gyre pod to their API servers; with the chart's NetworkPolicy, add a rule in `networkPolicy.egress.additionalRules`. The Diff tab also needs a permission in the remote cluster: see [Diff preview of remote clusters](/installation/helm-reference#diff-preview-of-remote-clusters).

## Authentication & SSO

### Authentication Methods

**Local Authentication:**

- Username/password
- bcrypt password hashing
- Secure session management
- Password policies

**Single Sign-On (SSO):**

- GitHub OAuth
- Google OAuth
- GitLab OAuth
- Generic OIDC/OAuth2 provider
- Auto-provision users

### Session Management

- Secure HTTP-only cookies
- CSRF protection on state-changing requests
- Session invalidation on logout

## RBAC (Role-Based Access Control)

### Roles

**Admin:**

- Full system access
- User management
- Cluster configuration
- RBAC policy management

**Editor:**

- View all resources
- Create and modify resources
- Suspend/resume resources
- Trigger reconciliations

**Viewer:**

- View resources
- Read-only access
- Cannot modify resources

### Policy Configuration

- **Resource Types** - Control access per resource type
- **Namespaces** - Restrict to specific namespaces
- **Clusters** - Limit to specific clusters
- **Actions** - `read`, `write`, or `admin`

### Audit Logging

All actions are logged with:

- Timestamp
- User identity
- Action performed
- Resource affected
- Success/failure status
- Configurable log retention

## Resource Creation Wizard

### Flux Resource Templates

Create new resources with guided forms:

- **Kustomization** - Deploy kustomize overlays
- **HelmRelease** - Deploy Helm charts
- **GitRepository** - Configure Git sources
- **HelmRepository** - Add Helm chart repos
- **Alerts** - Set up notifications
- And more...

### Features

- Form validation
- YAML preview
- Template suggestions
- One-click apply

## Search & Filter

### Command Palette

Press `Ctrl/Cmd + K` to open the command palette. Type a name to jump to any Flux resource in the selected cluster, or type `namespace/name` to be exact. Only resources that you may read are found. The palette also opens the dashboard, **Create Resource**, each resource type's list page, and admin pages for admins. To filter by status or label, use the resource list search below.

### Resource list search

Use fuzzy text such as `nginx ns:flux-system status:healthy`, or select **Regex** and try `^nginx-(web|api) ns:default`.

- `ns:` and `namespace:` select a namespace. Values must be valid Kubernetes namespace names.
- `status:` accepts `healthy`, `progressing`, `failed`, `suspended`, or `unknown`; `ready` is an alias for `healthy`.
- Tags are separate, unescaped words. URLs, unknown prefixes such as `host:443`, and embedded regex text stay in the search expression.
- Repeating a filter uses its last value, including across namespace aliases.
- Remove a filter chip with a click, Enter, or Space to remove every occurrence of that filter. Focus returns to the search input, and the URL updates so the search can be bookmarked.
- Query tags and dropdown filters apply together. Queries are limited to 500 characters, including when opened from a URL.

Invalid tags, malformed regular expressions, and patterns with performance risks display inline feedback. A valid search with no results displays the ordinary no-matches message.

### Filters

Each resource list has:

- Search, with an optional **Regex** mode
- Namespace
- Status (Healthy, Progressing, Failed, Suspended, Unknown)
- Labels (`key=value,...`)

## Dark Mode

- Automatic system preference detection
- Manual toggle in UI
- Consistent dark theme across all pages
- Optimized for low-light environments

## Mobile Responsive

- Works on all screen sizes
- Touch-friendly interface
- Responsive tables
- Collapsible sidebar

## Keyboard Shortcuts

- `Ctrl/Cmd + K` - Open the command palette
- `Ctrl/Cmd + S` - Save in the resource edit dialog

## API Access

### RESTful API

- Full API access
- Session-based authentication
- JSON responses
- Pagination support

### Endpoints

- `/api/v1/auth/*` - Login/logout/password change and OAuth flows
- `/api/v1/flux/*` - Flux resource operations
- `/api/v1/events` - SSE stream for real-time updates
- `/api/v1/admin/*` - Admin settings, backups, and auth provider management
- `/api/v1/user/cluster` - Get, select, or clear the active cluster
- `/api/v1/user/preferences` - User-level UI preferences

## Security

### Protection Mechanisms

- **CSRF Protection** - Cross-site request forgery prevention on all state-changing endpoints
- **Rate Limiting & Account Lockout** - Brute-force protection on authentication endpoints
- **Input Sanitization** - Server-side validation and sanitization of all user input
- **Secure Sessions** - HTTP-only cookies; sessions expire after 2 days

## Observability

### Prometheus Metrics

Exposed at `/metrics`, which requires `Authorization: Bearer $GYRE_METRICS_TOKEN` (a signed-in admin can also open it). The chart can create a ServiceMonitor for Prometheus Operator that sends the token.

| Metric                                | Type      | Labels                                                       |
| ------------------------------------- | --------- | ------------------------------------------------------------ |
| `gyre_http_request_duration_seconds`  | Histogram | `method`, `route`, `status_code`                             |
| `gyre_login_attempts_total`           | Counter   | `status`                                                     |
| `gyre_resource_polls_total`           | Counter   | `cluster_id`, `resource_type`, `status`                      |
| `gyre_resource_updates_total`         | Counter   | `cluster_id`, `resource_type`, `change_type`                 |
| `gyre_sse_subscribers_total`          | Gauge     | `cluster_id`                                                 |
| `gyre_active_workers_total`           | Gauge     |                                                              |
| `gyre_flux_resource_status`           | Gauge     | `cluster_id`, `resource_type`, `namespace`, `name`, `status` |
| `gyre_sessions_cleaned_up_total`      | Counter   |                                                              |
| `gyre_sse_connections_rejected_total` | Counter   | `reason`                                                     |

Default Node.js process metrics from `prom-client` are also exported.

## Future Features

Planned features (roadmap):

- Advanced alerting
- GitOps workflow visualization
- Multi-tenancy support
- Custom resource definitions (CRDs)
- Webhook integrations
