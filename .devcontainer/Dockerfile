FROM mcr.microsoft.com/devcontainers/javascript-node:26-trixie

ARG TARGETARCH
ARG KIND_VERSION=v0.33.0
ARG FLUX_VERSION=2.9.5

USER root

RUN set -eux; \
	apt-get update; \
	apt-get install -y --no-install-recommends \
		ca-certificates \
		curl \
		gnupg; \
	mkdir -p /etc/apt/keyrings; \
	curl -fsSL https://pkgs.k8s.io/core:/stable:/v1.37/deb/Release.key | gpg --dearmor -o /etc/apt/keyrings/kubernetes-apt-keyring.gpg; \
	echo "deb [signed-by=/etc/apt/keyrings/kubernetes-apt-keyring.gpg] https://pkgs.k8s.io/core:/stable:/v1.37/deb/ /" > /etc/apt/sources.list.d/kubernetes.list; \
	curl -fsSL https://packages.buildkite.com/helm-linux/helm-debian/gpgkey -o /tmp/helm.gpg; \
	if [ "$(gpg --show-keys --with-colons /tmp/helm.gpg | awk -F: '$1 == "fpr" { print $10; exit }')" != "DDF78C3E6EBB2D2CC223C95C62BA89D07698DBC6" ]; then echo "Unexpected Helm APT key fingerprint" >&2; exit 1; fi; \
	gpg --dearmor -o /etc/apt/keyrings/helm.gpg /tmp/helm.gpg; \
	rm /tmp/helm.gpg; \
	echo "deb [signed-by=/etc/apt/keyrings/helm.gpg] https://packages.buildkite.com/helm-linux/helm-debian/any/ any main" > /etc/apt/sources.list.d/helm-stable-debian.list; \
	apt-get update; \
	apt-get install -y --no-install-recommends \
		helm \
		kubectl; \
	rm -rf /var/lib/apt/lists/*

# Checksums match .github/actions/install-k8s-tools; update both when bumping versions.
RUN set -eux; \
	arch="${TARGETARCH:-$(dpkg --print-architecture)}"; \
	case "${arch}" in \
		amd64) \
			kind_sha256=aee6151561422756b764a4ae28e7f44cda5af5a9eead3cc9985112b1de8d8e0d; \
			flux_sha256=b853df82adfd7736f580692f9f734473d571606307139f8fd20c2a80dd1ff473 ;; \
		arm64) \
			kind_sha256=20022bee6cfcd5086cb7234d218e3454e6090022f2a8f55d1fa7fcf42c3867a2; \
			flux_sha256=f3e159af616ec0b9bd0a405c2185cf09d06b74652c1de3c7f377e8166826651a ;; \
		*) echo "Unsupported architecture: ${arch}" >&2; exit 1 ;; \
	esac; \
	tmpdir="$(mktemp -d)"; \
	curl -fsSL --retry 5 --retry-all-errors --retry-delay 2 -o "${tmpdir}/kind" "https://kind.sigs.k8s.io/dl/${KIND_VERSION}/kind-linux-${arch}"; \
	echo "${kind_sha256}  ${tmpdir}/kind" | sha256sum --check --strict; \
	curl -fsSL --retry 5 --retry-all-errors --retry-delay 2 -o "${tmpdir}/flux.tar.gz" "https://github.com/fluxcd/flux2/releases/download/v${FLUX_VERSION}/flux_${FLUX_VERSION}_linux_${arch}.tar.gz"; \
	echo "${flux_sha256}  ${tmpdir}/flux.tar.gz" | sha256sum --check --strict; \
	tar -xzf "${tmpdir}/flux.tar.gz" -C "${tmpdir}" flux; \
	install -m 0755 "${tmpdir}/kind" /usr/local/bin/kind; \
	install -m 0755 "${tmpdir}/flux" /usr/local/bin/flux; \
	rm -rf "${tmpdir}"

RUN npm install --global pnpm@11.1.0

USER node
