#!/bin/sh
# save.sh <temp file with new content> <ssh target, empty = this computer> <destination>
# The destination is rewritten in place (keeps its permissions) only after the
# whole content has arrived. Missing folders are created (for a new file). The temp file is removed afterwards.
tmp=$1 target=$2 dest=$3
trap 'rm -f "$tmp"' EXIT
size=$(wc -c < "$tmp" | tr -d ' ')
write='mkdir -p "$(dirname "$1")" && t="$1.herdr-save.$$"; (umask 077; cat > "$t") && [ "$(wc -c < "$t" | tr -d " ")" = "$2" ] && cat "$t" > "$1"; r=$?; rm -f "$t"; exit $r'
quote() { printf "'%s'" "$(printf %s "$1" | sed "s/'/'\\\\''/g")"; }
if [ -z "$target" ]; then
  sh -c "$write" sh "$dest" "$size" < "$tmp"
else
  ssh -o BatchMode=yes -o ConnectTimeout=10 "$target" "sh -c $(quote "$write") sh $(quote "$dest") $size" < "$tmp"
fi
