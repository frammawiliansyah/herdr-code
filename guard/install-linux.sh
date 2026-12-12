#!/bin/sh
# Installs the confirm guard for the current user (systemd --user).
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$HOME/.local/libexec" "$HOME/.local/share/herdr-guard" "$HOME/.config/systemd/user"
cp "$HERE/../mods/confirm/main.js" "$HOME/.local/share/herdr-guard/confirm.js"
install -m 755 "$HERE/herdr-confirm-guard.sh" "$HOME/.local/libexec/herdr-confirm-guard.sh"
cp "$HERE/herdr-confirm-guard.service" "$HERE/herdr-confirm-guard.path" "$HOME/.config/systemd/user/"
systemctl --user daemon-reload
systemctl --user enable --now herdr-confirm-guard.path herdr-confirm-guard.service
systemctl --user is-active herdr-confirm-guard.path
