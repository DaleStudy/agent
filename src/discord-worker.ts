import { WorkerEntrypoint } from "cloudflare:workers";
import { type BotEnv, previewDiscord, productionDiscord } from "./server/discord-service";

export default { fetch: () => new Response(null, { status: 404 }) } satisfies ExportedHandler;
export class PreviewDiscord extends WorkerEntrypoint<BotEnv> {
  fetch(request: Request) {
    return previewDiscord(request, this.env);
  }
}
export class ProductionDiscord extends WorkerEntrypoint<BotEnv> {
  fetch(request: Request) {
    return productionDiscord(request, this.env.DISCORD_TOKEN);
  }
}
