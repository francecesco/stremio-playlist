# stremio-playlist

Addon Stremio che crea **righe a tema** nella home, su richiesta.

Scrivi un tema ("natale", "western classici", "Disney anni 90") e l'addon prepara
una playlist di 10-12 titoli tra film, film d'animazione e serie. Ogni playlist
compare in Stremio come riga a sé, con il nome del tema. Le playlist convivono e
restano finché non le elimini; senza playlist l'addon non mostra nessuna riga.

L'addon fornisce solo l'elenco dei titoli: schede e locandine arrivano da
Cinemeta, gli stream dagli addon di streaming che hai già installato.

## Come sceglie i titoli

1. Un modello linguistico propone circa 30 candidati adatti al tema.
2. Ogni candidato viene cercato su [TMDB](https://www.themoviedb.org/) e
   tradotto in un ID IMDb; quelli non trovati vengono scartati.
3. Ogni titolo viene chiesto agli addon di streaming configurati, con la stessa
   richiesta che farebbe Stremio. Resta in playlist solo se torna almeno uno
   stream in italiano (per le serie si controlla il primo episodio).
4. Si tengono i primi 12 che superano tutti i controlli. Con meno di 5 la
   playlist non viene creata.

La lingua si ricava dalla riga `Audio: …` che alcuni addon scrivono nella
descrizione dello stream, per esempio `Audio: Italian · English`. Con `Audio:
originale` il titolo passa se è una produzione italiana, o se compare
nell'elenco indicato da `ITALIAN_CATALOG_URL`: l'audio incorporato nel video può
essere anche il doppiaggio. Se l'addon non dichiara l'audio non c'è modo di
saperlo, e il titolo viene tenuto.

Il modello propone titoli a memoria, e la sua memoria si ferma a quando è stato
addestrato: delle uscite più recenti non sa nulla. Per questo, quando il tema
si può descrivere con un genere e un periodo ("horror del 2026", "commedie
italiane di quest'anno"), il modello restituisce anche quel filtro, e i titoli
che non conosce vengono presi dal catalogo di TMDB, dal più popolare. Valgono
gli stessi controlli dei punti 2 e 3. Per i temi che non sono un genere o un
periodo ("natale", "Disney anni 90") continua a decidere solo il modello.

Per le serie TMDB usa meno generi dei film: horror, thriller, romantico,
storico e musicale non esistono, e per quei temi il catalogo completa solo con
film.

Creare una playlist richiede quindi un po' di tempo: anche un minuto o più,
secondo quanto è veloce l'addon di streaming.

## Avvio

Servono Docker e Docker Compose.

```bash
cp .env.example .env     # poi compila i valori
docker compose up -d --build
```

Stremio installa addon solo via HTTPS: il servizio va esposto con un reverse
proxy o un tunnel su un proprio hostname. Fa eccezione `http://127.0.0.1`, che
basta per provare l'addon sull'app installata nella stessa macchina.

### Variabili d'ambiente

| Variabile | Predefinito | Descrizione |
|---|---|---|
| `PORT` | `10010` | Porta su cui il servizio è raggiungibile. Con Docker Compose è quella pubblicata sulla macchina |
| `STATE_FILE` | `./state/playlists.json` | File in cui sono salvate le playlist |
| `ADDON_SECRET` | — | **Obbligatoria.** Segmento segreto dell'URL dell'addon: almeno 16 caratteri, solo lettere, cifre, `_` e `-` |
| `API_SECRET` | — | **Obbligatoria.** Segreto richiesto dalla pagina di gestione e dall'API, almeno 16 caratteri |
| `CATALOG_MODE` | `mixed` | `mixed`: una riga per playlist con film e serie insieme. `split`: una riga per i film e una "· Serie" per le serie |
| `SELECTOR` | `real` | `real`: titoli scelti e verificati. `fixed`: sei titoli fissi, per prove e sviluppo |
| `TMDB_API_KEY` | — | Chiave API v3 di TMDB |
| `LLM_BASE_URL` | — | Indirizzo base di un endpoint compatibile con "chat completions" |
| `LLM_API_KEY` | — | Chiave del modello linguistico |
| `LLM_MODEL` | — | Nome del modello |
| `STREAM_ADDON_URLS` | — | Addon di streaming da interrogare, separati da virgola |
| `STREAM_TIMEOUT_MS` | `20000` | Tempo massimo per ogni verifica di disponibilità |
| `ITALIAN_CATALOG_URL` | — | Facoltativa. Elenco dei titoli disponibili in italiano: vedi [Addon di streaming](#addon-di-streaming) |
| `STREMIO_AUTH_KEY` | — | Chiave di sessione dell'account Stremio: vedi [Quando si aggiornano le righe](#quando-si-aggiornano-le-righe) |

Quelle da `TMDB_API_KEY` a `ITALIAN_CATALOG_URL` servono solo con `SELECTOR=real`. Per generare i due segreti:
`openssl rand -hex 16`.

### Modello linguistico: Gemini o Groq

Entrambi offrono un endpoint compatibile, quindi per passare dall'uno all'altro
basta cambiare tre variabili.

| | `LLM_BASE_URL` | `LLM_MODEL` |
|---|---|---|
| Gemini | `https://generativelanguage.googleapis.com/v1beta/openai` | un modello "flash" dall'elenco su ai.google.dev |
| Groq | `https://api.groq.com/openai/v1` | per esempio `openai/gpt-oss-120b`: i nomi cambiano, controlla l'elenco su console.groq.com |

### Addon di streaming

`STREAM_ADDON_URLS` contiene gli indirizzi base degli addon, cioè l'indirizzo con
cui li hai installati in Stremio **senza** `/manifest.json` finale:

```
STREAM_ADDON_URLS=https://stream.example.com/%7B%22lang%22%3A%22it%22%7D
```

Se l'addon di streaming gira sulla stessa macchina conviene usare il suo
indirizzo in rete locale. Per aggiungerne altri, separali con una virgola: un
titolo passa se almeno uno di essi lo fornisce.

Se la sorgente pubblica l'elenco dei titoli che ha in italiano, si può indicarlo
in `ITALIAN_CATALOG_URL`. Deve essere un array JSON di oggetti con `imdb_id`;
`{type}` nell'indirizzo diventa `movie` per i film e `tv` per le serie:

```
ITALIAN_CATALOG_URL=https://stream.example.com/list/{type}?lang=it
```

L'elenco si scarica solo quando serve e vale 12 ore. Se non è raggiungibile, i
titoli con audio "originale" non italiani vengono scartati.

## Installazione in Stremio

Aggiungi l'addon dal suo indirizzo:

```
https://<hostname>/<ADDON_SECRET>/manifest.json
```

Il segmento segreto fa sì che le tue playlist non siano visibili a chi conosce
solo l'hostname.

L'indirizzo completo si trova anche nella pagina di gestione, dopo aver
inserito `API_SECRET`: il pulsante "Copia" lo mette negli appunti e "Apri in
Stremio" porta direttamente alla finestra di installazione.

### Quando si aggiornano le righe

Le righe della home corrispondono ai cataloghi dichiarati dal manifest
dell'addon. Stremio ne salva una copia nell'account al momento
dell'installazione e non la rilegge più, nemmeno riaprendo l'app: da solo,
quindi, l'addon mostrerebbe una playlist nuova solo dopo essere stato
disinstallato e reinstallato.

Per questo il servizio può aggiornare quella copia direttamente nell'account.
Con `STREMIO_AUTH_KEY` impostata, dopo ogni creazione o eliminazione (e a ogni
avvio) il servizio:

- scrive nell'account il manifest aggiornato: la riga compare o sparisce da
  sola nel giro di poco, al più tardi riaprendo l'app;
- porta l'addon al primo posto tra quelli installati, così le sue righe stanno
  in cima alla home. Gli altri addon restano invariati e nello stesso ordine.

Se l'aggiornamento dell'account non riesce, la playlist resta comunque creata o
eliminata: la risposta contiene un avviso (campo `warning`) e l'account viene
riallineato alla prossima operazione o al prossimo avvio.

Da sapere:

- **L'addon va installato una volta a mano** dal suo indirizzo: il servizio
  aggiorna la voce che trova nell'account, non la aggiunge.
- **L'ordine nella home va sistemato una volta per dispositivo.** L'app tiene
  una propria disposizione della home e non segue da sola il nuovo ordine degli
  addon. Dove l'app ha nelle impostazioni una voce per ordinare la home (c'è
  nell'app per Mac), metti lì l'addon in cima: da quel momento anche le
  playlist nuove compaiono per prime. Altrimenti esci dall'account e rientra.
- **La chiave dà accesso completo all'account Stremio**: trattala come una
  password. Smette di valere se esci dall'account nella sessione da cui l'hai
  presa.
- L'API usata è quella dell'app di Stremio, non è documentata ufficialmente e
  potrebbe cambiare.

Per ottenere la chiave: accedi a <https://web.stremio.com>, apri la console del
browser ed esegui

```js
JSON.parse(localStorage.profile).auth.key
```

Senza `STREMIO_AUTH_KEY` il servizio non tocca mai l'account.

## Gestione delle playlist

### Pagina web

Apri `https://<hostname>/`, inserisci `API_SECRET` e usa il campo "Tema". Ogni
playlist ha il suo pulsante "Elimina". Il segreto resta salvato nel browser
finché non scegli di dimenticarlo.

### API

Tutte le richieste vogliono l'intestazione `Authorization: Bearer <API_SECRET>`.

| Richiesta | Risposta |
|---|---|
| `POST /api/playlists` con `{"tema": "natale"}` | `201` e la playlist creata |
| `GET /api/playlists` | `200` e l'elenco, la più recente per prima |
| `GET /api/addon` | `200` e `{"manifestPath": "/<ADDON_SECRET>/manifest.json"}` |
| `DELETE /api/playlists/<id>` | `204` |

Se l'account Stremio non è stato aggiornato, la creazione risponde comunque
`201` con in più il campo `warning`, e l'eliminazione risponde `200` con
`{"warning": "<spiegazione>"}`.

```bash
curl -X POST https://<hostname>/api/playlists \
  -H "Authorization: Bearer $API_SECRET" \
  -H 'Content-Type: application/json' \
  -d '{"tema": "natale"}'
```

Gli errori hanno la forma `{"error": "<codice>", "message": "<spiegazione>"}`:

| Stato | Codice | Significato |
|---|---|---|
| 400 | `invalid_theme` | Tema assente, vuoto o oltre 200 caratteri |
| 401 | `unauthorized` | Segreto mancante o sbagliato |
| 404 | `not_found` | Playlist inesistente |
| 409 | `busy` | Un'altra creazione è in corso |
| 413 | `too_large` | Richiesta troppo grande |
| 422 | `too_few_titles` | Meno di 5 titoli disponibili in italiano per il tema |
| 500 | `internal` | Errore imprevisto: la playlist non è stata creata |
| 503 | `llm_failed`, `tmdb_failed` | Il modello linguistico o TMDB non hanno risposto, o la risposta del modello non era utilizzabile |
| 503 | `streaming_unreachable` | Nessun addon di streaming ha risposto |

## Home Assistant

Le playlist si possono creare ed eliminare da Home Assistant, che chiama l'API
del servizio. Negli esempi `<indirizzo>` è l'indirizzo del servizio: quello in
rete locale (`http://<ip>:10010`) se Home Assistant è sulla stessa rete,
altrimenti quello pubblico.

In `secrets.yaml`, con il valore di `API_SECRET`:

```yaml
playlist_api_auth: "Bearer <API_SECRET>"
```

In `configuration.yaml`:

```yaml
rest_command:
  playlist_crea:
    url: "<indirizzo>/api/playlists"
    method: post
    headers:
      Authorization: !secret playlist_api_auth
    content_type: "application/json"
    payload: '{{ {"tema": tema} | tojson }}'
    timeout: 120
  playlist_elenco:
    url: "<indirizzo>/api/playlists"
    method: get
    headers:
      Authorization: !secret playlist_api_auth
    timeout: 20
  playlist_elimina:
    url: "<indirizzo>/api/playlists/{{ id }}"
    method: delete
    headers:
      Authorization: !secret playlist_api_auth
    timeout: 20
```

Il `timeout` della creazione va alzato: quello predefinito è di 10 secondi, e
scegliere e verificare i titoli può richiederne di più.

In `scripts.yaml`, due script che lasciano una notifica con l'esito. Il secondo
cerca la playlist per nome, anche solo una parte:

```yaml
crea_playlist:
  alias: Crea playlist a tema
  icon: mdi:movie-open-plus
  fields:
    tema:
      name: Tema
      required: true
      selector:
        text:
  sequence:
    - action: rest_command.playlist_crea
      data:
        tema: "{{ tema }}"
      response_variable: esito
    - action: persistent_notification.create
      data:
        title: Playlist a tema
        message: >-
          {% if esito.status == 201 %}
          Creata "{{ esito.content.name }}" con {{ esito.content['items'] | length }} titoli.
          {{ esito.content.warning | default('') }}
          {% else %}
          Non creata: {{ esito.content.message | default('errore ' ~ esito.status) }}
          {% endif %}

elimina_playlist:
  alias: Elimina playlist a tema
  icon: mdi:movie-open-remove
  fields:
    nome:
      name: Nome (anche solo una parte)
      required: true
      selector:
        text:
  sequence:
    - action: rest_command.playlist_elenco
      response_variable: elenco
    - variables:
        trovate: >-
          {{ elenco.content | selectattr('name', 'search', nome, ignorecase=True) | map(attribute='id') | list }}
    - if: "{{ trovate | length == 1 }}"
      then:
        - action: rest_command.playlist_elimina
          data:
            id: "{{ trovate[0] }}"
        - action: persistent_notification.create
          data:
            title: Playlist a tema
            message: 'Eliminata la playlist che contiene "{{ nome }}".'
      else:
        - action: persistent_notification.create
          data:
            title: Playlist a tema
            message: >-
              Nessuna eliminazione: "{{ nome }}" corrisponde a {{ trovate | length }} playlist.
              Esistenti: {{ elenco.content | map(attribute='name') | join(', ') }}
```

Gli script si lanciano da **Impostazioni → Automazioni e scene → Script** o da
un pulsante in plancia. Per ricevere l'esito sul telefono basta sostituire
`persistent_notification.create` con il proprio servizio `notify.…`.

### Comando vocale con Assist

In `custom_sentences/it/playlist.yaml`:

```yaml
language: "it"
intents:
  CreaPlaylist:
    data:
      - sentences:
          - "crea [una] playlist {tema}"
          - "fammi [una] playlist {tema}"
lists:
  tema:
    wildcard: true
```

In `configuration.yaml`:

```yaml
intent_script:
  CreaPlaylist:
    action:
      - action: script.turn_on
        target:
          entity_id: script.crea_playlist
        data:
          variables:
            tema: "{{ tema }}"
    speech:
      text: "Va bene, preparo la playlist {{ tema }}."
```

Assist risponde subito e la creazione prosegue in sottofondo; l'esito arriva
con la notifica.

## Aggiornare un'installazione

Con il solo Docker basta `git pull` seguito da `docker compose up -d --build`:
le playlist stanno nella cartella `state/`, che l'aggiornamento non tocca.

La cartella `deploy/nas/`, con `update.sh` e `npm run deploy`, è una procedura
più completa pensata per un NAS su cui `git` non è installato e Docker
richiede `sudo`: scarica il codice con una chiave di sola lettura, ricostruisce
il container e controlla che il servizio risponda. Non è necessaria per usare
l'addon; i dettagli sono in [deploy/nas/README.md](deploy/nas/README.md).

## Sviluppo

```bash
npm install
npm test
SELECTOR=fixed ADDON_SECRET=$(openssl rand -hex 16) API_SECRET=$(openssl rand -hex 16) npm start
```

Serve Node 20 o successivo. Con `SELECTOR=fixed` non servono chiavi esterne.
