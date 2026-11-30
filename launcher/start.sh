#!/usr/bin/env bash
# Double-click launcher: starts the library server in the background (if not already running) and opens the browser.
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

if [ "$(uname -m)" != "x86_64" ]; then
  show_message error "Apple Springs Library" "This package is built for 64-bit Intel/AMD computers (x86_64). This computer is $(uname -m).
See READ ME FIRST.txt for running from source."
  exit 1
fi
chmod +x "$NODE" 2>/dev/null
if ! "$NODE" -e "require('$APP/node_modules/better-sqlite3')" >/dev/null 2>"$LIB_HOME/logs/preflight.log"; then
  show_message error "Apple Springs Library could not start" "The bundled program files could not run on this computer.
Most likely the Linux version is too old (needs Ubuntu 20.04 / Debian 11 or newer) or the folder was not fully unzipped.

Details: $(head -c 400 "$LIB_HOME/logs/preflight.log")"
  exit 1
fi

# Open the library in its own app window (no tabs or address bar) when Chrome, Chromium, Edge or Brave is installed,
# including the Flatpak versions used on Steam Deck. Otherwise, or with APP_WINDOW=no in .env, use the normal browser.
open_app_window() {
  [ "$(env_value APP_WINDOW)" = "no" ] && return 1
  local b
  for b in google-chrome google-chrome-stable chromium chromium-browser microsoft-edge microsoft-edge-stable brave-browser; do
    if command -v "$b" >/dev/null 2>&1; then
      "$b" --app="$1" --class=apple-springs-library >/dev/null 2>&1 & disown; return 0
    fi
  done
  if command -v flatpak >/dev/null 2>&1; then
    for b in com.google.Chrome org.chromium.Chromium com.microsoft.Edge com.brave.Browser; do
      if flatpak info "$b" >/dev/null 2>&1; then flatpak run "$b" --app="$1" --class=apple-springs-library >/dev/null 2>&1 & disown; return 0; fi
    done
  fi
  return 1
}
open_browser() {
  local u; u="$(friendly_url)"; u="${u:-$URL}${OPEN_PAGE:-}"
  open_app_window "$u" || xdg-open "$u" >/dev/null 2>&1 || sensible-browser "$u" >/dev/null 2>&1 ||
    show_message info "Apple Springs Library" "The library is running. Open a web browser and go to: ${u%%#*}"
}

# Already running? Compare versions: switch to this copy if it is newer; otherwise just open the running one.
if healthy; then
  running="$(running_version)"; mine="$(sed -n 's/^ *"version": *"\([^"]*\)".*/\1/p' "$APP/package.json" | head -1)"
  cmp="$("$NODE" -e "const [a,b]=process.argv.slice(1).map(v=>v.split('.').map(Number));let c=0;for(let i=0;i<3&&!c;i++)c=Math.sign((a[i]||0)-(b[i]||0));console.log(c)" "$mine" "$running")"
  if [ "$cmp" = "1" ]; then
    if pid="$(server_pid)"; then
      kill -TERM "$pid" 2>/dev/null
      for _ in $(seq 1 20); do [ -d "/proc/$pid" ] || break; sleep 0.5; done
      [ -d "/proc/$pid" ] && kill -KILL "$pid" 2>/dev/null
      rm -f "$PIDFILE"
      UPGRADED_FROM="$running"
    else
      show_message error "Apple Springs Library" "An older version ($running) is running, but it could not be stopped automatically.
Restart the computer, then double-click “Start Library” in this folder (version $mine)."
      exit 1
    fi
  else
    [ "$cmp" = "-1" ] && show_message info "Apple Springs Library" "A newer version ($running) is already running, so it will be used.
You opened an older copy ($mine) — you can delete that folder."
    open_browser; exit 0
  fi
fi

# First run: create the private data folder with default settings.
if [ ! -f "$LIB_HOME/.env" ]; then
  cat > "$LIB_HOME/.env" <<ENV
# Apple Springs Library settings for this computer. Restart the library after changing.
# Only this computer can use the library until HOST is changed to 0.0.0.0 (see docs/INSTALL_AND_NETWORK.md).
HOST=127.0.0.1
PORT=3000
ENV
  chmod 600 "$LIB_HOME/.env"
fi

# Phone access: ask once (before starting), remember the answer; if allowed, keep the certificate up to date.
OPEN_PAGE=""
choice="$(phone_access status | sed -n 's/.*"choice":"\([a-z]*\)".*/\1/p')"
if [ -z "$choice" ]; then
  ask_yes_no "Apple Springs Library" "Let phones and tablets on the same Wi-Fi use the library?

Allow: devices on this Wi-Fi can open the library and scan barcodes with their camera (they still need a staff sign-in). Only choose this on a trusted network, like home or school — not public Wi-Fi.

Only this computer: nobody else can reach it.

You can change this later on the “Connect a phone” page." "Allow" "Only this computer"
  case $? in
    0) if phone_access enable | grep -q '"ok":true'; then OPEN_PAGE="#/connect"; else
         show_message error "Apple Springs Library" "Phone access could not be set up. The library will start for this computer only. Details: $LOG"; fi ;;
    1) phone_access disable >/dev/null ;;
    *) : ;;   # no dialog tool: stay local-only and ask again next time
  esac
