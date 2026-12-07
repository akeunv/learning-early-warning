# Learning Early Warning

[English](README.md) | 한국어

Learning Early Warning은 온라인 강좌의 튜터가 도움이 필요할 수 있는 학습자를 일찍 알아차리도록 돕는
백엔드 서비스입니다. 이 서비스는 개발 중입니다. 지금 단계의 API는 학습자용 엔드포인트와 헬스 체크를
제공하고, 아래의 각 절은 그 절이 다루는 부분을 만들 때 씁니다.

교육과 포트폴리오 목적의 개인 프로젝트이며, 서비스 안의 학습자와 활동은 합성 데이터입니다.

## 구성도

## 컴포넌트

## 설계 결정

설계 결정은 `docs/adr/`에 아키텍처 결정 기록(ADR)으로 남깁니다.

- [ADR 0001: 저장소 구조와 도구](docs/adr/0001-repository-layout-and-toolchain.ko.md)
- [ADR 0002: API의 PostgreSQL 접근 라이브러리 - Drizzle ORM](docs/adr/0002-data-access-library.ko.md)
- [ADR 0003: PostgreSQL 스키마 마이그레이션 - API 시작 전에 별도 명령으로 실행](docs/adr/0003-schema-migrations.ko.md)
- [ADR 0004: PostgreSQL 기본 키와 인덱스 - UUIDv7 키와 외래 키 인덱스](docs/adr/0004-primary-keys-and-indexes.ko.md)
- [ADR 0005: API 에러 응답 - RFC 9457 Problem Details](docs/adr/0005-api-error-responses.ko.md)
- [ADR 0006: API 컨테이너 이미지 - 권한 없이 실행하는 Debian slim 기반 최소 이미지](docs/adr/0006-api-container-image.ko.md)
- [ADR 0007: API 컨테이너 이미지 스캔 - 병합 전에 내보낸 이미지를 Trivy로 스캔](docs/adr/0007-api-image-scan.ko.md)

## 빌드와 실행

이 서비스는 docker compose 스택으로 실행되며, 실행하려면 Docker가 필요합니다. 스택은 PostgreSQL을
시작하고, 한 번 실행하고 끝나는 `migrate` 서비스로 데이터베이스 마이그레이션을 적용한 뒤 API를
시작합니다. 데이터베이스 비밀번호는 저장소 루트의 `.env`에서 읽고, git은 이 파일을 무시합니다.
`.env.example`에 설정 항목이 있습니다. 스택을 시작하고 데이터베이스에 합성 데이터를 넣으려면 저장소
루트에서 다음 명령을 차례로 실행합니다.

```bash
cp .env.example .env                                   # .env를 만든 뒤 POSTGRES_PASSWORD 값 입력
docker compose up --build --detach --wait              # API 이미지를 빌드하고 스택 시작
docker compose run --rm migrate node dist/cli/seed.js  # 합성 강좌와 학습자 추가
```

시드 명령은 기본값으로 학습자 2,000명(`--learners`)을 난수 시드(`--seed`, 기본값 1)에서 만들고, 같은
시드는 같은 행을 만듭니다. 학습자가 이미 있는 데이터베이스는 바꾸지 않으며, `--reset`을 주면 도메인
테이블을 먼저 비웁니다. 스택은 API를 `127.0.0.1:3000`에, PostgreSQL을 `127.0.0.1:5432`에 공개합니다.

다음 명령으로 스택이 요청에 답하는지 확인합니다. 첫 명령은 API가 PostgreSQL에 연결되어 있으면 상태
200을 돌려주고, 두 번째 명령은 시드 명령이 넣은 개설 목록을 돌려줍니다.

```bash
curl -i http://127.0.0.1:3000/health/ready  # API와 데이터베이스 연결 확인
curl http://127.0.0.1:3000/course-runs      # 합성 개설 목록 보기
```

개발할 때는 API를 호스트에서 실행하고 스택의 PostgreSQL에 붙일 수도 있습니다. API는 `.nvmrc`에 적힌
버전인 Node.js 26에서 실행됩니다. 루트 `package.json`이 TypeScript 부분을 npm workspaces로 묶으므로,
저장소 루트에서 `npm ci`를 한 번 실행하면 모든 부분의 의존성이 설치됩니다.

```bash
npm ci                                            # 잠금 파일대로 의존성 설치
cp services/api/.env.example services/api/.env    # API용 .env를 만든 뒤 DATABASE_URL에 비밀번호 입력
docker compose stop api                           # 호스트의 API가 쓸 3000번 포트 비우기
npm run start:dev --workspace services/api        # API 시작, 파일이 바뀌면 다시 시작
```

API는 환경 변수와, API가 시작하는 폴더의 `.env` 파일에서 설정을 읽습니다. 같은 설정이 두 곳에 모두
있으면 환경 변수의 값을 씁니다. 값이 빈 환경 변수는 없는 것으로 보므로, 그때는 `.env`의 값이나
기본값을 씁니다. API는 시작할 때 설정을 검사하고, 값이 잘못되었으면 메시지를 남기고 멈춥니다.

