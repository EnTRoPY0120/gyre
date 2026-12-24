---
sidebar_position: 4
---

# Production Access & Ingress Guide

This guide covers the various ways to expose Gyre in a production environment, ensuring secure and reliable access to the dashboard.

## Production Access Patterns

While `port-forward` is useful for development, production deployments require more robust access patterns. The most common methods are:

1. **Ingress Controller** (Recommended)
2. **Service Type: LoadBalancer**
3. **Internal Proxy** (e.g., behind a corporate VPN or SSO proxy)

Every pattern needs three things:

- **HTTPS in front of Gyre.** The chart runs Gyre in production mode, so session cookies are always `Secure` and browsers drop them over plain HTTP (except on `localhost`). Gyre serves plain HTTP only; terminate TLS at the ingress, gateway, or load balancer.
- **The correct origin.** `ORIGIN` must equal the URL in the browser. The chart derives it from the ingress or gateway hostname, or you set `origin`. Without either, it is `http://localhost:3000`, which only matches the default port-forward. A wrong origin makes admin form submissions fail with "Cross-site POST form submissions are forbidden" and breaks SSO callbacks.
- **A NetworkPolicy ingress rule.** The chart's NetworkPolicy is enabled by default and admits no traffic except `kubectl port-forward`. Each recipe below includes the rule it needs. See [Network Policy](./helm-reference.md#network-policy) for the defaults.

---

## Ingress Configuration (Recommended)

Using an Ingress Controller allows you to expose Gyre over HTTP/HTTPS with advanced features like SSL termination, path-based routing, and authentication. With a non-empty `ingress.tls`, the chart derives `ORIGIN` as `https://<first host>`; without it, the origin is `http://` and secure cookies will not work.

### Nginx Ingress Controller

