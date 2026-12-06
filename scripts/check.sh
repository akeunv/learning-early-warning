#!/usr/bin/env bash
# Runs every check that CI runs, in the same order. CI calls this script as is.
#
# Purpose:    one local command that matches the CI result before a push.
# Parameters: none. Run from any directory; the script moves to the repository root.
# Requires:   Node.js (version in .nvmrc) with `npm ci` done, Docker (gitleaks, lychee),
#             and git history (gitleaks scans all commits; CI checks out with full depth).
# Example:    bash scripts/check.sh
#
# Exit code is non-zero at the first failing check.

set -euo pipefail

# Pinned tool images keep local and CI results the same.
readonly GITLEAKS_IMAGE="ghcr.io/gitleaks/gitleaks:v8.30.1"
readonly LYCHEE_IMAGE="lycheeverse/lychee:0.24.2"

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"

# Git Bash on Windows rewrites arguments that look like paths (such as /repo);
# this keeps the Docker mount and working directory arguments as written.
export MSYS_NO_PATHCONV=1
docker_mount="$repo_root"
if command -v cygpath >/dev/null 2>&1; then
  docker_mount="$(cygpath -w "$repo_root")"
fi

step() {
  printf '\n==> %s\n' "$1"
}

step "Format (prettier --check)"
npx prettier --check .

step "Lint (eslint): services/api"
npm run lint --workspace services/api

step "Type check (tsc --noEmit): services/api"
npm run typecheck --workspace services/api

step "Unit and e2e tests with line coverage (vitest): services/api"
npm run test:cov --workspace services/api

step "Markdown lint (markdownlint-cli2)"
npx markdownlint-cli2

step "Internal link check (lychee --offline)"
docker run --rm -v "$docker_mount:/repo" -w /repo "$LYCHEE_IMAGE" \
  --offline --no-progress --include-fragments \
  --exclude-path node_modules --exclude-path services/api/node_modules \
  './**/*.md'

step "Secret scan (gitleaks): working tree and git history"
docker run --rm -v "$docker_mount:/repo" -w /repo "$GITLEAKS_IMAGE" \
  dir --no-banner --redact /repo
if git rev-parse --verify HEAD >/dev/null 2>&1; then
  docker run --rm -v "$docker_mount:/repo" -w /repo "$GITLEAKS_IMAGE" \
    git --no-banner --redact /repo
fi

printf '\nAll checks passed.\n'
