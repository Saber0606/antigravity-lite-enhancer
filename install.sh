#!/usr/bin/env bash
set -euo pipefail

SRC_DIR="$(cd "$(dirname "$0")" && pwd)"
PLUGINS_DIR="$HOME/.gemini/config/plugins"
MODE="${1:-all}"

mkdir -p "$PLUGINS_DIR"

install_plugin() {
  local target="$PLUGINS_DIR/lite-enhancer"
  rm -rf "$target"
  mkdir -p "$target"
  cp -R "$SRC_DIR/plugin.json" "$SRC_DIR/assets" "$SRC_DIR/sidecars" "$target/"
  echo "Installed Lite Enhancer -> $target"
}

install_themes() {
  for theme_dir in tama-sakura-theme cozy-kitten-night; do
    if [ -d "$SRC_DIR/bundled-themes/$theme_dir" ]; then
      rm -rf "$PLUGINS_DIR/$theme_dir"
      cp -R "$SRC_DIR/bundled-themes/$theme_dir" "$PLUGINS_DIR/$theme_dir"
      echo "Installed Theme -> $PLUGINS_DIR/$theme_dir"
    fi
  done
}

case "$MODE" in
  all)
    install_plugin
    install_themes
    ;;
  --themes-only)
    install_themes
    ;;
  --plugin-only)
    install_plugin
    ;;
  *)
    echo "Usage: ./install.sh [--themes-only | --plugin-only]"
    exit 1
    ;;
esac

echo ""
echo "Done! In Antigravity:"
echo "  - Themes: Settings -> Appearance -> Preset (Tama Sakura / Cozy Kitten)"
echo "  - Plugin: Customizations / Plugins -> Installed -> Lite Enhancer"
