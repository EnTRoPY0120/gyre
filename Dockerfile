# syntax=docker/dockerfile:1.4
# =============================================================================
# Stage 0: Build Kustomize from source to ensure latest Go stdlib (fixes CVEs)
# =============================================================================
# main.go is the official command without web access.
FROM --platform=$BUILDPLATFORM golang:1.27-bookworm AS kustomize-builder
ARG TARGETOS
ARG TARGETARCH
ARG KUSTOMIZE_VERSION=v5.8.1
COPY docker/kustomize/main.go /tmp/kustomize/
RUN mkdir -p /out && \
  cd /tmp/kustomize && \
  go mod init kustomize-builder && \
  go get sigs.k8s.io/kustomize/kustomize/v5@${KUSTOMIZE_VERSION} && \
  go mod edit -require=golang.org/x/text@v0.41.0 && \
  CGO_ENABLED=0 GOOS=${TARGETOS} GOARCH=${TARGETARCH} \
  go build -mod=mod -o /out/kustomize .

# =============================================================================
# Stage 1: Builder - Build the SvelteKit application
# =============================================================================
# The build output is platform-independent JavaScript, so build it natively once.
FROM --platform=$BUILDPLATFORM node:26-alpine3.23 AS builder

WORKDIR /build

RUN apk add --no-cache python3 make g++

RUN npm install -g pnpm@11.1.0

# Copy package manager metadata
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY documentation/package.json ./documentation/package.json

# Install all dependencies (including devDependencies for build)
# Use cache mount for faster rebuilds
RUN --mount=type=cache,target=/root/.local/share/pnpm/store \
  pnpm install --frozen-lockfile

# Copy source code
COPY . .

# Build the SvelteKit application
RUN pnpm build

# =============================================================================
# Stage 2: Production dependencies for the target platform
# =============================================================================
# Use the same Alpine Node.js base for build and runtime so better-sqlite3 is
# compiled against the runtime's ABI and C library (avoids ERR_DLOPEN_FAILED at
# startup).
FROM node:26-alpine3.23 AS prod-deps

WORKDIR /build

# Install native module build tools (better-sqlite3 has no prebuilt musl
# binaries for every supported architecture).
RUN apk add --no-cache python3 make g++

RUN npm install -g pnpm@11.1.0

# Copy package manager metadata
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY documentation/package.json ./documentation/package.json

RUN --mount=type=cache,target=/root/.local/share/pnpm/store \
  pnpm install --frozen-lockfile

# Reuse the pnpm store mount so the deploy step does not download packages again.
RUN --mount=type=cache,target=/root/.local/share/pnpm/store \
  pnpm deploy --filter gyre --prod /prod

# =============================================================================
# Stage 3: Runtime - Production image with security hardening
# =============================================================================
FROM node:26-alpine3.23 AS runtime

# Add metadata labels
LABEL org.opencontainers.image.title="Gyre" \
  org.opencontainers.image.description="Modern WebUI for FluxCD" \
  org.opencontainers.image.vendor="Gyre Project" \
  org.opencontainers.image.source="https://github.com/EnTRoPY0120/gyre"

# Upgrade OS packages and install CA certificates to pull in security patches.
# CI passes the date as APK_REFRESH so this layer is rebuilt at least daily;
# without it the build cache would keep serving a stale upgrade forever.
ARG APK_REFRESH=local
RUN echo "Refreshing Alpine packages (${APK_REFRESH})" && \
  apk upgrade --no-cache && \
  apk add --no-cache ca-certificates

# Copy Kustomize binary from kustomize-builder
COPY --from=kustomize-builder /out/kustomize /usr/local/bin/kustomize

# Create non-root user for security
RUN addgroup -S -g 1001 gyre && \
  adduser -S -D -H -u 1001 -h /app -s /sbin/nologin -G gyre -g gyre gyre

WORKDIR /app

# Copy the built application and the isolated production dependency tree
COPY --from=builder --chown=gyre:gyre /build/build ./build
COPY --from=prod-deps --chown=gyre:gyre /prod/package.json ./package.json
COPY --from=builder --chown=gyre:gyre /build/drizzle ./drizzle
COPY --from=prod-deps --chown=gyre:gyre /prod/node_modules ./node_modules

# Remove build-tool binaries that are not needed at runtime.
# @esbuild-kit is a transitive dependency of drizzle-kit (dev-only) that leaks
# into the production node_modules copy; its bundled esbuild Go binary (built
# with an old Go stdlib) would otherwise trigger CVE-2024-24790.
# @esbuild/* (e.g. @esbuild/linux-x64) are platform-specific binaries for the
# esbuild bundler, which is only needed at build time; the bundled Go binary
# triggers CVE-2025-68121 (Go crypto/tls, stdlib v1.23.x).
RUN rm -rf \
  /app/node_modules/@esbuild-kit \
  /app/node_modules/@esbuild \
  /app/node_modules/.pnpm/@esbuild-kit+* \
  /app/node_modules/.pnpm/@esbuild+* \
  /app/node_modules/.pnpm/esbuild@* \
  /usr/local/lib/node_modules/npm \
  /usr/local/lib/node_modules/corepack \
  /usr/local/bin/npm \
  /usr/local/bin/npx \
  /usr/local/bin/corepack

# Create data directory for SQLite database (PVC mount point)
RUN mkdir -p /data && chown -R gyre:gyre /data

# Switch to non-root user
USER gyre

# Expose port
EXPOSE 3000

# Environment variables
# BODY_SIZE_LIMIT: adapter-node's built-in body cap (default 512KB).
# Set to 500M to match the largest allowed upload (backup restore) so the
# adapter acts as a hard ceiling while hooks.server.ts enforces per-endpoint
# limits. This also protects against chunked uploads with no Content-Length.
ENV NODE_ENV=production \
  PORT=3000 \
  BODY_SIZE_LIMIT=500M \
  DATABASE_URL=/data/gyre.db \
  BACKUP_DIR=/data/backups \
  KUBECONFIG=/app/.kube/config

# Health check
# /api/v1/health is an app-process readiness endpoint with no K8s dependency.
# Avoids false-negative unhealthy status when cluster connectivity is unavailable.
HEALTHCHECK --interval=30s --timeout=10s --start-period=40s --retries=3 \
  CMD node -e "require('http').get('http://localhost:3000/api/v1/health', (r) => process.exit(r.statusCode === 200 ? 0 : 1)).on('error', () => process.exit(1))"

# Start the application
# Node.js 18+ handles signals properly, no init system needed
CMD ["node", "build/index.js"]
