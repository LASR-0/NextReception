#!/bin/sh
# Builds the kiosk app's logic and runs its tests (brief 6), failing on any
# compiler warning.
#
# Needs Swift 6.2 or later. With Docker, from the repository root:
#   docker run --rm -u "$(id -u):$(id -g)" -e HOME=/tmp -v "$PWD:/repo" \
#     -w /repo swift:6.4.3-noble \
#     apps/kiosk-ios/KioskCore/check.sh
set -eu

here=$(cd "$(dirname "$0")" && pwd)
swift test --package-path "$here"
