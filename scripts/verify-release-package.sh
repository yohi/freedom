#!/usr/bin/env bash
# Release artifact producer: no credentials or publication in this job.
set -euo pipefail
if [[ $# -gt 1 || ($# -eq 1 && $1 != --skip-integration) ]]; then
  printf 'Usage: %s [--skip-integration]\n' "$0" >&2
  exit 2
fi

bun run test
bun run typecheck
bun run build
if [[ $# -eq 0 ]]; then
  bash scripts/run-isolated-integration.sh
fi
node --input-type=module <<'NODE'
import fs from 'node:fs';
const p = JSON.parse(fs.readFileSync('package.json'));
const m = JSON.parse(fs.readFileSync('.release-please-manifest.json'));
if (p.name !== '@yohi/freedom' || p.version !== m['.'] ||
    p.private !== false || p.license !== 'MIT' ||
    p.publishConfig?.registry !== 'https://npm.pkg.github.com' ||
    p.peerDependencies?.['@opencode/plugin'] !== '2.5.1' ||
    !fs.existsSync('dist/server.js')) process.exit(1);
NODE
mkdir -p release-artifacts
pack_dir=$(mktemp -d)
trap 'rm -rf -- "$pack_dir"' EXIT
bun pm pack --destination "$pack_dir"
shopt -s nullglob
packs=("$pack_dir"/*.tgz)
[[ "${#packs[@]}" -eq 1 ]]
tar -tzf "${packs[0]}" > "$pack_dir/entries.txt"
grep -Fxq 'package/dist/server.js' "$pack_dir/entries.txt"
grep -Fxq 'package/package.json' "$pack_dir/entries.txt"
grep -Fxq 'package/LICENSE' "$pack_dir/entries.txt"
grep -Fxq 'package/README.md' "$pack_dir/entries.txt"
# The allowlist is limited to the approved package surface.
if grep -Ev '^package/?$|^package/(dist/([A-Za-z0-9_.-]+/)*[A-Za-z0-9_.-]+\.(js|d\.ts)(\.map)?|dist/|dist/([A-Za-z0-9_.-]+/)+|LICENSE|README\.md|package\.json)$' "$pack_dir/entries.txt"; then
  echo 'Unexpected release package entry' >&2; exit 1
fi
tar -xOzf "${packs[0]}" package/package.json > "$pack_dir/package.json"
node --input-type=module - "$pack_dir/package.json" <<'NODE'
import fs from 'node:fs';
const a = JSON.parse(fs.readFileSync('package.json'));
const b = JSON.parse(fs.readFileSync(process.argv[2]));
for (const key of ['name', 'version', 'license', 'private']) {
  if (a[key] !== b[key]) process.exit(1);
}
if (b.publishConfig?.registry !== a.publishConfig.registry) process.exit(1);
NODE
cp -- "${packs[0]}" release-artifacts/freedom.tgz
sha256sum release-artifacts/freedom.tgz
