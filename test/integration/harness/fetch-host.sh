#!/bin/sh
# Fetch the pinned OpenCode host artifact for the Freedom integration harness (spec 12).
#
# Usage: fetch-host.sh DEST
#
# - Release: anomalyco/opencode v2.5.1, asset opencode-linux-x64.tar.gz (Linux x64 only).
# - Only the TARBALL is cached. An extracted binary is never reused: every call extracts a fresh binary into DEST.
# - DEST must be absolute and must not exist. It is created with mode 0700 (normally inside a per-run root from
#   `runner.sh init`), so each run gets its own binary and parallel runs never replace each other's.
# - The cached tarball is first COPIED into DEST. That private copy is SHA-256 checked and is the file extracted, so
#   swapping the cache entry after the check cannot change what is extracted.
# - A cached tarball that fails the check is re-fetched (https only), checked again, and then atomically replaces the
#   cache entry (rename). Nothing else in the cache is deleted. Failing to update the cache is not fatal: the verified
#   private copy is still used.
# - The download ignores the user's curl config (`-q`) and gives up when the transfer stalls or takes too long; a
#   partial download never passes the SHA-256 check, so it is never extracted or published.
# - Cache: $FREEDOM_HOST_CACHE, default ${TMPDIR:-/tmp}/freedom-host-cache-<uid>. Never under $HOME (compared after
#   normalizing `..`, `//` and symlinks, on path-component boundaries). The cache directory and its version directory
#   must be real directories (not symlinks) owned by the current user and not group- or world-writable; a cached
#   tarball must be a regular file (not a symlink). Otherwise the script refuses.
# - Out of scope: a malicious process running as the same OS user.
#
# Prints the absolute path of DEST/opencode on success. On any failure it prints nothing to stdout, leaves no binary
# in DEST, and exits non-zero; nothing is executed.
set -eu
umask 077

VERSION="v2.5.1"
ASSET="opencode-linux-x64.tar.gz"
URL="https://github.com/anomalyco/opencode/releases/download/${VERSION}/${ASSET}"
SHA256="44fb9fb3de611c98ea42a1f5b5fc016952044f69afafd392b86f867b64291def"

die() {
  echo "fetch-host: $1" >&2
  exit "${2:-1}"
}

DEST=${1:-}
[ -n "$DEST" ] || die "usage: fetch-host.sh DEST" 2
case "$DEST" in
  /*) ;;
  *) die "DEST must be absolute: $DEST" 2 ;;
esac

ME=$(id -u)
CACHE="${FREEDOM_HOST_CACHE:-${TMPDIR:-/tmp}/freedom-host-cache-${ME}}"
case "$CACHE" in
  /*) ;;
  *) die "cache path must be absolute: $CACHE" 2 ;;
esac
if [ -n "${HOME:-}" ]; then
  # Normalized copies are used for this comparison only: $CACHE itself keeps its spelling, so the symlink checks
  # below still see a symlinked cache directory.
  cache_real=$(readlink -m -- "$CACHE") || die "cannot resolve the cache path: $CACHE" 2
  home_real=$(readlink -m -- "$HOME") || die "cannot resolve \$HOME: $HOME" 2
  case "$cache_real/" in
    "${home_real%/}"/*) die "refusing a cache under \$HOME: $CACHE" 2 ;;
  esac
fi

# Creates $1 (0700) when missing, then requires a real directory owned by this user without group/other write.
secure_dir() {
  [ -e "$1" ] || [ -L "$1" ] || mkdir -m 0700 "$1" 2>/dev/null || true
  [ ! -L "$1" ] || die "refusing a symlinked cache directory: $1"
  [ -d "$1" ] || die "cache directory is missing or not a directory: $1"
  [ "$(stat -c %u "$1")" = "$ME" ] || die "cache directory is not owned by the current user: $1"
  [ -z "$(find "$1" -maxdepth 0 -perm /022)" ] || die "cache directory is group- or world-writable: $1"
}

# Returns 0 only when the file's SHA-256 equals the pinned digest. The file is read from stdin so the output never
# depends on how `sha256sum` prints the file name.
verify() {
  actual=$(sha256sum < "$1" | cut -d ' ' -f 1)
  [ "$actual" = "$SHA256" ]
}

DIR="$CACHE/$VERSION"
TARBALL="$DIR/$ASSET"
secure_dir "$CACHE"
secure_dir "$DIR"
if [ -L "$TARBALL" ]; then
  die "refusing a symlinked cached tarball: $TARBALL"
fi
if [ -e "$TARBALL" ] && [ ! -f "$TARBALL" ]; then
  die "cached tarball is not a regular file: $TARBALL"
fi

mkdir -m 0700 "$DEST" 2>/dev/null || die "DEST already exists or cannot be created: $DEST"
COPY="$DEST/$ASSET"
BIN="$DEST/opencode"
published=""
ok=""
cleanup() {
  rm -f "$COPY"
  [ -z "$published" ] || rm -f "$published"
  if [ -z "$ok" ]; then
    rm -f "$BIN"
    rmdir "$DEST" 2>/dev/null || true
  fi
}
trap cleanup EXIT
trap 'exit 1' INT TERM HUP

if [ -f "$TARBALL" ]; then
  cp "$TARBALL" "$COPY"
  if ! verify "$COPY"; then
    echo "fetch-host: cached tarball fails the checksum; re-fetching: $TARBALL" >&2
    rm -f "$COPY"
  fi
fi

if [ ! -f "$COPY" ]; then
  # -q must be the first argument: it makes curl ignore ~/.curlrc. A stalled (< 10 KB/s for 60 s) or very long
  # transfer fails; the partial file then fails the SHA-256 check below like any other bad download.
  curl -q -fsSL --proto '=https' --tlsv1.2 --connect-timeout 30 --speed-limit 10240 --speed-time 60 \
    --max-time 1800 -o "$COPY" "$URL" || die "download failed: $URL"
  verify "$COPY" || die "SHA-256 mismatch for $URL; refusing to extract"
  # Publish to the cache through a private temp file and an atomic rename (never a partial or unverified entry).
  # Any failure here (mktemp, cp, verify, rename) only skips the cache update: the verified private copy is used.
  if published=$(mktemp "$DIR/.$ASSET.XXXXXX" 2>/dev/null) && cp "$COPY" "$published" && verify "$published" &&
    mv -fT "$published" "$TARBALL"; then
    published=""
  else
    echo "fetch-host: could not update the cache (continuing with the verified private copy)" >&2
  fi
fi

# Final check on the private copy, right before extracting it.
verify "$COPY" || die "SHA-256 mismatch for $COPY; refusing to extract"
tar -xzf "$COPY" -C "$DEST" --no-same-owner --no-same-permissions opencode || die "extraction failed"
[ -f "$BIN" ] && [ ! -L "$BIN" ] || die "the tarball did not yield a regular opencode file"
chmod 0700 "$BIN"
# Report success only after the path was written: if that fails, `set -e` exits before `ok` is set and cleanup
# removes the binary (no failure leaves a binary behind).
echo "$BIN"
ok=1
