# 개발과 배포

## PR 미리보기

[PR 워크플로](../.github/workflows/pr.yml)가 빌드, 타입 검사, 린트와 테스트를 실행한다. 같은 저장소에서 사용자가 `main`으로 보낸 PR은 검사 통과 후 `preview` 환경에 배포한다. 포크와 봇이 연 PR에서는 배포를 건너뛴다.

미리보기를 이용할 수 없다면 PR 본문에 테스트할 요청과 기대 결과를 적어 운영진에게 확인을 요청한다. 실제 대화와 개인정보 대신 가상 예시를 쓴다.

1. PR에서 `preview` 배포 링크를 연다. 주소는 `https://dalestudy-agent-pr-<번호>.dalestudy.workers.dev`다.
2. 운영진 GitHub 계정으로 로그인하고 화면 상단에 **미리보기 · 모의 실행** 표시가 있는지 확인한다.
3. **새 작업 세션**에서 PR에 적힌 요청을 실행한다. 예를 들어 “디자인시스템 채널에서 논의한 버튼 문제와 해결 계획을 출처와 함께 요약해 줘”라고 요청하면 키보드 포커스 테두리 문제와 접근성 테스트 계획을 예시 대화에서 확인할 수 있다.
4. 응답과 출처를 기대 결과와 비교한다. 게시 흐름을 바꿨다면 승인 전 변경안, 취소, 모의 실행 결과도 확인한다.

미리보기에서 Workers AI와 GitHub 공개 자료 조회는 실제로 동작한다. Discord 공개 채널과 공개 스레드도 실제로 조회한다. GitHub와 Discord에 게시하는 작업은 모의 실행한다. 운영 환경과 별도로 PR마다 Worker, D1, R2 버킷, 세션과 Sandbox를 할당한다. Sandbox 컨테이너는 작업 직후 종료하지만 PR을 닫아도 배포 리소스는 자동 삭제되지 않는다.

## 검증하기

