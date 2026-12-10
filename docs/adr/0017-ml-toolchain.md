# ADR 0017: Machine learning (ML) development toolchain - Python 3.14 with uv and a lock file

English | [한국어](0017-ml-toolchain.ko.md)

- Status: Accepted
- Date: 2026-12-10

## Context

The machine learning (ML) code is in the `ml/` folder
([ADR 0001](0001-repository-layout-and-toolchain.md)) and consists of two things:

- The command-line tool that ingests OULAD (the Open University Learning Analytics Dataset, used to
  train the risk model)
- The script that trains the risk model

It is the first Python code in the repository, and it depends on libraries that are compiled for
each Python version and platform, such as scikit-learn, pandas and pyarrow. Each of these libraries
depends on further libraries, such as NumPy and SciPy, which are called **transitive dependencies**.
If a PC and CI installed different versions of a transitive dependency, a test could pass in one
place and fail in the other. The Python version and the way the dependencies are installed therefore
have to meet these conditions:

1. One lock file records the version to install and the hashes of the package files for every
   dependency, and is committed, as `package-lock.json` does for the TypeScript code.
2. A PC and CI install every dependency, transitive dependencies included, at the version in the
   lock file, and check that the hash of each downloaded package file matches the hash in the lock
   file.
3. Every library that the ML code uses installs without compiling on Windows and on Linux x86-64 for
   the chosen Python version: each library publishes a precompiled package, a **wheel**, for that
   Python version and both platforms.
4. A PC and CI run the checks of the ML code with the same script, `scripts/check.sh`. The code
   checks are formatting, lint, a strict type check, and tests that require at least 80% line
   coverage.

## Decision

The ML code uses Python 3.14 and uv, a Python package and project manager, with the lock file
`ml/uv.lock`.

### Installation methods compared

The following table compares this choice with the other ways that were considered against
conditions 1, 2 and 4. Condition 3 depends on the Python version rather than on the way of
installing, so the next section covers it.

| Condition | uv and `uv.lock` (chosen) | pip, direct dependencies pinned | pip-tools |
| --- | --- | --- | --- |
| 1. One committed lock file | Yes | No lock file | Yes, generated from a second input file |
| 2. Same versions and hashes everywhere | Yes | No: transitive versions are not pinned | No: resolved for the platform that generates the lock file |
| 4. Checks run from `check.sh` | Yes | Yes | Yes |

pip-tools resolves the dependencies for the platform and the Python version on which it generates
the lock file. A lock file generated on a Windows PC can therefore leave out a dependency that Linux
CI needs, or list one that only Windows needs. uv resolves the dependencies for both platforms
together and records them in one lock file.

### Python version

Python 3.14 meets condition 3. As of 10 December 2026, each of these libraries publishes wheels for
Python 3.14 on Windows and on Linux x86-64:

| Library | Version |
| --- | --- |
| scikit-learn | 1.10.0 |
| pandas | 3.1.2 |
| pyarrow | 26.0.1 |
| NumPy | 2.5.5 |
| SciPy | 1.18.1 |

Python 3.11 was also considered, and it is not chosen because the current releases of these
libraries no longer support it.

### Project settings

- `ml/pyproject.toml` declares the dependencies, the Python version (`3.14`) and the uv version that
  the project requires.
- `uv sync --locked` installs exactly the versions in `ml/uv.lock` into `ml/.venv`. It stops with an
  error if the lock file does not match `pyproject.toml`.

### Code checks

All the check tools are installed from the lock file.

| Check | Tool |
| --- | --- |
| Formatting and lint | Ruff |
| Type check | mypy in strict mode, with pandas-stubs for the pandas types |
| Tests and line coverage | pytest with pytest-cov, failing below 80% line coverage |

`scripts/check.sh` runs these checks with `uv run --locked` after the TypeScript checks.

### CI

- The CI workflow installs uv with the GitHub Action `astral-sh/setup-uv`. The action is pinned to a
  commit SHA like the other actions.
- uv installs Python 3.14 on the CI runner.

## Consequences

- Adding or upgrading a Python dependency changes `ml/uv.lock` in the same pull request. CI fails
  when the lock file and `pyproject.toml` disagree.
- Running `scripts/check.sh` on a PC requires uv. If the PC has no Python 3.14, uv downloads it.
- The repository has two package managers, npm for TypeScript and uv for Python, each with its own
  lock file.
