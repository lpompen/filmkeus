const VERSION = '0.2.1'; // Gelijk houden met CACHE in sw.js.

import { ALL, buildProfile, scoreCandidate, rankCandidates, distributeComparisons, duelKey, selectDuel } from './taste.js';
import { createStore } from './store.js';
import { createApi } from './api.js';
import { createDemoApi, demoUser, DEMO_POSTERS } from './demo.js';

const TOTAL = 20;
const MAX_CHECKS = 15; // Films die per zoekslag nagekeken worden (begrenst TMDB- en OMDb-verzoeken).
const POOL_MIN = 60; // Zoveel films in de keuze, anders telt smaak nauwelijks mee.
const SHORTLIST = 10; // Van deze films worden regisseur, spelers en trefwoorden opgehaald voor de eindkeuze.
const STALE_MS = 180 * 24 * 60 * 60 * 1000; // TMDB-voorwaarde: maximaal 6 maanden bewaren.
const DEFAULT_SERVICES = [['Netflix', /^netflix$/i], ['Disney+', /^disney ?(plus|\+)$/i],
  ['Prime Video', /^(amazon )?prime video$/i], ['Videoland', /^videoland$/i], ['NPO Plus', /^npo ?(start )?(plus|\+)$/i]];

// Officieel logo van themoviedb.org/about/logos-attribution (verplichte bronvermelding).
const TMDB_LOGO = 'https://www.themoviedb.org/assets/v4/logos/v2/blue_short-8e7b30f73a4020692ccca9c88bafe5dcb6f8a62a4c6bc55cd9ba82bb2cd95f6c.svg';

const demo = new URLSearchParams(location.search).has('demo');
const store = createStore({ demo });
if (demo) store.updateUser(demoUser());

const main = document.getElementById('main');
const nav = document.getElementById('nav');
const statusBox = document.getElementById('status');

let user = null;
let screen = 'start';
let view = 0; // Verhoogt bij elk nieuw scherm; late netwerkantwoorden worden dan genegeerd.
let apiCache = { keys: null, api: null };
let lists = null; // {tmdb, providers, genres}
let wall = { genre: null, pages: {} };
let refineGenre = null;
const skipped = [];
let tonight = { genres: [], search: null }; // Lege lijst = alle genres.

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null) continue;
    if (key.includes('-')) el.setAttribute(key, value); else el[key] = value;
  }
  el.append(...children.flat().filter(c => c !== null && c !== undefined && c !== false));
  return el;
}
const button = (text, onclick, props = {}) => h('button', { type: 'button', onclick, ...props }, text);
const link = (text, href, className = 'button') => h('a', { href, className, target: '_blank', rel: 'noopener noreferrer' }, text);
const say = message => { statusBox.textContent = message || ''; statusBox.hidden = !message; };
const errorText = error => error?.name === 'ApiError' ? error.message : 'Er ging iets mis. Probeer het opnieuw.';

function refresh() {
  const result = store.load();
  if (result.readOnly) { user = null; return result.error; }
  user = result.state.users[result.state.active];
  return null;
}
function update(change) {
  const result = store.updateUser(change);
  refresh();
  say(result.ok ? '' : result.error);
  return result.ok;
}
function api() {
  if (demo) return apiCache.api ||= createDemoApi();
  const keys = JSON.stringify(user.keys);
  // Nieuwe sleutel = nieuwe client met lege cache, anders "slaagt" de test op oude antwoorden.
  if (apiCache.keys !== keys) apiCache = { keys, api: createApi({ tmdbKey: user.keys.tmdb, omdbKey: user.keys.omdb }) };
  return apiCache.api;
}

// ---------- films ----------
const slim = list => (list || []).map(x => ({ id: x.id, name: x.name }));
function compact(m, detailed = false) {
  const base = { id: m.id, title: m.title, poster_path: m.poster_path || null, genre_ids: m.genre_ids || [],
    release_date: m.release_date || '', year: m.year || null, vote_average: m.vote_average || 0 };
  if (!detailed) return base;
  return { ...base, runtime: m.runtime || null, imdb_id: m.imdb_id || null, directors: slim(m.directors),
    cast: slim(m.cast), keywords: slim(m.keywords), fetched: Date.now() };
}
function remember(target, movie, detailed) {
  const old = target.movies[movie.id];
  if (detailed || !old?.fetched) target.movies[movie.id] = compact(movie, detailed);
}
const savedMovies = ids => ids.map(id => user.movies[id]).filter(Boolean);
const profile = () => buildProfile({ movies: Object.values(user.movies).filter(Boolean), ratings: user.ratings, duels: user.duels });

