#!/bin/sh
# Installs the confirm guard for the current user (launchd agent).
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
LABEL=id.framma.herdr-confirm-guard
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
mkdir -p "$HOME/.local/libexec" "$HOME/.local/share/herdr-guard" "$HOME/Library/LaunchAgents"
cp "$HERE/../mods/confirm/main.js" "$HOME/.local/share/herdr-guard/confirm.js"
install -m 755 "$HERE/herdr-confirm-guard.sh" "$HOME/.local/libexec/herdr-confirm-guard.sh"
M="$HOME/.config/herdr-app/mods"
cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array><string>/bin/sh</string><string>$HOME/.local/libexec/herdr-confirm-guard.sh</string></array>
  <key>WatchPaths</key>
  <array><string>$M</string><string>$M/confirm</string><string>$M/confirm/main.js</string></array>
  <key>RunAtLoad</key><true/>
  <key>ThrottleInterval</key><integer>3</integer>
</dict>
</plist>
EOF
plutil -lint "$PLIST"
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
launchctl print "gui/$(id -u)/$LABEL" | grep -E 'state|last exit' || true
