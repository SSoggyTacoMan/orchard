{{- define "member.labels" -}}
app.kubernetes.io/name: {{ .name }}
app.kubernetes.io/instance: {{ .root.Release.Name }}
app.kubernetes.io/part-of: orchard
app.kubernetes.io/managed-by: helm
orchard.my/member-cluster: {{ .root.Values.clusterId | quote }}
{{- end -}}

{{- define "member.clusterId" -}}
{{- $id := required "clusterId is required: use the id this cluster has in Orchard (Instance admin > Clusters)" .Values.clusterId -}}
{{- if eq $id "home" -}}
{{- fail "clusterId must not be home: the home cluster runs the main orchard chart" -}}
{{- end -}}
{{- if not (regexMatch "^[a-z]([a-z0-9-]{0,22}[a-z0-9])?$" $id) -}}
{{- fail "clusterId must be lowercase letters, digits and dashes, start with a letter, end with a letter or digit, and be at most 24 characters" -}}
{{- end -}}
{{- $id -}}
{{- end -}}

{{- define "member.serverUser" -}}
{{- .Values.admissionPolicies.serverUser | default (printf "system:serviceaccount:%s:%s" .Values.namespace .Values.identity.serviceAccount) -}}
{{- end -}}

{{- define "member.mapApiVersion" -}}
{{- if .Capabilities.APIVersions.Has "admissionregistration.k8s.io/v1/MutatingAdmissionPolicy" -}}
v1
{{- else if .Capabilities.APIVersions.Has "admissionregistration.k8s.io/v1beta1/MutatingAdmissionPolicy" -}}
v1beta1
{{- else -}}
v1
{{- end -}}
{{- end }}

{{- define "member.ciliumPolicies" -}}
{{- if or .Values.cilium.enabled (.Capabilities.APIVersions.Has "cilium.io/v2/CiliumNetworkPolicy") -}}true{{- end -}}
{{- end -}}

{{- define "member.priorityClass" -}}
{{- if .Values.priorityClasses.enabled }}
priorityClassName: orchard-platform
{{- end }}
{{- end }}

{{- define "member.metricsIngressSelector" -}}
{{- $parts := list -}}
{{- range $k, $v := . -}}
{{- $parts = append $parts (printf "%s=%s" $k $v) -}}
{{- end -}}
{{- join "," $parts -}}
{{- end -}}

{{- define "member.untrustedNamespaces" -}}
{{- $names := concat (.Values.networkPolicy.platform.untrustedNamespaces | default list) (.Values.databases.clientNamespaces | default list) -}}
{{- toJson (uniq (compact $names)) -}}
{{- end -}}

{{- define "member.trustedNamespaceExpressions" -}}
- { key: orchard.my/managed, operator: DoesNotExist }
- { key: orchard.dev/managed, operator: DoesNotExist }
{{- $untrusted := include "member.untrustedNamespaces" . | fromJsonArray }}
{{- if $untrusted }}
- { key: kubernetes.io/metadata.name, operator: NotIn, values: {{ toJson $untrusted }} }
{{- end }}
{{- end -}}

{{- define "member.shipping" -}}
{{- if or .Values.metrics.enabled .Values.logs.enabled -}}true{{- end -}}
{{- end -}}