elif [ "$choice" = yes ]; then
  phone_access refresh >/dev/null || true
fi

: >> "$LOG"
cd "$LIB_HOME" || exit 1
echo "---- starting $(date) from $APP" >> "$LOG"
LIBRARY_PACKAGED=1 setsid nohup "$NODE" "$APP/dist/server.js" >> "$LOG" 2>&1 < /dev/null &
echo $! > "$PIDFILE"

for _ in $(seq 1 60); do
  if healthy; then break; fi
  if ! server_pid >/dev/null; then break; fi
  sleep 0.5
done

if ! healthy; then
  why="$(tail -n 15 "$LOG" | sed 's/^{.*"msg":"\([^"]*\)".*$/\1/')"
  if grep -q EADDRINUSE "$LOG"; then
    why="Another program is already using port $PORT. Change PORT in $LIB_HOME/.env (for example PORT=3010) and try again."
  fi
  show_message error "Apple Springs Library could not start" "$why

Full log: $LOG"
  exit 1
fi

open_browser
if [ -n "${UPGRADED_FROM:-}" ]; then
  show_message info "Apple Springs Library updated" "Updated from version $UPGRADED_FROM to $(running_version). A backup of your library was saved first."
fi

# App icon: installed into the icon theme (so it survives deleting an old version's folder), plus an
# "Apple Springs Library" entry in the applications menu and a shortcut on the desktop, all pointing at this copy.
icons="$HOME/.local/share/icons/hicolor"
for size in 32 48 64 128 256 512; do
  mkdir -p "$icons/${size}x${size}/apps"
  cp -f "$APP/launcher/icons/icon-$size.png" "$icons/${size}x${size}/apps/apple-springs-library.png" 2>/dev/null
done
mkdir -p "$icons/scalable/apps" && cp -f "$APP/launcher/icon.svg" "$icons/scalable/apps/apple-springs-library.svg" 2>/dev/null
command -v gtk-update-icon-cache >/dev/null 2>&1 && gtk-update-icon-cache -q -t "$icons" >/dev/null 2>&1
menu="$HOME/.local/share/applications"
mkdir -p "$menu"
start_bin="$(cd "$APP/.." && pwd)/Start Library"
desktop_entry() {
  cat <<DESK
[Desktop Entry]
Type=Application
Version=1.0
Name=Apple Springs Library
GenericName=School Library
Comment=Check out books, find students, and manage the school library
Exec="$start_bin"
Icon=apple-springs-library
Terminal=false
Categories=Office;Education;
Keywords=library;books;school;checkout;
StartupWMClass=apple-springs-library
Actions=stop;

[Desktop Action stop]
Name=Stop the library
Exec="$(cd "$APP/.." && pwd)/Stop Library"
DESK
}
# Mark a desktop shortcut as trusted so clicking it never shows "Allow launching?" / "untrusted application":
#   GNOME / Ubuntu desktop icons: metadata::trusted;  Xfce: a checksum of the approved file;
#   KDE (Steam Deck desktop mode), Cinnamon and MATE: the executable bit (set before this is called).
trust_launcher() {
  command -v gio >/dev/null 2>&1 || return 0
  gio set -t string "$1" metadata::trusted true >/dev/null 2>&1
  command -v sha256sum >/dev/null 2>&1 && gio set -t string "$1" metadata::xfce-exe-checksum "$(sha256sum "$1" | cut -d' ' -f1)" >/dev/null 2>&1
  return 0
}
desktop_entry > "$menu/apple-springs-library.desktop"
rm -f "$menu/apple-springs-library-stop.desktop"      # now a right-click action on the main icon
command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database -q "$menu" >/dev/null 2>&1
# Desktop shortcut: added the first time; afterwards only kept up to date (if someone deletes it, it stays deleted).
desk="$(command -v xdg-user-dir >/dev/null 2>&1 && xdg-user-dir DESKTOP 2>/dev/null)"; desk="${desk:-$HOME/Desktop}"
shortcut="$desk/apple-springs-library.desktop"
if [ -d "$desk" ] && { [ -f "$shortcut" ] || [ ! -f "$LIB_HOME/.desktop-shortcut-added" ]; }; then
  desktop_entry > "$shortcut" && chmod 755 "$shortcut"
  trust_launcher "$shortcut"
  touch "$LIB_HOME/.desktop-shortcut-added"
fi
exit 0
