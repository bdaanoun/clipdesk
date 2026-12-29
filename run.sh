#!/bin/bash
# Starts Clipdesk if needed and opens its window.
HERE="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"
URL="http://127.0.0.1:${CLIPDESK_PORT:-8765}"
LOG="$HOME/.local/share/clipdesk/clipdesk.log"
PY="$HOME/.local/share/clipdesk/venv/bin/python"; [ -x "$PY" ] || PY=python3
up() { "$PY" -c "import urllib.request as u,sys; sys.exit(b'clipdesk' not in u.build_opener(u.ProxyHandler({})).open('$URL/api/ping',timeout=2).read())" 2>/dev/null; }
if ! up; then
  mkdir -p "$(dirname "$LOG")"
  setsid nohup "$PY" "$HERE/server.py" >"$LOG" 2>&1 </dev/null &
  for _ in $(seq 40); do up && break; sleep 0.25; done
fi
if ! up; then
  MSG="Clipdesk could not start. Details are in $LOG"
  echo "$MSG" >&2; command -v notify-send >/dev/null && notify-send Clipdesk "$MSG"; exit 1
fi
[ -n "$CLIPDESK_NO_WINDOW" ] && exit 0
for b in google-chrome google-chrome-stable chromium chromium-browser brave-browser microsoft-edge; do
  command -v "$b" >/dev/null && { setsid "$b" --app="$URL" >/dev/null 2>&1 </dev/null & exit 0; }
done
xdg-open "$URL" >/dev/null 2>&1 &
