---
sidebar_position: 8
---

# Troubleshooting

Common issues and their solutions.

## Installation Issues

### Pod Not Starting

**Symptom**: Pod stays in `Pending`, `CrashLoopBackOff`, or `CreateContainerConfigError`

**Solutions**:

1. Check pod status:

   ```bash
   kubectl get pods -n flux-system -l app.kubernetes.io/name=gyre
   ```

2. Check events:

   ```bash
   kubectl describe pod -n flux-system -l app.kubernetes.io/name=gyre
   ```

3. Common causes:
   - `CreateContainerConfigError`: a referenced Secret or key is missing, such as the encryption Secret, the metrics Secret (`GYRE_METRICS_TOKEN`), or a `PROVIDER_<NAME>_CLIENT_SECRET` key in `auth.providersExistingSecret`
   - Insufficient node capacity for the pod's requests
   - PersistentVolume not available (check storage class)
   - Image pull errors (check image tag and registry access)

### Cannot Access Web UI

**Symptom**: Connection refused or timeout, the login page loads but signing in does not stick, or admin forms fail with "Cross-site POST form submissions are forbidden"

**Solutions**:

1. Check service:

   ```bash
   kubectl get svc -n flux-system gyre
   ```

2. Verify pod is running:

   ```bash
   kubectl get pods -n flux-system -l app.kubernetes.io/name=gyre
   ```

3. Test port-forward:

   ```bash
   kubectl port-forward -n flux-system svc/gyre 3000:80
   ```

   Use local port 3000. Without `origin` or an ingress/gateway hostname, `ORIGIN` is `http://localhost:3000`; with another local port such as `8080:80`, admin forms fail with "Cross-site POST form submissions are forbidden". Set `origin: http://localhost:8080` if you need a different port.

4. If port-forward works but the ingress, gateway, or load balancer times out, the NetworkPolicy is blocking it. The chart's policy admits nothing except port-forward until you add `networkPolicy.ingress.podSelector`, `namespaceSelector`, or `additionalRules`. See [Network Policy](/installation/helm-reference#network-policy).

5. If the page loads but you are signed out again immediately, or forms are rejected as cross-site, check the origin and HTTPS:

   ```bash
   kubectl get deploy gyre -n flux-system \
     -o jsonpath='{.spec.template.spec.containers[0].env[?(@.name=="ORIGIN")].value}' && echo
   ```

   The value must equal the URL in your browser, including scheme and port. Session cookies are `Secure`, so access other than `localhost` must use HTTPS terminated in front of Gyre. See the [production access guide](/installation/production-access).

## Authentication Issues

### Cannot Login

**Symptom**: "Invalid username or password" error

**Solutions**:

1. Read the password from the configured admin Secret (default: `gyre-initial-admin-secret`):

   ```bash
   kubectl get secret "${GYRE_ADMIN_SECRET_NAME:-gyre-initial-admin-secret}" \
     -n flux-system \
     -o jsonpath='{.data.password}' | base64 -d && echo
   ```

2. If the password is no longer known, update the Secret. Enter a new strong password when prompted:

   ```bash
   read -r -s -p 'New admin password: ' new_password
   printf '\n'
   printf '%s' "$new_password" | kubectl create secret generic \
     "${GYRE_ADMIN_SECRET_NAME:-gyre-initial-admin-secret}" -n flux-system \
     --from-file=password=/dev/stdin --dry-run=client -o yaml | kubectl apply -f -
   unset new_password
   kubectl rollout restart deployment/gyre -n flux-system
   kubectl rollout status deployment/gyre -n flux-system
   ```

   Gyre keeps the current Secret password hash in memory, so restart the deployment after changing the Secret. The restart also ends the `admin` user's existing sessions. Adjust the namespace or deployment name if your release uses different values. Never edit the database password hash directly.

The in-cluster `admin` password is owned by the Kubernetes Secret. Changing it in the UI returns `403` with a message to update the Secret; use the steps above to rotate it. The `gyre.io/initial-password-consumed` label on the Secret is bookkeeping only; the password keeps working after it is set.

Other sign-in errors:

- "Account locked due to too many failed attempts. Try again in N seconds.": wait for the lockout to expire. Failed attempts are counted per username.
- "Local username/password sign-in is disabled.": `auth.localLoginEnabled` is `false`; sign in with SSO.
- "Too many requests. Please try again in N seconds.": the login rate limit (5 attempts per minute per client IP) was hit. Behind a proxy, all users share the proxy's IP unless `ADDRESS_HEADER` is set; see [Deploying Behind a Proxy](/installation/production-access#deploying-behind-a-proxy).

For local deployments, `ADMIN_PASSWORD` is used only when the first local admin is created; changing it does not reset an existing account. An authenticated local admin can change their own password or reset another user's password in Gyre. There is no supported offline password reset command for a locked-out local database.

### OAuth Login Fails

**Symptom**: Redirect loop, a redirect URI error at the identity provider, or an error after returning to Gyre

**Solutions**:

1. Verify the provider client secret exists in `auth.providersExistingSecret` under the key `PROVIDER_<NAME>_CLIENT_SECRET`, where `<NAME>` is the provider name uppercased with every non-alphanumeric character replaced by `_`:

   ```bash
   kubectl get secret <providers-existing-secret> -n flux-system \
     -o go-template='{{range $k, $v := .data}}{{$k}}{{"\n"}}{{end}}'
   ```

2. Check the redirect URI registered at the provider. It must be exactly `<ORIGIN>/api/v1/auth/<providerId>/callback`. **Admin → Auth Providers** shows the exact URL on each provider's card.

