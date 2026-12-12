#!/bin/bash
# Runs Qwen Code for the qwen mod, on the machine where the project lives. The mod
# passes this file to `bash -c`, so nothing has to be installed there. Each chat is a
# folder in ~/.herdr-qwen, so a turn keeps running when the panel or the app is closed.
#   runner check
#   runner start <chat id> <folder> <prompt> [model]
#   runner models                     the models in qwen's settings (what /models lists)
#   runner read <chat id> <from line>
#   runner stop <chat id>
#   runner list | remove <chat id>
#   runner filelist <folder>          every path of the folder, for @ mentions
#   runner files <folder> <query>     paths matching a query
# Qwen uses whatever login and settings it already has on this machine.
ROOT="$HOME/.herdr-qwen"

export PATH="$HOME/.local/bin:$HOME/.bun/bin:$HOME/.npm-global/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
for d in $(ls -d "$HOME"/.nvm/versions/node/*/bin 2>/dev/null | sort -r); do PATH="$d:$PATH"; done
# Where the person keeps the environment qwen reads (for example its API key).
[ -f "$HOME/.shellenv" ] && . "$HOME/.shellenv" >/dev/null 2>&1
export PATH

get() { cat "$ROOT/$1/$2" 2>/dev/null; }
put() { printf '%s' "$3" > "$ROOT/$1/$2"; }
esc() {
  printf %s "$1" | awk 'BEGIN{ORS=""} {gsub(/\\/,"\\\\"); gsub(/"/,"\\\""); gsub(/\t/,"\\t"); gsub(/\r/,""); print (NR>1?"\\n":"") $0}'
}
emit() { printf '{"event":"%s","text":"%s"}\n' "$2" "$(esc "$3")" >> "$ROOT/$1/out.jsonl"; }
alive() { local p; p=$(get "$1" pid); [ -n "$p" ] && kill -0 "$p" 2>/dev/null; }
kill_tree() {
  local child
  for child in $(pgrep -P "$1" 2>/dev/null); do kill_tree "$child"; kill "$child" 2>/dev/null; done
}

case "$1" in
check)
  if command -v qwen >/dev/null 2>&1; then echo "qwen 1"; else echo "qwen 0"; fi
  ;;

start)
  mkdir -p "$ROOT" && chmod 700 "$ROOT"
  sid=$2 cwd=$3 prompt=$4 model=$5 effort=$6
  d="$ROOT/$sid"
  mkdir -p "$d" && chmod 700 "$d"
  if alive "$sid"; then echo "busy"; exit 1; fi
  command -v qwen >/dev/null 2>&1 || { echo "qwen is not installed on this machine"; exit 1; }
  if [ ! -f "$d/cwd" ]; then
    put "$sid" cwd "$cwd"
    put "$sid" created "$(date +%s)"
    put "$sid" title "$(printf %s "$prompt" | tr '\n' ' ' | cut -c1-70)"
  fi
  emit "$sid" herdr_user "$prompt"
  rm -f "$d/exit"
  # The thinking effort for this run goes in a settings file that qwen reads on top of the person's own.
  rm -f "$d/settings.json"
  case "$effort" in low|medium|high|xhigh|max) printf '{"model":{"reasoningEffort":"%s"}}' "$effort" > "$d/settings.json" ;; esac
  nohup bash -c '
    sid=$1; cwd=$2; prompt=$3; root=$4; model=$5
    d="$root/$sid"
    cd "$cwd" 2>/dev/null || cd "$HOME"
    resume=$(cat "$d/resume" 2>/dev/null)
    # The node next to the qwen CLI runs it, whatever else is first in PATH.
    PATH="$(dirname "$(command -v qwen)"):$PATH"
    export QWEN_CODE_SUPPRESS_YOLO_WARNING=1
    [ -f "$d/settings.json" ] && export QWEN_CODE_SYSTEM_SETTINGS_PATH="$d/settings.json"
    set -- qwen -o stream-json --include-partial-messages -y
    [ -n "$resume" ] && set -- "$@" --resume "$resume"
    [ -n "$model" ] && set -- "$@" -m "$model"
    set -- "$@" "$prompt"
    before=$(wc -l < "$d/out.jsonl" | tr -d " ")
    "$@" >> "$d/out.jsonl" 2> "$d/err.log" < /dev/null
    code=$?
    id=$(tail -n +$((before + 1)) "$d/out.jsonl" | grep -o "\"session_id\":\"[^\"]*\"" | head -1 | cut -d\" -f4)
    [ -n "$id" ] && printf "%s" "$id" > "$d/resume"
    if [ "$code" != 0 ] && [ "$code" != 143 ] && [ "$code" != 137 ]; then
      msg=$(tail -c 500 "$d/err.log" 2>/dev/null | tr "\n" " ")
      printf "{\"event\":\"herdr_error\",\"text\":\"%s\"}\n" "$(printf %s "${msg:-exit code $code}" | sed "s/\\\\/\\\\\\\\/g; s/\"/\\\\\"/g")" >> "$d/out.jsonl"
    fi
    printf "%s" "$code" > "$d/exit"
  ' qwen "$sid" "$cwd" "$prompt" "$ROOT" "$model" >/dev/null 2>&1 &
  put "$sid" pid "$!"
  echo started
  ;;

read)
  sid=$2 from=${3:-0}
  d="$ROOT/$sid"
  [ -d "$d" ] || { echo "#missing 0 0"; exit 0; }
  total=$(wc -l < "$d/out.jsonl" 2>/dev/null | tr -d ' ')
  total=${total:-0}
  if alive "$sid"; then state=running; else state=done; fi
  echo "#$state $total $(get "$sid" exit)"
  [ "$total" -gt "$from" ] && sed -n "$((from + 1)),${total}p" "$d/out.jsonl"
  exit 0
  ;;

stop)
  sid=$2
  p=$(get "$sid" pid)
  if [ -n "$p" ] && alive "$sid"; then
    kill_tree "$p"; kill "$p" 2>/dev/null
    emit "$sid" herdr_stopped "Stopped"
  fi
  echo stopped
  ;;

list)
  for d in $(ls -t "$ROOT" 2>/dev/null | head -50); do
    [ -f "$ROOT/$d/cwd" ] || continue
    printf '%s\t%s\t%s\t%s\n' "$d" "$(get "$d" cwd)" "$(get "$d" created)" "$(get "$d" title)"
  done
  ;;

remove)
  sid=$2
  case "$sid" in ""|*/*|.*) exit 1 ;; esac
  p=$(get "$sid" pid); [ -n "$p" ] && kill_tree "$p"
  rm -rf "$ROOT/$sid"
  echo removed
  ;;

