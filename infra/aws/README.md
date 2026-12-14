# Deployment on AWS

English | [한국어](README.ko.md)

This document is for an engineer who deploys the docker compose stack to an AWS account of their
own. It lists the commands in the order they run, from an empty account through creating the three
layers and checking the deployment to removing the runtime layer.

## Layers

The Terraform code in `infra/aws/` deploys the stack to the Sydney region (`ap-southeast-2`) in
three layers, and each layer keeps its own state. The prices are the on-demand prices that the AWS
Price List API returned on 2026-12-07 (2026-12-08 for ECR).

The diagram below shows the resources of the three layers and the paths of the image, the model
file, the Terraform state and the access. The runtime layer, in the dashed box, exists only while in
use.

```mermaid
flowchart LR
  ci["GitHub Actions CI"]
  subgraph pc["PC"]
    tf["Terraform"]
    push["docker push<br/>local- tag"]
    ssm["Session Manager<br/>port forwarding"]
  end
  subgraph foundation["Foundation layer: kept"]
    state[("S3 bucket<br/>Terraform state")]
    ecr[("ECR repository<br/>API image")]
    budget["Monthly budget<br/>email alerts"]
  end
  subgraph data["Data layer: kept"]
    volume[("Data volume, EBS<br/>PostgreSQL, MongoDB,<br/>passwords, model files")]
  end
  subgraph runtime["Runtime layer: only while in use"]
    ec2["EC2 instance<br/>compose stack"]
    root[("EC2 root volume<br/>Redis queue")]
  end
  ci -->|API image on main| ecr
  push -->|API image| ecr
  ecr ~~~ volume
  volume <-->|mounted, model file written| ec2
  ecr -->|pulls the image| ec2
  tf -->|state of each layer| state
  tf -->|model file in user data| ec2
  ssm -->|3000 to the API,<br/>3001 to the model service| ec2
  volume ~~~ root
  style runtime stroke-dasharray: 5 5
```

| Layer | Folder | Created | Holds | Price |
| --- | --- | --- | --- | --- |
| Foundation | `foundation` | Once, and kept | The S3 bucket for the Terraform state of all layers, the ECR repository for the API image, the IAM role that CI uses to push the API image to ECR, and a monthly cost budget with email alerts ([ADR 0008](../../docs/adr/0008-terraform-state-storage.md), [ADR 0009](../../docs/adr/0009-ci-image-publishing.md)) | By the data that the bucket and the ECR repository store. ECR is 0.10 USD a GB a month |
| Data | `data` | Once, and kept | The data volume: one encrypted 10 GB EBS volume, which keeps the PostgreSQL and MongoDB data, the database password file and the model files while the runtime layer does not exist ([ADR 0028](../../docs/adr/0028-data-volume.md)) | 0.096 USD a GB a month, 0.96 USD a month for 10 GB |
| Runtime | `runtime` | To try or demonstrate the service, and removed after | One EC2 instance that runs the compose stack, the attachment of the data volume, a security group with no inbound rule, and the instance's IAM role ([ADR 0010](../../docs/adr/0010-runtime-host-and-access.md)) | 0.11072 USD an hour for the default instance type `c7i-flex.large`, 0.005 USD an hour for the public IPv4 address, and 0.096 USD a GB a month for the 20 GB root volume |

## Requirements

