const test = require('node:test');
const assert = require('node:assert/strict');
const { createLlm } = require('../src/llm');

const OPTIONS = { baseUrl: 'https://llm.example/v1', apiKey: 'chiave', model: 'modello-x' };

/** Risposta nel formato "chat completions" con `content` come testo del messaggio. */
function completion(content, status = 200) {
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status });
}

function llmWith(responder) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    return responder(calls.length);
  };
  return { llm: createLlm({ ...OPTIONS, fetch }), calls };
}

const WELL_FORMED = JSON.stringify({
  name: 'Natale',
  candidates: [
    { title: 'Home Alone', year: 1990, type: 'movie' },
    { title: 'Klaus', year: 2019, type: 'movie' },
    { title: 'Dash & Lily', year: 2020, type: 'series' },
  ],
});

test('invia modello, chiave e response_format json_object all’endpoint chat/completions', async () => {
  const { llm, calls } = llmWith(() => completion(WELL_FORMED));
  await llm.suggest('natale');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://llm.example/v1/chat/completions');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer chiave');
  assert.equal(calls[0].init.headers['Content-Type'], 'application/json');
  assert.equal(calls[0].body.model, 'modello-x');
  assert.deepEqual(calls[0].body.response_format, { type: 'json_object' });
  assert.ok(calls[0].init.signal instanceof AbortSignal);
});

test('il prompt contiene il tema e chiede esplicitamente JSON', async () => {
  const { llm, calls } = llmWith(() => completion(WELL_FORMED));
  await llm.suggest('western classici');
  const text = calls[0].body.messages.map((m) => m.content).join('\n');
  assert.match(text, /western classici/);
  assert.match(text, /JSON/);
  assert.match(text, /30/);
});

test('risposta ben formata → nome e candidati', async () => {
  const { llm } = llmWith(() => completion(WELL_FORMED));
  assert.deepEqual(await llm.suggest('natale'), {
    name: 'Natale',
    candidates: [
      { title: 'Home Alone', year: 1990, type: 'movie' },
      { title: 'Klaus', year: 2019, type: 'movie' },
      { title: 'Dash & Lily', year: 2020, type: 'series' },
    ],
  });
});

test('JSON dentro un blocco ``` con testo attorno viene letto lo stesso', async () => {
  const wrapped = `Ecco la lista:\n\`\`\`json\n${WELL_FORMED}\n\`\`\`\nBuona visione!`;
  const { llm } = llmWith(() => completion(wrapped));
  const result = await llm.suggest('natale');
  assert.equal(result.name, 'Natale');
  assert.equal(result.candidates.length, 3);
});

test('scarta candidati senza titolo o con tipo sconosciuto, tiene gli altri', async () => {
  const content = JSON.stringify({
    name: 'Natale',
    candidates: [
      { title: 'Home Alone', year: 1990, type: 'movie' },
      { year: 2000, type: 'movie' },
      { title: '   ', year: 2000, type: 'movie' },
      { title: 'Un documentario', year: 2001, type: 'documentary' },
      { title: 42, year: 2001, type: 'movie' },
      null,
      'Elf',
      { title: 'Dash & Lily', year: 2020, type: 'series' },
    ],
  });
  const { llm } = llmWith(() => completion(content));
  const { candidates } = await llm.suggest('natale');
  assert.deepEqual(candidates.map((c) => c.title), ['Home Alone', 'Dash & Lily']);
});

test('anno non numerico → null; anno come stringa numerica → numero', async () => {
  const content = JSON.stringify({
    name: 'Natale',
    candidates: [
      { title: 'A', year: 'sconosciuto', type: 'movie' },
      { title: 'B', type: 'movie' },
      { title: 'C', year: '1994', type: 'movie' },
      { title: 'D', year: 1990.5, type: 'movie' },
    ],
  });
  const { llm } = llmWith(() => completion(content));
  const { candidates } = await llm.suggest('natale');
  assert.deepEqual(candidates.map((c) => c.year), [null, null, 1994, null]);
});

