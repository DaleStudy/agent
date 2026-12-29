# 달레 스터디 에이전트

[![All Contributors](https://img.shields.io/github/all-contributors/DaleStudy/agent?color=ee8449&style=flat-square)](#기여자)

[달레 스터디 에이전트](https://agent.dalestudy.com)는 [달레 스터디](https://dalestudy.com) 운영진이 Discord와 GitHub에서 필요한 정보를 찾고, 이슈를 관리하거나 코드 변경을 제안할 수 있도록 돕습니다.

> 블로그 스터디 채널의 최근 공지를 참고해서 홈페이지의 블로그 스터디 기수 표시를 한국어와 영어 모두 최신화해 줘.

이렇게 요청하면 에이전트가 공개 채널에서 공지를 찾고 홈페이지 저장소의 문구와 대조합니다. 운영진은 출처, 변경 내역, 테스트 결과를 검토한 뒤 PR을 열거나 취소할 수 있습니다. GitHub와 Discord에 변경을 게시하려면 요청자의 승인이 필요합니다.

운영 서비스와 PR 미리보기에는 달레 스터디 운영진만 로그인할 수 있습니다.

[사용법과 예시](docs/usage.md) · [제품 설계](docs/README.md) · [기술 스택](docs/stack.md) · [개발과 배포](docs/development.md)

## 기여하기

[열린 이슈](https://github.com/DaleStudy/agent/issues)를 살펴보고 관심 있는 이슈에 댓글을 남겨 주세요. 처음이라면 [good first issue](https://github.com/DaleStudy/agent/labels/good%20first%20issue)와 [달레 스터디 기여 가이드](https://github.com/DaleStudy/.github/blob/main/CONTRIBUTING.md)를 참고하세요. 새로운 사용 예시를 제안하거나 문서에서 막힌 부분을 알려 주셔도 좋습니다.

| 해 보고 싶은 일 | 시작할 곳 | 확인 방법 |
| --- | --- | --- |
| 자연어 요청과 예상 결과 추가 | [평가 사례](eval/cases.ts) · [예시 데이터](eval/fixtures.ts) | [도구 사용 평가](eval/tools.md) |
| 대화 화면이나 승인 과정 개선 | [화면 구성](src/ui) · [달레 UI](https://github.com/DaleStudy/daleui) | [화면 테스트](tests/ui.test.ts) |
| Discord 조사와 GitHub 변경안 연결 개선 | [도구 선택](src/server/research.ts) · [변경 근거](src/server/change-evidence.ts) | [PR 준비 테스트](tests/pull.test.ts) |

### 변경 사항 확인하기

**실제 화면과 AI 응답은 [PR 미리보기](docs/development.md#pr-미리보기)에서 확인합니다.** 이 저장소의 브랜치에서 `main`으로 PR을 보내면 CI 통과 후 미리보기가 배포됩니다. 운영진은 PR의 `preview` 배포 링크에서 로그인한 뒤 **미리보기 · 모의 실행** 표시를 확인해 주세요.

포크에서 보낸 PR에는 미리보기가 배포되지 않습니다. 미리보기를 이용할 수 없다면 PR 본문에 **테스트할 요청과 기대 결과**를 적어 운영진에게 확인을 요청해 주세요. 실제 대화나 개인정보는 가상 예시로 바꿔 주세요.

[자동화 테스트](docs/development.md#검증하기)와 [기록된 응답을 이용한 평가](eval/tools.md)는 운영진 계정이나 API 키 없이도 실행할 수 있습니다.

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
