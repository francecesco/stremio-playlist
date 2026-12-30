const test = require('node:test');
const assert = require('node:assert/strict');
const { createItalianCatalog } = require('../src/italian-catalog');

const URL_TEMPLATE = 'https://catalogo.example/list/{type}/?lang=it';
const FILM = { imdbId: 'tt0000001', type: 'movie' };
const SERIE = { imdbId: 'tt0000002', type: 'series' };

function catalogWith(responder) {
  const calls = [];
  const clock = { ms: 0 };
  const fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return responder(String(url), calls.length);
  };
  return { catalog: createItalianCatalog({ url: URL_TEMPLATE, fetch, now: () => clock.ms }), calls, clock };
}

const list = (...ids) => new Response(JSON.stringify(ids.map((id) => ({ tmdb_id: 1, imdb_id: id }))));

test('film nel catalogo → true, fuori → false', async () => {
  const { catalog, calls } = catalogWith(() => list('tt0000001', null));
  assert.equal(await catalog.has(FILM), true);
  assert.equal(await catalog.has({ ...FILM, imdbId: 'tt0000009' }), false);
  assert.equal(calls[0].url, 'https://catalogo.example/list/movie/?lang=it');
  assert.ok(calls[0].init.signal instanceof AbortSignal);
});

test('le serie si cercano nel loro elenco', async () => {
  const { catalog, calls } = catalogWith((url) => (url.includes('/tv/') ? list('tt0000002') : list()));
  assert.equal(await catalog.has(SERIE), true);
  assert.deepEqual(calls.map((c) => c.url), ['https://catalogo.example/list/tv/?lang=it']);
});

test('verifiche contemporanee → un solo scaricamento', async () => {
  const { catalog, calls } = catalogWith(() => list('tt0000001'));
  assert.deepEqual(await Promise.all([catalog.has(FILM), catalog.has(FILM), catalog.has(FILM)]), [true, true, true]);
  assert.equal(calls.length, 1);
});

test('l’elenco si riscarica dopo 12 ore', async () => {
  const { catalog, calls, clock } = catalogWith((url, n) => (n === 1 ? list() : list('tt0000001')));
  assert.equal(await catalog.has(FILM), false);
  clock.ms = 12 * 3600 * 1000 - 1;
  assert.equal(await catalog.has(FILM), false);
  clock.ms += 1;
  assert.equal(await catalog.has(FILM), true);
  assert.equal(calls.length, 2);
});

for (const [description, failure] of [
  ['rete assente', () => { throw new TypeError('fetch failed'); }],
  ['HTTP 500', () => new Response('errore', { status: 500 })],
  ['corpo non JSON', () => new Response('<html>')],
  ['JSON che non è una lista', () => new Response('{"error":"no"}')],
]) {
  test(`catalogo non disponibile, ${description} → false, e si riprova dopo un minuto`, async () => {
    const { catalog, calls, clock } = catalogWith((url, n) => (n === 1 ? failure() : list('tt0000001')));
    assert.equal(await catalog.has(FILM), false);
    assert.equal(await catalog.has(FILM), false);
    assert.equal(calls.length, 1);
    clock.ms = 60 * 1000;
    assert.equal(await catalog.has(FILM), true);
  });
}
