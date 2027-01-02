#!/usr/bin/env bash
set -euo pipefail
name=dalestudy-agent
id=$(bunx cf d1 list --name "$name" | jq -er --arg name "$name" 'first(.[] | select(.name==$name) | .uuid)')
bunx cf r2 buckets get "$name" >/dev/null

env -u CLOUDFLARE_API_TOKEN bun run build
jq -e --arg name "$name" --arg discord "${DISCORD_CLIENT_ID:-}" '
  .name==$name and .workersDev==false and .previewUrls==false and .env.PREVIEW==null and
  .domains==["agent.dalestudy.com"] and .exports.Sandbox.container==($name+"-sandbox") and
  .env.DB=={type:"d1",name:$name} and .env.PATCHES=={type:"r2",name:$name} and
  .env.DISCORD=={type:"worker",worker:"dalestudy-agent-discord",exportName:"ProductionDiscord"} and
  .env.LOGIN==null and .env.DISCORD_READ==null and
  .env.DISCORD_CLIENT_ID.value==(if ($discord|test("^[0-9]{15,20}$")) then $discord else null end)
' .cloudflare/output/v1/workers/default/worker.config.json >/dev/null
bunx cf d1 migrations apply "$id" --dir drizzle
bunx cf deploy --prebuilt
