#!/bin/bash
set -euo pipefail

# Aggiornamento della produzione. Si lancia dalla cartella del progetto sul NAS
# (`sudo ./update.sh`: lì Docker e la cartella sono di root), oppure dal Mac con
# `npm run deploy`, che arriva qui via SSH. La prima volta su una macchina nuova
# va preparato git: `deploy/nas/prepara-git.sh`.

# ⚠️ Tutto il corpo sta in una funzione, chiamata nell'ultima riga: Bash legge
# uno script mentre lo esegue, e il `git pull` qui sotto può riscrivere questo
# stesso file. Dentro una funzione Bash ha già letto tutto prima di cominciare.
aggiorna() {
  cd "$(dirname "$0")"

  # Ciò che serve, detto prima di cominciare: scoprirlo a metà lascerebbe il
  # codice aggiornato e i container vecchi.
  if ! command -v git >/dev/null 2>&1; then
    echo "✗ Su questa macchina manca git. Preparala una volta con deploy/nas/prepara-git.sh"
    exit 1
  fi
  if ! docker info >/dev/null 2>&1; then
    echo "✗ Docker non risponde a questo utente: rilancia con  sudo ./update.sh"
    exit 1
  fi
  if [ ! -f .env ]; then
    echo "✗ Manca il file .env: copialo in questa cartella (vedi .env.example)."
    exit 1
  fi

  PRIMA=$(git rev-parse --short HEAD)
  # L'istante di partenza, per leggere nei log solo le righe di questo avvio.
  INIZIO=$(date -u +%Y-%m-%dT%H:%M:%SZ)

  echo "==> Scarico aggiornamenti da GitHub..."
  # `--ff-only`: sul NAS non si scrive codice. Se la copia locale è divergente lo
  # script si ferma invece di creare un merge che nessuno ha chiesto.
  git pull --ff-only

  DOPO=$(git rev-parse --short HEAD)
  if [ "$PRIMA" = "$DOPO" ]; then
    echo "    Già aggiornato a $DOPO: ricostruisco comunque."
  else
    echo "    $PRIMA → $DOPO"
    git --no-pager log --oneline --no-decorate "$PRIMA..$DOPO" | sed 's/^/    · /'
  fi

  echo ""
  echo "==> Ricostruisco e riavvio il container..."
  docker compose up -d --build

  echo ""
  echo "==> Attendo che il servizio risponda..."
  # Lo stesso controllo dell'healthcheck dell'immagine, dall'interno del
  # container: porta e segmento segreto si leggono lì, non passano da qui.
  PRONTO=0
  for _ in $(seq 1 60); do
    if docker compose exec -T stremio-playlist sh -c \
      'wget -q --spider "http://localhost:${PORT}/${ADDON_SECRET}/manifest.json"' 2>/dev/null; then
      PRONTO=1
      break
    fi
    sleep 2
  done

  echo ""
  if [ "$PRONTO" = 1 ]; then
    echo "✓ Playlist a tema aggiornato a $DOPO e in linea."
    # L'esito dell'allineamento dell'account Stremio, se configurato. Solo le
    # righe di questo avvio: se l'immagine non è cambiata il container non
    # riparte, e quelle vecchie racconterebbero un avvio passato.
    docker compose logs --since "$INIZIO" stremio-playlist 2>/dev/null | grep -E "Account Stremio" | sed 's/^.*| /    /' \
      || echo "    (il container non è ripartito: il codice in esecuzione era già questo)"
  else
    echo "✗ Il servizio non risponde dopo due minuti. Ultime righe del log:"
    docker compose logs --tail 30 stremio-playlist 2>/dev/null || true
    echo ""
    echo "  Per seguire il log:  docker compose logs -f stremio-playlist"
    exit 1
  fi
}

aggiorna "$@"
exit
