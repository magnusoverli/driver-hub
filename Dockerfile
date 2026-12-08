# Pin the client runtime independently of the manager. Bump deliberately for Node/Alpine updates.
ARG IMAGE_SERVICE_NODE=node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a
FROM docker:29-cli AS docker-tools

# The web frontend is built separately with the toolchain its lockfile was made with (npm >= 11);
# only its static output enters the runtime image.
FROM --platform=$BUILDPLATFORM node:26-alpine AS web
WORKDIR /app/web
COPY web/package.json web/package-lock.json web/.npmrc ./
RUN npm ci && npm cache clean --force
COPY web/ ./
ARG VITE_DRIVER_HUB_VERSION
ARG VITE_DRIVER_HUB_REVISION
RUN npm run build

# The Nomad registry uses Node built-ins only. Keep its deployable inputs identical across
# manager-only releases: no manager source tree, lockfile, dependencies or build identity.
FROM scratch AS image-service-files
COPY src/image-service.js src/image-copies.js src/image-store.js src/distribution.js /app/src/
COPY <<EOF /app/package.json
{"type":"module"}
EOF

FROM --platform=linux/amd64 ${IMAGE_SERVICE_NODE} AS image-service-amd64
COPY --from=image-service-files /app /app

FROM --platform=linux/arm64 ${IMAGE_SERVICE_NODE} AS image-service-arm64
COPY --from=image-service-files /app /app

# Each packed as a `docker save` archive. The manager hands them to the clients through Nomad, so
# they need no registry or internet access to start the image service.
FROM --platform=$BUILDPLATFORM ${IMAGE_SERVICE_NODE} AS image-service-package
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY --from=image-service-amd64 / /rootfs/amd64/
COPY --from=image-service-arm64 / /rootfs/arm64/
COPY tools/pack-image-service.js ./tools/
RUN node tools/pack-image-service.js /rootfs/amd64 /image-service/amd64 amd64 && \
    node tools/pack-image-service.js /rootfs/arm64 /image-service/arm64 arm64

FROM node:22-alpine AS base
WORKDIR /app
ARG VITE_DRIVER_HUB_VERSION
ARG VITE_DRIVER_HUB_REVISION
RUN node -e 'require("fs").writeFileSync("build-info.json",JSON.stringify({version:process.env.VITE_DRIVER_HUB_VERSION || "development",revision:process.env.VITE_DRIVER_HUB_REVISION || ""}))'
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY src ./src
COPY tools/nomad-origin.mjs ./tools/
COPY --from=web /app/web/build ./web/build
COPY --from=image-service-package /image-service ./image-service
# A writable default for DRIVER_HUB_DATA_DIR, so a named volume works without host preparation.
RUN mkdir -p /data /run/hub-route && chown node:node /data /run/hub-route
USER node
ENV HOST=0.0.0.0
CMD ["node", "src/main.js"]

FROM base AS builder
COPY --from=docker-tools /usr/local/bin/docker /usr/local/bin/docker
COPY --from=docker-tools /usr/local/libexec/docker/cli-plugins/docker-buildx /usr/local/libexec/docker/cli-plugins/docker-buildx
# Register the Compose builder without contacting it during the image build. Without
# BUILDX_BUILDER, native/custom installations can still use their own Docker context.
RUN docker buildx create --name hub-compose --driver remote unix:///run/hub-buildkit/buildkit/buildkitd.sock

FROM builder AS runtime
COPY --from=docker-tools /usr/local/libexec/docker/cli-plugins/docker-compose /usr/local/libexec/docker/cli-plugins/docker-compose
COPY tools/manage-updates.mjs ./tools/
