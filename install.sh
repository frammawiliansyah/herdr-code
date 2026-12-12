#!/usr/bin/env bash
# Sets up the "projects" layout for the Herdr app on macOS or Linux.
#   curl -fsSL https://raw.githubusercontent.com/frammawiliansyah/herdr-code/main/install.sh | bash
set -euo pipefail

REPO=frammawiliansyah/herdr-code
MODS="machines project-open sidebar-top ports project-files editor pane-header file-menu tab-menu project-tabs desktop downloads image-view confirm qwen"
DEST="$HOME/.config/herdr-app"
export PATH="$HOME/.local/bin:$PATH"

say() { printf '==> %s\n' "$*"; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

command -v python3 >/dev/null || die "python3 is required"

# Use the files next to this script, or download them when piped from curl.
here=""
if [ -n "${BASH_SOURCE[0]:-}" ] && [ -f "${BASH_SOURCE[0]}" ]; then here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"; fi
if [ -z "$here" ] || [ ! -f "$here/layouts/projects.json" ]; then
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT
  say "Downloading $REPO"
  curl -fsSL "https://github.com/$REPO/archive/refs/heads/main.tar.gz" | tar -xzf - -C "$tmp"
  here="$tmp/herdr-code-main"
fi

if ! command -v herdr-app >/dev/null; then
  say "Installing the Herdr app"
  curl -fsSL https://releases.herdr.dev/app/install.sh | sh
fi

# The app writes its default files on first start; they are needed before ours.
if [ ! -f "$DEST/keys.json" ]; then
  die "Open the Herdr app once, then run this installer again."
fi

backup="$HOME/.config/herdr-app-backup-$(date +%Y%m%d-%H%M%S)"
mkdir -p "$backup/mods" "$backup/layouts" "$DEST/mods" "$DEST/layouts"
for f in keys.json settings.json shared.json layouts/projects.json; do
  [ ! -f "$DEST/$f" ] || cp "$DEST/$f" "$backup/$f"
done

say "Copying mods and layout"
for m in $MODS; do
  [ ! -d "$DEST/mods/$m" ] || mv "$DEST/mods/$m" "$backup/mods/$m"
  cp -R "$here/mods/$m" "$DEST/mods/$m"
done
cp "$here/layouts/projects.json" "$DEST/layouts/projects.json"

say "Adding keyboard shortcuts"
python3 - "$DEST" "$(uname)" <<'PY'
import json, os, sys
dest, system = sys.argv[1], sys.argv[2]
path = os.path.join(dest, "keys.json")
keys = json.load(open(path))
sidebar = "cmd-b" if system == "Darwin" else "ctrl-shift-b"
save = {"ctrl-s": "editor.save"}
if system == "Darwin":
    save["cmd-s"] = "editor.save"
keys.setdefault("layout:projects", {})[sidebar] = "terminal"  # the sidebar stays open
keys.setdefault("mod:editor", {}).update(save)
qwen = "cmd-shift-a" if system == "Darwin" else "ctrl-shift-a"
keys.setdefault("global", {})[qwen] = "layout.toggle:qwen-panel"  # shows or hides the Qwen Code panel
json.dump(keys, open(path, "w"), indent=2)

path = os.path.join(dest, "settings.json")
settings = json.load(open(path)) if os.path.exists(path) else {}
settings.update({"appearance": "dark", "zoom": 0.9})
json.dump(settings, open(path, "w"), indent=2)
PY

say "Switching to the projects layout"
if herdr-app status >/dev/null 2>&1; then
  sleep 2
  herdr-app do layout.switch '{"name":"projects"}' >/dev/null
else
  python3 - "$DEST/shared.json" <<'PY'
import json, os, sys
path = sys.argv[1]
shared = json.load(open(path)) if os.path.exists(path) else {}
shared["layout"] = "projects"
json.dump(shared, open(path, "w"))
PY
fi

# Same icon as the system terminal. Cosmetic, so failures are ignored.
if [ "$(uname)" = Darwin ]; then
  for app in "$HOME/Applications/Herdr.app" /Applications/Herdr.app; do
    [ -d "$app" ] || continue
    osascript -l JavaScript -e 'function run(a) { ObjC.import("AppKit"); const w = $.NSWorkspace.sharedWorkspace; w.setIconForFileOptions(w.iconForFile("/System/Applications/Utilities/Terminal.app"), a[0], 0); }' "$app" >/dev/null 2>&1 && killall Dock 2>/dev/null || true
    break
  done
else
  for f in "$HOME/.local/share/applications/"*[Hh]erdr*.desktop; do
    [ -f "$f" ] || continue
    cp "$f" "$backup/"
    sed -i 's/^Icon=.*/Icon=utilities-terminal/' "$f"
  done
fi

say "Done. Quit Herdr and open it again."
say "Replaced files were saved in $backup"
