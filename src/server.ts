import start from "@tanstack/react-start/server-entry";
import { api, type Bindings } from "./server/api";

export { ResearchSession } from "./server/session";

export default {
  fetch(request: Request, env: Bindings) {
    const path = new URL(request.url).pathname;
    return path.startsWith("/auth/") || path.startsWith("/api/")
      ? api(request, env)
      : start.fetch(request);
  },
} satisfies ExportedHandler<Bindings>;
export { Sandbox } from "./server/sandbox";
