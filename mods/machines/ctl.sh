#!/bin/sh
#   ctl.sh state                   one line per machine: <id> <stopped 0|1> <seconds trying, -1 = not trying>
#   ctl.sh stop <id>               stop and drop the connection
#   ctl.sh connect <id> <name>     try for 30 seconds
#   ctl.sh enable <name> <target>  route a plain SSH machine through gate.sh
#   ctl.sh routes                  one line per Host in ~/.ssh/config: <host> <address ssh dials>
PATH="$HOME/.local/bin:/opt/homebrew/bin:$PATH"
root="$HOME/.herdr-gate"
gate="$(cd "$(dirname "$0")" && pwd)/gate.sh"

dial() {
  printf '{"jsonrpc":"2.0","id":1,"method":"machine.connect","params":{"machine":"%s"}}\n' "$1" |
    hc connect >/dev/null 2>&1
}

case $1 in
  routes)
    awk 'tolower($1) == "host" { for (i = 2; i <= NF; i++) if ($i !~ /[*?!]/) print $i }' "$HOME/.ssh/config" |
      while read -r host; do
        echo "$host $(ssh -G "$host" 2>/dev/null | awk '$1 == "hostname" { print $2; exit }')"
      done
    ;;
  state)
    now=$(date +%s)
    for dir in "$root"/*/; do
      [ -d "$dir" ] || continue
      stopped=0 trying=-1
      [ ! -e "$dir/stopped" ] || stopped=1
      [ ! -s "$dir/since" ] || trying=$(( now - $(cat "$dir/since") ))
      echo "$(basename "$dir") $stopped $trying"
    done
    ;;
  stop)
    dir="$root/$2"
    mkdir -p "$dir"
    touch "$dir/stopped"
    rm -f "$dir/since"
    if [ -f "$dir/pids" ]; then
      while read -r pid; do
        # Only our own ssh processes: their command line names this folder.
        case $(ps -o command= -p "$pid" 2>/dev/null) in *"$dir/since"*) kill "$pid" ;; esac
      done < "$dir/pids"
      rm -f "$dir/pids"
    fi
    ;;
  connect)
    dir="$root/$2"
    mkdir -p "$dir"
    rm -f "$dir/stopped"
    date +%s > "$dir/since"
    # herdr-core backs off between retries, so ask it to dial every few seconds.
    n=0
    while [ $n -lt 6 ] && [ -s "$dir/since" ]; do
      dial "$3"
      sleep 5
      n=$((n + 1))
    done
    ;;
  enable)
    name=$2 target=$3
    ssh -n -o BatchMode=yes -o ConnectTimeout=8 "$target" true 2>/dev/null ||
      { echo "Cannot reach $target. Connect to it once, then try again." >&2; exit 1; }
    chmod +x "$gate"
    rm -f "$root/$name/stopped" "$root/$name/since"
    hc machine rm "$name" >/dev/null || exit 1
    if ! hc machine add --via "$gate $name $target" --name "$name" >/dev/null; then
      hc machine add "$target" --name "$name" >/dev/null
      echo "Could not enable Start/Stop for $name" >&2
      exit 1
    fi
    ;;
  *) echo "usage: ctl.sh state|stop|connect|enable|routes" >&2; exit 2 ;;
esac
