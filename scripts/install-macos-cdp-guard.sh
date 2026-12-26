#!/usr/bin/env bash
set -euo pipefail

if [ "$(uname -s)" != "Darwin" ]; then
  echo "This helper is for macOS only."
  exit 1
fi

SRC_DIR="$(cd "$(dirname "$0")" && pwd)"
LABEL="com.antigravity.lite-enhancer.cdp-guard"
STATE_DIR="$HOME/.gemini/config/lite-enhancer"
DST_SCRIPT="$STATE_DIR/agy-cdp-guard.sh"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
SEEN_FILE="$STATE_DIR/.cdp-guard-seen-pid"

mkdir -p "$STATE_DIR" "$HOME/Library/LaunchAgents"
cp "$SRC_DIR/agy-cdp-guard.sh" "$DST_SCRIPT"
chmod +x "$DST_SCRIPT"

# Pass --skip-current to avoid restarting an already running Antigravity window during install.
if [ "${1:-}" = "--skip-current" ]; then
  CUR_PID="$(ps -eo pid=,command= | awk '/^ *[0-9]+ \/Applications\/Antigravity\.app\/Contents\/MacOS\/Antigravity( |$)/{print $1; exit}' || true)"
  if [ -n "$CUR_PID" ]; then
    printf '%s' "$CUR_PID" > "$SEEN_FILE"
  fi
fi

cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/bash</string>
    <string>${DST_SCRIPT}</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ProcessType</key>
  <string>Background</string>
  <key>StandardOutPath</key>
  <string>${STATE_DIR}/cdp-guard.log</string>
  <key>StandardErrorPath</key>
  <string>${STATE_DIR}/cdp-guard.log</string>
</dict>
</plist>
EOF

plutil -lint "$PLIST" >/dev/null
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"

echo "Installed and started LaunchAgent: $LABEL"
echo "Log: $STATE_DIR/cdp-guard.log"
