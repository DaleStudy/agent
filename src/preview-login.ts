import { WorkerEntrypoint } from "cloudflare:workers";
import type { AuthEnv } from "./server/auth";
import { previewAuth, relay } from "./server/preview-auth";

export default { fetch: relay } satisfies ExportedHandler;
export class PreviewLogin extends WorkerEntrypoint<AuthEnv> {
  fetch(request: Request) {
    return previewAuth(request, this.env);
  }
}
