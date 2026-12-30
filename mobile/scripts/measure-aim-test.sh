#!/bin/bash
# Run the AR tape's maths checks on the Mac (no phone needed). testflight.sh runs this before it builds.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
cp "$HERE/measure-aim.test.swift" "$TMP/main.swift"
xcrun --sdk macosx swiftc -o "$TMP/run" "$TMP/main.swift" "$HERE/../ios/App/App/FishtapeMeasure/MeasureAim.swift"
"$TMP/run"
