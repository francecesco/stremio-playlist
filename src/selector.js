const TARGET = 12; // titoli al massimo per playlist
const MINIMUM = 5; // sotto questa soglia la playlist non viene creata
const CONCURRENCY = 3; // verifiche di disponibilità in parallelo
const UNREACHABLE_AFTER = 2 * CONCURRENCY; // verifiche senza alcuna risposta dopo cui ci si arrende

function selectionError(code, message) {
  return Object.assign(new Error(message), { code });
}

/**
 * Sceglie i titoli di una playlist: candidati dall'LLM, risolti su TMDB e
 * tenuti solo se riproducibili in italiano sugli addon di streaming. Se il tema si può
 * cercare per genere o periodo e i titoli dell'LLM non bastano (succede con le
 * uscite recenti, che il modello non conosce), gli altri arrivano dal
 * catalogo di TMDB.
 *
 * @param {{
 *   llm: {suggest: (theme: string) => Promise<{name: string, candidates: object[], discover?: object}>},
 *   tmdb: {resolve: (candidate: object) => Promise<object|null>, discover: (filter: object) => Promise<object[]>},
 *   availability: {check: (item: object) => Promise<{available: boolean, responded: boolean}>},
 * }} deps
 */
function createSelector({ llm, tmdb, availability }) {
  return {
    /**
     * @returns {Promise<{name: string, items: import('./store').Item[]}>}
     * Lancia un errore con `code`: llm_failed, tmdb_failed,
     * streaming_unreachable oppure too_few_titles. Un errore di TMDB su un
     * singolo titolo non interrompe la scelta: quel titolo viene saltato.
     * `tmdb_failed` esce solo se TMDB non risponde affatto, o se i titoli
     * persi per i suoi errori sono quelli che mancano per arrivare al minimo.
     */
    async select(theme) {
      const { name, candidates, discover } = await llm.suggest(theme);

      // Con un periodo richiesto, un titolo dell'LLM fuori periodo è un errore
      // del modello: si scarta. Se l'anno non è noto resta il beneficio del dubbio.
      const inPeriod = (item) => !discover || item.year == null
        || ((discover.yearFrom == null || item.year >= discover.yearFrom)
          && (discover.yearTo == null || item.year <= discover.yearTo));

      const chosen = [];
      const seen = new Set();
      let checks = 0;
      let someoneResponded = false;
      let resolved = 0; // ricerche su TMDB andate a buon fine, anche senza risultato
      let tmdbFailures = 0;
      let lastTmdbError = null;

      const streamingMute = () => checks >= UNREACHABLE_AFTER && !someoneResponded;
      const tmdbMute = () => tmdbFailures >= UNREACHABLE_AFTER && resolved === 0;

      async function resolve(candidate) {
        try {
          const item = await tmdb.resolve(candidate);
          resolved += 1;
          return item;
        } catch (err) {
          if (!err || err.code !== 'tmdb_failed') throw err;
          tmdbFailures += 1;
          lastTmdbError = err;
          return null;
        }
      }

      // Un gruppo alla volta, nell'ordine ricevuto: ci si ferma appena
      // raggiunto il numero voluto, senza verificare i candidati restanti.
      async function consider(list, accept) {
        for (let i = 0; i < list.length && chosen.length < TARGET; i += CONCURRENCY) {
          const group = list.slice(i, i + CONCURRENCY);
          const kept = await Promise.all(group.map(async (candidate) => {
            const item = await resolve(candidate);
            if (!item || seen.has(item.imdbId) || !accept(item)) return null;
            seen.add(item.imdbId);

            checks += 1;
            const result = await availability.check(item);
            if (result.responded) someoneResponded = true;
            if (!result.available) return null;
            // La lingua originale serve solo alla verifica: non fa parte della playlist.
            const { originalLanguage, ...kept } = item;
            return kept;
          }));
          chosen.push(...kept.filter(Boolean));

          // Addon di streaming o TMDB muti: inutile aspettare un timeout per ogni candidato.
          if (streamingMute() || tmdbMute()) break;
        }
      }

      // Prima le scelte dell'LLM, che conosce il tema; il catalogo solo per
      // completare, e solo se serve.
      await consider(candidates, inPeriod);
      if (discover && chosen.length < TARGET && !streamingMute() && !tmdbMute()) {
        let fromCatalog = [];
        try {
          fromCatalog = await tmdb.discover(discover);
        } catch (err) {
          // Il catalogo serve solo a completare: se i titoli già scelti
          // bastano per una playlist, si va avanti senza.
          if (!err || err.code !== 'tmdb_failed' || chosen.length < MINIMUM) throw err;
        }
        await consider(fromCatalog, () => true);
      }

      if (tmdbMute()) throw lastTmdbError;

      // Nessuna risposta valida da nessun addon: il problema è lo streaming, non il tema.
      if (checks > 0 && !someoneResponded) {
        throw selectionError(
          'streaming_unreachable',
          'Gli addon di streaming non rispondono: impossibile verificare i titoli.',
        );
      }
      // Pochi titoli, ma quelli persi per errori di TMDB sarebbero bastati: il
      // problema da segnalare è TMDB, non il tema.
      if (chosen.length < MINIMUM && lastTmdbError && chosen.length + tmdbFailures >= MINIMUM) {
        throw lastTmdbError;
      }
      if (chosen.length < MINIMUM) {
        throw selectionError(
          'too_few_titles',
          `Solo ${chosen.length} titoli disponibili in italiano per questo tema (ne servono almeno ${MINIMUM}).`,
        );
      }
      return { name, items: chosen.slice(0, TARGET) };
    },
  };
}

module.exports = { createSelector };
