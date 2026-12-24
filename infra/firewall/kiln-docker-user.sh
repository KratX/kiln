#!/usr/bin/env bash
# =============================================================================
# Kiln — Persistent DOCKER-USER egress firewall for preview bridges (10.200.0.0/16)
# Blocks cloud metadata (IMDS 169.254.169.254), RFC1918, CGNAT, and SMTP abuse.
# Complements enable_icc=false (which does NOT block host metadata/private egress).
# =============================================================================
set -euo pipefail

SUBNET="${KILN_PREVIEW_SUBNET:-10.200.0.0/16}"
CHAIN="DOCKER-USER"

if ! iptables -L "${CHAIN}" >/dev/null 2>&1; then
  echo "ERROR: iptables chain ${CHAIN} not found (is Docker running?)" >&2
  exit 1
fi

ensure_rule() {
  local rule=("$@")
  if ! iptables -C "${CHAIN}" "${rule[@]}" 2>/dev/null; then
    iptables -I "${CHAIN}" 1 "${rule[@]}"
  fi
}

# Insert in reverse priority order so ESTABLISHED,RELATED lands at position 1.
ensure_rule -s "${SUBNET}" -p tcp -m multiport --dports 25,465,587 -j DROP
ensure_rule -s "${SUBNET}" -d 100.64.0.0/10 -j DROP
ensure_rule -s "${SUBNET}" -d 192.168.0.0/16 -j DROP
ensure_rule -s "${SUBNET}" -d 172.16.0.0/12 -j DROP
ensure_rule -s "${SUBNET}" -d 10.0.0.0/8 -j DROP
ensure_rule -s "${SUBNET}" -d 169.254.0.0/16 -j DROP
ensure_rule -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT

echo "Kiln DOCKER-USER firewall rules verified for ${SUBNET}."
