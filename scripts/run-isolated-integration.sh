#!/usr/bin/env bash
# Prepare the pinned Host while network access is available, then run every
# integration test inside a fresh network namespace with loopback only.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
fetch_host="$repo_root/test/integration/harness/fetch-host.sh"
run_base="${RUNNER_TEMP:-${TMPDIR:-/tmp}}"
run_root="$(mktemp -d "$run_base/freedom-runtime.XXXXXX")"
chmod 0700 "$run_root"

cleanup() {
  status=$?
  if [[ $status -eq 0 ]]; then
    rm -rf -- "$run_root"
  else
    printf 'Runtime workspace retained for diagnosis: %s\n' "$run_root" >&2
  fi
}
trap cleanup EXIT

export TMPDIR="$run_root/tmp"
export FREEDOM_HOST_CACHE="$run_root/host-cache"
mkdir -m 0700 -- "$TMPDIR" "$FREEDOM_HOST_CACHE"

host_extract="$run_root/host-preparation"
mkdir -m 0700 -- "$host_extract"
"$fetch_host" "$host_extract/extracted" >/dev/null
rm -rf -- "$host_extract"

host_tarball="$FREEDOM_HOST_CACHE/v2.5.1/opencode-linux-x64.tar.gz"
expected_sha256=44fb9fb3de611c98ea42a1f5b5fc016952044f69afafd392b86f867b64291def
actual_sha256="$(sha256sum < "$host_tarball" | cut -d ' ' -f 1)"
[[ "$actual_sha256" == "$expected_sha256" ]] || {
  printf 'Pinned Host tarball SHA-256 mismatch\n' >&2
  exit 1
}
[[ -f "$host_tarball" && ! -L "$host_tarball" ]] || {
  printf 'Pinned Host tarball is not a regular file\n' >&2
  exit 1
}

bun="$(command -v bun)"
export BUN_BIN="$bun"
export BUN_DIR
BUN_DIR="$(dirname "$bun")"
export ISOLATED_HOME="$run_root/home"
mkdir -m 0700 -- "$ISOLATED_HOME"
export FREEDOM_HOST_TARBALL="$host_tarball"
export FREEDOM_BUN_BIN="$bun"

printf 'Pinned Host tarball SHA-256: %s\n' "$actual_sha256"
printf 'Preparing Runtime inside an unprivileged network namespace\n'

# shellcheck disable=SC2016
env -i \
  PATH="$BUN_DIR:/usr/sbin:/usr/bin:/sbin:/bin" \
  HOME="$ISOLATED_HOME" \
  TMPDIR="$TMPDIR" \
  FREEDOM_HOST_CACHE="$FREEDOM_HOST_CACHE" \
  FREEDOM_HOST_TARBALL="$FREEDOM_HOST_TARBALL" \
  FREEDOM_BUN_BIN="$FREEDOM_BUN_BIN" \
  BUN_DIR="$BUN_DIR" \
  BUN_BIN="$BUN_BIN" \
  ISOLATED_HOME="$ISOLATED_HOME" \
  unshare -rn -- bash -euo pipefail -c '
  ip link set lo up
  interfaces="$(ip -o link show | awk -F": " "{print \$2}")"
  [[ "$interfaces" == "lo" ]]
  [[ "$(ip -o link show lo | grep -c "UP")" -ge 1 ]]
  [[ -z "$(ip route show)" ]]
  [[ -z "$(ip -6 route show)" ]]
  ! ip route get 198.51.100.1 >/dev/null 2>&1

  printf "Network namespace: %s\n" "$(readlink /proc/self/ns/net)"
  printf "Interfaces: %s\n" "$interfaces"
  printf "IPv4 routes: none\nIPv6 routes: none\n"

  exec env -i \
    PATH="$BUN_DIR:/usr/bin:/bin" \
    HOME="$ISOLATED_HOME" \
    TMPDIR="$TMPDIR" \
    FREEDOM_HOST_CACHE="$FREEDOM_HOST_CACHE" \
    FREEDOM_HOST_TARBALL="$FREEDOM_HOST_TARBALL" \
    FREEDOM_BUN_BIN="$FREEDOM_BUN_BIN" \
    FREEDOM_NETWORK_ISOLATED=1 \
    FREEDOM_INTEGRATION=1 \
    "$BUN_BIN" run test:integration
'
