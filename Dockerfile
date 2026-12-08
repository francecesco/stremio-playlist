FROM node:20-alpine

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

COPY src/ ./src/
COPY public/ ./public/

ENV NODE_ENV=production
ENV PORT=10010
EXPOSE ${PORT}

# Forma shell: PORT e ADDON_SECRET vengono letti all'avvio del container.
HEALTHCHECK --interval=30s --timeout=10s --start-period=5s --retries=3 \
    CMD wget --no-verbose --tries=1 --spider "http://localhost:${PORT}/${ADDON_SECRET}/manifest.json" || exit 1

CMD ["node", "src/server.js"]
