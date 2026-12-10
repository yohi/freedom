#!/bin/sh
# Fetch the pinned OpenCode host artifact for the Freedom integration harness (spec 12).
#
# - Release: anomalyco/opencode v2.5.1, asset opencode-linux-x64.tar.gz (Linux x64 only).
# - The SHA-256 is verified on the TARBALL before extraction. A mismatch is refused and nothing is extracted.
# - A cached tarball is reused only after the same checksum passes.
# - Cache: $FREEDOM_HOST_CACHE, default ${TMPDIR:-/tmp}/freedom-host-cache. Never under $HOME.
#
# Prints the absolute path of the extracted `opencode` binary on success.
set -eu

VERSION="v2.5.1"
ASSET="opencode-linux-x64.tar.gz"
URL="https://github.com/anomalyco/opencode/releases/download/${VERSION}/${ASSET}"
SHA256="44fb9fb3de611c98ea42a1f5b5fc016952044f69afafd392b86f867b64291def"

CACHE="${FREEDOM_HOST_CACHE:-${TMPDIR:-/tmp}/freedom-host-cache}"
case "$CACHE" in
  /*) ;;
  *) echo "fetch-host: cache path must be absolute: $CACHE" >&2; exit 2 ;;
esac
if [ -n "${HOME:-}" ]; then
  case "$CACHE/" in
    "$HOME"/*) echo "fetch-host: refusing a cache under \$HOME: $CACHE" >&2; exit 2 ;;
  esac
fi

DIR="$CACHE/$VERSION"
TARBALL="$DIR/$ASSET"
BIN_DIR="$DIR/bin"
BIN="$BIN_DIR/opencode"

mkdir -p "$DIR"

verify() {
  # Prints nothing; returns 0 only when the file's SHA-256 equals the pinned digest.
  actual=$(sha256sum "$1" | cut -d ' ' -f 1)
  [ "$actual" = "$SHA256" ]
}

if [ -f "$TARBALL" ] && ! verify "$TARBALL"; then
  echo "fetch-host: cached tarball fails the checksum; discarding it" >&2
  rm -f "$TARBALL"
  rm -rf "$BIN_DIR"
fi

if [ ! -f "$TARBALL" ]; then
  partial="$TARBALL.partial.$$"
  trap 'rm -f "$partial"' EXIT INT TERM
  curl -fsSL --proto '=https' --tlsv1.2 -o "$partial" "$URL"
  if ! verify "$partial"; then
    echo "fetch-host: SHA-256 mismatch for $URL; refusing to extract" >&2
    rm -f "$partial"
    exit 1
  fi
  mv "$partial" "$TARBALL"
  trap - EXIT INT TERM
fi

# Re-verify right before extraction (also covers the reuse path).
if ! verify "$TARBALL"; then
  echo "fetch-host: SHA-256 mismatch for $TARBALL; refusing to extract" >&2
  exit 1
fi

if [ ! -x "$BIN" ]; then
  staging="$DIR/bin.staging.$$"
  rm -rf "$staging"
  mkdir -p "$staging"
  tar -xzf "$TARBALL" -C "$staging" opencode
  chmod 0755 "$staging/opencode"
  rm -rf "$BIN_DIR"
  mv "$staging" "$BIN_DIR"
fi

echo "$BIN"