test('doppioni tenuti una volta sola', async () => {
  const content = JSON.stringify({
    name: 'Natale',
    candidates: [
      { title: 'Home Alone', year: 1990, type: 'movie' },
      { title: 'home alone', year: 1990, type: 'movie' },
      { title: 'Home Alone', year: 1990, type: 'series' },
      { title: 'Home Alone', year: 2021, type: 'movie' },
    ],
  });
  const { llm } = llmWith(() => completion(content));
  const { candidates } = await llm.suggest('natale');
  assert.equal(candidates.length, 3);
});

test('nome assente → tema con iniziale maiuscola; nome lungo → 40 caratteri', async () => {
  const candidates = [{ title: 'Home Alone', year: 1990, type: 'movie' }];
  const senza = llmWith(() => completion(JSON.stringify({ candidates })));
  assert.equal((await senza.llm.suggest('film di natale')).name, 'Film di natale');

  const vuoto = llmWith(() => completion(JSON.stringify({ name: '  ', candidates })));
  assert.equal((await vuoto.llm.suggest('natale')).name, 'Natale');

  const lungo = llmWith(() => completion(JSON.stringify({ name: 'N'.repeat(60), candidates })));
  assert.equal((await lungo.llm.suggest('natale')).name.length, 40);
});

test('chiede un ragionamento breve: altrimenti può consumare tutti i token prima della risposta', async () => {
  const { llm, calls } = llmWith(() => completion(WELL_FORMED));
  await llm.suggest('natale');
  assert.equal(calls[0].body.reasoning_effort, 'low');
});

test('HTTP 400 generico → riprova anche senza reasoning_effort, che non tutti i modelli accettano', async () => {
  const { llm, calls } = llmWith((n) => (n === 1 ? new Response('non supportato', { status: 400 }) : completion(WELL_FORMED)));
  await llm.suggest('natale');
  assert.equal(calls.length, 2);
  assert.equal('reasoning_effort' in calls[1].body, false);
});

test('HTTP 400 per JSON non valido → riprova senza response_format ma con ragionamento breve', async () => {
  const invalid = () => new Response(JSON.stringify({ error: { code: 'json_validate_failed' } }), { status: 400 });
  const { llm, calls } = llmWith((n) => (n === 1 ? invalid() : completion(WELL_FORMED)));
  await llm.suggest('natale');
  assert.equal(calls.length, 2);
  assert.equal('response_format' in calls[1].body, false);
  assert.equal(calls[1].body.reasoning_effort, 'low');
});

test('HTTP 400 → riprova una volta senza response_format', async () => {
  const { llm, calls } = llmWith((n) => (n === 1 ? new Response('non supportato', { status: 400 }) : completion(WELL_FORMED)));
  const result = await llm.suggest('natale');
  assert.equal(result.candidates.length, 3);
  assert.equal(calls.length, 2);
  assert.equal('response_format' in calls[1].body, false);
});

const FAILURES = {
  'HTTP 500': () => new Response('errore', { status: 500 }),
  'HTTP 429': () => new Response('troppe richieste', { status: 429 }),
  'HTTP 400 anche al secondo tentativo': () => new Response('no', { status: 400 }),
  'contenuto non JSON': () => completion('Mi dispiace, non posso aiutarti.'),
  'JSON troncato': () => completion('{"name": "Natale", "candidates": [{"title": "Home'),
  'candidates assente': () => completion(JSON.stringify({ name: 'Natale' })),
  'candidates non è una lista': () => completion(JSON.stringify({ name: 'Natale', candidates: 'tanti' })),
  'nessun candidato valido': () => completion(JSON.stringify({ name: 'Natale', candidates: [{ type: 'movie' }] })),
  'risposta senza choices': () => new Response(JSON.stringify({}), { status: 200 }),
  'corpo della risposta non JSON': () => new Response('<html>', { status: 200 }),
  'errore di rete': () => { throw new TypeError('fetch failed'); },
};

for (const [caso, responder] of Object.entries(FAILURES)) {
  test(`${caso} → errore con code llm_failed`, async () => {
    const { llm } = llmWith(responder);
    await assert.rejects(llm.suggest('natale'), (err) => {
      assert.equal(err.code, 'llm_failed');
      assert.equal(typeof err.message, 'string');
      return true;
    });
  });
}

