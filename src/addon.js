const CATALOG_PREFIX = 'pl-';
const SERIES_SUFFIX = '-series';

/**
 * Elenca i cataloghi di una playlist: per ciascuno la voce da dichiarare nel
 * manifest e i titoli che contiene.
 *
 * mixed: una sola riga con film e serie insieme.
 * split: una riga per i film e una per le serie, ciascuna solo se non è vuota.
 */
function catalogsOf(playlist, mode) {
  const id = CATALOG_PREFIX + playlist.id;
  if (mode === 'mixed') {
    return [{ entry: { type: 'movie', id, name: playlist.name }, items: playlist.items }];
  }

  const movies = playlist.items.filter((i) => i.type === 'movie');
  const series = playlist.items.filter((i) => i.type === 'series');
  const result = [];
  if (movies.length > 0) {
    result.push({ entry: { type: 'movie', id, name: playlist.name }, items: movies });
  }
  if (series.length > 0) {
    result.push({
      entry: { type: 'series', id: id + SERIES_SUFFIX, name: `${playlist.name} · Serie` },
      items: series,
    });
  }
  return result;
}

function toMeta(item) {
  const meta = { id: item.imdbId, type: item.type, name: item.name };
  if (item.poster != null) meta.poster = item.poster;
  if (item.year != null) meta.releaseInfo = String(item.year);
  return meta;
}

/**
 * Manifest dell'addon. La versione segue la revision dello stato, così cambia
 * a ogni playlist creata o eliminata.
 */
function buildManifest(playlists, { mode, revision }) {
  return {
    id: 'local.playlist-a-tema',
    version: `1.0.${revision}`,
    name: 'Playlist a tema',
    description: 'Righe a tema create su richiesta',
    resources: ['catalog'],
    types: ['movie', 'series'],
    idPrefixes: ['tt'],
    catalogs: playlists.flatMap((p) => catalogsOf(p, mode).map((c) => c.entry)),
  };
}

/** @returns {{metas: object[]}|null} null se nessuna playlist dichiara quel catalogo */
function findCatalog(playlists, type, catalogId, mode) {
  for (const playlist of playlists) {
    for (const catalog of catalogsOf(playlist, mode)) {
      if (catalog.entry.id === catalogId && catalog.entry.type === type) {
        return { metas: catalog.items.map(toMeta) };
      }
    }
  }
  return null;
}

module.exports = { buildManifest, findCatalog };
