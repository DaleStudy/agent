#!/usr/bin/env bash
set -euo pipefail

pr=${1:-}
if [[ ! "$pr" =~ ^[1-9][0-9]{0,9}$ ]]; then
  echo 'Usage: bun run preview <PR number>' >&2
  exit 1
fi

export PR_NUMBER=$pr
name="dalestudy-agent-pr-$pr"
d1() { bunx cf d1 list --name "$name" | jq -r --arg name "$name" '.[] | select(.name==$name) | .uuid'; }
id=$(d1)
if [[ -z "$id" ]]; then
  bunx cf d1 create --name "$name" >/dev/null
  id=$(d1)
fi
[[ -n "$id" ]]
if ! bunx cf r2 buckets get "$name" >/dev/null; then
  bunx cf r2 buckets create --name "$name" >/dev/null
fi

bunx cf d1 migrations apply "$id" --dir drizzle
env -u CLOUDFLARE_API_TOKEN bun run build --mode pr
jq -e --arg name "$name" '
  .name==$name and .workersDev==true and .previewUrls==false and .env.PREVIEW.value=="true" and
  .env.DB=={type:"d1",name:$name} and .env.PATCHES=={type:"r2",name:$name} and
  .exports.Sandbox.container==($name+"-sandbox") and
  .env.LOGIN=={type:"worker",worker:"dalestudy-agent-login",exportName:"PreviewLogin"} and
  .env.DISCORD_READ=={type:"worker",worker:"dalestudy-agent-discord",exportName:"PreviewDiscord"} and
  .env.DISCORD==null and .domains==null
' .cloudflare/output/v1/workers/default/worker.config.json >/dev/null
bunx cf deploy --prebuilt
