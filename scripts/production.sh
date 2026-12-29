#!/usr/bin/env bash
set -euo pipefail
export CLOUDFLARE_ACCOUNT_ID=94480614a6df7731f1e4491bdac5c440
name=dalestudy-agent
id=$(bunx wrangler d1 info "$name" --json | jq -er '.uuid')
bunx wrangler r2 bucket info "$name" >/dev/null

config="./wrangler.production.$$.json"
set -C
jq --arg name "$name" --arg id "$id" --arg discord "${DISCORD_CLIENT_ID:-}" --arg channel "${DISCORD_RESEARCH_CHANNEL:-}" '
  if ($discord|test("^[0-9]{15,20}$")) then .vars.DISCORD_CLIENT_ID=$discord | .vars.DISCORD_RESEARCH_CHANNEL=$channel else . end |
  .services=[{binding:"DISCORD",service:"dalestudy-agent-discord",entrypoint:"ProductionDiscord"}] |
  .name=$name | .workers_dev=false | .preview_urls=false |
  .routes=[{pattern:"agent.dalestudy.com",custom_domain:true}] |
  .r2_buckets[0].bucket_name=$name |
  .d1_databases[0].database_name=$name | .d1_databases[0].database_id=$id
' wrangler.jsonc > "$config"
trap 'rm -- "$config"' EXIT

env -u CLOUDFLARE_API_TOKEN WORKER_CONFIG="$config" bun run build
jq -e --arg name "$name" --arg id "$id" '
  .services==[{binding:"DISCORD",service:"dalestudy-agent-discord",entrypoint:"ProductionDiscord"}] and
  .name==$name and .workers_dev==false and .vars.PREVIEW==null and
  .routes[0].pattern=="agent.dalestudy.com" and .routes[0].custom_domain and
  .r2_buckets[0].bucket_name==$name and .d1_databases[0].database_id==$id
' dist/server/wrangler.json >/dev/null
bunx wrangler d1 migrations apply DB --config "$config" --remote
bunx wrangler deploy --config dist/server/wrangler.json
