#!/usr/bin/env bash
# Uploads the README screenshots to the fixed `readme-assets` release, creating it if missing.
# Usage: scripts/upload-readme-assets.sh [folder]   (default: what `pnpm screenshots` writes)
set -euo pipefail

dir="${1:-${ORBIT_SCREENS_DIR:-/tmp/orbit-screens}/readme}"
shopt -s nullglob
files=("$dir"/*.webp)
if [ "${#files[@]}" -eq 0 ]; then
  echo "No .webp in $dir: run pnpm screenshots first." >&2
  exit 1
fi

if ! gh release view readme-assets > /dev/null 2>&1; then
  gh release create readme-assets --title "README assets" --notes "Images used by the README." --latest=false
fi
gh release upload readme-assets "${files[@]}" --clobber
echo "Uploaded ${#files[@]} files to the readme-assets release."
