#!/usr/bin/env bash
# Scans a local container image with Trivy and fails on HIGH and CRITICAL
# findings that have a fixed version (docs/adr/0007).
#
# Purpose:    the image scan of scripts/check.sh, and of the CI publishing job
#             before it pushes the image that it built.
# Parameters: $1, the name of an image in the local Docker engine.
# Requires:   a running Docker engine.
# Example:    bash scripts/scan-image.sh learning-early-warning/api:check
#
# Trivy reads the image from a tar file, so its container needs no access to
# the Docker socket.

set -euo pipefail

if [ "$#" -ne 1 ]; then
  echo "Usage: bash scripts/scan-image.sh <image>" >&2
  exit 2
fi
image="$1"

source "$(dirname "${BASH_SOURCE[0]}")/tool-images.sh"

# Git Bash on Windows rewrites arguments that look like paths (such as /scan).
export MSYS_NO_PATHCONV=1
scan_dir="$(mktemp -d)"
trap 'rm -rf "$scan_dir"' EXIT
scan_mount="$scan_dir"
if command -v cygpath >/dev/null 2>&1; then
  scan_mount="$(cygpath -w "$scan_dir")"
fi

docker save --output "$scan_mount/image.tar" "$image"
docker run --rm -v "$scan_mount:/scan:ro" -v trivy-cache:/root/.cache "$TRIVY_IMAGE" \
  image --input /scan/image.tar --severity HIGH,CRITICAL --ignore-unfixed \
  --exit-code 1 --no-progress --table-mode detailed
