#!/bin/sh
set -e

# Il servizio gira come utente non privilegiato. La cartella dello stato è un
# volume che può arrivare di proprietà di root (per esempio da una versione
# precedente dell'immagine): la si consegna all'utente `node` prima di
# abbandonare i privilegi, che servono solo a questo.
STATE_DIR=$(dirname "${STATE_FILE:-./state/playlists.json}")

if [ "$(id -u)" = 0 ]; then
  mkdir -p "$STATE_DIR"
  chown -R node:node "$STATE_DIR"
  exec su-exec node "$@"
fi

exec "$@"