| 설정 | 기본값 | 값 |
| --- | --- | --- |
| `PORT` | `3000` | API가 요청을 받는 포트. 1부터 65535까지의 정수 |
| `DATABASE_URL` | 없음, 필수 | `postgres://` 또는 `postgresql://` 연결 URL |

학습자 API는 경로로 학습자를 지정합니다. 요청 본문은 JSON이고, 모든 에러는
`application/problem+json`으로
돌아옵니다([ADR 0005](docs/adr/0005-api-error-responses.ko.md)).

| 엔드포인트 | 결과 |
| --- | --- |
| `GET /course-runs` | 개설 목록과 각 개설의 강좌 코드 |
| `POST /learners/{learnerId}/enrollments` | 학습자를 개설 `courseRunId`에 등록 |
| `GET /learners/{learnerId}/enrollments` | 학습자의 등록 목록 |
| `GET /learners/{learnerId}/course-runs/{courseRunId}/materials` | 학습자가 등록한 개설의 자료 목록 |
| `POST /learners/{learnerId}/submissions` | 학습자의 과제 `assessmentId` 제출을 기록 |
| `GET /learners/{learnerId}/course-runs/{courseRunId}/progress` | 과제마다 마감 시각과 제출 기록, 다음 마감 과제 |

API는 헬스 체크 엔드포인트 두 개도 제공합니다. `GET /health/live`는 프로세스가 실행 중이면 상태
200을 돌려줍니다. `GET /health/ready`는 PostgreSQL이 쿼리에 답하면 상태 200을, 답하지 않으면 상태
503을 돌려주며, docker compose 스택은 이 엔드포인트를 API의 헬스 체크로 씁니다.

## 테스트와 CI

`scripts/check.sh`는 모든 검사를 정해진 순서로 실행하고, 실패한 검사가 나오면 그 자리에서 멈춥니다.
이 스크립트를 실행하려면 `npm ci`를 마친 Node.js와 실행 중인 Docker 엔진이 필요합니다. 통합 테스트와
E2E 테스트가 PostgreSQL을 컨테이너로 띄우고, 이미지 빌드, 이미지 스캔, 링크 검사, 비밀 스캔이 버전을
고정한 컨테이너에서 실행되기 때문입니다.

```bash
bash scripts/check.sh
```

이 스크립트는 다음 검사를 이 순서로 실행합니다.

| 검사 | 도구 | 범위 |
| --- | --- | --- |
| 서식 | Prettier | 코드와 설정 파일 (Markdown 제외) |
| 린트 | ESLint (TypeScript 파서와 규칙은 typescript-eslint) | `services/api` |
| 타입 검사 | `tsc --noEmit` | `services/api` |
| 단위 테스트, 통합 테스트, E2E 테스트와 라인 커버리지 | Vitest, Testcontainers, Supertest | `services/api`, 라인 커버리지가 80% 미만이면 실패 |
| 컨테이너 이미지 빌드 | Docker | `services/api/Dockerfile` |
| 컨테이너 이미지 스캔 | Trivy | API 이미지. 수정 버전이 나온 높음, 치명 심각도의 취약점이 있으면 실패 |
| Markdown 린트 | markdownlint-cli2 | 저장소 안의 Markdown 파일 |
| 내부 링크 검사 | lychee (오프라인) | 저장소 안 파일 사이의 링크, 제목으로 가는 링크 포함 |
| 비밀 스캔 | gitleaks | git이 커밋할 수 있는 파일과 git 기록 |

세 종류의 테스트는 모두 `services/api`에 있습니다. 단위 테스트는 테스트하는 코드 바로 옆의
`src/**/*.spec.ts`에 있고 데이터베이스가 필요 없습니다. 통합 테스트는 `test/*.integration-spec.ts`에
있으며, PostgreSQL에서 마이그레이션, 데이터베이스 제약, 시드 명령을 검사합니다. E2E 테스트는
`test/*.e2e-spec.ts`에 있으며, Supertest로 API 전체에 HTTP 요청을 보냅니다. 통합 테스트와 E2E
테스트에서는 Testcontainers가 테스트 종류마다 PostgreSQL 컨테이너를 하나 띄우고, 테스트 파일마다
데이터베이스를 따로 만듭니다. 라인 커버리지는 세 종류를 함께 셉니다. 다음 명령은 커버리지 검사 없이
한 종류의 테스트만 실행합니다.

```bash
npm run test:unit --workspace services/api         # 단위 테스트
npm run test:integration --workspace services/api  # 통합 테스트
npm run test:e2e --workspace services/api          # E2E 테스트
```

CI는 GitHub Actions 워크플로 `.github/workflows/ci.yml`로 실행합니다. 이 워크플로는 풀 리퀘스트가
열리거나 새 커밋을 받을 때와, `main` 브랜치에 푸시할 때마다 실행됩니다. 워크플로는 비밀 스캔을 위해
git 기록 전체를 받아 오고, `.nvmrc`대로 Node.js를 설치하고, `npm ci`를 실행한 뒤
`bash scripts/check.sh`를 실행합니다. 그래서 PC와 CI는 같은 검사를 같은 순서로 실행합니다.

## 측정

## 운영

## 감사의 글

## 라이선스

이 프로젝트는 MIT 라이선스를 따릅니다. 라이선스 원문은 영어 [LICENSE](LICENSE)에 있습니다.
