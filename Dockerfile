FROM docker.io/cloudflare/sandbox:1.0.3 AS tools
FROM oven/bun:1.3.12 AS bun
FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates git python3 && rm -rf /var/lib/apt/lists/*
COPY --from=tools /usr/local/bin/sandbox-shim /usr/local/bin/sandbox-shim
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
COPY scripts/workspace.py /opt/workspace.py
WORKDIR /workspace
CMD ["sleep","infinity"]
