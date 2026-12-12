# The instance sits in a default subnet of the account's default VPC and uses
# its public IPv4 address for outbound connections only (docs/adr/0010).

data "aws_vpc" "default" {
  default = true
}

# The data volume's availability zone, the only zone that it attaches in.
data "aws_subnet" "default" {
  vpc_id            = data.aws_vpc.default.id
  availability_zone = data.aws_ebs_volume.data.availability_zone
  default_for_az    = true
}

# No inbound rule: Session Manager reaches the instance over the connection
# that its agent opens outbound.
resource "aws_security_group" "runtime" {
  name        = "learning-early-warning-runtime"
  description = "Runtime instance: no inbound rule, outbound HTTPS only."
  vpc_id      = data.aws_vpc.default.id
}

# Systems Manager, ECR, Docker Hub and the Amazon Linux package repositories
# are all public HTTPS endpoints, so the destination cannot be narrowed to a
# fixed address range. DNS and time synchronization go to Amazon services
# inside the VPC, which security groups do not filter.
# trivy:ignore:AWS-0104
resource "aws_vpc_security_group_egress_rule" "https" {
  security_group_id = aws_security_group.runtime.id
  description       = "HTTPS to AWS services, Docker Hub and package repositories"
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
  cidr_ipv4         = "0.0.0.0/0"
}
