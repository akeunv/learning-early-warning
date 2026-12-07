# ADR 0002: API의 PostgreSQL 접근 라이브러리 - Drizzle ORM

[English](0002-data-access-library.md) | 한국어

- 상태: 승인
- 날짜: 2026-12-07

## 맥락

API 서비스(`services/api`)는 도메인 데이터를 PostgreSQL에 저장합니다. 강좌(course), 개설(course
run), 학습자(learner), 등록(enrollment), 자료(material), 과제(assessment), 제출(submission)이 여기에
들어갑니다. API 서비스에는 이 스키마를 코드로 정의하고 그 스키마에 대한 쿼리를 만드는 라이브러리가
필요합니다. 이 라이브러리는 다음 조건을 갖춰야 합니다.

1. 개발자가 코드만 보고 그 코드가 실행하는 SQL을 알 수 있습니다.
2. 쿼리 튜닝 단계에서 `EXPLAIN ANALYZE`로 측정한 SQL을 보고, 그 SQL을 만든 코드를 바로 찾을 수
   있습니다.
3. API 코드가 ECMAScript 모듈(ESM)로 작성되어 있으므로(ADR 0001), 라이브러리도 ESM 코드에서 불러올
   수 있습니다.
4. 풀 리퀘스트 리뷰어가 스키마 변경을 데이터베이스에 반영되기 전에 SQL 파일로 검토할 수 있습니다.

## 결정

API는 Drizzle ORM과 node-postgres(`pg`) 드라이버를 씁니다. 다음 표는 Drizzle ORM과 함께 검토한 두
라이브러리가 각 조건을 갖추는지 비교합니다. 네 조건을 모두 갖춘 것은 Drizzle ORM뿐입니다.

| 조건 | Drizzle ORM (선택) | Prisma | TypeORM |
| --- | --- | --- | --- |
| 1. 코드에서 SQL이 보임 | 예: 쿼리 빌더 메서드가 SQL 절과 대응 | 아니요: `findMany`와 `include` 같은 모델 단위 메서드로 쿼리 | 예: 쿼리 빌더 |
| 2. 튜닝 결과에서 코드를 찾음 | 예 | 아니요 | 예 |
| 3. ESM에서 불러옴 | 예 | 예 | 예 |
| 4. 스키마 변경이 SQL 파일 | 예: drizzle-kit이 SQL 파일을 만듦 | 예: `migration.sql` 파일 | 아니요: SQL을 문자열로 담은 TypeScript 클래스 |

테이블은 `services/api/src/database/schema.ts`에 TypeScript로 정의합니다. 서비스 코드는 Drizzle의
쿼리 빌더로 쿼리를 만듭니다. 쿼리 빌더의 메서드는 SQL 절과 하나씩 대응합니다. 예를 들어 `.where()`는
`WHERE`, `.orderBy()`는 `ORDER BY`가 됩니다.

스키마 변경은 다음 순서로 진행합니다.

1. 개발자가 `schema.ts`를 고칩니다.
2. drizzle-kit이 바뀐 스키마를 이전 스키마와 비교해, 차이를 번호가 붙은 새 SQL 파일로
   `services/api/drizzle/`에 만듭니다.
3. 이 SQL 파일을 코드와 같은 풀 리퀘스트에 넣고, 리뷰어는 그 풀 리퀘스트에서 변경 내용을 SQL로
   검토합니다.
4. 마이그레이션 명령이 이 SQL 파일을 각 데이터베이스에서 실행합니다. 방식은
   [ADR 0003](0003-schema-migrations.ko.md)에 있습니다.

## 결과

- 코드의 쿼리 빌더 호출이 `EXPLAIN ANALYZE`로 측정하는 SQL처럼 읽히므로, 튜닝 결과를 보고 그 쿼리를
  만든 코드를 바로 찾을 수 있습니다.
- 리뷰어는 모든 스키마 변경을 풀 리퀘스트에서 SQL로 확인합니다.
- 행의 TypeScript 타입은 `schema.ts`에서 만들어지므로, 서비스 코드가 스키마와 어긋나는 곳을 타입
  검사(`tsc`)가 모두 찾아냅니다. 예를 들어 열 이름을 바꾸면 예전 이름이 남은 곳이 테스트를 돌리기
  전에 드러납니다.
- Drizzle ORM에는 연관된 행을 함께 불러오는 관계형 쿼리 API(`db.query`)도 있지만, 서비스 코드는 조건
  1을 지키려고 이 API를 쓰지 않습니다. 그래서 여러 테이블의 행이 필요한 쿼리는 `innerJoin()`이나
  `leftJoin()`으로 JOIN 절을 하나씩 작성하고, 그만큼 코드가 길어집니다.
- Drizzle ORM은 아직 1.0 이전 버전이라 버전마다 API가 바뀔 수 있습니다. 잠금 파일로 버전을 고정하고,
  버전 업그레이드는 별도의 풀 리퀘스트로 진행합니다.
