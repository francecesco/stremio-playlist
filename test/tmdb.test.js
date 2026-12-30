const test = require('node:test');
const assert = require('node:assert/strict');
const { createTmdb } = require('../src/tmdb');

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

/**
 * TMDB finto: `routes` associa il percorso (senza host) a una funzione che
 * riceve i parametri della query e restituisce la risposta.
 */
function tmdbWith(routes) {
  const calls = [];
  const fetch = async (input, init) => {
    const url = new URL(input);
    calls.push({ url, init, path: url.pathname, query: Object.fromEntries(url.searchParams) });
    const handler = routes[url.pathname];
    if (!handler) return json({ status_message: 'not found' }, 404);
    return handler(url.searchParams);
  };
  return { tmdb: createTmdb({ apiKey: 'chiave-tmdb', fetch }), calls };
}

const HOME_ALONE = { id: 771, title: 'Mamma, ho perso l\'aereo', release_date: '1990-11-16', poster_path: '/abc.jpg', original_language: 'en' };
const BREAKING_BAD = { id: 1396, name: 'Breaking Bad', first_air_date: '2008-01-20', poster_path: '/bb.jpg', original_language: 'en' };

test('film: cerca in /search/movie con anno e lingua it-IT, poi legge external_ids', async () => {
  const { tmdb, calls } = tmdbWith({
    '/3/search/movie': () => json({ results: [HOME_ALONE, { id: 2, title: 'Altro' }] }),
    '/3/movie/771/external_ids': () => json({ imdb_id: 'tt0099785' }),
  });
  const item = await tmdb.resolve({ title: 'Home Alone', year: 1990, type: 'movie' });
  assert.deepEqual(item, {
    imdbId: 'tt0099785',
    type: 'movie',
    name: 'Mamma, ho perso l\'aereo',
    year: 1990,
    poster: 'https://image.tmdb.org/t/p/w500/abc.jpg',
    originalLanguage: 'en',
  });
  assert.equal(calls[0].url.origin, 'https://api.themoviedb.org');
  assert.deepEqual(calls[0].query, { api_key: 'chiave-tmdb', language: 'it-IT', query: 'Home Alone', year: '1990' });
  assert.equal(calls[1].query.api_key, 'chiave-tmdb');
  assert.ok(calls[0].init.signal instanceof AbortSignal);
});

test('serie: usa /search/tv e first_air_date_year, e il campo name', async () => {
  const { tmdb, calls } = tmdbWith({
    '/3/search/tv': () => json({ results: [BREAKING_BAD] }),
    '/3/tv/1396/external_ids': () => json({ imdb_id: 'tt0903747' }),
  });
  const item = await tmdb.resolve({ title: 'Breaking Bad', year: 2008, type: 'series' });
  assert.deepEqual(item, {
    imdbId: 'tt0903747',
    type: 'series',
    name: 'Breaking Bad',
    year: 2008,
    poster: 'https://image.tmdb.org/t/p/w500/bb.jpg',
    originalLanguage: 'en',
  });
  assert.equal(calls[0].query.first_air_date_year, '2008');
  assert.equal('year' in calls[0].query, false);
});

test('senza anno il parametro dell’anno non viene inviato', async () => {
  const { tmdb, calls } = tmdbWith({
    '/3/search/movie': () => json({ results: [HOME_ALONE] }),
    '/3/movie/771/external_ids': () => json({ imdb_id: 'tt0099785' }),
  });
  await tmdb.resolve({ title: 'Home Alone', year: null, type: 'movie' });
  assert.equal('year' in calls[0].query, false);
  assert.equal(calls.length, 2);
});

test('nessun risultato con l’anno → riprova senza anno', async () => {
  const { tmdb, calls } = tmdbWith({
    '/3/search/movie': (q) => json({ results: q.has('year') ? [] : [HOME_ALONE] }),
    '/3/movie/771/external_ids': () => json({ imdb_id: 'tt0099785' }),
  });
  const item = await tmdb.resolve({ title: 'Home Alone', year: 1991, type: 'movie' });
  assert.equal(item.imdbId, 'tt0099785');
  assert.deepEqual(calls.map((c) => c.path), ['/3/search/movie', '/3/search/movie', '/3/movie/771/external_ids']);
});

test('nessun risultato nemmeno senza anno → null', async () => {
  const { tmdb, calls } = tmdbWith({ '/3/search/movie': () => json({ results: [] }) });
  assert.equal(await tmdb.resolve({ title: 'Film inventato', year: 2001, type: 'movie' }), null);
  assert.equal(calls.length, 2);
});

test('senza anno e senza risultati → null con una sola ricerca', async () => {
  const { tmdb, calls } = tmdbWith({ '/3/search/movie': () => json({ results: [] }) });
  assert.equal(await tmdb.resolve({ title: 'Film inventato', year: null, type: 'movie' }), null);
  assert.equal(calls.length, 1);
});

