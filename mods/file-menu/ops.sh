# File operations, run with `sh -c` on the machine that holds the files.
#   new-file <path> | new-folder <path> | rename <from> <to> | trash <path>
op=$1
case $op in
  new-file)
    [ ! -e "$2" ] || { echo "A file with that name already exists" >&2; exit 1; }
    : > "$2" ;;
  new-folder)
    [ ! -e "$2" ] || { echo "A folder with that name already exists" >&2; exit 1; }
    mkdir -- "$2" ;;
  rename)
    [ ! -e "$3" ] || { echo "That name is already taken" >&2; exit 1; }
    mv -- "$2" "$3" ;;
  trash)
    if [ "$(uname)" = Darwin ]; then
      name=${2##*/}; dest="$HOME/.Trash/$name"
      [ ! -e "$dest" ] || dest="$HOME/.Trash/$name $(date +%H%M%S)-$$"
      mv -- "$2" "$dest"
    elif command -v gio >/dev/null 2>&1; then
      gio trash -- "$2"
    else
      echo "No Trash available on this machine. Delete it from a terminal." >&2; exit 1
    fi ;;
  *) echo "unknown operation" >&2; exit 2 ;;
esac
