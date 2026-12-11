#!/bin/sh
# SSH gate for herdr-core, set up with: hc machine add --via "gate.sh <id> <ssh target>"
# herdr-core retries forever. This refuses to dial when the machine is stopped,
# or once 30 seconds have passed without a successful connection.
PATH="$PATH:/opt/homebrew/bin"
id=$1 target=$2
shift 2
dir="$HOME/.herdr-gate/$id"
limit=30
mkdir -p "$dir"

if [ -e "$dir/stopped" ]; then echo "stopped in Machines" >&2; exit 255; fi
now=$(date +%s)
[ -s "$dir/since" ] || echo "$now" > "$dir/since"
left=$(( $(cat "$dir/since") + limit - now ))
if [ "$left" -le 0 ]; then echo "no connection after ${limit}s, press Connect" >&2; exit 255; fi
[ "$left" -le 10 ] || left=10

# Stop uses this list to end live connections.
echo $$ >> "$dir/pids"
# LocalCommand runs only after a successful login, which closes the 30s window.
exec ssh -T -o BatchMode=yes -o ConnectTimeout="$left" \
  -o ServerAliveInterval=15 -o ServerAliveCountMax=3 \
  -o ControlMaster=no -o ControlPath=none \
  -o PermitLocalCommand=yes -o "LocalCommand=rm -f '$dir/since'" \
  "$target" "$@"
