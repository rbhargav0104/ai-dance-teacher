# Web app image. Build context: frontend/.
#   docker build -t ai-dance-teacher-web --build-arg API_INTERNAL_URL=http://api:8000 frontend
# The browser calls /api/* on this server, which proxies to API_INTERNAL_URL (one public port).
FROM node:22-bookworm-slim

ENV NEXT_TELEMETRY_DISABLED=1
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY . .
ARG API_INTERNAL_URL=http://api:8000
ARG NEXT_PUBLIC_API_URL=
ARG MAX_UPLOAD_MB=200
ENV API_INTERNAL_URL=$API_INTERNAL_URL \
    NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL \
    MAX_UPLOAD_MB=$MAX_UPLOAD_MB
RUN npm run build && chown -R node:node .next

ENV NODE_ENV=production HOSTNAME=0.0.0.0 PORT=3000
USER node
EXPOSE 3000

HEALTHCHECK --interval=10s --timeout=5s --start-period=20s --retries=6 \
  CMD node -e "fetch('http://127.0.0.1:3000/').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["npx", "next", "start", "--port", "3000", "--hostname", "0.0.0.0"]
