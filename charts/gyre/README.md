# Gyre Helm Chart

Modern WebUI for FluxCD with real-time monitoring, RBAC, and comprehensive resource management.

[![Type](https://img.shields.io/badge/type-application-informational.svg)](Chart.yaml)
[![GitHub release](https://img.shields.io/github/v/release/entropy0120/gyre?label=version&style=flat)](https://github.com/entropy0120/gyre/releases/latest)

## Documentation

Comprehensive documentation for the Helm chart, including configuration options, installation, and upgrades, has been migrated to the official documentation site:

**[Helm Chart Documentation](https://entropy0120.github.io/gyre/installation/helm-reference)**

## Quick Start

```bash
# Install Gyre
helm install gyre oci://ghcr.io/entropy0120/charts/gyre \
  --version 0.8.0 \
  --namespace flux-system \
  --create-namespace
```

The chart generates and retains the encryption and metrics Secrets automatically. For production, you can provide externally managed Secrets through `encryption.existingSecret` and `metrics.existingSecret`.

Defaults to know before first use:

- `rbac.clusterRole.readOnly: true`: the UI can read Flux resources but cannot create, change, reconcile, or suspend them. Set it to `false` to allow writes.
- `networkPolicy.enabled: true`: only `kubectl port-forward` reaches the pod. Allow your ingress controller, gateway, load balancer, or Prometheus with `networkPolicy.ingress`, and SSO or remote clusters with `networkPolicy.egress.additionalRules`.
- Without `origin` or an ingress/gateway hostname, `ORIGIN` is `http://localhost:3000`, which matches `kubectl port-forward -n flux-system svc/gyre 3000:80`. Set `origin` to the exact browser URL for any other access, and serve it over HTTPS.

For more detailed configuration, please refer to the **[Helm Chart Reference](https://entropy0120.github.io/gyre/installation/helm-reference)**.

## Support

- **Issues**: https://github.com/EnTRoPY0120/gyre/issues
- **Repository**: https://github.com/EnTRoPY0120/gyre
- **Discussions**: https://github.com/EnTRoPY0120/gyre/discussions

## License

MIT License - See [LICENSE](../../LICENSE) file for details.
