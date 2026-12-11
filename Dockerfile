# k3nest prototype image. Guest arch follows the host by default (GUEST_ARCH
# overrides: x86_64 or aarch64).
# Both QEMUs are installed so either can be tried on one machine; a real
# multi-arch image would install only the QEMU and firmware for its own arch.
FROM debian:trixie-slim

ARG DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      qemu-system-x86 qemu-system-arm qemu-efi-aarch64 qemu-utils \
      iproute2 iptables dnsmasq-base iputils-ping \
      ca-certificates curl socat tini openssh-client \
 && rm -rf /var/lib/apt/lists/*

COPY src/ /opt/k3nest/
RUN chmod +x /opt/k3nest/entry.sh /opt/k3nest/httpd.sh /opt/k3nest/k3nest-ssh \
 && ln -s /opt/k3nest/k3nest-ssh /usr/local/bin/k3nest-ssh

VOLUME /storage
STOPSIGNAL SIGTERM
ENTRYPOINT ["/usr/bin/tini", "--", "/opt/k3nest/entry.sh"]