let enriching = false;
const failed = new Set();
/** Haalt regisseur, spelers en trefwoorden op voor geziene/bewaarde films en ververst oude gegevens. */
async function enrich() {
  if (enriching || !user?.keys.tmdb) return;
  enriching = true;
  try {
    for (;;) {
      const movie = Object.values(user.movies).find(m => m && !failed.has(m.id) && !(Date.now() - m.fetched < STALE_MS));
      if (!movie) break;
      try {
        const details = await api().getMovieDetails(movie.id);
        if (!update(u => { remember(u, details, true); })) break;
      } catch (error) {
        failed.add(movie.id); // shortcut: oude gegevens blijven tot een volgende start lukt; wissen als 6 maanden hard moet zijn.
        if (error?.code !== 'http') break;
      }
    }
  } finally { enriching = false; }
}

function poster(movie) {
  const path = movie.poster_path;
  if (typeof path !== 'string' || !/^\/[\w.-]+$/.test(path)) return h('span', { className: 'poster noposter' }, movie.title || 'Geen poster');
  const base = demo ? DEMO_POSTERS : 'https://image.tmdb.org/t/p/w342';
  return h('img', { className: 'poster', src: base + path, alt: `Poster van ${movie.title}`, loading: 'lazy', draggable: false });
}
const caption = movie => h('span', {}, movie.year ? `${movie.title} (${movie.year})` : movie.title);
const watchUrl = movie => /^https:\/\//.test(movie.providers?.link || '') ? movie.providers.link :
  `https://www.themoviedb.org/movie/${encodeURIComponent(movie.id)}/watch?locale=NL`;

/** Geen genres aangevinkt bij Instellingen = één groep met alle genres. */
const activeGenres = () => user.genres.length ? user.genres : [{ id: ALL, name: 'Alle genres' }];
const inGenre = (movie, g) => g.id === ALL || movie.genre_ids.map(String).includes(String(g.id));

// ---------- navigatie ----------
const ready = () => Boolean(user.keys.tmdb && (user.services.length || user.allowRent));

function show(name = screen) {
  const error = refresh();
  view++;
  if (error) {
    nav.hidden = true;
    main.replaceChildren(h('h1', {}, 'Opslag niet bruikbaar'), h('p', { className: 'error' }, error),
      h('p', {}, 'Filmkeus wijzigt niets zolang dit probleem bestaat.'));
    return;
  }
  if (!ready() && name !== 'settings') name = 'start';
  if (name === 'tonight' && !user.onboarded) {
    name = 'choose';
    say(`Vanavond gaat open na ${TOTAL} vergelijkingen.`);
  }
  screen = name;
  nav.hidden = name === 'start';
  for (const b of nav.querySelectorAll('button')) {
    if (b.dataset.screen === name) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  }
  main.replaceChildren();
  ({ start: renderStart, wall: renderWall, choose: renderChoose, tonight: renderTonight, list: renderList, settings: renderSettings })[name]();
}
const go = name => { say(''); show(name); window.scrollTo(0, 0); };

// ---------- start en instellingen ----------
function checkbox(text, checked, onchange) {
  const input = h('input', { type: 'checkbox', checked, onchange: () => onchange(input.checked) });
  return h('label', { className: 'check' }, input, h('span', {}, text));
}
function toggle(field, item, on) {
  update(u => { u[field] = u[field].filter(x => String(x.id) !== String(item.id)); if (on) u[field].push(item); });
}

