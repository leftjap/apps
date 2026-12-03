#!/bin/bash
set -eu

LABEL=com.gio.today-ai-edit-daemon
TODAY_DIR=$(cd "$(dirname "$0")/.." && pwd -P)
STATE="$HOME/.local/state/today-ai-edit"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
DOMAIN="gui/$(id -u)"

xml() {
  printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'
}

plist() {
  cat <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>/opt/homebrew/bin/node</string>
    <string>$(xml "$TODAY_DIR/scripts/ai-edit-daemon.mjs")</string>
  </array>
  <key>WorkingDirectory</key>
  <string>$(xml "$TODAY_DIR")</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>10</integer>
  <key>StandardOutPath</key>
  <string>$(xml "$STATE/stdout.log")</string>
  <key>StandardErrorPath</key>
  <string>$(xml "$STATE/stderr.log")</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/opt/homebrew/bin:/usr/bin:/bin</string>
    <key>HOME</key>
    <string>$(xml "$HOME")</string>
  </dict>
</dict>
</plist>
EOF
}

if [ "$#" -gt 1 ]; then
  printf '사용법: %s [--print | --status | --uninstall]\n' "$0" >&2
  exit 2
fi
case "${1:-}" in
  --print) plist; exit 0 ;;
  --status) launchctl print "$DOMAIN/$LABEL"; exit 0 ;;
  --uninstall)
    if launchctl print "$DOMAIN/$LABEL" > /dev/null 2>&1; then
      launchctl bootout "$DOMAIN/$LABEL"
    fi
    rm -f "$PLIST"
    exit 0 ;;
  '') ;;
  *) printf '사용법: %s [--print | --status | --uninstall]\n' "$0" >&2; exit 2 ;;
esac

umask 077
mkdir -p "$STATE" "$(dirname "$PLIST")"
pending=$(mktemp "$PLIST.XXXXXX")
trap 'rm -f "$pending"' EXIT
plist > "$pending"
plutil -lint "$pending" > /dev/null
mv "$pending" "$PLIST"
replacing=0
if launchctl print "$DOMAIN/$LABEL" > /dev/null 2>&1; then
  launchctl bootout "$DOMAIN/$LABEL"
  replacing=1
fi
status=0
launchctl bootstrap "$DOMAIN" "$PLIST" || status=$?
if [ "$replacing" -eq 1 ] && [ "$status" -eq 5 ]; then
  # launchd may still be unloading the previous registration.
  sleep 1
  launchctl bootstrap "$DOMAIN" "$PLIST"
elif [ "$status" -ne 0 ]; then
  exit "$status"
fi
