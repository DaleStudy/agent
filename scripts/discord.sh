#!/usr/bin/env bash
set -euo pipefail
export CLOUDFLARE_ACCOUNT_ID=94480614a6df7731f1e4491bdac5c440
id=$(bunx wrangler d1 info dalestudy-agent --json | jq -er '.uuid')
config="./wrangler.discord.$$.json"
set -C
jq --arg id "$id" --arg client "${DISCORD_CLIENT_ID:-}" --arg channel "${DISCORD_RESEARCH_CHANNEL:-}" '
  .d1_databases[0].database_id=$id |
  if ($client|test("^[0-9]{15,20}$")) then
    .vars={DISCORD_CLIENT_ID:$client,DISCORD_RESEARCH_CHANNEL:$channel}
  else . end
' wrangler.discord.jsonc > "$config"
trap 'rm -- "$config"' EXIT
bunx wrangler deploy --config "$config"