function prefs() {
  const box = h('div');
  const choices = h('div');
  const message = h('p', { role: 'status' });
  const here = view;

  const loadChoices = async (force = false) => {
    if (!user.keys.tmdb) { message.textContent = 'Vul je TMDB-sleutel in om diensten en genres te kiezen.'; choices.replaceChildren(); return; }
    const key = user.keys.tmdb;
    if (force) { apiCache = { keys: null, api: null }; lists = null; }
    if (lists?.tmdb !== key) {
      message.className = ''; message.textContent = 'Sleutel testen...';
      choices.replaceChildren();
      try {
        const client = api();
        const genres = await client.testConnection();
        const providers = await client.getProviders();
        if (here !== view || user.keys.tmdb !== key) return;
        lists = { tmdb: key, genres, providers };
      } catch (error) {
        if (here !== view || user.keys.tmdb !== key) return;
        message.className = 'error';
        message.textContent = `TMDB-test mislukt: ${errorText(error)}`;
        return;
      }
    }
    message.className = ''; message.textContent = 'TMDB-sleutel werkt.';
    renderChoices();
  };

  const renderChoices = () => {
    const all = lists.providers.map(p => ({ id: p.provider_id, name: p.provider_name }));
    const defaults = DEFAULT_SERVICES.map(([label, pattern]) => ({ label, found: all.find(p => pattern.test(p.name)) }));
    if (!user.servicesSet && !user.services.length && !user.onboarded) {
      update(u => { u.services = defaults.filter(d => d.found).map(d => d.found); u.servicesSet = true; });
    }
    const selected = new Set(user.services.map(s => String(s.id)));
    const first = new Map([...defaults.map(d => d.found).filter(Boolean), ...user.services].map(p => [String(p.id), p]));
    const service = p => checkbox(p.name, selected.has(String(p.id)), on => { toggle('services', p, on); update({ servicesSet: true }); });
    const missing = defaults.filter(d => !d.found).map(d => d.label);
    choices.replaceChildren(
      h('h2', {}, 'Mijn streamingdiensten'),
      h('div', { className: 'checks' }, [...first.values()].map(service)),
      missing.length ? h('p', { className: 'muted' }, `Niet gevonden in de lijst van TMDB: ${missing.join(', ')}.`) : '',
      h('details', {}, h('summary', {}, 'Meer diensten'),
        h('div', { className: 'checks' }, all.filter(p => !first.has(String(p.id))).map(service))),
      checkbox('Ook films tonen die te huur zijn', user.allowRent, on => update({ allowRent: on })),
      h('h2', {}, 'Genres'),
      h('p', { className: 'muted' }, 'Niets aangevinkt = alle genres.'),
      h('div', { className: 'checks' }, lists.genres.map(g =>
        checkbox(g.name, user.genres.some(x => String(x.id) === String(g.id)), on => toggle('genres', { id: g.id, name: g.name }, on))))
    );
  };

  const field = (text, value, onchange, type = 'text') => {
    const input = h('input', { type, value, autocomplete: 'off', spellcheck: false, onchange: () => onchange(input.value.trim()) });
    return h('label', { className: 'field' }, text, input);
  };
  const setKey = (name, value) => update(u => { u.keys = { ...u.keys, [name]: value }; });

  box.append(
    field('Naam', user.name, name => update({ name })),
    field('TMDB-sleutel (API-sleutel of leestoken)', user.keys.tmdb, value => { setKey('tmdb', value); loadChoices(true); }, 'password'),
    h('p', { className: 'muted' }, 'Gratis aan te maken via ', link('themoviedb.org', 'https://www.themoviedb.org/settings/api', ''),
      '. Sleutels blijven alleen op dit toestel.'),
    h('div', { className: 'row' }, button('Sleutel testen', () => loadChoices(true))),
    message,
    field('OMDb-sleutel (optioneel, voor de IMDb-score)', user.keys.omdb, value => setKey('omdb', value), 'password'),
    h('p', { className: 'muted' }, 'Zonder OMDb-sleutel zie je geen IMDb-score en staat het IMDb-filter uit. Aanvragen via ',
      link('omdbapi.com', 'https://www.omdbapi.com/apikey.aspx', ''), '.'),
    choices
  );
  loadChoices();
  return box;
}

function renderStart() {
  main.append(h('h1', {}, 'Welkom bij Filmkeus'),
    h('p', {}, 'Vertel wat je kijkt en wat je goed vindt; daarna stelt Filmkeus een film voor.'),
    prefs(),
    h('div', { className: 'row' }, button('Naar de fotowand', () => {
      refresh();
      if (ready()) go('wall');
      else say('Vul eerst een werkende TMDB-sleutel in en kies minstens een dienst (of zet huren aan).');
    }, { className: 'main' })));
}

