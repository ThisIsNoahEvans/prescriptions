#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."

# Prefer the newest installed iOS runtime. Device names vary across runner images.
udid=$(xcrun simctl list devices available --json | jq -er '
  .devices | to_entries
  | map(select(.key | startswith("com.apple.CoreSimulator.SimRuntime.iOS-")))
  | sort_by(.key | split("-")[1:3] | map(tonumber)) | reverse
  | first(.[].value[] | select(.deviceTypeIdentifier | contains(".iPhone-")) | .udid)
    // error("No available iPhone simulator")
')

# Temporary hosted verification for #177. Keep the full suite below.
if [[ "${GITHUB_ACTIONS:-}" == true ]]; then
  xcodebuild -project Prescriptions.xcodeproj -scheme Prescriptions \
    -destination "platform=iOS Simulator,id=$udid" \
    -parallel-testing-enabled NO \
    -only-testing:PrescriptionsUITests/PrescriptionsUITests/testSearchSortAndFilter \
    -test-iterations 3 -test-repetition-relaunch-enabled YES "$@" CODE_SIGNING_ALLOWED=NO test
  mv "$RUNNER_TEMP/PrescriptionsUITests.xcresult" "$RUNNER_TEMP/FilterRepetitions.xcresult"
fi

exec xcodebuild -project Prescriptions.xcodeproj -scheme Prescriptions \
  -destination "platform=iOS Simulator,id=$udid" \
  -parallel-testing-enabled NO -only-testing:PrescriptionsUITests \
  "$@" CODE_SIGNING_ALLOWED=NO test
