const REQUEST_TIMEOUT_MS = 10000;
const LIFETIME_MS = 12 * 60 * 60 * 1000; // validità di un elenco scaricato
const RETRY_AFTER_MS = 60 * 1000; // attesa dopo un elenco non scaricato
const PATHS = { movie: 'movie', series: 'tv' };

/**
 * Elenco dei titoli che una sorgente offre in italiano. Serve quando un addon
 * di streaming non sa dire in che lingua è l'audio incorporato nel video.
 * L'elenco è un array JSON di oggetti con `imdb_id`, uno per i film e uno per
 * le serie: `{type}` nell'indirizzo diventa "movie" o "tv".
 *
 * @param {{url: string, fetch: typeof fetch, now?: () => number, log?: (message: string) => void}} options
 */
function createItalianCatalog({ url, fetch, now = Date.now, log = () => {} }) {
  const lists = new Map(); // tipo → { ids: Promise<Set<string>>, expires }

  async function download(type) {
    const response = await fetch(url.replaceAll('{type}', PATHS[type]), {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const entries = await response.json();
    if (!Array.isArray(entries)) throw new Error('formato inatteso');
    return new Set(entries.map((entry) => entry?.imdb_id).filter(Boolean));
  }

  function idsOf(type) {
    const known = lists.get(type);
    if (known && now() < known.expires) return known.ids;

    const list = { expires: now() + LIFETIME_MS };
    // Senza elenco nessun titolo risulta in italiano, ma la scelta va avanti.
    list.ids = download(type).catch((err) => {
      log(`Catalogo italiano non disponibile: ${err.message}`);
      list.expires = now() + RETRY_AFTER_MS;
      return new Set();
    });
    lists.set(type, list);
    return list.ids;
  }

  return {
    /**
     * Non lancia mai.
     * @param {{imdbId: string, type: 'movie'|'series'}} item
     * @returns {Promise<boolean>}
     */
    async has(item) {
      return (await idsOf(item.type)).has(item.imdbId);
    },
  };
}

module.exports = { createItalianCatalog };
