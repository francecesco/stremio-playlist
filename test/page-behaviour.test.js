// Esegue lo script della pagina in un DOM simulato, contro il servizio vero.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { createApp } = require('../src/app');
const { createStore } = require('../src/store');

const API_SECRET = 'api-secret-1234567890';
const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');

const film = { imdbId: 'tt0099785', type: 'movie', name: 'Home Alone', year: 1990, poster: null };
const serie = { imdbId: 'tt0903747', type: 'series', name: '<b>Breaking</b> Bad', year: null, poster: null };

async function open(t, { storedSecret, select, confirmAnswer = true, wrapFetch, account } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'playlist-page-'));
  const store = createStore(path.join(dir, 'playlists.json'));
  const selector = { select: select || (async (theme) => ({ name: theme, items: [film, serie] })) };
  const config = { addonSecret: 'a'.repeat(16), apiSecret: API_SECRET, catalogMode: 'mixed', logError: () => {} };
  const server = createApp({ config, store, selector, account }).listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  const confirms = [];
  const dom = new JSDOM(html, {
    url: `${base}/`,
    runScripts: 'dangerously',
    beforeParse(window) {
      const real = (url, options) => fetch(new URL(url, base), options);
      window.fetch = wrapFetch ? wrapFetch(real) : real;
      window.confirm = (message) => { confirms.push(message); return confirmAnswer; };
      window.alert = () => { throw new Error('alert non deve essere mai chiamato'); };
      if (storedSecret) window.localStorage.setItem('playlist-api-secret', storedSecret);
    },
  });
  t.after(() => { dom.window.close(); server.close(); });

  const document = dom.window.document;
  const page = {
    store,
    confirms,
    document,
    window: dom.window,
    $: (selector) => document.querySelector(selector),
    text: (selector) => document.querySelector(selector).textContent,
    submit(formId, inputId, value) {
      document.getElementById(inputId).value = value;
      document.getElementById(formId).dispatchEvent(new dom.window.Event('submit', { cancelable: true, bubbles: true }));
    },
    async until(condition, what) {
      for (let i = 0; i < 200; i += 1) {
        if (condition()) return;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.fail(`condizione mai raggiunta: ${what}`);
    },
  };
  return page;
}

test('senza segreto salvato chiede il segreto e non mostra la gestione', async (t) => {
  const page = await open(t);
  assert.equal(page.$('#login').hidden, false);
  assert.equal(page.$('#manager').hidden, true);
});

test('segreto sbagliato: lo richiede di nuovo e non lo conserva', async (t) => {
  const page = await open(t);
  page.submit('login-form', 'secret', 'sbagliato');
  await page.until(() => page.$('#secret').placeholder === 'Segreto non valido, riprova', 'richiesta del segreto');
  assert.equal(page.$('#manager').hidden, true);
  assert.equal(page.window.localStorage.getItem('playlist-api-secret'), null);
});

test('segreto giusto: entra, lo conserva e mostra che non ci sono playlist', async (t) => {
  const page = await open(t);
  page.submit('login-form', 'secret', API_SECRET);
  await page.until(() => !page.$('#manager').hidden, 'gestione visibile');
  assert.equal(page.$('#login').hidden, true);
  assert.equal(page.window.localStorage.getItem('playlist-api-secret'), API_SECRET);
  assert.match(page.text('#playlists'), /Nessuna playlist/);
});

test('segreto salvato non più valido: torna alla richiesta e lo cancella', async (t) => {
  const page = await open(t, { storedSecret: 'vecchio-segreto-scaduto' });
  await page.until(() => !page.$('#login').hidden, 'richiesta del segreto');
  assert.equal(page.window.localStorage.getItem('playlist-api-secret'), null);
});

test('crea una playlist: mostra l’attesa, poi nome, tema, titoli con anno e tipo', async (t) => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const page = await open(t, {
    storedSecret: API_SECRET,
    select: async () => { await gate; return { name: 'Natale', items: [film, serie] }; },
  });
  await page.until(() => !page.$('#manager').hidden, 'gestione visibile');

  page.submit('create-form', 'theme', '  film di natale ');
  assert.equal(page.text('#status'), 'Sto scegliendo e verificando i titoli, può volerci un minuto…');
  assert.equal(page.$('#create-button').disabled, true);

  release();
  await page.until(() => page.$('.card') !== null, 'scheda della playlist');
  assert.equal(page.text('.card h2'), 'Natale');
  assert.match(page.text('.card .meta'), /Tema: film di natale/);
  const rows = [...page.document.querySelectorAll('.card li')].map((li) => li.textContent);
  assert.deepEqual(rows, ['Home Alone · 1990 · film', '<b>Breaking</b> Bad · serie']);
  assert.equal(page.$('#create-button').disabled, false);
  assert.equal(page.$('#theme').value, '');
  assert.match(page.text('#status'), /Creata “Natale” con 2 titoli\./);
});

