# The state lives in the S3 bucket that this layer creates (see docs/adr/0008).
# The bucket name contains the AWS account ID, so it is read from backend.hcl,
# which git ignores:
#
#   terraform init -backend-config=backend.hcl
#
# First run only, before the bucket exists: put a backend_override.tf (git
# ignores *_override.tf) with `terraform { backend "local" {} }` next to this
# file, run `terraform init` and `terraform apply`, then delete the override
# and run `terraform init -backend-config=backend.hcl -migrate-state`.
terraform {
  backend "s3" {
    key          = "foundation/terraform.tfstate"
    region       = "ap-southeast-2"
    encrypt      = true
    use_lockfile = true
  }
}
