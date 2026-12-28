# 작업 세션마다 Durable Object를 두고 코드 실행이 필요할 때 Sandbox를 시작한다

첫 버전부터 운영진이 PR을 열기 전에 변경한 코드를 실행하고 테스트할 수 있어야 한다. 각 작업 세션에 하나의 Durable Object를 할당하고 저장소를 복제하거나 테스트를 실행할 때 해당 세션 전용 Cloudflare Sandbox를 시작한다. 이슈 작성만 하는 세션에서는 컨테이너를 실행하지 않아도 된다.

## 결과

세션 기록과 작업 중인 파일은 수명이 다르다. [컨테이너가 종료되면 작업 디스크가 사라지므로](https://developers.cloudflare.com/sandbox/concepts/lifetime/) 다시 사용할 변경 내역과 기준 커밋을 세션에 보존해야 한다.
