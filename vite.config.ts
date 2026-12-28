import { cloudflare } from "@cloudflare/vite-plugin";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
export default defineConfig(({ mode }) => ({
  plugins: [
    cloudflare({
      configPath: process.env.PREVIEW_CONFIG,
      remoteBindings: mode === "remote",
      viteEnvironment: { name: "ssr" },
    }),
    tanstackStart(),
    react(),
  ],
}));