For [ingress-nginx](https://kubernetes.github.io/ingress-nginx/), use the following configuration in your `values.yaml`:

```yaml
ingress:
  enabled: true
  className: nginx
  annotations:
    # Important for long-lived SSE streaming
    nginx.ingress.kubernetes.io/proxy-read-timeout: '3600'
    nginx.ingress.kubernetes.io/proxy-send-timeout: '3600'
    nginx.ingress.kubernetes.io/proxy-buffering: 'off'
    # Enable SSL redirection
    nginx.ingress.kubernetes.io/ssl-redirect: 'true'
    # Backup restore uploads can be up to 500 MB (kubeconfig uploads up to 10 MB)
    nginx.ingress.kubernetes.io/proxy-body-size: '500m'
  hosts:
    - host: gyre.example.com
      paths:
        - path: /
          pathType: Prefix
  tls:
    - secretName: gyre-tls
      hosts:
        - gyre.example.com

networkPolicy:
  ingress:
    namespaceSelector:
      matchLabels:
        kubernetes.io/metadata.name: ingress-nginx
    podSelector:
      matchLabels:
        app.kubernetes.io/name: ingress-nginx
```

`proxy-body-size: '500m'` matches Gyre's limit for backup restore uploads. A lower value such as `10m` is enough for kubeconfig uploads but makes larger restores fail at the proxy with `413`.

### Traefik Ingress

For [Traefik](https://doc.traefik.io/traefik/), use the following configuration:

```yaml
ingress:
  enabled: true
  className: traefik
  annotations:
    # Traefik-specific middleware (e.g., for HTTPS redirect)
    traefik.ingress.kubernetes.io/router.middlewares: 'flux-system-redirect-https@kubernetescrd'
    # Route through secure entrypoint
    traefik.ingress.kubernetes.io/router.entrypoints: 'websecure'
  hosts:
    - host: gyre.example.com
      paths:
        - path: /
          pathType: Prefix
  tls:
    - secretName: gyre-tls
      hosts:
        - gyre.example.com

networkPolicy:
  ingress:
    namespaceSelector:
      matchLabels:
        kubernetes.io/metadata.name: traefik
    podSelector:
      matchLabels:
        app.kubernetes.io/name: traefik
```

Adjust the namespace and pod labels to match your controller's installation.

---

## Kubernetes Gateway API (Future Standard)

The [Kubernetes Gateway API](https://gateway-api.sigs.k8s.io/) is the evolution of the Ingress API, providing more powerful and expressive routing capabilities.

### HTTPRoute Configuration

To use the Gateway API, enable it in your `values.yaml` and reference your existing `Gateway`:

```yaml
origin: https://gyre.example.com

gatewayApi:
  enabled: true
  parentRefs:
    - name: my-gateway
      namespace: gateway-namespace
  # Set this to true when the Gateway terminates TLS so Gyre derives
  # https:// ORIGIN/BETTER_AUTH_URL values.
  tls: true
  hostnames:
    - gyre.example.com
  # Default rule points to the Gyre service, but you can override it:
  # rules:
  #   - matches:
  #       - path: { type: PathPrefix, value: / }
  #     backendRefs:
  #       - name: gyre
  #         port: 80

networkPolicy:
  ingress:
    # Allow the namespace where the gateway's data-plane pods run
    namespaceSelector:
      matchLabels:
        kubernetes.io/metadata.name: gateway-namespace
```

Use `origin` when the public hostname is inherited from the Gateway or listener and is not repeated in chart values. When `origin` is empty, Gyre derives it from ingress first, then `gatewayApi.hostnames`, then falls back to `http://localhost:3000`.

The NetworkPolicy must admit the gateway's data-plane (proxy) pods, which may run in a different namespace from the `Gateway` resource. A `namespaceSelector` alone allows every pod in that namespace; add a `podSelector` to narrow it.

**Note:** Ensure your cluster has a Gateway API implementation installed (e.g., GKE Gateway, Istio, Linkerd, or an updated Nginx/Traefik controller with Gateway API support).

---

## Service Type: LoadBalancer

If your Kubernetes environment is in a cloud provider (AWS, GCP, Azure) and you want a dedicated IP address for Gyre without an Ingress Controller, you can use a `LoadBalancer` service.

Gyre does not terminate TLS itself, so terminate HTTPS at the load balancer and set `origin` to the URL users open. Update your `values.yaml`:

```yaml
origin: https://gyre.example.com

service:
  type: LoadBalancer
  port: 443
  # Cloud provider-specific annotations
  annotations:
    # Example for AWS: Use a Network Load Balancer (NLB) that terminates TLS
    service.beta.kubernetes.io/aws-load-balancer-type: 'nlb'
    service.beta.kubernetes.io/aws-load-balancer-ssl-cert: 'arn:aws:acm:region:account:certificate/id'
    service.beta.kubernetes.io/aws-load-balancer-ssl-ports: '443'

networkPolicy:
  ingress:
    additionalRules:
      - from:
          # Client or load balancer source ranges, depending on your provider
          # and externalTrafficPolicy. Narrow this where possible.
          - ipBlock:
              cidr: 10.0.0.0/8
        ports:
          - protocol: TCP
            port: 3000
```

Traffic from a load balancer reaches the pod from client IPs or node IPs, depending on the provider and `externalTrafficPolicy`, so the NetworkPolicy rule uses an `ipBlock` on the container port (`service.targetPort`, 3000) rather than a pod selector.

---

## Deploying Behind a Proxy

If Gyre is deployed behind an external proxy (like a corporate firewall or an identity-aware proxy), consider the following:

### Client IP Headers

Gyre does not read `X-Forwarded-*` headers by default. Behind an ingress controller or proxy, every request appears to come from the proxy's IP, so all users share one login rate limit (5 attempts per minute per IP) and audit logs record the proxy's address.

To use the real client IP, set adapter-node's `ADDRESS_HEADER` and `XFF_DEPTH` through `config.additionalConfig`. `XFF_DEPTH` is the number of trusted proxies in front of Gyre, counted from the right of `X-Forwarded-For`:

```yaml
config:
  additionalConfig:
    ADDRESS_HEADER: X-Forwarded-For
    XFF_DEPTH: '1'
```

Set these only when every client request passes through a proxy that sets the header; otherwise clients can spoof their address. Requests without the header, such as probes and Prometheus scrapes that reach the pod directly, count with the address of their connection. Set `XFF_DEPTH` to the exact number of proxies: with a higher number, requests fail or clients can spoof their address. `PROTOCOL_HEADER` and `HOST_HEADER` are only used when `ORIGIN` is unset, and the chart always sets `ORIGIN`.

### SSL/TLS and Cookies

Session cookies are always `Secure`. Terminate TLS at the proxy and set the public origin so callback URLs and auth redirects are generated correctly:

```yaml
origin: https://gyre.example.com
```

The proxy itself needs a NetworkPolicy ingress rule, as in the recipes above.

### Authentication Considerations

When using an external authentication proxy (like Cloudflare Access or Tailscale Funnel), integrate it with Gyre's current auth config model.

- **SSO/OIDC Integration**: Recommended for production. Configure providers in `auth.providers`, and allow outbound HTTPS to the identity provider in `networkPolicy.egress.additionalRules`.
- **Local Login Toggle**: Control local username/password login with `auth.localLoginEnabled`.

---

## Real-time Monitoring (SSE)

Gyre uses Server-Sent Events (SSE) for real-time monitoring of FluxCD resources. For SSE to work through a proxy/ingress, ensure:

1. **Timeouts**: Increase the proxy's read/write timeouts (as shown in the Nginx example above) to prevent premature connection drops.
2. **Buffering**: Disable proxy buffering for the event stream endpoint (`/api/v1/events`).
