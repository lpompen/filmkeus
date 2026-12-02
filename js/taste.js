/** Pure, deterministic scoring; no trained model or external calls.
 * Movies may contain normalized fields or TMDB fields. Ratings: { [movieId]:
 * 'goed'|'slecht' }, or [{movieId, verdict}]. Duels: {leftId,rightId,winnerId,genreId}.
 * Skipped duels (no winnerId) do not count as played pairs or preferences.
 */
export const SCORE_WEIGHTS = Object.freeze({ genre: 28, director: 22, cast: 18, keywords: 16, decade: 8, audience: 8 });
export const ALL = 'all'; // Genrefilter uit: alle genres samen.
const clamp = (n, low, high) => Math.min(high, Math.max(low, Number(n) || 0));
const ids = values => [...new Set((values || []).map(x => String(x?.id ?? x)))];
const genreIds = movie => ids(movie.genre_ids || movie.genres);
const decade = movie => {
  const year = Number(movie.year || String(movie.release_date || '').slice(0, 4));
  return year > 0 ? [String(Math.floor(year / 10) * 10)] : [];
};
function features(movie) {
  const directors = movie.directors || (movie.director ? [movie.director] :
    (movie.credits?.crew || []).filter(p => p.job === 'Director'));
  return {
    genre: genreIds(movie), director: ids(directors),
    cast: ids((movie.cast || movie.credits?.cast || []).slice(0, 5)),
    keywords: ids(Array.isArray(movie.keywords) ? movie.keywords : movie.keywords?.keywords), decade: decade(movie)
  };
}
const emptyWeights = () => Object.fromEntries(['genre', 'director', 'cast', 'keywords', 'decade'].map(k => [k, Object.create(null)]));
function add(weights, film, value) {
  for (const [kind, values] of Object.entries(features(film))) {
    for (const id of values) weights[kind][id] = (weights[kind][id] || 0) + value;
  }
}
const movieList = movies => Array.isArray(movies) ? movies : Object.values(movies || {});

export function buildProfile({ movies = [], ratings = {}, duels = [] } = {}) {
  const list = movieList(movies), lookup = new Map(list.map(m => [String(m.id), m]));
  const profile = { general: emptyWeights(), byGenre: Object.create(null), liked: [], evidence: Object.create(null) };
  const apply = (id, value, onlyGenre) => {
    const film = lookup.get(String(id));
    if (!film) return;
    add(profile.general, film, value);
    for (const g of onlyGenre == null ? genreIds(film) : [String(onlyGenre)]) {
      profile.byGenre[g] ||= emptyWeights();
      add(profile.byGenre[g], film, value);
    }
    profile.evidence[String(id)] = (profile.evidence[String(id)] || 0) + value;
  };
  const entries = Array.isArray(ratings) ? ratings.map(r => [r.movieId, r.verdict ?? r.rating]) : Object.entries(ratings);
  for (const [id, verdict] of entries) {
    if (verdict === 'goed' || verdict === 'slecht') apply(id, verdict === 'goed' ? 1 : -1);
  }
  const played = new Set();
  for (const duel of duels) {
    const left = lookup.get(String(duel.leftId)), right = lookup.get(String(duel.rightId));
    if (!left || !right || String(left.id) === String(right.id)) continue;
    const common = genreIds(left).filter(g => genreIds(right).includes(g));
    const g = duel.genreId === ALL ? null : duel.genreId == null ? common[0] : String(duel.genreId);
    if ((g !== null && !common.includes(g)) || ![String(left.id), String(right.id)].includes(String(duel.winnerId))) continue;
    const key = duelKey(left.id, right.id);
    if (played.has(key)) continue;
    played.add(key);
    apply(duel.winnerId, 1, g);
    apply(String(duel.winnerId) === String(left.id) ? right.id : left.id, -1, g);
  }
  profile.liked = list.filter(m => profile.evidence[String(m.id)] > 0);
  return profile;
}

