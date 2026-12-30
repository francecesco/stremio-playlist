const test = require('node:test');
const assert = require('node:assert/strict');
const { loadConfig } = require('../src/config');

const valid = {
  ADDON_SECRET: 'a'.repeat(16),
  API_SECRET: 'b'.repeat(16),
  TMDB_API_KEY: 'tmdb',
  LLM_BASE_URL: 'https://llm.example/v1',
  LLM_API_KEY: 'key',
  LLM_MODEL: 'model',
  STREAM_ADDON_URLS: 'http://stream:10000',
};

test('valori predefiniti con SELECTOR=fixed', () => {
  const c = loadConfig({ ADDON_SECRET: 'a'.repeat(16), API_SECRET: 'b'.repeat(16), SELECTOR: 'fixed' });
  assert.equal(c.port, 10010);
  assert.equal(c.catalogMode, 'mixed');
  assert.equal(c.stateFile, './state/playlists.json');
  assert.equal(c.selector, 'fixed');
  assert.equal(c.streamTimeoutMs, 20000);
});

test('configurazione completa con SELECTOR=real', () => {
  const c = loadConfig({ ...valid, PORT: '8080', CATALOG_MODE: 'split', STREAM_TIMEOUT_MS: '5000' });
  assert.equal(c.port, 8080);
  assert.equal(c.catalogMode, 'split');
  assert.equal(c.selector, 'real');
  assert.equal(c.tmdbApiKey, 'tmdb');
  assert.equal(c.llmBaseUrl, 'https://llm.example/v1');
  assert.equal(c.llmApiKey, 'key');
  assert.equal(c.llmModel, 'model');
  assert.equal(c.streamTimeoutMs, 5000);
  assert.equal(c.addonSecret, 'a'.repeat(16));
  assert.equal(c.apiSecret, 'b'.repeat(16));
});

test('elenca tutte le variabili mancanti in un solo errore', () => {
  assert.throws(() => loadConfig({}), (e) =>
    ['ADDON_SECRET', 'API_SECRET', 'TMDB_API_KEY', 'LLM_BASE_URL', 'LLM_API_KEY', 'LLM_MODEL', 'STREAM_ADDON_URLS']
      .every((n) => e.message.includes(n)));
});

test('con SELECTOR=fixed le chiavi esterne non sono richieste', () => {
  assert.doesNotThrow(() => loadConfig({ ADDON_SECRET: 'a'.repeat(16), API_SECRET: 'b'.repeat(16), SELECTOR: 'fixed' }));
});

test('rifiuta ADDON_SECRET con caratteri non adatti a un URL', () => {
  assert.throws(() => loadConfig({ ...valid, ADDON_SECRET: 'abc/def?ghi#jkl mno' }), /ADDON_SECRET/);
});

test('rifiuta segreti più corti di 16 caratteri', () => {
  assert.throws(() => loadConfig({ ...valid, ADDON_SECRET: 'corto' }), /ADDON_SECRET/);
  assert.throws(() => loadConfig({ ...valid, API_SECRET: 'corto' }), /API_SECRET/);
});

test('rifiuta CATALOG_MODE, SELECTOR e PORT non validi', () => {
  assert.throws(() => loadConfig({ ...valid, CATALOG_MODE: 'altro' }), /CATALOG_MODE/);
  assert.throws(() => loadConfig({ ...valid, SELECTOR: 'altro' }), /SELECTOR/);
  assert.throws(() => loadConfig({ ...valid, PORT: 'abc' }), /PORT/);
});

test('STREAM_ADDON_URLS diventa una lista senza barra finale', () => {
  const c = loadConfig({ ...valid, STREAM_ADDON_URLS: 'http://a:1/, https://b/x/' });
  assert.deepEqual(c.streamAddonUrls, ['http://a:1', 'https://b/x']);
});

test('rifiuta STREAM_ADDON_URLS che non sono URL http(s)', () => {
  assert.throws(() => loadConfig({ ...valid, STREAM_ADDON_URLS: 'ftp://a, non-un-url' }), /STREAM_ADDON_URLS/);
});

test('STREMIO_AUTH_KEY è facoltativa: vuota se assente, senza spazi se presente', () => {
  const base = { ADDON_SECRET: 'a'.repeat(16), API_SECRET: 'b'.repeat(16), SELECTOR: 'fixed' };
  assert.equal(loadConfig(base).stremioAuthKey, '');
  assert.equal(loadConfig({ ...base, STREMIO_AUTH_KEY: ' chiave \n' }).stremioAuthKey, 'chiave');
});

test('ITALIAN_CATALOG_URL è facoltativa, ma se c’è deve essere un indirizzo http(s) con {type}', () => {
  assert.equal(loadConfig(valid).italianCatalogUrl, '');
  const url = 'https://catalogo.example/list/{type}/?lang=it';
  assert.equal(loadConfig({ ...valid, ITALIAN_CATALOG_URL: ` ${url} ` }).italianCatalogUrl, url);
  assert.throws(() => loadConfig({ ...valid, ITALIAN_CATALOG_URL: 'https://catalogo.example/list' }), /ITALIAN_CATALOG_URL/);
  assert.throws(() => loadConfig({ ...valid, ITALIAN_CATALOG_URL: 'ftp://x/{type}' }), /ITALIAN_CATALOG_URL/);
});
