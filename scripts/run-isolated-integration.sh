#!/usr/bin/env bash
# Prepare the pinned Host while network access is available, then run every
# integration test inside a Docker container whose network is disabled.
# Pass integration test files or --shard=N/TOTAL; without arguments every file runs.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
fetch_host="$repo_root/test/integration/harness/fetch-host.sh"
runtime_image=freedom-runtime:bun-1.4.5
if [[ $# -ne 1 || ! $1 =~ ^--shard=[1-9][0-9]*/[1-9][0-9]*$ ]]; then
  for file in "$@"; do
    [[ "$file" =~ ^test/integration/[A-Za-z0-9._-]+\.test\.ts$ && -f "$repo_root/$file" ]] || {
      printf 'Not an integration test file: %s\n' "$file" >&2
      exit 2
    }
  done
fi
run_base=/tmp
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
[[ -d "$repo_root/node_modules" && ! -L "$repo_root/node_modules" ]] || {
  printf 'Runtime dependencies must be installed in a real node_modules directory\n' >&2
  exit 1
}

runtime_workspace="$run_root/workspace"
mkdir -m 0700 -- "$runtime_workspace"
git -C "$repo_root" ls-files --cached --others --exclude-standard -z |
  tar -C "$repo_root" --exclude=node_modules --exclude=release-artifacts \
    --exclude=docs/superpowers/plans --null --files-from=- -cf - |
  tar -C "$runtime_workspace" -xf -

mkdir -m 0700 -- "$run_root/home"

printf 'Pinned Host tarball SHA-256: %s\n' "$actual_sha256"
printf 'Preparing Docker Runtime image from digest-pinned Bun and Node bases\n'
docker_security_options="$(docker info --format '{{json .SecurityOptions}}')"
docker build --pull --tag "$runtime_image" --file "$repo_root/scripts/runtime-container.Dockerfile" "$repo_root/scripts"

container_user="$(id -u):$(id -g)"
if [[ "$docker_security_options" == *name=rootless* ]]; then
  # Rootless Docker maps container root to the invoking host user; a matching
  # numeric UID would instead map to a subordinate host UID and lose bind access.
  container_user=0:0
fi
host_netns="$(readlink /proc/self/ns/net)"
printf 'Running Runtime with Docker network isolation\n'
docker run --rm \
  --network none \
  --read-only \
  --cap-drop ALL \
  --security-opt no-new-privileges \
  --user "$container_user" \
  --volume "$runtime_workspace:/workspace" \
  --volume "$repo_root/node_modules:/workspace/node_modules" \
  --volume "$run_root:/freedom-runtime" \
  --volume "$FREEDOM_HOST_CACHE:/freedom-runtime/host-cache:ro" \
  --workdir /workspace \
  --env HOME=/freedom-runtime/home \
  --env TMPDIR=/freedom-runtime/tmp \
  --env FREEDOM_HOST_CACHE=/freedom-runtime/host-cache \
  --env FREEDOM_HOST_TARBALL=/freedom-runtime/host-cache/v2.5.1/opencode-linux-x64.tar.gz \
  --env FREEDOM_BUN_BIN=/usr/local/bin/bun \
  --env FREEDOM_HOST_NETNS="$host_netns" \
  --entrypoint /bin/bash \
  "$runtime_image" -euo pipefail -c '
  "$PWD/scripts/check-runtime-network.sh"
  [[ "$(bun --version)" == "1.4.5" ]]
  [[ "$(node --version)" == "v22.24.0" ]]
  [[ -f "$FREEDOM_HOST_TARBALL" && ! -L "$FREEDOM_HOST_TARBALL" ]]
  [[ "$(sha256sum < "$FREEDOM_HOST_TARBALL" | cut -d " " -f 1)" == "'"$expected_sha256"'" ]]

  # Isolation is asserted above before the trust flag is provided to Runtime.
  # shellcheck disable=SC2016
  if [[ $# -eq 0 || $1 == --shard=* ]]; then
    set -- run test:integration "$@"
  else
    set -- x vitest run "$@"
  fi
  exec env -i \
    PATH=/usr/local/bin:/usr/bin:/bin \
    HOME=/freedom-runtime/home \
    TMPDIR=/freedom-runtime/tmp \
    FREEDOM_HOST_CACHE=/freedom-runtime/host-cache \
    FREEDOM_HOST_TARBALL=/freedom-runtime/host-cache/v2.5.1/opencode-linux-x64.tar.gz \
    FREEDOM_BUN_BIN=/usr/local/bin/bun \
    FREEDOM_NETWORK_ISOLATED=1 \
    FREEDOM_INTEGRATION=1 \
    /usr/local/bin/bun "$@"
' freedom-integration "$@"
