#!/bin/bash
# Background downloads and uploads. Each job is a folder in ~/.herdr-downloads, so
# it keeps running (and can be followed) after the dialog or the app is closed.
#   jobs.sh start <ssh target> <machine> <remote path> <file|folder>
#   jobs.sh upload <ssh target or ""> <machine or ""> <local path> <folder there>
#   jobs.sh list | cancel <id> | retry <id> | remove <id> | clear | reveal <id>
set -o pipefail
ROOT="$HOME/.herdr-downloads"
SELF="${BASH_SOURCE[0]}"
mkdir -p "$ROOT"

get() { cat "$ROOT/$1/$2" 2>/dev/null; }
put() { printf '%s' "$3" > "$ROOT/$1/$2.tmp" && mv "$ROOT/$1/$2.tmp" "$ROOT/$1/$2"; }
quote() { printf "'%s'" "$(printf %s "$1" | sed "s/'/'\\\\''/g")"; }
workdir() { echo "$HOME/Downloads/.herdr-download.$1"; }
size() {
  if [ -f "$1" ]; then echo $(($(wc -c < "$1")))
  elif [ -d "$1" ]; then echo $(($(du -sk "$1" 2>/dev/null | cut -f1) * 1024))
  else echo 0; fi
}
kill_tree() {
  local child
  for child in $(pgrep -P "$1"); do kill_tree "$child"; kill "$child" 2>/dev/null; done
}
# Runs a shell command where the upload goes: over ssh, or here without a target.
at() {
  if [ -n "$1" ]; then ssh -o BatchMode=yes -o ConnectTimeout=10 -o ServerAliveInterval=15 "$1" "$2"
  else sh -c "$2"; fi
}
launch() {
  put "$1" state running
  put "$1" started "$(date +%s)"
  rm -f "$ROOT/$1/ended" "$ROOT/$1/error" "$ROOT/$1/dest" "$ROOT/$1/total" "$ROOT/$1/bytes"
  nohup bash "$SELF" run "$1" >/dev/null 2>&1 &
  put "$1" pid "$!"
}
finish() {
  put "$1" ended "$(date +%s)"
  put "$1" state "$2"
  if [ "$(get "$1" direction)" = up ]; then release "$1"
  else rm -rf "$(workdir "$1")"; fi
}

# Many files can be dropped at once, and ssh servers refuse a burst of
# connections, so only three uploads copy at a time.
acquire() {
  local slot owner
  while :; do
    for slot in 1 2 3; do
      if mkdir "$ROOT/.slot$slot" 2>/dev/null; then
        echo "$$" > "$ROOT/.slot$slot/pid"
        put "$1" slot "$slot"
        return
      fi
      owner=$(cat "$ROOT/.slot$slot/pid" 2>/dev/null)
      [ -n "$owner" ] && ! kill -0 "$owner" 2>/dev/null && rm -rf "$ROOT/.slot$slot"
    done
    sleep 1
  done
}
release() {
  local slot
  slot=$(get "$1" slot)
  [ -n "$slot" ] && rm -rf "$ROOT/.slot$slot"
  rm -f "$ROOT/$1/slot"
}

upload() {
  local id=$1 target path kind name dir work log watcher total out
  target=$(get "$id" target) path=$(get "$id" source) kind=$(get "$id" kind) dir=$(get "$id" folder)
  name=${path##*/} log="$ROOT/$id/log"
  work="${dir%/}/.herdr-upload.$id"
  clean() { at "$target" "rm -rf -- $(quote "$work")" </dev/null >/dev/null 2>&1; }
  trap 'kill_tree $$; clean; finish "$id" cancelled; exit 0' TERM INT
  fail() { put "$id" error "$1"; clean; finish "$id" failed; }

  [ -r "$path" ] || { fail "Cannot read the file on this computer"; return; }
  total=$(size "$path")
  put "$id" total "$total"
  acquire "$id"
  at "$target" "mkdir -- $(quote "$work")" </dev/null 2>"$log" || { fail "$(tail -n 1 "$log")"; return; }

  # Report how much has arrived, once a second.
  at "$target" "w=$(quote "$work"); n=$(quote "$name"); while [ -d \"\$w\" ]; do if [ -f \"\$w/\$n\" ]; then wc -c < \"\$w/\$n\"; else du -sk \"\$w\" | awk '{print \$1 * 1024}'; fi || exit; sleep 1; done" </dev/null >"$ROOT/$id/bytes" 2>/dev/null &
  watcher=$!

  if [ "$kind" = folder ]; then
    { COPYFILE_DISABLE=1 tar --no-xattrs -C "$(dirname "$path")" -cf - -- "$name" | at "$target" "tar -C $(quote "$work") -xf -"; } 2>"$log" &
  else
    at "$target" "cat > $(quote "$work/$name")" < "$path" 2>"$log" &
  fi
  wait $!
  local code=$?
  kill_tree "$watcher"; kill "$watcher" 2>/dev/null
  [ "$code" -eq 0 ] || { fail "$(tail -n 1 "$log")"; return; }

  # Never overwrite something already there.
  out=$(at "$target" "d=$(quote "${dir%/}"); n=$(quote "$name"); w=$(quote "$work"); k=$kind; "'o="$d/$n"; i=1
    while [ -e "$o" ] || [ -L "$o" ]; do
      case "$k:$n" in file:?*.*) o="$d/${n%.*} ($i).${n##*.}" ;; *) o="$d/$n ($i)" ;; esac
      i=$((i + 1))
    done
    mv -- "$w/$n" "$o" && rmdir -- "$w" && printf %s "$o"' </dev/null 2>"$log") || { fail "$(tail -n 1 "$log")"; return; }
  put "$id" dest "$out"
  finish "$id" done
}

