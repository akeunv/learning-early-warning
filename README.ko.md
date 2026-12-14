# Learning Early Warning

[English](README.md) | 한국어

Learning Early Warning은 온라인 강좌의 튜터가 도움이 필요할 수 있는 학습자를 일찍 알아차리도록 돕는
백엔드 서비스입니다. 이 서비스는 개발 중입니다. 지금 단계의 API는 학습자용 엔드포인트와 헬스
체크를 제공하고 학습 이벤트를 받으며, 작업자가 그 이벤트를 저장하고 밤마다 집계합니다. 학습 명령은
공개 데이터셋으로 위험 모델을 학습합니다. 아래의 각 절은 그 절이 다루는 부분을 만들 때 씁니다.

교육과 포트폴리오 목적의 개인 프로젝트이며, 서비스 안의 학습자와 활동은 합성 데이터입니다.

## 데모

아래 녹화는 로컬 docker compose 스택에서 학습 이벤트 적재부터 튜터 목록까지 서비스를 실행하는
과정을 보여 줍니다. 입력은 개설 C105 2026J의 합성 학습 이벤트 2주치입니다. 화면의 위 창에서는 명령을
실행하고, 아래 창에는 작업자의 로그가 나옵니다. 위 창의 주석 `# 1.`부터 `# 5.`까지는 아래 목록의
단계 번호입니다. 작업자가 주간 요약을 쓰는 약 70초의 대기는 잘라 냈습니다.

![터미널 녹화: 클라이언트가 학습 이벤트를 보내고, 날마다 집계한 뒤 예측을 실행하면 작업자가 주간 요약을 쓰고, 튜터 목록과 운영자 API에 결과가 나옵니다](docs/demo/end-to-end.gif)

1. **학습 이벤트 적재**: 클라이언트가 2026-11-05부터 2026-11-18까지의 이벤트 5,309건을 한 번에
   최대 100건씩, 요청 54번으로 `POST /learning-events`에 보냅니다. API는 이벤트를 큐에 넣고,
   작업자가 큐의 이벤트를 MongoDB에
   저장합니다([ADR 0011](docs/adr/0011-learning-event-queue.ko.md)). 이어서 운영자 API로 큐에 남은
   작업이 없는 것을 확인합니다.
2. **야간 집계**: 밤마다 실행되는 집계 명령을 14일 각각에 한 번씩 실행해, 날짜별 활동을
   `daily_activity`에 기록합니다([ADR 0015](docs/adr/0015-nightly-aggregation.ko.md)).
