#!/usr/bin/env bash
# Loop-safe LaunchAgent watcher for macOS:
# When Antigravity is cold-launched without --remote-debugging-port,
# gracefully quits it once and relaunches with --remote-debugging-port=0.
# Does NOT modify /Applications/Antigravity.app or app.asar.

set -u

APP_PATH="/Applications/Antigravity.app"
APP_BIN="$APP_PATH/Contents/MacOS/Antigravity"
STATE_DIR="$HOME/.gemini/config/lite-enhancer"
SEEN_FILE="$STATE_DIR/.cdp-guard-seen-pid"
LOG_FILE="$STATE_DIR/cdp-guard.log"
POLL_SEC=2
COOLDOWN_SEC=30

mkdir -p "$STATE_DIR"

log() {
  printf '[%s] %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$1" >> "$LOG_FILE"
  if [ -f "$LOG_FILE" ] && [ "$(wc -l < "$LOG_FILE" 2>/dev/null || echo 0)" -gt 300 ]; then
    tail -n 200 "$LOG_FILE" > "$LOG_FILE.tmp" && mv "$LOG_FILE.tmp" "$LOG_FILE"
  fi
}

last_relaunch_ts=0
seen_pid=""
if [ -f "$SEEN_FILE" ]; then
  seen_pid="$(cat "$SEEN_FILE" 2>/dev/null || true)"
fi

log "guard started (initial seen_pid=${seen_pid:-none})"

while true; do
  pid="$(pgrep -f "^${APP_BIN}( |$)" 2>/dev/null | head -n 1 || true)"

  if [ -z "$pid" ]; then
    if [ -n "$seen_pid" ]; then
      seen_pid=""
      rm -f "$SEEN_FILE"
    fi
    sleep "$POLL_SEC"
    continue
  fi

  if [ "$pid" = "$seen_pid" ]; then
    sleep "$POLL_SEC"
    continue
  fi

  cmdline="$(ps -p "$pid" -o command= 2>/dev/null || true)"
  if [ -z "$cmdline" ]; then
    sleep "$POLL_SEC"
    continue
  fi

  case "$cmdline" in
    *--remote-debugging-port*)
      seen_pid="$pid"
      printf '%s' "$pid" > "$SEEN_FILE"
      sleep "$POLL_SEC"
      continue
      ;;
  esac

  now="$(date +%s)"
  if [ $((now - last_relaunch_ts)) -lt "$COOLDOWN_SEC" ]; then
    seen_pid="$pid"
    printf '%s' "$pid" > "$SEEN_FILE"
    log "skip relaunch for pid=$pid (cooldown active)"
    sleep "$POLL_SEC"
    continue
  fi

  sleep 1
  pid_check="$(pgrep -f "^${APP_BIN}( |$)" 2>/dev/null | head -n 1 || true)"
  if [ "$pid_check" != "$pid" ]; then
    sleep "$POLL_SEC"
    continue
  fi
  cmdline_check="$(ps -p "$pid" -o command= 2>/dev/null || true)"
  case "$cmdline_check" in
    *--remote-debugging-port*)
      seen_pid="$pid"
      printf '%s' "$pid" > "$SEEN_FILE"
      continue
      ;;
  esac

  log "detected bare Antigravity pid=$pid; gracefully relaunching with --remote-debugging-port=0"
  last_relaunch_ts="$now"
  seen_pid="$pid"
  printf '%s' "$pid" > "$SEEN_FILE"

  osascript -e 'tell application "Antigravity" to quit' >/dev/null 2>&1 || true

  exited=0
  for _ in 1 2 3 4 5 6 7 8 9 10 11 12; do
    if ! kill -0 "$pid" 2>/dev/null; then
      exited=1
      break
    fi
    sleep 0.5
  done

  if [ "$exited" -ne 1 ]; then
    log "pid=$pid did not exit within 6s; aborting relaunch to avoid disturbing user"
    sleep "$POLL_SEC"
    continue
  fi

  sleep 0.4
  if /usr/bin/open -a "$APP_PATH" --args --remote-debugging-port=0 >/dev/null 2>&1; then
    log "relaunched Antigravity with --remote-debugging-port=0"
  else
    log "failed to relaunch Antigravity"
  fi

  sleep 3
done
