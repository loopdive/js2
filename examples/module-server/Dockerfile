# The compile server. `npx tsx prepare.mts` makes out/ first.
FROM node:24-slim
WORKDIR /compiler
COPY out/package.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY out/*.mjs ./
USER node
CMD ["node", "server.mjs"]
