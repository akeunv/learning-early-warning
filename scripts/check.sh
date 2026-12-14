#!/usr/bin/env bash
# Runs every check that CI runs, in the same order. CI calls this script as is.
#
# Purpose:    one local command that matches the CI result before a push.
# Parameters: none. Run from any directory; the script moves to the repository root.
# Requires:   Node.js (version in .nvmrc) with `npm ci` done; uv (version in
#             ml/pyproject.toml), which downloads Python 3.14 if it is missing; a running
#             Docker engine (integration and e2e tests start PostgreSQL through
#             Testcontainers, and the image build, Terraform, TFLint, Trivy, lychee and
#             gitleaks run in containers); network access for the Terraform providers and
#             the Python packages; and git history
#             (gitleaks scans all commits; CI checks out with full depth).
# Example:    bash scripts/check.sh
#
# Exit code is non-zero at the first failing check.

set -euo pipefail

readonly API_IMAGE="learning-early-warning/api:check"

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"
source scripts/tool-images.sh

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

step "Container image scan (trivy): services/api"
bash scripts/scan-image.sh "$API_IMAGE"

# uv installs the versions in ml/uv.lock and stops if the lock file does not
# match ml/pyproject.toml (--locked).
step "Python format (ruff format --check): ml"
uv run --locked --directory ml ruff format --check

step "Python lint (ruff check): ml"
uv run --locked --directory ml ruff check

step "Python type check (mypy, strict): ml"
uv run --locked --directory ml mypy

step "Python tests with line coverage (pytest): ml"
uv run --locked --directory ml pytest

step "Terraform format (terraform fmt -check): infra"
docker run --rm -v "$docker_mount:/repo:ro" -w /repo "$TERRAFORM_IMAGE" \
  fmt -check -recursive -diff infra

# Each layer is initialized without its backend, so no AWS credentials are
# needed. TF_DATA_DIR keeps the provider install inside the container instead of
# the .terraform directory that a local terraform run uses, and the lock file
# must already list the provider versions (-lockfile=readonly).
for layer_dir in infra/aws/*/; do
  layer_dir="${layer_dir%/}"
  step "Terraform validate: $layer_dir"
  docker run --rm -v "$docker_mount:/repo:ro" -w "/repo/$layer_dir" \
    -v terraform-plugin-cache:/plugin-cache \
    -e TF_DATA_DIR=/tmp/terraform-data -e TF_PLUGIN_CACHE_DIR=/plugin-cache \
    -e TF_IN_AUTOMATION=1 --entrypoint sh "$TERRAFORM_IMAGE" -c \
    'terraform init -backend=false -input=false -lockfile=readonly >/dev/null && terraform validate -no-color'
done

step "Terraform lint (tflint): infra"
docker run --rm -v "$docker_mount:/repo:ro" -w /repo "$TFLINT_IMAGE" \
  --recursive --config /repo/.tflint.hcl --chdir infra

step "Infrastructure configuration scan (trivy config): infra"
docker run --rm -v "$docker_mount:/repo:ro" -v trivy-cache:/root/.cache "$TRIVY_IMAGE" \
  config --exit-code 1 /repo/infra

step "Markdown lint (markdownlint-cli2)"
npx markdownlint-cli2

step "English and Korean document pairs (check-doc-pairs.mjs)"
node scripts/check-doc-pairs.mjs

step "Internal link check (lychee --offline)"
docker run --rm -v "$docker_mount:/repo" -w /repo "$LYCHEE_IMAGE" \
  --offline --no-progress --include-fragments \
  --exclude-path node_modules --exclude-path services/api/node_modules --exclude-path ml/.venv \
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
