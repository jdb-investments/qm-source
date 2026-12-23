FROM node:24.24.0-alpine3.24@sha256:0a86784c21bbebb1d901d01fcfb06659da580c0d7e81a712d93e4fa2fb3a89f0 AS web-ui-build
WORKDIR /app/plugins/web-ui
ARG WEB_UI_BASE=/
ENV WEB_UI_BASE=$WEB_UI_BASE
ENV NODE_OPTIONS=--max-old-space-size=4096
COPY plugins/web-ui/package.json plugins/web-ui/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY plugins/web-ui/index.html plugins/web-ui/shared.html plugins/web-ui/vite.config.ts plugins/web-ui/tsconfig.json ./
COPY plugins/web-ui/public ./public
COPY plugins/web-ui/src ./src
COPY plugins/chassis/src /app/plugins/chassis/src
COPY docs/images/slack-app-config-token-setup.gif /app/docs/images/slack-app-config-token-setup.gif
RUN npm run build

FROM ghcr.io/yc-software/qm/core@sha256:a64d18cc72fa8d0f7af295e5e502a62e5ed5a406f2deee59351b4a51f76ac75b
COPY --chown=node:node src/deploy/fly-deploy-provider.ts /app/src/deploy/fly-deploy-provider.ts
COPY --chown=node:node src/deploy/app-access.ts /app/src/deploy/app-access.ts
COPY --chown=node:node src/deploy/app-shell.ts /app/src/deploy/app-shell.ts
COPY --chown=node:node src/deploy/app-share-control.ts /app/src/deploy/app-share-control.ts
COPY --chown=node:node src/api/routes/apps.ts /app/src/api/routes/apps.ts
COPY --chown=node:node --from=web-ui-build /app/plugins/web-ui/dist-web /app/plugins/web-ui/dist-web