run() {
  local id=$1 target path kind name parent work out n total log
  if [ "$(get "$id" direction)" = up ]; then upload "$id"; return; fi
  target=$(get "$id" target) path=$(get "$id" source) kind=$(get "$id" kind)
  name=${path##*/} parent=${path%/*}
  [ -n "$parent" ] || parent=/
  work=$(workdir "$id") log="$ROOT/$id/log"
  mkdir -p "$work" || { put "$id" error "Cannot write to the Downloads folder"; finish "$id" failed; return; }
  trap 'kill_tree $$; finish "$id" cancelled; exit 0' TERM INT
  remote() { ssh -n -o BatchMode=yes -o ConnectTimeout=10 -o ServerAliveInterval=15 "$target" "$1"; }

  if [ "$kind" = folder ]; then
    total=$(remote "du -sk $(quote "$path") | cut -f1" 2>/dev/null)
    [ -z "$total" ] || total=$((total * 1024))
  else
    total=$(remote "wc -c < $(quote "$path")" 2>/dev/null)
  fi
  put "$id" total "$((${total:-0}))"

  if [ "$kind" = folder ]; then
    { remote "tar -C $(quote "$parent") -cf - -- $(quote "$name")" | tar -C "$work" -xf -; } 2>"$log" &
  else
    remote "cat -- $(quote "$path")" > "$work/$name" 2>"$log" &
  fi
  if ! wait $!; then
    put "$id" error "$(tail -n 1 "$log")"
    finish "$id" failed
    return
  fi

  # Never overwrite something already in Downloads.
  out="$HOME/Downloads/$name" n=1
  while [ -e "$out" ]; do
    if [ "$kind" = file ] && [[ "$name" == ?*.* ]]; then out="$HOME/Downloads/${name%.*} ($n).${name##*.}"
    else out="$HOME/Downloads/$name ($n)"; fi
    n=$((n + 1))
  done
  put "$id" total "$(size "$work/$name")"
  if mv "$work/$name" "$out" 2>"$log"; then
    put "$id" dest "$out"
    finish "$id" done
  else
    put "$id" error "$(tail -n 1 "$log")"
    finish "$id" failed
  fi
}

# One tab separated line per job:
# id state bytes total started ended now machine kind source dest direction folder error
list() {
  local dir id state path bytes total
  for dir in "$ROOT"/*/; do
    [ -f "$dir/state" ] || continue
    id=$(basename "$dir")
    state=$(get "$id" state)
    if [ "$state" = running ] && ! kill -0 "$(get "$id" pid)" 2>/dev/null; then
      state=$(get "$id" state)
      if [ "$state" = running ]; then
        put "$id" error "The transfer was interrupted"
        finish "$id" failed
        state=failed
      fi
    fi
    path=$(get "$id" source) total=$(get "$id" total)
    case $state in
      running)
        if [ "$(get "$id" direction)" = up ]; then bytes=$(($(tail -n 1 "$dir/bytes" 2>/dev/null) + 0))
        else bytes=$(size "$(workdir "$id")/${path##*/}"); fi ;;
      done) bytes=$total ;;
      *) bytes=0 ;;
    esac
    printf '%s\t' "$id" "$state" "$bytes" "${total:-0}" "$(get "$id" started)" "$(get "$id" ended)" "$(date +%s)" \
      "$(get "$id" machine)" "$(get "$id" kind)" "$path" "$(get "$id" dest)" "$(get "$id" direction)" "$(get "$id" folder)"
    printf '%s\n' "$(get "$id" error | tr '\t\n' '  ')"
  done
}

# Job ids are digits and dashes; refuse anything else before touching files.
check() { [[ "$1" =~ ^[0-9-]+$ ]] && [ -d "$ROOT/$1" ]; }

case $1 in
  start)
    id="$(date +%s)-$$"
    mkdir -p "$ROOT/$id" || exit 1
    put "$id" target "$2"
    put "$id" machine "$3"
    put "$id" source "${4%/}"
    put "$id" kind "$5"
    launch "$id"
    echo "$id"
    ;;
  upload)
    id="$(date +%s)-$$"
    mkdir -p "$ROOT/$id" || exit 1
    put "$id" direction up
    put "$id" target "$2"
    put "$id" machine "$3"
    put "$id" source "${4%/}"
    put "$id" folder "$5"
    if [ -d "$4" ]; then put "$id" kind folder; else put "$id" kind file; fi
    launch "$id"
    echo "$id"
    ;;
  run) check "$2" && run "$2" ;;
  list) list ;;
  cancel) check "$2" && [ "$(get "$2" state)" = running ] && kill "$(get "$2" pid)" 2>/dev/null ;;
  retry) check "$2" && [ "$(get "$2" state)" != running ] && launch "$2" ;;
  remove) check "$2" && [ "$(get "$2" state)" != running ] && rm -rf "${ROOT:?}/$2" ;;
  clear)
    for dir in "$ROOT"/*/; do
      [ -f "$dir/state" ] && [ "$(cat "$dir/state")" != running ] && rm -rf "$dir"
    done
    true
    ;;
  reveal)
    check "$2" || exit 1
    dest=$(get "$2" dest)
    [ -e "$dest" ] || { echo "The file was moved or deleted" >&2; exit 1; }
    if [ "$(uname)" = Darwin ]; then open -R "$dest"
    else nohup xdg-open "$(dirname "$dest")" >/dev/null 2>&1 &
    fi
    ;;
  *) echo "unknown command" >&2; exit 2 ;;
esac
