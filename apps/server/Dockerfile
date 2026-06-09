# Lean two-stage image for the InkLink room/state server.
# Build from the REPO ROOT (the build needs the workspace): docker build -f apps/server/Dockerfile .

# ---- build: install workspace, bundle the server (inlines @inklink/shared + zod) ----
FROM node:22-slim AS build
WORKDIR /repo
COPY . .
RUN npm ci
RUN npm -w @inklink/server run build   # -> apps/server/dist/server.mjs

# ---- runtime: only the bundle + its 4 external deps ----
FROM node:22-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8080
COPY apps/server/package.runtime.json ./package.json
RUN npm install --omit=dev && npm cache clean --force
COPY --from=build /repo/apps/server/dist/server.mjs ./server.mjs
EXPOSE 8080
CMD ["node", "server.mjs"]
