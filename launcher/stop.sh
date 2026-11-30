#!/usr/bin/env bash
# Double-click: stop the library server safely (every saved transaction is already on disk).
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"
pid="$(server_pid)"
if [ -z "$pid" ]; then show_message info "Apple Springs Library" "The library is not running."; exit 0; fi
kill -TERM "$pid" 2>/dev/null
for _ in $(seq 1 20); do [ -d "/proc/$pid" ] || break; sleep 0.5; done
[ -d "/proc/$pid" ] && kill -KILL "$pid" 2>/dev/null
rm -f "$PIDFILE"
show_message info "Apple Springs Library" "The library has been stopped. Double-click “Start Library” to start it again."
