terraform {
  # 1.10 is the first version with S3-native state locking (use_lockfile).
  required_version = ">= 1.10"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "6.75.0"
    }
  }
}

provider "aws" {
  region = "ap-southeast-2"

  default_tags {
    tags = {
      Project   = "learning-early-warning"
      Layer     = "foundation"
      ManagedBy = "terraform"
    }
  }
}

data "aws_caller_identity" "current" {}
