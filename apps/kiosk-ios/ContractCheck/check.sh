#!/bin/sh
# Generates the Swift client from the API contract and compiles it, failing
# on any generator warning or compiler warning (brief 2, F4). The generator
# only warns when it skips part of the contract (a shape it can't
# generate), so warnings are failures here.
#
# Needs Swift 6.2 or later. With Docker, from the repository root:
#   docker run --rm -u "$(id -u):$(id -g)" -e HOME=/tmp -v "$PWD:/repo" \
#     -w /repo swift:6.4.3-noble \
#     apps/kiosk-ios/ContractCheck/check.sh
set -eu

here=$(cd "$(dirname "$0")" && pwd)
spec=${1:-"$here/../../../packages/contract/openapi.json"}
generated="$here/Sources/KioskAPI/Generated"

rm -rf "$generated"
mkdir -p "$generated"

# Only the versions in Package.resolved, as a frozen lockfile.
swift build --package-path "$here" --only-use-versions-from-resolved-file \
  --product swift-openapi-generator

# The generator itself, not through `swift run`, so only its own messages
# count. It writes every diagnostic to a file as well as stderr.
bin=$(swift build --package-path "$here" --show-bin-path)
diagnostics=$(mktemp)
"$bin/swift-openapi-generator" generate "$spec" \
  --config "$here/openapi-generator-config.yaml" \
  --output-directory "$generated" \
  --diagnostics-output-path "$diagnostics"
if [ -s "$diagnostics" ] && grep -q 'severity' "$diagnostics"; then
  echo "The generator warned about the contract:" >&2
  cat "$diagnostics" >&2
  exit 1
fi

swift build --package-path "$here" --only-use-versions-from-resolved-file \
  --product ContractRun
echo "The Swift client generates from the contract and compiles."

# The generated types against the JSON the API takes and gives (brief 3,
# lead 4), which the contract's tests read through its zod schemas too.
"$bin/ContractRun" "$here/Examples"
echo "The generated types read and write the examples."
