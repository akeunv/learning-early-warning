# 주의 학습자 쿼리 측정

[English](at-risk-query.md) | 한국어

[ADR 0027](../adr/0027-at-risk-learner-query-index.ko.md)의 인덱스 구성을 합성 위험 예측 600만
행으로 측정했습니다. 선택한 인덱스를 두기 전과 후의 결과는 다음과 같습니다.

| 지표 | 인덱스 전 | 인덱스 후 |
| --- | ---: | ---: |
| 쿼리 실행 시간 중앙값 | 522.5 ms | 0.067 ms |
| API 응답 시간 중앙값 | 540.0 ms | 2.6 ms |

## 환경

측정 환경은 다음과 같습니다.

| 항목 | 값 |
| --- | --- |
| 실행 환경 | [빌드와 실행](../../README.ko.md#빌드와-실행)의 로컬 Docker Compose |
| PC | Intel Core i7-1360P, 메모리 31.6 GB |
| Docker Desktop | 29.10.1, CPU 16개와 메모리 15.4 GiB 할당 |
| PostgreSQL | 18.7, 기본 설정 (`shared_buffers` 128 MB) |

`scripts/measurement/`에서 다음의 세 스크립트를 사용합니다.

| 스크립트 | 하는 일 |
| --- | --- |
| `prepare-database.sh` | 측정 데이터베이스 `learning_early_warning_measurement`를 만들고 합성 데이터를 넣음 |
| `compare-indexes.mjs` | 인덱스 구성별 쿼리 실행 시간을 측정 |
| `measure-api-latency.mjs` | 주의 학습자 API의 응답 시간을 측정 |

## 데이터

`prepare-database.sh`의 기본값으로 만든 데이터는 다음과 같습니다.

| 항목 | 값 |
| --- | --- |
| 개설 | 50개 |
| 등록 | 개설마다 1만 건 |
| 예측 주기 | 등록마다 10주 동안 매주 한 번 |
| 위험 점수 | 고정 시드의 난수 |
| 모델 교체 | 마지막 2주를 두 번째 모델 버전으로 다시 예측 |
| 예측 행 | 6,000,000행 (`risk_prediction` 2,245 MiB) |
| 예측 실행 | 600건 |

따라서 마지막 컷오프 날짜에는 두 모델 버전의 예측이 함께 있으며, 주의 학습자 목록에는 나중에 실행한
두 번째 버전의 예측만 나와야 합니다.

## 쿼리 측정

`compare-indexes.mjs`는 구성마다 다음 순서로 측정합니다.

1. 트랜잭션 안에서 선택한 인덱스(마이그레이션 `0003_at_risk_learner_indexes.sql`)를 그 구성의
   인덱스로 바꿉니다.
2. API와 같은 SQL 문을 가운데 개설에 대해 API 기본값(위험 기준값 0.5, 학습자 50명)으로 두 번
   실행해 예열합니다.
3. 실행마다 시간이 흔들리므로 `EXPLAIN (ANALYZE, BUFFERS)`로 31번 측정하고, 표에는
   가운데(16번째) 실행의 값을 씁니다.
4. 트랜잭션을 되돌립니다.

구성별 결과는 다음과 같습니다.

| 구성 | 중앙값 | 읽은 페이지 | 추가한 인덱스 크기 | 쿼리가 읽은 범위 |
| --- | ---: | ---: | ---: | --- |
| 고유 인덱스만 | 522.5 ms | 287,341 | - | 4,916행(위험 점수의 기준값 0.5 이상, 1만 행의 49.2%)을 모두 정렬 |
| 복합 인덱스만 | 0.080 ms | 61 | 442.1 MiB | 가장 최근 실행을 찾으려고 예측 실행 600건(8페이지)을 모두 읽음 |
| 모델 버전 제외 + `prediction_run` 인덱스 | 0.073 ms | 104 | 387.3 MiB | 두 모델 버전의 행을 함께 읽어 다른 버전의 47행을 버림 |
| `INCLUDE` 추가 + `prediction_run` 인덱스 | 0.052 ms | 10 | 1,038.5 MiB | 테이블을 읽지 않고 인덱스만 읽음 |
| 두 인덱스 (선택) | 0.067 ms | 56 | 442.2 MiB | `prediction_run` 인덱스 3페이지, 복합 인덱스 앞쪽 50항목과 그 행 53페이지 |

- **읽은 페이지**: 중앙값 실행 기준의 8 KB 페이지 수입니다.
- **시간 변동**: 0.1 ms 미만의 값은 스크립트를 실행할 때마다 0.01~0.02 ms씩 달라지므로,
  구성 사이의 차이는 읽은 페이지 수로 비교합니다.
- **NULL 순서**: 복합 인덱스는 쿼리의 `order by risk_score desc`와 같이 위험 점수를 높은 순으로,
  NULL을 앞에 두어 정렬합니다. Drizzle의 `desc()`만 쓴 인덱스는 NULL을 뒤에 두는데, 측정에서 이
  인덱스로는 쿼리가 50행에서 멈추지 못하고 기준값 이상인 4,916행을 모두 읽어 정렬했습니다.

위 결과는 2026-12-12에 측정한 것으로, 마이그레이션 `0004_weekly_summary.sql`이 테이블
`weekly_summary`를 더하기 전의 값입니다. 지금의 쿼리는 이 테이블을 left join
합니다([ADR 0034](../adr/0034-weekly-summary-storage.ko.md)). 2026-12-13에 이 마이그레이션을 적용한
뒤, 요약 행이 없는 같은 데이터로 `compare-indexes.mjs`를 다시 실행했습니다. 선택한 인덱스에서 쿼리
실행 계획은 그대로였고, 중앙값은 0.086 ms, 읽은 페이지는 156개였습니다. 늘어난 100페이지는 목록에
오른 학습자 50명마다 `weekly_summary`의 고유 인덱스를 한 번씩 조회한 것입니다.

## API 응답 시간

`measure-api-latency.mjs`의 측정 방법은 다음과 같습니다.

| 항목 | 값 |
| --- | --- |
| 측정 구간 | HTTP 요청부터 JSON 응답까지 (튜터가 목록을 기다리는 시간) |
| 요청 | 가운데 개설의 `GET /course-runs/{courseRunId}/at-risk-learners?minRiskScore=0.5&limit=50`, 한 번에 하나씩 |
| 횟수 | 예열 5번 뒤 100번 |
| 응답 | 매번 학습자 50명 |

결과는 응답 시간의 중앙값(p50)과 95번째 백분위수(p95)입니다.

| 인덱스 | p50 | p95 |
| --- | ---: | ---: |
| 전: 고유 인덱스만 | 540.0 ms | 580.6 ms |
| 후: 두 인덱스 | 2.6 ms | 3.6 ms |

인덱스를 둔 뒤 쿼리 실행 시간은 0.1 ms 미만이므로, 2.6 ms의 대부분은 쿼리 실행 밖에서
걸린 시간입니다.

## 측정을 다시 하는 법

`npm ci`를 마치고 [빌드와 실행](../../README.ko.md#빌드와-실행)의 스택이 실행 중일 때 저장소
루트에서 실행합니다.

1. 측정 데이터베이스를 만들어 합성 데이터를 넣고 인덱스 구성을 비교합니다. 첫 명령은 약
   2분 걸렸습니다. 데이터 생성 SQL은 테이블을 먼저 비우므로, 데이터베이스 이름이
   `_measurement`로 끝나지 않으면 아무것도 하지 않고 멈춥니다.

   ```bash
   bash scripts/measurement/prepare-database.sh
   node scripts/measurement/compare-indexes.mjs
   ```

2. 측정 데이터베이스에 연결한 API 컨테이너를 실행합니다. 이 컨테이너는 포트 3100에서 요청을
   받습니다.

   ```bash
   password="$(sed -n 's/^POSTGRES_PASSWORD=//p' .env)"
   docker compose run --rm --no-deps -p 127.0.0.1:3100:3000 \
     -e DATABASE_URL="postgres://app:${password}@postgres:5432/learning_early_warning_measurement" api
   ```

3. 다른 터미널에서 인덱스를 지운 뒤 API 응답 시간을 측정하고, 마이그레이션 파일로 인덱스를 다시
   만든 뒤 한 번 더 측정합니다.

   ```bash
   docker compose exec -T postgres psql -U app -d learning_early_warning_measurement \
     -c 'drop index risk_prediction_at_risk_learner_list_index' \
     -c 'drop index prediction_run_latest_index'
   node scripts/measurement/measure-api-latency.mjs
   docker compose exec -T postgres psql -U app -d learning_early_warning_measurement \
     -f - < services/api/drizzle/0003_at_risk_learner_indexes.sql
   node scripts/measurement/measure-api-latency.mjs
   ```

`compare-indexes.mjs`는 다음 환경 변수를 읽습니다.

| 변수 | 기본값 | 설명 |
| --- | --- | --- |
| `RUNS` | 31 | 구성마다 측정할 횟수 |
| `PLAN_DIR` | - | 구성별 실행 계획을 저장할 폴더 |

## 측정의 범위

- PC 한 대와 합성 데이터로 측정한 값입니다.
- 인덱스 구성 사이의 차이와, 요청을 하나씩 보냈을 때의 인덱스 전후 차이를 보여 줍니다.
- 배포 환경의 응답 시간이나 처리량을 뜻하지는 않습니다.
