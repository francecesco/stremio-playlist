const crypto = require('node:crypto');
const path = require('node:path');
const express = require('express');
const { buildManifest, findCatalog } = require('./addon');

const MAX_THEME_LENGTH = 200;
const CATALOG_CACHE_SECONDS = 60;

// Codici d'errore del selezionatore e stato HTTP con cui vengono restituiti.
// Mai 502 o 504: Cloudflare ne sostituisce il corpo con una sua pagina, e il
// messaggio per l'utente andrebbe perso.
const SELECTION_ERROR_STATUS = {
  too_few_titles: 422,
  llm_failed: 503,
  tmdb_failed: 503,
  streaming_unreachable: 503,
};

function sameSecret(given, expected) {
  // Il confronto sugli hash ha durata indipendente da lunghezza e contenuto.
  const a = crypto.createHash('sha256').update(String(given)).digest();
  const b = crypto.createHash('sha256').update(String(expected)).digest();
  return crypto.timingSafeEqual(a, b);
}

function currentManifest({ config, store }) {
  return buildManifest(store.list(), { mode: config.catalogMode, revision: store.revision() });
}

/**
 * Restituisce la funzione che allinea l'account Stremio allo stato attuale.
 * Risolve con null se è andata bene (o se l'account non è configurato),
 * altrimenti con l'avviso da mostrare: non rifiuta mai, perché la playlist è
 * già stata creata o eliminata.
 */
function accountSync({ config, store, account, logError }) {
  if (!account) return async () => null;
  let queue = Promise.resolve();

  // Uno alla volta, e il manifest si legge al momento dell'invio: così
  // l'ultimo aggiornamento porta sempre lo stato più recente.
  return () => {
    const run = queue.then(async () => {
      try {
        await account.sync(currentManifest({ config, store }));
        return null;
      } catch (err) {
        logError(err);
        const reason = err && err.code === 'stremio_sync_failed' ? err.message : 'Errore interno.';
        return `Stremio non è stato aggiornato: ${reason} La riga cambierà al prossimo aggiornamento riuscito.`;
      }
    });
    queue = run;
    return run;
  };
}

function addonRouter({ config, store }) {
  const router = express.Router();

  router.use((req, res, next) => {
    res.set('Access-Control-Allow-Origin', '*');
    next();
  });

  router.get('/manifest.json', (req, res) => {
    res.set('Cache-Control', 'no-cache');
    res.json(currentManifest({ config, store }));
  });

  // Nessuna paginazione: qualunque richiesta con parametri extra (skip=…) è vuota.
  router.get('/catalog/:type/:id/:extra.json', (req, res) => {
    res.json({ metas: [] });
  });

  router.get('/catalog/:type/:id.json', (req, res) => {
    const catalog = findCatalog(store.list(), req.params.type, req.params.id, config.catalogMode);
    // Una playlist eliminata può essere ancora richiesta da Stremio finché non
    // rilegge il manifest: riga vuota, non errore.
    res.set('Cache-Control', `max-age=${CATALOG_CACHE_SECONDS}, public`);
    res.json({ metas: catalog ? catalog.metas : [], cacheMaxAge: CATALOG_CACHE_SECONDS });
  });

  return router;
}

function apiRouter({ config, store, selector, account }) {
  const router = express.Router();
  const logError = config.logError || ((err) => console.error(err));
  const syncAccount = accountSync({ config, store, account, logError });
  let creating = false;

  router.use((req, res, next) => {
    const match = /^Bearer (.+)$/.exec(req.get('Authorization') || '');
    if (!match || !sameSecret(match[1], config.apiSecret)) {
      return res.status(401).json({ error: 'unauthorized', message: 'Segreto mancante o non valido.' });
    }
    next();
  });

  router.use(express.json());

  // L'indirizzo completo lo compone la pagina con l'host da cui è stata
  // aperta: il servizio, dietro un tunnel, non conosce il proprio nome pubblico.
  router.get('/addon', (req, res) => {
    res.json({ manifestPath: `/${config.addonSecret}/manifest.json` });
  });

  router.get('/playlists', (req, res) => {
    res.json(store.list());
  });

  router.post('/playlists', async (req, res) => {
    const raw = req.body ? req.body.tema : undefined;
    const theme = typeof raw === 'string' ? raw.trim() : '';
    if (!theme || theme.length > MAX_THEME_LENGTH) {
      return res.status(400).json({
        error: 'invalid_theme',
        message: `Indica un tema, di al massimo ${MAX_THEME_LENGTH} caratteri.`,
      });
    }

    // Una creazione alla volta: ogni creazione fa molte richieste agli addon di streaming.
    if (creating) {
      return res.status(409).json({
        error: 'busy',
        message: 'Sto già creando una playlist: riprova quando ha finito.',
      });
    }

    creating = true;
    try {
      const { name, items } = await selector.select(theme);
      const playlist = store.create({ name, theme, items });
      const warning = await syncAccount();
      res.status(201).json(warning ? { ...playlist, warning } : playlist);
    } catch (err) {
      const status = SELECTION_ERROR_STATUS[err && err.code];
      if (status) {
        res.status(status).json({ error: err.code, message: err.message });
      } else {
        logError(err);
        res.status(500).json({ error: 'internal', message: 'Errore interno: la playlist non è stata creata.' });
      }
    } finally {
      creating = false;
    }
  });

  router.delete('/playlists/:id', async (req, res) => {
    if (!store.remove(req.params.id)) {
      return res.status(404).json({ error: 'not_found', message: 'Playlist non trovata.' });
    }
    const warning = await syncAccount();
    if (warning) return res.status(200).json({ warning });
    res.status(204).end();
  });

  // Corpo non leggibile come JSON.
  router.use((err, req, res, next) => {
    if (err && err.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'invalid_theme', message: 'Richiesta non valida.' });
    }
    next(err);
  });

  return router;
}

/**
 * @param {{config: object, store: object, selector: {select: (theme: string) => Promise<{name: string, items: object[]}>}, account?: {sync: (manifest: object) => Promise<void>}}} deps
 *   `account` è facoltativo: senza, l'account Stremio non viene mai toccato.
 */
function createApp({ config, store, selector, account }) {
  const app = express();
  app.disable('x-powered-by');
  // Il segmento segreto dell'URL va confrontato rispettando maiuscole e minuscole.
  app.enable('case sensitive routing');

  app.use(`/${config.addonSecret}`, addonRouter({ config, store }));
  app.use('/api', apiRouter({ config, store, selector, account }));
  app.use(express.static(path.join(__dirname, '..', 'public')));

  // Ultima rete: nessun errore esce con la traccia interna di Express.
  app.use((err, req, res, next) => {
    const status = Number.isInteger(err && err.status) ? err.status : 500;
    if (status === 413) {
      return res.status(413).json({ error: 'too_large', message: 'Richiesta troppo grande.' });
    }
    if (status >= 400 && status < 500) {
      return res.status(status).json({ error: 'bad_request', message: 'Richiesta non valida.' });
    }
    (config.logError || ((e) => console.error(e)))(err);
    res.status(500).json({ error: 'internal', message: 'Errore interno.' });
  });

  return app;
}

module.exports = { createApp, currentManifest };
