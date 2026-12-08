const test = require('node:test');
const assert = require('node:assert/strict');
const { createStremioAccount } = require('../src/stremio-account');

const ADDON_SECRET = 'addon-secret-1234567890';
const AUTH_KEY = 'chiave-di-sessione';
const OUR_URL = `https://playlist.example/${ADDON_SECRET}/manifest.json`;

function manifest(revision, catalogs = []) {
  return { id: 'local.playlist-a-tema', version: `1.0.${revision}`, name: 'Playlist a tema', catalogs };
}

const other = (name) => ({
  transportUrl: `https://${name}.example/manifest.json`,
  manifest: { id: `org.${name}`, version: '1.0.0', name },
  flags: { official: false, protected: false },
});
const ours = (m) => ({ transportUrl: OUR_URL, manifest: m, flags: { official: false, protected: false } });

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

/**
 * API di Stremio finta: tiene in memoria la raccolta e registra le chiamate.
 * `handlers` permette di sostituire la risposta di un metodo.
 */
function apiWith(addons, handlers = {}) {
  const state = { addons, calls: [] };
  const fetch = async (input, init) => {
    const url = new URL(input);
    const body = JSON.parse(init.body);
    const method = url.pathname.split('/').pop();
    state.calls.push({ url, init, method, body });
    if (handlers[method]) return handlers[method](body);
    if (method === 'addonCollectionGet') return json({ result: { addons: state.addons, lastModified: 'x' } });
    if (method === 'addonCollectionSet') {
      state.addons = body.addons;
      return json({ result: { success: true } });
    }
    return json({}, 404);
  };
  const account = createStremioAccount({ authKey: AUTH_KEY, addonSecret: ADDON_SECRET, fetch });
  return { account, state };
}

test('aggiorna il manifest del nostro addon e lo porta al primo posto', async () => {
  const a = other('a');
  const b = other('b');
  const { account, state } = apiWith([a, ours(manifest(1)), b]);
  const fresh = manifest(2, [{ type: 'movie', id: 'pl-1', name: 'Natale' }]);

  await account.sync(fresh);

  assert.deepEqual(state.addons, [ours(fresh), a, b]);
});

test('le chiamate vanno all\'API di Stremio con la chiave nel corpo', async () => {
  const { account, state } = apiWith([other('a'), ours(manifest(1))]);
  await account.sync(manifest(2));

  const [get, set] = state.calls;
  assert.equal(get.url.href, 'https://api.strem.io/api/addonCollectionGet');
  assert.equal(get.init.method, 'POST');
  assert.deepEqual(get.body, { type: 'AddonCollectionGet', authKey: AUTH_KEY, update: true });
  assert.equal(set.url.href, 'https://api.strem.io/api/addonCollectionSet');
  assert.equal(set.body.type, 'AddonCollectionSet');
  assert.equal(set.body.authKey, AUTH_KEY);
  assert.ok(get.init.signal instanceof AbortSignal);
  assert.ok(set.init.signal instanceof AbortSignal);
});

test('conserva gli altri campi della nostra voce e non tocca gli altri addon', async () => {
  const a = { ...other('a'), flags: { official: true, protected: true } };
  const mine = { ...ours(manifest(1)), flags: { official: false, protected: false }, extra: 'x' };
  const { account, state } = apiWith([a, mine]);

  await account.sync(manifest(2));

  assert.deepEqual(state.addons[0], { ...mine, manifest: manifest(2) });
  assert.deepEqual(state.addons[1], a);
});

test('già primo e con lo stesso manifest: non riscrive la raccolta', async () => {
  const { account, state } = apiWith([ours(manifest(3)), other('a')]);
  await account.sync(manifest(3));
  assert.deepEqual(state.calls.map((c) => c.method), ['addonCollectionGet']);
});

test('riconosce la nostra voce dal segmento segreto, qualunque sia l\'host', async () => {
  const local = { ...ours(manifest(1)), transportUrl: `http://127.0.0.1:10010/${ADDON_SECRET}/manifest.json` };
  const { account, state } = apiWith([other('a'), local]);
  await account.sync(manifest(2));
  assert.equal(state.addons[0].transportUrl, local.transportUrl);
  assert.deepEqual(state.addons[0].manifest, manifest(2));
});

test('un altro addon con lo stesso id ma senza il segreto non viene toccato', async () => {
  const twin = { ...ours(manifest(1)), transportUrl: 'https://altrove.example/altro-segreto-123456/manifest.json' };
  const { account, state } = apiWith([twin, other('a')]);
  await assert.rejects(account.sync(manifest(2)), { code: 'stremio_sync_failed' });
  assert.deepEqual(state.calls.map((c) => c.method), ['addonCollectionGet']);
});

test('addon non installato nell\'account → errore che lo spiega, nessuna scrittura', async () => {
  const { account, state } = apiWith([other('a')]);
  await assert.rejects(account.sync(manifest(2)), (err) => {
    assert.equal(err.code, 'stremio_sync_failed');
    assert.match(err.message, /non è installato/);
    return true;
  });
  assert.deepEqual(state.calls.map((c) => c.method), ['addonCollectionGet']);
});

