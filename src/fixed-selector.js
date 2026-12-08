// Selezionatore a titoli fissi: serve per provare l'addon in Stremio e per
// sviluppare senza chiavi esterne (SELECTOR=fixed).

const TITLES = [
  { imdbId: 'tt0099785', type: 'movie', name: 'Home Alone', year: 1990 },
  { imdbId: 'tt0319343', type: 'movie', name: 'Elf', year: 2003 },
  { imdbId: 'tt0338348', type: 'movie', name: 'The Polar Express', year: 2004 },
  { imdbId: 'tt0816692', type: 'movie', name: 'Interstellar', year: 2014 },
  { imdbId: 'tt0903747', type: 'series', name: 'Breaking Bad', year: 2008 },
  { imdbId: 'tt4574334', type: 'series', name: 'Stranger Things', year: 2016 },
];

function createFixedSelector() {
  return {
    async select(theme) {
      return {
        name: theme.charAt(0).toUpperCase() + theme.slice(1),
        items: TITLES.map((t) => ({
          ...t,
          poster: `https://images.metahub.space/poster/medium/${t.imdbId}/img`,
        })),
      };
    },
  };
}

module.exports = { createFixedSelector };
