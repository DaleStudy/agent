#!/usr/bin/env bash
set -euo pipefail

pr=${1:-}
if [[ ! "$pr" =~ ^[1-9][0-9]{0,9}$ ]]; then
  echo 'Usage: bun run preview <PR number>' >&2
  exit 1
fi

export CLOUDFLARE_ACCOUNT_ID=94480614a6df7731f1e4491bdac5c440
name="dalestudy-agent-pr-$pr"
if ! bunx wrangler d1 info "$name" --json >/dev/null; then
  bunx wrangler d1 create "$name" --update-config=false
fi
if ! bunx wrangler r2 bucket info "$name" >/dev/null; then
  bunx wrangler r2 bucket create "$name"
fi
id=$(bunx wrangler d1 info "$name" --json | jq -er '.uuid')
config="./wrangler.preview.$$.json"
set -C
jq --arg name "$name" --arg id "$id" '
  .name=$name | .workers_dev=true | .preview_urls=false | .vars={PREVIEW:"true"} |
  .r2_buckets=[{binding:"PATCHES",bucket_name:$name}] |
  .services=[
    {binding:"LOGIN",service:"dalestudy-agent-login",entrypoint:"PreviewLogin"},
    {binding:"DISCORD_READ",service:"dalestudy-agent-discord",entrypoint:"PreviewDiscord"}
  ] |
  .d1_databases=[{binding:"DB", database_id:$id, database_name:$name, migrations_dir:"drizzle"}]
' wrangler.jsonc > "$config"
trap 'rm -- "$config"' EXIT

bunx wrangler d1 migrations apply DB --config "$config" --remote
env -u CLOUDFLARE_API_TOKEN WORKER_CONFIG="$config" bun run build
jq -e --arg name "$name" --arg id "$id" '
  .name==$name and .vars.PREVIEW=="true" and
  .r2_buckets[0].bucket_name==$name and .containers[0].class_name=="Sandbox" and
  (.d1_databases | length)==1 and .d1_databases[0].database_id==$id and
  (.services | length)==2 and
  .services[1]=={binding:"DISCORD_READ",service:"dalestudy-agent-discord",entrypoint:"PreviewDiscord"} and
  .services[0].service=="dalestudy-agent-login" and .services[0].entrypoint=="PreviewLogin"
' dist/server/wrangler.json >/dev/null
bunx wrangler deploy --config dist/server/wrangler.json
