#!/bin/bash
set -euo pipefail
export SOURCE="$1" OAF_JARGS="-Xms512m -Xmx4g"
shift
for MODE in "$@"; do
  export MODE
  oaf -f .github/bench/run.js 2>&1 | awk '{print; fflush()} /^DONE$/{done=1} END{if (!done) exit 1}'
done
