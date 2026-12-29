#!/bin/bash
# Installs or updates Clipdesk for the current user. Run: bash install.sh
set -e
[ "$(id -u)" = 0 ] && [ -z "$CLIPDESK_ALLOW_ROOT" ] && { echo "Run this without sudo: bash install.sh"; exit 1; }
SRC="$(cd "$(dirname "$0")" && pwd)"
BASE="$HOME/.local/share/clipdesk"
python3 -c 'import sys; sys.exit(sys.version_info < (3,10))' || { echo "Clipdesk needs Ubuntu 22.04 or newer."; exit 1; }
if ! command -v ffmpeg >/dev/null || ! python3 -c 'import ensurepip' 2>/dev/null; then
  echo "Installing FFmpeg and Python tools (Ubuntu will ask for your password)"
  sudo apt-get update && sudo apt-get install -y ffmpeg python3-venv
fi
echo "Copying Clipdesk"
pkill -u "$(id -u)" -f "$BASE/app/server.py" || true  # an old version may still be running in the background
mkdir -p "$BASE/app" "$HOME/.local/bin" "$HOME/.local/share/applications"
rm -rf "$BASE/app/static"
cp -r "$SRC/server.py" "$SRC/transcribe.py" "$SRC/run.sh" "$SRC/static" "$BASE/app/"
chmod +x "$BASE/app/run.sh"
ln -sf "$BASE/app/run.sh" "$HOME/.local/bin/clipdesk"
cat > "$HOME/.local/share/applications/clipdesk.desktop" <<D
[Desktop Entry]
Type=Application
Name=Clipdesk
Comment=Edit videos for Reels, TikTok and YouTube
Exec="$BASE/app/run.sh"
Icon=$BASE/app/static/icon.svg
Categories=AudioVideo;Video;
Terminal=false
D
echo "Installing automatic captions (this can take a few minutes)"
[ -x "$BASE/venv/bin/python" ] || python3 -m venv "$BASE/venv"
if ! "$BASE/venv/bin/python" -m pip install --quiet --upgrade faster-whisper; then
  echo "Automatic captions could not be installed. Everything else works. Run this again later to retry."
fi
echo
echo "Done. Open Clipdesk from your apps menu."
