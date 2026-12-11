# shellcheck shell=bash
# Everything that depends on the guest architecture lives here, so that adding
# an architecture means adding one case branch, not touching the rest.
#
# Sets: QEMU_BIN, MACHINE, SERIAL_TTY, FIRMWARE_ARGS (array),
#       BASE_IMAGE_URL, BASE_IMAGE_SUMS_URL (unless already set by the user).

UBUNTU_RELEASE="${UBUNTU_RELEASE:-noble}"
UBUNTU_BASE="https://cloud-images.ubuntu.com/${UBUNTU_RELEASE}/current"

case "$GUEST_ARCH" in
  x86_64)
    QEMU_BIN=qemu-system-x86_64
    MACHINE=q35
    SERIAL_TTY=ttyS0
    FIRMWARE_ARGS=()   # SeaBIOS (QEMU default) boots Ubuntu cloud images
    : "${BASE_IMAGE_URL:=${UBUNTU_BASE}/${UBUNTU_RELEASE}-server-cloudimg-amd64.img}"
    ;;
  aarch64)
    # Planned. Needs UEFI firmware (AAVMF), machine "virt", console ttyAMA0, and
    # a check that SMBIOS-based cloud-init seeding still works under UEFI.
    echo "[k3nest] GUEST_ARCH=aarch64 is not supported yet" >&2
    exit 1
    ;;
  *)
    echo "[k3nest] unknown GUEST_ARCH: $GUEST_ARCH" >&2
    exit 1
    ;;
esac

: "${BASE_IMAGE_SUMS_URL:=${UBUNTU_BASE}/SHA256SUMS}"
