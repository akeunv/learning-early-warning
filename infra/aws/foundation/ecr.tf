# ECR repository for the API image. Tags are commit SHAs (or local-<sha> for
# images pushed from a developer's PC) and cannot be moved (docs/adr/0009).

# Images are encrypted with keys that ECR manages (AES-256); a customer managed
# KMS key would add a monthly cost for an image that holds no secrets.
# trivy:ignore:AWS-0033
resource "aws_ecr_repository" "api" {
  name                 = "learning-early-warning/api"
  image_tag_mutability = "IMMUTABLE"

  image_scanning_configuration {
    scan_on_push = true
  }
}

resource "aws_ecr_lifecycle_policy" "api" {
  repository = aws_ecr_repository.api.name

  policy = jsonencode({
    rules = [
      {
        rulePriority = 1
        description  = "Keep the 10 most recent images"
        selection = {
          tagStatus   = "any"
          countType   = "imageCountMoreThan"
          countNumber = 10
        }
        action = {
          type = "expire"
        }
      },
    ]
  })
}
