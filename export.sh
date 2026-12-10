#!/usr/bin/env bash
# Copies your current Herdr customizations back into this repository,
# so you can commit and push them. Run it from a clone of the repository.
set -euo pipefail
repo="$(cd "$(dirname "$0")" && pwd)"
src="$HOME/.config/herdr-app"
for dir in "$repo"/mods/*/; do
  m="$(basename "$dir")"
  [ -d "$src/mods/$m" ] || continue
  rm -rf "$repo/mods/$m"
  cp -R "$src/mods/$m" "$repo/mods/$m"
  rm -f "$repo/mods/$m/gpui-kit.d.ts" "$repo/mods/$m/jsconfig.json"
done
cp "$src/layouts/projects.json" "$repo/layouts/projects.json"
git -C "$repo" status --short
echo "Review with 'git diff', then commit and push."
