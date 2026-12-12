variable "availability_zone" {
  description = "Availability zone of the data volume. The runtime instance is created in the same zone, because an EBS volume attaches only to instances there."
  type        = string
  default     = "ap-southeast-2a"
}
