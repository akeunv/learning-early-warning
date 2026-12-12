# ADR 0029: Runtime layer - the model file delivered in the user data

English | [한국어](0029-model-file-delivery.ko.md)

- Status: Accepted
- Date: 2026-12-12

## Context

The model service loads the model file set by `RISK_MODEL_VERSION` (ADR 0024's
[Start](0024-model-loading-and-rollback.md#start)). The model files exist only on the PC that ran
the training (ADR 0018's [Storage location](0018-oulad-ingestion.md#storage-location)), and neither
the repository nor the container image holds them. The runtime instance therefore needs a way to
receive a model file.

The delivery has to meet these conditions:

1. It adds no new AWS resource or IAM permission.
2. The model file stays out of the container image and the repository
   (ADR 0024's [Consequences](0024-model-loading-and-rollback.md#consequences)).
3. `terraform plan` validates the model file and its version.

## Decision

Terraform puts the model file into the **user data**, and the user data script stores it on the
data volume ([ADR 0028](0028-data-volume.md)) when the instance starts.

The following table compares the considered methods against the conditions.

| Condition | User data (chosen) | S3 bucket | Model in the image | Session Manager copy |
| --- | --- | --- | --- | --- |
| 1. No new resource or permission | Yes | No: a bucket, encryption and access block, a read permission | Yes | Yes |
| 2. Kept out of the image and repository | Yes | Yes | No | Yes |
| 3. Validated at plan | Yes | Partly: a separate upload with `aws s3 cp` before apply; checking at plan needs a data source that reads the S3 object, and a read permission | No: the image tag sets the model | No: a manual copy outside apply |

The model file is handled as follows:

| Item | Method |
| --- | --- |
| Model version | Set by the runtime layer variable `risk_model_version`, passed to the model service as `RISK_MODEL_VERSION` |
| Validation | `terraform plan` fails when `data/models/risk/<version>/model.json` is missing on the PC or its `modelVersion` differs from the variable |
| Storage | A version's file already on the data volume is never overwritten; only a new version's file is written |
| Mount | The model service container mounts the data volume's model folder read-only |

## Consequences

- Changing or rolling back the model version changes the user data, which replaces the instance. The
  database and model files stay on the data volume ([ADR 0028](0028-data-volume.md)).
- `terraform apply` of the runtime layer needs a PC that has the model file of the chosen version. A
  rollback to an earlier version also needs that version's file on the PC.
- The model file's content remains in the Terraform state and the user data. The IAM users and roles
  of this account that may read the state bucket (ADR 0008's
  [Consequences](0008-terraform-state-storage.md#consequences)) or the instance's attributes can see
  the model's content, which contains no learner data.
- User data is limited to 16 KB including the script; at the time of this decision (model file
  `2026-12-10.1`), the user data is about 11.4 KB. A model beyond the limit needs another delivery
  method.
