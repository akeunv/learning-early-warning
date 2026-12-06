# Learning Early Warning

[English](README.md) | 한국어

Learning Early Warning은 온라인 강좌의 튜터가 도움이 필요할 수 있는 학습자를 일찍 알아차리도록 돕는
백엔드 서비스입니다. 이 서비스는 개발 중입니다. 지금 단계의 API는 헬스 체크를 제공하고, 아래의 각
절은 그 절이 다루는 부분을 만들 때 씁니다.

교육과 포트폴리오 목적의 개인 프로젝트이며, 서비스 안의 학습자와 활동은 합성 데이터입니다.

## 구성도

## 공고 요건과 근거

## 컴포넌트

## 설계 결정

설계 결정은 `docs/adr/`에 아키텍처 결정 기록(ADR)으로 남깁니다.

- [ADR 0001: 저장소 구조와 도구](docs/adr/0001-repository-layout-and-toolchain.ko.md)

## 빌드와 실행

API는 `.nvmrc`에 적힌 버전인 Node.js 26에서 실행되고 npm을 씁니다. 루트 `package.json`이 TypeScript
부분을 npm workspaces로 묶으므로, 저장소 루트에서 `npm ci`를 한 번 실행하면 모든 부분의 의존성이
설치됩니다. 다음 명령은 개발용으로 API를 시작합니다.

```bash
npm ci                                      # 잠금 파일대로 의존성 설치
npm run start:dev --workspace services/api  # API 시작, 파일이 바뀌면 다시 시작
```

API는 기본값으로 3000번 포트에서 요청을 받고, `PORT` 환경 변수로 다른 포트를 정할 수 있습니다. API는
헬스 체크 엔드포인트 두 개를 제공하며, 두 엔드포인트 모두 상태 코드 200과 `{"status":"ok"}`를
돌려줍니다.

- `GET /health/live`는 프로세스가 실행 중인지, 곧 활성 상태(liveness)를 알려 줍니다.
- `GET /health/ready`는 API가 요청을 받을 수 있는지, 곧 준비 상태(readiness)를 알려 줍니다. 지금
  단계에서 준비 상태는 활성 상태와 같은 결과를 알려 줍니다.

다음 명령은 API를 컴파일하고 컴파일된 코드를 실행합니다.

```bash
npm run build --workspace services/api          # TypeScript 코드를 services/api/dist로 컴파일
npm run start:prod --workspace services/api     # 컴파일된 API 실행
```

## 테스트와 CI

`scripts/check.sh`는 모든 검사를 정해진 순서로 실행하고, 실패한 검사가 나오면 그 자리에서 멈춥니다.
링크 검사와 비밀 스캔은 버전을 고정한 Docker 이미지로 실행되므로, 이 스크립트를 실행하려면
`npm ci`를 마친 Node.js와 함께 Docker가 필요합니다.

```bash
bash scripts/check.sh
```

이 스크립트는 다음 검사를 이 순서로 실행합니다.

| 검사 | 도구 | 범위 |
| --- | --- | --- |
| 서식 | Prettier | 코드와 설정 파일 (Markdown은 손으로 정리) |
| 린트 | ESLint와 typescript-eslint | `services/api` |
| 타입 검사 | `tsc --noEmit` | `services/api` |
| 단위 테스트와 E2E 테스트, 라인 커버리지 | Vitest, Supertest | `services/api`, 라인 커버리지가 80% 미만이면 실패 |
| Markdown 린트 | markdownlint-cli2 | 저장소 안의 Markdown 파일 |
| 내부 링크 검사 | lychee (오프라인) | 저장소 안 파일 사이의 링크, 제목으로 가는 링크 포함 |
| 비밀 스캔 | gitleaks | 작업 트리와 git 기록 |

단위 테스트는 테스트하는 코드 바로 옆의 `services/api/src/**/*.spec.ts`에 있습니다. E2E 테스트는
Supertest로 API 전체에 HTTP 요청을 보내며 `services/api/test/`에 있습니다. 라인 커버리지는 두 종류의
테스트를 함께 셉니다. 다음 명령은 커버리지 검사 없이 한 종류의 테스트만 실행합니다.

```bash
npm run test:unit --workspace services/api  # 단위 테스트
npm run test:e2e --workspace services/api   # E2E 테스트
```

GitHub Actions 워크플로 `.github/workflows/ci.yml`은 모든 풀 리퀘스트와 `main`으로의 모든 푸시에서
실행됩니다. 이 워크플로는 비밀 스캔을 위해 git 기록 전체를 받아 오고, `.nvmrc`대로 Node.js를
설치하고, `npm ci`를 실행한 뒤 `bash scripts/check.sh`를 실행합니다. 그래서 PC와 CI는 같은 검사를
같은 순서로 실행합니다.

## 측정

## 운영

## 한계와 확장 경로

## 감사의 글

## 라이선스

이 프로젝트는 MIT 라이선스를 따릅니다. 라이선스 원문은 영어 [LICENSE](LICENSE)에 있습니다.
