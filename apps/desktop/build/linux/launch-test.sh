#!/usr/bin/env bash
# Opens the rolle app that the deb installed, on demo data, and checks that it
# starts. Run it with `mise run desktop:launch-test`, which builds the deb and
# gives this script a virtual display and a D-Bus session.
set -euo pipefail

launcher=/usr/share/applications/rolle.desktop
field() { sed -n "s/^$1=//p" "$launcher"; }
app="$(field Exec)"
app="${app%% *}"

HOME="$(mktemp -d)"
export HOME ROLLE_DEMO=1
log="$HOME/app.log"

fail() {
  echo "launch test: $1" >&2
  cat "$log" >&2 || true
  exit 1
}

rolle --version

# 1. The window opens and belongs to the launcher. A desktop shows the icon of
# the launcher only when the two IDs are the same.
"$app" > "$log" 2>&1 &
pid=$!
trap 'kill "$pid" 2> /dev/null || true' EXIT
window=""
for _ in $(seq 60); do
  kill -0 "$pid" 2> /dev/null || fail "the app exited before its window opened"
  window="$(xdotool search --onlyvisible --name '^rolle' 2> /dev/null | head -1)" || true
  [ -n "$window" ] && break
  sleep 0.5
done
[ -n "$window" ] || fail "no window after 30 seconds"
id="$(xprop -id "$window" _GTK_APPLICATION_ID | cut -d '"' -f 2)"
want="$(field StartupWMClass)"
[ "$id" = "$want" ] || fail "the window has application ID '$id', the launcher has StartupWMClass '$want'"
sleep 3
kill -0 "$pid" 2> /dev/null || fail "the app exited after its window opened"
kill "$pid"
wait "$pid" || true
echo "launch test: the window opened as $id"

# 2. The app survives its start on one core. Demo data has a session that is
# about to expire, so a notice is due at once; on a slow machine that notice
# can come before the services are ready.
for i in $(seq 10); do
  code=0
  timeout 2 taskset -c 0 "$app" > "$log" 2>&1 || code=$?
  # 124: timeout stopped an app that was still running.
  [ "$code" = 124 ] || fail "the app exited with code $code on start $i of 10 on one core"
done
echo "launch test: 10 starts on one core"
