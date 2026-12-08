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
  if (!parsed || !Array.isArray(parsed.playlists) || !Number.isInteger(parsed.revision)) {
    throw new Error(`Il file di stato ${filePath} ha una struttura inattesa`);
  }
  return parsed;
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
    const tmp = `${filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2));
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
