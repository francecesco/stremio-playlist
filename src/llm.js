const REQUEST_TIMEOUT_MS = 60000;
const CANDIDATE_COUNT = 30;
const MAX_NAME_LENGTH = 40;
const TYPES = ['movie', 'series'];
// Generi con cui il modello può descrivere un tema; tmdb.js li traduce.
const GENRES = [
  'action', 'adventure', 'animation', 'comedy', 'crime', 'documentary', 'drama',
  'family', 'fantasy', 'history', 'horror', 'music', 'mystery', 'romance',
  'science_fiction', 'thriller', 'war', 'western',
];

const SYSTEM_PROMPT = `Sei un esperto di cinema e serie TV che prepara selezioni a tema.
Rispondi solo con un oggetto JSON, senza altro testo, in questa forma:
{"name": "...", "candidates": [{"title": "...", "year": 1990, "type": "movie"}], "discover": null}

- "name": un nome breve in italiano per la selezione, al massimo ${MAX_NAME_LENGTH} caratteri.
- "candidates": ${CANDIDATE_COUNT} titoli adatti al tema, ordinati dal più adatto al meno adatto.
  Mescola film, film d'animazione e serie TV (animate e non) quando il tema lo consente.
- "title": il titolo originale. "year": l'anno di uscita (per le serie, della prima stagione).
- "type": "movie" per i film, "series" per le serie TV.
- Solo titoli realmente esistenti e conosciuti. Nessun doppione.
- "discover": se il tema si può descrivere con un genere e/o un periodo, un filtro con cui
  cercare altri titoli in un catalogo aggiornato, in questa forma:
  {"types": ["movie", "series"], "genres": ["horror"], "yearFrom": 2020, "yearTo": 2021, "language": "it"}
  Generi ammessi: ${GENRES.join(', ')}.
  "language" è la lingua originale (codice di due lettere) e va indicata solo se il tema la chiede.
  Ometti i campi che non servono. Se il tema non si può descrivere così (per esempio "natale"), usa null.
- Se il tema riguarda uscite recenti che non conosci o conosci solo in parte, non inventare:
  metti in "candidates" solo i titoli di cui sei certo, anche nessuno, e compila "discover".`;

function llmError(message, cause) {
  return Object.assign(new Error(message, { cause }), { code: 'llm_failed' });
}

function capitalize(text) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Estrae l'oggetto JSON anche se è avvolto in un blocco ``` o ha testo attorno. */
function parseContent(content) {
  if (typeof content !== 'string') throw llmError('Il modello ha risposto in un formato inatteso.');
  const start = content.indexOf('{');
  const end = content.lastIndexOf('}');
  if (start === -1 || end <= start) throw llmError('Il modello non ha restituito una lista di titoli.');
  try {
    return JSON.parse(content.slice(start, end + 1));
  } catch (err) {
    throw llmError('Il modello ha restituito una lista di titoli illeggibile.', err);
  }
}

function normalizeYear(value) {
  const year = typeof value === 'string' && /^\d{4}$/.test(value.trim()) ? Number(value) : value;
  return Number.isInteger(year) ? year : null;
}

function normalizeCandidates(raw) {
  const seen = new Set();
  const candidates = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const title = typeof entry.title === 'string' ? entry.title.trim() : '';
    if (!title || !TYPES.includes(entry.type)) continue;
    const candidate = { title, year: normalizeYear(entry.year), type: entry.type };
    const key = `${title.toLowerCase()}|${candidate.year}|${candidate.type}`;
    if (seen.has(key)) continue;
    seen.add(key);
    candidates.push(candidate);
  }
  return candidates;
}

/**
 * Filtro per cercare titoli in un catalogo, oppure null se il modello non ne
 * ha dato uno utilizzabile: serve almeno un genere o un estremo del periodo.
 */
