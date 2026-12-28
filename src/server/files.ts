import { Buffer } from "node:buffer";
import type { Attachment } from "../protocol";

export type Upload = { meta: Attachment; bytes: Uint8Array };
export const fileKey = (session: string, id: string) => `${session}/files/${id}`;
export async function uploads(request: Request) {
  if (Number(request.headers.get("Content-Length")) > 5 * 1024 * 1024) throw new Error();
  const form = await request.formData();
  const values = form.getAll("files");
  if (!values.length || values.length > 4) throw new Error();
  const files: Upload[] = [];
  let total = 0;
  for (const value of values) {
    if (
      typeof value === "string" ||
      !value.size ||
      value.size > 2 * 1024 * 1024 ||
      total + value.size > 4 * 1024 * 1024
    )
      throw new Error();
    total += value.size;
    const bytes = new Uint8Array(await value.arrayBuffer());
    const signature = Buffer.from(bytes.subarray(0, 12)).toString("hex");
    const type = signature.startsWith("89504e470d0a1a0a")
      ? "image/png"
      : signature.startsWith("ffd8ff")
        ? "image/jpeg"
        : /^52494646.{8}57454250/.test(signature)
          ? "image/webp"
          : "text/plain";
    if (type === "text/plain") {
      if (
        !/\.(txt|md|log|json|csv|yaml|yml|ts|js|py|css|html)$/i.test(value.name) ||
        value.size > 65536 ||
        bytes.includes(0)
      )
        throw new Error();
      new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    }
    files.push({
      bytes,
      meta: { type, size: value.size, id: crypto.randomUUID(), name: value.name.slice(-128) },
    });
  }
  return { id: form.get("id"), text: form.get("text"), files };
}
export async function materials(bucket: R2Bucket, session: string, files: Attachment[]) {
  const images: string[] = [];
  let text = "";
  for (const f of files) {
    const object = await bucket.get(fileKey(session, f.id));
    if (!object) throw new Error("첨부 파일을 찾을 수 없어요.");
    if (f.type === "text/plain")
      text += `\n${f.name}\n${(await object.text()).slice(0, Math.floor(5000 / files.length))}`;
    else
      images.push(
        `data:${f.type};base64,${Buffer.from(await object.arrayBuffer()).toString("base64")}`,
      );
  }
  return { images, text };
}
