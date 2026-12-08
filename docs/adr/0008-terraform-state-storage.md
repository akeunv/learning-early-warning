# ADR 0008: Terraform state - an S3 bucket that the foundation layer creates, started from local state

English | [한국어](0008-terraform-state-storage.ko.md)

- Status: Accepted
- Date: 2026-12-08

## Context

The AWS infrastructure (`infra/aws/`) has two layers, each with its own Terraform code: the
foundation layer holds the resources that are created once and kept, and the runtime layer holds the
EC2 instance that runs the containers, created only while it is in use. Terraform records the AWS
resources that each layer created in a state, and the next `terraform plan` uses that record to
compare the code with what exists. If the state lives on one PC only, losing that PC or the state
file leaves Terraform unaware of the resources it already created, and it tries to create them
again. The state therefore has to live outside the PC. This design defines the S3 bucket that holds
the state in Terraform code like every other AWS resource, and the foundation layer creates it. That
bucket does not exist yet when the foundation layer first runs, so where the state goes at that
point has to be decided as well. The way the state is stored has to meet these conditions:

1. Every AWS resource, including the bucket that holds the state, is defined in Terraform code.
2. Two Terraform runs cannot change the same state at the same time.
3. Storing the state adds no AWS resource besides the bucket, and no service outside AWS.
4. The state stays intact when the PC breaks or is replaced, and an earlier version of the state can
   be restored.

## Decision

The foundation layer creates an S3 bucket for the state, and the state of every layer is stored in
that bucket. Terraform's S3 backend, the setting for where the state is stored, reads and writes the
state in the bucket, and the lock file that marks a run in progress is kept in the same bucket
(`use_lockfile`). The following table compares this choice with the other ways of storing the state
that were considered against conditions 1 to 4.

| Condition | Bucket from the foundation layer (chosen) | Bucket created with the AWS CLI first | S3 with a DynamoDB lock table | HCP Terraform | Local state file |
| --- | --- | --- | --- | --- | --- |
| 1. All resources in code | Yes | No: the bucket and its settings are outside the code | Yes | Yes | Yes |
| 2. Locking | Yes: a lock file in the bucket | Yes | Yes | Yes | No |
| 3. Nothing beyond the bucket | Yes | Yes | No: a DynamoDB table | No: a service and an account outside AWS | Yes |
| 4. Outside the PC, earlier versions | Yes: bucket versioning | Yes | Yes | Yes | No |

The bucket does not exist before the first run, so the foundation layer starts with its state in a
local file. The first `terraform apply` of the foundation layer creates the bucket, and
`terraform init -migrate-state` then copies the local state into the bucket. Every later run of the
foundation layer reads and writes the state there. The runtime layer keeps its state in the same
bucket from its first run. Each layer's state is one object in the bucket, and the object names
(keys) are `foundation/terraform.tfstate` for the foundation layer and `runtime/terraform.tfstate`
for the runtime layer.

The bucket name contains the AWS account ID, which is kept out of the repository, so
`terraform init` reads the bucket name from `backend.hcl`, a file that git ignores.

The bucket has these settings:

- Versioning keeps every earlier version of each state file.
- Objects are encrypted with keys that S3 manages.
- All public access is blocked, and the bucket policy denies requests that do not use TLS.
- `prevent_destroy` makes `terraform destroy` fail on the bucket instead of deleting it.

## Consequences

- The state of every layer stays in the bucket when the PC breaks or is replaced, and a state file
  damaged by a failed run can be replaced with an earlier version from the bucket.
- A second `terraform apply` on the same layer stops with a lock error while the first run holds the
  lock, instead of overwriting the state that the first run is writing.
- The foundation layer needs two steps once, at its first run: `terraform apply` with local state,
  then `terraform init -migrate-state`.
- Removing the whole infrastructure needs one more step: `prevent_destroy` has to be removed from
  the code before the bucket can be deleted.
- The state holds the values of the resources, including the email address of the budget alert. The
  bucket allows no public access and no access from other AWS accounts, so those values can be read
  only by the IAM users and roles in this AWS account that IAM policies allow to read the bucket.
