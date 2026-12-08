# Pubblicare un progetto sul NAS

Guida breve, valida per ogni progetto che gira in Docker sul NAS UGREEN (DXP4800 Plus). È scritta
per essere copiata negli altri repository: ciò che cambia da un progetto all'altro è segnato con
`<così>`.

## L'idea in tre righe

1. Il codice sta su GitHub. **Il NAS lo scarica da lì**, non lo riceve dal Mac.
2. Sul NAS un solo script, `update.sh`, scarica il codice, ricostruisce i container e controlla che
   il servizio risponda.
3. Dal Mac un solo comando, `npm run deploy`, controlla che sia tutto pushato e lancia `update.sh`
   sul NAS via SSH.

## Com'è fatto il NAS (ciò che condiziona tutto il resto)

| Fatto | Conseguenza |
|---|---|
| I progetti stanno in `/volume1/docker/<progetto>` e sono **di root** | si lavora con `sudo` |
| **Docker chiede `sudo`**, e `sudo` chiede la password | il deploy chiede la password del NAS una volta |
| **`git` non è installato**, e l'`apt` del NAS non va toccato (è gestito dal produttore: risponde «Unmet dependencies») | `git` gira in un container, dietro un comando `git` normale |
| `scp` verso la cartella personale è rifiutato | un file si copia con `ssh <host> 'cat > ~/file' < file` |
| Un aggiornamento del firmware può togliere ciò che sta fuori da `/volume1` | il comando `git` vero sta in `/volume1/docker/.attrezzi/`; se sparisce il collegamento si rilancia la preparazione |

## Una volta per Mac: la voce SSH

In `~/.ssh/config` (è un file, non un comando da incollare nel terminale):

```
Host <alias>
  HostName <indirizzo Tailscale del NAS>
  User <utente del NAS>
  IdentityFile ~/.ssh/id_ed25519_nas
  IdentitiesOnly yes
```

Con l'indirizzo Tailscale del NAS (dispositivo `nas`) funziona da casa e da fuori; con quello della
rete di casa solo da casa. I valori veri non stanno in questa guida: un repository può diventare
condiviso. Prova: `ssh <alias> hostname` deve rispondere col nome del NAS. Un alias per progetto (`playlist-nas`, …) oppure uno solo per
tutti: lo script di deploy legge quello che gli si dice.

## Una volta per progetto: preparare git sul NAS

Serve `prepara-git.sh` (in questa cartella; è generico, si copia così com'è).

```bash
ssh <alias> 'cat > ~/prepara-git.sh' < deploy/nas/prepara-git.sh
ssh -t <alias> "sudo bash ~/prepara-git.sh /volume1/docker/<progetto>"
```

Che cosa fa:

- installa (la prima volta) il comando `git`, che esegue un'immagine **fissata per digest** in un
  container usa e getta;
- crea una **chiave di sola lettura** per quel solo repository, in `/root/.chiavi-deploy/<progetto>`;
- porta il remoto del progetto da `https` a `ssh` e gli dice di usare quella chiave;
- verifica l'identità di GitHub contro l'impronta pubblicata, e prova a scaricare.

La prima volta si ferma e stampa una riga `ssh-ed25519 …`: va aggiunta su GitHub, nel repository,
in **Settings → Deploy keys → Add deploy key**, **senza** spuntare «Allow write access». Poi si
rilancia lo stesso comando: deve dire «GitHub risponde» e «La cartella è pulita».

Perché una deploy key e non il proprio account: legge un solo repository e non può scrivere. Chi
entrasse nel NAS non arriverebbe né agli altri progetti né a GitHub.

Si può rilanciare quando si vuole: non rigenera la chiave e non tocca il codice.

## Ogni volta: pubblicare

**Dal Mac**, nella cartella del progetto:

```bash
npm run deploy
```

Controlla di essere su `main` e che `main` sia su GitHub, mostra i commit in arrivo, chiede
«Pubblico? [s/N]», poi il NAS chiede la password di `sudo` e parte `update.sh`. Alla fine dice
la versione in linea, oppure le ultime righe del log se il servizio non risponde.

**Dal terminale del NAS**, in alternativa:

```bash
cd /volume1/docker/<progetto> && sudo ./update.sh
```

## Portare questa procedura in un altro progetto

Tre file, presi da questo repository:

| File | Che cosa adattare |
|---|---|
| `deploy/nas/prepara-git.sh` | niente |
| `update.sh` (nella radice) | il controllo di salute: nome del servizio e indirizzo interno (`docker compose exec -T <servizio> wget … http://localhost:<porta>/<percorso>`); le righe `[migrate]` se il progetto non ha migrazioni all'avvio |
| `scripts/deploy.sh` | i due default in cima: `<alias>` e `/volume1/docker/<progetto>` (oppure le variabili `PLAYLIST_DEPLOY_HOST` e `PLAYLIST_DEPLOY_DIR`, da rinominare) |

In `package.json`: `"deploy": "bash scripts/deploy.sh"`. Se il progetto non usa npm, lo script si
lancia direttamente con `bash scripts/deploy.sh`; legge la versione da `package.json`, e quella riga
si toglie.

Regole da tenere, valide per tutti:

- **Sul NAS non si scrive codice.** `update.sh` fa `git pull --ff-only`: se la copia è divergente
  si ferma. I file che esistono solo sul NAS (`.env`, `docker-compose.override.yml`) non sono
  versionati e non vengono toccati.
- **Il corpo di `update.sh` sta in una funzione**, chiamata nell'ultima riga: lo script si aggiorna
  da solo col `git pull`, e Bash legge un file mentre lo esegue.
- **Nessun segreto nel repository**: né indirizzi né utenti negli script (li dice `~/.ssh/config`),
  e le chiavi private restano in `/root/.chiavi-deploy` sul NAS.
- **Dati e allegati stanno in volumi Docker**, non nella cartella del progetto: così un
  aggiornamento del codice non li tocca.

## Se qualcosa non va

| Sintomo | Che cosa guardare |
|---|---|
| `npm run deploy` dice che manca la voce SSH | `~/.ssh/config`, sezione «Una volta per Mac» |
| «Non raggiungo … via SSH» | Tailscale acceso sul Mac e sul NAS; `ssh <alias> hostname` |
| `sudo: git: command not found` sul NAS | il collegamento `/usr/local/bin/git` è sparito: rilanciare `prepara-git.sh` |
| `git pull` rifiutato per permessi | la deploy key non è (più) su GitHub: rilanciare `prepara-git.sh`, che la ristampa |
| «La cartella non è pulita» | sul NAS qualcuno ha modificato file versionati; se sono solo permessi: `sudo git config core.fileMode false` |
| Il servizio non risponde dopo due minuti | `sudo docker compose logs -f <servizio>` nella cartella del progetto. Durante la build i container vecchi restano in funzione; al riavvio vengono sostituiti, quindi se il nuovo non parte il servizio è giù finché non si corregge |
