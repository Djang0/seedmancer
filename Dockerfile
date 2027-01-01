FROM node:22-slim AS build
WORKDIR /src
RUN npm install -g pnpm@10.28.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/core/package.json packages/core/
COPY packages/editor/package.json packages/editor/
COPY packages/ink/package.json packages/ink/
RUN pnpm install --frozen-lockfile
COPY apps apps
COPY packages packages
RUN pnpm build

FROM node:22-slim
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8787 SEEDMANCER_DATA_DIR=/data SEEDMANCER_WEB_DIR=/app/web
WORKDIR /app
COPY --from=build /src/apps/server/dist/main.js ./main.mjs
COPY --from=build /src/apps/web/dist ./web
COPY LICENSE ./
RUN mkdir /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=3s CMD node -e "fetch('http://127.0.0.1:8787/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "--disable-warning=ExperimentalWarning", "main.mjs"]
