import type { ReactNode } from "react";
import { discordGuild, type Source } from "../protocol";

function trusted(source?: Source) {
  if (!source) return false;
  try {
    const url = new URL(source.url);
    if (url.origin === "https://discord.com" && !url.username && !url.password) {
      const [, root, guild, channel, message, ...rest] = url.pathname.split("/");
      return (
        root === "channels" &&
        guild === discordGuild &&
        /^\d{15,20}$/.test(channel) &&
        (!message || /^\d{15,20}$/.test(message)) &&
        !rest.length &&
        !url.search &&
        !url.hash
      );
    }
    return (
      url.origin === "https://github.com" &&
      !url.username &&
      !url.password &&
      (/^\/DaleStudy\//i.test(url.pathname) ||
        /^\/orgs\/DaleStudy\/projects\/[1-9]\d*$/.test(url.pathname))
    );
  } catch {
    return false;
  }
}
function inline(text: string, sources: Source[]): ReactNode[] {
  const parts = text.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`|\[\d{1,3}\])/g);
  return Array.from(parts.entries(), ([index, part]) => {
    const key = `${index}-${part}`;
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4)
      return <strong key={key}>{part.slice(2, -2)}</strong>;
    if (part.startsWith("`") && part.endsWith("`") && part.length > 1)
      return <code key={key}>{part.slice(1, -1)}</code>;
    const source = sources[Number(part.slice(1, -1)) - 1];
    if (/^\[\d+\]$/.test(part) && trusted(source) && !source.simulated)
      return (
        <a
          key={key}
          className="citation"
          href={source.url}
          target="_blank"
          rel="noreferrer"
          title={source.title}
        >
          {part}
        </a>
      );
    return part;
  });
}

export function Answer({ text, sources }: { text: string; sources: Source[] }) {
  const blocks: ReactNode[] = [];
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const key = `${i}-${line}`;
    if (line.startsWith("```")) {
      const code = [];
      while (++i < lines.length && !lines[i].startsWith("```")) code.push(lines[i]);
      blocks.push(
        <pre key={key}>
          <code>{code.join("\n")}</code>
        </pre>,
      );
    } else if (/^\s*(?:[-*]|\d+\.)\s+/.test(line)) {
      const Tag = /^\s*\d/.test(line) ? "ol" : "ul";
      const marker = Tag === "ol" ? /^\s*\d+\.\s+/ : /^\s*[-*]\s+/;
      const items: ReactNode[] = [];
      while (i < lines.length && marker.test(lines[i])) {
        items.push(
          <li key={`${i}-${lines[i]}`}>{inline(lines[i].replace(marker, ""), sources)}</li>,
        );
        i++;
      }
      i--;
      blocks.push(<Tag key={key}>{items}</Tag>);
    } else if (line.trim()) blocks.push(<p key={key}>{inline(line, sources)}</p>);
  }
  return <div className="answer">{blocks}</div>;
}

export function Sources({ sources }: { sources: Source[] }) {
  const safe = [...sources.entries()].filter(([, source]) => trusted(source));
  if (!safe.length) return null;
  return (
    <details className="sources">
      <summary>출처 {safe.length}개</summary>
      {safe.map(([order, source]) =>
        source.simulated ? (
          <div key={source.url}>
            [{order + 1}] {source.title}
          </div>
        ) : (
          <a key={`${order}-${source.url}`} href={source.url} target="_blank" rel="noreferrer">
            [{order + 1}] {source.title} ↗
          </a>
        ),
      )}
    </details>
  );
}

export function Steps({ steps }: { steps?: string[] }) {
  if (!steps?.length) return null;
  return (
    <details>
      <summary>작업 내역 · {steps.length}단계</summary>
      <ol>
        {Array.from(steps.entries(), ([i, step]) => (
          <li key={`${i}-${step}`}>{step}</li>
        ))}
      </ol>
    </details>
  );
}
