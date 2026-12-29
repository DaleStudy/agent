import { Button } from "daleui";
import { useState } from "react";
import type { IssueProposal, Overview, ReleaseChoice } from "../protocol";
import type { ReviewActions } from "./IssueCard";
import { request } from "./session";

export function DiscordAccount({ overview, refresh }: { overview: Overview; refresh: () => void }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const account = overview.discordAccount;
  async function connect(choice?: "allowed" | "limited") {
    if (
      account &&
      !window.confirm(
        "연결을 해제하면 이전 비공개 세션을 다시 열거나 승인할 수 없어요. 해제할까요?",
      )
    )
      return;
    setPending(true);
    setError("");
    try {
      const result = await request<{ url?: string }>(
        account
          ? "/api/discord/unlink"
          : choice
            ? "/api/discord/link?virtual"
            : "/api/discord/link",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ account: choice }),
        },
      );
      if (result.url) window.location.assign(result.url);
      else refresh();
    } catch {
      setError("Discord 계정을 연결하지 못했어요. 다시 시도해 주세요.");
    } finally {
      setPending(false);
    }
  }
  if (!account && !overview.canLink) return null;
  return (
    <div className="discordAccount">
      {account ? (
        <>
          <small>
            Discord ·{" "}
            {account === "allowed"
              ? "가상 운영진"
              : account === "limited"
                ? "가상 일반 회원"
                : account}
          </small>
          <Button size="sm" variant="ghost" disabled={pending} onClick={() => connect()}>
            연결 해제
          </Button>
        </>
      ) : overview.preview ? (
        <>
          {overview.liveLink && (
            <Button size="sm" variant="outline" disabled={pending} onClick={() => connect()}>
              Discord 계정 연결
            </Button>
          )}
          <small>가상 Discord 계정 연결</small>
          <Button size="sm" variant="outline" disabled={pending} onClick={() => connect("allowed")}>
            운영진
          </Button>
          <Button size="sm" variant="outline" disabled={pending} onClick={() => connect("limited")}>
            일반 회원
          </Button>
        </>
      ) : (
        <Button size="sm" variant="outline" disabled={pending} onClick={() => connect()}>
          Discord 계정 연결
        </Button>
      )}
      {account && !overview.canResearch && (
        <small>Discord 연결 상태를 확인할 수 없어요. 잠시 후 다시 시도해 주세요.</small>
      )}
      {error && <small role="alert">{error}</small>}
    </div>
  );
}

export function FactReview({
  issue,
  current,
  busy,
  onPrepare,
  onDecision,
}: ReviewActions & { issue: IssueProposal; current: boolean }) {
  const [selected, setSelected] = useState<number[]>([]);
  const [repo, setRepo] = useState(issue.repo);
  const [kind, setKind] = useState<ReleaseChoice["kind"]>(
    repo === "dalestudy.com" ? "pr" : "issue",
  );
  if (issue.state === "cancelled") return <small>공개 준비를 취소했어요.</small>;
  if (!current || !issue.revision) return null;
  const revision = issue.revision;
  return (
    <section className="issueCard disclosure" id="current-issue" tabIndex={-1}>
      <strong>공개해도 되는 사실을 선택하세요</strong>
      <small>
        위 링크에서 원문을 확인하세요. 선택한 내용만 GitHub 검색과 변경안 준비에 사용해요. 실제 게시
        전에 한 번 더 검토합니다.
      </small>
      {issue.facts?.map((fact, i) => (
        <label key={fact}>
          <input
            type="checkbox"
            checked={selected.includes(i)}
            disabled={busy}
            onChange={(e) =>
              setSelected(e.target.checked ? [...selected, i] : selected.filter((n) => n !== i))
            }
          />
          {fact}
        </label>
      ))}
      <div className="issueRow">
        <label>
          DaleStudy/
          <input
            aria-label="공개 저장소"
            placeholder="저장소 이름"
            value={repo}
            disabled={busy}
            onChange={(e) => setRepo(e.target.value)}
          />
        </label>
        <select
          aria-label="준비할 작업"
          value={kind}
          disabled={busy}
          onChange={(e) => setKind(e.target.value === "pr" ? "pr" : "issue")}
        >
          <option value="issue">이슈</option>
          <option value="pr">PR</option>
        </select>
      </div>
      <div className="issueRow">
        <Button
          disabled={busy || !selected.length || !repo.trim()}
          onClick={() => onPrepare?.({ repo: repo.trim(), kind, selected, revision })}
        >
          공개 범위 확인 후 {kind === "pr" ? "PR" : "이슈"} 준비
        </Button>
        <Button variant="ghost" disabled={busy} onClick={() => onDecision?.("cancel")}>
          취소
        </Button>
      </div>
    </section>
  );
}
