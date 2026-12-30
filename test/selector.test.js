const test = require('node:test');
const assert = require('node:assert/strict');
const { createSelector } = require('../src/selector');

function candidates(n, type = 'movie') {
  return Array.from({ length: n }, (_, i) => ({ title: `Titolo ${i + 1}`, year: 2000 + i, type }));
}

/** Converte "Titolo 7" in un Item con imdbId tt0000007. */
function itemFor(candidate) {
  const n = Number(candidate.title.split(' ')[1]);
  return {
    imdbId: `tt${String(n).padStart(7, '0')}`,
    type: candidate.type,
    name: candidate.title,
    year: candidate.year,
    poster: null,
  };
}

/**
 * Collaboratori finti. Predefinito: l'LLM propone 30 film, TMDB li trova
 * tutti, e sono tutti disponibili.
 */
function setup(overrides = {}) {
  const log = { suggest: [], resolve: [], check: [], running: 0, maxRunning: 0 };
  const llm = {
    suggest: async (theme) => {
      log.suggest.push(theme);
      return (overrides.suggest || (async () => ({ name: 'Natale', candidates: candidates(30) })))(theme);
    },
  };
  const tmdb = {
    resolve: async (candidate) => {
      log.resolve.push(candidate.title);
      return (overrides.resolve || (async (c) => itemFor(c)))(candidate);
    },
  };
  const availability = {
    check: async (item) => {
      log.check.push(item.imdbId);
      log.running += 1;
      log.maxRunning = Math.max(log.maxRunning, log.running);
      // Cede il controllo, così le verifiche lanciate insieme si sovrappongono davvero.
      await new Promise((resolve) => setImmediate(resolve));
      try {
        return await (overrides.check || (async () => ({ available: true, responded: true })))(item);
      } finally {
        log.running -= 1;
      }
    },
  };
  return { selector: createSelector({ llm, tmdb, availability }), log };
}

const number = (item) => Number(item.imdbId.slice(2));

