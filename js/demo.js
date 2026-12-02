/** Demo voor ?demo: verzonnen titels, getekende posters, geen netwerk en geen echte opslag. */
export const DEMO_POSTERS = 'assets/demo';

const GENRES = [{ id: 1, name: 'Avontuur' }, { id: 2, name: 'Komedie' }];
const PROVIDERS = ['Netflix', 'Disney Plus', 'Amazon Prime Video', 'Videoland', 'NPO Plus', 'Demo Verhuur']
  .map((name, i) => ({ provider_id: i + 1, provider_name: name }));
const TITLES = ['De Koperen Kaart', 'Storm boven Varenholt', 'Het Zoutmeer', 'Nachttrein Noord', 'De Laatste Vuurtoren',
  'Kompas van Glas', 'Verdwaald in Oker', 'De IJsbrug', 'Schaduw van de Berg', 'Het Groene Eiland', 'Ballon naar Morgen', 'De Diepe Put',
  'Taart voor Twaalf', 'Oom Bertus Verhuist', 'De Verkeerde Koffer', 'Buren met Geiten', 'Mislukt Jubileum', 'Een Soort Vakantie',
  'De Zingende Loodgieter', 'Kwart voor Chaos', 'Wie Heeft de Cavia', 'Camping Zonder Tent', 'De Reservebruid', 'Koffie met Uitzicht'];

const MOVIES = TITLES.map((title, i) => ({
  id: 101 + i, title, poster_path: `/p${i + 1}.svg`, genre_ids: [i < 12 ? 1 : 2],
  release_date: `${1992 + (i * 7) % 33}-05-01`, year: 1992 + (i * 7) % 33, vote_average: 5.5 + (i % 8) / 2,
  runtime: 85 + (i * 11) % 70, imdb_id: `tt${String(9000000 + i)}`, overview: 'Een verzonnen film voor de demo.',
  directors: [{ id: 1 + (i % 5), name: `Regisseur ${1 + (i % 5)}` }],
  cast: [{ id: 20 + (i % 7), name: `Speler ${1 + (i % 7)}` }],
  keywords: [{ id: 40 + (i % 4), name: 'demo' }]
}));

function withExtras(movie) {
  const i = movie.id - 101;
  const rentOnly = i % 4 === 3;
  return { ...movie, trailer: null,
    providers: { link: null, flatrate: rentOnly ? [] : [PROVIDERS[i % 5]], free: [], ads: [], rent: rentOnly ? [PROVIDERS[5]] : [] } };
}

export function createDemoApi() {
  return {
    testConnection: async () => GENRES,
    getGenres: async () => GENRES,
    getProviders: async () => PROVIDERS,
    discoverMovies: async ({ genres = [], maxRuntime, fromYear, page = 1 } = {}) => {
      const all = MOVIES.filter(m => (!genres.length || genres.some(g => String(m.genre_ids[0]) === String(g))) &&
        (!maxRuntime || m.runtime <= maxRuntime) && (!fromYear || m.year >= fromYear));
      return { results: all.slice((page - 1) * 8, page * 8).map(withExtras), total_pages: Math.max(1, Math.ceil(all.length / 8)) };
    },
    getMovieDetails: async id => {
      const movie = MOVIES.find(m => String(m.id) === String(id));
      return withExtras(movie || { id, title: 'Onbekende demofilm', genre_ids: [] });
    },
    getImdbRating: async imdbId => {
      const movie = MOVIES.find(m => m.imdb_id === imdbId);
      return movie ? Math.round((movie.vote_average - 0.2) * 10) / 10 : null;
    }
  };
}

/** Startprofiel: 8 geziene films per genre en 18 van de 20 vergelijkingen gedaan. */
export function demoUser() {
  const seen = MOVIES.filter((_, i) => i % 12 < 8);
  const duels = [1, 2].flatMap(genreId => {
    const films = seen.filter(m => m.genre_ids[0] === genreId);
    return [...films.slice(0, 6).map((m, i) => ({ swipeId: m.id, verdict: i % 3 ? 'goed' : 'slecht', genreId })),
      ...[1, 2, 3].map(i => ({ leftId: films[0].id, rightId: films[i].id, winnerId: films[i].id, genreId }))];
  });
  return {
    name: 'Demo', keys: { tmdb: 'demo', omdb: 'demo' }, genres: GENRES, allowRent: true, servicesSet: true,
    services: PROVIDERS.slice(0, 5).map(p => ({ id: p.provider_id, name: p.provider_name })),
    movies: Object.fromEntries(seen.map(m => [m.id, { ...m, fetched: Date.now() }])),
    seen: seen.map(m => m.id), duels,
    ratings: Object.fromEntries(duels.filter(d => d.swipeId).map(d => [d.swipeId, d.verdict]))
  };
}
