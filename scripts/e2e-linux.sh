#!/bin/bash
# Builds the app and runs the Electron E2E specs on Linux, such as in a cloud session. CI's macOS E2E
# still decides. With arguments, runs `playwright test` once with them, for example a spec name.
# Without, runs the suite in four parts at once, each on its own virtual display: tests that share a
# display take window focus from each other. The two "activating the app" tests need the Mac's Dock.
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1

DAYBOARD_TEST=1 npx --no-install electron-vite build --logLevel warn || exit 1

run() {
  xvfb-run -a -s "-screen 0 1600x1000x24" npx --no-install playwright test --trace off \
    --reporter=line --grep-invert "activating the app" "$@"
}

if [ $# -gt 0 ]; then
  run "$@"
  exit
fi

rm -rf test-results && mkdir -p test-results
parts=()
for part in 1 2 3 4; do
  run --shard="$part/4" --output="test-results/linux-$part" >"test-results/linux-$part.log" 2>&1 &
  parts+=($!)
done
failed=0
for index in "${!parts[@]}"; do
  wait "${parts[$index]}" || failed=1
  log="test-results/linux-$((index + 1)).log"
  echo "== part $((index + 1)) of 4 ($log)"
  tr '\r' '\n' <"$log" | grep -E "^ +([0-9]+ (passed|failed|skipped|flaky)|e2e/)|^Error" || tail -n 20 "$log"
done
exit $failed
