# DaleStudy Agent 기술 스택

## 요청 처리

1. [TanStack Start](https://developers.cloudflare.com/workers/framework-guides/web-apps/tanstack-start/#custom-entrypoints)와 React로 화면과 서버 기능을 구현한다. UI에는 달레UI를 사용한다.
2. 하나의 Cloudflare Worker에서 웹 요청과 작업 세션 연결을 처리한다. Worker의 서버 진입점에서 로그인과 [세션 접근 권한](adr/0006-session-access.md)을 확인한 뒤 세션 요청은 [Agents SDK](https://developers.cloudflare.com/agents/runtime/routing/)로, 나머지 웹 요청은 TanStack Start로 전달한다.
3. [작업 세션마다](adr/0005-session-sandboxes.md) Agents SDK 인스턴스 하나를 둔다. 이 인스턴스가 세션의 Durable Object다. 모델 호출은 Workers AI에 맡기고 진행 상황은 WebSocket으로 전달한다.
4. 저장소 복제나 테스트가 필요할 때만 세션 전용 [Sandbox](https://developers.cloudflare.com/sandbox/concepts/lifetime/)를 시작한다. Sandbox를 관리하는 Durable Object와 코드를 실행하는 컨테이너는 세션을 관리하는 Agent와 별개다.

[브라우저 연결이 끊겨도](https://developers.cloudflare.com/agents/concepts/calling-llms/#surviving-disconnections) 작업을 계속한다. 실행 단계와 결과를 저장하고 사용자 답변이나 승인이 필요한 단계에서 멈춘다. 재접속하면 저장된 상태부터 보여 준다. 실행 자체가 중단된 경우에는 [재시도 규칙](README.md#오류와-재시도)에 따라 마지막으로 완료한 단계를 확인한다.

## 데이터 저장

| 저장소 | 저장하는 데이터 | 접근 방식 |
| --- | --- | --- |
| [Durable Object SQLite](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/) | 세션별 실행 단계, 도구 실행 내역, 승인 대상 메시지 ID와 결과, 작업 기준 커밋과 파일 참조 | Agents SDK의 SQL API |
| [D1](https://developers.cloudflare.com/d1/sql-api/sql-statements/) | 사용자, 세션 소유자와 제목, 대화 메시지, 목록에 표시할 상태와 최근 활동 시각, 사용 통계, 관리자 열람 감사 로그 | [Drizzle ORM](https://orm.drizzle.team/docs/sqlite/connect-cloudflare-d1) |
| [R2](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/) | 첨부 파일과 Sandbox 종료 후 복원할 코드 변경 내역 | Cloudflare R2 바인딩 |

Sandbox를 다시 시작하면 세션에 기록한 커밋을 기준으로 R2에 저장한 변경 내역을 적용한다. 승인 대기 중에도 컨테이너를 계속 실행할 필요가 없다.

### D1 쿼리와 마이그레이션

일반적인 조회와 변경에는 Drizzle의 쿼리 빌더를 사용한다. 검색이나 통계 쿼리에서 SQLite 함수를 직접 사용할 때는 [Drizzle의 SQL 템플릿](https://orm.drizzle.team/docs/sql)으로 쿼리를 작성하고 입력값을 매개변수로 전달한다.

`feedback`, `schedule`, `survey`와 같은 방식으로 D1 스키마를 TypeScript로 정의한다. 스키마가 바뀌면 [Drizzle Kit](https://orm.drizzle.team/docs/drizzle-kit-generate)로 SQL 마이그레이션을 생성하고 변경 내용을 검토한 뒤 [D1 마이그레이션](https://developers.cloudflare.com/d1/reference/migrations/)으로 적용한다.

### 대화 기록과 세션 검색

대화 본문은 [D1에만 저장한다](adr/0007-conversation-storage.md). 세션을 다시 열면 D1에서 대화를 읽고 해당 세션의 Durable Object에서 현재 작업 상태를 확인한다.

검색은 로그인한 사용자가 소유한 일반 세션과 보관한 세션으로 제한한다. 세션 제목이나 메시지 본문에 검색어가 포함되면 해당 세션을 한 번만 표시한다. 휴지통으로 옮기면 즉시 검색에서 제외한다. [영구 삭제](README.md#작업-세션-화면과-관리)할 때는 D1의 세션과 메시지, Durable Object의 작업 기록, R2의 관련 파일을 삭제한다.

## 개발과 배포

| 용도 | 도구 |
| --- | --- |
| 패키지 관리와 스크립트 실행 | Bun |
| 언어와 타입 검사 | TypeScript |
| 린트와 포맷 | Biome |
| 단위 테스트와 Workers 통합 테스트 | [Vitest와 Cloudflare 플러그인](https://developers.cloudflare.com/workers/testing/vitest-integration/) |
| 지속적 통합과 배포 | GitHub Actions |

커뮤니티의 `feedback`, `schedule`, `survey`와 같은 TanStack Start, Bun, TypeScript 기반이다. 세 프로젝트의 기본 테스트 명령은 `bun test`이고 Biome 설정은 없다. Agent에서는 Biome으로 코드 스타일을 통일하고 Vitest로 Workers 런타임과 바인딩을 사용하는 코드까지 테스트한다.

### PR 미리보기

GitHub Actions로 `DaleStudy/agent`의 PR마다 미리보기 환경을 배포한다. 미리보기의 D1 데이터베이스, R2 버킷, 세션과 Sandbox의 Durable Object 네임스페이스는 운영 환경과 분리한다.

미리보기에서도 GitHub의 공개 저장소를 조회하고 이슈와 PR 초안을 작성할 수 있다. 최종 승인까지 같은 화면에서 시험하되, 이슈와 댓글 작성, 이슈 상태 변경, 보드 등록, 브랜치 푸시와 PR 생성 등 GitHub에 쓰는 모든 작업은 모의 실행한다. 화면과 작업 결과에 모의 실행임을 표시한다.

### 운영 배포

`main`에 PR이 머지되면 GitHub Actions에서 타입 검사, 린트, 테스트, 빌드를 실행한다. 모두 통과하면 운영 D1에 대기 중인 마이그레이션을 적용한 뒤 `agent.dalestudy.com`에 Worker를 자동 배포한다. 검사나 마이그레이션이 실패하면 배포를 중단한다.