test('nomi e temi con HTML compaiono come testo, senza creare elementi', async (t) => {
  const evil = '<img src=x onerror=alert(1)>';
  const page = await open(t, { storedSecret: API_SECRET, select: async (theme) => ({ name: theme, items: [film, serie] }) });
  await page.until(() => !page.$('#manager').hidden, 'gestione visibile');
  page.submit('create-form', 'theme', evil);
  await page.until(() => page.$('.card') !== null, 'scheda della playlist');
  assert.equal(page.text('.card h2'), evil);
  assert.equal(page.document.querySelectorAll('img, b, script:not(:first-of-type)').length, 0);
});

test('errore dell’API: mostra il messaggio ricevuto e riattiva il pulsante', async (t) => {
  const failure = Object.assign(new Error('Solo 2 titoli disponibili per questo tema (ne servono almeno 5).'), { code: 'too_few_titles' });
  const page = await open(t, { storedSecret: API_SECRET, select: async () => { throw failure; } });
  await page.until(() => !page.$('#manager').hidden, 'gestione visibile');
  page.submit('create-form', 'theme', 'tema impossibile');
  await page.until(() => page.$('#status').classList.contains('error'), 'messaggio di errore');
  assert.equal(page.text('#status'), failure.message);
  assert.equal(page.$('#create-button').disabled, false);
  assert.equal(page.$('#theme').value, 'tema impossibile');
  assert.equal(page.$('.card'), null);
});

test('elimina: chiede conferma, poi la playlist sparisce', async (t) => {
  const page = await open(t, { storedSecret: API_SECRET });
  page.store.create({ name: 'Natale', theme: 'natale', items: [film] });
  page.store.create({ name: 'Western', theme: 'western', items: [film] });
  await page.until(() => page.document.querySelectorAll('.card').length === 2, 'due schede');
  assert.deepEqual([...page.document.querySelectorAll('.card h2')].map((h) => h.textContent), ['Western', 'Natale']);

  page.$('.card button').click();
  await page.until(() => page.document.querySelectorAll('.card').length === 1, 'una scheda');
  assert.deepEqual(page.confirms, ['Eliminare la playlist “Western”?']);
  assert.equal(page.text('.card h2'), 'Natale');
  assert.deepEqual(page.store.list().map((p) => p.name), ['Natale']);
});

test('elimina annullato: non succede nulla', async (t) => {
  const page = await open(t, { storedSecret: API_SECRET, confirmAnswer: false });
  page.store.create({ name: 'Natale', theme: 'natale', items: [film] });
  await page.until(() => page.$('.card') !== null, 'scheda');
  page.$('.card button').click();
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(page.store.list().length, 1);
  assert.equal(page.document.querySelectorAll('.card').length, 1);
});

test('errore non 401 al caricamento: la gestione resta visibile con il messaggio', async (t) => {
  const page = await open(t, {
    storedSecret: API_SECRET,
    wrapFetch: () => async () => new Response('Bad gateway', { status: 502 }),
  });
  await page.until(() => page.$('#status').classList.contains('error'), 'messaggio di errore');
  assert.equal(page.$('#manager').hidden, false);
  assert.equal(page.$('#login').hidden, true);
  assert.match(page.text('#status'), /errore 502/);
});

test('risposta persa durante la creazione: l’elenco viene ricaricato e mostra la playlist salvata', async (t) => {
  // Il servizio completa la creazione, ma al browser arriva l'errore del proxy.
  const page = await open(t, {
    storedSecret: API_SECRET,
    wrapFetch: (real) => async (url, options) => {
      const response = await real(url, options);
      if (options && options.method === 'POST') return new Response('timeout', { status: 524 });
      return response;
    },
  });
  await page.until(() => !page.$('#manager').hidden, 'gestione visibile');
  page.submit('create-form', 'theme', 'natale');
  await page.until(() => page.$('.card') !== null, 'scheda della playlist salvata');
  assert.equal(page.$('#status').classList.contains('error'), true);
  assert.match(page.text('#status'), /controlla l’elenco/);
  assert.equal(page.$('#create-button').disabled, false);
});

