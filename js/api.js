export const DETAILS_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const LIST_TTL_MS = 24 * 60 * 60 * 1000;
const TMDB = 'https://api.themoviedb.org/3';
const OMDB = 'https://www.omdbapi.com/';
const copy = value => JSON.parse(JSON.stringify(value));

export class ApiError extends Error {
  constructor(code, message, { status = null, retryAfterMs = 0 } = {}) {
    super(message);
    this.name = 'ApiError'; this.code = code; this.status = status; this.retryAfterMs = retryAfterMs;
  }
}
function retryDelay(value, now) {
  if (value == null || value === '') return 60000;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - now) : 60000;
}
function trailerFrom(videos) {
  const video = (videos || []).filter(v => v.type === 'Trailer' && ['YouTube', 'Vimeo'].includes(v.site) && v.key)
    .sort((a, b) => Number(Boolean(b.official)) - Number(Boolean(a.official)))[0];
  return video ? { ...video, url: video.site === 'YouTube' ? `https://www.youtube.com/watch?v=${encodeURIComponent(video.key)}` :
    `https://vimeo.com/${encodeURIComponent(video.key)}` } : null;
}
export function normalizeMovie(data) {
  const nl = data['watch/providers']?.results?.NL || {};
  return { ...data, genre_ids: data.genre_ids || (data.genres || []).map(g => g.id),
    year: Number(String(data.release_date || '').slice(0, 4)) || null,
    directors: (data.credits?.crew || []).filter(p => p.job === 'Director'),
    director: (data.credits?.crew || []).find(p => p.job === 'Director') || null,
    cast: (data.credits?.cast || data.cast || []).slice(0, 5),
    keywords: Array.isArray(data.keywords) ? data.keywords : data.keywords?.keywords || [],
    trailer: trailerFrom(data.videos?.results),
    providers: { link: nl.link || null, flatrate: nl.flatrate || [], free: nl.free || [], ads: nl.ads || [], rent: nl.rent || [] }
  };
}

/** All requests go through fetchImpl, including the English trailer fallback.
 * Cache is in memory (injectable Map), public metadata only, never credentials.
 * v3 keys use api_key; JWT/v4 tokens (or 'Bearer ...') use Authorization.
 * A 429 pauses subsequent requests to that service until Retry-After has elapsed.
 */
