#!/usr/bin/env bash
set -euo pipefail

SRC_DIR="$(cd "$(dirname "$0")" && pwd)"
TARGET_DIR="$HOME/.gemini/config/plugins/lite-enhancer"

mkdir -p "$HOME/.gemini/config/plugins"
rm -rf "$TARGET_DIR"
mkdir -p "$TARGET_DIR"

cp -R "$SRC_DIR/plugin.json" "$SRC_DIR/assets" "$SRC_DIR/sidecars" "$TARGET_DIR/"

echo "Installed Lite Enhancer to: $TARGET_DIR"
echo "Open Antigravity -> Customizations -> Installed and enable 'Lite Enhancer' (if not auto-enabled)."
