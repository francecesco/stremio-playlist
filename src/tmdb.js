const API_BASE = 'https://api.themoviedb.org/3';
const POSTER_BASE = 'https://image.tmdb.org/t/p/w500';
const REQUEST_TIMEOUT_MS = 10000;
const LANGUAGE = 'it-IT';

// Per ciascun tipo: percorso TMDB, parametro dell'anno e campi della risposta.
const KINDS = {
  movie: {
    path: 'movie', yearParam: 'year', nameField: 'title', dateField: 'release_date',
    discoverDate: 'primary_release_date',
    genres: {
      action: 28, adventure: 12, animation: 16, comedy: 35, crime: 80, documentary: 99,
      drama: 18, family: 10751, fantasy: 14, history: 36, horror: 27, music: 10402,
      mystery: 9648, romance: 10749, science_fiction: 878, thriller: 53, war: 10752, western: 37,
    },
  },
  // TMDB classifica le serie con meno generi: quelli che mancano (horror,
  // thriller, …) non hanno un equivalente affidabile.
  series: {
    path: 'tv', yearParam: 'first_air_date_year', nameField: 'name', dateField: 'first_air_date',
    discoverDate: 'first_air_date',
    genres: {
      action: 10759, adventure: 10759, animation: 16, comedy: 35, crime: 80, documentary: 99,
      drama: 18, family: 10751, fantasy: 10765, mystery: 9648, science_fiction: 10765,
      war: 10768, western: 37,
    },
  },
};

function yearOf(date) {
  const year = Number.parseInt(String(date || '').slice(0, 4), 10);
  return Number.isInteger(year) ? year : null;
}

function tmdbError(message, cause) {
  return Object.assign(new Error(message, { cause }), { code: 'tmdb_failed' });
}

/**
 * Risolve i candidati in titoli con ID IMDb tramite l'API v3 di TMDB.
 * @param {{apiKey: string, fetch: typeof fetch, now?: () => Date}} options
 */
function createTmdb({ apiKey, fetch, now = () => new Date() }) {
  async function get(path, params = {}) {
    const url = new URL(API_BASE + path);
    url.searchParams.set('api_key', apiKey);
    url.searchParams.set('language', LANGUAGE);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);

    let response;
    try {
      response = await fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    } catch (err) {
      throw tmdbError('TMDB non è raggiungibile.', err);
    }
    if (!response.ok) throw tmdbError(`TMDB ha risposto con un errore (HTTP ${response.status}).`);
    try {
      return await response.json();
    } catch (err) {
      throw tmdbError('TMDB ha risposto in un formato inatteso.', err);
    }
  }

  async function search(kind, title, year) {
    const params = { query: title };
    if (year != null) params[kind.yearParam] = String(year);
    const data = await get(`/search/${kind.path}`, params);
    return Array.isArray(data.results) ? data.results : [];
  }

  async function imdbIdOf(kind, tmdbId) {
    const ids = await get(`/${kind.path}/${tmdbId}/external_ids`);
    return typeof ids.imdb_id === 'string' && /^tt\d+$/.test(ids.imdb_id) ? ids.imdb_id : null;
  }

  /** Una pagina di titoli di un tipo, o [] se il filtro non è esprimibile per quel tipo. */
  async function discoverKind(type, filter, today) {
    const kind = KINDS[type];
    const genreIds = filter.genres.map((genre) => kind.genres[genre]);
    if (genreIds.includes(undefined)) return [];

    const params = { sort_by: 'popularity.desc', include_adult: 'false' };
    if (genreIds.length > 0) params.with_genres = [...new Set(genreIds)].join(',');
    if (filter.language) params.with_original_language = filter.language;
    if (filter.yearFrom != null) params[`${kind.discoverDate}.gte`] = `${filter.yearFrom}-01-01`;
    // Mai oltre oggi: i titoli annunciati ma non usciti non sono guardabili.
    const end = filter.yearTo != null ? `${filter.yearTo}-12-31` : today;
    params[`${kind.discoverDate}.lte`] = end < today ? end : today;

    const data = await get(`/discover/${kind.path}`, params);
    return (Array.isArray(data.results) ? data.results : []).map((result) => ({
      popularity: Number(result.popularity) || 0,
      candidate: {
        tmdbId: result.id,
        type,
        title: result[kind.nameField] || '',
        year: yearOf(result[kind.dateField]),
        poster: result.poster_path ? POSTER_BASE + result.poster_path : null,
        originalLanguage: result.original_language ?? null,
      },
    }));
  }

  return {
    /**
     * Cerca titoli per genere e periodo, dal più popolare. I candidati
     * restituiti portano già l'ID di TMDB: `resolve` non deve ricercarli.
     * @param {{types: string[], genres: string[], yearFrom: number|null, yearTo: number|null, language: string|null}} filter
     */
    async discover(filter) {
      const today = now().toISOString().slice(0, 10);
      if (filter.yearFrom != null && `${filter.yearFrom}-01-01` > today) return [];

      const pages = await Promise.all(filter.types.map((type) => discoverKind(type, filter, today)));
      return pages.flat()
        .filter((entry) => entry.candidate.title)
        .sort((a, b) => b.popularity - a.popularity)
        .map((entry) => entry.candidate);
    },

    /**
     * @param {{title: string, year: number|null, type: 'movie'|'series', tmdbId?: number, poster?: string|null, originalLanguage?: string|null}} candidate
     * @returns {Promise<(import('./store').Item & {originalLanguage: string|null})|null>} null se non trovato o senza ID IMDb
     */
    async resolve(candidate) {
      const kind = KINDS[candidate.type];

      if (candidate.tmdbId != null) {
        const imdbId = await imdbIdOf(kind, candidate.tmdbId);
        if (!imdbId) return null;
        return {
          imdbId,
          type: candidate.type,
          name: candidate.title,
          year: candidate.year,
          poster: candidate.poster ?? null,
          originalLanguage: candidate.originalLanguage ?? null,
        };
      }

      let results = await search(kind, candidate.title, candidate.year);
      // L'anno indicato dal modello può essere sbagliato di poco: seconda ricerca senza.
      if (results.length === 0 && candidate.year != null) {
        results = await search(kind, candidate.title, null);
      }
      const match = results[0];
      if (!match) return null;

      const imdbId = await imdbIdOf(kind, match.id);
      if (!imdbId) return null;

      return {
        imdbId,
        type: candidate.type,
        name: match[kind.nameField] || candidate.title,
        year: yearOf(match[kind.dateField]),
        poster: match.poster_path ? POSTER_BASE + match.poster_path : null,
        originalLanguage: match.original_language ?? null,
      };
    },
  };
}

module.exports = { createTmdb };
