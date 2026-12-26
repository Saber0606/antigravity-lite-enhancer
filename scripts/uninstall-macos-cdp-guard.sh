#!/usr/bin/env bash
set -euo pipefail

LABEL="com.antigravity.lite-enhancer.cdp-guard"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
STATE_DIR="$HOME/.gemini/config/lite-enhancer"

launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
rm -f "$PLIST" "$STATE_DIR/agy-cdp-guard.sh" "$STATE_DIR/.cdp-guard-seen-pid"

echo "Removed LaunchAgent: $LABEL"
