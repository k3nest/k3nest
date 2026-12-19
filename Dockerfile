# The k3nest image: the supervisor (packages/app), the k3nest command (packages/cli) and what they run.

# The build: compiles the packages, and the native module of @lakutata/netif for the architecture of the image
FROM node:24-trixie-slim AS build
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /opt/k3nest
# The dependencies first: they are installed again only when a package.json or the lock file changes
COPY package.json package-lock.json ./
COPY packages/app/package.json packages/app/
COPY packages/cli/package.json packages/cli/
COPY packages/shared/package.json packages/shared/
COPY packages/ui/package.json packages/ui/
RUN npm ci --no-audit --no-fund
COPY packages packages
RUN npm run build \
 && npm prune --omit=dev --no-audit --no-fund \
 && rm -rf packages/*/src packages/*/build/tests packages/app/fixtures packages/ui/app packages/ui/.next

# Helm, which the supervisor runs for the administrators. The sums are those of get.helm.sh
FROM node:24-trixie-slim AS helm
ARG HELM_VERSION=v4.3.3
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl \
 && rm -rf /var/lib/apt/lists/*
RUN set -e; arch="$(dpkg --print-architecture)"; \
    case "$arch" in \
      amd64) sum=6cdf79e68da335e67f615c89c9ff090ff4733dbfef5ee8fd5f93ffbdd7460656 ;; \
      arm64) sum=4df87b2eb63600185b960efb3eb16524e4cc50a0165555943639fae4ca462637 ;; \
      *) echo "There is no helm for $arch" >&2; exit 1 ;; \
    esac; \
    curl -fsSLo /tmp/helm.tar.gz "https://get.helm.sh/helm-$HELM_VERSION-linux-$arch.tar.gz"; \
    echo "$sum  /tmp/helm.tar.gz" | sha256sum -c -; \
    tar -xzf /tmp/helm.tar.gz -C /usr/local/bin --strip-components=1 "linux-$arch/helm"; \
    mkdir -p /usr/share/doc/helm; \
    tar -xzOf /tmp/helm.tar.gz "linux-$arch/LICENSE" > /usr/share/doc/helm/copyright

# Tailscale, of both architectures: the container is the router of the virtual machines in the network of the external
# nodes, and the external nodes get it from here. The sums are those of pkgs.tailscale.com
FROM node:24-trixie-slim AS tailscale
ARG TAILSCALE_VERSION=1.106.6
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl \
 && rm -rf /var/lib/apt/lists/*
RUN set -e; for pair in amd64:x86_64:c5913f5e0ffe507759df6bdc318c6668b808dd798dd48ccdb085403c3b702eb7 \
                       arm64:aarch64:76acc25127c51ea02241030e996e986144d8b9e1097140bba84bd37853ed0c28; do \
      arch="${pair%%:*}"; rest="${pair#*:}"; name="${rest%%:*}"; sum="${rest#*:}"; \
      curl -fsSLo /tmp/tailscale.tgz "https://pkgs.tailscale.com/stable/tailscale_${TAILSCALE_VERSION}_$arch.tgz"; \
      echo "$sum  /tmp/tailscale.tgz" | sha256sum -c -; \
      mkdir -p "/opt/tailscale/$name"; \
      tar -xzf /tmp/tailscale.tgz -C "/opt/tailscale/$name" --strip-components=1; \
      echo "$TAILSCALE_VERSION" > "/opt/tailscale/$name/VERSION"; \
    done; \
    mkdir -p /usr/share/doc/tailscale; \
    curl -fsSLo /usr/share/doc/tailscale/copyright "https://raw.githubusercontent.com/tailscale/tailscale/v$TAILSCALE_VERSION/LICENSE"; \
    echo "a7ca6186a7963a0a60740f6047760eecd7a0234e8c38bd7e1e0bbcb324bda45b  /usr/share/doc/tailscale/copyright" | sha256sum -c -

# headscale, of both architectures: installed from here on a host of the person, for the network of the external nodes. The sums are
# those of its release
FROM node:24-trixie-slim AS headscale
ARG HEADSCALE_VERSION=0.29.8
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl \
 && rm -rf /var/lib/apt/lists/*
RUN set -e; for pair in amd64:x86_64:4f55dc066924bdc234a4b300c7330df4fbd89d42ba180176b6335d4a3c19759b \
                       arm64:aarch64:0b02e6f23e0fc3cbe679f9fd3abf9933f6c579e1cb7fca94e2d921d15948b755; do \
      arch="${pair%%:*}"; rest="${pair#*:}"; name="${rest%%:*}"; sum="${rest#*:}"; \
      mkdir -p "/opt/headscale/$name"; \
      curl -fsSLo "/opt/headscale/$name/headscale" "https://github.com/juanfont/headscale/releases/download/v${HEADSCALE_VERSION}/headscale_${HEADSCALE_VERSION}_linux_$arch"; \
      echo "$sum  /opt/headscale/$name/headscale" | sha256sum -c -; \
    done; \
    mkdir -p /usr/share/doc/headscale; \
    curl -fsSLo /usr/share/doc/headscale/copyright "https://raw.githubusercontent.com/juanfont/headscale/v$HEADSCALE_VERSION/LICENSE"; \
    echo "e77c52635a2043a215a2905d3cf5288562acdf119a32bc8fd794d45b542c9fd8  /usr/share/doc/headscale/copyright" | sha256sum -c -

# The image. Both QEMUs are installed: GUEST_ARCH may name the architecture that is not the one of the host
FROM node:24-trixie-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      qemu-system-x86 qemu-system-arm qemu-efi-aarch64 qemu-utils \
      iproute2 iptables nftables dnsmasq-base iputils-ping \
      ca-certificates curl tini openssh-client openssl \
 && rm -rf /var/lib/apt/lists/*
# K3NEST_CLUSTER: the supervisor creates the network and the virtual machines only where it is 1
ENV NODE_ENV=production K3NEST_CLUSTER=1
WORKDIR /opt/k3nest
COPY --from=build /opt/k3nest ./
COPY --from=helm /usr/local/bin/helm /usr/local/bin/helm
COPY --from=tailscale /opt/tailscale /opt/tailscale
COPY --from=headscale /opt/headscale /opt/headscale
# The licences, where Debian has those of its packages
COPY LICENSE /usr/share/doc/k3nest/copyright
COPY --from=helm /usr/share/doc/helm /usr/share/doc/helm
COPY --from=tailscale /usr/share/doc/tailscale /usr/share/doc/tailscale
COPY --from=headscale /usr/share/doc/headscale /usr/share/doc/headscale
RUN chmod +x packages/cli/build/App.js packages/app/resources/k3nest-ssh \
 && mkdir -p /usr/share/doc/nodejs && ln -s /usr/local/LICENSE /usr/share/doc/nodejs/copyright \
 && ln -s /opt/k3nest/packages/cli/build/App.js /usr/local/bin/k3nest \
 && ln -s /opt/k3nest/packages/app/resources/k3nest-ssh /usr/local/bin/k3nest-ssh \
 && own="$(uname -m)" && ln -s "/opt/tailscale/$own/tailscale" /usr/local/bin/tailscale && ln -s "/opt/tailscale/$own/tailscaled" /usr/local/sbin/tailscaled
# What GitHub shows on the page of the image, and the repository it belongs to
LABEL org.opencontainers.image.source="https://github.com/k3nest/k3nest" \
      org.opencontainers.image.title="K3Nest" \
      org.opencontainers.image.description="Run and manage a complete Kubernetes cluster from one container"
VOLUME /storage
STOPSIGNAL SIGTERM
# The supervisor runs as root: it creates the bridge, the taps and the firewall rules, and opens /dev/kvm.
# tini is PID 1 and forwards the signals to it
ENTRYPOINT ["/usr/bin/tini", "--", "node", "packages/app/build/App.js"]
