variable "budget_alert_email" {
  description = "Email address that receives the budget alerts. Keep it in terraform.tfvars, which git ignores."
  type        = string
  sensitive   = true

  validation {
    condition     = can(regex("^[^@\\s]+@[^@\\s]+$", var.budget_alert_email))
    error_message = "budget_alert_email must be an email address."
  }
}

variable "monthly_budget_usd" {
  description = "Monthly cost limit of the budget, in USD."
  type        = number
  default     = 10
}

# The GitHub variables have no defaults: applying this code in another AWS
# account must not trust this repository by accident.
variable "github_repository" {
  description = "GitHub repository (owner/name) whose main branch may push the API image. Set it in terraform.tfvars."
  type        = string

  validation {
    condition     = can(regex("^[A-Za-z0-9-]+/[A-Za-z0-9._-]+$", var.github_repository))
    error_message = "github_repository must be owner/name."
  }
}

# GitHub puts these IDs in the OIDC subject claim of the repository (immutable
# subject), so a repository created later under the same name does not match.
variable "github_repository_owner_id" {
  description = "Numeric ID of the GitHub account that owns github_repository. Set it in terraform.tfvars."
  type        = number

  validation {
    condition     = var.github_repository_owner_id > 0 && floor(var.github_repository_owner_id) == var.github_repository_owner_id
    error_message = "github_repository_owner_id must be a positive integer."
  }
}

variable "github_repository_id" {
  description = "Numeric ID of github_repository. Set it in terraform.tfvars."
  type        = number

  validation {
    condition     = var.github_repository_id > 0 && floor(var.github_repository_id) == var.github_repository_id
    error_message = "github_repository_id must be a positive integer."
  }
}
