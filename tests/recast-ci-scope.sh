#!/usr/bin/env bash
# Prints run=true when CI must run the Recast browser checks, else run=false. Reads changed paths from stdin.
# Anything except a pull request with a readable file list runs them, so a failure here never skips a check.
set -euo pipefail
files=$(cat)
if [ "${1:-}" = pull_request ] && [ -n "$files" ] &&
  ! grep -qE '^(skills/recast/|tests/(check-recast\.mjs|test-recast-|recast-ci-scope\.sh)|\.github/workflows/|package(-lock)?\.json$)' <<<"$files"; then
  echo run=false
else
  echo run=true
fi