function affinity(values, weights) {
  if (!values.length) return 0;
  return values.reduce((n, id) => n + clamp(weights[id] || 0, -3, 3) / 3, 0) / values.length;
}
function similarity(a, b) {
  const fa = features(a), fb = features(b);
  return Object.keys(fa).reduce((sum, kind) => {
    const union = new Set([...fa[kind], ...fb[kind]]);
    return sum + (union.size ? fa[kind].filter(id => fb[kind].includes(id)).length / union.size : 0) * SCORE_WEIGHTS[kind];
  }, 0);
}

/** adventure 0 = familiar, 1 = unfamiliar. Audience is explicitly TMDB, never IMDb.
 * Each feature averages evidence clamped to +/-3, divided by 3. Selected-genre
 * evidence contributes 70%, general evidence 30%. Novelty reverses familiarity;
 * audience quality remains an independent 0..8 point contribution.
 */
export function scoreCandidate(movie, profile = buildProfile(), { genreId, adventure = 0.2 } = {}) {
  const f = features(movie);
  // Meerdere gekozen genres: gemiddelde van de gekozen genres die deze film heeft; geen genre: alleen algemeen.
  const chosen = [].concat(genreId ?? []).map(String).filter(g => f.genre.includes(g) && profile.byGenre[g]).map(g => profile.byGenre[g]);
  const breakdown = {};
  const surprise = clamp(adventure, 0, 1);
  for (const [kind, values] of Object.entries(f)) {
    const general = affinity(values, profile.general[kind]);
    const familiar = chosen.length ? general * 0.3 + chosen.reduce((n, w) => n + affinity(values, w[kind]), 0) / chosen.length * 0.7 : general;
    // Unknown features yield novelty; explicit negative evidence stays a penalty.
    const unknown = values.length ? values.filter(id => !(id in profile.general[kind])).length / values.length : 0;
    breakdown[kind] = SCORE_WEIGHTS[kind] * ((1 - surprise) * familiar + surprise * (unknown * 0.6 + Math.min(0, familiar)));
  }
  breakdown.audience = clamp(movie.vote_average ?? movie.audienceScore, 0, 10) / 10 * SCORE_WEIGHTS.audience;
  const reason = [...profile.liked].sort((a, b) => similarity(movie, b) - similarity(movie, a) || String(a.id).localeCompare(String(b.id)))[0] || null;
  return { movie, score: Object.values(breakdown).reduce((a, b) => a + b, 0), breakdown, reason };
}

export function rankCandidates(movies, profile, options = {}) {
  const excluded = new Set([...(options.seen || []), ...(options.blocked || [])].map(String));
  return movieList(movies).filter(m => !excluded.has(String(m.id)))
    .map(m => scoreCandidate(m, profile, options)).sort((a, b) => b.score - a.score || String(a.movie.id).localeCompare(String(b.movie.id)));
}

/** Equal quotas; the first genres receive the remainder. Duplicate genres ignored. */
export function distributeComparisons(genres, total = 20) {
  const unique = ids(genres), count = Math.max(0, Math.floor(Number(total) || 0));
  return Object.fromEntries(unique.map((g, index) => [g, Math.floor(count / unique.length) + (index < count % unique.length ? 1 : 0)]));
}

export function duelKey(leftId, rightId) {
  return JSON.stringify([String(leftId), String(rightId)].sort());
}

/** Input movies must be the seen movies. A completed pair stays used across genres. */
export function selectDuel(seenMovies, genreId, duels = []) {
  const films = [...new Map(movieList(seenMovies).filter(m => genreId === ALL || genreIds(m).includes(String(genreId))).map(m => [String(m.id), m])).values()];
  const used = new Set(duels.filter(d => d.winnerId != null && [String(d.leftId), String(d.rightId)].includes(String(d.winnerId)))
    .map(d => duelKey(d.leftId, d.rightId)));
  for (let i = 0; i < films.length; i++) {
    for (let j = i + 1; j < films.length; j++) {
      const pairKey = duelKey(films[i].id, films[j].id);
      if (!used.has(pairKey)) return { genreId, left: films[i], right: films[j], pairKey };
    }
  }
  return null;
}
