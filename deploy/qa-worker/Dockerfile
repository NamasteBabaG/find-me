# Build only inside the private, allowlisted QA archive.
FROM node:24-bookworm-slim
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates openssl && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --include=dev --no-audit --no-fund
COPY . .
# Only the scheme is inspected. No deployment credential is a build argument.
RUN DATABASE_URL=postgresql://localhost/unused node scripts/prisma-generate.mjs && node scripts/qa-worker-host.mjs --layout
ENV NODE_ENV=production FINDME_QA_DAEMON=1
USER node
CMD ["sh", "-ec", "node scripts/qa-worker-host.mjs --runtime && exec node --import tsx scripts/qa-generation-worker.ts --run"]
