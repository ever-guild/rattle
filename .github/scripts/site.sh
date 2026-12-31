#!/usr/bin/env bash
# Build the public tree once. The publisher never runs scripts from a PR archive.
set -euo pipefail

site=${1:?Pass a new output directory}
if (( $# > 2 )) || [[ $# == 2 && $2 != --full ]]; then
    echo 'Usage: bash .github/scripts/site.sh NEW_DIRECTORY [--full]' >&2
    exit 2
fi
test ! -e "$site"
bash -n docs/install
bash guide/ci.sh "$@"
test -s "$site/index.html"
test -f "$site/.nojekyll"
test ! -e "$site/preview/data"
test -s "$site/guide/index.html"
