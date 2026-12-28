# 대화 본문은 D1에만 저장하고 제목과 본문을 부분 문자열로 검색한다

운영진은 여러 작업 세션에 걸쳐 이전 대화를 검색할 수 있어야 한다. [Durable Object의 SQLite](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/)는 인스턴스마다 독립적이다. 대화 본문을 D1에 모으면 한 번의 검색으로 여러 세션을 조회할 수 있고, 별도 검색용 사본을 동기화할 필요도 없다.

## 메시지 저장과 복구

[Agents SDK의 WebSocket 처리기](https://developers.cloudflare.com/agents/runtime/capabilities/websockets/)에서 메시지를 받아 D1에 저장한다. 세션의 Durable Object는 작업 실행과 실시간 상태를 관리하고, 대화가 필요할 때 메시지 ID로 D1을 조회한다. 실행 기록이나 재시도 작업에도 메시지 본문을 복사하지 않는다.

[`AIChatAgent`는 메시지를 SQLite에 자동 저장한다](https://developers.cloudflare.com/agents/concepts/calling-llms/#surviving-disconnections). 이 기능을 사용하면 대화 본문이 중복되므로 메시지 저장과 재접속 처리는 앱에서 담당한다. 연결이 끊겨도 완료된 응답은 D1에 남기고, 재시도할 때 같은 메시지 ID로 응답이 이미 저장됐는지 확인한다.

## 한국어 검색

첫 버전에서는 SQLite의 `instr`로 검색어가 제목이나 대화 본문에 그대로 포함되는지 확인한다. 로컬 SQLite 실험에서 FTS5 기본 토크나이저는 ‘커피챗을’에서 ‘커피챗’을 찾지 못했고, trigram은 두 글자인 ‘이슈’를 찾지 못했다. 부분 문자열 검색은 두 사례를 모두 처리한다. 대화가 쌓이면 D1에서 검색 시간과 읽은 행 수를 측정해 검색 방식을 재검토한다.
