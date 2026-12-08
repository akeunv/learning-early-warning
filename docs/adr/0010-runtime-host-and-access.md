# ADR 0010: Runtime layer - one EC2 instance in the default VPC, reached through Session Manager only

English | [한국어](0010-runtime-host-and-access.ko.md)

- Status: Accepted
- Date: 2026-12-08

## Context

The runtime layer is the part of the AWS infrastructure (`infra/aws/runtime`) that runs the
service's containers. The containers are the same two as in the local docker compose stack: the API
image from ECR and the PostgreSQL image from Docker Hub. The instance and the public IPv4 address of
the runtime layer are billed by the hour while they exist. The runtime layer is therefore created
with `terraform apply` only to try a deployment or to demonstrate the service, and removed with
`terraform destroy` when that work is done, which keeps the billed hours short. As a result, it
exists for a few hours at a time and is created many times, and while it exists an engineer connects
to the instance to check the containers. The way the runtime layer hosts the containers and lets an
engineer reach them has to meet these conditions:

1. No port is open to the internet, including SSH.
2. The cost per hour while the runtime layer exists is low.
3. The runtime layer has few resources, so that creating and removing it is quick.
4. The containers run with the same images, the same compose file layout and the same runtime limits
   as in the local docker compose stack.

## Decision

One EC2 instance in a default subnet of the account's default VPC runs the docker compose stack. The
default VPC is the network that AWS creates in advance for an account in each region. The instance
uses its public IPv4 address for outbound connections only, and an engineer reaches it through AWS
Systems Manager Session Manager. The following table compares this choice with the other designs
that were considered against conditions 1 to 4. The prices are on-demand prices, paid for the hours
used without a commitment, in the Sydney region (`ap-southeast-2`), checked on 2026-12-07. The
prices in the table are added to the price of the instance.

| Condition | Default VPC, public IPv4, Session Manager (chosen) | Private subnet with a NAT gateway | Private subnet with VPC endpoints | Public IPv4 with SSH | ECS on Fargate |
| --- | --- | --- | --- | --- | --- |
| 1. No open port | Yes: no inbound rule | Yes | Yes | No: port 22 is open | Yes |
| 2. Low cost per hour | Yes: public IPv4 at $0.005 per hour | No: NAT gateway at $0.059 per hour, plus data processing | No: $0.013 per hour for each endpoint, with several endpoints for Systems Manager and ECR | Yes: public IPv4 at $0.005 per hour | Not compared: a different way of running containers |
| 3. Few resources | Yes: instance, security group, instance role | No: VPC, subnets, route tables, NAT gateway, Elastic IP | No: VPC, subnets, endpoints | Yes, plus a key pair | No: cluster, task definitions, services, load balancer or endpoints |
| 4. Same as local compose | Yes | Yes | No: Docker Hub cannot be reached without an internet route | Yes | No: task definitions instead of the compose file |

The security group of the instance has no inbound rule, and its only outbound rule allows TCP port
443, because every service the instance calls uses HTTPS: Systems Manager, ECR, Docker Hub and the
Amazon Linux package repositories. Name lookups (DNS) and time synchronization use other ports, but
those requests go to the Amazon DNS server and the Amazon Time Sync Service inside the VPC. Security
groups do not filter traffic to those two addresses, so name lookups and time synchronization work
with port 443 as the only outbound rule.

The instance has these settings:

- The instance type is a variable, `c7i-flex.large` by default, and the image is the latest Amazon
  Linux 2023 image at the time the instance is created. A newer Amazon Linux image does not replace
  an instance that already runs.
- The instance metadata service (IMDS) is the HTTP endpoint inside the instance where programs read
  the instance's details and the temporary credentials of its instance role. The instance's IMDS
  accepts only requests of IMDSv2, its second version. With IMDSv2, a token has to be fetched with a
  PUT request before any metadata can be read, so a GET request that an application on the instance
  is tricked into sending by outside input cannot read the credentials. The token response also
  travels one network hop only. The containers are one hop behind the instance, so they cannot
  fetch a token and cannot read the credentials either.
- The root volume is an encrypted 20 GB gp3 volume.
- The instance role allows the instance's Systems Manager agent to connect to Systems Manager, and
  allows pulling images from the ECR repository.

When the instance first starts, its user data, the start-up script that Terraform hands to the
instance, installs Docker and the Docker Compose plugin, writes a random PostgreSQL password to a
file that only root can read, and starts the compose stack with the API image whose tag was given
to `terraform apply`. Once the images are pulled, the script signs out of ECR, so no ECR token stays
on the instance's disk. The compose file has the same services and runtime
limits as the local `docker-compose.yml`, and the API port is published on `127.0.0.1` inside the
instance only.

An engineer opens a shell session on the instance through Session Manager, and calls the API from
the PC through Session Manager port forwarding to port 3000 on the instance. Both the shell session
and the port forwarding travel over an HTTPS connection that the instance's Systems Manager agent
opened outbound in advance, so the instance opens no inbound port. The commands are in
[Deployment on AWS](../../README.md#deployment-on-aws) in the root README.

## Consequences

- No path from the internet can open a new connection to the instance. The engineer's access goes
  through Session Manager, which checks the engineer's IAM permissions and needs no SSH key.
- While the runtime layer exists, it costs the instance price and $0.005 per hour for the public
  IPv4 address. Removing the runtime layer stops both.
- The root volume is deleted with the instance, so the data that the compose stack writes there and
  the PostgreSQL password file do not outlive the runtime layer. A recreated runtime layer starts
  with a new password and a new database.
- The runtime layer looks up the account's default VPC, and neither the foundation layer nor the
  runtime layer creates a VPC in its Terraform code. An account whose default VPC was deleted
  therefore needs a new one, created with `aws ec2 create-default-vpc`, before the first
  `terraform apply`.
- The instance has a public IPv4 address that the internet can reach, so the security group is the
  only thing that blocks inbound connections. If an inbound rule is added to the security group,
  that port is open to the internet at once.
