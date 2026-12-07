#!/usr/bin/env bash
# Sets Orbit's version everywhere it lives. Usage: scripts/set-version.sh 0.2.0
set -euo pipefail

version="${1:-}"
if [[ ! "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "usage: $0 X.Y.Z" >&2
  exit 1
fi
cd "$(dirname "$0")/.."

sed -i.bak -E "s/^version = \"[^\"]+\"/version = \"$version\"/" Cargo.toml && rm Cargo.toml.bak
for file in apps/desktop/package.json apps/desktop/src-tauri/tauri.conf.json; do
  # shellcheck disable=SC2016 # JavaScript, not shell
  node -e '
    const fs = require("node:fs");
    const [file, version] = process.argv.slice(1);
    const json = JSON.parse(fs.readFileSync(file, "utf8"));
    json.version = version;
    fs.writeFileSync(file, `${JSON.stringify(json, null, 2)}\n`);
  ' "$file" "$version"
done
cargo update --workspace --quiet

grep -n "^version" Cargo.toml
grep -n '"version"' apps/desktop/package.json apps/desktop/src-tauri/tauri.conf.json
