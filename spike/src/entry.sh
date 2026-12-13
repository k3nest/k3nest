#!/usr/bin/env bash
# k3nest prototype entrypoint (throwaway spike):
# boot NODES VMs from qcow2 overlays on a cloud image, each with a serial log,
# on an internal bridge with DHCP (dnsmasq) and NAT, configured by cloud-init
# from NoCloud seeds whose URL is passed in the SMBIOS serial. cloud-init
# installs k3s: node1 as the server, the other nodes as agents. The API is
# forwarded on API_PORT and the admin kubeconfig is exported into the volume.
set -Eeuo pipefail

: "${STORAGE:=/storage}"
# Guest architecture follows the host by default (KVM needs them to match).
HOST_ARCH="$(uname -m)"
[[ "$HOST_ARCH" == arm64 ]] && HOST_ARCH=aarch64
: "${GUEST_ARCH:=$HOST_ARCH}"      # x86_64 | aarch64
: "${NODES:=2}"
: "${NODE_CPUS:=2}"
: "${NODE_MEM:=2048}"              # MiB, per node
: "${NODE_DISK:=20G}"
: "${SHUTDOWN_TIMEOUT:=150}"       # seconds; TCG guests shut down slowly
RUN_DIR=/run/k3nest
export STORAGE NET_PREFIX   # used by the k3nest-ssh helper

log()  { printf '[k3nest] %s\n' "$*"; }
warn() { printf '[k3nest] WARNING: %s\n' "$*" >&2; }
err()  { printf '[k3nest] ERROR: %s\n' "$*" >&2; }
die()  { err "$*"; exit 1; }

[[ "$NODES" =~ ^[1-9][0-9]?$ ]] || die "NODES must be 1..99, got '$NODES'"

# shellcheck source=arch.sh
source "$(dirname "$0")/arch.sh"
# shellcheck source=network.sh
source "$(dirname "$0")/network.sh"
# shellcheck source=seed.sh
source "$(dirname "$0")/seed.sh"

mkdir -p "$STORAGE/base" "$STORAGE/nodes" "$STORAGE/logs" "$RUN_DIR"

# --- accelerator: KVM only when present and the guest arch matches the host --
if [[ -e /dev/kvm && "$GUEST_ARCH" == "$HOST_ARCH" ]]; then
  ACCEL_ARGS=(-accel kvm -cpu host)
  log "guest arch $GUEST_ARCH on host $HOST_ARCH, accelerator: KVM"
else
  ACCEL_ARGS=(-accel tcg,thread=multi -cpu max)
  log "guest arch $GUEST_ARCH on host $HOST_ARCH"
  warn "no usable /dev/kvm for $GUEST_ARCH guests on $HOST_ARCH: using TCG software emulation (much slower; for development only)"
fi

base_name="$(basename "$BASE_IMAGE_URL")"
base="$STORAGE/base/$base_name"

# --- refuse existing node disks made from another base image (e.g. another
# arch) before downloading anything -------------------------------------------
disk_backing() { qemu-img info -U "$1" | sed -n 's/^backing file: \([^ ]*\).*/\1/p'; }
for d in "$STORAGE"/nodes/node*/disk.qcow2; do
  [[ -f "$d" ]] || continue
  b="$(disk_backing "$d")"
  [[ "$b" == "$base" ]] || die "$d is based on '$b', but GUEST_ARCH=$GUEST_ARCH needs '$base'. Use another volume, set GUEST_ARCH to match, or reset the nodes: rm -rf $STORAGE/nodes"
done

# --- base image: download once, verify against the published SHA256SUMS ----
if [[ ! -f "$base" ]]; then
  log "downloading base image $BASE_IMAGE_URL"
  curl -fL --retry 3 --progress-bar -o "$base.part" "$BASE_IMAGE_URL"
  expected="$(curl -fsSL "$BASE_IMAGE_SUMS_URL" | awk -v f="*$base_name" '$2 == f { print $1 }')"
  [[ -n "$expected" ]] || die "no checksum for $base_name in $BASE_IMAGE_SUMS_URL"
  echo "$expected  $base.part" | sha256sum -c --quiet - || die "checksum mismatch for $base_name"
  mv "$base.part" "$base"
  log "base image verified"
fi

# --- per-node overlay disk ---------------------------------------------------
prepare_disk() {  # prepare_disk <node-index>; sets DISK and FW_ARGS
  local dir="$STORAGE/nodes/node$1"
  DISK="$dir/disk.qcow2"
  mkdir -p "$dir"
  if [[ ! -f "$DISK" ]]; then
    qemu-img create -q -f qcow2 -F qcow2 -b "$base" "$DISK" "$NODE_DISK"
    log "node$1: created overlay $DISK (backing: $base_name)"
  else
    # Already checked at startup; keep the guard in case of later reuse.
    [[ "$(disk_backing "$DISK")" == "$base" ]] || die "node$1 disk has an unexpected backing file; reset it: rm -rf $dir"
  fi
  FW_ARGS=()
  if [[ -n "$FIRMWARE_CODE" ]]; then
    [[ -f "$dir/efivars.fd" ]] || cp --sparse=always "$FIRMWARE_VARS" "$dir/efivars.fd"
    FW_ARGS=(-drive "if=pflash,format=raw,unit=0,readonly=on,file=$FIRMWARE_CODE"
             -drive "if=pflash,format=raw,unit=1,file=$dir/efivars.fd")
  fi
}

