output "volume_id" {
  description = "ID of the data volume."
  value       = aws_ebs_volume.data.id
}

output "availability_zone" {
  description = "Availability zone of the data volume, where the runtime instance is created."
  value       = aws_ebs_volume.data.availability_zone
}
