#!/usr/bin/env bash
# =============================================================================
# Kiln — Ubuntu 24.04 ARM64 / AMD64 Cloud VM Bootstrap Script
# Installs Docker Engine, gVisor (runsc), hardened daemon.json, DOCKER-USER
# firewall rules, and systemd units. Run as root / sudo on a fresh VM.
# =============================================================================
set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then
  echo "Run this script with sudo or as root." >&2
  exit 1
fi

ARCH="$(dpkg --print-architecture)" # amd64 or arm64
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

echo "[1/6] Installing base packages..."
apt-get update -y
apt-get install -y ca-certificates curl gnupg iptables-persistent git

echo "[2/6] Installing Docker Engine..."
if ! command -v docker >/dev/null 2>&1; then
  curl -fsSL https://get.docker.com | sh
fi

echo "[3/6] Installing gVisor (runsc) for ${ARCH}..."
if ! command -v runsc >/dev/null 2>&1; then
  GVISOR_ARCH="$(uname -m)" # x86_64 or aarch64
  URL="https://storage.googleapis.com/gvisor/releases/release/latest/${GVISOR_ARCH}"
  curl -fsSL "${URL}/runsc" -o /usr/local/bin/runsc
  curl -fsSL "${URL}/runsc.sha512" -o /tmp/runsc.sha512
  (cd /usr/local/bin && sha512sum -c /tmp/runsc.sha512) || {
    echo "WARNING: runsc checksum verification failed; aborting." >&2
    rm -f /usr/local/bin/runsc /tmp/runsc.sha512
    exit 1
  }
  chmod 0755 /usr/local/bin/runsc
  ln -sf /usr/local/bin/runsc /usr/bin/runsc
  rm -f /tmp/runsc.sha512
fi

echo "[4/6] Installing hardened Docker daemon.json..."
install -d -m 0755 /etc/docker
install -m 0644 "${REPO_DIR}/infra/docker/daemon.json" /etc/docker/daemon.json
systemctl restart docker

echo "[5/6] Installing DOCKER-USER egress firewall..."
install -m 0755 "${REPO_DIR}/infra/firewall/kiln-docker-user.sh" /usr/local/bin/kiln-docker-user.sh
install -m 0644 "${REPO_DIR}/infra/firewall/kiln-firewall.service" /etc/systemd/system/kiln-firewall.service
systemctl daemon-reload
systemctl enable --now kiln-firewall.service

echo "[6/6] Smoke-testing gVisor (runsc)..."
docker run --runtime=runsc --rm --network=none --read-only alpine:latest echo "Kiln gVisor OK"

echo "Bootstrap complete. Next: configure /etc/kiln/worker.env, start Caddy (infra/caddy), and enable kiln-worker.service."