test('il messaggio d’errore non contiene la chiave API', async () => {
  const { llm } = llmWith(() => new Response('chiave non valida: chiave', { status: 401 }));
  await assert.rejects(llm.suggest('natale'), (err) => !err.message.includes('chiave non valida'));
});

// --- Filtro "discover": temi esprimibili come genere e periodo ---

const withDiscover = (discover, candidates = []) => JSON.stringify({ name: 'Horror 2026', candidates, discover });

test('il prompt dice la data di oggi e chiede il filtro discover', async () => {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push(JSON.parse(init.body));
    return completion(WELL_FORMED);
  };
  const llm = createLlm({ ...OPTIONS, fetch, now: () => new Date('2026-12-03T10:00:00Z') });
  await llm.suggest('horror di quest’anno');
  const text = calls[0].messages.map((m) => m.content).join('\n');
  assert.match(text, /2026-12-03/);
  assert.match(text, /discover/);
  assert.match(text, /science_fiction/);
});

test('discover valido viene restituito normalizzato', async () => {
  const { llm } = llmWith(() => completion(withDiscover({
    types: ['movie'], genres: ['horror'], yearFrom: 2026, yearTo: 2026, language: 'it',
  })));
  assert.deepEqual((await llm.suggest('horror italiani del 2026')).discover, {
    types: ['movie'], genres: ['horror'], yearFrom: 2026, yearTo: 2026, language: 'it',
  });
});

test('nessun candidato ma discover valido: non è un errore', async () => {
  const { llm } = llmWith(() => completion(withDiscover({ genres: ['horror'], yearFrom: 2026, yearTo: 2026 })));
  const result = await llm.suggest('horror del 2026');
  assert.deepEqual(result.candidates, []);
  assert.deepEqual(result.discover, {
    types: ['movie', 'series'], genres: ['horror'], yearFrom: 2026, yearTo: 2026, language: null,
  });
});

test('candidates assente ma discover valido: candidati vuoti', async () => {
  const { llm } = llmWith(() => completion(JSON.stringify({ name: 'X', discover: { yearFrom: 2026, yearTo: 2026 } })));
  assert.deepEqual((await llm.suggest('novità 2026')).candidates, []);
});

test('discover: scarta generi e tipi sconosciuti, riordina gli anni, ignora la lingua malformata', async () => {
  const { llm } = llmWith(() => completion(withDiscover({
    types: ['movie', 'videogame'], genres: ['horror', 'paura', 42], yearFrom: 2026, yearTo: '2024', language: 'italiano',
  })));
  assert.deepEqual((await llm.suggest('x')).discover, {
    types: ['movie'], genres: ['horror'], yearFrom: 2024, yearTo: 2026, language: null,
  });
});

test('discover: un solo estremo del periodo vale per entrambi', async () => {
  const { llm } = llmWith(() => completion(withDiscover({ genres: ['comedy'], yearFrom: 2025 })));
  const { discover } = await llm.suggest('x');
  assert.equal(discover.yearFrom, 2025);
  assert.equal(discover.yearTo, null);
});

test('discover senza genere né periodo, null o malformato → nessun filtro', async () => {
  const candidates = [{ title: 'Home Alone', year: 1990, type: 'movie' }];
  for (const discover of [null, undefined, 'horror', [], {}, { types: ['movie'] }, { genres: ['boh'] }, { yearFrom: 12 }]) {
    const { llm } = llmWith(() => completion(JSON.stringify({ name: 'N', candidates, discover })));
    const result = await llm.suggest('natale');
    assert.equal('discover' in result, false, JSON.stringify(discover));
  }
});

test('né candidati né discover → llm_failed con un messaggio che spiega cosa fare', async () => {
  const { llm } = llmWith(() => completion(JSON.stringify({ name: 'N', candidates: [], discover: null })));
  await assert.rejects(llm.suggest('boh'), (err) => {
    assert.equal(err.code, 'llm_failed');
    assert.match(err.message, /riformul/);
    return true;
  });
});
