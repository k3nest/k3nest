# shellcheck shell=bash
# Per-node cloud-init NoCloud seeds, served over HTTP on the bridge address.
# The VM learns the URL from its SMBIOS serial number:
#   ds=nocloud;s=http://<gw>:<port>/<node>/      (trailing slash is required)
# SMBIOS seeding is verified for x86_64 (SeaBIOS) and aarch64 (UEFI), both under TCG.
#
# node1 is the k3s server, all others are agents. The seeds carry the cluster
# token, so the seed directory is root-only; see design/06 for the known gap
# (pods can reach the seed server too).

: "${SEED_PORT:=8000}"
: "${K3S_VERSION:=v1.37.3+k3s1}"
SEED_ROOT="$RUN_DIR/seed"
CLUSTER_DIR="$STORAGE/cluster"
GUEST_DIR="$(dirname "$0")/guest"

# Cluster token and a dev SSH key, generated once and kept in the volume.
ensure_cluster_secrets() {
  mkdir -p "$CLUSTER_DIR/ssh"
  chmod 700 "$CLUSTER_DIR" "$CLUSTER_DIR/ssh"
  if [[ ! -s "$CLUSTER_DIR/token" ]]; then
    (umask 077; od -An -N24 -tx1 /dev/urandom | tr -d ' \n' > "$CLUSTER_DIR/token")
    log "generated cluster token: $CLUSTER_DIR/token"
  fi
  if [[ ! -f "$CLUSTER_DIR/ssh/id_ed25519" ]]; then
    ssh-keygen -q -t ed25519 -N '' -C k3nest-dev -f "$CLUSTER_DIR/ssh/id_ed25519"
    log "generated dev SSH key: $CLUSTER_DIR/ssh/id_ed25519 (use: k3nest-ssh <node-index>)"
  fi
}

# render_guest <file> <role> <peers>: fill placeholders, indent for a YAML block
render_guest() {
  sed -e "s|__ROLE__|$2|g" -e "s|__K3S_VERSION__|$K3S_VERSION|g" \
      -e "s|__NODES__|$NODES|g" -e "s|__GW__|$GW_IP|g" \
      -e "s|__DOMAIN__|$NET_DOMAIN|g" -e "s|__PEERS__|$3|g" "$1" \
    | sed 's/^/      /'
}

# write_seed <node-index>
write_seed() {
  local i=$1 name="node$1" dir="$SEED_ROOT/node$1" role=agent peers="" j
  (( i == 1 )) && role=server
  for (( j = 1; j <= NODES; j++ )); do (( j == i )) || peers+="node$j "; done
  mkdir -p "$dir"; chmod 700 "$SEED_ROOT" "$dir"

  cat > "$dir/meta-data" <<EOF
instance-id: k3nest-$name
local-hostname: $name
EOF
  printf '#cloud-config\n{}\n' > "$dir/vendor-data"

  {
    cat <<EOF
#cloud-config
hostname: $name
fqdn: $name.$NET_DOMAIN
ssh_authorized_keys:
  - $(cat "$CLUSTER_DIR/ssh/id_ed25519.pub")
write_files:
  - path: /etc/rancher/k3s/config.yaml
    permissions: '0600'
    content: |
      token: "$(cat "$CLUSTER_DIR/token")"
      node-ip: "$(node_ip "$i")"
EOF
    if [[ $role == server ]]; then
      cat <<EOF
      tls-san:
        - "$name.$NET_DOMAIN"
      write-kubeconfig-mode: "0600"
EOF
    else
      cat <<EOF
      server: "https://$(node_ip 1):6443"
EOF
    fi
    printf '  - path: /usr/local/sbin/k3nest-netcheck\n    permissions: %s\n    content: |\n' "'0755'"
    render_guest "$GUEST_DIR/netcheck.sh" "$role" "$peers"
    printf '  - path: /usr/local/sbin/k3nest-k3s\n    permissions: %s\n    content: |\n' "'0755'"
    render_guest "$GUEST_DIR/k3s.sh" "$role" "$peers"
    cat <<'EOF'
runcmd:
  - [/usr/local/sbin/k3nest-netcheck]
  - [systemd-run, --unit=k3nest-k3s, --description=k3nest k3s install, /usr/local/sbin/k3nest-k3s]
EOF
  } > "$dir/user-data"
  log "$name: seed written (role $role, k3s $K3S_VERSION)"
}

start_seed_server() {
  SEED_LOG="$STORAGE/logs/seed-http.log"
  : > "$SEED_LOG"
  export SEED_ROOT SEED_LOG
  socat "TCP-LISTEN:$SEED_PORT,bind=$GW_IP,fork,reuseaddr" "EXEC:$(dirname "$0")/httpd.sh" &
  log "seed server on http://$GW_IP:$SEED_PORT/ (pid $!), log: $SEED_LOG"
}

# smbios_args <node-index>; sets SMBIOS_ARGS
smbios_args() {
  SMBIOS_ARGS=(-smbios "type=1,serial=ds=nocloud;s=http://$GW_IP:$SEED_PORT/node$1/")
}
