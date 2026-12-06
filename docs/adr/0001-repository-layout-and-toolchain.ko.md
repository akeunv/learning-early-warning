# ADR 0001: 저장소 구조와 도구

[English](0001-repository-layout-and-toolchain.md) | 한국어

- 상태: 승인
- 날짜: 2026-12-06

## 맥락

이 서비스는 여러 언어로 된 부분으로 이루어집니다. REST API는 TypeScript(NestJS)이고, 모델 서비스와
학습 스크립트는 Python이며, AWS 배포는 Terraform입니다. 이 부분들은 학습 이벤트(learning event)
형식, 모델의 입력과 출력 같은 계약을 함께 쓰고, 각 계약은 양쪽에서 테스트합니다. 그래서 계약 하나를
바꾸면 여러 부분이 한꺼번에 바뀝니다.

서식, 린트, 타입 검사, 테스트, 링크 검사, 비밀 스캔 같은 검사는 개발자의 PC와 CI에서 같은 결과를
내야 합니다. 한쪽에서만 통과하는 검사는 깨진 변경을 들여보내거나 올바른 변경을 막습니다.

## 결정

모든 부분을 저장소 하나에 두고, 부분의 종류마다 최상위 폴더를 하나씩 둡니다. 폴더는 그 폴더의 첫
코드를 쓸 때 만듭니다.

| 폴더 | 내용 |
| --- | --- |
| `services/` | 컨테이너로 실행되는 서비스. 예: `services/api` (NestJS) |
| `ml/` | 데이터 적재 명령줄 도구와 모델 학습 스크립트 |
| `contracts/` | 부분 사이의 계약 파일. 양쪽 테스트가 읽습니다 |
| `infra/terraform/` | AWS 배포용 Terraform |
| `docs/adr/` | 아키텍처 결정 기록 |
| `scripts/` | 개발과 CI용 스크립트. 예: `scripts/check.sh` |

TypeScript 부분은 장기 지원(LTS) 버전인 Node.js 26과 npm을 씁니다. 루트 `package.json`이 TypeScript
부분을 npm workspaces로 묶으므로 저장소의 잠금 파일은 하나입니다. API는 NestJS 12를 씁니다. NestJS
12는 ECMAScript 모듈(ESM)로만 배포되므로 API도 ESM 프로젝트이고, 테스트는 별도 설정 없이 ESM을
실행하는 Vitest로 돌립니다. 린트는 ESLint와 typescript-eslint, 서식은 Prettier가 맡습니다.

루트 `package.json`은 npm `overrides` 항목으로 `minimatch`를 11.0.10 이상으로 올립니다.
`minimatch`는 NestJS CLI와 ESLint가 쓰는 의존성입니다. NestJS CLI가 스스로 고르는 버전에는
`npm audit`의 높은 심각도 경고 두 개가 있고, 이 항목은 CLI 버전을 내리지 않고 그 경고를 없앱니다.

`scripts/check.sh`는 모든 검사를 정해진 순서로 실행하고, CI 워크플로는 검사를 다시 나열하지 않고
같은 스크립트를 부릅니다. gitleaks(비밀 스캔)와 lychee(링크 검사)는 버전을 고정한 Docker 이미지로
실행하므로, PC와 CI가 같은 버전의 도구를 씁니다. CI 워크플로는 GitHub Action마다 커밋 SHA를
고정하므로, 릴리스 태그가 옮겨져도 CI가 실행하는 코드는 바뀌지 않습니다.

## 결과

- 계약과 그 양쪽의 변경이 풀 리퀘스트 하나에 들어가고, CI 한 번이 그 변경 전체를 함께 검사합니다.
- CI는 변경마다 모든 검사를 실행합니다. Python과 Terraform 부분이 생기면 그 검사도
  `scripts/check.sh`에 더해지고, CI 시간도 그만큼 늘어납니다.
- PC에서 `scripts/check.sh`를 실행하려면 Node.js와 함께 Docker가 필요합니다.
- API 코드는 ESM 규칙을 따릅니다. 상대 경로 import는 `.js`로 끝나고, 테스트의 모의 함수는
  `vi.fn()`을 씁니다.
