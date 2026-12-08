# ADR 0009: CI image publishing - a GitHub OIDC role that trusts the main branch only

English | [한국어](0009-ci-image-publishing.ko.md)

- Status: Accepted
- Date: 2026-12-08

## Context

CI image publishing builds the API image and pushes it to Amazon Elastic Container Registry (ECR),
and the publishing job of the GitHub Actions CI workflow does this work. A job is a set of steps
that one virtual machine runs in order within a workflow, and besides the publishing job the CI
workflow has a check job that checks the code. The runtime layer on AWS pulls the API image from ECR
and runs it, so an image in ECR is code that can run on AWS. Who can push images to ECR therefore
has to be restricted. To push an image, the publishing job needs AWS credentials, the key or
token that AWS uses to identify the caller. The way the publishing job gets its credentials has to
meet these conditions:

1. No AWS access key that stays valid indefinitely is stored in GitHub.
2. The publishing job's credentials can push images to the ECR repository that holds the API image
   and do nothing else.
3. Images in ECR are built only from code merged into `main`. Code on a branch or in a pull request
   cannot push an image, and this still holds after the GitHub repository becomes public and others
   send pull requests from forks of this repository.

## Decision

The publishing job runs on pushes to `main` only, and exchanges a GitHub OpenID Connect (OIDC) token
for temporary credentials of an IAM role. The role's trust policy, the policy that decides who can
use the role, accepts only tokens issued to runs for the `main` branch of this GitHub repository.
The following table compares this choice with the other ways that were considered against conditions
1 to 3.

| Condition | OIDC role, `main` only (chosen) | Access key in GitHub secrets | OIDC role, any branch | OIDC role, pull requests |
| --- | --- | --- | --- | --- |
| 1. No stored key | Yes: credentials that expire within an hour | No: a key that lives until someone rotates it | Yes | Yes |
| 2. Push to the ECR repository only | Yes: role policy | Yes: user policy | Yes: role policy | Yes: role policy |
| 3. Only merged code pushes | Yes | Depends on which workflows can read the secret | No: any pushed branch can push an image | No: any pull request can push an image |

GitHub issues an OIDC token that describes each job run, and the token carries fields called claims.
The trust policy of the role checks two of them. The audience (`aud`) names where the token is meant
to be used, and has to be `sts.amazonaws.com`, the AWS service that issues temporary credentials.
The subject (`sub`) names the GitHub repository and branch that received the token, and has to have
the form `repo:<owner>@<owner ID>/<name>@<repository ID>:ref:refs/heads/main`. A run for another
branch, a pull request or another GitHub repository receives a token with a different subject, and
AWS gives that token no credentials for the role.

The role's permissions policy allows the actions that sign in to ECR, look up existing tags and push
an image, and the lookup and push actions are limited to the ECR repository. Only the publishing job
can ask GitHub for an OIDC token (`id-token: write`); the check job keeps read-only access to the
GitHub repository contents. The role's ARN (Amazon Resource Name, the full name that identifies an
AWS resource) contains the AWS account ID, so the workflow reads the ARN from the GitHub secret
`AWS_ECR_PUSH_ROLE_ARN` instead of from the code. The step that obtains the credentials turns on
`mask-aws-account-id`, so the account ID is masked in the Actions logs that anyone signed in to
GitHub can read once the GitHub repository is public.

The publishing job builds the API image again on its own virtual machine, so the image that it
pushes is not the image that the check job scanned. The publishing job therefore runs the same
image scan as the check job ([ADR 0007](0007-api-image-scan.md)) on the image that it built, and
pushes the image only when the scan passes.

The publishing job tags each image with the full commit SHA, and the ECR repository makes tags
immutable, so a tag always names the image built from that commit. A lifecycle policy keeps the 10
most recent images in the ECR repository and deletes the rest.

## Consequences

- No AWS key exists in GitHub to leak or to rotate. Each run of the publishing job gets new
  credentials that expire within an hour.
- The publishing job runs only after the check job has passed on the same `main` commit, so an image
  in ECR is built from a `main` commit that passed the checks, and its tag names that commit.
  Running an earlier commit on AWS means recreating the runtime layer with that commit's tag passed
  to `terraform apply`.
- A branch other than `main` cannot publish an image. Trying the runtime layer on AWS before a merge
  uses an image pushed from a developer's PC with the developer's own AWS credentials, under a tag
  that starts with `local-`.
- Renaming the GitHub repository, moving it to another owner, or deleting and creating it again
  changes the subject of the token, so the trust policy has to change with it. A GitHub repository
  that someone creates under the same name after this one is deleted has a different ID and cannot
  use the role.
- Images older than the 10 most recent are deleted, so an older commit has to be built and pushed
  again before it can run on AWS.
- The publishing job builds and pushes the image only when the GitHub secret `AWS_ECR_PUSH_ROLE_ARN`
  is set. Removing the secret together with the foundation layer makes the publishing job skip its
  steps instead of failing. Secrets are not copied to forks of this repository, so in a fork the
  publishing job pushes no image either.
