import { parse } from "yaml";
import { z } from "zod";
import type { Source } from "../protocol";
import type { Reader } from "./issue-draft";

const option = z.object({ label: z.string(), required: z.boolean().optional() });
const field = z.object({
  type: z.enum(["input", "textarea", "checkboxes", "dropdown", "markdown"]),
  attributes: z.object({
    label: z.string().optional(),
    description: z.string().optional(),
    value: z.string().optional(),
    multiple: z.boolean().optional(),
    options: z.array(z.union([z.string(), option])).optional(),
  }),
  validations: z.object({ required: z.boolean().optional() }).optional(),
});
const schema = z.object({
  name: z.string().min(1),
  description: z.string().min(1),
  title: z.string().optional(),
  body: z.array(field).min(1),
});
type Form = z.infer<typeof schema> & { source: string; markdown?: string };
const fallback: Form = {
  source: "기본 구성",
  name: "작업 제안",
  description: "달레 스터디",
  body: ["배경", "할 일", "완료 조건"].map((label) => ({
    type: "textarea",
    attributes: { label },
    validations: { required: true },
  })),
};

function template(source: string, text: string): Form | undefined {
  const md = /^---\r?\n([\s\S]+?)\r?\n---\r?\n([\s\S]*)/.exec(text);
  const data = parse(md ? md[1] : text, { maxAliasCount: 0 });
  if (md && typeof data?.name === "string" && data.about)
    return {
      source,
      name: data.name,
      description: data.about,
      title: data.title,
      markdown: md[2],
      body: [{ type: "textarea", attributes: { label: "본문" }, validations: { required: true } }],
    };
  const result = schema.safeParse(data);
  if (result.success && result.data.body.every((f) => f.type === "markdown" || f.attributes.label))
    return { ...result.data, source };
}

async function load(
  repo: { name: string; default_branch: string },
  github: Reader,
  inherited = false,
) {
  const branch = repo.default_branch.split("/").map(encodeURIComponent).join("/");
  const tree = await github(`repos/DaleStudy/${repo.name}/git/trees/${branch}?recursive=1`);
  if (!tree.ok) throw new Error("양식 목록 조회 실패");
  const { tree: files, truncated } = await tree.json<{
    tree: { path: string; type: string; size: number }[];
    truncated?: boolean;
  }>();
  if (truncated) throw new Error("양식 목록 미완료");
  const forms: Form[] = [];
  const guides: (Source & { content: string })[] = [];
  let configured = false,
    blank = true;
  for (const file of files) {
    const path = file.path;
    const guide = /^(?:\.github\/|docs\/)?(?:AGENTS|CONTRIBUTING)\.md$/i.test(path);
    if (inherited && /AGENTS\.md$/i.test(path)) continue;
    if (
      file.type !== "blob" ||
      (!guide && !/^\.github\/ISSUE_TEMPLATE\/[^/]+\.(ya?ml|md)$/i.test(path))
    )
      continue;
    if (file.size > 64000) throw new Error("양식 또는 기여 가이드 크기 초과");
    const filePath = `${branch}/${path.split("/").map(encodeURIComponent).join("/")}`;
    const response = await github(`DaleStudy/${repo.name}/${filePath}`, {
      host: "raw.githubusercontent.com",
    });
    if (!response.ok) throw new Error("양식 조회 실패");
    const text = await response.text();
    if (guide) {
      guides.push({
        title: `${repo.name}/${path}`,
        url: `https://github.com/DaleStudy/${repo.name}/blob/${filePath}`,
        content: text.slice(0, 3600),
      });
      continue;
    }
    try {
      if (/\/config\.ya?ml$/i.test(path)) {
        const config = parse(text, { maxAliasCount: 0 });
        configured =
          typeof config?.blank_issues_enabled === "boolean" || Array.isArray(config?.contact_links);
        blank = config?.blank_issues_enabled !== false;
      } else {
        const form = template(`${repo.name}/${path}`, text);
        if (form) forms.push(form);
      }
    } catch {
      /* Invalid YAML isn't an issue form. */
    }
  }
  return { forms, guides, configured, blank };
}

export async function issueRules(
  repo: { name: string; default_branch: string },
  common: typeof repo | undefined,
  github: Reader,
) {
  const own = await load(repo, github);
  const selected =
    !own.forms.length && !own.configured && common && repo.name !== common.name
      ? await load(common, github, true)
      : own;
  return {
    forms: selected.forms.length ? selected.forms : selected.blank ? [fallback] : [],
    guides: selected === own ? own.guides : [...own.guides, ...selected.guides],
  };
}

export function renderForm(form: Form, answers: Record<string, string | string[]>) {
  const missing: string[] = [],
    sections: string[] = [];
  for (const { type, attributes: a, validations } of form.body) {
    if (!a.label || type === "markdown") continue;
    const answer = Object.hasOwn(answers, a.label) ? answers[a.label] : "";
    let value = Array.isArray(answer)
      ? answer
          .map((item) => item.trim())
          .filter(Boolean)
          .map((item) => (a.label === "완료 조건" && !/^[-*] /.test(item) ? `- [ ] ${item}` : item))
          .join("\n")
      : answer.trim();
    if (type === "dropdown" || type === "checkboxes") {
      const selected = Array.isArray(answer) ? answer : [answer];
      const options = a.options ?? [];
      const labels = options.map((o) => (typeof o === "string" ? o : o.label));
      const valid = selected.filter((v) => labels.includes(v));
      if (
        options.some((o) => typeof o !== "string" && o.required && !valid.includes(o.label)) ||
        (!a.multiple && type === "dropdown" && valid.length > 1)
      ) {
        missing.push(a.label);
        continue;
      }
      value =
        type === "checkboxes" && valid.length
          ? labels.map((l) => `- [${valid.includes(l) ? "x" : " "}] ${l}`).join("\n")
          : valid.join(", ");
    }
    if (!value || /^(_No response_|N\/A|미입력|미정|없음|null)$/i.test(value)) {
      if (validations?.required) missing.push(a.label);
    } else sections.push(form.markdown !== undefined ? value : `### ${a.label}\n\n${value}`);
  }
  return { missing, body: sections.join("\n\n") };
}