[Bun](https://bun.sh/)과 Git을 설치한다. Sandbox 테스트에는 Python 3가 필요하다. 기본 테스트에는 운영진 계정, API 키, Docker가 필요하지 않다. 빌드는 Sandbox 컨테이너 이미지도 만들므로 Docker 엔진과 Buildx가 필요하다.

저장소 루트에서 [CI](../.github/workflows/pr.yml)와 같은 순서로 검사한다. 새로 복제했다면 타입 검사 전에 빌드를 실행해 라우트 트리를 생성한다.

```sh
bun install --frozen-lockfile
bun run build
bun run typecheck
bun run lint
bun run test
python3 -B -m unittest discover -s tests -p "*_test.py"
```

Vitest에서 GitHub와 모델 호출을 모의하고 Cloudflare 로컬 런타임에서 D1, 세션별 Durable Object, WebSocket을 검사한다.

도구 선택이나 프롬프트를 바꿨다면 [평가 사례](../eval/cases.ts)를 추가하고 [도구 사용 평가](../eval/tools.md)를 실행한다. 기본 명령인 `bun run eval:tools`는 예시 데이터와 미리 기록한 모델 응답을 재생한다.

배포 구성은 [`cloudflare.config.ts`](../cloudflare.config.ts)에 있다. 바꿨다면 빌드 후 `bunx cf deploy --prebuilt --dry-run`으로 운영 설정을 확인한다. PR 미리보기 설정은 `PR_NUMBER=<PR 번호> bun run build --mode pr`로 빌드해 확인한다.

## 로컬에서 실행하기

인증 설정 없이 개발 서버를 실행하면 로그인 화면까지만 확인할 수 있다. 실제 대화에는 운영진 로그인과 Workers AI 연결이 필요하다.

개발 서버가 Sandbox 컨테이너를 준비하므로 먼저 Docker 엔진을 실행한다. 저장소 루트에서 다음 명령을 실행하고 터미널에 표시되는 로컬 주소를 연다.

```sh
bun install --frozen-lockfile
bun run db:local
bun run dev
```

실제 로그인은 GitHub App의 `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`과 32바이트 난수를 Base64로 인코딩한 `SESSION_SECRET`을 Worker에 제공해야 한다. 비밀 값은 파일이나 저장소에 남기지 않는다. 로그인에는 조직 멤버 읽기 권한이 필요하다. 실제 이슈 등록에는 저장소 Issues 쓰기, 운영 보드 등록에는 조직 Projects 쓰기 권한이 추가로 필요하다. 로컬에서 실제 로그인 후 승인하면 GitHub에 반영된다. 접속한 호스트의 `/auth/callback` 주소를 앱에 등록한다.

`bun run dev --mode remote`는 Workers AI를 연결한다. 실제 추론에는 Cloudflare 계정 사용량이 발생한다.

## 미리보기 배포 설정

Sandbox를 포함한 배포에는 Docker Buildx와 Cloudflare Containers, R2 접근 권한이 필요하다. 자동 배포에는 저장소 변수 `WORKERS_SUBDOMAIN=dalestudy`와 조직의 Actions 시크릿 `CLOUDFLARE_API_TOKEN` 접근 권한이 필요하다. 로컬에서는 `bunx cf auth login`으로 로그인하고 jq를 설치한 뒤 검토한 커밋에서 `bun run preview <PR 번호>`를 실행한다.

### 미리보기 로그인

GitHub App에는 `https://dalestudy-agent-login.dalestudy.workers.dev/auth/callback` 하나를 미리보기용 콜백으로 등록한다. 로그인 Worker는 PR 번호로 복귀 주소를 만들고 해당 PR의 호스트에 묶인 쿠키로 OAuth 상태를 검증한다. 공개 콜백은 로그인 코드와 상태만 전달한다. 토큰 교환과 운영진 확인은 서비스 바인딩 `LOGIN`으로만 호출한다.

로그인 Worker는 신뢰하는 커밋에서 `bun run build --mode login && bunx cf deploy --prebuilt`로 따로 배포한다. 위 로그인 설정 세 개는 이 Worker의 시크릿으로만 등록한다. 세션 키는 운영과 구분한다. PR Worker에는 복호화 키나 GitHub App 자격 증명을 넣지 않는다.

## 운영 배포

`main`에 병합하면 CI 검사를 통과한 커밋에서 [배포 스크립트](../scripts/production.sh)를 실행한다. 운영 D1 마이그레이션이 성공하면 Worker와 컨테이너를 배포한다. 운영 Worker, D1, R2의 이름은 각각 `dalestudy-agent`다. GitHub App에 `https://agent.dalestudy.com/auth/callback`을 등록하고 운영 Worker에 로그인 시크릿 세 개를 별도로 설정한다. 운영에서 승인한 변경은 GitHub에 실제로 반영된다.

## 실행과 접근 범위

- API 요청과 WebSocket 연결 때마다 GitHub에서 운영진 자격을 확인한다. 소유자만 작업을 요청하고 세션을 관리할 수 있다. 운영진 중 조직 Owner는 관리자 화면에서 사유를 남기고 대화와 실행 내역을 열람하거나 실행을 중단할 수 있다. 사용자, 시간, 대상, 사유와 동작을 기록한다.
- 관리자는 월별 요청 유형, 저장소, 결과, 도구 오류, Sandbox 실행 시간과 모델 사용량을 확인할 수 있다. 비용은 [Workers AI 요금](https://developers.cloudflare.com/workers-ai/platform/pricing/)을 적용한 무료량 차감 전 추정치다.
- 질문과 답변은 D1에 저장한다. 세션별 Agent에서 실행 단계를 기록하고 WebSocket으로 변경 사실만 알린다. 새로고침과 재접속 시 서버에서 목록과 대화를 다시 읽는다.
- 한 사용자당 동시에 두 작업까지 허용한다. UTC 기준 조직 일일 한도는 10,000 Neurons다. 작업당 최대 사용량 추정치 1,500 Neurons를 먼저 예약한다. 확인된 사용량은 올림해 정산한다. 호출 전에 실패하면 전액 해제하고, 추론 비용이 불명확하면 예약량을 유지한다.
- 로그인한 사용자의 권한으로 DaleStudy 공개 저장소 목록을 가져오고 실패 시 익명 조회로 재시도한다. 첫 100개 중 질문마다 최대 두 곳을 조사한다. 과거 논의는 닫힌 이슈와 댓글도 검색한다. 파일 목록과 이슈, 리뷰 조회 중 GitHub 익명 요청 한도를 소진하면 운영진 자격과 저장소 공개 여부를 재확인하고 허용한 조회만 로그인 권한으로 한 번 더 시도한다. 원본 파일은 계속 익명으로 읽는다. 근거 링크는 조사 시점의 기본 브랜치를 가리킨다.

## 비공개 Discord 조사 검증

PR 미리보기에서 **계정과 설정**을 열고 가상 운영진을 선택한다. 새 작업에서 **비공개 자료 사용**을 켜고 홈페이지 최신화 예시를 실행한다. 2기 종료와 3기 예정이 구분되고 모집 중으로 표시되지 않는지 확인한다. 공개할 사실을 선택해 공개 저장소의 변경안을 검토하고 취소한다. 연결을 끊고 일반 회원으로 다시 연결하면 같은 예시에서 운영진 채널의 출처가 보이지 않아야 한다.

`bun eval/private.ts`는 가상 Discord·GitHub·저장소에서 두 계정의 결과와 미승인 호출을 검사한다. `--live`는 [도구 평가](../eval/tools.md)와 같은 인증으로 모델만 실제 호출한다. 가입, 권한 회수, 관리자 열람, 연동 취소와 만료는 Worker 테스트에서 검사한다.

운영과 미리보기는 DaleStudy 앱을 함께 쓴다. Discord Developer Portal에서 **Public Client** 설정은 그대로 두고 Redirects에 `https://agent.dalestudy.com/api/discord/callback`을 등록한다. GitHub 저장소 변수 `DISCORD_CLIENT_ID`에 앱 ID를 넣는다. [PKCE](https://docs.discord.com/developers/topics/oauth2)와 `identify`로 본인을 확인하고 사용자 토큰은 저장하거나 갱신하지 않는다.

`dalestudy-agent-discord`는 공개 주소가 없는 내부 Worker다. 운영은 `ProductionDiscord`를 통해 봇을 호출한다. PR에는 `PreviewDiscord`만 연결한다. 이 진입점은 로그인 Worker에서 해당 PR의 GitHub 운영진 자격을 다시 확인하고 Discord 조회와 초안 검토만 허용한다. 실제 계정 연결은 운영 D1에서 PR 번호별로 분리하며, 가상 계정과 대화 기록은 각 PR의 D1에 둔다. 최초 배포 시 [내부 Worker](../scripts/discord.sh)를 먼저 배포한다.

계정을 연결한 사용자가 새 세션에서 **비공개 자료 사용**을 켜면 사용자와 봇이 모두 읽을 수 있는 채널을 조사한다. 실제 환경에서 검증할 때는 비민감 예시 메시지 링크를 지정한다. 비공개 조사에서 메시지 링크를 지정하면 해당 메시지 한 건만 조회한다. 게시 직전에 취소하고 원격 변경이 없는지 확인한다.
