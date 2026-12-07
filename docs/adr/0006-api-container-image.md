# ADR 0006: API container image - a minimal Debian slim image run without privileges

English | [한국어](0006-api-container-image.ko.md)

- Status: Accepted
- Date: 2026-12-07

## Context

The API service (`services/api`) ships as a container image. Today the image runs in the local
docker compose stack, and the same image is planned to run on an EC2 instance on AWS. If an
attacker took over the API process through a flaw, the damage the attacker could do would depend on
two things: the programs inside the image, and the privileges of the container. The image and the
way it runs have to meet these conditions:

1. The image holds only what the API needs to run.
2. Node.js runs on a platform that the Node.js project supports at its highest level, Tier 1.
3. Debian security fixes published after the base image was built are in the image.
4. The API process runs without root privileges and cannot write to the root file system.

## Decision

`services/api/Dockerfile` builds the image from `node:26.14.0-trixie-slim`. The following table
compares this base image with the two other variants of the official `node` image that were
considered against conditions 1 to 3; only the slim variant meets all three.

| Condition | `trixie-slim` (chosen) | Default variant (`trixie`) | `alpine` |
| --- | --- | --- | --- |
| 1. Only what the API needs | Yes: only the packages needed to run `node` | No: a large number of common Debian packages | Yes |
| 2. Node.js Tier 1 platform | Yes: Linux with glibc | Yes: Linux with glibc | No: Linux with musl is Tier 2 |
| 3. Security fixes after the base image | Yes: Debian security updates | Yes: Debian security updates | Yes: Alpine package updates |

The Dockerfile builds the image in two stages. The build stage installs the development tools and
compiles the TypeScript. The runtime stage, which becomes the image, starts again from the base
image and takes only the compiled code, the migration files and the production dependencies. The
runtime stage also does the following:

- It applies the Debian security updates released after the base image was built.
- It removes npm after installing the dependencies. The API runs with `node` alone, so the runtime
  image does not need npm. Keeping npm would also keep the vulnerabilities of the packages that npm
  brings along, such as `tar`.
- It runs the API as the `node` user (UID 1000) instead of root.

`docker-compose.yml` adds the following limits when the container runs:

| Setting | What it does | Why |
| --- | --- | --- |
| `read_only: true` | Makes the root file system read-only | An attacker cannot change the program files or save new tools in the container |
| `tmpfs: /tmp` | Mounts an empty in-memory folder at `/tmp`, writable and cleared when the container stops | Libraries that create temporary files write them to `/tmp`, the folder that Node.js's `os.tmpdir()` returns. These libraries keep working while the rest stays read-only |
| `no-new-privileges` | Stops a process from gaining privileges, for example through a setuid program | Running as `node` stays a real limit |
| `cap_drop: ALL` | Removes all Linux capabilities, the pieces of root privilege such as changing file ownership or network settings | The API needs none of them; its port, 3000, needs no privilege |
| Ports on `127.0.0.1` | Publishes the API and PostgreSQL to the PC itself only | Other machines on the network cannot reach them |

## Consequences

- A process taken over inside the container has no root privileges, cannot install tools, and can
  write only to `/tmp`, whose contents are lost when the container stops.
- The image has no npm, so commands in the container run with `node`, for example
  `node dist/cli/seed.js`.
- Because the security updates are fetched during the build, an image built later from the same
  commit can contain newer Debian packages.
- A vulnerability in a Debian package that Debian has not fixed yet stays in the image until a fix
  exists; when Debian publishes the fix, the security updates of the next build bring it in. Until
  then the image is exposed to that vulnerability. Keeping few packages in the image (condition 1)
  and limiting the privileges of the process (condition 4) reduce what an attacker could do through
  such a vulnerability. Running Trivy without `--ignore-unfixed` lists the vulnerabilities that
  remain in the image.
