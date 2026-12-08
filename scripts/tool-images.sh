# Pinned images of the tools that the check scripts run in containers. Pinned
# versions keep local and CI results the same.
#
# Purpose:    one place for the tool versions of scripts/check.sh and
#             scripts/scan-image.sh.
# Parameters: none. Not run on its own; the scripts source it.
# Example:    source "$repo_root/scripts/tool-images.sh"

readonly GITLEAKS_IMAGE="ghcr.io/gitleaks/gitleaks:v8.30.1"
readonly LYCHEE_IMAGE="lycheeverse/lychee:0.24.2"
readonly TRIVY_IMAGE="aquasec/trivy:0.77.0"
readonly TERRAFORM_IMAGE="hashicorp/terraform:1.17.2"
readonly TFLINT_IMAGE="ghcr.io/terraform-linters/tflint:v0.66.0"
