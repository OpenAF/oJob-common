#!/bin/bash
set -eu
export SOURCE="$1" OAF_JARGS="-Xms512m -Xmx4g"
shift
for MODE in "$@"; do
  export MODE
  oaf -f .github/bench/run.js
done
