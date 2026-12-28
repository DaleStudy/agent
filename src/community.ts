export const kinds = [
  "gratitude",
  "publish",
  "ranking",
  "daleui",
  "praise",
  "verify",
  "signup",
] as const;
export type Kind = (typeof kinds)[number];
export const jobs = {
  gratitude: [
    "감사일기",
    "매일 08시",
    "감사일기",
    "오늘 날짜로 공개 스레드를 열어요.",
    "스레드 열기",
  ],
  publish: [
    "블로그 발행 확인",
    "월 09시",
    "블로그 스터디",
    "첫 글 시각을 기준으로 미발행과 지각을 안내해요.",
    "공지 게시",
  ],
  ranking: [
    "블로그 베스트 글 후보",
    "화 09시",
    "운영진",
    "반응과 댓글 점수로 상위 5개를 추려요.",
    "운영진 채널에 게시",
  ],
  daleui: [
    "달레UI 주간 업데이트",
    "토 08시",
    "디자인 시스템",
    "두 저장소와 보드, 대화를 바탕으로 개인별 활동을 요약해요.",
    "업데이트 게시",
  ],
  praise: [
    "리트코드 모범 리뷰",
    "월 09시",
    "리트코드",
    "병합한 풀이에서 좋은 리뷰를 찾아 칭찬해요.",
    "칭찬 게시",
  ],
  verify: [
    "후원 확인과 초대",
    "직접 실행",
    "GitHub · Discord",
    "팀 초대와 역할 부여 조건을 확인해요.",
    "가입 처리",
  ],
  signup: [
    "리트코드 신청 처리",
    "20분마다",
    "스터디 신청",
    "반응이 없는 신청 글을 확인하고 선택한 글에 답해요.",
    "신청 처리",
  ],
} satisfies Record<Kind, string[]>;
export const statuses = {
  ready: "승인 대기",
  running: "실행 중",
  cancelled: "취소됨",
  done: "완료",
  failed: "실패",
  unknown: "결과 확인 필요",
  blocked: "실행 불가",
};
export type Applicant = { github: string; discord: string; team: string; role: string };
export interface Run {
  id: string;
  kind: Kind;
  status: keyof typeof statuses;
  actor: string;
  own: boolean;
  time: number;
  expires: number;
  channel: string;
  reason: string;
  body: string;
  starter?: string;
  title?: string;
  post?: string;
  applicant?: Applicant;
  grant?: { slug: string; roleId: string };
  steps: string[];
  url?: string;
}
export interface Results {
  runs: Run[];
  teams: string[];
}
export function suggestion(text: string): Kind | undefined {
  if (/이슈|풀 리퀘스트|저장소|\bPR\b/i.test(text)) return;
  const value = text.replaceAll(/\s/g, "");
  if (/감사일기/.test(value)) return "gratitude";
  if (/베스트글|블로그.*(순위|후보|랭킹)/.test(value)) return "ranking";
  if (/블로그.*(발행|지각|경고)/.test(value)) return "publish";
  if (/(달레|dale)ui.*(업데이트|주간|요약)/i.test(value)) return "daleui";
  if (/모범리뷰|리뷰칭찬/.test(value)) return "praise";
  if (/후원확인|팀초대|^\/verify/.test(value)) return "verify";
  if (/리트코드.*(가입|신청)/.test(value)) return "signup";
}
