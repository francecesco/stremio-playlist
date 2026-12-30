const DEFAULT_PORT = 10010;
const DEFAULT_STATE_FILE = './state/playlists.json';
const DEFAULT_STREAM_TIMEOUT_MS = 20000;
const MIN_SECRET_LENGTH = 16;

function isHttpUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Legge e valida le variabili d'ambiente.
 * Lancia un solo errore che elenca tutti i problemi trovati.
 */
function loadConfig(env) {
  const problems = [];
  const value = (name) => (typeof env[name] === 'string' ? env[name].trim() : '');

  function integer(name, fallback) {
    const raw = value(name);
    if (!raw) return fallback;
    if (!/^\d+$/.test(raw)) {
      problems.push(`${name} deve essere un numero intero`);
      return fallback;
    }
    return Number(raw);
  }

  function choice(name, allowed, fallback) {
    const raw = value(name);
    if (!raw) return fallback;
    if (!allowed.includes(raw)) {
      problems.push(`${name} deve essere uno tra: ${allowed.join(', ')}`);
      return fallback;
    }
    return raw;
  }

  function required(name) {
    const raw = value(name);
    if (!raw) problems.push(`${name} è obbligatoria`);
    return raw;
  }

  function secret(name, pattern) {
    const raw = value(name);
    if (!raw) {
      problems.push(`${name} è obbligatoria`);
    } else if (raw.length < MIN_SECRET_LENGTH) {
      problems.push(`${name} deve avere almeno ${MIN_SECRET_LENGTH} caratteri`);
    } else if (pattern && !pattern.test(raw)) {
      problems.push(`${name} può contenere solo lettere, cifre, _ e -`);
    }
    return raw;
  }

  const config = {
    port: integer('PORT', DEFAULT_PORT),
    stateFile: value('STATE_FILE') || DEFAULT_STATE_FILE,
    addonSecret: secret('ADDON_SECRET', /^[A-Za-z0-9_-]+$/),
    apiSecret: secret('API_SECRET'),
    catalogMode: choice('CATALOG_MODE', ['mixed', 'split'], 'mixed'),
    selector: choice('SELECTOR', ['real', 'fixed'], 'real'),
    streamTimeoutMs: integer('STREAM_TIMEOUT_MS', DEFAULT_STREAM_TIMEOUT_MS),
    stremioAuthKey: value('STREMIO_AUTH_KEY'),
    tmdbApiKey: '',
    llmBaseUrl: '',
    llmApiKey: '',
    llmModel: '',
    streamAddonUrls: [],
    italianCatalogUrl: '',
  };

  if (config.selector === 'real') {
    config.tmdbApiKey = required('TMDB_API_KEY');
    config.llmBaseUrl = required('LLM_BASE_URL').replace(/\/+$/, '');
    config.llmApiKey = required('LLM_API_KEY');
    config.llmModel = required('LLM_MODEL');

    const urls = value('STREAM_ADDON_URLS').split(',').map((u) => u.trim()).filter(Boolean);
    if (urls.length === 0) {
      problems.push('STREAM_ADDON_URLS è obbligatoria (almeno un indirizzo)');
    } else if (!urls.every(isHttpUrl)) {
      problems.push('STREAM_ADDON_URLS deve contenere solo indirizzi http(s)');
    } else {
      config.streamAddonUrls = urls.map((u) => u.replace(/\/+$/, ''));
    }

    config.italianCatalogUrl = value('ITALIAN_CATALOG_URL');
    if (config.italianCatalogUrl
      && !(isHttpUrl(config.italianCatalogUrl) && config.italianCatalogUrl.includes('{type}'))) {
      problems.push('ITALIAN_CATALOG_URL deve essere un indirizzo http(s) che contiene {type}');
    }
  }

  if (problems.length > 0) {
    throw new Error(`Configurazione non valida:\n- ${problems.join('\n- ')}`);
  }
  return config;
}

module.exports = { loadConfig };