function renderSettings() {
  const value = h('input', { type: 'range', min: 0, max: 1, step: 0.1, value: user.adventure,
    onchange: () => update({ adventure: Number(value.value) }) });
  const file = h('input', { type: 'file', accept: '.json,application/json', onchange: async () => {
    const chosen = file.files[0];
    if (!chosen || !confirm('Het huidige profiel op dit toestel wordt vervangen. Sleutels blijven staan. Doorgaan?')) { file.value = ''; return; }
    let result;
    try { result = store.importProfile(await chosen.text()); } catch { result = { ok: false, error: 'Bestand lezen is mislukt.' }; }
    tonight = { genres: [], search: null };
    wall = { genre: null, pages: {} };
    failed.clear();
    show('settings');
    say(result.ok ? 'Profiel geïmporteerd.' : `Importeren mislukt: ${result.error}`);
    if (result.ok) enrich();
  } });
  const save = () => {
    try {
      const url = URL.createObjectURL(new Blob([store.exportProfile()], { type: 'application/json' }));
      h('a', { href: url, download: 'filmkeus-profiel.json' }).click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch { say('Exporteren is mislukt.'); }
  };
  main.append(h('h1', {}, 'Instellingen'), prefs(),
    h('h2', {}, 'Veilig of verrassend'),
    h('label', { className: 'field' }, 'Links: films die op je smaak lijken. Rechts: onverwachte films.', value),
    h('h2', {}, 'Profiel'),
    h('p', { className: 'muted' }, 'Het exportbestand bevat geen sleutels.'),
    h('div', { className: 'row' }, button('Profiel exporteren', save)),
    h('label', { className: 'field' }, 'Profiel importeren', file),
    h('div', { className: 'about' },
      h('h2', {}, 'Bronnen'),
      h('p', {}, h('img', { className: 'logo', alt: 'TMDB', src: TMDB_LOGO })),
      h('p', { lang: 'en' }, 'This product uses TMDB and the TMDB APIs but is not endorsed, certified, or otherwise approved by TMDB.'),
      h('p', {}, 'Kijkgegevens: JustWatch'),
      h('p', { className: 'muted' }, `Filmkeus versie ${VERSION}${demo ? ' (demo)' : ''}`)));
}

// ---------- fotowand ----------
function renderWall() {
  const genres = activeGenres();
  const genre = genres.find(g => String(g.id) === String(wall.genre)) || genres[0];
  wall.genre = genre.id;
  const state = wall.pages[genre.id] ||= { movies: [], page: 0, total: 1, busy: false };
  const grid = h('div', { className: 'grid' });
  const count = h('p', { role: 'status' });
  const message = h('p', { className: 'muted', role: 'status' });
  const more = button('Meer laden', () => load());
  const here = view;

  const updateCount = () => {
    const seen = savedMovies(user.seen).filter(m => inGenre(m, genre)).length;
    count.textContent = `Gezien: ${user.seen.length} films${genre.id === ALL ? '' : `, waarvan ${seen} in ${genre.name}`}.`;
  };
  const tile = movie => {
    const isSeen = () => user.seen.map(String).includes(String(movie.id));
    const label = h('span');
    const el = button([poster(movie), caption(movie), label], () => {
      const was = isSeen();
      update(u => {
        u.seen = u.seen.filter(id => String(id) !== String(movie.id));
        if (!was) { u.seen.push(movie.id); remember(u, movie, false); }
      });
      mark();
      updateCount();
      enrich();
    }, { className: 'tile' });
    const mark = () => { el.setAttribute('aria-pressed', isSeen()); label.textContent = isSeen() ? '✓ Gezien' : ''; };
    mark();
    return el;
  };
  const paint = () => {
    grid.replaceChildren(...state.movies.map(tile));
    more.hidden = state.page >= state.total;
    message.textContent = state.movies.length ? '' : 'Geen films gevonden.';
    updateCount();
  };
  const load = async () => {
    if (state.busy) return;
    state.busy = true;
    more.disabled = true;
    message.textContent = 'Films laden...';
    try {
      const data = await api().discoverMovies({ genres: genre.id === ALL ? [] : [genre.id], allowRent: true, sortBy: 'vote_count.desc', page: state.page + 1 });
      const known = new Set(state.movies.map(m => m.id));
      state.movies.push(...data.results.filter(m => !known.has(m.id)));
      state.page++;
      state.total = Math.min(data.total_pages || 1, 500);
      if (here === view) paint();
    } catch (error) {
      if (here === view) { message.textContent = errorText(error); more.hidden = false; }
    } finally {
      state.busy = false;
      more.disabled = false;
    }
  };

  main.append(h('h1', {}, 'Fotowand'), h('p', {}, 'Tik op elke film die je gezien hebt. Nog een tik maakt het ongedaan.'),
    h('div', { className: 'row' }, genres.map(g =>
      button(g.name, () => { wall.genre = g.id; show('wall'); }, { 'aria-pressed': String(g.id === genre.id) }))),
    count, grid, message,
    h('div', { className: 'row' }, more, button('Verder naar vergelijken', () => go('choose'), { className: 'main' })));
  if (state.page) paint(); else { updateCount(); load(); }
}

// ---------- keuze: duel of swipe ----------
function comparisonState() {
  const quotas = distributeComparisons(activeGenres(), TOTAL);
  const seen = savedMovies(user.seen);
  const swiped = new Set(user.duels.filter(d => d.swipeId != null).map(d => String(d.swipeId)));
  const used = new Set(user.duels.filter(d => d.winnerId != null).map(d => duelKey(d.leftId, d.rightId)));
  const genres = activeGenres().map(g => {
    const films = seen.filter(m => inGenre(m, g));
    let usedPairs = 0;
    for (let i = 0; i < films.length; i++) {
      for (let j = i + 1; j < films.length; j++) if (used.has(duelKey(films[i].id, films[j].id))) usedPairs++;
    }
    const done = user.duels.filter(d => (g.id === ALL || String(d.genreId) === String(g.id)) && (d.winnerId != null || d.swipeId != null)).length;
    const quota = quotas[String(g.id)] || 0;
    return { ...g, films, quota, done: Math.min(done, quota), open: Math.max(0, quota - done),
      unswiped: films.filter(m => !swiped.has(String(m.id))), pairs: films.length * (films.length - 1) / 2 - usedPairs, usedPairs };
  });
  return { genres, seen, total: genres.reduce((n, g) => n + g.done, 0) };
}
/** Hoeveel extra geziene films zijn nodig om met duels en swipes samen het quotum te halen. */
function filmsNeeded(g) {
  const n = g.films.length;
  let extra = 0;
  while ((n + extra) * (n + extra - 1) / 2 - g.usedPairs + g.unswiped.length + extra < g.open) extra++;
  return extra;
}
function shuffled(list) {
  const copy = [...list];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}
function nextComparison(mode, g) {
  if (mode === 'swipe') {
    const movie = shuffled(g.unswiped)[0];
    return movie ? { genre: g, movie } : null;
  }
  const pair = selectDuel(shuffled(g.films), g.id, [...user.duels, ...skipped]);
  return pair ? { genre: g, ...pair } : null;
}

let swipeAction = null;
function record(entry, verdictFor) {
  const before = user.onboarded;
  update(u => {
    u.duels.push(entry);
    if (verdictFor) u.ratings[verdictFor] = entry.verdict;
  });
  update(u => { if (comparisonState().total >= TOTAL) u.onboarded = true; });
  show('choose');
  if (!before && user.onboarded) say(`${TOTAL} vergelijkingen gedaan. Vanavond is nu open.`);
}

function renderChoose() {
  swipeAction = null;
  const mode = user.mode === 'swipe' ? 'swipe' : 'duel';
  let state = comparisonState();
  if (!user.onboarded && state.total >= TOTAL) { update({ onboarded: true }); state = comparisonState(); } // Na een genrewissel.
  const setMode = value => { update({ mode: value }); show('choose'); };
  main.append(h('h1', {}, 'Keuze'),
    h('div', { className: 'row' },
      button('Duel', () => setMode('duel'), { 'aria-pressed': String(mode === 'duel') }),
      button('Swipe', () => setMode('swipe'), { 'aria-pressed': String(mode === 'swipe') })));

  let candidates;
  if (!user.onboarded) {
    main.append(h('p', {}, `${state.total} van ${TOTAL}`), h('progress', { max: TOTAL, value: state.total, 'aria-label': 'Voortgang' }));
    candidates = state.genres.filter(g => g.open > 0);
    const short = candidates.filter(g => filmsNeeded(g) > 0);
    if (short.length) {
      main.append(h('p', {}, 'Je hebt nog te weinig geziene films voor 20 vergelijkingen.'),
        h('ul', {}, short.map(g => h('li', {}, `${g.name}: nog ${filmsNeeded(g)} ${filmsNeeded(g) === 1 ? 'film' : 'films'} nodig`))),
        h('div', { className: 'row' }, button('Terug naar de fotowand', () => { wall.genre = short[0].id; go('wall'); }, { className: 'main' })));
      return;
    }
  } else {
    const select = h('select', { onchange: () => { refineGenre = select.value; show('choose'); } },
      state.genres.map(g => h('option', { value: String(g.id) }, g.name)));
    const chosen = state.genres.find(g => String(g.id) === String(refineGenre)) || state.genres[0];
    select.value = String(chosen.id);
    main.append(h('p', {}, 'Vanavond is open. Hier kun je per genre verder verfijnen.'), h('label', { className: 'field' }, 'Genre', select),
      h('div', { className: 'row' }, button('Naar Vanavond', () => go('tonight'), { className: 'main' })));
    candidates = [chosen];
  }

  let next = null;
  for (const g of candidates) if ((next = nextComparison(mode, g))) break;
  if (!next && skipped.length) {
    skipped.length = 0; // Overgeslagen paren komen terug als er niets anders over is.
    for (const g of candidates) if ((next = nextComparison(mode, g))) break;
  }
  if (!next) {
    const other = mode === 'duel' ? 'swipe' : 'duel';
    const possible = candidates.some(g => other === 'swipe' ? g.unswiped.length : g.pairs > 0);
    const g = candidates[0];
    const extra = mode === 'swipe' ? Math.max(1, g.open - g.unswiped.length) : 1;
    main.append(h('p', {}, `Met ${mode} is er niets meer te vergelijken in ${g.name}. Voeg nog minstens ${extra} geziene ${extra === 1 ? 'film' : 'films'} toe${possible ? ` of wissel naar ${other}` : ''}.`),
      h('div', { className: 'row' }, possible ? button(`Wissel naar ${other}`, () => setMode(other)) : null,
        button('Terug naar de fotowand', () => { wall.genre = g.id; go('wall'); }, { className: 'main' })));
    return;
  }

  const genreId = next.genre.id;
  if (mode === 'duel') {
    const pick = winner => record({ leftId: next.left.id, rightId: next.right.id, winnerId: winner.id, genreId });
    main.append(h('h2', {}, `${next.genre.name}: welke vond je beter?`),
      h('div', { className: 'duel' }, [next.left, next.right].map(m => button([poster(m), caption(m)], () => pick(m), { className: 'tile' }))),
      h('div', { className: 'row center' }, button('Overslaan', () => {
        skipped.push({ leftId: next.left.id, rightId: next.right.id, winnerId: next.left.id });
        show('choose');
      })));
  } else {
    const movie = next.movie;
    const rate = verdict => record({ swipeId: movie.id, verdict, genreId }, movie.id);
    swipeAction = rate;
    let startX = null;
    const card = h('div', { className: 'swipe', onpointerdown: e => { startX = e.clientX; card.setPointerCapture(e.pointerId); },
      onpointermove: e => {
        if (startX === null) return;
        const dx = e.clientX - startX;
        card.style.transform = `translateX(${dx}px) rotate(${dx / 20}deg)`;
      },
      onpointercancel: () => { startX = null; card.style.transform = ''; },
      onpointerup: e => {
        const dx = startX === null ? 0 : e.clientX - startX;
        startX = null;
        card.style.transform = '';
        if (Math.abs(dx) > 60) rate(dx > 0 ? 'goed' : 'slecht');
      } }, poster(movie), caption(movie));
    main.append(h('h2', {}, `${next.genre.name}: goed of slecht?`), card,
      h('div', { className: 'row center' }, button('← Slecht', () => rate('slecht')), button('Goed →', () => rate('goed'))),
      h('p', { className: 'muted' }, 'Veeg naar links of rechts, of gebruik de pijltjestoetsen.'));
  }
}

document.addEventListener('keydown', e => {
  if (screen !== 'choose' || !swipeAction || e.repeat || e.altKey || e.ctrlKey || e.metaKey) return;
  if (['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName)) return;
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
  e.preventDefault();
  swipeAction(e.key === 'ArrowRight' ? 'goed' : 'slecht');
});

// ---------- vanavond ----------
const ownServices = movie => {
  const mine = new Set(user.services.map(s => String(s.id)));
  const all = [...movie.providers.flatrate, ...movie.providers.free, ...movie.providers.ads];
  return [...new Set(all.filter(p => mine.has(String(p.provider_id))).map(p => p.provider_name))];
};

async function findNext(search) {
  const { genres, filters } = search;
  for (let checks = 0; checks < MAX_CHECKS;) {
    for (let n = 0; n < 4 && search.pool.size < POOL_MIN && search.page < search.total; n++) {
      const query = { genres, maxRuntime: filters.maxRuntime, fromYear: filters.fromYear, page: search.page + 1 };
      const queries = [];
      if (user.services.length) queries.push({ ...query, providers: user.services });
      if (user.allowRent) queries.push({ ...query, allowRent: true });
      const results = await Promise.all(queries.map(q => api().discoverMovies(q)));
      search.page++;
      search.total = Math.min(500, Math.max(0, ...results.map(r => r.total_pages || 1)));
      for (const movie of results.flatMap(r => r.results)) if (!search.offered.has(movie.id)) search.pool.set(movie.id, movie);
    }
    if (!search.pool.size && search.page >= search.total) return { exhausted: true };
    checks++;
    const taste = profile();
    const options = { genreId: genres, adventure: user.adventure, seen: user.seen, blocked: [...user.blocked, ...user.watchlist] };
    const shortlist = rankCandidates([...search.pool.values()], taste, options).slice(0, SHORTLIST);
    if (!shortlist.length) { search.pool.clear(); continue; }
    const details = await Promise.allSettled(shortlist.map(x => api().getMovieDetails(x.movie.id)));
    const loaded = details.filter(d => d.status === 'fulfilled').map(d => d.value);
    if (!loaded.length) throw details[0].reason; // Bij een fout blijven de films in de pool.
    const movie = rankCandidates(loaded, taste, options)[0].movie;
    const own = ownServices(movie);
    const rent = user.allowRent ? [...new Set(movie.providers.rent.map(p => p.provider_name))] : [];
    let imdb = null;
    let usable = (own.length || rent.length) && !(filters.maxRuntime && !(movie.runtime && movie.runtime <= filters.maxRuntime));
    if (usable) {
      const needImdb = Boolean(user.keys.omdb && filters.minImdb);
      try { imdb = await api().getImdbRating(movie.imdb_id); }
      catch (error) { if (needImdb) throw error; say(errorText(error)); }
      if (needImdb) usable = imdb !== null && imdb >= filters.minImdb;
    }
    search.pool.delete(movie.id);
    search.offered.add(movie.id);
    if (usable) return { movie, own, rent, imdb };
  }
  return { more: true };
}

function renderTonight() {
  const genres = tonight.genres = tonight.genres.filter(id => user.genres.some(g => String(g.id) === id));
  const filters = user.filters || {};
  const key = JSON.stringify([genres, filters, user.services, user.allowRent, user.keys]);
  if (tonight.search?.key !== key) tonight.search = { key, genres, filters, pool: new Map(), offered: new Set(), page: 0, total: 1, current: null, busy: null };
  const search = tonight.search;

  const pick = list => { tonight.genres = list; say(''); show('tonight'); };
  const chips = h('div', { className: 'row', role: 'group', 'aria-label': 'Genres, meerdere mogelijk' },
    button('Alle genres', () => pick([]), { 'aria-pressed': String(!genres.length) }),
    user.genres.map(g => {
      const id = String(g.id), on = genres.includes(id);
      return button(g.name, () => pick(on ? genres.filter(x => x !== id) : [...genres, id]), { 'aria-pressed': String(on) });
    }));
  const filter = (text, name, min, max, step, disabled = false) => {
    const input = h('input', { type: 'number', inputMode: 'decimal', min, max, step, disabled, value: filters[name] ?? '', onchange: () => {
      const number = Number(input.value);
      update(u => { u.filters = { ...u.filters, [name]: input.value !== '' && number > 0 ? Math.min(number, max) : null }; });
      show('tonight');
    } });
    return h('label', {}, text, input);
  };
  const result = h('div', { 'aria-live': 'polite' });
  main.append(h('h1', {}, 'Vanavond'), chips,
    h('div', { className: 'filters' },
      filter('Min. IMDb-score', 'minImdb', 0, 10, 0.1, !user.keys.omdb),
      filter('Max. lengte (min)', 'maxRuntime', 1, 600, 5),
      filter('Vanaf jaartal', 'fromYear', 1888, 2100, 1)),
    user.keys.omdb ? '' : h('p', { className: 'muted' }, 'Het IMDb-filter staat uit: vul bij Instellingen een OMDb-sleutel in.'),
    result);

  const here = view;
  const next = async () => {
    search.current = null;
    result.replaceChildren(h('p', {}, 'Zoeken naar een film...'));
    search.busy ||= findNext(search).finally(() => { search.busy = null; });
    try {
      const found = await search.busy;
      search.current = found;
      if (here === view) paint(found);
    } catch (error) {
      if (here === view) result.replaceChildren(h('p', { className: 'error' }, errorText(error)),
        h('div', { className: 'row' }, button('Opnieuw proberen', next)));
    }
  };
  const act = change => { if (update(change)) { enrich(); next(); } };
  const paint = found => {
    if (found.exhausted || found.more) {
      result.replaceChildren(h('p', {}, found.more ? 'Nog niets passends tussen de eerste films.' : 'Geen films meer die passen. Verruim de filters of kies andere genres.'),
        h('div', { className: 'row' }, found.more ? button('Verder zoeken', next, { className: 'main' }) :
          button('Opnieuw beginnen', () => { tonight.search = null; show('tonight'); })));
      return;
    }
    const { movie, own, rent, imdb } = found;
    const match = scoreCandidate(movie, profile(), { genreId: genres, adventure: user.adventure });
    const rate = verdict => act(u => {
      remember(u, movie, true);
      if (!u.seen.includes(movie.id)) u.seen.push(movie.id);
      u.ratings[movie.id] = verdict;
    });
    const add = field => act(u => { remember(u, movie, true); if (!u[field].includes(movie.id)) u[field].push(movie.id); });
    result.replaceChildren(h('article', { className: 'film' }, poster(movie), h('div', {},
      h('h2', {}, movie.title),
      h('p', {}, `Match: ${Math.round(Math.min(100, Math.max(0, match.score)))} van 100`),
      match.reason ? h('p', {}, `Omdat je ${match.reason.title} goed vond.`) : null,
      h('p', { className: 'muted' }, [imdb === null ? 'IMDb-score onbekend' : `IMDb ${imdb.toFixed(1)}`,
        movie.runtime ? `${movie.runtime} min` : 'lengte onbekend', movie.year || 'jaar onbekend'].join(' · ')),
      own.length ? h('p', {}, `Te zien bij jouw dienst: ${own.join(', ')}`) :
        h('p', {}, 'Te huur bij ', link(rent.join(', '), watchUrl(movie), '')),
      movie.overview ? h('p', {}, movie.overview) : null,
      h('p', { className: 'muted' }, 'Kijkgegevens: JustWatch'),
      h('div', { className: 'row' }, link('Kijken', watchUrl(movie), 'button main'), button('Volgende', () => { say(''); next(); }),
        movie.trailer ? link('Trailer', movie.trailer.url) : null),
      h('div', { className: 'row' }, button('Gezien: goed', () => rate('goed')), button('Gezien: slecht', () => rate('slecht')),
        button('Bewaren', () => add('watchlist')), button('Nooit meer', () => add('blocked'))))));
  };
  if (search.current) paint(search.current); else next();
}

// ---------- kijklijst ----------
function renderList() {
  const movies = savedMovies(user.watchlist);
  const remove = (movie, change) => {
    update(u => { u.watchlist = u.watchlist.filter(id => id !== movie.id); change?.(u); });
    show('list');
  };
  const rate = (movie, verdict) => remove(movie, u => {
    if (!u.seen.includes(movie.id)) u.seen.push(movie.id);
    u.ratings[movie.id] = verdict;
  });
  main.append(h('h1', {}, 'Kijklijst'),
    movies.length ? '' : h('p', {}, 'Nog niets bewaard. Gebruik "Bewaren" bij Vanavond.'),
    ...movies.map(movie => h('article', { className: 'item' }, poster(movie), h('div', {}, caption(movie),
      h('div', { className: 'row' }, link('Kijken', watchUrl(movie), 'button main'),
        button('Gezien: goed', () => rate(movie, 'goed')), button('Gezien: slecht', () => rate(movie, 'slecht')),
        button('Verwijderen', () => remove(movie)))))));
}

// ---------- start ----------
for (const b of nav.querySelectorAll('button')) b.onclick = () => go(b.dataset.screen);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
refresh();
show(user && ready() ? (user.onboarded ? 'tonight' : 'choose') : 'start');
enrich();
