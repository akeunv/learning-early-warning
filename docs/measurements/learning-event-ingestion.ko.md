# 학습 이벤트 적재 부하 측정

[English](learning-event-ingestion.md) | 한국어

k6로 `POST /learning-events`에 학습 이벤트를 일정한 속도로 보내면서, API의 응답 시간과
API와 작업자(worker) 사이의 큐(queue, [ADR 0011](../adr/0011-learning-event-queue.ko.md))에
쌓이는 이벤트 수를 측정했습니다. 이벤트를 초당 3,000건까지 보내도 API는 모든 요청을 받아 그중
95%에 3 ms 안에 응답했고, 작업자는 부하가 끝난 뒤 큐를 모두 비웠습니다.

## 환경과 구성

측정 환경과 구성은 다음과 같습니다.

| 항목 | 값 |
| --- | --- |
| 실행 환경 | [주의 학습자 쿼리 측정](at-risk-query.ko.md)과 같은 PC, 로컬 Docker Compose |
| k6 | 2.4.0, Docker 이미지로 API와 같은 네트워크에서 실행 |
| 이벤트 저장소 | 별도 MongoDB 데이터베이스 `learning_early_warning_measurement` |
| 작업자 | 프로세스 하나가 이벤트를 차례로 저장 (스택 기본 구성) |
| 요청 내용 | 새 이벤트 ID를 가진 합성 `material_viewed` 이벤트 10건, 학습 이벤트 계약([ADR 0014](../adr/0014-learning-event-contract.ko.md))으로 검사 |

다른 작업자가 큐에서 작업을 가져가지 않도록 스택의 API와 작업자는 멈추고, 측정용 API와 작업자만
실행했습니다. `scripts/measurement/`에서 다음의 두 스크립트를 사용합니다.

| 스크립트 | 하는 일 |
| --- | --- |
| `learning-event-load.js` | 요청을 보내고 모든 응답이 `202 Accepted`인지 확인 |
| `watch-learning-event-queue.mjs` | 대기, 실행, 저장 작업 수를 1초마다 기록 |

## 부하와 결과

부하마다 30초씩 보냈습니다. p95는 95번째 백분위수이고, 최대 대기는 큐에서 한꺼번에 가장
많이 기다린 이벤트 수입니다.

| 부하 | 요청 | 응답 시간 (중앙값 / p95) | 최대 대기 (건) | 저장 (건) |
| --- | ---: | ---: | ---: | ---: |
| 초당 요청 100건 (이벤트 1,000건) | 3,001건, 모두 202 | 1.59 ms / 2.66 ms | 12 | 30,010 |
| 초당 요청 300건 (이벤트 3,000건) | 9,001건, 모두 202 | 1.18 ms / 1.99 ms | 32,519 | 90,010 |

- **이벤트 초당 1,000건**: 작업자가 들어오는 이벤트를 바로 저장해, 대기는 최대 12건에 그쳤습니다.
- **이벤트 초당 3,000건**: 작업자가 초당 약 2,000건만 저장해, 30초 동안 대기가 1초에 약 1,000건씩
  늘었습니다. 부하가 끝나고 약 14초 뒤 큐가 비었습니다.
- **두 부하 모두**: 실패한 이벤트는 없었습니다. API는 이벤트를 큐에 넣기만 하므로, 대기가 쌓여도
  응답 시간은 늘지 않았습니다.

## 측정을 다시 하는 법

`npm ci`를 마치고 [빌드와 실행](../../README.ko.md#빌드와-실행)의 스택이 실행 중일 때 저장소
루트에서 실행합니다.

1. 주의 학습자 쿼리 측정의 [측정을 다시 하는 법](at-risk-query.ko.md#측정을-다시-하는-법)에 있는
   `prepare-database.sh`로 PostgreSQL 측정 데이터베이스를 만듭니다.
2. 스택의 API와 작업자를 멈추고, 측정 데이터베이스에 연결한 API와 작업자를 실행합니다.

   ```bash
   docker compose stop api worker
   postgres_password="$(sed -n 's/^POSTGRES_PASSWORD=//p' .env)"
   mongodb_password="$(sed -n 's/^MONGODB_PASSWORD=//p' .env)"
   docker compose run -d --no-deps --name measurement-worker \
     -e DATABASE_URL="postgres://app:${postgres_password}@postgres:5432/learning_early_warning_measurement" \
     -e MONGODB_URL="mongodb://app:${mongodb_password}@mongodb:27017/learning_early_warning_measurement?authSource=admin" \
     worker
   docker compose run -d --no-deps --name measurement-api \
     -e DATABASE_URL="postgres://app:${postgres_password}@postgres:5432/learning_early_warning_measurement" \
     api
   ```

3. 큐를 백그라운드에서 기록하며 k6를 실행합니다. 마지막 명령이 최대 대기와 작업자의 저장 속도를
   출력합니다.

   ```bash
   node scripts/measurement/watch-learning-event-queue.mjs > queue.csv &
   docker run --rm --network "$(basename "$PWD")_default" -v "$PWD/scripts:/scripts:ro" grafana/k6:2.4.0 \
     run -e REQUEST_RATE=300 /scripts/measurement/learning-event-load.js
   wait
   tail -2 queue.csv
   ```

4. 측정용 컨테이너를 지우고 스택의 API와 작업자를 다시 시작합니다.

   ```bash
   docker rm -f measurement-api measurement-worker
   docker compose start api worker
   ```

`learning-event-load.js`는 다음 환경 변수로 부하를 정합니다.

| 변수 | 기본값 | 설명 |
| --- | --- | --- |
| `REQUEST_RATE` | 100 | 초당 요청 수 |
| `EVENTS_PER_REQUEST` | 10 | 요청마다 담을 이벤트 수 (최대 100) |
| `DURATION` | `30s` | 요청을 보내는 시간 |

## 측정의 범위

- API, 작업자, Redis, MongoDB, k6가 CPU를 함께 쓰는 PC 한 대에서 얻은 값입니다.
- 작업자 하나의 처리 속도를 넘는 부하를 큐가 어떻게 받아 내는지 보여 줍니다.
- 배포 환경의 처리 용량을 뜻하지는 않습니다.
- 새 이벤트만 보냈으므로 중복 이벤트나 저장 실패는 측정하지 않았습니다.
