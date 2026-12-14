# Learning Early Warning

[English](README.md) | 한국어

[![CI](https://github.com/akeunv/learning-early-warning/actions/workflows/ci.yml/badge.svg)](https://github.com/akeunv/learning-early-warning/actions/workflows/ci.yml)

Learning Early Warning은 온라인 강좌에서 도움이 필요할 수 있는 학습자를 튜터가 일찍 알아차리게 하는
백엔드 서비스입니다. 학습 이벤트를 저장해 밤마다 집계하고, 공개 데이터셋으로 학습한 모델로
학습자마다 위험 점수를 매기며, 주의 학습자 목록에 위험 이유와 LLM이 쓴 요약을 함께 보여 줍니다.
교육과 포트폴리오 목적의 개인 프로젝트이며, 서비스 안의 학습자와 활동은 합성 데이터입니다.

**기술 스택**: TypeScript, NestJS, BullMQ, Redis, MongoDB, PostgreSQL, Python, scikit-learn,
Anthropic API, Docker Compose, Terraform, AWS, GitHub Actions

- [학습 이벤트 적재 부하](#학습-이벤트-적재-부하): 이벤트를 초당 3,000건씩 30초 보낼 때 API 응답
  시간 p95 1.99 ms, 큐에 쌓인 이벤트는 부하가 끝나고 약 14초 뒤 모두 저장
- [주의 학습자 쿼리](#주의-학습자-쿼리): 복합 인덱스로 쿼리 시간 중앙값을 522.5 ms에서 0.1 ms
  미만으로 줄임
- [위험 모델 학습](#위험-모델-학습): 2014J 평가에서 ROC AUC 0.70인 로지스틱 회귀(logistic
  regression), 계약으로 검사한 모델 파일로 점수 계산
- [주간 요약](#주간-요약): 저장하기 전에 JSON Schema로 검사하는 LLM 요약
- [AWS 배포](#aws-배포): 세 층으로 나눈 Terraform, 들어오는 포트가 없는 인스턴스
- [테스트와 CI](#테스트와-ci): 단위·통합·E2E 테스트와 라인 커버리지 95%(80% 미만이면 실패), PC와
  CI가 똑같이 실행하는 검사 스크립트 하나

## 데모

아래 녹화는 로컬 docker compose 스택에서 학습 이벤트 적재부터 튜터 목록까지 서비스를 실행하는 과정을
보여 줍니다. 입력은 개설(course run) C105 2026J의 합성 학습 이벤트 2주치입니다. 화면의 위 창에서는
명령을 실행하고, 아래 창에는 작업자 프로세스의 로그가 나옵니다. 위 창의 주석 `# 1.`부터 `# 5.`까지는
아래 목록의 단계 번호입니다. 작업자가 주간 요약을 쓰는 약 70초의 대기는 잘라 냈습니다.

![터미널 녹화: 클라이언트가 학습 이벤트를 보내고, 날마다 집계한 뒤 예측을 실행하면 작업자가 주간 요약을 쓰고, 튜터 목록과 운영자 API에 결과가 나옵니다](docs/demo/end-to-end.gif)

1. **학습 이벤트 적재**: 클라이언트가 2026-11-05부터 2026-11-18까지의 이벤트 5,309건을 한 번에 최대
   100건씩, 요청 54번으로 `POST /learning-events`에 보냅니다. API는 이벤트를 큐에 넣고, 작업자가
   큐의 이벤트를 MongoDB에 저장합니다([ADR 0011](docs/adr/0011-learning-event-queue.ko.md)). 이어서
   운영자 API로 큐에 남은 작업이 없는 것을 확인합니다.
2. **야간 집계**: 야간 집계 명령을 날짜마다 실행해 14일의 활동을 `daily_activity`에
   기록합니다([ADR 0015](docs/adr/0015-nightly-aggregation.ko.md)).
3. **예측과 주간 요약**: 모델 서비스가 컷오프 날짜 2026-11-19(개설 49일째)로 이 개설의 예측을
   실행하고 주간 요약 작업을 큐에 넣습니다. 이어서 작업자가 요약을 씁니다. 요약을 쓰는 방식은
   [주간 요약](#주간-요약)에 있습니다.
4. **튜터 목록**: 튜터의 주의 학습자 목록에서 처음 두 학습자의 위험 점수, 위험 이유, 주간 요약을
   보여 줍니다.
5. **운영자 API**: 방금 끝난 예측 실행을 운영자 API로 확인합니다. 운영자 API의 엔드포인트는
   [운영자 API](#운영자-api)에 있습니다.

## 구성도

이 서비스는 docker compose 스택 하나로 실행됩니다. API, 작업자, 모델 서비스는 한 컨테이너 이미지로
띄운 컨테이너이고, 학습 명령은 스택 밖의 PC에서 실행됩니다. 아래 구성도는 학습 이벤트에서 튜터
목록까지 데이터의 흐름을 보여 줍니다.

```mermaid
flowchart LR
  client["Client"] -->|learning events| api
  tutor["Tutor"] -->|at-risk learner list| api
  subgraph stack["docker compose stack"]
    api["API"]
    redis[("Redis<br/>BullMQ queues")]
    worker["Worker"]
    mongodb[("MongoDB<br/>learning events")]
    postgres[("PostgreSQL")]
    model["Model service"]
  end
  api -->|one job per event| redis
  redis -->|jobs| worker
  worker -->|stores events,<br/>reads them each night| mongodb
  worker -->|daily_activity,<br/>weekly_summary| postgres
  model -->|reads daily_activity,<br/>writes risk_prediction| postgres
  model -->|weekly summary job| redis
  worker -->|summary request| llm["LLM provider<br/>Anthropic API"]
  api -->|domain data, predictions<br/>and summaries| postgres
  training["Training command<br/>on a PC"] -->|model file| store["Object store<br/>e.g. local folder"]
  store -->|loaded at start-up| model
```

## 컴포넌트

### API

API는 NestJS 애플리케이션입니다. 학습자용 엔드포인트, 튜터의 주의 학습자 목록, 운영자 API를
제공하고, 학습 이벤트를 받습니다. 강좌, 학습자, 등록, 제출은 Drizzle ORM으로 PostgreSQL에 두며,
API가 시작하기 전에 별도 명령이 스키마 마이그레이션을
적용합니다([ADR 0002](docs/adr/0002-data-access-library.ko.md),
[ADR 0003](docs/adr/0003-schema-migrations.ko.md)). 모든 에러는 RFC 9457 Problem Details 응답으로
돌아옵니다([ADR 0005](docs/adr/0005-api-error-responses.ko.md)). 엔드포인트와 설정은
[`services/api/README.ko.md`](services/api/README.ko.md)에 있습니다.

### 학습 이벤트 적재

클라이언트는 요청 하나에 학습 이벤트를 최대 100건 보냅니다. API는 각 이벤트를 JSON Schema 파일인
학습 이벤트 계약으로 검사하고([ADR 0014](docs/adr/0014-learning-event-contract.ko.md)), 이벤트마다
작업 하나를 Redis의 BullMQ 큐에 넣은 뒤 `202 Accepted`로
답합니다([ADR 0011](docs/adr/0011-learning-event-queue.ko.md)). 작업자는 별도
프로세스로([ADR 0016](docs/adr/0016-worker-process.ko.md)) 이벤트를 MongoDB에 저장하며, 이벤트 ID가
같은 이벤트는 여러 번 보내도 한 번만
저장됩니다([ADR 0012](docs/adr/0012-learning-event-idempotency.ko.md)). MongoDB가 실패하면 작업자는
간격을 늘려 가며 이벤트를 최대 다섯 번 시도하고, 모든 시도가 실패한 이벤트는 명령으로 되돌릴 때까지
큐의 실패 집합에 남습니다([ADR 0013](docs/adr/0013-learning-event-retries.ko.md)).

### 야간 집계

작업자는 매일 밤 02:00 UTC에 UTC 기준 전날의 학습 이벤트를 학습자와 자료별로 세어 PostgreSQL 테이블
`daily_activity`에 기록합니다. 그날의 행은 트랜잭션 하나로 모두 바꾸므로 같은 날을 다시 집계해도
결과가 같습니다([ADR 0015](docs/adr/0015-nightly-aggregation.ko.md)). 실행마다 읽은 이벤트와 쓴 행의
수를 `aggregation_run`에 남기고, 운영자 API가 이 기록을 보여 줍니다. 모델 서비스는
`daily_activity`로 특성을 계산합니다.

### 위험 모델 학습

위험 모델은 학습자마다 0에서 1 사이의 위험 점수를 냅니다. 점수가 높을수록 그 학습자가 개설에서
철회하거나 낙제할 가능성이 큽니다. 학습 명령은 `ml/`의 Python 프로그램 `early-warning-ml`입니다.

```bash
uv run --directory ml early-warning-ml ingest --source oulad
uv run --directory ml early-warning-ml train --model-version 2026-12-10.1
```

`ingest`는 Open University의 공개 데이터셋 OULAD를 내려받아 표마다 Parquet 파일로
바꿉니다([ADR 0018](docs/adr/0018-oulad-ingestion.ko.md)). `train`은 주간 스냅샷마다 만든 학습자별
표본으로 scikit-learn의 로지스틱 회귀를 학습합니다. 학습에는 2013년 2월부터 2014년 2월까지 시작한
개설(2013B, 2013J, 2014B)을, 평가에는 2014년 10월에 시작한 개설(2014J)을
씁니다([ADR 0019](docs/adr/0019-risk-model-training.ko.md)). 2026-12-10 실행에서 평가 ROC AUC는
0.70이었습니다.

학습 명령은 모델 파일 `model.json`과 평가 결과 `metrics.json`을 객체 저장소(예: 로컬 폴더)의
`models/risk/<모델 버전>/`에 저장합니다. 기본값은 저장소 루트의 `data` 폴더이고,
`OBJECT_STORAGE_DIR`로 바꿀 수 있습니다. 모델 파일의 형식은 학습 명령과, 이 파일로 점수를 계산하는
프로그램 사이의 계약이며, JSON Schema와 예시 파일이 `contracts/risk-model/`에
있습니다([ADR 0020](docs/adr/0020-risk-model-contract.ko.md)).

### 모델 서비스

모델 서비스는 학습한 모델 파일로 위험 점수를 계산해 PostgreSQL에 기록하는 별도
프로세스입니다([ADR 0021](docs/adr/0021-model-service-process.ko.md)). 시작할 때 설정
`RISK_MODEL_VERSION`이 가리키는 모델 파일을 계약으로 검사하고, 맞지 않으면 멈춥니다. 모델을
되돌리려면 이전 모델 버전으로 서비스를 다시 시작하고, 같은 컷오프 날짜로 예측을 다시
실행합니다([ADR 0024](docs/adr/0024-model-loading-and-rollback.ko.md)).

예측 실행 한 번은 개설 하나에 대해, 7일째부터 70일째 사이의 컷오프 날짜 하나를 기준으로 위험 점수를
계산합니다([ADR 0022](docs/adr/0022-prediction-runs.ko.md)). 서비스는 `daily_activity`에서 학습 때와
같은 특성 다섯 개를 SQL 쿼리 하나로 계산해, 학습자마다 위험 점수와 위험 이유를 `risk_prediction`에
기록합니다. 위험 이유에는 점수를 높인 특성이 영향력이 큰 순서로 두 개까지 담기며, 해당 특성이 없으면
비워 둡니다([ADR 0023](docs/adr/0023-risk-predictions-and-reasons.ko.md)). 서비스는 실행과 예측의
수를 `GET /metrics`에서 Prometheus 텍스트 형식으로
제공합니다([ADR 0025](docs/adr/0025-model-service-metrics.ko.md)).

튜터의 주의 학습자 목록은 API가 가장 최근 예측 실행의 기록을 읽어 제공하므로, API에는 모델 파일이
필요 없습니다([ADR 0026](docs/adr/0026-at-risk-learner-api.ko.md)).

### 주간 요약

튜터 목록의 학습자에게는 LLM이 쓴 한두 문장의 요약이 함께 나옵니다. LLM은 위험 예측 하나에 기록된
값을 보고 쓰며, 튜터는 이 문장으로 위험 점수의 이유를 읽습니다.

- **예측과 분리**: 요약은 예측 실행이 성공한 뒤 작업자가 큐의 작업으로 따로 쓰므로, LLM 제공자가
  느리거나 응답하지 않아도 예측과 튜터 목록은 영향을 받지
  않습니다([ADR 0032](docs/adr/0032-weekly-summary-job.ko.md)).
- **재시도와 비용 상한**: 짧은 장애만 다시 시도하고, 다시 실행할 때 이미 요약이 있는 예측은
  건너뛰며, 실행마다 요약 수에 상한(기본 50)이 있습니다.
- **교체 가능한 제공자**: Anthropic Messages API를 호출하는 구현은 인터페이스
  `WeeklySummaryWriter`로 분리되어 있고, 기본 모델은 Claude Haiku
  5.5입니다([ADR 0031](docs/adr/0031-weekly-summary-writer.ko.md)).
- **개인정보 최소화**: 요청에는 학습자 ID나 이름 없이 특성 값, 위험 점수, 위험 이유만 담깁니다.
- **출력 검증과 추적**: 버전을 매긴 요약 계약의 출력 스키마를 통과한 응답만 모델 이름, 계약 버전과
  함께 저장됩니다([ADR 0033](docs/adr/0033-weekly-summary-contract.ko.md),
  [ADR 0034](docs/adr/0034-weekly-summary-storage.ko.md)).

2026-12-13 로컬 스택에서 합성 데이터로 실행했을 때, 요약 50개를 약 72초에 만들었고 토큰은 입력
48,750개, 출력 4,138개였습니다.

API 키 `ANTHROPIC_API_KEY`는 로컬 `.env`에만 둡니다. AWS 실행 층에는 키를 전달하지 않으므로, AWS
배포에서는 주간 요약이 꺼진 채로 실행됩니다.

## 설계 결정

설계 결정은 `docs/adr/`에 아키텍처 결정 기록(ADR)으로 남깁니다.

### 저장소와 API

- [ADR 0001: 저장소 구조와 도구](docs/adr/0001-repository-layout-and-toolchain.ko.md)
- [ADR 0002: API의 PostgreSQL 접근 라이브러리 - Drizzle ORM](docs/adr/0002-data-access-library.ko.md)
- [ADR 0003: PostgreSQL 스키마 마이그레이션 - API 시작 전에 별도 명령으로 실행](docs/adr/0003-schema-migrations.ko.md)
- [ADR 0004: PostgreSQL 기본 키와 인덱스 - UUIDv7 키와 외래 키 인덱스](docs/adr/0004-primary-keys-and-indexes.ko.md)
- [ADR 0005: API 에러 응답 - RFC 9457 Problem Details](docs/adr/0005-api-error-responses.ko.md)

### 학습 이벤트 적재와 집계

- [ADR 0011: 학습 이벤트 적재 - API와 MongoDB 사이의 BullMQ 큐](docs/adr/0011-learning-event-queue.ko.md)
- [ADR 0012: 학습 이벤트 적재 - 클라이언트의 이벤트 ID로 멱등 처리](docs/adr/0012-learning-event-idempotency.ko.md)
- [ADR 0013: 학습 이벤트 적재 - 간격을 늘리며 다섯 번 시도한 뒤 실패 집합으로](docs/adr/0013-learning-event-retries.ko.md)
- [ADR 0014: 학습 이벤트 계약 - Ajv로 검사하는 JSON Schema 파일](docs/adr/0014-learning-event-contract.ko.md)
- [ADR 0015: 야간 집계 - UTC 하루를 다시 계산해 트랜잭션 하나로 바꿈](docs/adr/0015-nightly-aggregation.ko.md)
- [ADR 0016: 작업자 프로세스 - API 이미지를 별도 프로세스로 실행](docs/adr/0016-worker-process.ko.md)

### 위험 모델과 예측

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

### 주간 요약 작성과 저장

- [ADR 0031: 요약 작성기 - Anthropic SDK 호출을 인터페이스로 분리](docs/adr/0031-weekly-summary-writer.ko.md)
- [ADR 0032: 주간 요약 작업 - 예측 실행마다 큐에 넣은 작업 하나를 작업자가 실행](docs/adr/0032-weekly-summary-job.ko.md)
- [ADR 0033: 요약 계약 - 프롬프트와 형식은 파일로, 응답은 저장 전에 검사](docs/adr/0033-weekly-summary-contract.ko.md)
- [ADR 0034: 주간 요약 저장 - 위험 예측별 테이블에 두고 튜터 목록에 표시](docs/adr/0034-weekly-summary-storage.ko.md)

### 컨테이너 이미지, CI와 배포

- [ADR 0006: API 컨테이너 이미지 - 권한 없이 실행하는 Debian slim 기반 최소 이미지](docs/adr/0006-api-container-image.ko.md)
- [ADR 0007: API 컨테이너 이미지 스캔 - 병합 전에 내보낸 이미지를 Trivy로 스캔](docs/adr/0007-api-image-scan.ko.md)
- [ADR 0008: Terraform 상태 - 기반 층이 만드는 S3 버킷, 로컬 상태에서 시작](docs/adr/0008-terraform-state-storage.ko.md)
- [ADR 0009: CI 이미지 게시 - main 브랜치만 신뢰하는 GitHub OIDC 역할](docs/adr/0009-ci-image-publishing.ko.md)
- [ADR 0010: 실행 층 - 기본 VPC의 EC2 인스턴스 한 대, Session Manager로만 접속](docs/adr/0010-runtime-host-and-access.ko.md)
- [ADR 0028: 데이터 층 - 실행 층을 삭제해도 유지되는 EBS 볼륨](docs/adr/0028-data-volume.ko.md)
- [ADR 0029: 실행 층 - 사용자 데이터로 전달하는 모델 파일](docs/adr/0029-model-file-delivery.ko.md)
- [ADR 0030: 운영자 API - 읽기 전용 상태 엔드포인트](docs/adr/0030-operator-api.ko.md)

## 빌드와 실행

docker compose 스택을 실행하려면 Docker와 Docker Compose v2가 필요합니다. 스택은 PostgreSQL, Redis,
MongoDB를 시작하고, 한 번 실행하고 끝나는 `migrate` 서비스로 데이터베이스 마이그레이션을 적용한 뒤
API와 작업자를 시작합니다. 저장소 루트에서 다음 명령을 차례로 실행해 스택을 시작하고 합성 데이터를
넣습니다. 첫 명령으로 `.env.example`을 `.env`로 복사한 뒤, 다음 명령 전에 `.env`의
`POSTGRES_PASSWORD`, `REDIS_PASSWORD`, `MONGODB_PASSWORD`에 비밀번호를 적습니다. git은 `.env`를
무시합니다.

```bash
cp .env.example .env                                   # .env.example을 .env로 복사
docker compose up --build --detach --wait              # API 이미지를 빌드하고 스택 시작
docker compose run --rm migrate node dist/cli/seed.js  # 합성 강좌와 학습자 추가
```

다음 명령으로 스택이 요청에 답하는지 확인합니다. 스택의 API는 `127.0.0.1:3000`에서 요청을 받습니다.
첫 명령은 API가 PostgreSQL과 Redis에 연결되어 있으면 상태 200을 돌려주고, 두 번째 명령은 시드 명령이
만든 합성 개설 목록을 돌려줍니다.

```bash
curl -i http://127.0.0.1:3000/health/ready  # API와 PostgreSQL, Redis 연결 확인
curl http://127.0.0.1:3000/course-runs      # 합성 개설 목록 보기
```

모델 서비스를 함께 띄우는 방법, PC에서 API를 실행하는 방법, 프로세스마다의 설정, 시드 옵션,
엔드포인트(튜터 목록의 필드 포함)는 [`services/api/README.ko.md`](services/api/README.ko.md)에
있습니다.

## AWS 배포

`infra/aws/`의 Terraform 코드는 docker compose 스택을 AWS에 세 층으로 나눠 배포합니다. Terraform
상태 버킷, ECR, CI용 IAM 역할, 비용 예산을 담은 기반 층과 EBS 볼륨 하나인 데이터 층은 계속 두고, EC2
인스턴스 한 대인 실행 층은 시험하거나 시연할 때만 만듭니다. 실행 층은 들어오는 포트를 열지 않으므로
Session Manager로 접속합니다. 배포한 뒤에는 PC에서 배포 확인 스크립트를 실행해, 학습 이벤트부터 튜터
목록까지 서비스가 동작하는지 확인합니다.

실행 층은 시간당 약 0.12 USD이고, 지운 뒤에는 데이터 볼륨(월 0.96 USD)과 기반 층의 저장 비용만
남습니다. 층마다 만드는 리소스, 배포부터 지우기까지의 명령, 배포가 동작하는지 확인하는 방법은
[AWS 배포 안내](infra/aws/README.ko.md)에 있습니다.

## 테스트와 CI

`scripts/check.sh`는 모든 검사를 정해진 순서로 실행하고, 실패한 검사가 나오면 그 자리에서
멈춥니다([ADR 0001](docs/adr/0001-repository-layout-and-toolchain.ko.md)). 이 스크립트를 실행하려면
다음이 필요합니다.

- **Node.js**: `npm ci`로 의존성을 설치합니다.
- **uv**: uv는 Python 3.14와 Python 패키지를 `ml/uv.lock`에 적힌 버전대로 설치합니다. 잠금 파일이
  `ml/pyproject.toml`과 맞지 않으면 uv가 멈춥니다.
- **실행 중인 Docker 엔진**: 다음 검사에 필요합니다.
  - 통합 테스트와 E2E 테스트: PostgreSQL, Redis, MongoDB를 컨테이너로 띄웁니다.
  - 컨테이너 이미지 빌드
  - 컨테이너 이미지 스캔, Terraform 검사, 링크 검사, 비밀 스캔: 버전을 고정한 컨테이너에서
    실행합니다.
- **네트워크 연결**: uv는 Python 패키지를, Terraform 검증은 AWS provider를 내려받습니다.

```bash
bash scripts/check.sh
```

검사는 다음 순서로 실행됩니다.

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

단위 테스트는 코드 옆의 `services/api/src/**/*.spec.ts`에, 통합 테스트와 E2E 테스트는
`services/api/test/`에 있습니다. 커버리지는 세 종류의 테스트를 한 번에 실행해 측정합니다. 다음
명령은 커버리지 검사 없이 한 종류의 테스트만 실행합니다.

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
`ml/pyproject.toml`이 정한 버전의 uv를 설치한 뒤 `bash scripts/check.sh`를 실행합니다.

`main`에 푸시하면 검사 잡이 통과한 뒤 게시 잡이 실행됩니다. 게시 잡은 API 이미지를 빌드하고, 그
이미지에 같은 이미지 스캔을 실행한 뒤, 전체 커밋 SHA를 태그로 달아 ECR에
올립니다([ADR 0009](docs/adr/0009-ci-image-publishing.ko.md)). GitHub 시크릿
`AWS_ECR_PUSH_ROLE_ARN`이 없는 저장소(예: 포크)에서는 게시 잡이 이미지를 올리지 않습니다.

## 측정

### 주의 학습자 쿼리

주의 학습자 API는 `risk_prediction` 테이블에서 목록을 만듭니다. 이 테이블은 예측 실행마다 등록
하나에 한 행씩 늘어나며, 목록에 맞는 인덱스가 없으면 쿼리가 테이블 전체를 읽습니다. 로컬 스택의 합성
예측 600만 행으로 [ADR 0027](docs/adr/0027-at-risk-learner-query-index.ko.md)의 인덱스 구성을
비교했습니다. 선택한 인덱스를 두면 쿼리는 요청한 개설의 가장 최근 예측 실행만 목록 순서로 읽습니다.

| 지표 | 인덱스 전 | 인덱스 후 |
| --- | ---: | ---: |
| 쿼리 실행 시간 중앙값 | 522.5 ms | 0.067 ms |
| API 응답 시간 중앙값 | 540.0 ms | 2.6 ms |

데이터, 방법, 재현 명령은 [주의 학습자 쿼리 측정](docs/measurements/at-risk-query.ko.md)에 있습니다.

### 학습 이벤트 적재 부하

로컬 스택에서 작업자 하나를 두고, k6로 `POST /learning-events`에 이벤트를 초당 1,000건과 3,000건으로
30초씩 보내며 큐의 작업 수를 1초마다 기록했습니다.

| 부하 (이벤트) | API 응답 시간 p95 | 최대 대기 (건) | 저장 |
| --- | ---: | ---: | --- |
| 초당 1,000건 | 2.66 ms | 12 | 바로 저장 |
| 초당 3,000건 | 1.99 ms | 32,519 | 부하가 끝나고 약 14초 뒤 모두 저장 |

두 부하 모두 API는 모든 요청을 받았고, 실패한 이벤트는 없었습니다. 구성, 결과, 재현 명령은
[학습 이벤트 적재 부하 측정](docs/measurements/learning-event-ingestion.ko.md)에 있습니다.

## 운영

### 운영자 API

운영자 API는 실행 중인 서비스의 상태를 조회하는 읽기 전용 엔드포인트이며, 인증은
없습니다([ADR 0030](docs/adr/0030-operator-api.ko.md)). API는 `127.0.0.1:3000`, 모델 서비스는
compose 프로필 `model`로 띄우며 `127.0.0.1:3001`에서 요청을 받습니다. AWS에 배포한 서비스에서는
[Session Manager 포트 포워딩](infra/aws/README.ko.md#접속과-확인)을 열어 두면 아래 명령을 그대로 쓸
수 있습니다.

| 엔드포인트 | 응답 |
| --- | --- |
| `GET /operator/ingestion` (API) | `queue`: 학습 이벤트 큐의 `waiting`·`active`·`delayed`·`failed` 작업 수. `aggregationRuns`: 최근 야간 집계 7건, 시작 시각 역순. `activityDate`, `status`, `startedAt`, `finishedAt`, `eventsRead`, `rowsWritten`, `eventsSkipped` (실패한 실행은 건수 필드가 `null`). Redis 장애 시 `503 Service Unavailable` |
| `GET /operator/prediction-runs` (API) | `predictionRuns`: 최근 예측 실행, 종료 시각 역순. `courseRunId`, `asOfDate`, `modelVersion`, `learnerCount`, `newPredictionCount`, `finishedAt`. 쿼리 `limit`: 1~100 정수, 기본 20. 그 밖의 값은 `400 Bad Request` |
| `GET /operator/model` (모델 서비스) | `modelVersion`, `trainedAt`, `features`: 불러온 모델의 버전, 학습 시각, 모델 파일 순서의 특성 이름 |

API를 이용하여 자주 확인하는 사항은 다음과 같습니다.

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
  node-postgres, prom-client, RxJS
- **데이터베이스와 큐 서버**: MongoDB® Community Server 9.0, PostgreSQL, Redis® Open Source 8.12
  (MongoDB와 Redis는 공식 컨테이너 이미지를 고치지 않고 씁니다)
- **위험 모델 학습**: Apache Arrow (PyArrow), NumPy, pandas, Python, python-dotenv, scikit-learn, uv
- **테스트와 검사**: Drizzle Kit, ESLint, gitleaks, jsonschema, lychee, markdownlint-cli2, mypy,
  pandas-stubs, Prettier, pytest, pytest-cov, Ruff, Supertest, Testcontainers, TFLint, Trivy,
  TypeScript, typescript-eslint, Vitest
- **컨테이너와 배포**: Docker Compose, GitHub Actions의 `astral-sh/setup-uv`,
  `aws-actions/amazon-ecr-login`, `aws-actions/configure-aws-credentials`, Terraform, Terraform AWS
  provider
- **측정**: k6 (PC에서 Docker 이미지로 실행)

### 데이터셋

위험 모델은 Jakub Kuzilek, Martin Hlosta, Zdenek Zdrahal이 만든 Open University의 공개 데이터셋
OULAD로 학습합니다.

- **공개**: UCI Machine Learning Repository(<https://doi.org/10.24432/C5KK69>)에
  [Creative Commons 저작자표시 4.0 국제 라이선스](https://creativecommons.org/licenses/by/4.0/deed.ko)로
  공개되어 있습니다.
- **설명**: Kuzilek, J., Hlosta, M., Zdrahal, Z., "Open University Learning Analytics dataset",
  Scientific Data 4, 170171 (2017), <https://doi.org/10.1038/sdata.2017.171>

이 저장소에는 데이터셋이 들어 있지 않습니다. 데이터셋은 `ingest` 명령으로
내려받습니다([위험 모델 학습](#위험-모델-학습)). `ingest` 명령은 표를 CSV에서 Parquet로 바꾸고,
`train` 명령은 그 표로 학습 특성을 계산합니다.

### 상표

- **Amazon Web Services, AWS**: Amazon.com, Inc. 또는 그 계열사의 상표입니다.
- **Anthropic, Claude**: Anthropic, PBC의 상표입니다.
- **Apache Arrow, Arrow, Apache**: The Apache Software Foundation의 상표입니다.
- **Docker**: 미국과 그 밖의 국가에서 Docker, Inc.의 상표 또는 등록 상표입니다.
- **ESLint, Node.js**: OpenJS Foundation의 등록 상표입니다.
- **GitHub**: 미국과 그 밖의 국가에 등록된 GitHub, Inc.의 상표입니다.
- **k6**: Grafana Labs의 상표입니다.
- **MongoDB**: MongoDB, Inc.의 등록 상표입니다.
- **NumPy, pandas, scikit-learn**: NumFOCUS의 상표입니다.
- **PostgreSQL**: PostgreSQL Community Association of Canada의 상표 또는 등록 상표입니다.
- **Prometheus**: The Linux Foundation의 등록 상표입니다.
- **Python**: Python Software Foundation의 등록 상표입니다.
- **Redis**: Redis Ltd.의 등록 상표이며, 그에 관한 모든 권리는 Redis Ltd.에 있습니다.
- **Terraform**: HashiCorp의 상표입니다.

그 밖의 이름은 각 소유자의 상표입니다. 이 프로젝트는 이 README에 나오는 어떤 회사나 프로젝트와도
제휴 관계가 없으며, 그 회사나 프로젝트의 후원이나 보증을 받지 않습니다.

## 라이선스

이 프로젝트는 MIT 라이선스를 따릅니다. 라이선스 원문은 영어 [LICENSE](LICENSE)에 있습니다.
