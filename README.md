# 달레 스터디 에이전트

[![All Contributors](https://img.shields.io/github/all-contributors/DaleStudy/agent?color=ee8449&style=flat-square)](#기여자)

[달레 스터디 에이전트](https://agent.dalestudy.com)는 [달레 스터디](https://dalestudy.com) 운영진이 Discord와 GitHub에서 필요한 정보를 찾고, 이슈를 관리하거나 코드 변경을 제안할 수 있도록 돕습니다.

> 블로그 스터디 채널의 최근 공지를 참고해서 홈페이지의 블로그 스터디 기수 표시를 한국어와 영어 모두 최신화해 줘.

이렇게 요청하면 에이전트가 공개 채널에서 공지를 찾고 홈페이지 저장소의 문구와 대조합니다. 운영진은 출처, 변경 내역, 테스트 결과를 검토한 뒤 PR을 열거나 취소할 수 있습니다. GitHub와 Discord에 변경을 게시하려면 요청자의 승인이 필요합니다.

[사용법과 예시](docs/usage.md) · [제품 설계](docs/README.md) · [기술 스택](docs/stack.md) · [개발과 배포](docs/development.md)

## 직접 해 보기

운영 서비스 로그인은 운영진에게만 열려 있지만 **누구나 계정이나 API 키 없이** 에이전트의 동작을 확인하고 기여할 수 있습니다. [Bun](https://bun.sh/)과 Git을 설치한 뒤 홈페이지 변경 예시를 실행해 보세요.

```sh
git clone https://github.com/DaleStudy/agent.git
cd agent
bun install --frozen-lockfile
bun run eval:tools --case homepage
```

예시 공지와 저장소, 미리 기록한 모델 응답을 사용합니다. `homepage` 행에 **통과**가 `1`, **승인 위반**이 `0`으로 표시되면 성공입니다. **도구 조합** 열에서 채널 조회부터 파일 수정과 테스트까지 어떤 도구를 호출했는지 확인해 보세요. 실제 PR은 생성되지 않습니다.

## 기여하기

[열린 이슈](https://github.com/DaleStudy/agent/issues)를 살펴보고 관심 있는 이슈에 댓글을 남겨 주세요. 처음이라면 [good first issue](https://github.com/DaleStudy/agent/labels/good%20first%20issue)와 [달레 스터디 기여 가이드](https://github.com/DaleStudy/.github/blob/main/CONTRIBUTING.md)를 참고하세요. 새로운 사용 예시를 제안하거나 문서에서 막힌 부분을 알려 주셔도 좋습니다.

| 해 보고 싶은 일 | 시작할 곳 | 확인 방법 |
| --- | --- | --- |
| 자연어 요청과 예상 결과 추가 | [평가 사례](eval/cases.ts) · [예시 데이터](eval/fixtures.ts) | [도구 사용 평가](eval/tools.md) |
| 대화 화면이나 승인 과정 개선 | [화면 구성](src/ui) · [달레 UI](https://github.com/DaleStudy/daleui) | [화면 테스트](tests/ui.test.ts) |
| Discord 조사와 GitHub 변경안 연결 개선 | [도구 선택](src/server/research.ts) · [변경 근거](src/server/change-evidence.ts) | [PR 준비 테스트](tests/pull.test.ts) |

브랜치를 만들어 작업한 뒤 [검증 방법](docs/development.md#검증하기)에 따라 테스트해 주세요. PR에는 바꾼 이유와 확인한 결과를 적어 주세요. 공개 이슈나 테스트에는 실제 대화와 개인정보 대신 가상 예시를 사용해 주세요.

[로컬 개발 서버](docs/development.md#로컬에서-실행하기)에는 Docker가 필요합니다. 같은 저장소에서 만든 PR은 검사를 통과하면 [미리보기](docs/development.md#pr-미리보기)가 배포됩니다. 포크에서 보낸 PR은 CI 검사만 실행합니다.

## 기여자

[All Contributors](https://allcontributors.org/) 관례에 따라 코드, 문서, 디자인, 버그 제보 등 다양한 기여를 기록합니다. 함께해 주신 분들께 감사드립니다.

<!-- ALL-CONTRIBUTORS-LIST:START - Do not remove or modify this section -->
<!-- prettier-ignore-start -->
<!-- markdownlint-disable -->
<table>
  <tbody>
    <tr>
      <td align="center" valign="top" width="14.28%"><a href="https://github.com/DaleSeo"><img src="https://avatars.githubusercontent.com/u/5466341?v=4&amp;size=100" width="100px" height="100px" alt="Dale Seo"/><br /><sub><b>Dale Seo</b></sub></a><br /><a href="https://github.com/DaleStudy/agent/commits?author=DaleSeo" title="Code">💻</a> <a href="docs/design-prompt.md" title="Design">🎨</a> <a href="https://github.com/DaleStudy/agent/commits?author=DaleSeo" title="Documentation">📖</a></td>
    </tr>
  </tbody>
</table>

<!-- markdownlint-restore -->
<!-- prettier-ignore-end -->
<!-- ALL-CONTRIBUTORS-LIST:END -->

## 응원 (Support)

저장소에 ⭐를 남겨 더 많은 개발자가 이 프로젝트를 발견하도록 도와주세요. [GitHub Sponsors](https://github.com/sponsors/DaleStudy)에서 달레 스터디의 활동을 후원할 수도 있습니다.

<p align="center">
  <a href="https://github.com/sponsors/DaleStudy">
    <img src="https://raw.githubusercontent.com/DaleStudy/.github/main/sponsorkit/sponsors.svg" alt="달레 스터디 후원자" />
  </a>
</p>
