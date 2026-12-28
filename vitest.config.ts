import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
export default defineConfig({
  test: {
    projects: [
      { test: { name: "unit", include: ["tests/*.test.ts"], exclude: ["tests/*.worker.test.ts"] } },
      {
        plugins: [
          cloudflareTest(async () => ({
            main: "./src/server/session.ts",
            miniflare: {
              durableObjects: { SESSIONS: { className: "ResearchSession", useSQLite: true } },
              compatibilityDate: "2026-08-01",
              compatibilityFlags: ["nodejs_compat"],
              d1Databases: ["DB"],
              r2Buckets: ["PATCHES"],
              bindings: { MIGRATIONS: await readD1Migrations("./drizzle") },
            },
          })),
        ],
        test: { name: "worker", include: ["tests/*.worker.test.ts"] },
      },
    ],
  },
});
