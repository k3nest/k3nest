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
    tar -xzf /tmp/helm.tar.gz -C /usr/local/bin --strip-components=1 "linux-$arch/helm"

# The image. Both QEMUs are installed so that the guests of either architecture can be tried on one machine; a release
# image needs only the QEMU and the firmware of its own architecture
FROM node:24-trixie-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      qemu-system-x86 qemu-system-arm qemu-efi-aarch64 qemu-utils \
      iproute2 iptables dnsmasq-base iputils-ping \
      ca-certificates curl tini openssh-client openssl \
 && rm -rf /var/lib/apt/lists/*
# K3NEST_CLUSTER: the supervisor creates the network and the virtual machines only where it is 1
ENV NODE_ENV=production K3NEST_CLUSTER=1
WORKDIR /opt/k3nest
COPY --from=build /opt/k3nest ./
COPY --from=helm /usr/local/bin/helm /usr/local/bin/helm
RUN chmod +x packages/cli/build/App.js packages/app/resources/k3nest-ssh \
 && ln -s /opt/k3nest/packages/cli/build/App.js /usr/local/bin/k3nest \
 && ln -s /opt/k3nest/packages/app/resources/k3nest-ssh /usr/local/bin/k3nest-ssh
VOLUME /storage
STOPSIGNAL SIGTERM
# The supervisor runs as root: it creates the bridge, the taps and the firewall rules, and opens /dev/kvm.
# tini is PID 1 and forwards the signals to it
ENTRYPOINT ["/usr/bin/tini", "--", "node", "packages/app/build/App.js"]
