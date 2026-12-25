#!/usr/bin/env bash
set -euo pipefail

rm -rf "$HOME/.gemini/config/plugins/lite-enhancer"
rm -rf "$HOME/.gemini/antigravity/sidecar_data/lite-enhancer"

echo "Uninstalled Lite Enhancer plugin."
echo "Note: your saved wallpaper/config remains in ~/.gemini/config/lite-enhancer (delete it manually if you wish)."