const brokenAccount = {
  sync: async () => {
    throw Object.assign(new Error('La sessione è scaduta.'), { code: 'stremio_sync_failed' });
  },
};

test('creazione con Stremio non aggiornato: la playlist compare e l’avviso è in evidenza', async (t) => {
  const page = await open(t, { storedSecret: API_SECRET, account: brokenAccount });
  await page.until(() => page.$('#manager').hidden === false, 'gestione visibile');
  page.submit('create-form', 'theme', 'natale');
  await page.until(() => page.document.querySelectorAll('.card').length === 1, 'playlist in elenco');
  assert.match(page.text('#status'), /Creata “natale”/);
  assert.match(page.text('#status'), /Stremio non è stato aggiornato: La sessione è scaduta\./);
  assert.match(page.$('#status').className, /error/);
});

test('eliminazione con Stremio non aggiornato: la playlist sparisce e l’avviso è in evidenza', async (t) => {
  const page = await open(t, { storedSecret: API_SECRET, account: brokenAccount });
  await page.until(() => page.$('#manager').hidden === false, 'gestione visibile');
  page.submit('create-form', 'theme', 'natale');
  await page.until(() => page.document.querySelectorAll('.card').length === 1, 'playlist in elenco');
  page.$('.card button').click();
  await page.until(() => page.document.querySelectorAll('.card').length === 0, 'playlist sparita');
  assert.match(page.text('#status'), /Eliminata “natale”/);
  assert.match(page.text('#status'), /Stremio non è stato aggiornato/);
  assert.match(page.$('#status').className, /error/);
});

const ADDON_PATH = `/${'a'.repeat(16)}/manifest.json`;

test('dopo l’accesso mostra l’indirizzo dell’addon, con l’host da cui è aperta la pagina', async (t) => {
  const page = await open(t, { storedSecret: API_SECRET });
  const expected = page.window.location.origin + ADDON_PATH;
  await page.until(() => page.$('#addon-url').value === expected, 'indirizzo dell’addon');
  assert.equal(page.$('#addon-url').readOnly, true);
  assert.equal(page.$('#addon').hidden, false);
  // Il collegamento apre direttamente Stremio sulla finestra di installazione.
  assert.equal(page.$('#addon-open').getAttribute('href'), expected.replace(/^https?:/, 'stremio:'));
});

test('“Copia” mette l’indirizzo negli appunti e lo conferma', async (t) => {
  const page = await open(t, { storedSecret: API_SECRET });
  const expected = page.window.location.origin + ADDON_PATH;
  await page.until(() => page.$('#addon-url').value === expected, 'indirizzo dell’addon');
  const copied = [];
  Object.defineProperty(page.window.navigator, 'clipboard', {
    configurable: true,
    value: { writeText: async (text) => { copied.push(text); } },
  });
  page.$('#addon-copy').click();
  await page.until(() => page.text('#addon-copy') === 'Copiato', 'conferma della copia');
  assert.deepEqual(copied, [expected]);
});

test('senza accesso agli appunti “Copia” seleziona l’indirizzo e dice come copiarlo', async (t) => {
  const page = await open(t, { storedSecret: API_SECRET });
  await page.until(() => page.$('#addon-url').value !== '', 'indirizzo dell’addon');
  Object.defineProperty(page.window.navigator, 'clipboard', {
    configurable: true,
    value: { writeText: async () => { throw new Error('negato'); } },
  });
  page.$('#addon-copy').click();
  await page.until(() => /selezionato/.test(page.text('#status')), 'istruzione per copiare a mano');
  const input = page.$('#addon-url');
  assert.equal(input.selectionStart, 0);
  assert.equal(input.selectionEnd, input.value.length);
});

test('dimenticando il segreto l’indirizzo dell’addon sparisce dalla pagina', async (t) => {
  const page = await open(t, { storedSecret: API_SECRET });
  await page.until(() => page.$('#addon-url').value !== '', 'indirizzo dell’addon');
  page.$('#logout').click();
  assert.equal(page.$('#addon-url').value, '');
  assert.equal(page.$('#addon-open').getAttribute('href'), '#');
  assert.equal(page.$('#manager').hidden, true);
});
