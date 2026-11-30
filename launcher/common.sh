# Shared helpers for the double-click launchers. No terminal is ever needed: messages use a desktop dialog
# (zenity / kdialog / notify-send) or, if none exists, an HTML page opened in the browser.
APP="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LIB_HOME="${LIBRARY_HOME:-$HOME/AppleSpringsLibrary}"
NODE="$APP/runtime/node"
LOG="$LIB_HOME/logs/server.log"
PIDFILE="$LIB_HOME/server.pid"
mkdir -p "$LIB_HOME/logs" 2>/dev/null

env_value() { [ -f "$LIB_HOME/.env" ] && sed -n "s/^[[:space:]]*$1=\(.*\)$/\1/p" "$LIB_HOME/.env" | tail -1 | tr -d '"'"'"; }
PORT="$(env_value PORT)"; PORT="${PORT:-3000}"
# This computer always uses plain http://localhost (the server answers both http and https on one port),
# so the library computer's own browser never shows a certificate warning.
URL="http://localhost:$PORT/"

html_escape() { sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'; }

# show_message <info|error> <title> <text>
show_message() {
  local kind="$1" title="$2" text="$3"
  if [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; then
    if command -v zenity >/dev/null 2>&1; then
      zenity "--$([ "$kind" = error ] && echo error || echo info)" --title="$title" --text="$text" --width=460 >/dev/null 2>&1 && return
    elif command -v kdialog >/dev/null 2>&1; then
      kdialog "--$([ "$kind" = error ] && echo error || echo msgbox)" "$text" --title "$title" >/dev/null 2>&1 && return
    fi
  fi
  local page="$LIB_HOME/logs/message.html"
  { echo "<!doctype html><meta charset=utf-8><title>$title</title><body style='font:16px system-ui;max-width:640px;margin:3rem auto'>"
    echo "<h1>$(echo "$title" | html_escape)</h1><pre style='white-space:pre-wrap;font:inherit'>$(echo "$text" | html_escape)</pre></body>"; } > "$page"
  if command -v notify-send >/dev/null 2>&1; then notify-send "$title" "$text" >/dev/null 2>&1; fi
  xdg-open "$page" >/dev/null 2>&1 &
}

server_pid() {
  [ -f "$PIDFILE" ] || return 1
  local pid; pid="$(cat "$PIDFILE" 2>/dev/null)"
  [ -n "$pid" ] && [ -r "/proc/$pid/cmdline" ] && tr '\0' ' ' < "/proc/$pid/cmdline" | grep -q "dist/server.js" && echo "$pid"
}

# Ask the running server for /health over local plain HTTP.
healthy() {
  "$NODE" -e "fetch(process.argv[1]+'health').then(r=>r.json()).then(j=>process.exit(j.database==='connected'?0:1)).catch(()=>process.exit(1))" "$URL" 2>/dev/null
}

# ask_yes_no <title> <question> <yes label> <no label>  → exit 0 = yes, 1 = no, 2 = no dialog tool available.
# LIBRARY_ASK_ANSWER=yes|no answers without a window (used by automated tests).
ask_yes_no() {
  case "${LIBRARY_ASK_ANSWER:-}" in yes) return 0 ;; no) return 1 ;; esac
  [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ] || return 2
  if command -v zenity >/dev/null 2>&1; then
    zenity --question --title="$1" --text="$2" --ok-label="$3" --cancel-label="$4" --width=480 >/dev/null 2>&1; return $(( $? == 0 ? 0 : 1 ))
  elif command -v kdialog >/dev/null 2>&1; then
    kdialog --title "$1" --yesno "$2" --yes-label "$3" --no-label "$4" >/dev/null 2>&1; return $(( $? == 0 ? 0 : 1 ))
  fi
  return 2
}

phone_access() { (cd "$LIB_HOME" && "$NODE" "$APP/dist/tools/phone-access.js" "$@") 2>>"$LOG"; }

# The friendly address (http://applesprings-library.local:3000/) when phone access is on and this computer can look
# its own name up; otherwise nothing, and the launcher uses http://localhost. The same name as src/services/connect.ts.
friendly_url() {
  [ "$(env_value PHONE_ACCESS)" = "yes" ] || return 1
  local n; n="$(env_value LIBRARY_HOSTNAME | tr 'A-Z' 'a-z' | sed 's/\.local$//; s/[^a-z0-9-]//g; s/^-*//; s/-*$//' | cut -c1-63)"
  n="${n:-applesprings-library}.local"
  "$NODE" -e "fetch(process.argv[1]+'health',{signal:AbortSignal.timeout(4000)}).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" "http://$n:$PORT/" 2>/dev/null \
    && echo "http://$n:$PORT/"
}

running_version() {
  "$NODE" -e "fetch(process.argv[1]+'health').then(r=>r.json()).then(j=>console.log(j.version||'')).catch(()=>console.log(''))" "$URL" 2>/dev/null
}
