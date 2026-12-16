#!/bin/sh
# Builds the kiosk app's logic and runs its tests (brief 6), failing on any
# compiler warning. The client is generated from openapi.json as it builds.
# Behind a firewall that intercepts TLS, add
#   -e GIT_SSL_CAINFO=/repo/docker-ca-bundle.crt
# so git trusts its certificate when fetching the packages.
#
# Needs Swift 6.2 or later. With Docker, from the repository root:
#   docker run --rm -u "$(id -u):$(id -g)" -e HOME=/tmp -v "$PWD:/repo" \
#     -w /repo swift:6.4.3-noble \
#     apps/kiosk-ios/KioskCore/check.sh
set -eu

here=$(cd "$(dirname "$0")" && pwd)
# Only the versions in Package.resolved, as a frozen lockfile.
swift test --package-path "$here" --only-use-versions-from-resolved-file
