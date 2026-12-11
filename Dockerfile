# k3nest prototype image (checkpoint 6). Prototype guests are x86_64 only;
# multi-arch (amd64 + arm64) comes after the prototype.
FROM debian:trixie-slim

ARG DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      qemu-system-x86 qemu-utils \
      iproute2 iptables dnsmasq-base iputils-ping \
      ca-certificates curl socat tini openssh-client \
 && rm -rf /var/lib/apt/lists/*

COPY src/ /opt/k3nest/
RUN chmod +x /opt/k3nest/entry.sh /opt/k3nest/httpd.sh /opt/k3nest/k3nest-ssh \
 && ln -s /opt/k3nest/k3nest-ssh /usr/local/bin/k3nest-ssh

VOLUME /storage
STOPSIGNAL SIGTERM
ENTRYPOINT ["/usr/bin/tini", "--", "/opt/k3nest/entry.sh"]
