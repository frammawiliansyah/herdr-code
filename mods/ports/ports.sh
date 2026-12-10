#!/bin/sh
# SSH port forwards for the Ports panel. Each forward is its own ssh master,
# tracked by a control socket named <machine>__<remote port>_<local port>.
#   ports.sh list <machine> <ssh target>
#   ports.sh add  <machine> <ssh target> <remote host> <remote port>
#   ports.sh stop <machine> <ssh target> <remote port>
DIR="$HOME/.herdr-ports"
mkdir -p "$DIR" && chmod 700 "$DIR" || exit 1
cmd=$1 machine=$2 target=$3

alive() { [ -S "$1" ] && ssh -S "$1" -O check "$target" >/dev/null 2>&1; }

case $cmd in
  list)
    for s in "$DIR/${machine}__"*; do
      [ -S "$s" ] || continue
      if alive "$s"; then n=${s##*__}; echo "${n%_*} ${n#*_}"; else rm -f "$s"; fi
    done ;;
  add)
    rhost=$4 rport=$5
    for s in "$DIR/${machine}__${rport}_"*; do
      if alive "$s"; then echo "${s##*_}"; exit 0; fi
      [ -S "$s" ] && rm -f "$s"
    done
    lport=$rport
    [ "$lport" -lt 1024 ] && lport=$((lport + 8000))
    tries=0
    while lsof -nP -iTCP:"$lport" -sTCP:LISTEN >/dev/null 2>&1; do
      lport=$((lport + 1)); tries=$((tries + 1))
      [ "$tries" -lt 50 ] || { echo "No free local port" >&2; exit 1; }
    done
    ssh -f -N -M -S "$DIR/${machine}__${rport}_${lport}" \
      -o BatchMode=yes -o ExitOnForwardFailure=yes -o ConnectTimeout=10 \
      -o ServerAliveInterval=30 -o ServerAliveCountMax=3 \
      -L "127.0.0.1:$lport:$rhost:$rport" "$target" </dev/null >/dev/null 2>"$DIR/error.log" \
      || { cat "$DIR/error.log" >&2; exit 1; }
    echo "$lport" ;;
  stop)
    rport=$4
    for s in "$DIR/${machine}__${rport}_"*; do
      [ -S "$s" ] || continue
      ssh -S "$s" -O exit "$target" >/dev/null 2>&1
      rm -f "$s"
    done ;;
  *) echo "unknown command" >&2; exit 2 ;;
esac
