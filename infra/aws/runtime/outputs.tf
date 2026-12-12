output "instance_id" {
  description = "ID of the runtime instance."
  value       = aws_instance.runtime.id
}

output "shell_session_command" {
  description = "Opens a shell on the instance. There, sudo docker compose --project-directory /opt/app ps shows the containers."
  value       = "aws ssm start-session --region ap-southeast-2 --target ${aws_instance.runtime.id}"
}

output "port_forwarding_command" {
  description = "Forwards localhost:3000 on the PC to the API on the instance (needs the Session Manager plugin)."
  value       = "aws ssm start-session --region ap-southeast-2 --target ${aws_instance.runtime.id} --document-name AWS-StartPortForwardingSession --parameters portNumber=3000,localPortNumber=3000"
}

output "model_service_port_forwarding_command" {
  description = "Forwards localhost:3001 on the PC to the model service on the instance (needs the Session Manager plugin)."
  value       = "aws ssm start-session --region ap-southeast-2 --target ${aws_instance.runtime.id} --document-name AWS-StartPortForwardingSession --parameters portNumber=3001,localPortNumber=3001"
}
