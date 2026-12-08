#!/bin/bash
set -euo pipefail

# Prepara il NAS a scaricare il progetto da GitHub. Si lancia UNA volta, sul NAS:
#
#   sudo bash prepara-git.sh /volume1/docker/stremio-playlist
#
# Che cosa fa:
#   1. se manca git, installa un comando `git` che lo esegue in un container
#      (il NAS UGREEN è una Debian, ma il suo `apt` è gestito dal produttore:
#      il 2026-12-03 rispondeva «Unmet dependencies», la riparazione non bastava
#      a installare git e il kernel risultava «da reinstallare» — non si tocca);
#   2. crea una chiave SSH che serve solo a leggere questo repository
#      (una «deploy key» di GitHub: sola lettura, un solo repository);
#   3. dice a git, per questa sola cartella, di usare quella chiave;
#   4. prova a scaricare, e dice se la cartella è pronta per `update.sh`.
#
# Si può rilanciare senza danni: non rigenera la chiave e non tocca il codice.
# Non scrive nessun segreto nel repository: la chiave privata sta in
# /root/.chiavi-deploy, che il container di git vede in sola lettura.

CARTELLA="${1:-}"
if [ -z "$CARTELLA" ] || [ ! -d "$CARTELLA/.git" ]; then
  echo "✗ Dimmi la cartella del progetto (deve contenere .git):"
  echo "    sudo bash prepara-git.sh /volume1/docker/stremio-playlist"
  exit 1
fi
if [ "$(id -u)" != 0 ]; then
  echo "✗ Va lanciato con sudo: la cartella e Docker sono di root."
  exit 1
fi

cd "$CARTELLA"

# Le chiavi di sola lettura dei progetti stanno in una cartella loro: il
# container di git vede quella, in sola lettura, e **non** /root/.ssh.
CHIAVI=/root/.chiavi-deploy
mkdir -p "$CHIAVI"
chmod 700 "$CHIAVI"

# L'immagine è fissata per digest: un `alpine/git` qualunque, scaricato un
# giorno diverso, potrebbe essere un'immagine diversa, e gira come root con le
# chiavi davanti. Per aggiornarla si cambia questa riga, apposta.
IMMAGINE_GIT="alpine/git@sha256:27279f417b0d0f6267fe22468fb12ecc2dd84783e6b44a6642d1c31f61e174b7"

ATTREZZI="$(dirname "$CARTELLA")/.attrezzi"
if ! command -v git >/dev/null 2>&1 || [ -f "$ATTREZZI/git" ]; then
  echo "==> Su questo NAS git gira in un container: installo (o aggiorno) il comando..."
  # Il comando vero sta sul volume dei dati, che gli aggiornamenti del firmware
  # non toccano; in /usr/local/bin c'è solo il collegamento. Se un aggiornamento
  # lo togliesse, basta rilanciare questo script.
  mkdir -p "$ATTREZZI"
  cat > "$ATTREZZI/git" <<COMANDO
#!/bin/sh
# git in un container usa e getta: nessun pacchetto installato sul NAS.
# Vede la cartella in cui viene lanciato e, in sola lettura, le chiavi di
# deploy ($CHIAVI). Va lanciato come root (sudo). Generato da prepara-git.sh.
exec docker run --rm -i \\
  -v "\$PWD":"\$PWD" -w "\$PWD" \\
  -v $CHIAVI:$CHIAVI:ro \\
  -e GIT_TERMINAL_PROMPT=0 \\
  $IMMAGINE_GIT "\$@"
COMANDO
  chmod 755 "$ATTREZZI/git"
  ln -sf "$ATTREZZI/git" /usr/local/bin/git
  echo "==> Scarico l'immagine di git (solo la prima volta)..."
  docker pull -q "$IMMAGINE_GIT"
fi
echo "==> $(git --version)"

# Con un git installato sul sistema la cartella, copiata da un'altra macchina,
# va dichiarata fidata; con quello nel container gira come root sui file di
# root e non serve (lì un `--global` non resterebbe comunque).
git config --global --add safe.directory "$CARTELLA" 2>/dev/null || true

