#!/usr/bin/env bash
set -euo pipefail
env -u CLOUDFLARE_API_TOKEN bun run build --mode discord
jq -e '
  .name=="dalestudy-agent-discord" and .workersDev==false and .previewUrls==false and
  .env.DB=={type:"d1",name:"dalestudy-agent"} and
  .env.LOGIN=={type:"worker",worker:"dalestudy-agent-login",exportName:"PreviewLogin"}
' .cloudflare/output/v1/workers/default/worker.config.json >/dev/null
bunx cf deploy --prebuilt
