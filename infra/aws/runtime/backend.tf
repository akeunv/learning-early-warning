# The state lives in the S3 bucket that the foundation layer creates (see
# docs/adr/0008). The bucket name contains the AWS account ID, so it is read
# from backend.hcl, which git ignores:
#
#   terraform init -backend-config=backend.hcl
terraform {
  backend "s3" {
    key          = "runtime/terraform.tfstate"
    region       = "ap-southeast-2"
    encrypt      = true
    use_lockfile = true
  }
}