NOME=$(basename "$CARTELLA")
CHIAVE="$CHIAVI/${NOME}"
# Una chiave creata dalla prima versione di questo script si sposta, così una
# deploy key già aggiunta su GitHub resta valida.
if [ ! -f "$CHIAVE" ] && [ -f "/root/.ssh/deploy_${NOME}" ]; then
  mv "/root/.ssh/deploy_${NOME}" "$CHIAVE"
  mv "/root/.ssh/deploy_${NOME}.pub" "$CHIAVE.pub"
fi
if [ ! -f "$CHIAVE" ]; then
  echo "==> Creo la chiave di sola lettura per questo repository..."
  ssh-keygen -q -t ed25519 -N "" -C "nas-deploy-${NOME}" -f "$CHIAVE"
fi

# Il remoto passa da https a ssh: https://github.com/CHI/COSA.git → git@github.com:CHI/COSA.git
ATTUALE=$(git remote get-url origin)
SSH_URL=$(printf '%s' "$ATTUALE" | sed -E 's#^https://github\.com/#git@github.com:#')
git remote set-url origin "$SSH_URL"

# L'identità di GitHub si registra qui, una volta, e si confronta con
# l'impronta che GitHub pubblica: poi il container la legge in sola lettura e
# rifiuta un server che non corrisponde (`StrictHostKeyChecking=yes`).
IMPRONTA_GITHUB="SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU"
NOTI="$CHIAVI/known_hosts"
if ! grep -q "^github.com " "$NOTI" 2>/dev/null; then
  ssh-keyscan -t ed25519 github.com 2>/dev/null > "$NOTI.nuovo"
  if ssh-keygen -lf "$NOTI.nuovo" 2>/dev/null | grep -q "$IMPRONTA_GITHUB"; then
    cat "$NOTI.nuovo" >> "$NOTI"
    rm -f "$NOTI.nuovo"
  else
    rm -f "$NOTI.nuovo"
    echo "✗ L'identità di github.com non corrisponde a quella pubblicata da GitHub: mi fermo."
    exit 1
  fi
fi

# Solo per questa cartella: ogni progetto del NAS può avere la propria chiave.
git config core.sshCommand "ssh -i $CHIAVE -o IdentitiesOnly=yes -o UserKnownHostsFile=$NOTI -o StrictHostKeyChecking=yes"

echo ""
echo "==> Provo a leggere da GitHub..."
if git fetch -q origin main 2>/dev/null; then
  echo "✓ GitHub risponde. In produzione: $(git rev-parse --short HEAD), su GitHub: $(git rev-parse --short origin/main)."
  MODIFICHE=$(git status --porcelain --untracked-files=no | head -20)
  if [ -n "$MODIFICHE" ]; then
    echo ""
    echo "⚠ Sul NAS ci sono file del progetto diversi da quelli di git (la copia dalla"
    echo "  macchina vecchia può aver cambiato i permessi). Elenco:"
    echo "$MODIFICHE" | sed 's/^/    /'
    echo "  Se sono solo permessi, questo li fa ignorare:  git config core.fileMode false"
    echo "  Poi rilancia questo script per ricontrollare."
  else
    echo "✓ La cartella è pulita. Dal Mac:  npm run deploy"
    echo "  Dal NAS, la prima volta:  sudo git pull --ff-only && sudo ./update.sh"
    echo "  (poi basta  sudo ./update.sh)"
  fi
else
  echo "GitHub non conosce ancora questa chiave. Aggiungila così:"
  echo ""
  echo "  1. Apri il repository su GitHub → Settings → Deploy keys → Add deploy key"
  echo "  2. Titolo: NAS (sola lettura).  NON spuntare «Allow write access»."
  echo "  3. Incolla questa riga come chiave:"
  echo ""
  echo "     $(cat "$CHIAVE.pub")"
  echo ""
  echo "  4. Rilancia questo script: deve dire «GitHub risponde»."
fi
