#!/bin/bash
# download.sh <ssh target> <remote path> <file|folder>
# Copies into ~/Downloads without overwriting anything; prints the new path.
set -o pipefail
target=$1 path=${2%/} kind=$3
name=${path##*/} parent=${path%/*}
[ -n "$parent" ] || parent=/
quote() { printf "'%s'" "$(printf %s "$1" | sed "s/'/'\\\\''/g")"; }
out="$HOME/Downloads/$name"
n=1
while [ -e "$out" ]; do
  if [ "$kind" = file ] && [[ "$name" == ?*.* ]]; then out="$HOME/Downloads/${name%.*} ($n).${name##*.}"
  else out="$HOME/Downloads/$name ($n)"; fi
  n=$((n + 1))
done
work=$(mktemp -d "$HOME/Downloads/.herdr-download.XXXXXX") || exit 1
trap 'rm -rf "$work"' EXIT
run() { ssh -n -o BatchMode=yes -o ConnectTimeout=10 "$target" "$1"; }
if [ "$kind" = folder ]; then
  run "tar -C $(quote "$parent") -cf - -- $(quote "$name")" | tar -C "$work" -xf - || exit 1
else
  run "cat -- $(quote "$path")" > "$work/$name" || exit 1
fi
mv "$work/$name" "$out" && echo "$out"
