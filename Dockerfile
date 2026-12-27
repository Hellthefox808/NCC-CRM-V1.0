# Multi-stage Dockerfile for NCC CRM (TanStack Start SSR via Nitro node-server)
# Stage 1: dependencies + build
FROM node:22-alpine AS builder
WORKDIR /app

# Public (browser-bundled) Supabase config: required build args, no defaults.
ARG VITE_SUPABASE_URL
ARG VITE_SUPABASE_ANON_KEY
RUN test -n "$VITE_SUPABASE_URL" && test -n "$VITE_SUPABASE_ANON_KEY" \
  || (echo "VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY build args are required" && exit 1)
ENV VITE_SUPABASE_URL=$VITE_SUPABASE_URL \
    VITE_SUPABASE_ANON_KEY=$VITE_SUPABASE_ANON_KEY \
    NODE_ENV=production \
    NITRO_PRESET=node-server

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
RUN npm run build

# Stage 2: runtime
FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production PORT=3000 HOST=0.0.0.0

RUN addgroup -g 1001 -S nodejs && adduser -S nccapp -u 1001 -G nodejs

COPY --from=builder --chown=nccapp:nodejs /app/.output ./.output
COPY --from=builder --chown=nccapp:nodejs /app/package.json ./package.json

USER nccapp
EXPOSE 3000
HEALTHCHECK --interval=20s --timeout=5s --start-period=15s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://localhost:3000/api/v1/health || exit 1
CMD ["node", ".output/server/index.mjs"]
