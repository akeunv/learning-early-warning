# The data volume (docs/adr/0028): PostgreSQL and MongoDB files, the password
# file and the model files, kept while the runtime layer does not exist. The
# runtime layer finds it by its Name and Layer tags, attaches it and makes the
# file system on first use.
#
# Encrypted with the AWS managed EBS key; a customer managed KMS key would add
# a monthly cost for synthetic data.
# trivy:ignore:AWS-0027
resource "aws_ebs_volume" "data" {
  availability_zone = var.availability_zone
  type              = "gp3"
  size              = 10
  encrypted         = true

  tags = {
    Name = "learning-early-warning-data"
  }

  # The data is the reason for this layer; terraform destroy stops here.
  lifecycle {
    prevent_destroy = true
  }
}
