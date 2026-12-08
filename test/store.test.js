const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createStore } = require('../src/store');

function tempFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'playlist-store-'));
  return path.join(dir, 'state', 'playlists.json');
}

const item = { imdbId: 'tt0099785', type: 'movie', name: 'Mamma, ho perso l\'aereo', year: 1990, poster: null };

test('file assente: elenco vuoto, revision 0', () => {
  const store = createStore(tempFile());
  assert.deepEqual(store.list(), []);
  assert.equal(store.revision(), 0);
});

test('create assegna id di 8 caratteri esadecimali e createdAt ISO, e incrementa revision', () => {
  const store = createStore(tempFile());
  const pl = store.create({ name: 'Natale', theme: 'natale', items: [item] });
  assert.match(pl.id, /^[0-9a-f]{8}$/);
  assert.equal(new Date(pl.createdAt).toISOString(), pl.createdAt);
  assert.equal(pl.name, 'Natale');
  assert.equal(pl.theme, 'natale');
  assert.deepEqual(pl.items, [item]);
  assert.equal(store.revision(), 1);
  assert.deepEqual(store.get(pl.id), pl);
});

test('list restituisce la più recente per prima', () => {
  const store = createStore(tempFile());
  const a = store.create({ name: 'Natale', theme: 'natale', items: [item] });
  const b = store.create({ name: 'Western', theme: 'western', items: [item] });
  assert.deepEqual(store.list().map((p) => p.id), [b.id, a.id]);
});

test('due create con lo stesso nome danno due playlist con id diversi', () => {
  const store = createStore(tempFile());
  const a = store.create({ name: 'Natale', theme: 'natale', items: [item] });
  const b = store.create({ name: 'Natale', theme: 'natale', items: [item] });
  assert.notEqual(a.id, b.id);
  assert.equal(store.list().length, 2);
});

test('remove restituisce true e incrementa revision; id inesistente → false, revision invariata', () => {
  const store = createStore(tempFile());
  const pl = store.create({ name: 'Natale', theme: 'natale', items: [item] });
  assert.equal(store.remove('nonesiste'), false);
  assert.equal(store.revision(), 1);
  assert.equal(store.remove(pl.id), true);
  assert.equal(store.revision(), 2);
  assert.deepEqual(store.list(), []);
  assert.equal(store.get(pl.id), undefined);
});

test('un nuovo createStore sullo stesso file ritrova playlist e revision', () => {
  const file = tempFile();
  const first = createStore(file);
  const a = first.create({ name: 'Natale', theme: 'natale', items: [item] });
  const b = first.create({ name: 'Western', theme: 'western', items: [item] });
  first.remove(a.id);
  const second = createStore(file);
  assert.deepEqual(second.list(), [b]);
  assert.equal(second.revision(), 3);
});

test('file con JSON non valido: createStore lancia un errore che nomina il file', () => {
  const file = tempFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{"playlists": [');
  assert.throws(() => createStore(file), new RegExp(path.basename(file)));
  assert.equal(fs.readFileSync(file, 'utf8'), '{"playlists": [');
});

test('file con struttura inattesa: createStore lancia un errore che nomina il file', () => {
  const file = tempFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{"playlists": "no"}');
  assert.throws(() => createStore(file), new RegExp(path.basename(file)));
});

test('il salvataggio non lascia file temporanei nella cartella', () => {
  const file = tempFile();
  const store = createStore(file);
  store.create({ name: 'Natale', theme: 'natale', items: [item] });
  assert.deepEqual(fs.readdirSync(path.dirname(file)), [path.basename(file)]);
});

test('le modifiche fatte a ciò che list restituisce non toccano lo stato', () => {
  const store = createStore(tempFile());
  store.create({ name: 'Natale', theme: 'natale', items: [item] });
  store.list()[0].name = 'Cambiato';
  store.list().pop();
  assert.equal(store.list()[0].name, 'Natale');
});

test('salvataggio fallito in create: errore, e lo stato in memoria resta quello di prima', () => {
  const file = tempFile();
  const store = createStore(file);
  const kept = store.create({ name: 'Natale', theme: 'natale', items: [item] });
  // Una cartella al posto del file temporaneo fa fallire la scrittura.
  fs.mkdirSync(`${file}.tmp`);
  assert.throws(() => store.create({ name: 'Western', theme: 'western', items: [item] }));
  assert.deepEqual(store.list(), [kept]);
  assert.equal(store.revision(), 1);
  assert.deepEqual(createStore(file).list(), [kept]);
});

test('salvataggio fallito in remove: errore, e la playlist resta', () => {
  const file = tempFile();
  const store = createStore(file);
  const kept = store.create({ name: 'Natale', theme: 'natale', items: [item] });
  fs.mkdirSync(`${file}.tmp`);
  assert.throws(() => store.remove(kept.id));
  assert.deepEqual(store.list(), [kept]);
  assert.equal(store.revision(), 1);
});
