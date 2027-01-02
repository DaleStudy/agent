import { bindings, defineConfig, defineContainer, exports, triggers } from "cf/config";

const accountId = "94480614a6df7731f1e4491bdac5c440";
const login = "dalestudy-agent-login";
const discord = "dalestudy-agent-discord";
// 로컬 D1만 가리킨다. `bun run db:local`이 같은 ID로 마이그레이션한다
const localDb = "00000000-0000-4000-8000-000000000000";
const discordClientId = process.env.DISCORD_CLIENT_ID?.match(/^[0-9]{15,20}$/)?.[0];
const discordClient = discordClientId ? bindings.text(discordClientId) : undefined;

export default defineConfig(({ mode }) => {
  if (mode === "login") {
    return {
      accountId,
      worker: {
        name: login,
        entrypoint: "src/preview-login.ts",
        compatibilityDate: "2026-08-01",
        workersDev: true,
        previewUrls: false,
      },
    };
  }
  if (mode === "discord") {
    return {
      accountId,
      worker: {
        name: discord,
        entrypoint: "src/discord-worker.ts",
        compatibilityDate: "2026-12-01",
        compatibilityFlags: ["nodejs_compat"],
        workersDev: false,
        previewUrls: false,
        env: {
          LOGIN: bindings.worker({ worker: login, exportName: "PreviewLogin" }),
          DB: bindings.d1({ name: "dalestudy-agent" }),
          DISCORD_CLIENT_ID: discordClient,
        },
      },
    };
  }

  const preview = mode === "pr";
  const production = mode === "production";
  const pr = process.env.PR_NUMBER;
  if (preview && !/^[1-9][0-9]{0,9}$/.test(pr ?? "")) throw new Error("PR_NUMBER is required");
  const deployed = preview || production;
  const name = preview ? `dalestudy-agent-pr-${pr}` : "dalestudy-agent";
  const sandbox = defineContainer({
    name: `${name}-sandbox`,
    schedulingPolicy: "durable-object",
    images: { sandbox: { dockerfile: "./Dockerfile" } },
  });
  return {
    accountId,
    worker: {
      name,
      entrypoint: "src/server.ts",
      compatibilityDate: "2026-12-01",
      compatibilityFlags: ["nodejs_compat"],
      ...(deployed && { workersDev: preview, previewUrls: false }),
      ...(production && { domains: ["agent.dalestudy.com"] }),
      triggers: [triggers.scheduled({ schedule: "17 * * * *" })],
      env: {
        AI: bindings.ai(),
        DB: bindings.d1(deployed ? { name } : { id: localDb }),
        PATCHES: bindings.r2({ name: deployed ? name : "agent-local-patches" }),
        SESSIONS: bindings.durableObject({ worker: name, exportName: "ResearchSession" }),
        SANDBOX: bindings.durableObject({ worker: name, exportName: "Sandbox" }),
        PREVIEW: preview && bindings.text("true"),
        LOGIN: preview && bindings.worker({ worker: login, exportName: "PreviewLogin" }),
        DISCORD_READ: preview && bindings.worker({ worker: discord, exportName: "PreviewDiscord" }),
        DISCORD:
          production && bindings.worker({ worker: discord, exportName: "ProductionDiscord" }),
        DISCORD_CLIENT_ID: production && discordClient,
      },
      exports: {
        ResearchSession: exports.durableObject({ storage: "sqlite" }),
        Sandbox: exports.durableObject({ storage: "sqlite", container: sandbox }),
      },
    },
    containers: [sandbox],
  };
});