3. Verify `ORIGIN` matches the URL users open (see [Cannot Access Web UI](#cannot-access-web-ui)).

4. Allow outbound HTTPS to the provider. The chart's NetworkPolicy blocks it by default; add a rule in `networkPolicy.egress.additionalRules`. See [Network Policy](/installation/helm-reference#network-policy).

5. Check logs:

   ```bash
   kubectl logs -n flux-system deploy/gyre --tail=200 | grep -i oauth
   ```

## Cluster Connection Issues

### Cannot Connect to Cluster

**Symptom**: "Kubernetes Cluster Unavailable" banner or timeout

**Solutions**:

1. Verify ServiceAccount permissions:

   ```bash
   kubectl auth can-i --list --as=system:serviceaccount:flux-system:gyre
   ```

2. Check ClusterRoleBinding:

   ```bash
   kubectl get clusterrolebinding | grep gyre
   ```

3. Test K8s API access from the pod. The image has no `curl`; use BusyBox `wget`:

   ```bash
   kubectl exec -n flux-system deploy/gyre -- \
     wget -qO- -T 5 https://kubernetes.default.svc/healthz
   ```

   A timeout usually means the NetworkPolicy does not allow the API server's address. Set `networkPolicy.egress.apiServer.ipBlocks` to the API endpoint CIDRs.

### Changes Fail with Permission Denied

**Symptom**: Creating, editing, deleting, reconciling, suspending, or resuming a resource fails with `403` "Permission denied"

**Solution**: The chart's ClusterRole is read-only by default. Allow writes:

```yaml
rbac:
  clusterRole:
    readOnly: false
```

If the error persists, check the user's role and RBAC policies in **Admin → Policies**.

### Multi-Cluster Issues

**Symptom**: Cannot see resources from other clusters

**Solutions**:

1. Verify kubeconfig is valid:

   ```bash
   kubectl config view --raw
   ```

2. Check cluster context exists:

   ```bash
   kubectl config get-contexts
   ```

3. Test cluster connection:

   ```bash
   kubectl --context=other-cluster get nodes
   ```

4. If the error says that Gyre cannot use a field such as `exec` in a kubeconfig, upload one with the credentials in the file itself, such as a ServiceAccount token. This also applies to clusters added in older versions.

5. Allow egress from Gyre to the remote API server. The chart's NetworkPolicy blocks it by default; add the remote endpoint (often TCP 443 or 6443) to `networkPolicy.egress.additionalRules`.

## Performance Issues

### Slow Loading

**Symptom**: Pages take long to load

**Solutions**:

1. Raise resources above the defaults (`500m` CPU and `1Gi` memory limits):

   ```yaml
   resources:
     limits:
       cpu: 2000m
       memory: 2Gi
   ```

2. Check database size:

   ```bash
   kubectl exec -it -n flux-system \
     deployment/gyre -- \
     ls -lh /data/gyre.db
   ```

3. Clear cache:
   ```bash
   kubectl rollout restart deployment -n flux-system gyre
   ```

### High Memory Usage

**Symptom**: OOMKilled or high memory usage

**Solutions**:

1. Check for memory leaks:

   ```bash
   kubectl top pod -n flux-system -l app.kubernetes.io/name=gyre
   ```

2. Reduce cache TTL:

   ```yaml
   config:
     dashboardCacheTtlMs: 10000 # 10 seconds
   ```

3. Limit concurrent connections

## Resource Display Issues

### Resources Not Showing

**Symptom**: Empty list or "No resources found"

**Solutions**:

1. Verify FluxCD is installed:

   ```bash
   kubectl get pods -n flux-system
   ```

2. Check resource exists:

   ```bash
   kubectl get kustomizations -A
   ```

3. Verify RBAC permissions

4. Check logs:
   ```bash
   kubectl logs -n flux-system deploy/gyre --tail=200 | grep -i error
   ```

### Wrong Status Displayed

**Symptom**: Status doesn't match actual resource state

**Solutions**:

1. Refresh page (hard refresh: Ctrl+Shift+R)

2. Check SSE stream connection (`/api/v1/events`) in browser DevTools Network tab.
   Server endpoint: `src/routes/api/v1/events/+server.ts`, client store: `src/lib/stores/events.svelte.ts`.
   The notification menu shows "Connection error" or "Disconnected" while live updates are down. Gyre keeps trying to reconnect. If it does not recover, sign in again, or close other Gyre tabs: one session can have 3 streams (`GYRE_SSE_MAX_CONNECTIONS_PER_SESSION`).

3. Restart Gyre pod:
   ```bash
   kubectl rollout restart deployment -n flux-system gyre
   ```

## Database Issues

### Database Locked

**Symptom**: "database is locked" errors

**Solutions**:

1. Restart the pod:

   ```bash
   kubectl rollout restart deployment -n flux-system gyre
   ```

2. Check disk space:
   ```bash
   kubectl exec -it -n flux-system \
     deployment/gyre -- \
     df -h
   ```

### Data Loss

**Symptom**: Users, settings, or data missing

**Solutions**:

1. Check PersistentVolume:

   ```bash
   kubectl get pvc -n flux-system
   ```

2. Check Gyre's **Admin → Backups** page for an available database backup. Restore through the application or follow the [backup restore guide](/installation/helm-reference#restore-from-backup).

## Getting Help

If you can't resolve the issue:

1. **Check logs**:

   ```bash
   kubectl logs -n flux-system -l app.kubernetes.io/name=gyre --tail=100
   ```

2. **Gather information**:
   - Gyre version
   - Kubernetes version
   - FluxCD version
   - Browser console errors

3. **Open an issue**:
   - [GitHub Issues](https://github.com/entropy0120/gyre/issues)
   - Include logs and reproduction steps
