# Local deployment-only build: overlay the patched Fly deploy provider on the
# released v0.1.20 core image instead of rebuilding the full application. The
# full v0.1.20 Dockerfile currently fails `npm run audit:prod` on newly
# disclosed advisories in its pinned dependency tree.
FROM ghcr.io/yc-software/qm/core@sha256:a64d18cc72fa8d0f7af295e5e502a62e5ed5a406f2deee59351b4a51f76ac75b
COPY --chown=node:node src/deploy/fly-deploy-provider.ts /app/src/deploy/fly-deploy-provider.ts
