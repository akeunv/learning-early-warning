# The data volume of the data layer (docs/adr/0028), found by its tags. The
# plan fails when the data layer has not been created.
data "aws_ebs_volume" "data" {
  filter {
    name   = "tag:Name"
    values = ["learning-early-warning-data"]
  }

  filter {
    name   = "tag:Layer"
    values = ["data"]
  }
}

# The attachment is made after the instance starts, so user data waits for
# the device. On destroy, stopping the instance first shuts the databases
# down cleanly before the volume is detached.
resource "aws_volume_attachment" "data" {
  device_name                    = local.data_device_name
  volume_id                      = data.aws_ebs_volume.data.id
  instance_id                    = aws_instance.runtime.id
  stop_instance_before_detaching = true
}
