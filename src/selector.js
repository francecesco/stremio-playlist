const TARGET = 12; // titoli al massimo per playlist
const MINIMUM = 5; // sotto questa soglia la playlist non viene creata
const CONCURRENCY = 3; // verifiche di disponibilità in parallelo
const UNREACHABLE_AFTER = 2 * CONCURRENCY; // verifiche senza alcuna risposta dopo cui ci si arrende

function selectionError(code, message) {
  return Object.assign(new Error(message), { code });
}

/**
 * Sceglie i titoli di una playlist: candidati dall'LLM, risolti su TMDB e
 * tenuti solo se riproducibili sugli addon di streaming. Se il tema si può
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
     * streaming_unreachable oppure too_few_titles.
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

      const streamingMute = () => checks >= UNREACHABLE_AFTER && !someoneResponded;

      // Un gruppo alla volta, nell'ordine ricevuto: ci si ferma appena
      // raggiunto il numero voluto, senza verificare i candidati restanti.
      async function consider(list, accept) {
        for (let i = 0; i < list.length && chosen.length < TARGET; i += CONCURRENCY) {
          const group = list.slice(i, i + CONCURRENCY);
          const kept = await Promise.all(group.map(async (candidate) => {
            const item = await tmdb.resolve(candidate);
            if (!item || seen.has(item.imdbId) || !accept(item)) return null;
            seen.add(item.imdbId);

            checks += 1;
            const result = await availability.check(item);
            if (result.responded) someoneResponded = true;
            return result.available ? item : null;
          }));
          chosen.push(...kept.filter(Boolean));

          // Addon di streaming muti: inutile aspettare un timeout per ogni candidato.
          if (streamingMute()) break;
        }
      }

      // Prima le scelte dell'LLM, che conosce il tema; il catalogo solo per
      // completare, e solo se serve.
      await consider(candidates, inPeriod);
      if (discover && chosen.length < TARGET && !streamingMute()) {
        await consider(await tmdb.discover(discover), () => true);
      }

      // Nessuna risposta valida da nessun addon: il problema è lo streaming, non il tema.
      if (checks > 0 && !someoneResponded) {
        throw selectionError(
          'streaming_unreachable',
          'Gli addon di streaming non rispondono: impossibile verificare i titoli.',
        );
      }
      if (chosen.length < MINIMUM) {
        throw selectionError(
          'too_few_titles',
          `Solo ${chosen.length} titoli disponibili per questo tema (ne servono almeno ${MINIMUM}).`,
        );
      }
      return { name, items: chosen.slice(0, TARGET) };
    },
  };
}

module.exports = { createSelector };