function normalizeDiscover(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;

  const list = (value, allowed) => (Array.isArray(value) ? allowed.filter((entry) => value.includes(entry)) : []);
  const year = (value) => {
    const n = normalizeYear(value);
    return n !== null && n >= 1880 && n <= 2100 ? n : null;
  };

  const genres = list(raw.genres, GENRES);
  let yearFrom = year(raw.yearFrom);
  let yearTo = year(raw.yearTo);
  if (yearFrom !== null && yearTo !== null && yearFrom > yearTo) [yearFrom, yearTo] = [yearTo, yearFrom];
  if (genres.length === 0 && yearFrom === null && yearTo === null) return null;

  const types = list(raw.types, TYPES);
  return {
    types: types.length > 0 ? types : [...TYPES],
    genres,
    yearFrom,
    yearTo,
    language: typeof raw.language === 'string' && /^[a-z]{2}$/.test(raw.language) ? raw.language : null,
  };
}

function normalizeName(raw, theme) {
  const name = typeof raw === 'string' ? raw.trim() : '';
  return (name || capitalize(theme)).slice(0, MAX_NAME_LENGTH).trim();
}

/**
 * Client per un endpoint compatibile con "chat completions" (Gemini, Groq, …).
 * @param {{baseUrl: string, apiKey: string, model: string, fetch: typeof fetch, now?: () => Date}} options
 */
function createLlm({ baseUrl, apiKey, model, fetch, now = () => new Date() }) {
  async function request(theme, { jsonMode, briefReasoning }) {
    const body = {
      model,
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        // La data serve a risolvere "quest'anno", "ultime uscite" e simili.
        { role: 'user', content: `Tema: ${theme}\nData di oggi: ${now().toISOString().slice(0, 10)}` },
      ],
    };
    if (jsonMode) body.response_format = { type: 'json_object' };
    // I token del ragionamento contano nel limite della risposta: senza un
    // freno, su alcuni temi il modello li finisce prima di scrivere la lista.
    if (briefReasoning) body.reasoning_effort = 'low';

    try {
      return await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (err) {
      throw llmError('Il modello linguistico non è raggiungibile.', err);
    }
  }

  return {
    /**
     * `discover` è presente solo se il tema si può cercare per genere o periodo;
     * in quel caso `candidates` può essere vuoto.
     * @returns {Promise<{name: string, candidates: {title: string, year: number|null, type: 'movie'|'series'}[], discover?: object}>}
     */
    async suggest(theme) {
      let response = await request(theme, { jsonMode: true, briefReasoning: true });
      // Non tutti i provider accettano response_format e reasoning_effort: in
      // quel caso si riprova senza, e ci si affida alle istruzioni del prompt.
      // Se invece è il JSON generato a non essere valido, i parametri sono
      // accettati e il ragionamento breve va mantenuto.
      if (response.status === 400) {
        const problem = await response.json().catch(() => null);
        const briefReasoning = problem?.error?.code === 'json_validate_failed';
        response = await request(theme, { jsonMode: false, briefReasoning });
      }
      if (!response.ok) {
        throw llmError(`Il modello linguistico ha risposto con un errore (HTTP ${response.status}).`);
      }

      let payload;
      try {
        payload = await response.json();
      } catch (err) {
        throw llmError('Il modello linguistico ha risposto in un formato inatteso.', err);
      }

      const parsed = parseContent(payload?.choices?.[0]?.message?.content);
      const discover = normalizeDiscover(parsed.discover);
      if (!Array.isArray(parsed.candidates) && !discover) {
        throw llmError('Il modello non ha restituito una lista di titoli.');
      }
      const candidates = normalizeCandidates(Array.isArray(parsed.candidates) ? parsed.candidates : []);
      if (candidates.length === 0 && !discover) {
        throw llmError('Il modello non ha proposto titoli per questo tema: prova a riformularlo.');
      }
      const result = { name: normalizeName(parsed.name, theme), candidates };
      if (discover) result.discover = discover;
      return result;
    },
  };
}

module.exports = { createLlm };
