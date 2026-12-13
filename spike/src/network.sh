# shellcheck shell=bash
# Internal network for the node VMs: one bridge, one tap per node, dnsmasq for
# DHCP/DNS, and NAT out through the container's own interface.
#
# Needs: --cap-add NET_ADMIN and --device /dev/net/tun on `docker run`.
# Everything here lives in the container's network namespace only.

: "${NET_PREFIX:=10.89.0}"         # internal /24 (placeholder default)
: "${NET_DOMAIN:=k3nest.internal}"
: "${VHOST:=auto}"                 # auto | on | off
: "${API_PORT:=6443}"              # container port forwarded to the server's API
BRIDGE=k3br0
GW_IP="$NET_PREFIX.1"

node_mac() { printf '52:54:00:6b:6e:%02x' "$1"; }    # $1 = node index (1..)
node_ip()  { printf '%s.%d' "$NET_PREFIX" "$((10 + $1))"; }

pick_iptables() {
  if iptables -t nat -S >/dev/null 2>&1; then IPT=iptables
  elif iptables-legacy -t nat -S >/dev/null 2>&1; then IPT=iptables-legacy
  else die "iptables does not work here: is --cap-add NET_ADMIN set?"
  fi
}

setup_network() {
  [[ -c /dev/net/tun ]] || die "/dev/net/tun is missing: add --device /dev/net/tun"
  pick_iptables

  # A restarted container gets a fresh network namespace, but stay idempotent.
  ip link del "$BRIDGE" 2>/dev/null || true
  ip link add "$BRIDGE" type bridge || die "cannot create a bridge: add --cap-add NET_ADMIN"
  ip addr add "$GW_IP/24" dev "$BRIDGE"
  ip link set "$BRIDGE" up

  if [[ "$(cat /proc/sys/net/ipv4/ip_forward)" != 1 ]]; then
    echo 1 > /proc/sys/net/ipv4/ip_forward 2>/dev/null \
      || die "IP forwarding is off and cannot be enabled: add --sysctl net.ipv4.ip_forward=1"
  fi
  local rule=(POSTROUTING -s "$NET_PREFIX.0/24" ! -o "$BRIDGE" -j MASQUERADE)
  "$IPT" -t nat -C "${rule[@]}" 2>/dev/null || "$IPT" -t nat -A "${rule[@]}"

  # Forward the Kubernetes API (published with e.g. -p 127.0.0.1:6443:6443) to
  # the server node. Replies return through conntrack; no extra SNAT needed.
  local api=(PREROUTING -p tcp ! -i "$BRIDGE" --dport "$API_PORT" -j DNAT --to-destination "$(node_ip 1):6443")
  "$IPT" -t nat -C "${api[@]}" 2>/dev/null || "$IPT" -t nat -A "${api[@]}"

  log "network: bridge $BRIDGE $GW_IP/24, NAT via $IPT, API :$API_PORT -> $(node_ip 1):6443"
}

# start_dnsmasq <node-index>...  (fixed lease per node, keyed by MAC)
start_dnsmasq() {
  local args=() i
  for i in "$@"; do
    args+=(--dhcp-host="$(node_mac "$i"),node$i,$(node_ip "$i"),infinite")
  done
  : > "$STORAGE/logs/dnsmasq.log"
  dnsmasq --keep-in-foreground --user=root \
    --interface="$BRIDGE" --bind-interfaces \
    --dhcp-authoritative --dhcp-range="$NET_PREFIX.100,$NET_PREFIX.199,12h" \
    "${args[@]}" \
    --dhcp-leasefile="$RUN_DIR/dnsmasq.leases" \
    --domain="$NET_DOMAIN" --local="/$NET_DOMAIN/" --expand-hosts \
    --log-dhcp --log-queries --log-facility="$STORAGE/logs/dnsmasq.log" &
  DNSMASQ_PID=$!
  # Mirror DHCP events into the container log.
  tail -n +1 -F "$STORAGE/logs/dnsmasq.log" 2>/dev/null \
    | grep --line-buffered -E 'DHCP(DISCOVER|OFFER|REQUEST|ACK|NAK)' \
    | sed -u 's/^[^]]*\]: /[dnsmasq] /' &
  log "dnsmasq started (pid $DNSMASQ_PID), log: $STORAGE/logs/dnsmasq.log"
}

# create_tap <node-index>; sets TAP
create_tap() {
  TAP="k3tap$1"
  ip link del "$TAP" 2>/dev/null || true
  ip tuntap add dev "$TAP" mode tap
  ip link set "$TAP" master "$BRIDGE" up
}

# netdev_args <node-index> <tap>; sets NET_ARGS
netdev_args() {
  local vhost=off
  case "$VHOST" in
    on)   vhost=on ;;
    off)  vhost=off ;;
    auto) [[ -c /dev/vhost-net && "${ACCEL_ARGS[1]}" == kvm ]] && vhost=on ;;
  esac
  NET_ARGS=(
    -netdev "tap,id=net0,ifname=$2,script=no,downscript=no,vhost=$vhost"
    -device "virtio-net-pci,netdev=net0,mac=$(node_mac "$1")"
  )
  log "node$1: mac $(node_mac "$1"), ip $(node_ip "$1") (DHCP), tap $2, vhost=$vhost"
}
