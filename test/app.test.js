const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../src/app');
const { createStore } = require('../src/store');

const SECRET = 'addon-secret-1234567890';
const API_SECRET = 'api-secret-1234567890';

const film = { imdbId: 'tt0099785', type: 'movie', name: 'Home Alone', year: 1990, poster: 'https://img/1.jpg' };
const serie = { imdbId: 'tt0903747', type: 'series', name: 'Breaking Bad', year: 2008, poster: null };

function capitalize(s) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function selectionError(code, message) {
  return Object.assign(new Error(message), { code });
}

/**
 * Avvia l'app su una porta effimera con un selezionatore finto.
 * `ctx.select` si può sostituire per pilotare l'esito della creazione.
 */
async function start(t, overrides = {}, deps = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'playlist-app-'));
  const store = createStore(path.join(dir, 'playlists.json'));
  const ctx = {
    store,
    calls: [],
    select: async (theme) => ({ name: capitalize(theme), items: [film, serie] }),
  };
  const selector = {
    select: (theme) => {
      ctx.calls.push(theme);
      return ctx.select(theme);
    },
  };
  const config = { addonSecret: SECRET, apiSecret: API_SECRET, catalogMode: 'mixed', ...overrides };
  const server = createApp({ config, store, selector, ...deps }).listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;

  ctx.base = base;
  ctx.get = (url, headers = {}) => fetch(base + url, { headers });
  ctx.getJson = async (url) => (await fetch(base + url)).json();
  ctx.api = (method, url, body, token = API_SECRET) => fetch(base + url, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  ctx.post = (body, token) => ctx.api('POST', '/api/playlists', body, token);
  return ctx;
}

test('manifest senza playlist ha catalogs vuoto e intestazione CORS', async (t) => {
  const ctx = await start(t);
  const res = await ctx.get(`/${SECRET}/manifest.json`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('access-control-allow-origin'), '*');
  assert.equal(res.headers.get('cache-control'), 'no-cache');
  const manifest = await res.json();
  assert.deepEqual(manifest.catalogs, []);
  assert.equal(manifest.version, '1.0.0');
});

test('segmento segreto sbagliato → 404 su manifest e su catalogo', async (t) => {
  const ctx = await start(t);
  const pl = await (await ctx.post({ tema: 'natale' })).json();
  assert.equal((await ctx.get('/segreto-sbagliato/manifest.json')).status, 404);
  assert.equal((await ctx.get(`/segreto-sbagliato/catalog/movie/pl-${pl.id}.json`)).status, 404);
  assert.equal((await ctx.get('/manifest.json')).status, 404);
});

test('POST crea, il manifest la dichiara, il catalogo ne restituisce i titoli', async (t) => {
  const ctx = await start(t);
  const res = await ctx.post({ tema: 'natale' });
  assert.equal(res.status, 201);
  const pl = await res.json();
  assert.equal(pl.name, 'Natale');
  assert.equal(pl.theme, 'natale');
  assert.equal(pl.items.length, 2);

  const manifest = await ctx.getJson(`/${SECRET}/manifest.json`);
  assert.deepEqual(manifest.catalogs, [{ type: 'movie', id: `pl-${pl.id}`, name: pl.name }]);
  assert.equal(manifest.version, '1.0.1');

  const catRes = await ctx.get(`/${SECRET}/catalog/movie/pl-${pl.id}.json`);
  assert.equal(catRes.headers.get('access-control-allow-origin'), '*');
  const cat = await catRes.json();
  assert.equal(cat.metas.length, pl.items.length);
  assert.deepEqual(cat.metas.map((m) => m.id), ['tt0099785', 'tt0903747']);
  assert.equal(cat.cacheMaxAge, 60);
});

test('il tema arriva al selezionatore senza spazi ai bordi', async (t) => {
  const ctx = await start(t);
  await ctx.post({ tema: '  western classici  ' });
  assert.deepEqual(ctx.calls, ['western classici']);
});

test('una seconda playlist non tocca la prima e compare per prima', async (t) => {
  const ctx = await start(t);
  const a = await (await ctx.post({ tema: 'natale' })).json();
  const b = await (await ctx.post({ tema: 'western' })).json();
  const manifest = await ctx.getJson(`/${SECRET}/manifest.json`);
  assert.deepEqual(manifest.catalogs.map((c) => c.id), [`pl-${b.id}`, `pl-${a.id}`]);
  const list = await (await ctx.api('GET', '/api/playlists')).json();
  assert.deepEqual(list.map((p) => p.id), [b.id, a.id]);
  assert.equal((await ctx.getJson(`/${SECRET}/catalog/movie/pl-${a.id}.json`)).metas.length, 2);
});

