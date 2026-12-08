#!/bin/bash
set -euo pipefail

# Pubblica le novità sul NAS di produzione dal Mac: `npm run deploy`.
#
# Non copia niente dal Mac: il NAS scarica da GitHub. Per questo prima controlla
# che ciò che vuoi pubblicare sia davvero su `origin/main`, poi mostra che cosa
# arriverà in produzione, chiede conferma e lancia `./update.sh` sul NAS via
# SSH, con l'output in diretta.
#
# Dove sta la produzione lo dice ~/.ssh/config, non questo script: serve una
# voce `Host playlist-nas` che punti al NAS (indirizzo, utente, chiave). Così
# quando la produzione cambia macchina si cambia quella voce e nient'altro, e
# lo script non può finire per sbaglio su una macchina vecchia.
#   PLAYLIST_DEPLOY_HOST (default: playlist-nas)
#   PLAYLIST_DEPLOY_DIR  (default: /volume1/docker/stremio-playlist)
#
# Sul NAS Docker e la cartella sono di root: `update.sh` gira con `sudo`, che
# chiede la password del NAS una volta, nel terminale. La prima volta il NAS va
# preparato con `deploy/nas/prepara-git.sh` (git e la chiave di sola lettura).
# `--si` salta la domanda di conferma.

HOST="${PLAYLIST_DEPLOY_HOST:-playlist-nas}"
CARTELLA="${PLAYLIST_DEPLOY_DIR:-/volume1/docker/stremio-playlist}"
CONFERMA=1
[ "${1:-}" = "--si" ] && CONFERMA=0

cd "$(dirname "$0")/.."

# ⚠️ Le variabili accanto a «» si scrivono con le graffe: la Bash 3.2 del Mac,
# senza una lingua impostata, legge «$HOST» come una variabile dal nome diverso.
#
# Senza un terminale la conferma non si può chiedere: lo script si ferma, a
# meno di `--si`. Una domanda che non riceve risposta non vale come un sì
# (2026-12-03: lanciato per errore senza terminale, andava avanti).
if [ "$CONFERMA" = 1 ] && [ ! -t 0 ]; then
  echo "✗ Nessun terminale per chiedere conferma: lancialo da un terminale, oppure con --si."
  exit 1
fi

chiedi() {
  local RISPOSTA=""
  read -r -p "$1 [s/N] " RISPOSTA || true
  [ "$RISPOSTA" = "s" ]
}

# La voce deve esistere: senza, `ssh playlist-nas` cercherebbe una macchina con
# quel nome in rete. `ssh -G` stampa la configurazione risolta senza collegarsi.
if [ "$(ssh -G "$HOST" 2>/dev/null | sed -n 's/^hostname //p')" = "$HOST" ]; then
  echo "✗ In ~/.ssh/config non c'è una voce «${HOST}». Aggiungila, per esempio:"
  echo ""
  echo "    Host ${HOST}"
  echo "      HostName <indirizzo del NAS>"
  echo "      User <utente>"
  echo "      IdentityFile ~/.ssh/<chiave>"
  echo ""
  exit 1
fi

RAMO=$(git rev-parse --abbrev-ref HEAD)
if [ "$RAMO" != "main" ]; then
  echo "✗ Sei sul ramo «${RAMO}»: la produzione segue main. Unisci su main e pusha, poi riprova."
  exit 1
fi

if [ -n "$(git status --porcelain)" ]; then
  echo "⚠ Hai modifiche non committate: non andranno in produzione (il NAS scarica da GitHub)."
fi

git fetch -q origin main
LOCALE=$(git rev-parse HEAD)
REMOTO=$(git rev-parse origin/main)
if [ "$LOCALE" != "$REMOTO" ]; then
  if git merge-base --is-ancestor "$REMOTO" "$LOCALE"; then
    echo "✗ Hai commit su main non ancora pushati. Prima: git push"
  else
    echo "✗ main locale e origin/main sono diversi: allineali (git pull / git push) e riprova."
  fi
  exit 1
fi

echo "==> Controllo che cosa c'è in produzione su «${HOST}»..."
# Il commit in produzione si legge dal file del ramo, non con `git`: la cartella
# è di root, e a un altro utente git risponderebbe «dubious ownership».
if ! IN_PRODUZIONE=$(ssh -o ConnectTimeout=10 "$HOST" "cat $CARTELLA/.git/refs/heads/main" 2>/dev/null); then
  echo "✗ Non raggiungo «${HOST}» via SSH, o in $CARTELLA non c'è il progetto. Prova: ssh ${HOST}"
  exit 1
fi

if [ "$IN_PRODUZIONE" = "$REMOTO" ]; then
  echo "    La produzione è già a $(git rev-parse --short "$REMOTO")."
  if [ "$CONFERMA" = 1 ] && ! chiedi "    Ricostruire comunque?"; then
    echo "    Niente di fatto."
    exit 0
  fi
else
  echo "    In arrivo:"
  if git cat-file -e "$IN_PRODUZIONE^{commit}" 2>/dev/null; then
    git --no-pager log --oneline --no-decorate "$IN_PRODUZIONE..$REMOTO" | sed 's/^/    · /'
  else
    echo "    (la produzione è su un commit che qui non conosco: $IN_PRODUZIONE)"
  fi
  if [ "$CONFERMA" = 1 ] && ! chiedi "    Pubblico?"; then
    echo "    Niente di fatto."
    exit 0
  fi
fi

echo ""
echo "==> Lancio l'aggiornamento sul NAS (sudo chiede la password del NAS)..."
# `-t`: un terminale vero, per la password di sudo e per l'output riga per riga.
#
# Un `update.sh` vecchio (senza la funzione `aggiorna`) verrebbe riscritto dal
# proprio `git pull` mentre Bash lo sta ancora leggendo: in quel solo caso il
# codice si scarica prima, e poi parte lo script appena arrivato.
ssh -t "$HOST" "cd $CARTELLA && if grep -q '^aggiorna() {' update.sh; then sudo ./update.sh; else sudo git pull --ff-only && sudo ./update.sh; fi"
