# syntax=docker/dockerfile:1.7

# ---- build ------------------------------------------------------------------
FROM node:25-alpine AS build
WORKDIR /app
ENV CI=true
COPY package.json package-lock.json ./
# No install scripts run from any dependency.
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY . .
# The two image models for recognising objects on your own cameras, checked
# against pinned SHA-256 fingerprints. Skip with --build-arg MODELS=0.
ARG MODELS=1
RUN if [ "$MODELS" = "1" ]; then npm run models; fi
RUN npm run build \
 && npm prune --omit=dev --ignore-scripts \
 && rm -rf node_modules/.cache \
 && mkdir -p /app/data

# ---- run --------------------------------------------------------------------
# Distroless: no shell, no package manager, no curl. Runs as uid 65532.
FROM gcr.io/distroless/nodejs22-debian12:nonroot
WORKDIR /app
ENV NODE_ENV=production \
    PORT=3000 \
    HOST=0.0.0.0
COPY --from=build --chown=65532:65532 /app/package.json ./
COPY --from=build --chown=65532:65532 /app/node_modules ./node_modules
COPY --from=build --chown=65532:65532 /app/dist ./dist
# Writable only for the encrypted push subscriber list; mount a volume here.
COPY --from=build --chown=65532:65532 /app/data ./data
USER 65532:65532
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["/nodejs/bin/node", "dist/server/healthcheck.js"]
# --disable-proto=throw closes the classic prototype-pollution route.
# --tls-min-v1.2 applies to every outgoing connection to upstream publishers.
CMD ["--disable-proto=throw", "--tls-min-v1.2", "--max-old-space-size=384", "dist/server/index.js"]
