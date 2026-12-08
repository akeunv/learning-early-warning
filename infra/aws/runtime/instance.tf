# One EC2 instance that runs the compose stack (docs/adr/0010). User data runs
# only at the first boot, so a change to it (such as a new image tag) replaces
# the instance.

data "aws_ssm_parameter" "al2023_ami" {
  name = "/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-x86_64"
}

# Created by the foundation layer.
data "aws_ecr_repository" "api" {
  name = "learning-early-warning/api"
}

# Looking up the image makes terraform plan fail when the tag is not in ECR,
# instead of user data failing on the instance after the apply. The compose
# file names the image by the digest that the tag points to.
data "aws_ecr_image" "api" {
  repository_name = data.aws_ecr_repository.api.name
  image_tag       = var.image_tag
}

locals {
  # Docker Compose plugin release that user data installs, and the SHA-256
  # checksum of its docker-compose-linux-x86_64 file.
  compose_version = "5.8.1"
  compose_sha256  = "cf2713394ca63900da5d00e0be12045634cea93a504e1ab2f2ae24eed7f2d359"

  ecr_registry = split("/", data.aws_ecr_repository.api.repository_url)[0]

  compose_file = templatefile("${path.module}/compose.yml.tftpl", {
    api_image = data.aws_ecr_image.api.image_uri
  })
}

resource "aws_instance" "runtime" {
  ami                         = data.aws_ssm_parameter.al2023_ami.insecure_value
  instance_type               = var.instance_type
  subnet_id                   = data.aws_subnet.default.id
  vpc_security_group_ids      = [aws_security_group.runtime.id]
  iam_instance_profile        = aws_iam_instance_profile.runtime_instance.name
  associate_public_ip_address = true

  user_data = templatefile("${path.module}/user-data.sh.tftpl", {
    region          = "ap-southeast-2"
    ecr_registry    = local.ecr_registry
    compose_version = local.compose_version
    compose_sha256  = local.compose_sha256
    compose_file    = local.compose_file
  })
  user_data_replace_on_change = true

  metadata_options {
    http_endpoint = "enabled"
    http_tokens   = "required"
    # Containers are one network hop behind the host, so a limit of 1 keeps
    # them from reading the instance role's credentials.
    http_put_response_hop_limit = 1
  }

  root_block_device {
    volume_type = "gp3"
    volume_size = 20
    encrypted   = true
  }

  tags = {
    Name = "learning-early-warning-runtime"
  }

  # A newer Amazon Linux image would otherwise replace the running instance,
  # and its database with it, at the next apply. A new runtime layer starts
  # from the newest image.
  lifecycle {
    ignore_changes = [ami]
  }
}
