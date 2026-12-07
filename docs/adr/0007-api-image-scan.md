# ADR 0007: API container image scan - Trivy on an exported image before merging

English | [한국어](0007-api-image-scan.ko.md)

- Status: Accepted
- Date: 2026-12-07

## Context

The API container image ([ADR 0006](0006-api-container-image.md)) contains Debian packages and
npm packages, and new vulnerabilities in those packages are published over time. Known
vulnerabilities have to be found by a scan of the image. The scan has to meet these conditions:

1. A vulnerability is found before a change is merged, not after the image is deployed.
2. A PC and CI run the same scan and reach the same verdict on the same image.
3. The scanner gets no access to the Docker socket. A program with access to the Docker socket can
   control every container on the host.

## Decision

`scripts/check.sh`, which CI also runs, builds the image and then scans it with Trivy from an
exported tar file. Trivy is a tool that compares the packages in an image with a database of known
vulnerabilities. The following table compares this way with the two others that were considered;
only the scan of an exported image meets all three conditions.

| Condition | Trivy on an exported tar file (chosen) | Trivy through the Docker socket | Amazon ECR scan on push |
| --- | --- | --- | --- |
| 1. Before merging | Yes: part of the checks on each pull request | Yes | No: the image is scanned when it is pushed to the registry |
| 2. Same scan on a PC and in CI | Yes: `scripts/check.sh` | Yes | No: only in the registry |
| 3. No Docker socket access | Yes: reads a tar file | No: the Docker socket is mounted into the scanner | Yes |

The script exports the image to a tar file in a temporary folder with `docker save`, and mounts
that folder read-only into the Trivy container. Like the other check tools, Trivy runs from a
container image with a pinned tag, so every PC and CI scan with the same Trivy version. The
vulnerability database is not pinned: when the cached copy is out of date, Trivy downloads the
latest edition before it scans.

The scan fails when it finds any vulnerability of high or critical severity that already has a fixed
version. A fixed version is a version of the package in which its maintainer has fixed the
vulnerability: Debian for a Debian package, and the package's author for an npm package. Trivy's
vulnerability database records the fixed version of each vulnerability, and Trivy reports the
vulnerability when the package in the image is older than that version. The `--ignore-unfixed`
option leaves vulnerabilities without a fixed version out of that decision.

## Consequences

- When a vulnerability has a fix, CI fails until the change that removes it is made, such as a
  newer base image tag or dependency version.
- A vulnerability that has no fix yet does not fail the scan, so a change is not blocked by a
  problem that no change could solve.
- The vulnerability database keeps changing, so a commit that passed fails the next scan when a
  new vulnerability with a fix is published for a package in the image.
- `scripts/check.sh` needs a running Docker engine to build, export and scan the image.
