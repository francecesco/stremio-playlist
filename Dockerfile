FROM node:20-alpine

# su-exec: per passare da root all'utente `node` all'avvio (vedi docker-entrypoint.sh).
RUN apk add --no-cache su-exec

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

COPY src/ ./src/
COPY public/ ./public/
COPY docker-entrypoint.sh /usr/local/bin/

ENV NODE_ENV=production
ENV PORT=10010
EXPOSE ${PORT}

# Forma shell: PORT e ADDON_SECRET vengono letti all'avvio del container.
HEALTHCHECK --interval=30s --timeout=10s --start-period=5s --retries=3 \
    CMD wget --no-verbose --tries=1 --spider "http://localhost:${PORT}/${ADDON_SECRET}/manifest.json" || exit 1

ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["node", "src/server.js"]
