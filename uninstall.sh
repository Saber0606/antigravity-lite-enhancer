#!/usr/bin/env bash
set -euo pipefail

PLUGINS_DIR="$HOME/.gemini/config/plugins"
MODE="${1:-all}"

remove_plugin() {
  rm -rf "$PLUGINS_DIR/lite-enhancer"
  rm -rf "$HOME/.gemini/antigravity/sidecar_data/lite-enhancer"
  echo "Removed Lite Enhancer plugin."
}

remove_themes() {
  rm -rf "$PLUGINS_DIR/tama-sakura-theme" "$PLUGINS_DIR/cozy-kitten-night"
  echo "Removed Tama Sakura & Cozy Kitten theme plugins."
}

case "$MODE" in
  all)
    remove_plugin
    remove_themes
    ;;
  --themes-only)
    remove_themes
    ;;
  --plugin-only)
    remove_plugin
    ;;
  *)
    echo "Usage: ./uninstall.sh [--themes-only | --plugin-only]"
    exit 1
    ;;
esac

echo "Note: saved wallpaper/config remains in ~/.gemini/config/lite-enhancer (remove manually if needed)."
echo "If you installed the macOS CDP guard, run: ./scripts/uninstall-macos-cdp-guard.sh"
