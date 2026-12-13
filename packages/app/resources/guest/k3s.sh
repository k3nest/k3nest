#!/bin/sh
# Installs k3s (pinned version) as server or agent, then reports progress to the
# serial console as K3NEST-CHECK lines. Must never print the token or kubeconfig:
# the serial log ends up in `docker logs` and in the storage volume.
# The token, node IP and server URL come from /etc/rancher/k3s/config.yaml (0600).
# Placeholders (__X__) are filled in by seed.sh.
exec > /dev/console 2>&1
ROLE=__ROLE__                       # server | agent
NODES=__NODES__
up()  { cut -d. -f1 /proc/uptime; }
say() { echo "K3NEST-CHECK [t=$(up)s] $*"; }
SVC=k3s; [ "$ROLE" = agent ] && SVC=k3s-agent

say "installing k3s __K3S_VERSION__ as $ROLE"
if ! curl -sfL https://get.k3s.io \
    | INSTALL_K3S_VERSION='__K3S_VERSION__' INSTALL_K3S_EXEC="$ROLE" sh - \
      > /var/log/k3nest-k3s-install.log 2>&1; then
  say "install FAILED; last lines of /var/log/k3nest-k3s-install.log:"
  tail -n 15 /var/log/k3nest-k3s-install.log
  exit 1
fi
say "install done; $SVC is $(systemctl is-active "$SVC")"

# Kernel feature check (answers "does this base image have what k3s needs").
k3s check-config 2>&1 | sed 's/\x1b\[[0-9;]*m//g' > /var/log/k3nest-check-config.log
say "check-config: $(grep -E '^STATUS' /var/log/k3nest-check-config.log)"
grep -E ': (missing|fail)' /var/log/k3nest-check-config.log | head -n 12 | sed 's/^/K3NEST-CHECK   /'

if [ "$ROLE" = server ]; then
  last=""; i=0
  while [ "$i" -lt 240 ]; do        # up to 20 minutes
    st=$(k3s kubectl get nodes --no-headers 2>/dev/null | awk '{printf "%s=%s ", $1, $2}')
    if [ "$st" != "$last" ]; then say "nodes: ${st:-<api not ready>}"; last=$st; fi
    ready=$(k3s kubectl get nodes --no-headers 2>/dev/null | awk '$2 == "Ready"' | wc -l)
    if [ "$ready" -ge "$NODES" ]; then
      say "cluster ready: $ready/$NODES nodes Ready"
      say "pods: $(k3s kubectl get pods -A --no-headers 2>/dev/null | awk '{printf "%s=%s ", $2, $4}')"
      exit 0
    fi
    sleep 5; i=$((i + 1))
  done
  say "TIMEOUT waiting for $NODES Ready nodes; k3s journal tail:"
  journalctl -u k3s -n 30 --no-pager | cut -c1-220
  exit 1
else
  i=0
  while [ "$i" -lt 240 ]; do
    if systemctl is-active -q k3s-agent; then say "k3s-agent active"; exit 0; fi
    sleep 5; i=$((i + 1))
  done
  say "TIMEOUT: k3s-agent not active; journal tail:"
  journalctl -u k3s-agent -n 30 --no-pager | cut -c1-220
  exit 1
fi
