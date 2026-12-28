---
sidebar_position: 4
---

# Architecture

Understanding Gyre's architecture helps you deploy, configure, and extend it effectively.

## High-Level Overview

```
┌─────────────────┐
│   User Browser  │
└────────┬────────┘
         │ HTTPS/SSE
         ▼
┌─────────────────┐
│   Gyre Pod      │
│  ┌───────────┐  │
│  │  SvelteKit│  │
│  │    UI     │  │
│  └───────────┘  │
│  ┌───────────┐  │
│  │  API      │  │
│  │  Routes   │  │
│  └───────────┘  │
│  ┌───────────┐  │
│  │   SQLite  │  │
│  │   (auth,  │  │
│  │   config) │  │
│  └───────────┘  │
└────────┬────────┘
         │ Kubernetes API
         ▼
┌─────────────────┐
│ Kubernetes API  │
│    Server       │
└────────┬────────┘
         │
         ▼
┌─────────────────┐
│   FluxCD        │
│   Resources     │
└─────────────────┘
```

## Components

### Frontend (SvelteKit)

- **Framework**: Svelte 5 with Runes API
- **Styling**: TailwindCSS v4 with custom zinc/gold theme
- **Components**: shadcn-svelte + bits-ui
- **State Management**: Svelte 5 runes-based stores
- **Real-time Updates**: SSE client (`src/lib/stores/events.svelte.ts`) connected to `src/routes/api/v1/events/+server.ts`

### Backend (SvelteKit API Routes)

- **Runtime**: Node.js (via adapter-node)
- **API**: RESTful endpoints in `src/routes/api/v1/`
- **Kubernetes**: @kubernetes/client-node for K8s API
- **Authentication**: Better Auth with database sessions; bcrypt password hashes; jose only verifies OIDC ID tokens
- **Database**: SQLite with Drizzle ORM

### Server-Side Architecture

```
src/lib/server/
├── kubernetes/       # K8s client and Flux utilities
│   ├── client.ts    # K8s API client
│   └── flux/        # FluxCD resource helpers
├── db/              # Database
│   ├── schema.ts    # Drizzle schema
│   └── migrate.ts   # Migration runner
├── auth/            # Authentication
│   ├── oauth/       # OAuth providers
│   └── sessions.ts  # Session management
├── rbac.ts          # RBAC policies
├── clusters.ts      # Multi-cluster config
└── audit.ts         # Audit logging
```

## Data Flow

### Resource List Request

1. User requests resource list
2. API route validates session
3. RBAC check for permissions
4. Query Kubernetes API for resources
5. Transform and cache response
6. Return JSON to client

### Real-time Updates

1. Client opens an SSE stream to `/api/v1/events`
2. Server polls Kubernetes resources while at least one client is connected
3. The first successful poll of a resource type is the baseline. What it finds goes into the version history, but causes no events or notifications. A resource that is still reconciling goes into the history once its outcome is known. A `SYNCED` event then tells clients that changes to this type are reported from now on
4. Later changes trigger SSE events
5. Client receives updates and refreshes UI. It also refreshes after a `SYNCED` event, to pick up changes from before that. If a refresh fails, the page keeps what it shows and tries again later

The server closes the stream of a client that reads nothing for 30 seconds while events wait, or that has more than 8 MiB of events waiting. It also closes all streams when it is asked to stop. The client then reconnects.

A client that loses the stream keeps trying to reconnect, at most 30 seconds apart, and at once when the browser is online again or the user returns to the tab. When the server ends the stream because the session has ended or lost its permission, the client waits until the user returns to the tab.

## Database Schema

### Core Tables

- **users** - User accounts
- **accounts** - Local password hashes and linked SSO accounts
- **sessions** - Active user sessions
- **audit_logs** - Action audit trail
- **clusters** - Multi-cluster configurations
- **rbac_policies** - Access control policies
- **rbac_bindings** - User-policy assignments
- **auth_providers** - SSO/OAuth configurations

## Deployment Model

### Helm/GitOps First

Production deployments are designed to run **inside** the Kubernetes cluster via Helm/GitOps:

- Uses pod ServiceAccount for authentication
- No kubeconfig file needed
- Accesses K8s API via in-cluster config
- Runs in `flux-system` namespace by default

Local out-of-cluster operation is supported for development/testing by mounting a kubeconfig file.

### Resource Requirements

**Minimum**:

- CPU: 100m
- Memory: 128Mi
- Storage: 1Gi

**Recommended**:

- CPU: 500m
- Memory: 512Mi
- Storage: 5Gi

## Security Model

### Authentication

- **Local**: Username/password with bcrypt hashing
- **SSO**: OAuth 2.0 / OIDC (GitHub, Google, GitLab, Generic)
- **Sessions**: Better Auth sessions stored in SQLite, referenced by a secure HTTP-only cookie

### Authorization (RBAC)

- **Roles**: admin, editor, viewer
- **Resources**: Per-type permissions
- **Namespaces**: Per-namespace access
- **Clusters**: Per-cluster permissions

### Audit

All actions logged to `audit_logs` table:

- Timestamp
- User
- Action type
- Resource affected
- Success/failure status

## Caching Strategy

Multi-layer caching reduces K8s API calls:

1. **Server Memory**: 30s TTL for dashboard data
2. **API Responses**: 15s TTL for individual requests
3. **Client-side Event Stream**: SSE keeps UI state fresh between cache refresh cycles

## Technology Stack

| Layer      | Technology                            |
| ---------- | ------------------------------------- |
| Frontend   | SvelteKit 3, Svelte 5, TailwindCSS v4 |
| Backend    | Node.js, SvelteKit API routes         |
| Database   | SQLite (better-sqlite3)               |
| ORM        | Drizzle ORM                           |
| K8s Client | @kubernetes/client-node               |
| Auth       | Better Auth, bcrypt, arctic, jose     |
| Icons      | @lucide/svelte                        |
| UI         | bits-ui, shadcn-svelte                |

## Extensibility

### Adding New Flux Resources

Adding a Flux resource type touches the resource type definitions, the server API (`src/routes/api/v1/flux/[resourceType]/`), the resource detail UI, the creation template, navigation, and the Helm chart's ClusterRole. Follow an existing resource end to end and update the user guide and tests. See [Contributing](./contributing.md#extending-resource-support).

## Performance Considerations

- **Large Clusters**: Consider increasing resources
- **Multi-cluster**: Each cluster adds API overhead
- **Real-time**: SSE connections have limits
- **Database**: SQLite sufficient for most use cases