test('DELETE la toglie dal manifest; il suo catalogo risponde 200 con metas vuoto', async (t) => {
  const ctx = await start(t);
  const a = await (await ctx.post({ tema: 'natale' })).json();
  const b = await (await ctx.post({ tema: 'western' })).json();
  const del = await ctx.api('DELETE', `/api/playlists/${a.id}`);
  assert.equal(del.status, 204);
  const manifest = await ctx.getJson(`/${SECRET}/manifest.json`);
  assert.deepEqual(manifest.catalogs.map((c) => c.id), [`pl-${b.id}`]);
  const gone = await ctx.get(`/${SECRET}/catalog/movie/pl-${a.id}.json`);
  assert.equal(gone.status, 200);
  assert.deepEqual((await gone.json()).metas, []);
});

test('eliminate tutte le playlist, il manifest torna senza cataloghi', async (t) => {
  const ctx = await start(t);
  const a = await (await ctx.post({ tema: 'natale' })).json();
  await ctx.api('DELETE', `/api/playlists/${a.id}`);
  assert.deepEqual((await ctx.getJson(`/${SECRET}/manifest.json`)).catalogs, []);
});

test('DELETE di un id inesistente → 404', async (t) => {
  const ctx = await start(t);
  const res = await ctx.api('DELETE', '/api/playlists/nonesiste');
  assert.equal(res.status, 404);
  assert.equal((await res.json()).error, 'not_found');
});

test('catalogo con skip=100 → metas vuoto', async (t) => {
  const ctx = await start(t);
  const pl = await (await ctx.post({ tema: 'natale' })).json();
  const cat = await ctx.getJson(`/${SECRET}/catalog/movie/pl-${pl.id}/skip=100.json`);
  assert.deepEqual(cat.metas, []);
});

test('modalità split: due righe e cataloghi separati per tipo', async (t) => {
  const ctx = await start(t, { catalogMode: 'split' });
  const pl = await (await ctx.post({ tema: 'natale' })).json();
  const manifest = await ctx.getJson(`/${SECRET}/manifest.json`);
  assert.deepEqual(manifest.catalogs.map((c) => c.id), [`pl-${pl.id}`, `pl-${pl.id}-series`]);
  const serieCat = await ctx.getJson(`/${SECRET}/catalog/series/pl-${pl.id}-series.json`);
  assert.deepEqual(serieCat.metas.map((m) => m.id), ['tt0903747']);
});

test('API senza token o con token sbagliato → 401, e il selezionatore non viene chiamato', async (t) => {
  const ctx = await start(t);
  for (const token of [null, 'sbagliato', API_SECRET + 'x', '']) {
    assert.equal((await ctx.post({ tema: 'natale' }, token)).status, 401);
    assert.equal((await ctx.api('GET', '/api/playlists', undefined, token)).status, 401);
    assert.equal((await ctx.api('DELETE', '/api/playlists/abc', undefined, token)).status, 401);
  }
  assert.deepEqual(ctx.calls, []);
  assert.deepEqual(ctx.store.list(), []);
});

for (const tema of [undefined, '', '   ', 42, null, ['natale'], 'x'.repeat(201)]) {
  test(`tema non valido (${String(JSON.stringify(tema)).slice(0, 12)}) → 400 invalid_theme`, async (t) => {
    const ctx = await start(t);
    const res = await ctx.post({ tema });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.error, 'invalid_theme');
    assert.equal(typeof body.message, 'string');
    assert.deepEqual(ctx.calls, []);
  });
}

test('tema di 200 caratteri esatti è accettato', async (t) => {
  const ctx = await start(t);
  assert.equal((await ctx.post({ tema: 'x'.repeat(200) })).status, 201);
});

