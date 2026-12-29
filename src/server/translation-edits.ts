import { z } from "zod";

const revision = z.object({
  title: z.string(),
  body: z.string(),
  edits: z
    .array(
      z.object({
        id: z.number().int().positive(),
        value: z
          .string()
          .trim()
          .min(1)
          .max(500)
          .regex(/^[^\r\n]+$/),
      }),
    )
    .max(40),
});

export function translations(files: Record<string, string | null>) {
  const rows: { path: string; old: string; key: string; value: string }[] = [];
  for (const [path, content] of Object.entries(files)) {
    if (!content || !/(?:^|\/)(?:i18n|locales|translations)\/.*\.(?:tsx?|jsx?|json)$/i.test(path))
      continue;
    for (const match of content.matchAll(
      /^[ \t]*("[^"\n]+"|[\w$]+)[ \t]*:\s*("(?:[^"\\\n]|\\.)*")[ \t]*,?[ \t]*$/gm,
    )) {
      const old = match[0].trimEnd();
      const key = match[1].replaceAll('"', "");
      if (/^(?:id|url|href|slug|icon|src|path|color|tone|tagTone|className)$/i.test(key)) continue;
      let value: string;
      try {
        value = JSON.parse(match[2]);
      } catch {
        continue;
      }
      if (!value || value.length > 500 || /^(?:https?:|\/)/.test(value)) continue;
      rows.push({ path, old, key, value });
    }
  }
  if (!rows.length) return;
  return {
    choices: rows.map(({ path, key, value }, i) => [i + 1, path, key, value]),
    resolve(input: unknown) {
      const draft = revision.safeParse(input).data;
      if (!draft || new Set(draft.edits.map((e) => e.id)).size !== draft.edits.length) return;
      const edits = [];
      for (const { id, value } of draft.edits) {
        const row = rows[id - 1];
        if (!row || row.value === value) return;
        edits.push({
          path: row.path,
          old: row.old,
          new: row.old.replace(/"(?:[^"\\]|\\.)*"(?=,?$)/, () => JSON.stringify(value)),
        });
      }
      return { ...draft, edits };
    },
  };
}
