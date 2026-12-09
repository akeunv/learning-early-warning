# ADR 0014: 학습 이벤트 계약 - Ajv로 검사하는 JSON Schema 파일

[English](0014-learning-event-contract.md) | 한국어

- 상태: 승인
- 날짜: 2026-12-09

## 맥락

학습 이벤트 계약은 학습 이벤트 한 건이 어떤 모양인지에 대한 약속입니다. 필드, 필드의 값, 새 버전을
들이는 규칙을 정합니다. 시스템의 세 부분이 이 계약에 기댑니다. 이벤트를 보내는 클라이언트, 이벤트를
받는 API, 이벤트를 저장하는 작업자 프로세스(이하 작업자)입니다. API와 작업자가 이벤트를 서로
다른 정의로 검사하면, API가 받아들여 202로 응답한 이벤트를 작업자가 거부할 수 있습니다. 그러면
클라이언트는 그 이벤트가 전달되었다고 알지만, 이벤트는 MongoDB에 저장되지 않습니다. 계약을
쓰고 검사하는 방식은 다음 조건을 갖춰야 합니다.

1. 계약은 TypeScript 코드 밖의 사람과 프로그램이 읽을 수 있는 파일입니다. 다른 언어로 쓴
   클라이언트가 그 예입니다.
2. API와 작업자는 같은 정의로 이벤트를 검사하므로, 따로 어긋날 수 있는 두 번째 사본이 없습니다.
3. 계약에 딸린 예시 이벤트를 테스트에서 검사하므로, 계약을 바꾸면 테스트가 실패해 드러납니다.
4. API는 다른 엔드포인트처럼 JSON 요청 본문을 받습니다.

## 결정

계약은 JSON Schema 파일 `contracts/learning-event/v1.schema.json`이고, API와 작업자는 Ajv로 이벤트를
이 파일에 맞춰 검사합니다. JSON Schema는 JSON 데이터를 기술하는 표준 형식이고, Ajv는 JSON Schema를
검사 함수로 바꾸는 JavaScript 라이브러리입니다. 다음 표는 이 방식과 함께 검토한 방식을 조건 1~4로
비교합니다.

| 조건 | JSON Schema와 Ajv (선택) | class-validator 클래스 | Zod 스키마 | Protocol Buffers |
| --- | --- | --- | --- | --- |
| 1. TypeScript 밖에서 읽힘 | 예 | 아니요: TypeScript 클래스 | 아니요: TypeScript 코드 | 예 |
| 2. API와 작업자가 한 정의 | 예 | 예 | 예 | 예 |
| 3. 예시 파일을 테스트에서 검사 | 예 | 예, 변환을 거쳐 | 예 | 예, 변환을 거쳐 |
| 4. JSON 요청 본문 | 예 | 예 | 예 | 아니요: 이진 형식이거나, 따로 둔 JSON 대응 |

계약 버전 1은 이벤트를 다음 여섯 필드만 가진 JSON 객체로 정합니다. 다른 필드가 하나라도 있으면
거부합니다.

| 필드 | 값 |
| --- | --- |
| `eventId` | 클라이언트가 이벤트마다 만드는 UUID ([ADR 0012](0012-learning-event-idempotency.ko.md)) |
| `eventType` | 학습자가 한 행동. 버전 1의 값은 `material_viewed` 하나이며, 학습자가 학습 자료를 한 번 열어 본 것을 뜻함 |
| `learnerId` | 학습자의 UUID |
| `materialId` | 학습 자료의 UUID |
| `occurredAt` | 이벤트가 일어난 시각. 시간대 오프셋이 붙은 RFC 3339 날짜와 시각 (예: `2026-03-01T18:30:00+09:00`) |
| `schemaVersion` | 이 파일에서는 언제나 `1` |

Ajv는 UUID와 날짜·시각 형식을 `ajv-formats` 라이브러리로 검사합니다. 버전 1이 받아들이는 이벤트를
거부하게 되는 변경은 새 버전 번호의 새 파일로 둡니다.

`contracts/learning-event/examples` 폴더에는 유효한 예시와 무효한 예시 이벤트가 있습니다. 단위
테스트는 API의 검사가 유효한 예시를 모두 받아들이고, 무효한 예시는 모두 틀린 필드를 밝혀 거부하는지
확인합니다. `POST /learning-events`에서 API는 틀린 필드를
[ADR 0005](0005-api-error-responses.ko.md)의 problem details로 알리며, 필드 이름에는 요청 안의
이벤트 위치를 붙입니다(`events.1.occurredAt`). 작업자는 이벤트를 저장하기 전에 작업마다 다시
검사합니다([ADR 0013](0013-learning-event-retries.ko.md)).

## 결과

- 이벤트 계약은 파일 하나에 있으므로, 클라이언트 개발자는 API 코드를 읽지 않고 계약을 알 수
  있습니다.
- API는 요청 본문을 두 가지 방식으로 검사합니다. `POST /learning-events`는 본문을 Ajv로 JSON
  Schema 파일에 맞춰 검사하고, 다른 엔드포인트는 TypeScript 클래스에 데코레이터로 규칙을 적고
  class-validator가 그 규칙으로 검사합니다. 두 방식 모두 같은 problem details 형식으로 오류를
  알립니다.
- API와 작업자는 시작할 때 스키마 파일을 읽으므로, API 이미지에 `contracts` 폴더가 들어갑니다.
