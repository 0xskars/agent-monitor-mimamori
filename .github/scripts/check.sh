#!/usr/bin/env bash
# Every check a change has to pass: types, manifest, unit tests and the catalog release entry.
set -euo pipefail

orca plugin types .
npx -y -p typescript@7.0.2 tsc -p . --noEmit
orca plugin validate .
orca plugin test .
orca plugin release-entry . >/dev/null
echo "All checks passed"