3. **예측과 주간 요약**: 모델 서비스가 컷오프 날짜 2026-11-19, 곧 개설 49일째로 이 개설의
   예측을 실행하고 주간 요약 작업을 큐에 넣습니다. 이어서 작업자가 요약을 씁니다. 요약을 쓰는 방식은
   [주간 요약](#주간-요약)에 있습니다.
4. **튜터 목록**: 튜터의 주의 학습자 목록에서 처음 두 학습자의 위험 점수, 위험 이유, 주간
   요약을 보여 줍니다.
5. **운영자 API**: 방금 끝난 예측 실행을 운영자 API로 확인합니다. 운영자 API의 엔드포인트는
   [운영자 API](#운영자-api)에 있습니다.

## 구성도

## 컴포넌트

### 위험 모델 학습

위험 모델은 학습자마다 0에서 1 사이의 위험 점수를 냅니다. 점수가 높을수록 그 학습자가 개설에서
철회하거나 낙제할 가능성이 큽니다. `ml/`의 학습 명령 `early-warning-ml`이 데이터를 준비하고 이
모델을 학습합니다. 이 명령은 데이터를 준비하거나 모델을 학습할 때 PC에서 실행하는 Python
프로그램이며, 서비스의 docker compose 스택과 따로 실행합니다.

학습 명령은 파일을 객체 저장소(예: 로컬 폴더)에 둡니다. 기본 객체 저장소는 저장소 루트의 `data`
폴더이고, git은 이 폴더를 무시합니다. 환경 변수나 저장소 루트의 `.env`에 `OBJECT_STORAGE_DIR`를
설정하면 그 폴더를 씁니다. 상대 경로는 저장소 루트를 기준으로 합니다.

```bash
uv run --directory ml early-warning-ml ingest --source oulad
uv run --directory ml early-warning-ml train --model-version 2026-12-10.1
```

`ingest` 명령은 OULAD(Open University Learning Analytics Dataset) zip을 내려받아 SHA-256 해시를
이름으로 저장하고, 내려받은 URL, 해시, 크기, 시각을 매니페스트(manifest) 파일
`raw/oulad/manifest.json`에 적습니다. 그다음 zip 안의 표 7개를 각각 Parquet 파일로 바꿉니다
([ADR 0018](docs/adr/0018-oulad-ingestion.ko.md)). 저장한 zip의 해시가 매니페스트의 해시와 같고
Parquet 파일이 모두 있으면, 다시 실행해도 내려받거나 바꾸지 않습니다.

`train` 명령은 다음 순서로 위험 모델을 학습합니다. 자세한 내용은
[ADR 0019](docs/adr/0019-risk-model-training.ko.md)에 있습니다.

1. **표본 만들기**: 주간 스냅샷(snapshot)의 기준일, 곧 개설 시작 뒤 7일, 14일, …, 70일마다
   학습자별로 표본을 하나씩 만듭니다.
   - 특성 5개: 기준일 자체와, 기준일 전까지의 클릭으로 계산한 값 4개
   - 결과: 학습자가 그 개설에서 철회했거나 낙제했는지
2. **학습과 평가**: 2013년 2월과 10월, 2014년 2월에 시작한 개설(2013B, 2013J, 2014B)의 표본으로
   scikit-learn의 로지스틱 회귀(logistic regression)를 학습하고, 2014년 10월에 시작한 개설(2014J)의
   표본으로 평가합니다.
3. **저장**: 모델 파일 `model.json`과 평가 결과 `metrics.json`을 객체 저장소의
   `models/risk/<모델 버전>/`에 씁니다. 그 모델 버전이 이미 있으면 덮어쓰지 않고 오류로 멈춥니다.

모델 파일에는 특성마다의 변환, 평균, 표준편차, 계수와 절편이 들어 있습니다. 이 파일의 형식은 학습과,
이 파일로 점수를 계산하는 프로그램 사이의 계약입니다. 계약은 `contracts/risk-model/`에
있으며([ADR 0020](docs/adr/0020-risk-model-contract.ko.md)), 다음 파일을 담고 있습니다.

- 모델 파일의 JSON Schema
- 맞는 예시와 틀린 예시 모델 파일
- 예시 입력과 그 기대 점수

학습 쪽 테스트는 모델 파일로 계산한 점수가 학습한 scikit-learn 모델의 점수와 같은지 확인합니다.

### 모델 서비스

모델 서비스는 학습한 모델 파일로 위험 점수를 계산해 PostgreSQL에 기록합니다. 작업자처럼 API
이미지로 실행하는 별도 프로세스입니다([ADR 0021](docs/adr/0021-model-service-process.ko.md)). 시작할
때 설정 `RISK_MODEL_VERSION`이 가리키는 모델 버전을 객체 저장소에서 읽고, `contracts/risk-model/`의
계약으로 파일을 검사합니다. 파일이 없거나 계약에 맞지 않으면 오류를 남기고
멈춥니다([ADR 0024](docs/adr/0024-model-loading-and-rollback.ko.md)). 모델을 되돌리려면 이전 모델
버전으로 서비스를 다시 시작하고 예측을 다시 실행합니다.

예측 실행 한 번은 개설 하나를 컷오프 날짜 하나로 예측하며, 컷오프 날짜는 개설의 7일째부터
70일째까지입니다([ADR 0022](docs/adr/0022-prediction-runs.ko.md)). 서비스는 컷오프 날짜에 등록 중인
학습자를 고르고, 그 날짜 전의 `daily_activity` 활동으로 학습 단계와 같은 특성 다섯 개를 SQL 쿼리
하나로 계산합니다. 학습자마다 위험 점수와 위험 이유, 곧 점수를 가장 많이 올린 특성 최대 두 개와 그
값을 `risk_prediction`에 기록합니다([ADR 0023](docs/adr/0023-risk-predictions-and-reasons.ko.md)).
기록한 예측은 고치지 않으므로, 같은 날짜를 같은 모델 버전으로 다시 실행하면 예측이 더해지지
않습니다. 성공한 실행마다 `prediction_run`에 한 행이 더해집니다. 서비스는 오늘보다 늦은 컷오프
날짜와, 전날의 야간 집계가 성공하지 않은 컷오프 날짜를 거절합니다.

튜터의 주의 학습자 목록은 API가 제공합니다. 이 목록은 개설의 가장 최근 예측 실행에서 기록된 예측을
읽으며, 모델 파일이 필요 없습니다([ADR 0026](docs/adr/0026-at-risk-learner-api.ko.md)). 모델
서비스는 예측 실행과 예측의 수를 `GET /metrics`에서 Prometheus 텍스트 형식으로
제공합니다([ADR 0025](docs/adr/0025-model-service-metrics.ko.md)).

### 주간 요약

튜터 목록의 학습자에게는 LLM이 쓴 한두 문장의 요약이 붙습니다. LLM은 위험 예측 하나에 기록된 값을
보고 쓰며, 튜터는 이 문장으로 위험 점수의 이유를 읽습니다.

- **예측과 분리**: 모델 서비스는 예측 실행이 성공하면 BullMQ 큐 `weekly-summary`에 작업 하나를 넣고,
  작업자가 요약을 씁니다([ADR 0032](docs/adr/0032-weekly-summary-job.ko.md)). LLM 제공자가 느리거나
  응답하지 않으면 요약만 늦어지거나 빠지고, 예측과 튜터 목록은 영향을 받지 않습니다. Redis가
  응답하지 않아도 예측 실행은 성공하고 경고 로그만 남습니다.
- **재시도와 비용 상한**: 호출 단위로는 SDK가 30초 시간 제한과 두 번의 재시도를, 작업 단위로는
  BullMQ가 30초·60초 간격의 재실행 두 번을 맡습니다. 재실행은 이미 요약이 있는 예측을 건너뛰므로
  같은 요약에 비용이 두 번 들지 않습니다. 요약 대상은 위험 점수 0.5(튜터 목록의 기본 기준) 이상인
  학습자를 점수 순으로, 실행마다 최대 `WEEKLY_SUMMARY_MAX_LEARNERS`(기본 50)명입니다.
- **교체 가능한 제공자**: Anthropic TypeScript SDK로 Messages API를 호출하는 구현을 인터페이스
  `WeeklySummaryWriter` 뒤에 두었습니다. 기본 모델은 Claude Haiku
  5.5입니다([ADR 0031](docs/adr/0031-weekly-summary-writer.ko.md)).
- **개인정보 최소화**: 요청에는 학습자 ID나 이름이 없습니다. 특성 값 다섯 개(그중
  하나가 개설 시작부터 센 날 수), 위험 점수, 위험 이유만 보냅니다.
- **출력 검증과 추적**: 프롬프트와 입력·출력 JSON Schema는 버전을 매긴 요약 계약
  `contracts/weekly-summary/`에 있습니다([ADR 0033](docs/adr/0033-weekly-summary-contract.ko.md)).
  출력 스키마를 통과한 응답만 저장합니다. 거절되거나 검사에 실패한 응답은 다시 호출해도 결과가 같을
  가능성이 커서 재시도하지 않고, 그 학습자는 요약 없이 목록에 나옵니다. 요약은 모델 이름, 계약
  버전과 함께 `weekly_summary` 테이블에 저장되고, 튜터 목록은 `weeklySummary` 필드에 LLM이 쓴 글임을
  표시합니다([ADR 0034](docs/adr/0034-weekly-summary-storage.ko.md)).

2026-12-13 로컬 스택에서 합성 데이터로 실행했을 때, 요약 50개를 약 72초에 만들었고 토큰은 입력
48,750개, 출력 4,138개였습니다.

API 키 `ANTHROPIC_API_KEY`는 로컬 `.env`에만 둡니다. AWS 실행 층에 키를 전달하려면 지금 없는 비밀
저장소와 권한이 필요하므로, AWS 배포는 요약 없이 실행됩니다.

## 설계 결정

설계 결정은 `docs/adr/`에 아키텍처 결정 기록(ADR)으로 남깁니다.

- [ADR 0001: 저장소 구조와 도구](docs/adr/0001-repository-layout-and-toolchain.ko.md)
- [ADR 0002: API의 PostgreSQL 접근 라이브러리 - Drizzle ORM](docs/adr/0002-data-access-library.ko.md)
- [ADR 0003: PostgreSQL 스키마 마이그레이션 - API 시작 전에 별도 명령으로 실행](docs/adr/0003-schema-migrations.ko.md)
- [ADR 0004: PostgreSQL 기본 키와 인덱스 - UUIDv7 키와 외래 키 인덱스](docs/adr/0004-primary-keys-and-indexes.ko.md)
- [ADR 0005: API 에러 응답 - RFC 9457 Problem Details](docs/adr/0005-api-error-responses.ko.md)
- [ADR 0006: API 컨테이너 이미지 - 권한 없이 실행하는 Debian slim 기반 최소 이미지](docs/adr/0006-api-container-image.ko.md)
- [ADR 0007: API 컨테이너 이미지 스캔 - 병합 전에 내보낸 이미지를 Trivy로 스캔](docs/adr/0007-api-image-scan.ko.md)
- [ADR 0008: Terraform 상태 - 기반 층이 만드는 S3 버킷, 로컬 상태에서 시작](docs/adr/0008-terraform-state-storage.ko.md)
- [ADR 0009: CI 이미지 게시 - main 브랜치만 신뢰하는 GitHub OIDC 역할](docs/adr/0009-ci-image-publishing.ko.md)
- [ADR 0010: 실행 층 - 기본 VPC의 EC2 인스턴스 한 대, Session Manager로만 접속](docs/adr/0010-runtime-host-and-access.ko.md)
- [ADR 0011: 학습 이벤트 적재 - API와 MongoDB 사이의 BullMQ 큐](docs/adr/0011-learning-event-queue.ko.md)
- [ADR 0012: 학습 이벤트 적재 - 클라이언트의 이벤트 ID로 멱등 처리](docs/adr/0012-learning-event-idempotency.ko.md)
- [ADR 0013: 학습 이벤트 적재 - 간격을 늘리며 다섯 번 시도한 뒤 실패 집합으로](docs/adr/0013-learning-event-retries.ko.md)
- [ADR 0014: 학습 이벤트 계약 - Ajv로 검사하는 JSON Schema 파일](docs/adr/0014-learning-event-contract.ko.md)
- [ADR 0015: 야간 집계 - UTC 하루를 다시 계산해 트랜잭션 하나로 바꿈](docs/adr/0015-nightly-aggregation.ko.md)
- [ADR 0016: 작업자 프로세스 - API 이미지를 별도 프로세스로 실행](docs/adr/0016-worker-process.ko.md)
- [ADR 0017: ML(Machine Learning) 개발 도구 - uv와 잠금 파일을 쓰는 Python 3.14](docs/adr/0017-ml-toolchain.ko.md)
- [ADR 0018: OULAD 적재 - 해시 이름의 원본 zip과 표마다 하나의 Parquet 파일](docs/adr/0018-oulad-ingestion.ko.md)
- [ADR 0019: 위험 모델 학습 - 주간 스냅샷과, 결과로서의 철회 또는 낙제](docs/adr/0019-risk-model-training.ko.md)
- [ADR 0020: 위험 모델 계약 - JSON Schema로 검사하는 계수 JSON 파일](docs/adr/0020-risk-model-contract.ko.md)
- [ADR 0021: 모델 서비스 - API 이미지로 실행하는 별도 프로세스](docs/adr/0021-model-service-process.ko.md)
- [ADR 0022: 예측 실행 - 한 개설을 컷오프 날짜 하나로, 7일째부터 70일째까지](docs/adr/0022-prediction-runs.ko.md)
- [ADR 0023: 위험 예측 기록 - 학습자별 위험 점수와 위험 이유](docs/adr/0023-risk-predictions-and-reasons.ko.md)
- [ADR 0024: 모델 불러오기와 되돌리기 - 설정으로 버전을 고르고 시작할 때 검사](docs/adr/0024-model-loading-and-rollback.ko.md)
- [ADR 0025: 모델 서비스 지표 - /metrics의 Prometheus 텍스트 형식](docs/adr/0025-model-service-metrics.ko.md)
- [ADR 0026: 주의 학습자 API - 최근 예측 실행에서 위험 점수가 높은 학습자 목록](docs/adr/0026-at-risk-learner-api.ko.md)
- [ADR 0027: 주의 학습자 쿼리 - 목록 순서로 정렬한 복합 인덱스와 최근 실행 인덱스](docs/adr/0027-at-risk-learner-query-index.ko.md)
- [ADR 0028: 데이터 층 - 실행 층을 삭제해도 유지되는 EBS 볼륨](docs/adr/0028-data-volume.ko.md)
- [ADR 0029: 실행 층 - 사용자 데이터로 전달하는 모델 파일](docs/adr/0029-model-file-delivery.ko.md)
- [ADR 0030: 운영자 API - 읽기 전용 상태 엔드포인트](docs/adr/0030-operator-api.ko.md)
- [ADR 0031: 요약 작성기 - Anthropic SDK 호출을 인터페이스로 분리](docs/adr/0031-weekly-summary-writer.ko.md)
- [ADR 0032: 주간 요약 작업 - 예측 실행마다 큐에 넣은 작업 하나를 작업자가 실행](docs/adr/0032-weekly-summary-job.ko.md)
- [ADR 0033: 요약 계약 - 프롬프트와 형식은 파일로, 응답은 저장 전에 검사](docs/adr/0033-weekly-summary-contract.ko.md)
- [ADR 0034: 주간 요약 저장 - 위험 예측별 테이블에 두고 튜터 목록에 표시](docs/adr/0034-weekly-summary-storage.ko.md)

## 빌드와 실행

이 서비스는 docker compose 스택으로 실행되며, 실행하려면 Docker가 필요합니다. 스택은
PostgreSQL, Redis, MongoDB를 시작하고, 한 번 실행하고 끝나는 `migrate` 서비스로 데이터베이스
마이그레이션을 적용한 뒤 API와 작업자를 시작합니다. PostgreSQL, Redis, MongoDB의 비밀번호는 저장소
루트의 `.env`에서 읽고, git은 이 파일을 무시합니다. 스택을 시작하고 데이터베이스에 합성
데이터를 넣으려면 저장소 루트에서 다음 명령을 차례로 실행합니다. 첫 명령이 `.env.example`을 `.env`로
복사하면, 다음 명령을 실행하기 전에 `.env`의
`POSTGRES_PASSWORD`, `REDIS_PASSWORD`, `MONGODB_PASSWORD`에 비밀번호를 적습니다.

```bash
cp .env.example .env                                   # .env.example을 .env로 복사
docker compose up --build --detach --wait              # API 이미지를 빌드하고 스택 시작
docker compose run --rm migrate node dist/cli/seed.js  # 합성 강좌와 학습자 추가
```

시드 명령은 기본값으로 학습자 2,000명(`--learners`)을 난수 시드(`--seed`, 기본값 1)에서 만들고, 같은
시드는 같은 행을 만듭니다. 학습자가 이미 있는 데이터베이스는 바꾸지 않으며, `--reset`을 주면
도메인 테이블과 야간 집계의 테이블 `daily_activity`, `aggregation_run`을 먼저 비웁니다.

다음 명령으로 스택이 요청에 답하는지 확인합니다. 스택의 API는 `127.0.0.1:3000`에서 요청을
받습니다. PostgreSQL, Redis, MongoDB는 `127.0.0.1`의 5432, 6379, 27017번 포트에서 연결을 받습니다.
첫 명령은 API가 PostgreSQL과 Redis에 연결되어 있으면 상태 200을 돌려주고, 두 번째 명령은
강좌의 개설(course run) 목록을 돌려줍니다. 이 목록에는 시드 명령이 만든 합성 개설이 들어 있습니다.

```bash
curl -i http://127.0.0.1:3000/health/ready  # API와 PostgreSQL, Redis 연결 확인
curl http://127.0.0.1:3000/course-runs      # 합성 개설 목록 보기
```

개발할 때는 API를 PC에서 직접 실행하고 스택의 PostgreSQL에 연결할 수도 있습니다. API는 `.nvmrc`에
적힌 버전인 Node.js 26에서 실행됩니다. 루트 `package.json`이 TypeScript 부분을 npm workspaces로
묶으므로, 저장소 루트에서 `npm ci`를 한 번 실행하면 모든 부분의 의존성이 설치됩니다. PC에서
실행하는 API는 `services/api/.env`의 `DATABASE_URL`로 PostgreSQL에, `REDIS_URL`로 Redis에
연결하므로, 두 번째 명령으로 이 파일을 만든 뒤 `DATABASE_URL`과 `REDIS_URL`의 비밀번호
`change-me`를 루트 `.env`의 `POSTGRES_PASSWORD`, `REDIS_PASSWORD`와 같은 값으로 바꿉니다. PC의
API와 스택의 API는 같은 3000번 포트를 쓰므로, PC에서 API를 시작하기 전에 스택의 API 컨테이너를
멈춥니다.

```bash
npm ci                                            # 잠금 파일대로 의존성 설치
cp services/api/.env.example services/api/.env    # 설정 예시를 services/api/.env로 복사
docker compose stop api                           # 스택의 API 컨테이너 멈추기
npm run start:dev --workspace services/api        # API 시작, 파일이 바뀌면 다시 시작
```

API는 환경 변수와, API가 시작하는 폴더의 `.env` 파일에서 설정을 읽습니다. 같은 설정이 두 곳에 모두
있으면 환경 변수의 값을 씁니다. 값이 빈 환경 변수는 없는 것으로 보므로, 그때는 `.env`의 값이나
기본값을 씁니다. API는 시작할 때 설정을 검사하고, 값이 잘못되었으면 메시지를 남기고 멈춥니다.

| 설정 | 기본값 | 값 |
| --- | --- | --- |
| `PORT` | `3000` | API가 요청을 받는 포트. 1부터 65535까지의 정수 |
| `DATABASE_URL` | 없음, 필수 | `postgres://` 또는 `postgresql://` 연결 URL |
| `REDIS_URL` | 없음, 필수 | `redis://` 또는 `rediss://` 연결 URL |

작업자도 같은 방식으로, 곧 환경 변수와 작업자가 시작하는 폴더의 `.env` 파일에서 설정을 읽고, 시작할
때 설정을 검사합니다. 작업자는 요청을 받는 포트가 없으므로 `PORT` 설정이 없습니다. 마지막 세 설정은
주간 요약의 설정이며, `ANTHROPIC_API_KEY`가 없으면 작업자는 요약을 쓰지 않습니다.

| 설정 | 기본값 | 값 |
| --- | --- | --- |
| `DATABASE_URL` | 없음, 필수 | `postgres://` 또는 `postgresql://` 연결 URL |
| `REDIS_URL` | 없음, 필수 | `redis://` 또는 `rediss://` 연결 URL |
| `MONGODB_URL` | 없음, 필수 | `mongodb://` 또는 `mongodb+srv://` 연결 URL |
| `ANTHROPIC_API_KEY` | 없음 | Anthropic API 키. 요약 하나마다 유료 API 호출 한 번 |
| `WEEKLY_SUMMARY_MODEL` | `claude-haiku-5-5` | 요약을 쓰는 모델 |
| `WEEKLY_SUMMARY_MAX_LEARNERS` | `50` | 예측 실행 하나의 최대 요약 수. 1부터 200까지의 정수 |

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

클라이언트는 학습 이벤트를 `POST /learning-events`에 `{ "events": [...] }` 모양으로 보내며, 요청
하나에 이벤트를 1개부터 100개까지 담습니다. 이벤트마다 JSON Schema
`contracts/learning-event/v1.schema.json`을 따르고, `contracts/learning-event/examples/`에 맞는
예시와 틀린 예시 이벤트가 있습니다. 모든 이벤트가 검사를 통과하면 API는 이벤트마다 작업 하나를
Redis의 BullMQ 큐에 넣고, 이벤트 수를 담아 `202 Accepted`로 답합니다. 검사를 통과하지 못한 이벤트가
있으면 API는 `events.1.occurredAt`처럼 검사를 통과하지 못한 필드를 담아 `400 Bad Request`로 답하고,
그 요청의 이벤트는 하나도 큐에 넣지 않습니다. Redis가 답하지 않으면 API는
`503 Service Unavailable`로 답하고, 클라이언트는 요청 전체를 다시 보냅니다. 이벤트 ID가 있으므로
같은 이벤트가 두 번 저장되지 않습니다([ADR 0011](docs/adr/0011-learning-event-queue.ko.md),
[ADR 0012](docs/adr/0012-learning-event-idempotency.ko.md),
[ADR 0014](docs/adr/0014-learning-event-contract.ko.md)).

작업자는 API 이미지로 실행하는 별도 프로세스입니다([ADR 0016](docs/adr/0016-worker-process.ko.md)).
작업자는 큐에서 작업을 꺼내 이벤트마다 MongoDB에 저장하며, 이벤트 ID를 문서 ID로 씁니다. MongoDB가
실패하면 작업자는 그 이벤트를 다시 시도합니다. 시도는 최대 다섯 번이고 시도 사이의 간격은 매번 두
배로 늘며, 모든 시도가 실패한 이벤트는 큐의 실패 집합에
남습니다([ADR 0013](docs/adr/0013-learning-event-retries.ko.md)). 작업자는 매일 밤 02:00 UTC에
전날(UTC 기준) 하루의 이벤트를 학습자와 자료별로 세어, PostgreSQL 테이블 `daily_activity`에서 그날의
행을 바꿉니다. 이때 PostgreSQL에 없는 학습자나 자료의 이벤트는 건너뛰고, 실행마다 그 수를
`aggregation_run`에 한 행으로 남깁니다([ADR 0015](docs/adr/0015-nightly-aggregation.ko.md)). 스택의
작업자 컨테이너에서 실행하는 다음 명령은 실패한 이벤트를 큐로 되돌리고, UTC 하루를 다시
집계합니다.

```bash
docker compose exec worker node dist/cli/retry-failed-events.js          # 실패한 이벤트를 큐로 되돌리기
docker compose exec worker node dist/cli/aggregate.js --date 2026-03-01  # UTC 2026-03-01 하루를 다시 집계
```

API는 헬스 체크 엔드포인트 두 개도 제공합니다. `GET /health/live`는 프로세스가 실행 중이면 상태
200을 돌려줍니다. `GET /health/ready`는 PostgreSQL이 쿼리에 답하고 Redis가 명령에 답하면 상태
200을, 둘 중 하나라도 답하지 않으면 상태 503을 돌려주며, docker compose 스택은 이 엔드포인트를
API의 헬스 체크로 씁니다.

모델 서비스는 docker compose 프로필 `model`을 줄 때만 시작하며, 저장소 루트의 `data` 폴더에 학습한
모델이 있어야 합니다([위험 모델 학습](#위험-모델-학습) 참고). `.env`의 `RISK_MODEL_VERSION`에
`2026-12-10.1` 같은 모델 버전을 적은 뒤 서비스를 시작합니다. 모델 서비스는 `127.0.0.1:3001`에서
요청을 받습니다. 예측에는 컷오프 날짜 전날의 야간 집계가 필요한데, 합성 데이터에는 학습 이벤트가
없으므로 두 번째 명령으로 그날을 손으로 집계합니다(활동 없음).

```bash
docker compose --profile model up --build --detach --wait model         # 모델 서비스 시작
docker compose exec worker node dist/cli/aggregate.js --date 2026-11-11  # 컷오프 날짜 전날을 집계
curl -X POST http://127.0.0.1:3001/prediction-runs \
  -H 'content-type: application/json' \
  -d '{"courseRunId": "<개설 2026J의 ID>", "asOfDate": "2026-11-12"}'  # 2026J의 42일째를 예측
```

모델 서비스는 API와 같은 방식으로 설정을 읽고, 값이 잘못되었거나 모델 파일을 불러오지 못하면 시작할
때 멈춥니다. docker compose 스택에서 `OBJECT_STORAGE_DIR`은 `/data`이며, 저장소의 `data/models`
폴더를 읽기 전용으로 연결한 곳입니다.

| 설정 | 기본값 | 값 |
| --- | --- | --- |
| `PORT` | `3001` | 모델 서비스가 요청을 받는 포트. 1부터 65535까지의 정수 |
| `DATABASE_URL` | 없음, 필수 | `postgres://` 또는 `postgresql://` 연결 URL |
| `REDIS_URL` | 없음, 필수 | `redis://` 또는 `rediss://` 연결 URL. 주간 요약 작업을 넣는 데 씀 |
| `OBJECT_STORAGE_DIR` | 없음, 필수 | `models/risk/<모델 버전>/model.json`이 있는 객체 저장소 폴더 |
| `RISK_MODEL_VERSION` | 없음, 필수 | 불러올 모델 버전. 예: `2026-12-10.1` |

| 모델 서비스 엔드포인트 | 결과 |
| --- | --- |
| `POST /prediction-runs` | 개설 `courseRunId`의 학습자를 컷오프 날짜 `asOfDate`로 예측하고, 학습자 수와 새 예측 수를 돌려줌 |
| `GET /health/live` | 프로세스가 실행 중이면 상태 200 |
| `GET /health/ready` | PostgreSQL이 쿼리에 답하면 상태 200, 아니면 503 |
| `GET /metrics` | 예측 실행의 횟수와 걸린 시간, 예측 수를 Prometheus 텍스트 형식으로 |

`POST /prediction-runs`는 없는 개설에 404, 7~70일째 밖이거나 오늘보다 늦은 컷오프 날짜에 422, 컷오프
날짜 전날의 야간 집계가 성공하지 않았으면 409로 답합니다. 튜터의 목록은 API의 엔드포인트입니다.

| API 엔드포인트 | 결과 |
| --- | --- |
| `GET /course-runs/{courseRunId}/at-risk-learners` | 가장 최근 예측 실행에서 위험 점수가 `minRiskScore`(기본 0.5) 이상인 학습자를 점수가 높은 순으로 최대 `limit`명(기본 50, 최대 200), 위험 점수, 위험 이유, 주간 요약과 함께 |

개설에 아직 예측이 없으면 목록은 비어 있고, `asOfDate`와 `modelVersion`은 `null`입니다. 학습자마다
`weeklySummary`는 작업자가 그 예측의 요약을 쓰기 전까지 `null`입니다. 쓴 요약에는 다음 필드가
있습니다.

| 필드 | 값 |
| --- | --- |
| `text` | 요약 |
| `generatedBy` | `llm`. LLM이 쓴 글이라는 표시 |
| `model` | 제공자가 응답에 적은 모델 |
| `generatedAt` | 작업자가 요약을 저장한 시각 |

스택을 시작하기 전에 `.env`에 `ANTHROPIC_API_KEY`를 적으면, 작업자는 예측 실행마다 요약을 쓰고 작업
하나에 로그 한 줄을 남깁니다. 이 줄에는 실행 기록 ID와, 쓴 요약, 이미 있던 요약, 거절, 형식 오류의
수가 담깁니다. 거절이나 형식 오류인 응답을 받은 학습자는 요약 없이 남습니다. 다음 명령은 실행 하나의
작업을 다시 넣으며, 작업은 아직 없는 요약만 씁니다.

```bash
docker compose exec worker node dist/cli/summarize.js --prediction-run <실행 기록 ID>  # 실행 하나의 요약 작업을 다시 넣기
```

## AWS 배포

`infra/aws/`의 Terraform 코드는 docker compose 스택을 AWS의 시드니 리전(`ap-southeast-2`)에
배포합니다. 이 코드는 세 층으로 나뉘고, 층마다 Terraform 상태를 따로 둡니다.

- 기반 층(`infra/aws/foundation`)은 한 번 만들고 계속 둡니다. 기반 층에는 모든 층의 Terraform 상태를
  담는 S3 버킷, API 이미지를 담는 ECR 저장소, CI가 `main`의 커밋마다 API 이미지를 ECR에 올릴 때 쓰는
  IAM 역할, 이메일로 알리는 월 비용 예산이
  있습니다([ADR 0008](docs/adr/0008-terraform-state-storage.ko.md),
  [ADR 0009](docs/adr/0009-ci-image-publishing.ko.md)).
- 데이터 층(`infra/aws/data`)은 한 번 만들고 계속 둡니다. 데이터 층에는 암호화한 10 GB EBS 볼륨
  하나, 곧 데이터 볼륨이 있습니다. 데이터 볼륨은 실행 층이 없는 동안 PostgreSQL과 MongoDB의 데이터,
  데이터베이스 비밀번호 파일, 모델 파일을 보관합니다([ADR 0028](docs/adr/0028-data-volume.ko.md)).
- 실행 층(`infra/aws/runtime`)은 서비스를 시험하거나 시연할 때 만들고, 그 일이 끝나면 지웁니다. 실행
  층에는 compose 스택을 실행하는 EC2 인스턴스 한 대, 그 인스턴스에 데이터 볼륨을 연결하는 리소스,
  들어오는 규칙이 없는 그 인스턴스의 보안 그룹, 그 인스턴스의 IAM 역할이
  있습니다([ADR 0010](docs/adr/0010-runtime-host-and-access.ko.md)).

이 절의 명령에는 Terraform 1.10 이상, 이 리소스들을 만들 수 있는 계정으로 로그인한 AWS CLI, Docker,
AWS CLI용 Session Manager 플러그인, GitHub CLI가 필요합니다. 배포마다 다른 값인 예산 알림 이메일과
GitHub 저장소(`terraform.tfvars`), 상태 버킷 이름(`backend.hcl`)은 git이 무시하는 파일에 둡니다.

다음 명령은 기반 층의 설정 예시를 복사하고, GitHub 저장소 소유자의 숫자 ID와 GitHub 저장소의 숫자
ID를 차례로 출력합니다. 복사한 뒤 `terraform.tfvars`에 다음 값을 적습니다. `budget_alert_email`에는
예산 알림을 받을 이메일, `github_repository`에는 `main` 브랜치가 API 이미지를 게시할 GitHub
저장소(owner/name), `github_repository_owner_id`와 `github_repository_id`에는 출력된 두 ID를
적습니다.

```bash
cd infra/aws/foundation
cp terraform.tfvars.example terraform.tfvars        # 설정 예시 복사
gh api repos/<owner>/<name> --jq '.owner.id, .id'   # 소유자 ID와 저장소 ID 출력
```

상태 버킷은 기반 층을 처음 apply하기 전에는 없으므로, 첫 apply는 상태를 PC에 둡니다. 다음 명령은
backend를 local로 바꾸는 override 파일을 만들고, 기반 층을 apply한 뒤 override 파일을 지웁니다.

```bash
printf 'terraform {\n  backend "local" {}\n}\n' >backend_override.tf    # backend를 local로 바꾸는 override 파일 만들기
terraform init
terraform apply
rm backend_override.tf                                                  # override 파일 지우기
```

다음 명령은 상태를 버킷으로 옮깁니다. `cp` 뒤에 `backend.hcl`의 `bucket`에 apply가 출력한
`state_bucket_name` 값을 적고, 그다음 `terraform init`을 실행합니다.

```bash
cp backend.hcl.example backend.hcl                          # 설정 예시 복사
terraform init -backend-config=backend.hcl -migrate-state   # 상태를 버킷으로 옮기기
```

GitHub 시크릿 `AWS_ECR_PUSH_ROLE_ARN`에 기반 층이 만든 역할의 ARN을 넣으면, 그때부터 CI가 `main`의
커밋마다 API 이미지를 ECR에 올립니다. 이미지의 태그는 커밋 SHA 전체입니다.

```bash
gh secret set AWS_ECR_PUSH_ROLE_ARN --body "$(terraform output -raw ci_ecr_push_role_arn)"
```

데이터 층은 자기 `backend.hcl`에서 상태 버킷 이름을 읽으며, 이 파일의 `bucket`에는 기반 층과 같은
버킷 이름을 적습니다. 다음 명령은 데이터 볼륨을 기본값인 `ap-southeast-2a`에 만듭니다. 다른 가용
영역은 변수 `availability_zone`으로 정합니다. 데이터 층은 `terraform destroy`를 막으므로, 데이터
볼륨은 코드에서 그 보호를 지울 때까지 남습니다.

```bash
cd infra/aws/data
cp backend.hcl.example backend.hcl          # 설정 예시 복사
terraform init -backend-config=backend.hcl
terraform apply                             # 데이터 볼륨 만들기
```

`main`에 없는 커밋을 AWS에서 실행하려면, 그 커밋의 API 이미지를 PC에서 빌드해 `local-`로 시작하는
태그로 ECR에 올립니다. 다음 명령은 저장소 루트에서 실행합니다.
`docker push --platform linux/amd64`는 인스턴스의 플랫폼용 이미지 하나만 올립니다.

```bash
registry="$(aws sts get-caller-identity --query Account --output text).dkr.ecr.ap-southeast-2.amazonaws.com"
image="$registry/learning-early-warning/api:local-$(git rev-parse --short HEAD)"
aws ecr get-login-password --region ap-southeast-2 | docker login --username AWS --password-stdin "$registry"
docker build --file services/api/Dockerfile --tag "$image" .
docker push --platform linux/amd64 "$image"
```

실행 층도 같은 방법으로 자기 `backend.hcl`에서 상태 버킷 이름을 읽습니다. `terraform apply`는 두
값을 받습니다. 첫째는 실행할 API 이미지의 태그로, CI가 올린 커밋 SHA 전체이거나 `local-`
태그입니다. 둘째는 모델 서비스가 불러올 모델 버전입니다. Terraform은 plan 단계에서 ECR의 태그를
조회하고, 학습 단계가 PC에 쓴 모델 파일 `data/models/risk/<version>/model.json`을
읽습니다([ADR 0029](docs/adr/0029-model-file-delivery.ko.md)). 태그가 ECR에 없거나, 모델 파일이
없거나, 파일의 `modelVersion`이 다른 버전이면 plan이 멈춥니다. 데이터 층을 만들기 전에도 plan이
멈춥니다.

```bash
cd infra/aws/runtime
cp backend.hcl.example backend.hcl                                          # 설정 예시 복사
terraform init -backend-config=backend.hcl
terraform apply -var image_tag=<tag> -var risk_model_version=<version>      # tag: 커밋 SHA 전체, 또는 local-<짧은 SHA>
```

인스턴스는 처음 시작할 때 Docker를 설치하고, 데이터 볼륨을 마운트하고, ECR에 로그인합니다. 새 데이터
볼륨이면 파일 시스템과 PostgreSQL, Redis, MongoDB의 무작위 비밀번호를 만듭니다. 전에 쓴 데이터
볼륨이면 둘 다 그대로 두므로, 비밀번호가 볼륨의 데이터와 맞습니다. 그다음 그 버전의 모델 파일이
데이터 볼륨에 없으면 쓰고, 모델 서비스를 포함한 compose 스택을 시작합니다. 데이터베이스에 학습자가
없으면 시드 명령의 합성 데이터를 넣습니다. 2026-12-12의 시험에서는 전에 쓴 데이터 볼륨으로
`terraform apply`를 시작하고 114초 뒤에 인스턴스에서 API의 헬스 체크가, 115초 뒤에 모델 서비스의
헬스 체크가 통과했습니다. 이 시험의 조건은 `ap-southeast-2a`의 기본 인스턴스 유형
`c7i-flex.large`, Docker Compose 5.8.1이고, 인스턴스에는 캐시된 이미지가 없었습니다.

인스턴스는 들어오는 포트를 열지 않으며, 엔지니어는 Session Manager로 인스턴스에 접속합니다. 실행
층의 출력 `shell_session_command`는 인스턴스에 셸을 여는 명령입니다. 출력
`port_forwarding_command`는 PC의 `127.0.0.1:3000`을 인스턴스의 API로, 출력
`model_service_port_forwarding_command`는 PC의 `127.0.0.1:3001`을 모델 서비스로 전달합니다. 포트
포워딩은 PC의 3000번과 3001번 포트를 쓰므로, PC에서 이 포트를 쓰는 프로세스가 있으면 먼저 멈춥니다.
로컬 스택의 API와 모델 서비스 컨테이너는 `docker compose stop api model`로 멈춥니다. 다음 명령은 두
포트 포워딩 명령을 출력합니다. 출력된 명령을 각각 다른 터미널에서 실행하고, 둘 다 실행된 채로
둡니다.

```bash
terraform output -raw port_forwarding_command                 # API의 포트 포워딩 명령 출력
terraform output -raw model_service_port_forwarding_command   # 모델 서비스의 포트 포워딩 명령 출력
```

포트 포워딩이 실행되는 동안, 배포 확인 스크립트는 인스턴스에서 전체 흐름을 실행하고 실패한 첫
단계에서 멈춥니다. 이 스크립트는 학습 이벤트 세 건을 보내고, 작업자가 저장할 때까지 기다리고, 컷오프
날짜 전날의 야간 집계를 Systems Manager Run Command로 인스턴스에서 실행한 뒤, 예측을 실행하고 주의
학습자 목록을 읽습니다. 매개변수는 `scripts/deployment/check-deployment.sh` 맨 위의 주석에 있습니다.
컷오프 날짜는 시드한 개설의 7일째부터 70일째 사이여야 합니다.

```bash
../../../scripts/deployment/check-deployment.sh --as-of-date <YYYY-MM-DD>   # 인스턴스에서 전체 흐름 확인
```

학습 이벤트 큐는 인스턴스의 루트 볼륨에 있으므로, 실행 층을 지우면 큐에서 기다리던 학습 이벤트가
사라집니다. 지우기 전에 [운영자 API](#운영자-api)에서 큐의 작업 수 네 개가 모두 0인지 확인합니다.
`terraform destroy`는 인스턴스를 멈춰 데이터베이스를 종료한 뒤 데이터 볼륨을 분리합니다.

```bash
curl http://127.0.0.1:3000/operator/ingestion                               # 큐가 비었는지 확인
terraform destroy -var image_tag=<tag> -var risk_model_version=<version>    # 실행 층 지우기
```

## 테스트와 CI

`scripts/check.sh`는 모든 검사를 정해진 순서로 실행하고, 실패한 검사가 나오면 그 자리에서 멈춥니다.
이 스크립트를 실행하려면 다음이 필요합니다.

- **Node.js**: `npm ci`를 마친 상태여야 합니다.
- **uv**: uv는 Python 3.14와 Python 패키지를 `ml/uv.lock`에 적힌 버전대로 설치합니다. 잠금 파일이
  `ml/pyproject.toml`과 맞지 않으면 uv가 멈춥니다.
- **실행 중인 Docker 엔진**: 다음 검사가 Docker를 씁니다.
  - 통합 테스트와 E2E 테스트: PostgreSQL, Redis, MongoDB를 컨테이너로 띄웁니다.
  - 컨테이너 이미지 빌드
  - 컨테이너 이미지 스캔, Terraform 검사, 링크 검사, 비밀 스캔: 버전을 고정한 컨테이너에서
    실행합니다.
- **네트워크 연결**: uv가 Python 패키지를 내려받고, Terraform 검증이 AWS provider를 내려받습니다.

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
| Python 서식 | `ruff format --check` | `ml` |
| Python 린트 | `ruff check` | `ml` |
| Python 타입 검사 | mypy (strict 모드) | `ml` |
| Python 테스트와 라인 커버리지 | pytest, pytest-cov | `ml`, 라인 커버리지가 80% 미만이면 실패 |
| Terraform 서식 | `terraform fmt` | `infra/` |
| Terraform 검증 | `terraform validate` | `infra/aws/`의 층마다, 상태 버킷에 연결하지 않고 |
| Terraform 린트 | TFLint (권장 Terraform 규칙) | `infra/` |
| 인프라 설정 스캔 | Trivy | `infra/`. 코드의 주석이 이유와 함께 예외로 표시한 것을 빼고, 지적이 하나라도 있으면 실패 |
| Markdown 린트 | markdownlint-cli2 | 저장소 안의 Markdown 파일 |
| 영어판과 한국어판 짝 | `scripts/check-doc-pairs.mjs` | `X.md`마다 `X.ko.md`가 있고, 상단 링크, 링크 언어, 제목, 코드 블록 수가 맞는지 |
| 내부 링크 검사 | lychee (오프라인) | 저장소 안 파일 사이의 링크, 제목으로 가는 링크 포함 |
| 비밀 스캔 | gitleaks | git이 커밋할 수 있는 파일과 git 기록 |

세 종류의 테스트는 모두 `services/api`에 있습니다. 단위 테스트는 테스트하는 코드 바로 옆의
`src/**/*.spec.ts`에 있고 데이터베이스가 필요 없습니다. 통합 테스트는 `test/*.integration-spec.ts`에
있으며, PostgreSQL에서 마이그레이션, 데이터베이스 제약, 시드 명령을 검사하고, PostgreSQL, Redis,
MongoDB에서 작업자와 야간 집계를 검사합니다. E2E 테스트는 `test/*.e2e-spec.ts`에 있으며,
Supertest로 API 전체에 HTTP 요청을 보냅니다. 통합 테스트와 E2E 테스트에서는 Testcontainers가
테스트 종류마다 PostgreSQL, Redis, MongoDB 컨테이너를 하나씩 띄우고, 테스트 파일마다 데이터베이스와
큐를 따로 씁니다. 커버리지 검사는 세 종류의 테스트를 한 번에 실행합니다. 그래서 어떤
줄이든 세 종류 가운데 하나의 테스트에서라도 실행되면, 그 줄은 테스트가 실행한 줄로 셉니다.
다음 명령은 커버리지 검사 없이 한 종류의 테스트만 실행합니다.

```bash
npm run test:unit --workspace services/api         # 단위 테스트
npm run test:integration --workspace services/api  # 통합 테스트
npm run test:e2e --workspace services/api          # E2E 테스트
```

Python 테스트는 `ml/tests`에 있습니다. 이 테스트는 OULAD가 배포하는 파일 형식대로 작은 합성 zip을
만들어 쓰므로 아무것도 내려받지 않고, 계약 테스트는 `contracts/risk-model/`의 파일을 읽습니다. 다음
명령은 커버리지 검사 없이 Python 테스트만 실행합니다.

```bash
uv run --directory ml pytest --no-cov
```

CI는 GitHub Actions 워크플로 `.github/workflows/ci.yml`로 실행합니다. 이 워크플로는 풀 리퀘스트가
열리거나 새 커밋을 받을 때와, `main` 브랜치에 푸시할 때마다 실행됩니다. 워크플로는 비밀 스캔을 위해
git 기록 전체를 받아 오고, `.nvmrc`대로 Node.js를 설치하고, `npm ci`를 실행하고,
`ml/pyproject.toml`이 정한 버전의 uv를 설치한 뒤 `bash scripts/check.sh`를 실행합니다. 그래서 PC와
CI는 같은 검사를 같은 순서로 실행합니다.

`main`에 푸시하면 검사가 통과한 뒤 두 번째 잡인 게시 잡이 실행됩니다. 게시 잡은 API 이미지를
빌드하고, 그 이미지에 같은 이미지 스캔을 실행한 뒤, 커밋 SHA 전체를 태그로 붙여 ECR에
올립니다([ADR 0009](docs/adr/0009-ci-image-publishing.ko.md)). 이 저장소의 포크처럼 GitHub 시크릿
`AWS_ECR_PUSH_ROLE_ARN`이 없으면, 게시 잡은 아무것도 올리지 않습니다.

## 측정

### 주의 학습자 쿼리

주의 학습자 API는 `risk_prediction` 테이블에서 목록을 만듭니다. 이 테이블은 예측 실행마다 등록
하나에 한 행씩 늘어나며, 목록에 맞는 인덱스가 없으면 쿼리가 테이블 전체를 읽습니다. 로컬
스택의 합성 예측 600만 행으로 [ADR 0027](docs/adr/0027-at-risk-learner-query-index.ko.md)의 인덱스
구성을 비교했습니다. 선택한 인덱스를 두면 쿼리는 요청한 개설의 가장 최근 예측 실행만 목록 순서로
읽습니다.

| 지표 | 인덱스 전 | 인덱스 후 |
| --- | ---: | ---: |
| 쿼리 실행 시간 중앙값 | 522.5 ms | 0.067 ms |
| API 응답 시간 중앙값 | 540.0 ms | 2.6 ms |

데이터, 방법, 재현 명령은 [주의 학습자 쿼리 측정](docs/measurements/at-risk-query.ko.md)에 있습니다.

### 학습 이벤트 적재

학습 이벤트 API는 이벤트를 큐에 넣고, 작업자 하나가 큐의 이벤트를 MongoDB에 저장합니다. 로컬
스택에서 k6로 `POST /learning-events`에 이벤트를 초당 1,000건과 3,000건으로 30초씩 보내며, 큐를
1초마다 기록했습니다.

| 부하 (이벤트) | API 응답 시간 p95 | 최대 대기 (건) | 저장 |
| --- | ---: | ---: | --- |
| 초당 1,000건 | 2.66 ms | 12 | 바로 저장 |
| 초당 3,000건 | 1.99 ms | 32,519 | 부하가 끝나고 약 14초 뒤 모두 저장 |

두 부하 모두 API는 모든 요청을 받았고, 실패한 이벤트는 없었습니다. 구성, 결과, 재현 명령은
[학습 이벤트 적재 부하 측정](docs/measurements/learning-event-ingestion.ko.md)에 있습니다.

## 운영

### 운영자 API

실행 중인 서비스의 상태를 조회하는 읽기 전용 엔드포인트이며, 인증은
없습니다([ADR 0030](docs/adr/0030-operator-api.ko.md)). API는 `127.0.0.1:3000`, 모델 서비스(compose
프로필 `model`)는 `127.0.0.1:3001`에서 요청을 받습니다. AWS에서는 [AWS 배포](#aws-배포)의 포트
포워딩으로 같은 포트에 접속합니다.

| 엔드포인트 | 응답 |
| --- | --- |
| `GET /operator/ingestion` (API) | `queue`: 학습 이벤트 큐의 `waiting`·`active`·`delayed`·`failed` 작업 수. `aggregationRuns`: 최근 야간 집계 7건, 시작 시각 역순. `activityDate`, `status`, `startedAt`, `finishedAt`, `eventsRead`, `rowsWritten`, `eventsSkipped` (실패한 실행은 건수 필드가 `null`). Redis 장애 시 `503 Service Unavailable` |
| `GET /operator/prediction-runs` (API) | `predictionRuns`: 최근 예측 실행, 종료 시각 역순. `courseRunId`, `asOfDate`, `modelVersion`, `learnerCount`, `newPredictionCount`, `finishedAt`. 쿼리 `limit`: 1~100 정수, 기본 20. 그 밖의 값은 `400 Bad Request` |
| `GET /operator/model` (모델 서비스) | `modelVersion`, `trainedAt`, `features`: 불러온 모델의 버전, 학습 시각, 모델 파일 순서의 특성 이름 |

자주 하는 확인은 다음과 같습니다.

| 확인할 일 | 보는 값 |
| --- | --- |
| 모델 교체·되돌리기 반영 | `/operator/model`의 `modelVersion`과 최근 예측 실행의 `modelVersion`이 같은지 |
| 실행 층 삭제 전 큐 비움 | `queue`의 네 값이 모두 0인지 (ADR 0028의 [결과](docs/adr/0028-data-volume.ko.md#결과) 절) |
| 야간 집계 실패 | `aggregationRuns`의 `status`가 `failed`인지 |

다음 명령은 로컬이나 포트 포워딩 중인 PC에서 세 엔드포인트를 호출합니다.

```bash
curl -s http://127.0.0.1:3000/operator/ingestion                  # 큐 작업 수와 최근 야간 집계
curl -s "http://127.0.0.1:3000/operator/prediction-runs?limit=5"  # 최근 예측 실행 5건
curl -s http://127.0.0.1:3001/operator/model                      # 불러온 모델의 버전과 특성
```

## 감사의 글

### 오픈 소스 소프트웨어

이 프로젝트는 다음 오픈 소스 소프트웨어 위에 만들어졌습니다. 각 프로젝트를 만들고 관리하는 분들께
감사드립니다.

- **서비스**: Ajv, ajv-formats, Anthropic TypeScript SDK, BullMQ, class-transformer,
  class-validator, Drizzle ORM, ioredis, MongoDB Node.js Driver, NestJS와 Express, Node.js,
  node-postgres, prom-client, RxJS, MongoDB® Community Server 9.0, PostgreSQL, Redis® Open Source
  8.12 (MongoDB와 Redis는 공식 컨테이너 이미지를 고치지 않고 씁니다)
- **위험 모델 학습**: Apache Arrow (PyArrow), NumPy, pandas, Python, python-dotenv,
  scikit-learn, uv
- **테스트와 검사**: Drizzle Kit, ESLint, gitleaks, jsonschema, lychee, markdownlint-cli2,
  mypy, pandas-stubs, Prettier, pytest, pytest-cov, Ruff, Supertest, Testcontainers, TFLint, Trivy,
  TypeScript, typescript-eslint, Vitest
- **컨테이너와 배포**: Docker Compose, GitHub Actions의 `astral-sh/setup-uv`,
  `aws-actions/amazon-ecr-login`, `aws-actions/configure-aws-credentials`, Terraform, Terraform AWS
  provider
- **측정**: k6 (PC에서 Docker 이미지로 실행)

### 데이터셋

위험 모델은 Jakub Kuzilek, Martin Hlosta, Zdenek Zdrahal이 만든 OULAD(Open University Learning
Analytics Dataset)로 학습합니다.

- **공개**: UCI Machine Learning Repository(<https://doi.org/10.24432/C5KK69>)에
  [Creative Commons 저작자표시 4.0 국제 라이선스](https://creativecommons.org/licenses/by/4.0/deed.ko)로
  공개되어 있습니다.
- **설명**: Kuzilek, J., Hlosta, M., Zdrahal, Z., "Open University Learning Analytics dataset",
  Scientific Data 4, 170171 (2017), <https://doi.org/10.1038/sdata.2017.171>

이 저장소에는 데이터셋이 들어 있지 않습니다. 대신 `ingest` 명령이 데이터셋을 내려받아 표를 CSV에서
Parquet로 바꾸고, `train` 명령이 그 표로 학습 특성을 계산합니다.

### 상표

- **Anthropic, Claude**: Anthropic, PBC의 상표입니다.
- **Amazon Web Services, AWS**: Amazon.com, Inc. 또는 그 계열사의 상표입니다.
- **k6**: Grafana Labs의 상표입니다.
- **MongoDB**: MongoDB, Inc.의 등록 상표입니다.
- **Python**: Python Software Foundation의 등록 상표입니다.
- **Redis**: Redis Ltd.의 등록 상표이며, 그에 관한 모든 권리는 Redis Ltd.에 있습니다.
- **Terraform**: HashiCorp의 상표입니다.

그 밖의 이름은 각 소유자의 상표입니다. 이 프로젝트는 이 README에 나오는 어떤 회사나 프로젝트와도
제휴 관계가 없으며, 그 회사나 프로젝트의 후원이나 보증을 받지 않습니다.

## 라이선스

이 프로젝트는 MIT 라이선스를 따릅니다. 라이선스 원문은 영어 [LICENSE](LICENSE)에 있습니다.