test('imdb_id assente, vuoto o malformato → null', async () => {
  for (const imdb_id of [undefined, null, '', 'nm0000001']) {
    const { tmdb } = tmdbWith({
      '/3/search/movie': () => json({ results: [HOME_ALONE] }),
      '/3/movie/771/external_ids': () => json({ imdb_id }),
    });
    assert.equal(await tmdb.resolve({ title: 'Home Alone', year: 1990, type: 'movie' }), null);
  }
});

test('poster_path e data assenti → poster null e year null', async () => {
  const { tmdb } = tmdbWith({
    '/3/search/movie': () => json({ results: [{ id: 771, title: 'Senza dati', release_date: '', poster_path: null }] }),
    '/3/movie/771/external_ids': () => json({ imdb_id: 'tt0099785' }),
  });
  const item = await tmdb.resolve({ title: 'Senza dati', year: null, type: 'movie' });
  assert.equal(item.poster, null);
  assert.equal(item.year, null);
});

test('titolo con caratteri speciali (&, ?, accenti) viene codificato nell’URL', async () => {
  const { tmdb, calls } = tmdbWith({ '/3/search/tv': () => json({ results: [] }) });
  await tmdb.resolve({ title: 'Dash & Lily: perché? #1', year: null, type: 'series' });
  assert.equal(calls[0].query.query, 'Dash & Lily: perché? #1');
  assert.equal(calls[0].path, '/3/search/tv');
});

test('risposta 500 o errore di rete → errore con code tmdb_failed', async () => {
  const candidate = { title: 'Home Alone', year: 1990, type: 'movie' };

  const ricerca = tmdbWith({ '/3/search/movie': () => json({}, 500) });
  await assert.rejects(ricerca.tmdb.resolve(candidate), { code: 'tmdb_failed' });

  const dettagli = tmdbWith({
    '/3/search/movie': () => json({ results: [HOME_ALONE] }),
    '/3/movie/771/external_ids': () => json({}, 503),
  });
  await assert.rejects(dettagli.tmdb.resolve(candidate), { code: 'tmdb_failed' });

  const rete = createTmdb({ apiKey: 'k', fetch: async () => { throw new TypeError('fetch failed'); } });
  await assert.rejects(rete.resolve(candidate), { code: 'tmdb_failed' });

  const nonJson = createTmdb({ apiKey: 'k', fetch: async () => new Response('<html>', { status: 200 }) });
  await assert.rejects(nonJson.resolve(candidate), { code: 'tmdb_failed' });
});

test('chiave non valida (401) → tmdb_failed, e il messaggio non contiene la chiave', async () => {
  const { tmdb } = tmdbWith({ '/3/search/movie': () => json({ status_message: 'Invalid API key' }, 401) });
  await assert.rejects(tmdb.resolve({ title: 'Home Alone', year: 1990, type: 'movie' }), (err) => {
    assert.equal(err.code, 'tmdb_failed');
    assert.doesNotMatch(err.message, /chiave-tmdb/);
    return true;
  });
});

// --- Ricerca per genere e periodo ---

const TODAY = () => new Date('2026-12-03T10:00:00Z');

function discoverWith(routes) {
  const calls = [];
  const fetch = async (input) => {
    const url = new URL(input);
    calls.push({ path: url.pathname, query: Object.fromEntries(url.searchParams) });
    const handler = routes[url.pathname];
    if (!handler) return json({ status_message: 'not found' }, 404);
    return handler(url.searchParams);
  };
  return { tmdb: createTmdb({ apiKey: 'chiave-tmdb', fetch, now: TODAY }), calls };
}

const filter = (overrides = {}) => ({
  types: ['movie', 'series'], genres: [], yearFrom: null, yearTo: null, language: null, ...overrides,
});

test('discover film: genere, periodo, popolarità, niente contenuti per adulti', async () => {
  const { tmdb, calls } = discoverWith({
    '/3/discover/movie': () => json({ results: [
      { id: 10, title: 'Film Uno', release_date: '2026-03-01', poster_path: '/uno.jpg', popularity: 50 },
      { id: 11, title: 'Film Due', release_date: '', poster_path: null, popularity: 40 },
    ] }),
  });
  const found = await tmdb.discover(filter({ types: ['movie'], genres: ['horror'], yearFrom: 2025, yearTo: 2025 }));
  assert.deepEqual(found, [
    { tmdbId: 10, type: 'movie', title: 'Film Uno', year: 2026, poster: 'https://image.tmdb.org/t/p/w500/uno.jpg', originalLanguage: null },
    { tmdbId: 11, type: 'movie', title: 'Film Due', year: null, poster: null, originalLanguage: null },
  ]);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].query, {
    api_key: 'chiave-tmdb',
    language: 'it-IT',
    sort_by: 'popularity.desc',
    include_adult: 'false',
    with_genres: '27',
    'primary_release_date.gte': '2025-01-01',
    'primary_release_date.lte': '2025-12-31',
  });
});

test('discover: l’anno in corso si ferma a oggi, per non proporre titoli non ancora usciti', async () => {
  const { tmdb, calls } = discoverWith({ '/3/discover/movie': () => json({ results: [] }) });
  await tmdb.discover(filter({ types: ['movie'], yearFrom: 2026, yearTo: 2027 }));
  assert.equal(calls[0].query['primary_release_date.gte'], '2026-01-01');
  assert.equal(calls[0].query['primary_release_date.lte'], '2026-12-03');
});