test('30 candidati tutti disponibili → 12 titoli, nell’ordine dell’LLM', async () => {
  const { selector, log } = setup();
  const result = await selector.select('natale');
  assert.equal(result.name, 'Natale');
  assert.deepEqual(result.items.map(number), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  assert.deepEqual(log.suggest, ['natale']);
});

test('raggiunti 12 non verifica altri candidati', async () => {
  const { selector, log } = setup();
  await selector.select('natale');
  assert.equal(log.check.length, 12);
  assert.equal(log.resolve.length, 12);
});

test('scarta i non trovati su TMDB e i non disponibili, tiene gli altri', async () => {
  const { selector } = setup({
    resolve: async (c) => (c.title === 'Titolo 2' ? null : itemFor(c)),
    check: async (item) => ({ available: number(item) % 3 !== 0, responded: true }),
  });
  const { items } = await selector.select('natale');
  // Senza il 2 (non trovato) e senza i multipli di 3 (non disponibili).
  assert.deepEqual(items.map(number), [1, 4, 5, 7, 8, 10, 11, 13, 14, 16, 17, 19]);
});

test('l’ordine dell’LLM è rispettato anche se le verifiche finiscono in ordine diverso', async () => {
  const { selector } = setup({
    check: async (item) => {
      // Il primo di ogni gruppo è il più lento a rispondere.
      const delay = number(item) % 3 === 1 ? 15 : 1;
      await new Promise((resolve) => setTimeout(resolve, delay));
      return { available: true, responded: true };
    },
  });
  const { items } = await selector.select('natale');
  assert.deepEqual(items.map(number), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
});

test('due candidati che risolvono allo stesso imdbId: tenuto una volta, verificato una volta', async () => {
  const { selector, log } = setup({
    // "Titolo 2" e "Titolo 4" sono lo stesso film di "Titolo 1" (stesso gruppo e gruppo successivo).
    resolve: async (c) => (['Titolo 2', 'Titolo 4'].includes(c.title) ? itemFor({ ...c, title: 'Titolo 1' }) : itemFor(c)),
  });
  const { items } = await selector.select('natale');
  const ids = items.map((i) => i.imdbId);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(log.check.filter((id) => id === 'tt0000001').length, 1);
  assert.equal(items.length, 12);
});

test('mai più di 3 verifiche in corso insieme', async () => {
  const { selector, log } = setup();
  await selector.select('natale');
  assert.equal(log.maxRunning, 3);
});

test('4 disponibili → too_few_titles con "4" nel messaggio', async () => {
  const { selector } = setup({ check: async (item) => ({ available: number(item) <= 4, responded: true }) });
  await assert.rejects(selector.select('natale'), (err) => {
    assert.equal(err.code, 'too_few_titles');
    assert.equal(err.message, 'Solo 4 titoli disponibili in italiano per questo tema (ne servono almeno 5).');
    return true;
  });
});

test('esattamente 5 disponibili → riuscita con 5 titoli', async () => {
  const { selector, log } = setup({ check: async (item) => ({ available: number(item) <= 5, responded: true }) });
  const { items } = await selector.select('natale');
  assert.equal(items.length, 5);
  assert.equal(log.check.length, 30);
});

test('meno candidati del necessario: usa quelli che ci sono', async () => {
  const { selector } = setup({ suggest: async () => ({ name: 'Pochi', candidates: candidates(7) }) });
  const { items } = await selector.select('natale');
  assert.equal(items.length, 7);
});

test('nessun addon risponde → streaming_unreachable, non too_few_titles', async () => {
  const { selector } = setup({ check: async () => ({ available: false, responded: false }) });
  await assert.rejects(selector.select('natale'), (err) => {
    assert.equal(err.code, 'streaming_unreachable');
    assert.equal(err.message, 'Gli addon di streaming non rispondono: impossibile verificare i titoli.');
    return true;
  });
});

test('addon che rispondono ma niente di disponibile → too_few_titles', async () => {
  const { selector } = setup({ check: async () => ({ available: false, responded: true }) });
  await assert.rejects(selector.select('natale'), (err) => {
    assert.equal(err.code, 'too_few_titles');
    assert.match(err.message, /Solo 0 titoli/);
    return true;
  });
});

test('basta una risposta valida tra tanti timeout per non dichiarare lo streaming irraggiungibile', async () => {
  const { selector } = setup({
    check: async (item) => ({ available: false, responded: number(item) === 5 }),
  });
  await assert.rejects(selector.select('natale'), { code: 'too_few_titles' });
});

test('nessun candidato trovato su TMDB → too_few_titles, nessuna verifica fatta', async () => {
  const { selector, log } = setup({ resolve: async () => null });
  await assert.rejects(selector.select('natale'), { code: 'too_few_titles' });
  assert.equal(log.check.length, 0);
});

test('errore tmdb_failed su un solo candidato: quel titolo è saltato, la playlist si crea', async () => {
  const failure = Object.assign(new Error('TMDB non è raggiungibile.'), { code: 'tmdb_failed' });
  const { selector } = setup({
    resolve: async (c) => { if (c.title === 'Titolo 5') throw failure; return itemFor(c); },
  });
  const { items } = await selector.select('natale');
  assert.deepEqual(items.map(number), [1, 2, 3, 4, 6, 7, 8, 9, 10, 11, 12, 13]);
});

test('TMDB che non risponde mai → tmdb_failed, senza provare tutti i candidati', async () => {
  const failure = Object.assign(new Error('TMDB non è raggiungibile.'), { code: 'tmdb_failed' });
  const { selector, log } = setup({ resolve: async () => { throw failure; } });
  await assert.rejects(selector.select('natale'), (err) => err === failure);
  assert.equal(log.resolve.length, 6);
  assert.deepEqual(log.check, []);
});

test('TMDB che fallisce spesso ma non sempre: si usano i titoli risolti', async () => {
  const failure = Object.assign(new Error('TMDB ha risposto con un errore (HTTP 500).'), { code: 'tmdb_failed' });
  const { selector } = setup({
    resolve: async (c) => { if (Number(c.title.split(' ')[1]) % 2 === 0) throw failure; return itemFor(c); },
  });
  const { items } = await selector.select('natale');
  assert.deepEqual(items.map(number), [1, 3, 5, 7, 9, 11, 13, 15, 17, 19, 21, 23]);
});

test('TMDB fallisce su tutti tranne pochi → tmdb_failed, non too_few_titles', async () => {
  const failure = Object.assign(new Error('TMDB non è raggiungibile.'), { code: 'tmdb_failed' });
  const { selector } = setup({
    resolve: async (c) => { if (c.title !== 'Titolo 1') throw failure; return itemFor(c); },
  });
  await assert.rejects(selector.select('natale'), { code: 'tmdb_failed' });
});

test('un errore imprevisto nella ricerca di un titolo interrompe la creazione', async () => {
  const bug = new TypeError('imprevisto');
  const { selector } = setup({ resolve: async () => { throw bug; } });
  await assert.rejects(selector.select('natale'), (err) => err === bug);
});

test('errore llm_failed → passa invariato, TMDB mai chiamato', async () => {
  const failure = Object.assign(new Error('Il modello non risponde.'), { code: 'llm_failed' });
  const { selector, log } = setup({ suggest: async () => { throw failure; } });
  await assert.rejects(selector.select('natale'), (err) => err === failure);
  assert.equal(log.resolve.length, 0);
});

test('film e serie convivono nel risultato col proprio tipo', async () => {
  const mixed = candidates(12).map((c, i) => ({ ...c, type: i % 2 === 0 ? 'movie' : 'series' }));
  const { selector } = setup({ suggest: async () => ({ name: 'Misto', candidates: mixed }) });
  const { items } = await selector.select('natale');
  assert.deepEqual(items.map((i) => i.type), mixed.map((c) => c.type));
});

test('addon di streaming muto: si arrende dopo i primi due gruppi, senza verificare tutti i candidati', async () => {
  const { selector, log } = setup({ check: async () => ({ available: false, responded: false }) });
  await assert.rejects(selector.select('natale'), { code: 'streaming_unreachable' });
  assert.equal(log.check.length, 6);
});

// --- Titoli presi dal catalogo quando la memoria del modello non basta ---

const DISCOVER = { types: ['movie'], genres: ['horror'], yearFrom: 2026, yearTo: 2026, language: null };

/** Candidati come li restituisce tmdb.discover: "Titolo 101", "Titolo 102", … */
function discovered(n, year = 2026) {
  return Array.from({ length: n }, (_, i) => ({
    tmdbId: 101 + i, type: 'movie', title: `Titolo ${101 + i}`, year, poster: null,
  }));
}

function setupDiscover({ fromLlm, fromCatalog = discovered(20), discover = DISCOVER, catalogError }) {
  const log = { check: [] };
  const filters = [];
  const llm = {
    suggest: async () => ({ name: 'Horror 2026', candidates: fromLlm, ...(discover ? { discover } : {}) }),
  };
  const tmdb = {
    resolve: async (candidate) => itemFor(candidate),
    discover: async (filter) => {
      filters.push(filter);
      if (catalogError) throw catalogError;
      return fromCatalog;
    },
  };
  const availability = {
    check: async (item) => {
      log.check.push(item.imdbId);
      return { available: true, responded: true };
    },
  };
  return { selector: createSelector({ llm, tmdb, availability }), log, filters };
}

test('il modello non conosce nessun titolo: la playlist si riempie dal catalogo', async () => {
  const { selector, filters } = setupDiscover({ fromLlm: [] });
  const { name, items } = await selector.select('horror del 2026');
  assert.equal(name, 'Horror 2026');
  assert.deepEqual(items.map(number), [101, 102, 103, 104, 105, 106, 107, 108, 109, 110, 111, 112]);
  assert.deepEqual(filters, [DISCOVER]);
});

test('prima i titoli del modello, poi il catalogo completa fino a 12', async () => {
  const fromLlm = candidates(3).map((c) => ({ ...c, year: 2026 }));
  const { selector } = setupDiscover({ fromLlm });
  const { items } = await selector.select('horror del 2026');
  assert.deepEqual(items.map(number), [1, 2, 3, 101, 102, 103, 104, 105, 106, 107, 108, 109]);
});

test('se i titoli del modello bastano, il catalogo non viene interrogato', async () => {
  const fromLlm = candidates(30).map((c) => ({ ...c, year: 2026 }));
  const { selector, filters } = setupDiscover({ fromLlm });
  assert.equal((await selector.select('horror del 2026')).items.length, 12);
  assert.deepEqual(filters, []);
});

test('senza filtro il catalogo non viene mai interrogato', async () => {
  const { selector, filters } = setupDiscover({ fromLlm: candidates(4), discover: null });
  await assert.rejects(selector.select('natale'), { code: 'too_few_titles' });
  assert.deepEqual(filters, []);
});

test('con un periodo, i titoli del modello fuori periodo sono scartati senza verificarli', async () => {
  // candidates() assegna gli anni 2000, 2001, …: tutti fuori dal 2026.
  const { selector, log } = setupDiscover({ fromLlm: candidates(5) });
  const { items } = await selector.select('horror del 2026');
  assert.deepEqual(items.map(number).slice(0, 3), [101, 102, 103]);
  assert.equal(log.check.includes('tt0000001'), false);
});

test('un titolo del modello senza anno noto non viene scartato per il periodo', async () => {
  const fromLlm = [{ title: 'Titolo 1', year: null, type: 'movie' }];
  const { selector } = setupDiscover({ fromLlm });
  assert.equal(number((await selector.select('horror del 2026')).items[0]), 1);
});

test('un titolo presente sia nel modello sia nel catalogo compare una volta sola', async () => {
  const fromLlm = [{ title: 'Titolo 101', year: 2026, type: 'movie' }];
  const { selector } = setupDiscover({ fromLlm });
  const numbers = (await selector.select('horror del 2026')).items.map(number);
  assert.equal(numbers.filter((n) => n === 101).length, 1);
  assert.equal(numbers.length, 12);
});

test('catalogo vuoto e modello senza titoli → too_few_titles', async () => {
  const { selector } = setupDiscover({ fromLlm: [], fromCatalog: [] });
  await assert.rejects(selector.select('horror del 2026'), { code: 'too_few_titles' });
});

test('catalogo non raggiungibile ma titoli del modello sufficienti: la playlist si crea lo stesso', async () => {
  const fromLlm = candidates(6).map((c) => ({ ...c, year: 2026 }));
  const { selector } = setupDiscover({ fromLlm, catalogError: Object.assign(new Error('TMDB giù'), { code: 'tmdb_failed' }) });
  assert.deepEqual((await selector.select('horror del 2026')).items.map(number), [1, 2, 3, 4, 5, 6]);
});

test('catalogo non raggiungibile e titoli del modello insufficienti → tmdb_failed', async () => {
  const failure = Object.assign(new Error('TMDB giù'), { code: 'tmdb_failed' });
  const { selector } = setupDiscover({ fromLlm: [], catalogError: failure });
  await assert.rejects(selector.select('horror del 2026'), (err) => err === failure);
});

test('la lingua originale arriva alla verifica ma non finisce nella playlist', async () => {
  const seen = [];
  const { selector } = setup({
    resolve: async (c) => ({ ...itemFor(c), originalLanguage: 'it' }),
    check: async (item) => { seen.push(item.originalLanguage); return { available: true, responded: true }; },
  });
  const { items } = await selector.select('natale');
  assert.ok(seen.length > 0 && seen.every((language) => language === 'it'));
  assert.ok(items.every((item) => !('originalLanguage' in item)));
});
