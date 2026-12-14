# API, 작업자, 모델 서비스

[English](README.md) | 한국어

API를 PC에서 실행하거나, 엔드포인트를 호출하거나, 코드를 고치려는 엔지니어는 이 문서를 보면 됩니다.
`services/api`의 코드로 빌드한 이미지 하나로 API(`src/main.ts`), 작업자(`src/worker.ts`), 모델
서비스(`src/model-service.ts`) 컨테이너와, 마이그레이션을 적용하고 끝나는 `migrate` 컨테이너를
띄웁니다. docker compose 스택 전체를 시작하는 법은 루트 README의
[빌드와 실행](../../README.ko.md#빌드와-실행)에, 설계의 이유는 각 절이 링크하는 ADR에 있습니다.

## 실행

### PC에서 API 실행

개발할 때는 스택을 띄워 둔 채 API를 PC에서 실행해 스택의 PostgreSQL과 Redis에 연결할 수 있습니다.
필요한 도구는 `.nvmrc`에 적힌 Node.js 26과 Docker Compose v2이고, 이 문서의 명령은 모두 저장소
루트에서 실행합니다. 두 번째 명령이 만든 `services/api/.env`에서 `DATABASE_URL`, `REDIS_URL`의
비밀번호 `change-me`를 루트 `.env`의 `POSTGRES_PASSWORD`, `REDIS_PASSWORD` 값으로 바꾼 뒤 마지막
명령을 실행합니다.

```bash
npm ci                                          # 잠금 파일대로 모든 workspace의 의존성 설치
cp services/api/.env.example services/api/.env  # 설정 예시를 services/api/.env로 복사
docker compose stop api                         # 3000번 포트를 비우려고 스택의 API 컨테이너 멈추기
npm run start:dev --workspace services/api      # API 시작, src의 코드가 바뀌면 다시 빌드하고 다시 시작
```

API가 뜨면 `curl -i http://127.0.0.1:3000/health/ready`가 200을 돌려줍니다. 사용이 끝나면 PC의
API를 Ctrl+C로 멈추고 `docker compose start api`로 스택의 API 컨테이너를 다시 시작합니다. 컨테이너가
뜨면 같은 `curl`이 다시 200을 돌려줍니다.

### 모델 서비스

모델 서비스를 docker compose 프로필 `model`로 시작하려면 루트 `.env`의 `RISK_MODEL_VERSION`에
`2026-12-10.1` 같은 모델 버전을 적고, 학습한 모델을 저장소 루트의
`data/models/risk/<모델 버전>/model.json`에 두어야 합니다(루트 README의
[위험 모델 학습](../../README.ko.md#위험-모델-학습) 참고). 다음 예시는 시드 데이터의 개설(course
run) C101 2026J를 쓰며, 스택은 시드 데이터를 자동으로 넣지 않으므로
`docker compose run --rm migrate node dist/cli/seed.js`로 먼저 넣어 둡니다. 예측에는 컷오프
날짜(as-of date) 전날의 집계가 필요하므로, 학습 이벤트가 없는 시드 데이터에서는 두 번째 명령으로
그날을 활동 없이 집계합니다. 컷오프 날짜 2026-11-12는 2026-10-01에 시작한 C101 2026J의
42일째로, 모델 서비스가 예측하는 범위(7일째부터 70일째까지,
[ADR 0022](../../docs/adr/0022-prediction-runs.ko.md)) 안에 듭니다.

```bash
docker compose --profile model up --build --detach --wait model          # 모델 서비스 시작
docker compose exec worker node dist/cli/aggregate.js --date 2026-11-11  # 컷오프 날짜 전날을 집계
curl -s http://127.0.0.1:3000/course-runs                                # C101 2026J의 `id` 확인
curl -X POST http://127.0.0.1:3001/prediction-runs \
  -H 'content-type: application/json' \
  -d '{"courseRunId": "<C101 2026J의 ID>", "asOfDate": "2026-11-12"}'    # C101 2026J의 42일째를 예측
```

첫 명령은 모델 서비스가 헬스 체크를 통과할 때까지 기다리며, 모델 서비스의 주소는
`127.0.0.1:3001`입니다. 두 번째 명령은 [작업자 명령](#작업자-명령)과 같은 `Aggregated` 줄을
출력하며, 시드 데이터만 있으면 `<n>`은 모두 0입니다. 마지막 명령은 예측 실행 하나를 만들며 응답은
[모델 서비스 엔드포인트](#모델-서비스-엔드포인트)에 있습니다. 스택에서 `OBJECT_STORAGE_DIR`는
`/data`이고, 저장소의 `data/models` 폴더가 `/data/models`에 읽기 전용으로 연결됩니다.

### 작업자 명령

다음 명령은 스택의 작업자 컨테이너에서 실행하며, `dist/cli/`의 명령과 작업자는 메시지를 담은 JSON
줄을 출력합니다. 작업자가 하는 일은 루트 README의
[학습 이벤트 적재](../../README.ko.md#학습-이벤트-적재), [야간 집계](../../README.ko.md#야간-집계),
[주간 요약](../../README.ko.md#주간-요약)에 있습니다.

```bash
docker compose exec worker node dist/cli/retry-failed-events.js              # 실패한 이벤트를 큐로 되돌리기
# Moved <n> failed learning events back to the queue.

docker compose exec worker node dist/cli/aggregate.js --date 2026-03-01      # UTC 2026-03-01 하루를 다시 집계
# Aggregated <날짜>: <n> events read, <n> rows written, <n> events skipped.

docker compose exec worker node dist/cli/summarize.js --prediction-run <ID>  # 예측 실행 하나의 주간 요약 작업을 다시 넣기
# Added the weekly summary job of prediction run <ID>. (이미 큐에 있으면 The weekly summary job of prediction run <ID> is still in the queue.)
```

작업자는 루트 `.env`에 `ANTHROPIC_API_KEY`가 있어야 주간 요약을 씁니다. 키가 없으면 주간 요약 작업을
큐에 둔 채 시작하며 `Worker started; weekly summaries are off without ANTHROPIC_API_KEY.`를
남깁니다. 키를 적은 뒤 `docker compose up --detach worker`로 컨테이너를 다시 만들면 작업자는
작업마다 `Prediction run <ID>: <n> written, <n> already written, <n> refused, <n> malformed.` 줄을
`docker compose logs worker`에 남기며, 이 `<ID>`가 세 번째 명령에 주는 실행 기록(prediction run
record) ID입니다. 요약 하나마다 유료 API를 한 번 호출하며, 다시 넣은 작업은 아직 없는 요약만 씁니다.

### 시드 데이터

시드 명령은 강좌, 학습자, 등록, 제출 기록을 합성해 넣습니다. 학습자 수는 `--learners`(기본값 2,000),
난수 시드는 `--seed`(기본값 1)로 정하며, 난수 시드가 같으면 늘 같은 행을 만듭니다. 학습자가 이미
있으면 데이터베이스를 그대로 두며, `--reset`을 주면 도메인 테이블과 함께 집계(`daily_activity`,
`aggregation_run`), 예측(`prediction_run`, `risk_prediction`), 주간 요약(`weekly_summary`)의
테이블도 먼저 비웁니다.

```bash
docker compose run --rm migrate node dist/cli/seed.js --reset --learners 5000 --seed 7  # 데이터를 비우고 난수 시드 7로 학습자 5,000명 만들기
# Inserted <n> learners, <n> enrollments and <n> submissions.
# --reset 없이 학습자가 이미 있으면: Skipped: the database already has learners. Use --reset to replace them.
```

### 문제가 생겼을 때

| 증상 | 확인할 것 |
| --- | --- |
| 프로세스가 `DATABASE_URL is required.` 같은 메시지를 남기고 시작할 때 멈춤 | 메시지가 가리키는 설정을 [설정](#설정) 표에서 확인 |
| `GET /health/ready`가 503을 돌려줌 | PostgreSQL과 Redis가 실행 중인지, URL과 비밀번호가 루트 `.env`와 같은지 |
| 모델 서비스가 `The model service did not start:`를 남기고 멈춤 | 메시지 뒤의 내용. 설정 이름이면 [설정](#설정) 표, 아니면 객체 저장소에 `models/risk/<RISK_MODEL_VERSION>/model.json`이 있는지 |
| 모델 서비스가 `The weekly summary job of prediction run <ID> was not queued:`를 남김 | Redis가 실행 중인지 확인한 뒤 [작업자 명령](#작업자-명령)의 `summarize.js`로 작업을 다시 넣기 |

## 설정

각 프로세스는 환경 변수와, 프로세스를 실행한 폴더의 `.env` 파일에서 설정을 읽으며, 두 곳에 모두
있으면 환경 변수를 씁니다. 값이 빈 환경 변수는 없는 것으로 보고 `.env`의 값이나 기본값을 씁니다.
프로세스는 시작할 때 설정을 검사하고, 값이 잘못되었으면 메시지를 남기고 멈춥니다.

| 설정 | 읽는 프로세스 | 기본값 | 값 |
| --- | --- | --- | --- |
| `PORT` | API, 모델 서비스 | API `3000`, 모델 서비스 `3001` | 프로세스가 요청을 받는 포트. 1부터 65535까지의 정수 |
| `DATABASE_URL` | 세 프로세스 모두 | 없음, 필수 | `postgres://` 또는 `postgresql://` 연결 URL |
| `REDIS_URL` | 세 프로세스 모두 | 없음, 필수 | `redis://` 또는 `rediss://` 연결 URL. 모델 서비스는 주간 요약 작업을 넣는 데 씀 |
| `MONGODB_URL` | 작업자 | 없음, 필수 | `mongodb://` 또는 `mongodb+srv://` 연결 URL |
| `ANTHROPIC_API_KEY` | 작업자 | 없음 | Anthropic API 키. 없으면 작업자는 요약을 쓰지 않음 |
| `WEEKLY_SUMMARY_MODEL` | 작업자 | `claude-haiku-5-5` | 요약을 쓰는 모델 |
| `WEEKLY_SUMMARY_MAX_LEARNERS` | 작업자 | `50` | 예측 실행마다 요약을 이 수까지만 씀. 1부터 200까지의 정수 |
| `OBJECT_STORAGE_DIR` | 모델 서비스 | 없음, 필수 | `models/risk/<모델 버전>/model.json`이 있는 객체 저장소 폴더 |
| `RISK_MODEL_VERSION` | 모델 서비스 | 없음, 필수 | 불러올 모델 버전. 예: `2026-12-10.1` |

## 엔드포인트

스택에서 API는 `127.0.0.1:3000`에서 요청을 받고, 요청 본문은 JSON입니다. API와 모델 서비스는 모든
오류를 `type`, `title`, `status`, `detail`, `instance`를 담은 `application/problem+json`으로
답합니다([ADR 0005](../../docs/adr/0005-api-error-responses.ko.md)). 경로의 ID가 UUID가 아니면
400으로 답합니다. 본문이나 쿼리가 검사를 통과하지 못해도 400이며, 이때는 `errors`에 필드마다
`field`와 `messages`를 담습니다.

### 학습자 API

학습자 API는 경로로 학습자를 지정합니다. 없는 학습자, 개설, 과제를 가리키면 404로 답합니다.

| 엔드포인트 | 결과 | 그 밖의 오류 |
| --- | --- | --- |
| `GET /course-runs` | 개설 목록: `id`, 강좌 코드 `courseCode`, 개설 코드 `code`, `startDate`, `lengthDays` | |
| `POST /learners/{learnerId}/enrollments` | 학습자를 본문의 `courseRunId` 개설에 등록하고 등록을 돌려줌: `id`, `courseRunId`, `registeredAt`, `unregisteredAt` | 이미 등록했으면 409 |
| `GET /learners/{learnerId}/enrollments` | 학습자의 등록 목록. 필드는 등록과 같음 | |
| `GET /learners/{learnerId}/course-runs/{courseRunId}/materials` | 개설의 자료 목록: `id`, `activityType`, `title` | 등록하지 않았으면 403 |
| `POST /learners/{learnerId}/submissions` | 본문의 `assessmentId` 과제를 학습자가 제출했다고 기록하고 돌려줌: `id`, `assessmentId`, `submittedAt`, `score` | 등록하지 않았으면 403, 이미 제출했으면 409 |
| `GET /learners/{learnerId}/course-runs/{courseRunId}/progress` | 과제마다 마감 시각과 제출 기록, 다음 마감 과제: `courseRunId`, `assessmentCount`, `submittedCount`, `nextDue`(`assessmentId`, `dueAt`), `assessments`(과제마다 `id`, `assessmentType`, `dueAt`, `weight`, `submittedAt`, `score`) | 등록하지 않았으면 403 |

```bash
curl -s http://127.0.0.1:3000/course-runs
# [{"id":"07fb54b8-dd18-40de-8bca-381826688a49","courseCode":"C101","code":"2026B","startDate":"2026-02-01","lengthDays":267}, ...]
```

### 학습 이벤트

클라이언트는 학습 이벤트를 `POST /learning-events`에 `{ "events": [...] }` 모양으로, 요청 하나에
1개부터 100개까지 담아 보냅니다. 이벤트는 JSON Schema `contracts/learning-event/v1.schema.json`을
따르며([ADR 0014](../../docs/adr/0014-learning-event-contract.ko.md)), 맞는 예시와 틀린 예시가
`contracts/learning-event/examples/`에 있습니다.

```bash
curl -X POST http://127.0.0.1:3000/learning-events -H 'content-type: application/json' \
  -d "{\"events\": [$(cat contracts/learning-event/examples/valid/utc-time.json)]}"
# {"accepted":1}
```

모든 이벤트가 검사를 통과하면 API는 이벤트를 큐에
넣고([ADR 0011](../../docs/adr/0011-learning-event-queue.ko.md)) 202로 답하며, `accepted`에 이벤트
수를 담습니다. 통과하지 못한 이벤트가 있으면 `events.1.occurredAt`처럼 그 필드를 담아 400으로 답하고
요청의 이벤트를 하나도 큐에 넣지 않습니다. Redis가 답하지 않으면 503으로 답하며, 클라이언트는 같은
이벤트 ID로 요청 전체를 다시
보냅니다([ADR 0012](../../docs/adr/0012-learning-event-idempotency.ko.md)).

### 튜터의 주의 학습자 목록

`GET /course-runs/{courseRunId}/at-risk-learners`는 가장 최근 예측 실행에서 위험 점수가
`minRiskScore`(기본 0.5) 이상인 주의 학습자를 점수가 높은 순으로 최대 `limit`명(기본 50, 최대 200)
돌려주며, 학습자마다 위험 점수, 위험 이유, 주간 요약이 함께
나옵니다([ADR 0026](../../docs/adr/0026-at-risk-learner-api.ko.md)). 아직 예측이 없는 개설이면
목록은 비고 `asOfDate`와 `modelVersion`은 `null`이며, 없는 개설이면 404로 답합니다. 다음은 로컬
docker compose 스택에서 C105 2026J를 컷오프 날짜 2026-11-19로 예측하고 작업자가 요약을 쓴 뒤 받은
응답이며, 개설 ID는 `GET /course-runs`의 `id`입니다.

```bash
curl "http://127.0.0.1:3000/course-runs/<개설 ID>/at-risk-learners?limit=1"
```

```json
{
  "courseRunId": "996f3425-f0a5-4b99-9728-27f445037e53",
  "asOfDate": "2026-11-19",
  "modelVersion": "2026-12-10.1",
  "learners": [
    {
      "learnerId": "0aaee7f7-99d5-4e5e-b453-c56b51fef540",
      "enrollmentId": "cbe502df-7a9f-4da2-ae0a-158040e4b819",
      "riskScore": 0.7312187423077728,
      "riskReasons": [
        { "feature": "active_day_count", "value": 1 },
        { "feature": "click_count_last_7_days", "value": 0 }
      ],
      "weeklySummary": {
        "text": "The learner's risk is driven first by days with activity, which is 1, and second by clicks in the last seven days, which is 0. Across 49 days since the course start there have been 3 clicks in total, and the last activity was 13 days ago.",
        "generatedBy": "llm",
        "model": "claude-haiku-5-5",
        "generatedAt": "2026-12-13T04:03:58.031Z"
      }
    }
  ]
}
```

`weeklySummary`의 `text`는 요약 문장, `model`은 LLM 제공자가 응답에 적은 모델, `generatedAt`은
작업자가 요약을 저장한 시각이며, `generatedBy`의 `llm`은 LLM이 썼다는 표시입니다. `weeklySummary`는
작업자가 그 예측의 요약을 쓰기 전까지 `null`이고, 위험 점수가 0.5 미만이거나(`minRiskScore`를 낮춰도
같음), `ANTHROPIC_API_KEY`가 없거나, LLM 제공자의 응답이 거절(`refused`)이나 형식
오류(`malformed`)였거나, 위험 점수가 높은 순으로 세어 `WEEKLY_SUMMARY_MAX_LEARNERS`명 안에 들지
못하면 계속 `null`입니다.

### 모델 서비스 엔드포인트

| 엔드포인트 | 결과 | 오류 |
| --- | --- | --- |
| `POST /prediction-runs` | 본문의 `courseRunId` 개설을 컷오프 날짜 `asOfDate`로 예측하고 200으로 답함: `courseRunId`, `asOfDate`, `daysSinceStart`, `modelVersion`, 학습자 수 `learnerCount`, 새 예측 수 `newPredictionCount`. 같은 요청을 다시 보내면 실행 기록과 주간 요약 작업은 새로 생기지만, 이미 있는 예측과 요약은 다시 만들지 않아 `newPredictionCount`는 0이고 LLM 호출도 없음 | 없는 개설이면 404, 7~70일째 밖이거나 오늘(UTC)보다 늦은 컷오프 날짜면 422, 컷오프 날짜 전날 집계가 성공하지 않았으면 409 |
| `GET /metrics` | Prometheus 텍스트 형식의 지표. 실행 횟수 `risk_prediction_runs_total`과 걸린 시간 `risk_prediction_run_duration_seconds`는 실패한 실행을 포함해 모델 버전과 결과별로 세고, `risk_predictions_total`은 예측 실행이 새로 더한 예측 수 | |

다음은 [모델 서비스](#모델-서비스) 절의 마지막 명령을 처음 보내고 받은 응답입니다.

```json
{"courseRunId":"4fe8dca2-ab3c-424e-b443-eef728541309","asOfDate":"2026-11-12","daysSinceStart":42,"modelVersion":"2026-12-10.1","learnerCount":166,"newPredictionCount":166}
```

### 헬스 체크

API와 모델 서비스는 프로세스가 실행 중이면 `GET /health/live`에 200과 `{"status":"ok"}`로 답합니다.
`GET /health/ready`는 PostgreSQL이 쿼리에, API에서는 Redis도 명령에 답하면 같은 200 응답을, 아니면
503을 돌려줍니다. 스택은 API와 모델 서비스의 헬스 체크에 `GET /health/ready`를 씁니다. 모델 서비스를
직접 확인하려면 `curl -s http://127.0.0.1:3001/health/ready`를 실행합니다.

### 운영자 API

운영자 API의 엔드포인트는 루트 README의 [운영자 API](../../README.ko.md#운영자-api)에, 설계는
[ADR 0030](../../docs/adr/0030-operator-api.ko.md)에 있습니다.

## 코드와 테스트

| `src/` 아래 폴더 | 코드 |
| --- | --- |
| `learners`, `course-runs` | 학습자 API |
| `learning-events` | 학습 이벤트 API와 계약 검사, 큐, 작업자의 이벤트 저장 |
| `aggregation` | 야간 집계 |
| `at-risk-learners` | 튜터의 주의 학습자 목록 |
| `model-service` | 모델 서비스의 모델 불러오기, 예측 실행, 지표, 헬스 체크, `GET /operator/model` |
| `weekly-summaries` | 주간 요약 작업과 계약 검사, 요약 작성기 |
| `operator`, `health` | API의 `GET /operator/ingestion`, `GET /operator/prediction-runs`와 헬스 체크 |
| `common`, `config`, `database` | 오류 응답, 설정, PostgreSQL 스키마 |
| `cli`, `seed` | `dist/cli/` 아래 명령과 시드 데이터 |

데이터베이스 마이그레이션은 `drizzle/`에 있습니다. 고친 뒤 테스트를 실행하는 법은 루트 README의
[테스트와 CI](../../README.ko.md#테스트와-ci)에 있습니다.
