const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

/** @typedef {{imdbId: string, type: 'movie'|'series', name: string, year: number|null, poster: string|null}} Item */
/** @typedef {{id: string, name: string, theme: string, createdAt: string, items: Item[]}} Playlist */

function readState(filePath) {
  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return { revision: 0, playlists: [] };
    throw new Error(`Impossibile leggere il file di stato ${filePath}: ${err.message}`);
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`Il file di stato ${filePath} non contiene JSON valido: ${err.message}`);
  }
  if (!parsed || !Array.isArray(parsed.playlists) || !Number.isInteger(parsed.revision) || parsed.revision < 0) {
    throw new Error(`Il file di stato ${filePath} ha una struttura inattesa`);
  }
  const problem = findProblem(parsed.playlists);
  if (problem) throw new Error(`Il file di stato ${filePath} contiene dati non validi: ${problem}`);
  return parsed;
}

const isText = (value) => typeof value === 'string' && value.length > 0;

/**
 * Controlla ogni playlist e ogni titolo. Una voce malformata farebbe fallire
 * manifest e cataloghi a ogni richiesta: meglio fermarsi all'avvio, dicendo dove.
 * @returns {string|null} la descrizione del primo problema, o null
 */
function findProblem(playlists) {
  const ids = new Set();
  for (const [p, playlist] of playlists.entries()) {
    const where = `playlist ${p + 1}`;
    if (!playlist || typeof playlist !== 'object' || Array.isArray(playlist)) return `${where} non è un oggetto`;
    for (const field of ['id', 'name', 'theme', 'createdAt']) {
      if (!isText(playlist[field])) return `${where}, campo "${field}" mancante o non testuale`;
    }
    if (ids.has(playlist.id)) return `${where}, id "${playlist.id}" già usato da un'altra playlist`;
    ids.add(playlist.id);
    if (!Array.isArray(playlist.items)) return `${where}, campo "items" non è una lista`;

    for (const [i, item] of playlist.items.entries()) {
      const at = `${where}, titolo ${i + 1}`;
      if (!item || typeof item !== 'object' || Array.isArray(item)) return `${at} non è un oggetto`;
      if (typeof item.imdbId !== 'string' || !/^tt\d+$/.test(item.imdbId)) return `${at}, campo "imdbId" non valido`;
      if (item.type !== 'movie' && item.type !== 'series') return `${at}, campo "type" non valido`;
      if (!isText(item.name)) return `${at}, campo "name" mancante o non testuale`;
      if (item.year != null && !Number.isInteger(item.year)) return `${at}, campo "year" non è un numero intero`;
      if (item.poster != null && typeof item.poster !== 'string') return `${at}, campo "poster" non testuale`;
    }
  }
  return null;
}

/**
 * Archivio delle playlist su file JSON.
 * Lo stato vive in memoria e viene riscritto su disco a ogni modifica.
 */
function createStore(filePath) {
  let state = readState(filePath);

  // Prima si scrive su disco, poi si adotta il nuovo stato: se la scrittura
  // fallisce, memoria e disco restano allineati a quello di prima.
  function commit(next) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    // Scrittura atomica: un'interruzione a metà non lascia il file vero troncato.
    // Il contenuto viene confermato su disco prima della sostituzione: senza,
    // dopo un'interruzione di corrente il file vero potrebbe risultare vuoto.
    const tmp = `${filePath}.tmp`;
    const fd = fs.openSync(tmp, 'w');
    try {
      fs.writeSync(fd, JSON.stringify(next, null, 2));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, filePath);
    state = next;
  }

  function newId() {
    let id;
    do {
      id = crypto.randomBytes(4).toString('hex');
    } while (state.playlists.some((p) => p.id === id));
    return id;
  }

  return {
    /** @returns {Playlist[]} la più recente per prima */
    list() {
      return structuredClone(state.playlists);
    },

    /** @returns {Playlist|undefined} */
    get(id) {
      const found = state.playlists.find((p) => p.id === id);
      return found ? structuredClone(found) : undefined;
    },

    /** @returns {Playlist} */
    create({ name, theme, items }) {
      const playlist = {
        id: newId(),
        name,
        theme,
        createdAt: new Date().toISOString(),
        items: structuredClone(items),
      };
      commit({ revision: state.revision + 1, playlists: [playlist, ...state.playlists] });
      return structuredClone(playlist);
    },

    /** @returns {boolean} false se l'id non esiste */
    remove(id) {
      if (!state.playlists.some((p) => p.id === id)) return false;
      commit({ revision: state.revision + 1, playlists: state.playlists.filter((p) => p.id !== id) });
      return true;
    },

    revision() {
      return state.revision;
    },
  };
}

module.exports = { createStore };
