export const STORAGE_KEY = 'filmkeus';
export const STORAGE_VERSION = 1;
const clone = value => JSON.parse(JSON.stringify(value));
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));

export function createUser(name = '') {
  return { name, keys: { tmdb: '', omdb: '' }, services: [], genres: [], allowRent: false,
    adventure: 0.2, filters: { minImdb: null, maxRuntime: null, fromYear: null },
    movies: {}, seen: [], ratings: {}, duels: [], watchlist: [], blocked: [], onboarded: false };
}
export function createState() {
  return { v: STORAGE_VERSION, active: 'local', users: { local: createUser() } };
}
function validateUser(user) {
  if (!plain(user)) throw new Error('Het gebruikersprofiel is beschadigd.');
  for (const field of ['services', 'genres', 'seen', 'duels', 'watchlist', 'blocked']) {
    if (user[field] !== undefined && !Array.isArray(user[field])) throw new Error('Het gebruikersprofiel is beschadigd.');
  }
  for (const field of ['keys', 'movies', 'ratings', 'filters']) {
    if (user[field] !== undefined && !plain(user[field])) throw new Error('Het gebruikersprofiel is beschadigd.');
  }
}
function validate(state) {
  if (state?.v > STORAGE_VERSION) throw new Error('Deze opslag komt uit een nieuwere versie. Bestaande gegevens blijven bewaard.');
  if (!plain(state) || state.v !== STORAGE_VERSION || typeof state.active !== 'string' || !plain(state.users) ||
      !Object.hasOwn(state.users, state.active)) throw new Error('De opslag is beschadigd. Bestaande gegevens blijven bewaard.');
  Object.values(state.users).forEach(validateUser);
  return state;
}

/** A localStorage-compatible isolated store. Never touches localStorage in demo mode. */
export function createMemoryStorage() {
  const data = new Map();
  return { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, String(value)), removeItem: key => data.delete(key) };
}

// Whitelist user data rather than removing just a few known secret field names.
const exportFields = ['name', 'services', 'genres', 'allowRent', 'adventure', 'filters', 'movies', 'seen', 'ratings', 'duels', 'watchlist', 'blocked', 'onboarded'];
function withoutSecrets(value) {
  if (Array.isArray(value)) return value.map(withoutSecrets);
  if (!plain(value)) return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !/^(keys?|.*(?:api[_-]?key|token|secret|password)|authorization)$/i.test(key)).map(([key, val]) => [key, withoutSecrets(val)]));
}
export function exportProfile(user) {
  validateUser(user);
  return JSON.stringify({ v: 1, profile: withoutSecrets(Object.fromEntries(exportFields.filter(k => Object.hasOwn(user, k)).map(k => [k, user[k]]))) }, null, 2);
}
export function importProfile(json, currentUser = createUser()) {
  const data = typeof json === 'string' ? JSON.parse(json) : clone(json);
  if (!plain(data) || data.v !== 1 || !plain(data.profile)) throw new Error('Ongeldig of niet ondersteund profielbestand.');
  validateUser(data.profile);
  const safe = JSON.parse(exportProfile(data.profile)).profile;
  return { ...createUser(), ...safe, keys: clone(currentUser.keys || createUser().keys) };
}

/** load(): {state,error,readOnly}; save/updateUser/import(): {ok,error}.
 * Read failure, invalid JSON/schema, or a future schema blocks all writes for this
 * store instance. Recovery is deliberately explicit: preserve/export raw storage
 * externally before creating a fresh instance after the issue is resolved.
 */
export function createStore({ storage, key = STORAGE_KEY, demo = false } = {}) {
  let blocked = null;
  let backend;
  try { backend = demo ? createMemoryStorage() : (storage ?? globalThis.localStorage); }
  catch { blocked = 'Opslag is niet toegankelijk. Bestaande gegevens blijven bewaard.'; }
  if (!backend) blocked ||= 'Opslag is niet beschikbaar.';
  const load = () => {
    if (blocked) return { state: null, error: blocked, readOnly: true };
    try {
      const raw = backend.getItem(key);
      return { state: raw === null ? createState() : validate(JSON.parse(raw)), error: null, readOnly: false };
    } catch (error) {
      blocked = error instanceof SyntaxError ? 'De opslag is beschadigd. Bestaande gegevens blijven bewaard.' :
        (error.message?.includes('opslag') || error.message?.includes('profiel') ? error.message : 'Opslag lezen is mislukt. Bestaande gegevens blijven bewaard.');
      return { state: null, error: blocked, readOnly: true };
    }
  };
  const save = state => {
    const existing = load(); // Also guard against another tab writing a newer/broken schema.
    if (existing.readOnly) return { ok: false, error: existing.error };
    try { validate(state); backend.setItem(key, JSON.stringify(state)); return { ok: true, error: null }; }
    catch { return { ok: false, error: 'Opslaan is mislukt. Controleer de beschikbare opslagruimte en het profiel.' }; }
  };
  const updateUser = (changes, userId) => {
    const loaded = load();
    if (loaded.readOnly) return { ok: false, error: loaded.error };
    const state = loaded.state, id = userId ?? state.active;
    if (!Object.hasOwn(state.users, id)) return { ok: false, error: 'Gebruiker niet gevonden.' };
    try {
      const user = clone(state.users[id]);
      state.users[id] = typeof changes === 'function' ? changes(user) ?? user : { ...user, ...clone(changes) };
      return save(state);
    } catch { return { ok: false, error: 'Het gebruikersprofiel kon niet worden bijgewerkt.' }; }
  };
  return { load, save, updateUser,
    exportProfile: () => { const result = load(); if (result.readOnly) throw new Error(result.error); return exportProfile(result.state.users[result.state.active]); },
    importProfile: json => updateUser(user => importProfile(json, user)) };
}
