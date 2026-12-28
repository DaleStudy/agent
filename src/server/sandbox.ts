import { DurableObject } from "cloudflare:workers";
import { Files } from "@cloudflare/sandbox";

export class Sandbox extends DurableObject {
  async run(request: string) {
    const container = this.ctx.container;
    if (!container) throw new Error("Sandbox 연결을 확인해 주세요.");
    if (!container.running) {
      container.start({
        image: container.images.sandbox,
        enableInternet: true,
        instance: "standard-1",
      });
      await container.setInactivityTimeout(150000);
    }
    const files = new Files(container);
    await files.writeFile("/tmp/action.json", request);
    const process = await container.exec(
      ["sh", "-c", "exec python3 -I /opt/workspace.py < /tmp/action.json"],
      { cwd: "/workspace" },
    );
    const output = await process.output();
    if (output.exitCode !== 0) throw new Error("Sandbox 작업에 실패했어요.");
    return new TextDecoder().decode(output.stdout);
  }
  async close() {
    const container = this.ctx.container;
    if (container?.running) await container.destroy();
  }
}
