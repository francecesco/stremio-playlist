const test = require('node:test');
const assert = require('node:assert/strict');
const { buildManifest, findCatalog } = require('../src/addon');

const film = { imdbId: 'tt0099785', type: 'movie', name: 'Mamma, ho perso l\'aereo', year: 1990, poster: 'https://img/1.jpg' };
const serie = { imdbId: 'tt0903747', type: 'series', name: 'Breaking Bad', year: 2008, poster: 'https://img/2.jpg' };

const natale = { id: 'aaaa1111', name: 'Natale', theme: 'natale', createdAt: '2026-11-28T10:00:00.000Z', items: [film, serie] };
const western = { id: 'bbbb2222', name: 'Western', theme: 'western', createdAt: '2026-11-27T10:00:00.000Z', items: [film] };
const soloFilm = { id: 'cccc3333', name: 'Disney', theme: 'disney', createdAt: '2026-11-26T10:00:00.000Z', items: [film] };
const soloSerie = { id: 'dddd4444', name: 'Sitcom', theme: 'sitcom', createdAt: '2026-11-25T10:00:00.000Z', items: [serie] };

test('nessuna playlist → catalogs vuoto', () => {
  assert.deepEqual(buildManifest([], { mode: 'mixed', revision: 0 }).catalogs, []);
  assert.deepEqual(buildManifest([], { mode: 'split', revision: 0 }).catalogs, []);
});

test('campi fissi del manifest', () => {
  const m = buildManifest([], { mode: 'mixed', revision: 0 });
  assert.equal(m.id, 'local.playlist-a-tema');
  assert.equal(m.name, 'Playlist a tema');
  assert.equal(m.description, 'Righe a tema create su richiesta');
  assert.deepEqual(m.resources, ['catalog']);
  assert.deepEqual(m.types, ['movie', 'series']);
  assert.deepEqual(m.idPrefixes, ['tt']);
});

test('version segue la revision', () => {
  assert.equal(buildManifest([], { mode: 'mixed', revision: 7 }).version, '1.0.7');
});

test('mixed: un catalogo per playlist, nell’ordine ricevuto', () => {
  const m = buildManifest([natale, western], { mode: 'mixed', revision: 2 });
  assert.deepEqual(m.catalogs, [
    { type: 'movie', id: 'pl-aaaa1111', name: 'Natale' },
    { type: 'movie', id: 'pl-bbbb2222', name: 'Western' },
  ]);
});

test('mixed: il catalogo contiene film e serie, ciascuno col suo tipo', () => {
  const { metas } = findCatalog([natale], 'movie', 'pl-aaaa1111', 'mixed');
  assert.deepEqual(metas.map((m) => m.type), ['movie', 'series']);
  assert.equal(metas[0].id, 'tt0099785');
  assert.deepEqual(metas[0], {
    id: 'tt0099785', type: 'movie', name: 'Mamma, ho perso l\'aereo', poster: 'https://img/1.jpg', releaseInfo: '1990',
  });
});

test('split: la riga Serie esiste solo se la playlist ha serie', () => {
  const m = buildManifest([natale, soloFilm], { mode: 'split', revision: 1 });
  assert.deepEqual(m.catalogs.map((c) => c.id), ['pl-aaaa1111', 'pl-aaaa1111-series', 'pl-cccc3333']);
  assert.deepEqual(m.catalogs[1], { type: 'series', id: 'pl-aaaa1111-series', name: 'Natale · Serie' });
});

test('split: la riga dei film esiste solo se la playlist ha film', () => {
  const m = buildManifest([soloSerie], { mode: 'split', revision: 1 });
  assert.deepEqual(m.catalogs, [{ type: 'series', id: 'pl-dddd4444-series', name: 'Sitcom · Serie' }]);
});

test('split: ogni catalogo contiene solo il suo tipo', () => {
  const film = findCatalog([natale], 'movie', 'pl-aaaa1111', 'split');
  const serie = findCatalog([natale], 'series', 'pl-aaaa1111-series', 'split');
  assert.deepEqual(film.metas.map((m) => m.id), ['tt0099785']);
  assert.deepEqual(serie.metas.map((m) => m.id), ['tt0903747']);
});

test('catalogo sconosciuto o tipo non corrispondente → null', () => {
  assert.equal(findCatalog([natale], 'movie', 'pl-zzzz', 'mixed'), null);
  assert.equal(findCatalog([natale], 'series', 'pl-aaaa1111', 'mixed'), null);
  assert.equal(findCatalog([natale], 'movie', 'pl-aaaa1111-series', 'split'), null);
  assert.equal(findCatalog([natale], 'series', 'pl-aaaa1111-series', 'mixed'), null);
  assert.equal(findCatalog([soloFilm], 'series', 'pl-cccc3333-series', 'split'), null);
  assert.equal(findCatalog([natale], 'movie', 'aaaa1111', 'mixed'), null);
});

test('poster e anno null non compaiono nel meta', () => {
  const nudo = { ...natale, items: [{ imdbId: 'tt0000001', type: 'movie', name: 'Senza dati', year: null, poster: null }] };
  const { metas } = findCatalog([nudo], 'movie', 'pl-aaaa1111', 'mixed');
  assert.deepEqual(metas, [{ id: 'tt0000001', type: 'movie', name: 'Senza dati' }]);
});
