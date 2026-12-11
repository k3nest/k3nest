# shellcheck shell=bash
# Everything that depends on the guest architecture lives here, so that adding
# an architecture means adding one case branch, not touching the rest.
#
# Sets: QEMU_BIN, MACHINE, SERIAL_TTY (informational),
#       FIRMWARE_CODE / FIRMWARE_VARS (UEFI pflash images; empty = SeaBIOS),
#       BASE_IMAGE_URL, BASE_IMAGE_SUMS_URL (unless already set by the user).

UBUNTU_RELEASE="${UBUNTU_RELEASE:-noble}"
UBUNTU_BASE="https://cloud-images.ubuntu.com/${UBUNTU_RELEASE}/current"

case "$GUEST_ARCH" in
  x86_64)
    QEMU_BIN=qemu-system-x86_64
    MACHINE=q35
    SERIAL_TTY=ttyS0
    FIRMWARE_CODE=""   # SeaBIOS (QEMU default) boots Ubuntu cloud images
    FIRMWARE_VARS=""
    : "${BASE_IMAGE_URL:=${UBUNTU_BASE}/${UBUNTU_RELEASE}-server-cloudimg-amd64.img}"
    ;;
  aarch64)
    # UEFI only. gic-version=max: emulated GICv3 under TCG, the host's GIC under KVM.
    # SMBIOS reaches the guest through UEFI; cloud-init seeding verified (TCG).
    QEMU_BIN=qemu-system-aarch64
    MACHINE=virt,gic-version=max
    SERIAL_TTY=ttyAMA0
    FIRMWARE_CODE=/usr/share/AAVMF/AAVMF_CODE.fd      # no Secure Boot
    FIRMWARE_VARS=/usr/share/AAVMF/AAVMF_VARS.fd      # template, copied per node
    : "${BASE_IMAGE_URL:=${UBUNTU_BASE}/${UBUNTU_RELEASE}-server-cloudimg-arm64.img}"
    ;;
  *)
    echo "[k3nest] unknown GUEST_ARCH: $GUEST_ARCH (x86_64 or aarch64)" >&2
    exit 1
    ;;
esac

: "${BASE_IMAGE_SUMS_URL:=${UBUNTU_BASE}/SHA256SUMS}"
