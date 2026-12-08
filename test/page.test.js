const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../src/app');
const { createStore } = require('../src/store');

const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');

test('GET / serve la pagina senza token', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'playlist-page-'));
  const store = createStore(path.join(dir, 'playlists.json'));
  const config = { addonSecret: 'a'.repeat(16), apiSecret: 'b'.repeat(16), catalogMode: 'mixed' };
  const server = createApp({ config, store, selector: { select: async () => ({ name: '', items: [] }) } }).listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => server.close());

  const res = await fetch(`http://127.0.0.1:${server.address().port}/`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  assert.equal(await res.text(), html);
});

test('la pagina non usa innerHTML, insertAdjacentHTML né document.write', () => {
  assert.doesNotMatch(html, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
});

test('la pagina non carica risorse da altri host', () => {
  assert.doesNotMatch(html, /(src|href)=["']https?:\/\//);
  assert.doesNotMatch(html, /@import|url\(\s*["']?https?:/);
});

test('la pagina ha il campo del tema, il pulsante di creazione e il messaggio di attesa', () => {
  assert.match(html, /Crea playlist/);
  assert.match(html, /Sto scegliendo e verificando i titoli, può volerci un minuto…/);
  assert.match(html, /maxlength="200"/);
});

test('la pagina chiama l’API con il segreto come Bearer e chiede conferma prima di eliminare', () => {
  assert.match(html, /\/api\/playlists/);
  assert.match(html, /Bearer /);
  assert.match(html, /confirm\(/);
  assert.match(html, /localStorage/);
});

test('la pagina è adatta al telefono e dichiara la lingua', () => {
  assert.match(html, /<html lang="it">/);
  assert.match(html, /<meta name="viewport" content="width=device-width, initial-scale=1">/);
});
