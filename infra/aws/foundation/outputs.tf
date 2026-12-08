output "ci_ecr_push_role_arn" {
  description = "ARN of the role for the CI publishing job. Store it in the GitHub secret AWS_ECR_PUSH_ROLE_ARN."
  value       = aws_iam_role.ci_ecr_push.arn
}

output "ecr_repository_url" {
  description = "URL of the ECR repository for the API image."
  value       = aws_ecr_repository.api.repository_url
}

output "state_bucket_name" {
  description = "Name of the S3 bucket for the Terraform state. Put it in backend.hcl."
  value       = aws_s3_bucket.terraform_state.bucket
}
