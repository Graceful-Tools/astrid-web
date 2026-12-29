# The example Messages service. From this directory: docker build -t messages-agent .
# Debian, not Alpine: the Copilot runtime is a native program (about 200 MB), and it
# checks certificates against the system's list.
FROM node:26-bookworm-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates \
  && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production COPILOT_TELEMETRY_DISABLED=true
WORKDIR /app
COPY package.json package-lock.json ./
# No install scripts: nothing here needs one.
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY src ./src
COPY check ./check
USER node
HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 CMD ["node", "src/healthcheck.ts"]
CMD ["node", "src/index.ts"]