models)
  # Only ids and names are read, never the keys next to them.
  f="$HOME/.qwen/settings.json"
  [ -f "$f" ] && command -v python3 >/dev/null 2>&1 || exit 0
  python3 - "$f" <<'PY'
import json, re, sys
try:
    d = json.load(open(sys.argv[1]))
except Exception:
    sys.exit(0)
print("#default\t" + str((d.get("model") or {}).get("name", "")))
seen = set()
for items in (d.get("modelProviders") or {}).values():
    for m in items if isinstance(items, list) else []:
        i = m.get("id")
        if not i or i in seen:
            continue
        seen.add(i)
        g = m.get("generationConfig") or {}
        rs = (m.get("capabilities") or {}).get("reasoning") or {}
        ef = rs.get("efforts") or []
        think = ""
        if rs.get("thinking"):
            think = (ef[0] + " to " + ef[-1]) if len(ef) > 1 else "on"
        img = 1 if (g.get("modalities") or {}).get("image") else 0
        print("\t".join([i, re.sub(r"^\[[^\]]*\]\s*", "", str(m.get("name") or i)), str(g.get("contextWindowSize") or ""), think, str(img), ",".join(ef), str(rs.get("defaultEffort") or "")]))
PY
  ;;

filelist)
  # Every path of the folder at once; the panel filters them as the person types.
  cd "$2" 2>/dev/null || exit 0
  if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then git ls-files -co --exclude-standard 2>/dev/null
  else find . -maxdepth 6 -type f -not -path '*/.*' -not -path '*/node_modules/*' 2>/dev/null | sed 's#^\./##'; fi | head -20000
  ;;

files)
  cd "$2" 2>/dev/null || exit 0
  q=$3
  {
    if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then git ls-files -co --exclude-standard 2>/dev/null
    else find . -maxdepth 5 -type f -not -path '*/.*' -not -path '*/node_modules/*' 2>/dev/null | sed 's#^\./##'; fi
  } | awk -v q="$(printf %s "$q" | tr 'A-Z' 'a-z')" '
    { p=tolower($0); n=p; sub(/.*\//,"",n) }
    q=="" { print; next }
    index(n,q) { print "0\t" $0; next }
    index(p,q) { print "1\t" $0 }
  ' | { if [ -z "$q" ]; then head -8; else sort -s -t"$(printf '\t')" -k1,1 | head -8 | cut -f2-; fi; }
  ;;

*)
  echo "usage: runner check | start | read | stop | list | remove | models | files" >&2
  exit 2
  ;;
esac
