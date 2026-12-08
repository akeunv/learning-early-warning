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

variable "availability_zone" {
  description = "Availability zone of the default subnet that the instance is placed in."
  type        = string
  default     = "ap-southeast-2a"
}