test('discover: periodo tutto nel futuro → nessuna richiesta, nessun titolo', async () => {
  const { tmdb, calls } = discoverWith({});
  assert.deepEqual(await tmdb.discover(filter({ yearFrom: 2027, yearTo: 2028 })), []);
  assert.equal(calls.length, 0);
});

test('discover senza periodo: solo titoli già usciti', async () => {
  const { tmdb, calls } = discoverWith({ '/3/discover/movie': () => json({ results: [] }) });
  await tmdb.discover(filter({ types: ['movie'], genres: ['western'] }));
  assert.equal('primary_release_date.gte' in calls[0].query, false);
  assert.equal(calls[0].query['primary_release_date.lte'], '2026-12-03');
});

test('discover serie: /discover/tv, generi delle serie e date di prima messa in onda', async () => {
  const { tmdb, calls } = discoverWith({
    '/3/discover/tv': () => json({ results: [
      { id: 20, name: 'Serie Uno', first_air_date: '2025-09-10', poster_path: '/s.jpg', popularity: 9 },
    ] }),
  });
  const found = await tmdb.discover(filter({ types: ['series'], genres: ['science_fiction', 'crime'], yearFrom: 2025, yearTo: 2025, language: 'it' }));
  assert.deepEqual(found, [
    { tmdbId: 20, type: 'series', title: 'Serie Uno', year: 2025, poster: 'https://image.tmdb.org/t/p/w500/s.jpg', originalLanguage: null },
  ]);
  assert.equal(calls[0].query.with_genres, '10765,80');
  assert.equal(calls[0].query['first_air_date.gte'], '2025-01-01');
  assert.equal(calls[0].query['first_air_date.lte'], '2025-12-31');
  assert.equal(calls[0].query.with_original_language, 'it');
});

test('discover: un genere che per le serie non esiste esclude le serie', async () => {
  const { tmdb, calls } = discoverWith({ '/3/discover/movie': () => json({ results: [] }) });
  await tmdb.discover(filter({ genres: ['horror'] }));
  assert.deepEqual(calls.map((c) => c.path), ['/3/discover/movie']);
});

test('discover: film e serie insieme, dal più popolare', async () => {
  const { tmdb } = discoverWith({
    '/3/discover/movie': () => json({ results: [
      { id: 1, title: 'F1', release_date: '2026-01-01', popularity: 30 },
      { id: 2, title: 'F2', release_date: '2026-01-01', popularity: 10 },
    ] }),
    '/3/discover/tv': () => json({ results: [{ id: 3, name: 'S1', first_air_date: '2026-01-01', popularity: 20 }] }),
  });
  const found = await tmdb.discover(filter({ genres: ['comedy'], yearFrom: 2026, yearTo: 2026 }));
  assert.deepEqual(found.map((c) => c.title), ['F1', 'S1', 'F2']);
});

test('discover: errore di TMDB → tmdb_failed', async () => {
  const { tmdb } = discoverWith({ '/3/discover/movie': () => json({}, 500) });
  await assert.rejects(tmdb.discover(filter({ types: ['movie'], genres: ['horror'] })), { code: 'tmdb_failed' });
});

test('resolve di un titolo arrivato da discover: nessuna ricerca, solo external_ids', async () => {
  const { tmdb, calls } = discoverWith({ '/3/movie/10/external_ids': () => json({ imdb_id: 'tt1234567' }) });
  const item = await tmdb.resolve({ tmdbId: 10, type: 'movie', title: 'Film Uno', year: 2026, poster: 'https://image.tmdb.org/t/p/w500/uno.jpg' });
  assert.deepEqual(item, {
    imdbId: 'tt1234567', type: 'movie', name: 'Film Uno', year: 2026, poster: 'https://image.tmdb.org/t/p/w500/uno.jpg',
    originalLanguage: null,
  });
  assert.deepEqual(calls.map((c) => c.path), ['/3/movie/10/external_ids']);
});

test('resolve di una serie arrivata da discover senza ID IMDb → null', async () => {
  const { tmdb } = discoverWith({ '/3/tv/20/external_ids': () => json({ imdb_id: null }) });
  assert.equal(await tmdb.resolve({ tmdbId: 20, type: 'series', title: 'S', year: null, poster: null }), null);
});

test('discover: i candidati portano la lingua originale, e resolve la conserva', async () => {
  const { tmdb } = tmdbWith({
    '/3/discover/movie': () => json({ results: [{ id: 10, title: 'Film Uno', original_language: 'it' }] }),
    '/3/movie/10/external_ids': () => json({ imdb_id: 'tt1234567' }),
  });
  const [candidate] = await tmdb.discover({ types: ['movie'], genres: ['comedy'], yearFrom: null, yearTo: null, language: null });
  assert.equal(candidate.originalLanguage, 'it');
  assert.equal((await tmdb.resolve(candidate)).originalLanguage, 'it');
});
