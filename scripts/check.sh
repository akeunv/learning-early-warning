#!/usr/bin/env bash
# Runs every check that CI runs, in the same order. CI calls this script as is.
#
# Purpose:    one local command that matches the CI result before a push.
# Parameters: none. Run from any directory; the script moves to the repository root.
# Requires:   Node.js (version in .nvmrc) with `npm ci` done; a running Docker engine
#             (integration and e2e tests start PostgreSQL through Testcontainers, and the
#             image build, Trivy, lychee and gitleaks run in containers); and git history
#             (gitleaks scans all commits; CI checks out with full depth).
# Example:    bash scripts/check.sh
#
# Exit code is non-zero at the first failing check.

set -euo pipefail

# Pinned tool images keep local and CI results the same.
readonly GITLEAKS_IMAGE="ghcr.io/gitleaks/gitleaks:v8.30.1"
readonly LYCHEE_IMAGE="lycheeverse/lychee:0.24.2"
readonly TRIVY_IMAGE="aquasec/trivy:0.77.0"
readonly API_IMAGE="learning-early-warning/api:check"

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

step "Unit, integration and e2e tests with line coverage (vitest): services/api"
npm run test:cov --workspace services/api

step "Container image build: services/api"
docker build --file services/api/Dockerfile --tag "$API_IMAGE" .

# Trivy reads the image from a tar file, so its container needs no access to
# the Docker socket. It fails on HIGH and CRITICAL findings that have a fix.
step "Container image scan (trivy): services/api"
scan_dir="$(mktemp -d)"
trap 'rm -rf "$scan_dir"' EXIT
scan_mount="$scan_dir"
if command -v cygpath >/dev/null 2>&1; then
  scan_mount="$(cygpath -w "$scan_dir")"
fi
docker save --output "$scan_mount/api-image.tar" "$API_IMAGE"
docker run --rm -v "$scan_mount:/scan:ro" -v trivy-cache:/root/.cache "$TRIVY_IMAGE" \
  image --input /scan/api-image.tar --severity HIGH,CRITICAL --ignore-unfixed \
  --exit-code 1 --no-progress --table-mode detailed

step "Markdown lint (markdownlint-cli2)"
npx markdownlint-cli2

step "Internal link check (lychee --offline)"
docker run --rm -v "$docker_mount:/repo" -w /repo "$LYCHEE_IMAGE" \
  --offline --no-progress --include-fragments \
  --exclude-path node_modules --exclude-path services/api/node_modules \
  './**/*.md'

step "Secret scan (gitleaks): working tree and git history"
# The working tree scan reads only the files git could commit (tracked, or new
# and not ignored), so a local .env that git ignores does not fail the check.
git ls-files -z --cached --others --exclude-standard \
  | tar --null --files-from - --ignore-failed-read --create --file - \
  | docker run --rm -i --entrypoint sh "$GITLEAKS_IMAGE" -c \
    'mkdir /tmp/tree && tar -xf - -C /tmp/tree && gitleaks dir --no-banner --redact --config /tmp/tree/.gitleaks.toml /tmp/tree'
if git rev-parse --verify HEAD >/dev/null 2>&1; then
  docker run --rm -v "$docker_mount:/repo" -w /repo "$GITLEAKS_IMAGE" \
    git --no-banner --redact /repo
fi

printf '\nAll checks passed.\n'
