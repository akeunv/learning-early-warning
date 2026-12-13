# syntax=docker/dockerfile:1
# Image of the API, the worker (CMD node dist/worker.js) and the model service (CMD node dist/model-service.js). The build
# context is the repository root, because the npm workspaces share one lock file there.
#
# Example: docker build -f services/api/Dockerfile -t learning-early-warning/api:local .
#
# The image runs as the non-root `node` user. docker-compose.yml adds the
# runtime limits: read-only root file system, no new privileges, no capabilities.

ARG NODE_IMAGE=node:26.14.0-trixie-slim

FROM ${NODE_IMAGE} AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY services/api/package.json services/api/
RUN npm ci --ignore-scripts
COPY services/api/tsconfig.json services/api/tsconfig.build.json services/api/nest-cli.json services/api/
COPY services/api/src services/api/src
RUN npm run build --workspace services/api

FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production
# Take the Debian security fixes released after the base image was built.
RUN apt-get update \
  && apt-get upgrade -y --no-install-recommends \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
COPY services/api/package.json services/api/
# The service runs with node alone, so npm leaves the image after the install.
RUN npm ci --omit=dev --workspace services/api --ignore-scripts \
  && npm cache clean --force \
  && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx
# The standardwebhooks 1.3.0 package ships without its MIT license file. This copy comes from the
# libraries/v1.3.0 tag of its source repository; replace it when the package version changes.
COPY --chmod=644 services/api/third-party/standardwebhooks/LICENSE node_modules/standardwebhooks/LICENSE
COPY --from=build /app/services/api/dist services/api/dist
COPY services/api/drizzle services/api/drizzle
# The API and the worker read the event schema, the model service the model schema, and the
# worker and the model service the weekly summary contract and prompt, from here at start.
COPY contracts contracts
WORKDIR /app/services/api
USER node
EXPOSE 3000
CMD ["node", "dist/main.js"]
