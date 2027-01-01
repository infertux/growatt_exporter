#!/bin/bash
# Run the exporter with the example config against the mock server and a broker of our own,
# and check that the readings arrive.

set -euo pipefail

cd "$(dirname "$0")/.."

tmp="$(mktemp -d)"
trap 'kill $(jobs -p) 2>/dev/null || true; rm -rf "$tmp"' EXIT

fail() {
  echo "FAIL (mqtt): $1"
  tail -n 50 "$tmp"/*
  exit 1
}

sed 's/host = .*/host = "127.0.0.1"/; s/port = 1884/port = 18830/' config-example.conf >"$tmp/config"
grep -q 'port = 18830' "$tmp/config" || fail "the example config has another broker port"

mosquitto -p 18830 >"$tmp/broker.log" 2>&1 &
./tests/mock-server >"$tmp/mock.log" 2>&1 &
sleep 1
timeout 45 mosquitto_sub -h 127.0.0.1 -p 18830 -C 1 -t homeassistant/sensor/growatt_0/state >"$tmp/state" 2>"$tmp/sub.log" &
subscriber=$!
./growatt_exporter "$tmp/config" >"$tmp/exporter.log" 2>&1 &
exporter=$!

wait "$subscriber" || fail "no readings were published"
grep -q '"output_volts":230.1' "$tmp/state" || fail "the output voltage is missing"
kill -0 "$exporter" || fail "the exporter stopped"

echo "PASS (mqtt)"
