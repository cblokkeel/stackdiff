FROM oven/bun:1.3.11 AS build
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY vite.site.config.ts ./
COPY scripts/install.sh scripts/
COPY web/kit/tokens.css web/kit/
COPY site site
RUN bun run build:site

FROM nginx:1.29-alpine
COPY site/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist/site /usr/share/nginx/html
EXPOSE 80
