import { getAgentByName } from "agents";
import type { Bindings } from "./api";
import { Store } from "./store";

export async function purgeExpired(env: Bindings) {
  const store = new Store(env.DB);
  await env.DB.prepare("DELETE FROM discord_states WHERE expires<=?").bind(Date.now()).run();
  const failed = [];
  for (const { id } of await store.expired()) {
    try {
      for (;;) {
        const page = await env.PATCHES.list({ prefix: `${id}/`, limit: 500 });
        if (page.objects.length) await env.PATCHES.delete(page.objects.map((item) => item.key));
        if (!page.truncated) break;
      }
      const agent = await getAgentByName(env.SESSIONS, id);
      await agent.destroy();
      await store.purge(id);
    } catch {
      failed.push(id);
    }
  }
  if (failed.length) throw new Error(`${failed.length}개 세션 정리 실패`);
}