The commands need Terraform 1.10 or later, the AWS CLI with its Session Manager plugin, Docker, the
GitHub CLI, curl, and Node.js for the deployment check script. Sign the AWS CLI and the GitHub CLI
in to accounts that may create these resources and set the repository's secrets. The runtime layer
uses the account's default VPC, so in an account whose default VPC was deleted, first create it
again with `aws ec2 create-default-vpc`. The model file of the version to run,
`data/models/risk/<version>/model.json`, must also be on the PC; the commands that make it are in
[Risk model training](../../README.md#risk-model-training) in the root README. The values that
differ between deployments, the budget alert email and the GitHub repository (`terraform.tfvars`)
and the state bucket name (`backend.hcl`), are kept in files that git ignores. The path of each `cd`
is relative to the repository root, and a section without a `cd` runs on in the folder of the
section before it.

## Foundation layer

The following commands copy the settings example, and print the numeric IDs of the GitHub
repository's owner and of the repository.

```bash
cd infra/aws/foundation
cp terraform.tfvars.example terraform.tfvars        # copy the settings example
gh api repos/<owner>/<name> --jq '.owner.id, .id'   # print the owner ID and the repository ID
```

In the copied `terraform.tfvars`, set the budget alert email (`budget_alert_email`), the GitHub
repository (owner/name) whose `main` branch publishes the API image (`github_repository`), and the
two printed IDs (`github_repository_owner_id`, `github_repository_id`). The budget
(`monthly_budget_usd`, 10 USD a month by default) sends an email when the actual cost passes 80% or
the forecast cost passes 100%.

The first apply creates the state bucket, so the following commands write an override file that sets
the local backend, apply, and then remove that file. The apply prints `state_bucket_name`, and from
then on the foundation layer is billed.

```bash
printf 'terraform {\n  backend "local" {}\n}\n' >backend_override.tf    # write an override file that sets the local backend
terraform init
terraform apply
rm backend_override.tf                                                  # remove the override file
```

The following commands move the state into the bucket. After the `cp`, set `bucket` in `backend.hcl`
to the `state_bucket_name` value; after the move, check that `terraform plan` prints `No changes.`.

```bash
cp backend.hcl.example backend.hcl                          # copy the settings example
terraform init -backend-config=backend.hcl -migrate-state   # move the state into the bucket
terraform plan                                              # check that nothing changes
```

Once the following command puts the ARN of the CI role in a GitHub secret, on each push to `main` CI
pushes the API image of the last commit to ECR after the checks pass. The tag is the full SHA of
that commit. ECR keeps the 10 most recent images, and the images are billed at the ECR price.

```bash
gh secret set AWS_ECR_PUSH_ROLE_ARN --repo <owner>/<name> --body "$(terraform output -raw ci_ecr_push_role_arn)"
```

## Data layer

The following commands create the data volume in `ap-southeast-2a` by default (the variable
`availability_zone`), and from then on the volume is billed. After the `cp`, set `bucket` in
`backend.hcl` to the same bucket name as for the foundation layer.

```bash
cd infra/aws/data
cp backend.hcl.example backend.hcl          # copy the settings example
terraform init -backend-config=backend.hcl
terraform apply                             # create the data volume
```

The apply prints `volume_id` and `availability_zone`, and the runtime layer's instance is created in
that availability zone.

## Runtime layer

To deploy a commit that has no image in ECR (one from before the secret was set, or one that is not
on `main`), the following commands, run from the repository root, build the API image of that commit
and push it to ECR under a `local-` tag. `docker push --platform linux/amd64` pushes the image for
the instance's platform alone, and the pushed image is billed at the ECR price too.

```bash
registry="$(aws sts get-caller-identity --query Account --output text).dkr.ecr.ap-southeast-2.amazonaws.com"
image="$registry/learning-early-warning/api:local-$(git rev-parse --short HEAD)"
aws ecr get-login-password --region ap-southeast-2 | docker login --username AWS --password-stdin "$registry"   # prints Login Succeeded
docker build --file services/api/Dockerfile --tag "$image" .
docker push --platform linux/amd64 "$image"                                                                     # the last line prints digest: sha256:…
```

`terraform apply` takes the tag of the API image (a full commit SHA that CI pushed, or a
`local-<short SHA>` tag) and the model version that the model service loads, and from the apply
until the destroy the runtime layer is billed. The plan stops when the tag is not in ECR, when the
model file is not on the PC, when the file's `modelVersion` differs, or when the data layer does not
exist ([ADR 0029](../../docs/adr/0029-model-file-delivery.md)).

> **Warning:** An apply with another tag or model version while the runtime layer exists creates a
> new instance and loses the learning events in the queue, so first check that the queue is empty
> with the first command of [Removal and what stays](#removal-and-what-stays).

```bash
cd infra/aws/runtime
cp backend.hcl.example backend.hcl                                          # copy the settings example (bucket is the same as for the foundation layer)
terraform init -backend-config=backend.hcl
terraform apply -var image_tag=<tag> -var risk_model_version=<version>      # create the runtime layer
```

When the instance first starts, it mounts the data volume and starts the compose stack. In a trial
on 2026-12-12 (default variables, a new data volume, no image cached), the health checks passed up
to the model service about 126 seconds after the apply started.

## Access and checks

The security group has no inbound rule, so Session Manager port forwarding connects ports 3000 and
3001 on the PC. First stop any process that uses these ports (`docker compose stop api model` for
the local stack), then run the two commands that the following commands print, each in a terminal of
its own, and keep them running.

```bash
terraform output -raw port_forwarding_command                 # print the command that forwards 127.0.0.1:3000 on the PC to the API
terraform output -raw model_service_port_forwarding_command   # print the command that forwards 127.0.0.1:3001 on the PC to the model service
```

A port forwarding opened before the services are up may drop; then run its command again.

With the port forwarding open, the following script sends three learning events, checks that the
worker stored them, runs the nightly aggregation of the day before the cutoff date and the
prediction of the cutoff date, and checks that the at-risk learner list comes back. Choose a cutoff
date from day 7 to day 70 after a course run's start date (`startDate` in
`curl http://127.0.0.1:3000/course-runs`); the other parameters are in the comment at the top of
`scripts/deployment/check-deployment.sh`.

```bash
../../../scripts/deployment/check-deployment.sh --as-of-date <YYYY-MM-DD>   # check the whole flow on the instance
```

When every step passes, it prints `Deployment check passed.`. When a step fails, it prints a line
that starts with `FAILED:` or the error of the failed command and stops; to look at the instance,
open a shell with the output `shell_session_command` and type the commands one line at a time.

## Removal and what stays

> **Warning:** The learning event queue is on the instance's root volume, which `terraform destroy`
> deletes with the instance, so when any of the queue's four job counts is not zero, the learning
> events not yet stored are lost and cannot be recovered.

The following commands check that the queue is empty, remove the runtime layer, and then check that
no resource is left in the Terraform state. The fields of the queue response are in
[Operator API](../../README.md#operator-api) in the root README.

```bash
curl http://127.0.0.1:3000/operator/ingestion                               # check that the queue is empty
terraform destroy -var image_tag=<tag> -var risk_model_version=<version>    # remove the runtime layer
terraform state list                                                        # list what is left (empty output: the runtime layer is fully removed)
```

After the runtime layer is removed, the data volume (0.96 USD a month) and the foundation layer (by
the data that the bucket and the ECR repository store) stay and are still billed. The next apply of
the runtime layer brings back the databases, the passwords and the model files as they were.

> **Warning:** Removing the data layer loses the databases, the password file and the model files.
> There is no snapshot; an apply of the runtime layer on a new data volume starts again from the
> synthetic data of the seed command and the model file on the PC. Removing the foundation layer
> loses the Terraform state of all layers and the ECR images, so remove it after the other two
> layers. Images come back by building and pushing the commits that are needed.

The procedure that removes the data and foundation layers has not been tried, so it is not in this
document; at least, `prevent_destroy` must first be removed from that layer's code
([ADR 0008](../../docs/adr/0008-terraform-state-storage.md)). When the foundation layer is removed,
also remove the secret `AWS_ECR_PUSH_ROLE_ARN`.
