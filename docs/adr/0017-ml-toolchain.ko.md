# ADR 0017: ML(Machine Learning) 개발 도구 - uv와 잠금 파일을 쓰는 Python 3.14

[English](0017-ml-toolchain.md) | 한국어

- 상태: 승인
- 날짜: 2026-12-10

## 맥락

ML(Machine Learning) 코드는 `ml/` 폴더([ADR 0001](0001-repository-layout-and-toolchain.ko.md))에
있으며, 다음 두 가지로 이루어집니다.

- OULAD(Open University Learning Analytics Dataset, 위험 모델 학습용)를 적재하는 명령줄 도구
- 위험 모델을 학습하는 스크립트

이 저장소의 첫 Python 코드이며, scikit-learn, pandas, pyarrow처럼 Python 버전과 플랫폼마다 컴파일된
라이브러리에 기댑니다. 이 라이브러리들은 NumPy, SciPy 같은 다른 라이브러리에 다시 기대는데, 이를
**전이 의존성**(transitive dependency)이라고 부릅니다. PC와 CI가 전이 의존성의 서로 다른 버전을
설치하면, 테스트가 한쪽에서는 통과하고 다른 쪽에서는 실패할 수 있습니다. 따라서 Python 버전과 의존성
설치 방식은 다음 조건을 갖춰야 합니다.

1. 의존성마다 설치할 버전과 패키지 파일의 해시를 잠금 파일 하나에 기록해 커밋합니다. TypeScript
   코드의 `package-lock.json`과 같은 역할입니다.
2. PC와 CI는 전이 의존성을 포함한 모든 의존성을 잠금 파일에 적힌 버전으로 설치하고, 내려받은 패키지
   파일의 해시가 잠금 파일의 해시와 같은지 확인합니다.
3. 고른 Python 버전에서 ML 코드가 쓰는 모든 라이브러리를 Windows와 Linux x86-64에 컴파일
   없이 설치할 수 있습니다. 즉, 라이브러리마다 그 Python 버전과 두 플랫폼용으로 미리 컴파일된
   패키지인 **휠**(wheel)이 배포되어 있습니다.
4. PC와 CI는 ML 코드의 검사를 같은 스크립트 `scripts/check.sh`로 실행합니다. 코드 검사는
   서식 검사, 린트, 엄격한 타입 검사, 라인 커버리지 80% 이상을 요구하는 테스트입니다.

## 결정

ML 코드는 Python 3.14와, Python 패키지·프로젝트 관리자인 uv를 쓰고, 잠금 파일은 `ml/uv.lock`으로
정합니다.

### 설치 방식 비교

다음 표는 이 방식과 함께 검토한 방식을 조건 1, 2, 4로 비교합니다. 조건 3은 설치 방식이 아니라 Python
버전으로 정해지므로 다음 절에서 다룹니다.

| 조건 | uv와 `uv.lock` (선택) | pip, 직접 의존성만 고정 | pip-tools |
| --- | --- | --- | --- |
| 1. 커밋하는 잠금 파일 하나 | 예 | 잠금 파일 없음 | 예, 두 번째 입력 파일에서 생성 |
| 2. 어디서나 같은 버전과 해시 | 예 | 아니요: 전이 의존성 버전이 고정되지 않음 | 아니요: 잠금 파일을 만든 플랫폼 기준으로 풂 |
| 4. `check.sh`에서 검사 실행 | 예 | 예 | 예 |

pip-tools는 잠금 파일을 만드는 플랫폼과 Python 버전을 기준으로 의존성을 풉니다. 그래서
Windows PC에서 만든 잠금 파일은 Linux CI에 필요한 의존성을 빠뜨리거나, Windows에만 필요한
의존성을 담을 수 있습니다. uv는 두 플랫폼의 의존성을 함께 풀어 잠금 파일 하나에 기록합니다.

### Python 버전

Python 3.14는 조건 3을 갖춥니다. 2026년 12월 10일 기준으로, 다음 라이브러리는 모두 Python 3.14용
휠을 Windows와 Linux x86-64용으로 배포합니다.

| 라이브러리 | 버전 |
| --- | --- |
| scikit-learn | 1.10.0 |
| pandas | 3.1.2 |
| pyarrow | 26.0.1 |
| NumPy | 2.5.5 |
| SciPy | 1.18.1 |

Python 3.11도 검토했지만, 위 라이브러리들의 현재 릴리스가 3.11을 더 이상 지원하지 않으므로
선택하지 않습니다.

### 프로젝트 설정

- `ml/pyproject.toml`은 의존성, Python 버전(`3.14`), 프로젝트가 요구하는 uv 버전을 선언합니다.
- `uv sync --locked`는 `ml/uv.lock`에 적힌 버전 그대로 `ml/.venv`에 설치합니다. 잠금 파일이
  `pyproject.toml`과 맞지 않으면 오류로 멈춥니다.

### 코드 검사

검사 도구는 모두 잠금 파일에서 설치합니다.

| 검사 | 도구 |
| --- | --- |
| 서식과 린트 | Ruff |
| 타입 검사 | 엄격 모드의 mypy, pandas 타입은 pandas-stubs |
| 테스트와 라인 커버리지 | pytest와 pytest-cov, 라인 커버리지 80% 미만이면 실패 |

`scripts/check.sh`는 TypeScript 검사 뒤에 이 검사들을 `uv run --locked`로 실행합니다.

### CI

- CI 워크플로(workflow)는 GitHub 액션 `astral-sh/setup-uv`로 uv를 설치합니다. 이 액션도
  다른 액션처럼 커밋 SHA로 고정합니다.
- CI 러너의 Python 3.14는 uv가 설치합니다.

## 결과

- Python 의존성을 더하거나 올리면 같은 PR에서 `ml/uv.lock`이 바뀝니다. 잠금 파일과
  `pyproject.toml`이 어긋나면 CI가 실패합니다.
- PC에서 `scripts/check.sh`를 실행하려면 uv가 설치되어 있어야 합니다. PC에 Python 3.14가 없으면 uv가
  내려받습니다.
- 저장소에는 패키지 관리자가 둘 있습니다. TypeScript는 npm, Python은 uv이고, 각자 잠금 파일을
  가집니다.
