#!/bin/bash
# Saves what the map app sees from Acyclica during one evening shift, so it can be compared later with
# the times the operator pasted into the workbook at the same moments (see travel-times/README.md).
#
# Every 15 minutes, 5 minutes into each quarter hour (16:05, 16:20, ...), it asks the Apps Script web
# app for today's travel-time table with refresh=1 (fresh from Acyclica, not cached) and saves it as
# live-snapshots/<day>/<HHMM>.json. It runs from 15:50 to 21:10 Montevideo time and then stops.
#
# Usage: travel-times/tools/captureLiveSnapshots.sh <Apps Script /exec URL>

set -u
appsScriptUrl="$1"
outputFolder="$(cd "$(dirname "$0")/.." && pwd)/live-snapshots/$(TZ=America/Montevideo date +%F)"
mkdir -p "$outputFolder"
day="$(TZ=America/Montevideo date +%F)"

minutesNow() { echo $(( 10#$(TZ=America/Montevideo date +%H) * 60 + 10#$(TZ=America/Montevideo date +%M) )); }

firstCaptureMinute=$(( 15 * 60 + 50 ))
lastCaptureMinute=$(( 21 * 60 + 10 ))

while true; do
  currentMinute=$(minutesNow)
  if (( currentMinute > lastCaptureMinute )); then
    echo "Shift over, $(ls "$outputFolder" | wc -l | tr -d ' ') snapshots in $outputFolder"
    exit 0
  fi
  # Captures happen at minute 5, 20, 35 and 50 of each hour, inside the shift window.
  if (( currentMinute >= firstCaptureMinute )) && (( currentMinute % 15 == 5 )); then
    stamp="$(TZ=America/Montevideo date +%H%M)"
    if curl -sSL -m 240 "$appsScriptUrl?src=tt&day=$day&refresh=1" -o "$outputFolder/$stamp.json"; then
      echo "$stamp saved ($(wc -c < "$outputFolder/$stamp.json" | tr -d ' ') bytes)"
    else
      echo "$stamp failed"
    fi
    sleep 60
  fi
  sleep 20
done