test('corpo che non è JSON valido → 400', async (t) => {
  const ctx = await start(t);
  const bad = await fetch(`${ctx.base}/api/playlists`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${API_SECRET}`, 'Content-Type': 'application/json' },
    body: '{"tema": ',
  });
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).error, 'invalid_theme');
});

test('seconda POST mentre la prima è in corso → 409 busy; dopo la fine della prima torna 201', async (t) => {
  const ctx = await start(t);
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let entered;
  const started = new Promise((resolve) => { entered = resolve; });
  ctx.select = async (theme) => {
    entered();
    await gate;
    return { name: capitalize(theme), items: [film] };
  };

  const first = ctx.post({ tema: 'natale' });
  await started;
  const second = await ctx.post({ tema: 'western' });
  assert.equal(second.status, 409);
  assert.equal((await second.json()).error, 'busy');

  release();
  assert.equal((await first).status, 201);
  assert.equal((await ctx.post({ tema: 'western' })).status, 201);
  assert.equal(ctx.store.list().length, 2);
});

test('dopo un errore del selezionatore il blocco viene rilasciato', async (t) => {
  const ctx = await start(t);
  ctx.select = async () => { throw selectionError('llm_failed', 'Il modello non risponde.'); };
  assert.equal((await ctx.post({ tema: 'natale' })).status, 503);
  ctx.select = async (theme) => ({ name: capitalize(theme), items: [film] });
  assert.equal((await ctx.post({ tema: 'natale' })).status, 201);
});

// Mai 502 o 504: Cloudflare ne sostituisce il corpo e il messaggio andrebbe perso.
for (const [code, status] of [['too_few_titles', 422], ['llm_failed', 503], ['tmdb_failed', 503], ['streaming_unreachable', 503]]) {
  test(`errore ${code} → ${status}, niente salvato`, async (t) => {
    const ctx = await start(t);
    ctx.select = async () => { throw selectionError(code, 'Messaggio per l’utente.'); };
    const res = await ctx.post({ tema: 'natale' });
    assert.equal(res.status, status);
    assert.deepEqual(await res.json(), { error: code, message: 'Messaggio per l’utente.' });
    assert.deepEqual(ctx.store.list(), []);
    assert.deepEqual((await ctx.getJson(`/${SECRET}/manifest.json`)).catalogs, []);
  });
}

test('errore imprevisto → 500 internal senza il messaggio originale nel corpo', async (t) => {
  const ctx = await start(t, { logError: () => {} });
  ctx.select = async () => { throw new Error('dettaglio interno riservato'); };
  const res = await ctx.post({ tema: 'natale' });
  assert.equal(res.status, 500);
  const text = await res.text();
  assert.equal(JSON.parse(text).error, 'internal');
  assert.doesNotMatch(text, /dettaglio interno riservato/);
  assert.deepEqual(ctx.store.list(), []);
});

test('le risposte non rivelano il framework', async (t) => {
  const ctx = await start(t);
  assert.equal((await ctx.get(`/${SECRET}/manifest.json`)).headers.get('x-powered-by'), null);
});

test('i cataloghi dichiarano una cache breve nell’intestazione', async (t) => {
  const ctx = await start(t);
  const pl = await (await ctx.post({ tema: 'natale' })).json();
  const res = await ctx.get(`/${SECRET}/catalog/movie/pl-${pl.id}.json`);
  assert.equal(res.headers.get('cache-control'), 'max-age=60, public');
});

test('il segmento segreto distingue maiuscole e minuscole', async (t) => {
  const ctx = await start(t);
  assert.equal((await ctx.get(`/${SECRET.toUpperCase()}/manifest.json`)).status, 404);
  assert.equal((await ctx.get(`/${SECRET}/manifest.json`)).status, 200);
});

test('percorso con codifica malformata → 400 in JSON, senza dettagli interni', async (t) => {
  const ctx = await start(t);
  const res = await ctx.get(`/${SECRET}/catalog/movie/%E0%A4%A.json`);
  assert.equal(res.status, 400);
  const text = await res.text();
  assert.equal(JSON.parse(text).error, 'bad_request');
  assert.doesNotMatch(text, /node_modules|\bat \w+|\.js:\d+/);
});

test('corpo troppo grande → 413 in JSON, senza dettagli interni', async (t) => {
  const ctx = await start(t);
  const res = await ctx.post({ tema: 'x'.repeat(200000) });
  assert.equal(res.status, 413);
  const text = await res.text();
  assert.equal(JSON.parse(text).error, 'too_large');
  assert.doesNotMatch(text, /node_modules|\.js:\d+/);
  assert.deepEqual(ctx.calls, []);
});

/** Account Stremio finto: registra i manifest ricevuti; `fail` lo fa fallire. */
function fakeAccount() {
  const account = {
    manifests: [],
    fail: false,
    async sync(manifest) {
      account.manifests.push(manifest);
      if (account.fail) throw Object.assign(new Error('Stremio non è raggiungibile.'), { code: 'stremio_sync_failed' });
    },
  };
  return account;
}

test('con l’account: dopo la creazione gli arriva il manifest con la nuova riga', async (t) => {
  const account = fakeAccount();
  const ctx = await start(t, {}, { account });
  const res = await ctx.post({ tema: 'natale' });
  assert.equal(res.status, 201);
  const pl = await res.json();
  assert.equal(pl.warning, undefined);
  assert.deepEqual(account.manifests, [await ctx.getJson(`/${SECRET}/manifest.json`)]);
  assert.deepEqual(account.manifests[0].catalogs, [{ type: 'movie', id: `pl-${pl.id}`, name: 'Natale' }]);
});

test('con l’account: dopo l’eliminazione gli arriva il manifest senza la riga', async (t) => {
  const account = fakeAccount();
  const ctx = await start(t, {}, { account });
  const pl = await (await ctx.post({ tema: 'natale' })).json();
  const res = await ctx.api('DELETE', `/api/playlists/${pl.id}`);
  assert.equal(res.status, 204);
  assert.equal(account.manifests.length, 2);
  assert.deepEqual(account.manifests[1].catalogs, []);
  assert.equal(account.manifests[1].version, '1.0.2');
});

test('account non aggiornato alla creazione: la playlist resta, 201 con un avviso', async (t) => {
  const account = fakeAccount();
  account.fail = true;
  const logged = [];
  const ctx = await start(t, { logError: (err) => logged.push(err) }, { account });
  const res = await ctx.post({ tema: 'natale' });
  assert.equal(res.status, 201);
  const pl = await res.json();
  assert.equal(pl.name, 'Natale');
  assert.match(pl.warning, /Stremio non è raggiungibile/);
  assert.equal(ctx.store.list().length, 1);
  // L'avviso vale per la risposta, non fa parte della playlist salvata.
  assert.equal(ctx.store.list()[0].warning, undefined);
  assert.equal(logged.length, 1);
});

test('account non aggiornato all’eliminazione: la playlist è eliminata, 200 con un avviso', async (t) => {
  const account = fakeAccount();
  const ctx = await start(t, { logError: () => {} }, { account });
  const pl = await (await ctx.post({ tema: 'natale' })).json();
  account.fail = true;
  const res = await ctx.api('DELETE', `/api/playlists/${pl.id}`);
  assert.equal(res.status, 200);
  assert.match((await res.json()).warning, /Stremio non è raggiungibile/);
  assert.deepEqual(ctx.store.list(), []);
});

test('errore imprevisto dell’account: avviso generico, senza il messaggio originale', async (t) => {
  const account = { sync: async () => { throw new Error('dettaglio interno'); } };
  const ctx = await start(t, { logError: () => {} }, { account });
  const res = await ctx.post({ tema: 'natale' });
  assert.equal(res.status, 201);
  const { warning } = await res.json();
  assert.equal(typeof warning, 'string');
  assert.doesNotMatch(warning, /dettaglio interno/);
});

test('creazione fallita o eliminazione di un id inesistente: l’account non viene toccato', async (t) => {
  const account = fakeAccount();
  const ctx = await start(t, {}, { account });
  ctx.select = async () => { throw selectionError('too_few_titles', 'Pochi titoli.'); };
  assert.equal((await ctx.post({ tema: 'natale' })).status, 422);
  assert.equal((await ctx.api('DELETE', '/api/playlists/inesistente')).status, 404);
  assert.deepEqual(account.manifests, []);
});

test('gli aggiornamenti dell’account vanno uno alla volta e l’ultimo porta lo stato finale', async (t) => {
  let running = 0;
  let maxRunning = 0;
  const seen = [];
  const account = {
    async sync(manifest) {
      running += 1;
      maxRunning = Math.max(maxRunning, running);
      await new Promise((resolve) => setTimeout(resolve, 30));
      seen.push(manifest.catalogs.length);
      running -= 1;
    },
  };
  const ctx = await start(t, {}, { account });
  const a = await (await ctx.post({ tema: 'uno' })).json();
  const b = await (await ctx.post({ tema: 'due' })).json();
  await Promise.all([
    ctx.api('DELETE', `/api/playlists/${a.id}`),
    ctx.api('DELETE', `/api/playlists/${b.id}`),
  ]);
  assert.equal(maxRunning, 1);
  assert.equal(seen.at(-1), 0);
});

test('GET /api/addon restituisce il percorso del manifest, solo con il segreto', async (t) => {
  const ctx = await start(t);
  const res = await ctx.api('GET', '/api/addon');
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { manifestPath: `/${SECRET}/manifest.json` });
  assert.equal((await ctx.getJson((await (await ctx.api('GET', '/api/addon')).json()).manifestPath)).name, 'Playlist a tema');

  const denied = await ctx.api('GET', '/api/addon', undefined, 'sbagliato-1234567890');
  assert.equal(denied.status, 401);
  assert.doesNotMatch(await denied.text(), new RegExp(SECRET));
});
