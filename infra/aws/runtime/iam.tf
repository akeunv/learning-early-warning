# Instance role: the Systems Manager agent connects with the AWS managed
# policy, and the instance may pull images from the API's ECR repository only.

data "aws_iam_policy_document" "runtime_instance_trust" {
  statement {
    effect  = "Allow"
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["ec2.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "runtime_instance" {
  name               = "learning-early-warning-runtime-instance"
  description        = "Role of the runtime instance: Session Manager and pulling the API image."
  assume_role_policy = data.aws_iam_policy_document.runtime_instance_trust.json
}

resource "aws_iam_role_policy_attachment" "runtime_instance_ssm" {
  role       = aws_iam_role.runtime_instance.name
  policy_arn = "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore"
}

data "aws_iam_policy_document" "runtime_instance_ecr_pull" {
  statement {
    sid       = "SignInToEcr"
    effect    = "Allow"
    actions   = ["ecr:GetAuthorizationToken"]
    resources = ["*"]
  }

  statement {
    sid    = "PullApiImage"
    effect = "Allow"
    actions = [
      "ecr:BatchCheckLayerAvailability",
      "ecr:BatchGetImage",
      "ecr:GetDownloadUrlForLayer",
    ]
    resources = [data.aws_ecr_repository.api.arn]
  }
}

resource "aws_iam_role_policy" "runtime_instance_ecr_pull" {
  name   = "pull-api-image"
  role   = aws_iam_role.runtime_instance.id
  policy = data.aws_iam_policy_document.runtime_instance_ecr_pull.json
}

resource "aws_iam_instance_profile" "runtime_instance" {
  name = "learning-early-warning-runtime-instance"
  role = aws_iam_role.runtime_instance.name
}
