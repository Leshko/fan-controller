#!/bin/sh
# Starts the release that `current` points at. systemd runs this, and runs it
# again whenever the app exits - including when the app exits on purpose to
# restart into an update.
#
# It also guards updates. Before the updater switches `current` to a new
# release it writes data/update-pending. The new release removes that file once
# it has stayed up for half a minute. If instead it keeps dying, this script
# counts the starts and, after MAX_ATTEMPTS, points `current` back at the
# previous release so a bad update cannot take the fans offline for good.
set -u

ROOT="$(cd "$(dirname "$0")" && pwd)"
PENDING="$ROOT/data/update-pending"
ROLLED_BACK="$ROOT/data/update-rolled-back"
MAX_ATTEMPTS=3

if [ -f "$PENDING" ]; then
  attempts="$(cat "$PENDING" 2>/dev/null)"
  case "$attempts" in
    '' | *[!0-9]*) attempts=0 ;;
  esac
  if [ "$attempts" -ge "$MAX_ATTEMPTS" ] && [ -L "$ROOT/previous" ]; then
    failed="$(basename "$(readlink -f "$ROOT/current")")"
    echo "Release $failed did not stay up after $attempts starts; going back to the previous one"
    ln -sfn "$(readlink -f "$ROOT/previous")" "$ROOT/current"
    rm -f "$PENDING"
    echo "$failed" > "$ROLLED_BACK"
  else
    echo $((attempts + 1)) > "$PENDING"
  fi
fi

export FANCONTROLLER_ROOT="$ROOT"
export DATA_DIR="$ROOT/data"
export NODE_ENV=production

cd "$ROOT/current" || exit 1
exec node dist/main.js