test('chiave rifiutata dall\'API → errore con il messaggio di Stremio', async () => {
  const { account } = apiWith([], {
    addonCollectionGet: () => json({ error: { message: 'Session does not exist', code: 1 } }),
  });
  await assert.rejects(account.sync(manifest(2)), (err) => {
    assert.equal(err.code, 'stremio_sync_failed');
    assert.match(err.message, /Session does not exist/);
    return true;
  });
});

test('errore HTTP, rete assente o risposta illeggibile → stremio_sync_failed', async () => {
  const cases = [
    () => json({}, 500),
    () => { throw new TypeError('fetch failed'); },
    () => new Response('<html>', { status: 200 }),
    () => json({ result: { addons: 'non un elenco' } }),
  ];
  for (const addonCollectionGet of cases) {
    const { account } = apiWith([], { addonCollectionGet });
    await assert.rejects(account.sync(manifest(2)), { code: 'stremio_sync_failed' });
  }
});

test('scrittura non riuscita → stremio_sync_failed', async () => {
  const { account } = apiWith([other('a'), ours(manifest(1))], {
    addonCollectionSet: () => json({ result: { success: false } }),
  });
  await assert.rejects(account.sync(manifest(2)), { code: 'stremio_sync_failed' });
});

test('il messaggio d\'errore non contiene mai la chiave', async () => {
  const { account } = apiWith([], {
    addonCollectionGet: () => json({ error: { message: `bad key ${AUTH_KEY}` } }),
  });
  await assert.rejects(account.sync(manifest(2)), (err) => {
    assert.ok(!err.message.includes(AUTH_KEY));
    return true;
  });
});

// --- Allineamento all'avvio, con nuovi tentativi ---

const { syncAtStartup } = require('../src/stremio-account');

function startupWith(outcomes) {
  const log = { attempts: 0, sleeps: [], messages: [], manifests: [] };
  let revision = 0;
  const account = {
    async sync(m) {
      log.manifests.push(m);
      const outcome = outcomes[log.attempts];
      log.attempts += 1;
      if (outcome) throw outcome;
    },
  };
  const run = (options = {}) => syncAtStartup({
    account,
    manifest: () => manifest(revision += 1),
    sleep: async (ms) => { log.sleeps.push(ms); },
    log: (message) => log.messages.push(message),
    ...options,
  });
  return { run, log };
}

const transient = () => Object.assign(new Error('L\'account Stremio non è raggiungibile.'), { code: 'stremio_sync_failed', transient: true });
const permanent = () => Object.assign(new Error('Stremio ha rifiutato la richiesta: Session does not exist'), { code: 'stremio_sync_failed' });

test('avvio: riesce al primo colpo, nessuna attesa', async () => {
  const { run, log } = startupWith([null]);
  assert.equal(await run(), true);
  assert.equal(log.attempts, 1);
  assert.deepEqual(log.sleeps, []);
  assert.deepEqual(log.messages, ['Account Stremio allineato.']);
});

test('avvio: rete non pronta, ritenta dopo l’attesa e poi riesce con il manifest del momento', async () => {
  const { run, log } = startupWith([transient(), transient(), null]);
  assert.equal(await run({ delayMs: 10000 }), true);
  assert.equal(log.attempts, 3);
  assert.deepEqual(log.sleeps, [10000, 10000]);
  assert.deepEqual(log.manifests.map((m) => m.version), ['1.0.1', '1.0.2', '1.0.3']);
  assert.equal(log.messages.at(-1), 'Account Stremio allineato.');
});

test('avvio: errore che non passa da solo (chiave rifiutata) → nessun nuovo tentativo', async () => {
  const { run, log } = startupWith([permanent(), null]);
  assert.equal(await run(), false);
  assert.equal(log.attempts, 1);
  assert.deepEqual(log.sleeps, []);
  assert.match(log.messages.at(-1), /Account Stremio non allineato: .*Session does not exist/);
});

test('avvio: rete assente a oltranza → si arrende dopo il numero di tentativi previsto', async () => {
  const { run, log } = startupWith([transient(), transient(), transient(), transient()]);
  assert.equal(await run({ attempts: 3 }), false);
  assert.equal(log.attempts, 3);
  assert.equal(log.sleeps.length, 2);
  assert.match(log.messages.at(-1), /Account Stremio non allineato dopo 3 tentativi/);
});

test('rete assente e HTTP 5xx sono errori passeggeri; chiave rifiutata e addon assente no', async () => {
  const cases = [
    [() => { throw new TypeError('fetch failed'); }, true],
    [() => json({}, 503), true],
    [() => json({}, 401), undefined],
    [() => json({ error: { message: 'Session does not exist' } }), undefined],
    [() => json({ result: { addons: [] } }), undefined],
  ];
  for (const [addonCollectionGet, expected] of cases) {
    const { account } = apiWith([], { addonCollectionGet });
    await assert.rejects(account.sync(manifest(1)), (err) => {
      assert.equal(err.transient, expected);
      return true;
    });
  }
});
