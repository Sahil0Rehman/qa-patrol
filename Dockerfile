# syntax=docker/dockerfile:1
# The official Playwright image brings the browsers and their system libraries (used from phase 1).
# Keep its version in step with the "playwright" package. For a quick local test without it:
#   docker build --build-arg BASE_IMAGE=node:24-slim --build-arg RUN_USER=node .
ARG BASE_IMAGE=mcr.microsoft.com/playwright:v1.63.0-noble

FROM ${BASE_IMAGE} AS dev
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
COPY examples ./examples
COPY targets/example ./targets/example
RUN npm run build

FROM ${BASE_IMAGE} AS runtime
ARG RUN_USER=pwuser
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY --from=dev /app/dist ./dist
COPY targets/example ./targets/example
RUN mkdir -p out && chown "${RUN_USER}" out
USER ${RUN_USER}
ENTRYPOINT ["node", "dist/cli.js"]
CMD ["--help"]
