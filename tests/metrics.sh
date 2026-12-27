#!/bin/bash
# Run the exporter against the mock server and check what it exposes and writes.
# Usage: tests/metrics.sh read-only|sync-clock

set -euo pipefail

cd "$(dirname "$0")/.."

mode="${1:?read-only or sync-clock}"
tmp="$(mktemp -d)"
trap 'kill $(jobs -p) 2>/dev/null || true; rm -rf "$tmp"' EXIT

fail() {
  echo "FAIL ($mode): $1"
  tail -n 50 "$tmp"/*
  exit 1
}

expect() {
  grep -qxF "$1" "$tmp/metrics" || fail "missing '$1'"
}

cp config-minimal.conf "$tmp/config"
[ "$mode" != sync-clock ] || echo 'sync_clock = true' >>"$tmp/config"

./tests/mock-server >"$tmp/mock.log" 2>&1 &
sleep 1

# neither UTC nor the UTC+7 that used to be hardcoded
export TZ=XXX-3
./growatt_exporter "$tmp/config" >"$tmp/exporter.log" 2>&1 &

if [ "$mode" = sync-clock ]; then
  for _ in $(seq 20); do
    written="$(sed -n 's/.*clock is now //p' "$tmp/mock.log")"
    [ -z "$written" ] || break
    sleep 0.5
  done
  [ -n "$written" ] || fail "clock was not written"

  offset=$(($(date -d "$written" +%s) - $(date +%s)))
  [ "${offset#-}" -le 5 ] || fail "clock is off by ${offset}s"
else
  # 40 successful reads means that settings were not read during this refresh (45 otherwise)
  for _ in $(seq 60); do
    curl -s --max-time 20 http://localhost:1234/metrics >"$tmp/metrics" || true
    ! grep -q '^growatt_read_metric_succeeded_total 40\.' "$tmp/metrics" || break
    sleep 0.5
  done

  expect 'growatt_read_metric_succeeded_total 40.000000'
  expect 'growatt_read_metric_failed_total 0.000000'
  expect 'growatt_settings_max_charging_amps 80.000000'
  expect 'growatt_settings_bulk_charging_volts 58.000000'
  expect 'growatt_output_volts 230.100000'
  expect 'growatt_output_hz 49.980000'
  expect 'growatt_grid_input_watts -123.400000'
  ! grep -q 'got a write' "$tmp/mock.log" || fail "inverter was written to"
fi

echo "PASS ($mode)"
