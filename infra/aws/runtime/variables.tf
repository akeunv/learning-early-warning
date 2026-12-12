variable "image_tag" {
  description = "Tag of the API image in ECR: a full commit SHA pushed by CI, or local-<commit SHA> pushed from a developer's PC."
  type        = string

  validation {
    condition     = can(regex("^([0-9a-f]{40}|local-[0-9a-f]{7,40})$", var.image_tag))
    error_message = "image_tag must be a full commit SHA, or local- followed by a commit SHA."
  }
}

variable "instance_type" {
  description = "EC2 instance type that runs the compose stack."
  type        = string
  default     = "c7i-flex.large"
}

variable "risk_model_version" {
  description = "Model version that the model service loads: data/models/risk/<version>/model.json on this PC goes into the user data (docs/adr/0029)."
  type        = string

  # The modelVersion pattern of contracts/risk-model/v1.schema.json.
  validation {
    condition     = can(regex("^[a-z0-9]([a-z0-9.-]{0,61}[a-z0-9])?$", var.risk_model_version))
    error_message = "risk_model_version must be a model version name: lowercase letters, digits, dots and hyphens, starting and ending with a letter or digit."
  }
}
