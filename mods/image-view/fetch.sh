#!/bin/sh
# fetch.sh <ssh target, empty = this computer> <image> <copy to>
# Copies the image where the app can draw it. Prints "<bytes> <width> <height>"
# (0 0 when the size in pixels is unknown).
target=$1 src=$2 dest=$3
limit=52428800
dir=${dest%/*}
mkdir -p "$dir" || exit 1
find "$dir" -type f -mtime +7 -delete 2>/dev/null
quote() { printf "'%s'" "$(printf %s "$1" | sed "s/'/'\\\\''/g")"; }
read_source='[ -r "$1" ] || { echo "It cannot be read." >&2; exit 1; }; [ "$(($(wc -c < "$1")))" -le "$2" ] || { echo "It is larger than 50 MB." >&2; exit 1; }; cat -- "$1"'
if [ -z "$target" ]; then
  sh -c "$read_source" sh "$src" "$limit" > "$dest"
else
  ssh -n -o BatchMode=yes -o ConnectTimeout=10 "$target" "sh -c $(quote "$read_source") sh $(quote "$src") $limit" > "$dest"
fi || { rm -f "$dest"; exit 1; }

dims="0 0"
case $dest in
  *.svg) ;;
  *)
    if command -v sips >/dev/null 2>&1; then
      found=$(sips -g pixelWidth -g pixelHeight "$dest" 2>/dev/null | awk '/pixelWidth/ {w=$2} /pixelHeight/ {h=$2} END {if (w && h) print w, h}')
    else
      # The last "W x H" is the picture; earlier ones are JPEG density.
      found=$(file -b "$dest" | grep -oE '[0-9]+ ?x ?[0-9]+' | tail -n 1 | tr 'x' ' ' | awk '{print $1, $2}')
    fi
    [ -z "$found" ] || dims=$found
    ;;
esac
echo "$(($(wc -c < "$dest"))) $dims"
