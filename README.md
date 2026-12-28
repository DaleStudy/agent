# DaleStudy Agent

달레 스터디 운영진이 공개 저장소를 조사하고 이슈를 작성하는 웹 앱이다. [제품 설계](docs/README.md)와 [기술 스택](docs/stack.md)에 첫 버전 전체 범위를 정리했다.

“커피챗은 어떻게 매칭해?”라고 물으면 공개 자료를 찾아 답하고 참고한 코드와 문서를 연결한다. 작업 중에 탭을 닫아도 같은 세션에서 답을 확인할 수 있다.

## 이슈 작성하기

1. 대상 저장소와 바꾸려는 내용을 설명한다. 저장소가 모호하거나 비슷한 이슈가 있으면 먼저 확인한다. 초안만 요청하면 게시할 수 없는 상태로 표시한다.
2. 대화에서 저장소, 제목, 본문, 보드 등록 여부를 확인한다. 수정을 요청하면 **수정 전후 비교**에서 두 버전을 볼 수 있다. **최종안으로 이동**은 최신 버전을 보여 준다.
3. **취소**하면 GitHub에 아무 변경도 남기지 않는다. **승인하고 등록**을 누르면 로그인한 사용자의 GitHub 계정으로 공개 이슈를 등록하고 링크를 표시한다. 미리보기에서는 **승인하고 모의 등록**으로 같은 절차를 시험한다.

[이슈 작성 규칙](docs/issue-creation.md)에 따라 저장소의 양식과 기여 가이드를 읽는다. 자체 양식이나 설정이 없으면 조직 공통 양식을 확인한다. 사용할 양식이 없고 빈 이슈를 허용하면 배경, 할 일, 완료 조건으로 구성한다.

최신 메시지 ID와 저장된 상태를 D1에서 한 번에 확인하고 승인한 버전만 사용한다. 등록 결과가 불확실하면 글을 다시 보내지 않는다. 요청자의 최근 이슈에서 제목과 숨김 식별 주석을 포함한 본문이 일치하는지 조회한다. 일시적인 조회 및 보드 오류는 두 번까지 재시도한다. 이슈가 이미 있으면 보드 처리만 재개한다.

## 로컬에서 실행하기

Bun으로 의존성을 설치하고 로컬 D1에 스키마를 적용한다.

```sh
bun install --frozen-lockfile
bun run db:local
bun run dev
```

로그인을 설정하지 않아도 로그인 화면을 열고 테스트를 실행할 수 있다. 실제 로그인은 GitHub App의 `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`과 32바이트 난수를 Base64로 인코딩한 `SESSION_SECRET`을 Worker에 제공해야 한다. 비밀 값은 파일이나 저장소에 남기지 않는다. 로그인에는 조직 멤버 읽기 권한이 필요하다. 실제 이슈 등록에는 저장소 Issues 쓰기, 운영 보드 등록에는 조직 Projects 쓰기 권한이 추가로 필요하다. 로컬에서 실제 로그인 후 승인하면 GitHub에 반영된다. 접속한 호스트의 `/auth/callback` 주소를 앱에 등록한다.

`bun run dev --mode remote`는 Workers AI를 연결한다. 실제 추론에는 Cloudflare 계정 사용량이 발생한다. 기본 개발 모드에서는 원격 바인딩을 끈다.

## 검증하기

```sh
bun run build
bun run typecheck
bun run lint
bun run test
bunx wrangler deploy --dry-run
```

빌드할 때 TanStack 라우트 트리를 생성한다. Vitest에서 GitHub와 모델 호출을 모의하고 Cloudflare 로컬 런타임에서 D1, 세션별 Durable Object, WebSocket을 검사한다.

### PR 미리보기

[PR 워크플로](.github/workflows/pr.yml)가 빌드, 타입 검사, 린트와 테스트를 실행한다. 같은 저장소에서 사용자가 `main`으로 보낸 PR은 검사 통과 후 `preview` 환경에 배포한다. 포크와 봇이 연 PR에서는 배포를 건너뛴다.

각 PR에는 별도의 Worker, D1, 세션을 할당한다. 배포 주소는 `https://dalestudy-agent-pr-<번호>.dalestudy.workers.dev`다. 미리보기에서도 GitHub 공개 자료와 Workers AI를 실제로 사용하며 사용량 집계는 D1별로 분리된다. 이슈 승인 시 GitHub에 쓰기 요청을 보내지 않고 `simulated: true`를 반환한다. PR을 닫아도 Worker와 D1은 자동 삭제되지 않는다.

자동 배포에는 저장소 변수 `WORKERS_SUBDOMAIN=dalestudy`와 조직의 Actions 시크릿 `CLOUDFLARE_API_TOKEN` 접근 권한이 필요하다. 로컬에서는 Wrangler에 로그인하고 jq를 설치한 뒤 검토한 커밋에서 `bun run preview <PR 번호>`를 실행한다.

#### 미리보기 로그인

GitHub App에는 `https://dalestudy-agent-login.dalestudy.workers.dev/auth/callback` 하나를 미리보기용 콜백으로 등록한다. 로그인 Worker는 PR 번호로 복귀 주소를 만들고 해당 PR의 호스트에 묶인 쿠키로 OAuth 상태를 검증한다. 공개 콜백은 로그인 코드와 상태만 전달한다. 토큰 교환과 운영진 확인은 서비스 바인딩 `LOGIN`으로만 호출한다.

로그인 Worker는 신뢰하는 커밋에서 `bunx wrangler deploy --config wrangler.login.jsonc`로 따로 배포한다. 위 로그인 설정 세 개는 이 Worker의 시크릿으로만 등록한다. 세션 키는 운영과 구분한다. PR Worker에는 복호화 키나 GitHub App 자격 증명을 넣지 않는다.

### 실행과 접근 범위

- API 요청과 WebSocket 연결 때마다 GitHub에서 운영진 자격을 확인한다. 소유자만 대화를 읽고 작업을 요청하거나 중단할 수 있다. 관리자 열람은 이후 단계에서 감사 로그와 함께 추가한다.
- 질문과 답변은 D1에 저장한다. 세션별 Agent에서 실행 단계를 기록하고 WebSocket으로 변경 사실만 알린다. 새로고침과 재접속 시 서버에서 목록과 대화를 다시 읽는다.
- 한 사용자당 동시에 두 작업까지 허용한다. UTC 기준 조직 일일 한도는 10,000 Neurons다. 작업당 최대 사용량 추정치 1,500 Neurons를 먼저 예약한다. 확인된 사용량은 올림해 정산한다. 호출 전에 실패하면 전액 해제하고, 추론 비용이 불명확하면 예약량을 유지한다.
- 익명으로 조회한 DaleStudy 공개 저장소 목록의 첫 100개 중 질문마다 최대 두 곳을 조사한다. GitHub의 익명 요청 한도에 영향을 받는다. 근거 링크는 조사 시점의 기본 브랜치를 가리킨다.
