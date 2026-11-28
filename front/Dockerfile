# ─── Build: compile the Angular app ───────────────────────────────────────────
FROM node:24-alpine AS build
WORKDIR /app

# Dependencies first, so they stay cached while only the code changes
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY . .
RUN npx ng build --configuration production

# ─── Run: nginx serves the app and forwards /api to the API container ─────────
FROM nginx:1.27-alpine

COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist/front/browser /usr/share/nginx/html

EXPOSE 80

HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD wget -q -O /dev/null http://localhost/ || exit 1