# --- start one node ----------------------------------------------------------
declare -A NODE_PID=()    # node index -> qemu pid (only nodes still running)
declare -A PID_NODE=()    # qemu pid -> node index
TAIL_PIDS=()

start_node() {  # start_node <node-index>
  local i=$1 name="node$1"
  local serial_log="$STORAGE/logs/$name.serial.log"
  prepare_disk "$i"
  create_tap "$i"
  netdev_args "$i" "$TAP"
  write_seed "$i"
  smbios_args "$i"
  : > "$serial_log"

  "$QEMU_BIN" \
    -name "$name" \
    -machine "$MACHINE" "${ACCEL_ARGS[@]}" "${FW_ARGS[@]}" \
    -smp "$NODE_CPUS" -m "$NODE_MEM" \
    -drive "file=$DISK,if=virtio,format=qcow2,discard=unmap" \
    "${NET_ARGS[@]}" \
    "${SMBIOS_ARGS[@]}" \
    -display none -monitor none \
    -serial "file:$serial_log" \
    -qmp "unix:$RUN_DIR/$name.qmp,server=on,wait=off" \
    -pidfile "$RUN_DIR/$name.pid" &
  NODE_PID[$i]=$!
  PID_NODE[$!]=$i
  log "started $name (pid $!), serial log: $serial_log"

  # Mirror the serial log into the container log, prefixed with the node name.
  tail -n +1 -F "$serial_log" 2>/dev/null | sed -u "s/^/[$name] /" &
  TAIL_PIDS+=($!)
}

# --- kubeconfig: copy node1's admin kubeconfig into the volume once the API is
# up. Its server address is https://127.0.0.1:6443, which matches publishing
# the API with -p 127.0.0.1:6443:6443. It is an admin credential: never print it.
export_kubeconfig() {
  local out="$CLUSTER_DIR/kubeconfig" tmp="$CLUSTER_DIR/kubeconfig.tmp" n=0
  while (( n < 120 )); do   # up to 20 minutes
    if ( umask 077
         k3nest-ssh 1 'sudo k3s kubectl get --raw=/readyz >/dev/null 2>&1 && sudo cat /etc/rancher/k3s/k3s.yaml' \
           > "$tmp" 2>/dev/null ) && [[ -s "$tmp" ]]; then
      mv "$tmp" "$out"
      log "kubeconfig exported: $out (admin credential, server https://127.0.0.1:6443)"
      return 0
    fi
    sleep 10; n=$((n + 1))
  done
  rm -f "$tmp"
  warn "kubeconfig not exported: the API on node1 was not ready within 20 minutes"
}

qmp() {  # qmp <node-index> <command-json>
  printf '%s\n' '{"execute":"qmp_capabilities"}' "$2" \
    | socat -t 2 - "UNIX-CONNECT:$RUN_DIR/node$1.qmp" >/dev/null 2>&1 || true
}

# --- bring everything up -----------------------------------------------------
ensure_cluster_secrets
setup_network
mapfile -t INDICES < <(seq 1 "$NODES")
start_dnsmasq "${INDICES[@]}"
start_seed_server
for i in "${INDICES[@]}"; do start_node "$i"; done
export_kubeconfig &
TAIL_PIDS+=($!)   # background helpers are stopped together with the log mirrors

FAILED=0   # nodes that crashed or had to be killed

shutdown_all() {
  trap '' TERM INT
  local running=("${!NODE_PID[@]}")
  log "stop requested: ACPI power-down to ${#running[@]} node(s) (timeout ${SHUTDOWN_TIMEOUT}s)"
  local i
  for i in "${running[@]}"; do qmp "$i" '{"execute":"system_powerdown"}'; done

  local waited=0
  while (( ${#NODE_PID[@]} > 0 && waited < SHUTDOWN_TIMEOUT )); do
    sleep 1; waited=$((waited + 1))
    for i in "${!NODE_PID[@]}"; do
      if ! kill -0 "${NODE_PID[$i]}" 2>/dev/null; then
        wait "${NODE_PID[$i]}" 2>/dev/null || true
        log "node$i powered off cleanly after ${waited}s"
        unset 'NODE_PID[$i]'
      fi
    done
  done
  for i in "${!NODE_PID[@]}"; do
    err "node$i did not power off in ${SHUTDOWN_TIMEOUT}s, killing it"
    kill -TERM "${NODE_PID[$i]}" 2>/dev/null || true
    wait "${NODE_PID[$i]}" 2>/dev/null || true
    FAILED=$((FAILED + 1))
  done

  kill "${TAIL_PIDS[@]}" 2>/dev/null || true
  (( FAILED == 0 )) || die "$FAILED node(s) did not shut down cleanly"
  log "all nodes powered off cleanly"
  exit 0
}
trap shutdown_all TERM INT

# --- supervise: a node that exits on its own is logged; the others keep running
while (( ${#NODE_PID[@]} > 0 )); do
  rc=0; exited=""
  wait -n -p exited "${NODE_PID[@]}" || rc=$?
  [[ -n "$exited" && -n "${PID_NODE[$exited]:-}" ]] || continue
  i=${PID_NODE[$exited]}
  unset 'NODE_PID[$i]'
  FAILED=$((FAILED + 1))
  err "node$i exited without a stop request (qemu exit code $rc); ${#NODE_PID[@]} node(s) still running"
done

kill "${TAIL_PIDS[@]}" 2>/dev/null || true
die "all nodes have exited without a stop request"
