# ADR 0028: Data layer - an EBS volume kept when the runtime layer is deleted

English | [한국어](0028-data-volume.ko.md)

- Status: Accepted
- Date: 2026-12-12

## Context

The data layer (`infra/aws/data`) keeps the PostgreSQL and MongoDB database files, the password file
and the model files ([ADR 0029](0029-model-file-delivery.md)) while the runtime layer does not
exist. The runtime layer is created only for tests and demonstrations, and deleted afterwards
(ADR 0010's [Context](0010-runtime-host-and-access.md#context)).

The root volume is deleted with the instance, so with the database files on the root volume each new
runtime layer starts with an empty database and new passwords. A demonstration or a check on a later
day, however, needs the synthetic learners, learning events, nightly aggregations and predictions of
earlier sessions.

The storage has to meet these conditions:

1. The database files and the password file are kept when `terraform destroy` deletes the runtime
   layer.
2. While the runtime layer does not exist, storage costs little.
3. A new runtime layer uses the existing data with no manual step.

## Decision

The data layer holds an **encrypted 10 GB gp3 EBS volume**, attached to the runtime instance to
store the PostgreSQL and MongoDB database files, the password file and the model files. The data
layer is a third layer that keeps its Terraform state apart from the foundation and runtime layers.

The methods that were considered compare as follows:

| Condition | EBS volume (chosen) | Snapshot restore | RDS and DocumentDB | Stopped instance | Kept root volume |
| --- | --- | --- | --- | --- | --- |
| 1. Database and password files kept | Yes | Partly: only if a snapshot was taken | Yes | Partly: until the instance is replaced | Yes |
| 2. Low storage cost | Yes | Yes | No: restarts after 7 days and is billed | Yes | Yes |
| 3. No manual step | Yes | No: a snapshot before deletion, its ID passed to apply | Yes | No: stop and start by hand | No: the kept volume is outside Terraform |

Managed databases such as RDS and DocumentDB also fail condition 4 in ADR 0010's
[Context](0010-runtime-host-and-access.md#context), that AWS runs the same container images as the
local stack.

The data layer is operated as follows:

| Item | Method |
| --- | --- |
| Availability zone | Set by a data layer variable; the runtime instance is created in the volume's availability zone |
| Mount | A volume that has a file system is never formatted; a file system is made on a new volume only, then mounted |
| Passwords | The PostgreSQL, Redis and MongoDB password file on the volume; the user data script creates it only when missing |
| Seed | Synthetic data added only to a database with no learners |
| Detach order | When the instance is replaced or the runtime layer is deleted, the instance is stopped, which shuts the databases down, before the volume is detached |
| Deletion protection | `prevent_destroy` blocks `terraform destroy` of the data layer |

## Consequences

- A new runtime layer starts with the earlier data and passwords. This decision replaces the item in
  ADR 0010's [Consequences](0010-runtime-host-and-access.md#consequences) that a recreated runtime
  layer starts with a new password and a new database.
- While the runtime layer does not exist, the volume (10 GB gp3) costs its monthly storage price.
- The data layer has to be created before the runtime layer. Without the volume, `terraform plan` of
  the runtime layer fails.
- With no snapshot, losing the volume loses the data. The data is synthetic, and the seed command
  creates the learners again.
- The Redis queue is stored on the root volume, so deleting the runtime layer loses the learning
  events waiting in it. An operator checks that the queue is empty before the deletion
  (ADR 0030's [Consequences](0030-operator-api.md#consequences)).
