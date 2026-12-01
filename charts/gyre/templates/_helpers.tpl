{{/*
Expand the name of the chart.
*/}}
{{- define "gyre.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" }}
{{- end }}

{{/*
Create a default fully qualified app name.
*/}}
{{- define "gyre.fullname" -}}
{{- if .Values.fullnameOverride }}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- $name := default .Chart.Name .Values.nameOverride }}
{{- if contains $name .Release.Name }}
{{- .Release.Name | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- printf "%s-%s" .Release.Name $name | trunc 63 | trimSuffix "-" }}
{{- end }}
{{- end }}
{{- end }}

{{/*
Create the name of the Secret containing the encryption keys.
*/}}
{{- define "gyre.encryptionSecretName" -}}
{{- .Values.encryption.existingSecret | default (printf "%s-encryption" (include "gyre.fullname" .)) -}}
{{- end }}

{{/*
Create the name of the Secret containing the metrics token.
*/}}
{{- define "gyre.metricsSecretName" -}}
{{- .Values.metrics.existingSecret | default (printf "%s-metrics" (include "gyre.fullname" .)) -}}
{{- end }}

{{/*
Create chart name and version as used by the chart label.
*/}}
{{- define "gyre.chart" -}}
{{- printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" }}
{{- end }}

{{/*
Common labels
*/}}
{{- define "gyre.labels" -}}
helm.sh/chart: {{ include "gyre.chart" . }}
{{ include "gyre.selectorLabels" . }}
{{- if .Chart.AppVersion }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
{{- end }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end }}

{{/*
Selector labels
*/}}
{{- define "gyre.selectorLabels" -}}
app.kubernetes.io/name: {{ include "gyre.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end }}

{{/*
Create the name of the service account to use
*/}}
{{- define "gyre.serviceAccountName" -}}
{{- if .Values.serviceAccount.create }}
{{- default (include "gyre.fullname" .) .Values.serviceAccount.name }}
{{- else }}
{{- default "default" .Values.serviceAccount.name }}
{{- end }}
{{- end }}

{{/*
Public URL of Gyre: `origin`, else the first ingress or Gateway API hostname, else the
http://localhost:3000 address used by the documented `kubectl port-forward svc/<name> 3000:80`.
*/}}
{{- define "gyre.origin" -}}
{{- if .Values.origin -}}
{{- .Values.origin -}}
{{- else if and .Values.ingress.enabled (gt (len .Values.ingress.hosts) 0) -}}
{{- printf "%s://%s" (ternary "https" "http" (gt (len .Values.ingress.tls) 0)) (index .Values.ingress.hosts 0).host -}}
{{- else if and .Values.gatewayApi.enabled (gt (len .Values.gatewayApi.hostnames) 0) -}}
{{- printf "%s://%s" (ternary "https" "http" .Values.gatewayApi.tls) (index .Values.gatewayApi.hostnames 0) -}}
{{- else -}}
http://localhost:3000
{{- end -}}
{{- end }}

{{/*
True when no public hostname is configured and users reach Gyre through port-forward.
*/}}
{{- define "gyre.portForwardOrigin" -}}
{{- if not (or .Values.origin (and .Values.ingress.enabled (gt (len .Values.ingress.hosts) 0)) (and .Values.gatewayApi.enabled (gt (len .Values.gatewayApi.hostnames) 0))) -}}
true
{{- end -}}
{{- end }}
