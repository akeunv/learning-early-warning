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

variable "github_repository" {
  description = "GitHub repository (owner/name) whose main branch may push the API image."
  type        = string
  default     = "akeunv/learning-early-warning"
}
