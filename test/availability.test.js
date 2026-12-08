const test = require('node:test');
const assert = require('node:assert/strict');
const { createAvailability } = require('../src/availability');

const FILM = { imdbId: 'tt0099785', type: 'movie' };
const SERIE = { imdbId: 'tt0903747', type: 'series' };
const STREAM = { name: 'Stream 1080p', url: 'https://stream.example/proxy/stream.m3u8?sig=abc' };

function streams(list, status = 200) {
  return new Response(JSON.stringify({ streams: list }), { status });
}

/** `responders` associa l'indirizzo base di un addon alla funzione che risponde. */
function availabilityWith(responders, timeoutMs = 1000) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push(String(url));
    const base = Object.keys(responders).find((b) => String(url).startsWith(b));
    return responders[base](String(url), init);
  };
  const availability = createAvailability({ addonUrls: Object.keys(responders), timeoutMs, fetch });
  return { availability, calls };
}

test('film: interroga /stream/movie/tt0099785.json', async () => {
  const { availability, calls } = availabilityWith({ 'http://a': () => streams([STREAM]) });
  await availability.check(FILM);
  assert.deepEqual(calls, ['http://a/stream/movie/tt0099785.json']);
});

test('serie: interroga /stream/series/tt0903747%3A1%3A1.json', async () => {
  const { availability, calls } = availabilityWith({ 'http://a': () => streams([STREAM]) });
  await availability.check(SERIE);
  assert.deepEqual(calls, ['http://a/stream/series/tt0903747%3A1%3A1.json']);
});

test('l’indirizzo base può contenere un segmento di configurazione', async () => {
  const base = 'https://stream.example/%7B%22lang%22%3A%22it%22%7D';
  const { availability, calls } = availabilityWith({ [base]: () => streams([STREAM]) });
  await availability.check(FILM);
  assert.deepEqual(calls, [`${base}/stream/movie/tt0099785.json`]);
});

test('streams con un url → available true, responded true', async () => {
  const { availability } = availabilityWith({ 'http://a': () => streams([STREAM]) });
  assert.deepEqual(await availability.check(FILM), { available: true, responded: true });
});

test('streams vuoto → available false, responded true', async () => {
  const { availability } = availabilityWith({ 'http://a': () => streams([]) });
  assert.deepEqual(await availability.check(FILM), { available: false, responded: true });
});

test('stream senza url non conta come disponibile', async () => {
  const senzaUrl = [
    { name: 'Nessuna sorgente' },
    { name: 'Vuoto', url: '' },
    { name: 'Non http', url: 'magnet:?xt=urn:btih:abc' },
    { name: 'Esterno', externalUrl: 'https://example.com' },
    null,
  ];
  const { availability } = availabilityWith({ 'http://a': () => streams(senzaUrl) });
  assert.deepEqual(await availability.check(FILM), { available: false, responded: true });
});

test('primo addon vuoto, secondo con uno stream → available true', async () => {
  const { availability, calls } = availabilityWith({
    'http://a': () => streams([]),
    'http://b': () => streams([STREAM]),
  });
  assert.deepEqual(await availability.check(FILM), { available: true, responded: true });
  assert.equal(calls.length, 2);
});

test('primo addon disponibile → il secondo non viene interrogato', async () => {
  const { availability, calls } = availabilityWith({
    'http://a': () => streams([STREAM]),
    'http://b': () => streams([STREAM]),
  });
  await availability.check(FILM);
  assert.deepEqual(calls, ['http://a/stream/movie/tt0099785.json']);
});

test('timeout → available false, responded false', async () => {
  // L'addon non risponde mai: la richiesta finisce solo quando scatta il signal.
  // Il timer di AbortSignal.timeout non tiene vivo il processo (nel servizio lo
  // fa il server in ascolto): qui lo fa un timer di guardia, tolto all'abort.
  const never = (url, init) => new Promise((resolve, reject) => {
    const guard = setTimeout(() => reject(new Error('il signal non è mai scattato')), 5000);
    init.signal.addEventListener('abort', () => {
      clearTimeout(guard);
      reject(init.signal.reason);
    });
  });
  const { availability } = availabilityWith({ 'http://a': never }, 30);
  const started = Date.now();
  assert.deepEqual(await availability.check(FILM), { available: false, responded: false });
  assert.ok(Date.now() - started < 900, 'deve arrendersi al timeout configurato');
});

const FAILURES = {
  'errore di rete': () => { throw new TypeError('fetch failed'); },
  'HTTP 500': () => streams([STREAM], 500),
  'HTTP 404': () => new Response('Not found', { status: 404 }),
  'corpo non JSON': () => new Response('<html>Just a moment...</html>', { status: 200 }),
  'streams non è una lista': () => new Response(JSON.stringify({ streams: 'nessuno' }), { status: 200 }),
  'corpo JSON null': () => new Response('null', { status: 200 }),
};

for (const [caso, responder] of Object.entries(FAILURES)) {
  test(`${caso} → available false, responded false, nessuna eccezione`, async () => {
    const { availability } = availabilityWith({ 'http://a': responder });
    assert.deepEqual(await availability.check(FILM), { available: false, responded: false });
  });
}

test('un addon in errore e uno che risponde vuoto → responded true', async () => {
  const { availability } = availabilityWith({
    'http://a': () => { throw new TypeError('fetch failed'); },
    'http://b': () => streams([]),
  });
  assert.deepEqual(await availability.check(FILM), { available: false, responded: true });
});

test('un addon in errore e uno con uno stream → available true', async () => {
  const { availability } = availabilityWith({
    'http://a': () => new Response('errore', { status: 502 }),
    'http://b': () => streams([STREAM]),
  });
  assert.deepEqual(await availability.check(FILM), { available: true, responded: true });
});