export function createApi({ tmdbKey = '', omdbKey = '', fetchImpl = globalThis.fetch,
  now = Date.now, timeoutMs = 12000, cache = new Map() } = {}) {
  const cooldown = { tmdb: 0, omdb: 0 };
  const request = async (service, path, params = {}, ttl = LIST_TTL_MS) => {
    const secret = String(service === 'tmdb' ? tmdbKey : omdbKey).trim();
    if (!secret) throw new ApiError('missing-key', `Vul eerst je ${service === 'tmdb' ? 'TMDB' : 'OMDb'}-sleutel in bij Instellingen.`);
    const url = new URL(service === 'tmdb' ? `${TMDB}${path}` : OMDB);
    if (service === 'tmdb') url.searchParams.set('language', 'nl-NL');
    for (const [k, value] of Object.entries(params)) if (value !== undefined && value !== null && value !== '') url.searchParams.set(k, String(value));
    const cacheKey = `${service}:${url}`; // Constructed before adding credentials.
    const cached = cache.get(cacheKey);
    if (cached?.expires > now()) return copy(cached.value);
    if (cached) cache.delete(cacheKey);
    const remaining = cooldown[service] - now();
    if (remaining > 0) throw new ApiError('rate-limit', 'Te veel aanvragen. Wacht even voordat je opnieuw probeert.', { status: 429, retryAfterMs: remaining });
    const headers = { Accept: 'application/json' };
    if (service === 'tmdb') {
      if (/^Bearer\s/i.test(secret) || secret.split('.').length === 3) headers.Authorization = `Bearer ${secret.replace(/^Bearer\s+/i, '')}`;
      else url.searchParams.set('api_key', secret);
    } else url.searchParams.set('apikey', secret);
    const controller = new AbortController();
    let timer;
    try {
      return await Promise.race([
        (async () => {
          const response = await fetchImpl(url.toString(), { headers, signal: controller.signal });
          if (response.status === 401 || response.status === 403) throw new ApiError('unauthorized', 'De API-sleutel is ongeldig of heeft geen toegang. Controleer Instellingen.', { status: response.status });
          if (response.status === 429) {
            const delay = retryDelay(response.headers?.get?.('Retry-After'), now());
            cooldown[service] = now() + delay;
            throw new ApiError('rate-limit', 'Te veel aanvragen. Wacht even voordat je opnieuw probeert.', { status: 429, retryAfterMs: delay });
          }
          if (!response.ok) throw new ApiError('http', 'De filmdienst is tijdelijk niet beschikbaar. Probeer het later opnieuw.', { status: response.status });
          const data = await response.json();
          if (service === 'omdb' && data.Response === 'False') {
            if (/api key|apikey|unauthorized/i.test(data.Error || '')) throw new ApiError('unauthorized', 'De OMDb-sleutel is ongeldig. Controleer Instellingen.', { status: 401 });
            if (/limit/i.test(data.Error || '')) {
              cooldown.omdb = now() + 24 * 60 * 60 * 1000;
              throw new ApiError('rate-limit', 'De dagelijkse OMDb-limiet is bereikt. Probeer het morgen opnieuw.', { status: 429, retryAfterMs: 24 * 60 * 60 * 1000 });
            }
            return data; // A missing film has no IMDb rating.
          }
          if (controller.signal.aborted) throw new ApiError('timeout', 'De filmdienst reageert te langzaam. Probeer het opnieuw.');
          cache.set(cacheKey, { expires: now() + ttl, value: copy(data) });
          return data;
        })(),
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            controller.abort();
            reject(new ApiError('timeout', 'De filmdienst reageert te langzaam. Probeer het opnieuw.'));
          }, Math.max(1, timeoutMs));
        })
      ]);
    } catch (error) {
      if (error instanceof ApiError) throw error;
      if (controller.signal.aborted || error?.name === 'AbortError') throw new ApiError('timeout', 'De filmdienst reageert te langzaam. Probeer het opnieuw.');
      // Do not surface fetch error messages: they may contain a URL with a key.
      throw new ApiError('offline', 'Geen verbinding met de filmdienst. Controleer je internetverbinding en probeer opnieuw.');
    } finally { clearTimeout(timer); }
  };

  const getProviders = async () => (await request('tmdb', '/watch/providers/movie', { watch_region: 'NL' })).results || [];
  const getGenres = async () => (await request('tmdb', '/genre/movie/list')).genres || [];
  const discoverMovies = async ({ genres = [], providers = [], allowRent = false, minRuntime, maxRuntime, fromYear,
    fromDate, page = 1, sortBy = 'popularity.desc' } = {}) => {
    const data = await request('tmdb', '/discover/movie', {
      region: 'NL', watch_region: 'NL', with_watch_providers: providers.map(p => p.provider_id ?? p.id ?? p).join('|'),
      with_genres: genres.map(g => g.id ?? g).join('|'),
      'with_runtime.gte': minRuntime, 'with_runtime.lte': maxRuntime,
      'primary_release_date.gte': fromDate || (fromYear ? `${fromYear}-01-01` : undefined),
      with_watch_monetization_types: ['flatrate', 'free', 'ads', ...(allowRent ? ['rent'] : [])].join('|'),
      include_adult: false, page, sort_by: sortBy
    });
    return { ...data, results: (data.results || []).map(normalizeMovie) };
  };
  const getMovieDetails = async id => {
    const data = await request('tmdb', `/movie/${encodeURIComponent(id)}`, { append_to_response: 'credits,keywords,videos,watch/providers' }, DETAILS_TTL_MS);
    const movie = normalizeMovie(data);
    if (!movie.trailer) {
      const english = await request('tmdb', `/movie/${encodeURIComponent(id)}/videos`, { language: 'en-US' }, DETAILS_TTL_MS);
      movie.trailer = trailerFrom(english.results);
    }
    return movie;
  };
  const getImdbRating = async imdbId => {
    if (!omdbKey || !/^tt\d+$/.test(imdbId || '')) return null;
    const data = await request('omdb', '', { i: imdbId }, DETAILS_TTL_MS);
    const score = data.Response === 'False' ? NaN : Number.parseFloat(data.imdbRating);
    return Number.isFinite(score) && score >= 0 && score <= 10 ? score : null;
  };
  /** Bounds examined candidates (and thus OMDb requests). Resume with nextIndex.
   * No OMDb key disables this filter explicitly and returns the first candidate.
   * match is the original ranked item; imdbRating is separate from TMDB votes.
   */
  const findImdbMatch = async (ranked, minimum, { maxRequests = 5, startIndex = 0 } = {}) => {
    const start = Math.max(0, Math.floor(Number(startIndex) || 0));
    if (!omdbKey) return { match: ranked[start] || null, imdbRating: null, checked: 0, nextIndex: start,
      exhausted: start >= ranked.length, filterEnabled: false };
    let index = start, checked = 0;
    const limit = Math.max(0, Math.floor(Number(maxRequests) || 0));
    while (index < ranked.length && checked < limit) {
      const entry = ranked[index++], movie = entry.movie || entry;
      checked++;
      const details = movie.imdb_id ? movie : await getMovieDetails(movie.id);
      const rating = await getImdbRating(details.imdb_id);
      if (rating !== null && rating >= Number(minimum || 0)) return { match: entry, imdbRating: rating, checked,
        nextIndex: index, exhausted: index >= ranked.length, filterEnabled: true };
    }
    return { match: null, imdbRating: null, checked, nextIndex: index, exhausted: index >= ranked.length, filterEnabled: true };
  };
  return { getProviders, getGenres, discoverMovies, getMovieDetails, getImdbRating, findImdbMatch,
    testConnection: getGenres, clearCache: () => cache.clear() };
}
