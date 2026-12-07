# ==============================================================================
# Vendexa SaaS Frontend (Next.js App Router) — Multi-Stage Production Build
# ==============================================================================

FROM node:22-alpine AS builder
WORKDIR /app

ARG NEXT_PUBLIC_API_URL=https://api.vendexa.app/api/v1
ARG NEXT_PUBLIC_PLATFORM_BASE_DOMAIN=vendexa.app

ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL
ENV NEXT_PUBLIC_PLATFORM_BASE_DOMAIN=$NEXT_PUBLIC_PLATFORM_BASE_DOMAIN
ENV NEXT_TELEMETRY_DISABLED=1

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
RUN npm run build

FROM node:22-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000

RUN addgroup -S nodejs && adduser -S nextjs -G nodejs

COPY --from=builder /app/package.json /app/package-lock.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/.next ./.next
COPY --from=builder /app/public ./public

USER nextjs
EXPOSE 3000

CMD ["npm", "run", "start"]
