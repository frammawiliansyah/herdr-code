#!/bin/sh
# Herdr puts its own mods/confirm back when the app starts (it moves an edited
# shipped mod to confirm-edited). This puts our version back right after.
# Safe to run any time: it does nothing when the file is already ours.
set -eu
SRC="$HOME/.local/share/herdr-guard/confirm.js"
MODS="$HOME/.config/herdr-app/mods"
DST="$MODS/confirm/main.js"

[ -f "$SRC" ] && [ -f "$DST" ] || exit 0
if ! cmp -s "$SRC" "$DST"; then
  sleep 1 # let Herdr finish writing its files
  cmp -s "$SRC" "$DST" || {
    cp "$SRC" "$DST.guard-tmp"
    mv "$DST.guard-tmp" "$DST"
  }
fi

# Leftover copies of our own file that Herdr moved aside are not needed.
for d in "$MODS"/confirm-edited*; do
  [ -f "$d/main.js" ] && cmp -s "$SRC" "$d/main.js" && rm -rf "$d"
done
exit 0
