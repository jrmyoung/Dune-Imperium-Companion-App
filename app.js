/* Imperial Diary (formerly Arrakis Ledger) — Dune: Imperium Uprising companion.
   Everything lives in localStorage under one key. No server, no build step. */
'use strict';

const KEY = 'arrakis-ledger.v1';
const MAX_SEATS = 4;
// The four player colours in the Uprising box.
const SEAT_COLORS = ['#c4452f', '#3f7fd1', '#5fa548', '#e0b52f'];
const COLOR_NAMES = ['Red', 'Blue', 'Green', 'Yellow'];
// A seat's colour belongs to the player, not the seat position. Older data without one falls back to seat order.
const colorIdx = (s, i) => Number.isInteger(s?.color) && SEAT_COLORS[s.color] ? s.color : i % SEAT_COLORS.length;
const seatColor = (s, i) => SEAT_COLORS[colorIdx(s, i)];
// Swordmaster and High Council: stored per seat as the round they were gained (null = never).
const PERKS = [['sm', '', 'Swordmaster', 'Sword'], ['hc', '', 'High Council', 'Council']];
const perkVal = v => (v === null || v === undefined || v === '' || v === false) ? null : Math.max(0, parseInt(v, 10) || 0);

// Leader pictures: an uploaded asset id (shared ledger) or a small data: URL (this browser only).
function leaderImg(id) {
  const img = leader(id)?.img;
  if (typeof img !== 'string' || !img) return '';
  if (img.startsWith('data:image/')) return img;
  return /^[A-Za-z0-9_-]{8,64}$/.test(img) ? '/_blob/' + img : '';
}
// Broken pictures (e.g. not served to this viewer) just disappear.
document.addEventListener('error', e => { if (e.target?.tagName === 'IMG' && e.target.classList.contains('limg')) e.target.remove(); }, true);

const STAT_FIELDS = [
  ['vp', 'VP'], ['spice', 'Spice'], ['solari', 'Solari'], ['water', 'Water'],
];

// Uprising base-game leaders. Add expansion leaders in the Roster tab.
const BASE_LEADERS = [
  "Muad'Dib", 'Feyd-Rautha Harkonnen', 'Lady Margot Fenring', 'Shaddam Corrino IV',
  'Staban Tuek', 'Gurney Halleck', 'Lady Jessica', 'Lady Amber Metulli',
  'Princess Irulan', "Steersman Y'rkoon",
];

/* ---------- state ---------- */
const uid = () => Math.random().toString(36).slice(2, 10);
// Shared clock: every phone times against the server's clock, not its own,
// so a turn started on one phone and ended on another isn't off by the
// difference between the two phones' clocks.
let clockOffset = 0;
const now = () => Date.now() + clockOffset;

function seed() {
  const players = [
    ['Yana', 5], ['Dea', 2], ['Jerm', 3], ['Basti', 2], ['Shaun', 1], ['Phil', 1], ['Alex', 0],
  ].map(([name, legacyWins]) => ({ id: uid(), name, legacyWins }));

  // Wins carried over from before the app. Nicknames are the table's own names for leaders.
  const legacy = {
    "Muad'Dib": [3, ''], 'Shaddam Corrino IV': [3, 'Shaddam'], 'Lady Margot Fenring': [3, 'Léa Seydoux'],
    'Feyd-Rautha Harkonnen': [2, 'Feyd'], 'Staban Tuek': [1, 'Staban'], 'Gurney Halleck': [1, 'Gurney'], 'Lady Amber Metulli': [1, ''],
  };
  const leaders = BASE_LEADERS.map(name => ({
    id: uid(), name, nick: legacy[name]?.[1] || '', legacyWins: legacy[name]?.[0] || 0,
  }));

  return { players, leaders, games: [], live: null, setup: null };
}

/* ---------- storage ----------
   Two modes:
   - cloud: running as a claude.ai artifact. Data lives in the artifact's shared database,
     so everyone with the link sees the same ledger (and can watch a live game).
       ledger/roster  {players, leaders}
       live/<id>      {live, by, at}      one document per game in progress (several tables can play at once)
       games/<id>     one document per finished game
     The setup screen (who's playing, leaders, seat order) belongs to each phone, so two tables can set up at once.
   - local: self-hosted. Data lives in this browser's localStorage. */
const RT = !!(window.claude && typeof window.claude.use === 'function');
const DEVICE = (() => {
  try { let d = localStorage.getItem('arrakis-ledger.device'); if (!d) { d = uid(); localStorage.setItem('arrakis-ledger.device', d); } return d; }
  catch (_) { return uid(); }
})();
const TAB = uid(); // per page load: lets a tab ignore its own writes echoing back, but still load them after a reload
const LS = {
  get(k) { try { return localStorage.getItem(k); } catch (_) { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch (_) { /* storage unavailable */ } },
};
const cloud = {
  db: null, status: RT ? 'connecting' : 'local', readOnly: false, slow: false,
  ready: { roster: false, live: false }, last: { roster: '' },
  writing: {}, again: {}, timers: {}, pending: new Set(),
  base: {},           // per game: the stored state our next merge is computed against
  dropped: new Set(), // games this phone ended: never write them again
  fresh: new Set(),   // games this phone just started and hasn't written yet
  at: {},             // last write time per game, to spot abandoned ones
};
const GAME_KEY = 'arrakis-ledger.game', SETUP_KEY = 'arrakis-ledger.setup';
const clone = o => JSON.parse(JSON.stringify(o ?? null));

function loadSetup(fallback) {
  try { const st = JSON.parse(LS.get(SETUP_KEY)); if (st && Array.isArray(st.seats)) return st; } catch (_) { /* none */ }
  return fallback && Array.isArray(fallback.seats) ? fallback : null;
}

function loadLocal() {
  try {
    const s = JSON.parse(LS.get(KEY));
    if (s && Array.isArray(s.players)) {
      if (!s.lives || typeof s.lives !== 'object') s.lives = {};
      // Older saves held one game in progress in `live`.
      if (s.live && !Object.keys(s.lives).length) { const id = uid(); s.lives[id] = s.live; LS.set(GAME_KEY, id); }
      s.setup = loadSetup(s.setup);
      delete s.live;
      return s;
    }
  } catch (_) { /* fall through to seed */ }
  const s = seed();
  s.lives = {}; s.setup = loadSetup(null);
  return s;
}

let S = RT ? { players: [], leaders: [], games: [], lives: {}, live: null, setup: loadSetup(null) } : loadLocal();
// Which game in progress this phone is running or watching. S.live always points at S.lives[myGame].
let myGame = LS.get(GAME_KEY) || null;
function syncLive() { S.live = (myGame && S.lives[myGame]) || null; }
function setMyGame(id) { myGame = id || null; LS.set(GAME_KEY, myGame || ''); syncLive(); }
syncLive();
let tab = S.live ? 'play' : 'stats';
let moreOpen = false; // live screen's More panel, kept open across re-renders

function openGame(obj) {
  const id = uid();
  S.lives[id] = obj;
  cloud.fresh.add('live:' + id);
  setMyGame(id);
}
// End a game in progress (saved or discarded), here and for everyone.
async function dropLive(id) {
  if (!id) return;
  const key = 'live:' + id;
  clearTimeout(cloud.timers[key]); cloud.pending.delete(key); cloud.dropped.add(key);
  delete S.lives[id];
  if (myGame === id) setMyGame(null);
  if (cloud.status !== 'cloud') return;
  while (cloud.writing[key]) await new Promise(r => setTimeout(r, 100));
  try { await cloud.db.doc('live/' + id).delete(); } catch (e) { writeFailed(e); }
}

const rosterBody = () => ({ players: S.players, leaders: S.leaders });

function save() {
  LS.set(SETUP_KEY, JSON.stringify(S.setup ?? null));
  if (cloud.status === 'local') { LS.set(KEY, JSON.stringify({ ...S, live: undefined, setup: undefined })); return; }
  if (cloud.status !== 'cloud' || cloud.readOnly) return;
  if (cloud.ready.roster) queueWrite('roster', 'ledger/roster', rosterBody, 700);
  // Only the game this phone is on: other tables' games are theirs to write.
  if (cloud.ready.live && myGame && S.lives[myGame]) {
    const id = myGame, key = 'live:' + id;
    clearTimeout(cloud.timers[key]);
    cloud.pending.add(key);
    cloud.timers[key] = setTimeout(() => flushLive(id), 250);
  }
}

/* Several phones can record the same game. Each write sends only the fields this phone changed (a merge),
   so one person tapping Next while another adds a VP keeps both. Seats are stored as an object keyed by
   seat number, because a merge replaces arrays whole. Only taps on the very same field at the same moment
   can still overwrite each other. */
function toStore(l) {
  const c = clone(l);
  c.seats = Object.fromEntries((c.seats || []).map((x, i) => [String(i), x]));
  return c;
}
function fromStore(l) {
  if (!l || typeof l !== 'object') return null;
  const c = clone(l);
  if (c.seats && !Array.isArray(c.seats) && typeof c.seats === 'object') {
    c.seats = Object.keys(c.seats).sort((a, b) => a - b).map(k => c.seats[k]);
  }
  return c;
}
const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
// What changed from a to b, as a nested patch (null for removed keys); undefined if nothing.
function diff(a, b) {
  const out = {};
  let any = false;
  for (const k of new Set([...Object.keys(a || {}), ...Object.keys(b || {})])) {
    const x = a?.[k], y = b?.[k];
    if (isObj(x) && isObj(y)) { const d = diff(x, y); if (d) { out[k] = d; any = true; } }
    else if (JSON.stringify(x ?? null) !== JSON.stringify(y ?? null)) { out[k] = y === undefined ? null : y; any = true; }
  }
  return any ? out : undefined;
}

async function flushLive(id) {
  const key = 'live:' + id, ref = cloud.db.doc('live/' + id);
  if (cloud.dropped.has(key)) { cloud.pending.delete(key); return; }
  if (cloud.writing[key]) { cloud.again[key] = true; return; }
  cloud.pending.delete(key);
  const obj = S.lives[id];
  if (!obj) return;
  const cur = toStore(obj), base = cloud.base[key];
  const patch = base ? diff(base, cur) : null;
  if (base && !patch) return;
  cloud.writing[key] = true;
  try {
    if (!base) await ref.set({ live: cur, by: TAB, at: now() });
    else await ref.update({ live: patch, by: TAB, at: now() });
    cloud.base[key] = cur;
    cloud.fresh.delete(key);
  } catch (e) {
    // A merge fails if the game is gone: someone saved or discarded it on another phone.
    let gone = false;
    if (base && e?.code === 'invalid_argument') { try { gone = !(await ref.get()).exists; } catch (_) { /* unknown */ } }
    if (gone) { cloud.dropped.add(key); delete S.lives[id]; if (myGame === id) { setMyGame(null); keepAwake(false); } toast('That game was finished on another phone.'); render(); }
    else writeFailed(e);
  } finally {
    cloud.writing[key] = false;
    if (cloud.again[key]) { cloud.again[key] = false; flushLive(id); }
  }
}

// Coalesce bursts of taps into one write per pause, one write in flight per document.
function queueWrite(key, path, bodyFn, delay) {
  clearTimeout(cloud.timers[key]);
  cloud.pending.add(key);
  cloud.timers[key] = setTimeout(() => flush(key, path, bodyFn), delay);
}
async function flush(key, path, bodyFn) {
  if (cloud.dropped.has(key)) { cloud.pending.delete(key); return; }
  if (cloud.writing[key]) { cloud.again[key] = true; return; }
  cloud.pending.delete(key);
  const body = clone(bodyFn());
  const isLive = key.startsWith('live:');
  const sig = JSON.stringify(isLive ? body.live : body);
  if (sig === cloud.last[key]) return;
  cloud.writing[key] = true;
  try { await cloud.db.doc(path).set(body); cloud.last[key] = sig; cloud.fresh.delete(key); }
  catch (e) { writeFailed(e); }
  finally {
    cloud.writing[key] = false;
    if (cloud.again[key]) { cloud.again[key] = false; flush(key, path, bodyFn); }
  }
}
function writeFailed(e) {
  const code = e && e.code;
  if (code === 'invalid_argument' || code === 'not_granted') {
    if (!cloud.readOnly) { cloud.readOnly = true; render(); }
    toast('View only. To record games, ask the owner to invite you by email as an Editor.');
  } else if (code === 'quota_exceeded') toast('The ledger is full. Delete some old games.');
  else toast('Could not save. Check your connection and try again.');
}
async function storeGame(g) {
  if (cloud.status !== 'cloud') return;
  try { await cloud.db.doc('games/' + g.id).set(clone(g)); } catch (e) { writeFailed(e); }
}
async function dropGame(id) {
  if (cloud.status !== 'cloud') return;
  try { await cloud.db.doc('games/' + id).delete(); } catch (e) { writeFailed(e); }
}

// Re-render on remote changes, but never while someone is typing in a field.
let dirty = false;
function softRender() {
  const a = document.activeElement;
  if (a && a.matches && a.matches('#view input, #view textarea, #view select')) { dirty = true; return; }
  render();
}
document.addEventListener('focusout', () => setTimeout(() => {
  if (dirty && !document.activeElement?.matches?.('#view input, #view textarea, #view select')) { dirty = false; render(); }
}, 0));

const validLive = l => (l && Array.isArray(l.seats) && l.clock && typeof l.clock === 'object') ? l : null;

// The lease call answers with the server's expiry time; expiry - ttl is the
// server's "now". Best of a few samples (shortest round trip) wins.
async function syncClock(db) {
  const TTL = 1000;
  let best = null;
  for (let k = 0; k < 4; k++) {
    try {
      const t0 = Date.now();
      const r = await db.doc('sync/clock').acquire({ holder: TAB, ttlMs: TTL });
      const t1 = Date.now();
      if (r && r.acquired && r.expiresAt) {
        const server = Date.parse(r.expiresAt) - TTL;
        const precise = /\.\d/.test(r.expiresAt);
        if (Number.isFinite(server) && (!best || t1 - t0 < best.rtt)) best = { rtt: t1 - t0, off: server - (t0 + t1) / 2, precise };
      }
    } catch (_) { return; } // view-only or unsupported: keep the phone's own clock
    await new Promise(res => setTimeout(res, 1200)); // let the 1 s lease lapse
  }
  if (!best || best.rtt > 3000) return;
  // Only trust whole-second timestamps for big errors.
  if (Math.abs(best.off) > (best.precise ? 250 : 2000)) { clockOffset = Math.round(best.off); render(); }
}

async function connect() {
  let db = null;
  try { db = await window.claude.use('db'); } catch (_) { db = null; }
  if (!db) {
    cloud.status = 'local';
    S = loadLocal();
    render();
    return;
  }
  cloud.db = db;
  cloud.status = 'cloud';
  syncClock(db);
  try {
    const u = await window.claude.use('user');
    if (u && (await u.can('data.write')) === false) cloud.readOnly = true;
  } catch (_) { /* refused writes will decide */ }
  render();

  const slowTimer = setTimeout(() => { if (!cloud.ready.roster) { cloud.slow = true; render(); } }, 10000);
  const settled = () => { clearTimeout(slowTimer); if (cloud.slow) { cloud.slow = false; } };
  const failed = () => { clearTimeout(slowTimer); cloud.slow = true; render(); };

  db.doc('ledger/roster').onSnapshot(snap => {
    if (!snap.metadata.fromCache) { cloud.ready.roster = true; settled(); }
    if (snap.metadata.hasPendingWrites) return;
    const d = (snap.exists && snap.data()) || {};
    const body = {
      players: Array.isArray(d.players) ? clone(d.players) : [],
      leaders: Array.isArray(d.leaders) ? clone(d.leaders) : [],
    };
    const sig = JSON.stringify(body);
    if (sig === cloud.last.roster && S.players.length) { render(); return; }
    cloud.last.roster = sig;
    S.players = body.players; S.leaders = body.leaders;
    softRender();
  }, failed);

  db.collection('live').onSnapshot(qs => {
    if (!qs.metadata.fromCache) cloud.ready.live = true;
    const next = {};
    for (const d of qs.docs) {
      const key = 'live:' + d.id;
      if (cloud.dropped.has(key)) continue;
      const data = d.data() || {};
      cloud.at[d.id] = num(data.at);
      const mine = S.lives[d.id];
      // Keep our own copy while we have edits on the way; otherwise take the store's (merged) state.
      if (mine && (d.metadata?.hasPendingWrites || cloud.pending.has(key) || cloud.writing[key])) { next[d.id] = mine; continue; }
      const l = validLive(fromStore(data.live));
      if (!l) continue;
      next[d.id] = l;
      // Older records keep seats as a list, which a merge can't patch: the first write replaces them whole.
      cloud.base[key] = Array.isArray(data.live?.seats) ? null : toStore(l);
    }
    // Games this phone just started may not be in the store yet.
    for (const [id, obj] of Object.entries(S.lives)) if (!next[id] && cloud.fresh.has('live:' + id)) next[id] = obj;
    const hadMine = !!(myGame && S.lives[myGame]);
    S.lives = next;
    syncLive();
    if (hadMine && !S.live && qs.metadata.fromCache === false) { toast('That game was finished on another phone.'); setMyGame(null); keepAwake(false); }
    softRender();
  }, failed);

  db.collection('games').onSnapshot(qs => {
    S.games = qs.docs
      .map(d => ({ ...clone(d.data()), id: d.id }))
      .filter(g => Array.isArray(g.seats) && g.seats.length)
      .sort((a, b) => num(a.endedAt) - num(b.endedAt));
    softRender();
  }, failed);
}

// Roman numerals for round display (falls back to digits past 39).
function roman(n) {
  n = num(n); if (n < 1 || n > 39) return String(n);
  return 'X'.repeat(Math.floor(n / 10)) + ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX'][n % 10];
}

/* ---------- end-of-round checklist (Uprising: Combat → Makers → Recall → next round) ---------- */
function roundChecklist(L) {
  const next = num(L.round) + 1;
  const first = pName(L.seats[(next - 1) % L.seats.length].playerId);
  const steps = [
    ['I', 'Combat resolved', 'Rewards paid, troops in the conflict back to supply.'],
    ['II', 'Makers: +1 spice', 'On each maker space with no Agent: Imperial Basin, Hagga Basin, Deep Desert.'],
    ['III', 'Recall Agents', `Pass the First Player marker to ${first}.`],
    ['IV', `Round ${next}: reveal the next Conflict card`, 'Everyone draws 5 cards.'],
  ];
  return new Promise(resolve => {
    const m = document.getElementById('modal');
    m.innerHTML = `<div class="sheet checklist" role="dialog" aria-modal="true" aria-label="End of round ${esc(L.round)}">
      <div class="cl-head"><span class="cl-k">End of round</span><span class="cl-n">${esc(roman(L.round))}</span></div>
      <div class="steps">${steps.map(([ico, t, sub], k) => `
        <button class="step" data-step="${k}" aria-pressed="false"><span class="ico">${ico}</span><span><b>${esc(t)}</b><br><span class="small muted">${esc(sub)}</span></span><span class="tick">✓</span></button>`).join('')}
      </div>
      <button class="btn primary big" data-m="done">Done → Round ${next}</button>
      <div class="row"><button class="btn ghost grow" data-m="cancel">Not yet</button><button class="btn ghost grow" data-m="off">Done, stop showing this</button></div>
    </div>`;
    m.classList.add('show');
    m.querySelector('[data-m=done]').focus();
    const close = v => { m.classList.remove('show'); m.innerHTML = ''; m.onclick = null; resolve(v); };
    m.onclick = e => {
      const st = e.target.closest('.step');
      if (st) { const on = st.classList.toggle('on'); st.setAttribute('aria-pressed', on); buzz(10); return; }
      const b = e.target.closest('[data-m]');
      if (b) close(b.dataset.m === 'cancel' ? null : b.dataset.m);
      else if (e.target === m) close(null);
    };
  });
}

/* ---------- in-page dialogs (the artifact frame blocks confirm/prompt) ---------- */
function ask(msg, { ok = 'OK', danger = false, input = false, placeholder = '' } = {}) {
  return new Promise(resolve => {
    const m = document.getElementById('modal');
    m.innerHTML = `<div class="sheet" role="dialog" aria-modal="true">
      <p>${esc(msg)}</p>
      ${input ? `<input type="text" id="modal-in" placeholder="${esc(placeholder)}" autocomplete="off">` : ''}
      <div class="row"><button class="btn ghost grow" data-m="no">Cancel</button><button class="btn ${danger ? 'danger' : 'primary'} grow" data-m="yes">${esc(ok)}</button></div>
    </div>`;
    m.classList.add('show');
    const inp = m.querySelector('#modal-in');
    const done = yes => {
      m.classList.remove('show');
      const val = input ? (yes ? inp.value.trim() : '') : yes;
      m.innerHTML = '';
      m.onclick = null;
      resolve(val);
    };
    if (inp) { inp.focus(); inp.addEventListener('keydown', e => { if (e.key === 'Enter') done(true); if (e.key === 'Escape') done(false); }); }
    else m.querySelector('[data-m=yes]').focus();
    m.onclick = e => {
      const b = e.target.closest('[data-m]');
      if (b) done(b.dataset.m === 'yes');
      else if (e.target === m) done(false);
    };
  });
}

function perkDialog(title, cur, maxR) {
  return new Promise(resolve => {
    const m = document.getElementById('modal');
    let r = Math.min(Math.max(1, cur || 1), maxR);
    const draw = () => {
      m.innerHTML = `<div class="sheet perkdlg" role="dialog" aria-modal="true" aria-label="${esc(title)}">
        <p>${esc(title)}</p>
        <div class="small muted" style="text-align:center">Taken in round</div>
        <div class="stepper"><button class="btn" data-p="dn" ${r <= 1 ? 'disabled' : ''} aria-label="Earlier round">−</button><b>${roman(r)}</b><button class="btn" data-p="up" ${r >= maxR ? 'disabled' : ''} aria-label="Later round">+</button></div>
        <button class="btn primary big" data-p="ok">Save</button>
        <div class="row"><button class="btn danger grow" data-p="remove">Remove</button><button class="btn ghost grow" data-p="cancel">Cancel</button></div>
      </div>`;
    };
    draw(); m.classList.add('show');
    m.onclick = e => {
      const b = e.target.closest('[data-p]');
      if (!b && e.target !== m) return;
      const a = b ? b.dataset.p : 'cancel';
      if (a === 'up' || a === 'dn') { r = Math.min(maxR, Math.max(1, r + (a === 'up' ? 1 : -1))); draw(); return; }
      m.classList.remove('show'); m.innerHTML = ''; m.onclick = null;
      resolve(a === 'ok' ? r : a === 'remove' ? 'remove' : null);
    };
  });
}

function pickColorDialog(who, cur, others) {
  return new Promise(resolve => {
    const m = document.getElementById('modal');
    m.innerHTML = `<div class="sheet colorpick" role="dialog" aria-modal="true" aria-label="Choose a colour">
      <p>${esc(who)}'s colour</p>
      <div class="swatches">${SEAT_COLORS.map((c, k) => {
        const owner = others.find(x => x && x.color === k);
        return `<button class="swatch ${k === cur ? 'on' : ''}" data-k="${k}" style="--c:${c}"><span class="sw"></span><b>${COLOR_NAMES[k]}</b><small>${k === cur ? 'current' : owner ? 'swap with ' + esc(pName(owner.playerId)) : 'free'}</small></button>`;
      }).join('')}</div>
      <button class="btn ghost" data-k="">Cancel</button>
    </div>`;
    m.classList.add('show');
    m.onclick = e => {
      const b = e.target.closest('[data-k]');
      if (!b && e.target !== m) return;
      m.classList.remove('show'); m.innerHTML = ''; m.onclick = null;
      resolve(b && b.dataset.k !== '' ? +b.dataset.k : null);
    };
  });
}

const player = id => S.players.find(p => p.id === id);
const leader = id => S.leaders.find(l => l.id === id);
const pName = id => player(id)?.name ?? '—';
const lName = id => { const l = leader(id); return l ? (l.nick || l.name) : '—'; };
const lFull = id => { const l = leader(id); return l ? (l.nick ? `${l.nick} · ${l.name}` : l.name) : '—'; };

/* ---------- helpers ---------- */
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = n => String(n).padStart(2, '0');
function clock(ms) {
  const t = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}
function dur(ms) {
  const m = Math.round(ms / 60000);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h ${pad(m % 60)}m`;
}
const dateStr = ts => new Date(ts).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
const trophies = n => n > 0 ? '✦'.repeat(Math.min(n, 12)) + (n > 12 ? ` ×${n}` : '') : '';
const pct = (a, b) => b ? Math.round((a / b) * 100) + '%' : '—';
const num = v => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : 0; };

let toastTimer;
function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}
function buzz(ms = 15) { if (navigator.vibrate) navigator.vibrate(ms); }

/* ---------- timers ----------
   A timer is {acc, since}: acc = banked ms, since = start timestamp while running.
   Timestamps (not ticks) so it survives screen lock, app switch, or reload. */
const tRead = t => t.acc + (t.since ? now() - t.since : 0);
const tStop = t => { if (t.since) { t.acc += now() - t.since; t.since = null; } };
const tStart = t => { if (!t.since) t.since = now(); };

function liveRunning() { return !!S.live?.clock.since; }

// Whichever clock is ticking besides the game clock: the active player's, or table time
// (combat, discussion, rules lookups) when nobody holds the turn.
// First-player marker: seat 1 in round 1, then one seat clockwise each round.
function firstSeat(L) { return (Math.max(1, num(L.round)) - 1) % L.seats.length; }
const FP_IMG = 'icons/first-player.webp';
const fpBadge = (cls) => `<img class="${cls}" src="${FP_IMG}" alt="First player" title="First player">`;

// Rotate seats so seat k comes first, keeping clockwise order (and colours).
function rotateSeats(seats, k) {
  seats.forEach((x, i) => { if (!Number.isInteger(x.color)) x.color = colorIdx(x, i); });
  return [...seats.slice(k), ...seats.slice(0, k)];
}
const ORD = ['1st', '2nd', '3rd', '4th'];

function curTimer(L) {
  if (!L.table) L.table = { acc: 0, since: null };
  return L.active != null ? L.seats[L.active].turn : L.table;
}

// Turn history for Undo: each switch remembers who had the clock before, so the
// time spent since can be handed back and the extra turn removed.
function pushHist(L, rec) {
  L.hist = [...(Array.isArray(L.hist) ? L.hist : []), rec].slice(-15);
}

function setActive(i) {
  const L = S.live;
  if (L.active === i) return;
  tStop(curTimer(L));
  pushHist(L, { f: L.active ?? null, t: i, fa: L.seats[i].turn.acc, inc: 1, la: L.lastActive ?? null, ts: L.turnStartAcc ?? null });
  L.active = i;
  L.seats[i].turns++;
  L.seats[i].rturns = rTurns(L.seats[i]) + 1;
  L.turnStartAcc = tRead(L.seats[i].turn);
  if (liveRunning()) tStart(curTimer(L));
}

// Turns taken this round (games started before this was tracked fall back to the total).
const rTurns = s => Number.isInteger(s.rturns) ? s.rturns : num(s.turns);
const ordinal = n => n + (n % 10 === 1 && n % 100 !== 11 ? 'st' : n % 10 === 2 && n % 100 !== 12 ? 'nd' : n % 10 === 3 && n % 100 !== 13 ? 'rd' : 'th');

function setTableTime() {
  const L = S.live;
  if (L.active == null) return;
  tStop(curTimer(L));
  pushHist(L, { f: L.active, t: null, fa: L.table.acc, inc: 0, la: L.lastActive ?? null, ts: L.turnStartAcc ?? null });
  L.lastActive = L.active;
  L.active = null;
  if (liveRunning()) tStart(curTimer(L));
}

/* ---------- wake lock (keep screen on during a game, like Lotus) ---------- */
let wakeLock = null;
async function keepAwake(on) {
  try {
    if (on && !wakeLock && 'wakeLock' in navigator && document.visibilityState === 'visible') {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } else if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch (_) { /* not supported / denied: no big deal */ }
}
document.addEventListener('visibilitychange', () => keepAwake(liveRunning()));

/* ---------- views ---------- */
const view = () => document.getElementById('view');

// Table view (landscape quadrants). 'auto' follows the phone's orientation; the buttons force it on or off
// until the phone is rotated again.
let quadPref = 'auto', hubOpen = false;
const lsGet = k => { try { return localStorage.getItem(k); } catch (_) { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (_) { /* ignore */ } };
let faceFlip = lsGet('arrakis-ledger.flip') !== '0';
const landscapeMQ = window.matchMedia('(orientation: landscape) and (max-height: 600px)');
const useQuad = () => quadPref === 'on' || (quadPref === 'auto' && (landscapeMQ.matches || (autoFlat && flat && !!S.live)));
landscapeMQ.addEventListener?.('change', () => { quadPref = 'auto'; hubOpen = false; render(); });
// Phone upright, lying flat in the middle of the table (Lotus-style): players
// sit along the two long sides, so each quadrant turns to face its side.
const portraitMQ = window.matchMedia('(orientation: portrait)');
portraitMQ.addEventListener?.('change', () => { if (useQuad()) render(); });

// Lay the phone flat on the table and table view opens; pick it up and it closes.
// Uses the tilt sensor; does nothing where the browser doesn't share it.
let autoFlat = lsGet('arrakis-ledger.autoflat') !== '0';
let flat = false, tiltSeen = false, flatTimer = null;
function onTilt(e) {
  if (e.beta == null || e.gamma == null) return;
  tiltSeen = true;
  const b = Math.abs(e.beta), g = Math.abs(e.gamma);
  const want = flat ? !(b > 35 || g > 35) : (b < 12 && g < 12); // hysteresis
  if (want === flat) { clearTimeout(flatTimer); flatTimer = null; return; }
  if (flatTimer) return;
  flatTimer = setTimeout(() => {           // must hold the new position ~0.8 s
    flatTimer = null;
    flat = want;
    if (quadPref === 'off') quadPref = 'auto'; // a manual exit lasts until the phone moves
    if (!flat) hubOpen = false;
    if (S.live && autoFlat && quadPref === 'auto') render();
  }, 800);
}
window.addEventListener('deviceorientation', onTilt);
// iPhones only share the sensor after a tap asks for it.
let tiltAsked = false;
function askTilt() {
  if (tiltAsked || !autoFlat) return;
  tiltAsked = true;
  try {
    const req = window.DeviceOrientationEvent?.requestPermission;
    if (typeof req === 'function') req.call(DeviceOrientationEvent).catch(() => {});
  } catch (_) { /* not available here */ }
}

function render() {
  document.querySelectorAll('.tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
  const inTable = tab === 'play' && S.live && !S.live.ending;
  const quad = !!inTable && useQuad();
  document.body.classList.toggle('live', !!inTable);
  document.body.classList.toggle('quadmode', quad);
  view().innerHTML = (quad ? '' : banner()) + (
    tab === 'play' ? (S.live ? (S.live.ending ? endView() : quad ? quadView() : liveView()) : lobbyView())
    : tab === 'stats' ? statsView()
    : tab === 'history' ? historyView()
    : rosterView());
  tick();
}

function banner() {
  if (cloud.status === 'connecting') return `<div class="banner">Connecting to the ledger…</div>`;
  if (cloud.status === 'cloud' && cloud.slow) return `<div class="banner warn">Can't reach the shared ledger right now. What you see may be out of date.</div>`;
  if (cloud.status === 'cloud' && cloud.readOnly) return `<div class="banner">View only: you can watch games and browse stats. To record games, sign in and ask the owner to invite your email as an <b>Editor</b>.</div>`;
  if (RT && cloud.status === 'local') return `<div class="banner warn">Not connected to the shared ledger. Anything recorded stays in this browser only.</div>`;
  return '';
}

/* ----- lobby: games in progress + set up a new one ----- */
const busyPlayers = () => {
  const busy = new Map();
  Object.values(S.lives).forEach((L, k) => L.seats.forEach(x => busy.set(x.playerId, k + 1)));
  return busy;
};
const liveIds = () => Object.keys(S.lives).sort((a, b) => num(S.lives[a].startedAt) - num(S.lives[b].startedAt));

function lobbyView() {
  const ids = liveIds();
  if (!ids.length) return setupView();
  return `
  <h2>Games in progress</h2>
  ${ids.map((id, k) => {
    const L = S.lives[id];
    const idle = cloud.at[id] ? now() - cloud.at[id] : 0;
    return `
    <div class="card gcard">
      <div class="row">
        <b class="grow">Table ${k + 1}</b>
        <span class="small muted">${L.ending ? 'Finishing up · ' : L.manual ? 'Logging · ' : `R${num(L.round)} · `}<span id="gclock-${esc(id)}">${clock(tRead(L.clock))}</span>${L.clock?.since ? '' : ' '}</span>
      </div>
      <div class="gplayers">${L.seats.map((x, i) => `<span class="gp ${L.active === i ? 'on' : ''}" style="--c:${seatColor(x, i)}">${esc(pName(x.playerId))}</span>`).join('')}</div>
      ${idle > 864e5 ? `<div class="small warnline">No activity for ${Math.floor(idle / 36e5)}h. Probably abandoned.</div>` : ''}
      <div class="row">
        <button class="btn primary grow" data-act="joinGame" data-id="${esc(id)}">${cloud.readOnly ? 'Watch' : 'Open'}</button>
        <button class="btn ghost" data-act="discardGame" data-id="${esc(id)}">Discard</button>
      </div>
    </div>`;
  }).join('')}
  <h2>Start another table</h2>
  ${setupView()}`;
}

/* ----- setup ----- */
function ensureSetup() {
  if (!S.setup) S.setup = { seats: [], vpTarget: 10, nudge: 90 };
  if (S.setup.nudge === undefined) S.setup.nudge = 90;
  if (S.setup.roundCheck === undefined) S.setup.roundCheck = true;
  S.setup.seats.forEach((x, k) => { if (!Number.isInteger(x.color)) x.color = colorIdx(x, k); });
  return S.setup;
}

function setupView() {
  const st = ensureSetup();
  const chosen = new Set(st.seats.map(s => s.playerId));
  const busy = busyPlayers();
  const usedLeaders = new Set(st.seats.map(s => s.leaderId).filter(Boolean));
  const leaderOpts = cur => `<option value="">Pick leader…</option>` + S.leaders
    .slice().sort((a, b) => lName(a.id).localeCompare(lName(b.id)))
    .map(l => `<option value="${esc(l.id)}" ${l.id === cur ? 'selected' : ''} ${usedLeaders.has(l.id) && l.id !== cur ? 'disabled' : ''}>${esc(lFull(l.id))}</option>`).join('');

  const ready = st.seats.length >= 1 && st.seats.every(s => s.leaderId);
  return `
  <h2>Who's playing?</h2>
  <div class="chips">
    ${S.players.map(p => {
      const t = busy.get(p.id);
      return `<button class="chip ${chosen.has(p.id) ? 'on' : ''} ${t && !chosen.has(p.id) ? 'busy' : ''}" data-act="togglePlayer" data-id="${esc(p.id)}">${esc(p.name)}${t && !chosen.has(p.id) ? ` <small>· table ${t}</small>` : ''}</button>`;
    }).join('')}
    <button class="chip" data-act="addPlayerQuick">＋ New</button>
  </div>

  ${st.seats.length ? `
  <h2>Turn order &amp; leaders <span class="small muted">(tap the token to pick the first player · drag ☰ to reorder · tap ● for colour)</span></h2>
  <div class="card">
    <div id="seatlist">
    ${st.seats.map((s, i) => `
      <div class="seat-setup" style="--c:${seatColor(s, i)}" data-i="${i}">
        <button class="handle" data-drag aria-label="Drag to reorder">☰</button>
        <button class="dot" data-act="pickColor" data-i="${i}" aria-label="Colour: ${COLOR_NAMES[colorIdx(s, i)]}. Tap to change" title="${COLOR_NAMES[colorIdx(s, i)]}"></button>
        <div class="row">
          <b style="min-width:64px">${esc(pName(s.playerId))}</b>
          <select class="grow" data-change="seatLeader" data-i="${i}">${leaderOpts(s.leaderId)}</select>
        </div>
        <button class="fpbtn ${i === 0 ? 'on' : ''}" data-act="makeFirst" data-i="${i}" aria-label="${i === 0 ? 'First player' : `Make ${esc(pName(s.playerId))} first player`}" title="${i === 0 ? 'First player' : 'Make first player'}">
          <img src="${FP_IMG}" alt=""><span>${ORD[i] || ''}</span>
        </button>
      </div>`).join('')}
    </div>
    <div class="row" style="margin-top:12px">
      <button class="btn ghost" data-act="randLeaders">Random leaders</button>
      <button class="btn ghost" data-act="shuffleSeats">Shuffle seats</button>
    </div>
  </div>
  <div class="row card">
    <span class="grow">Thumper<br><span class="small muted">Calls the worm (red flash and beep) when one player holds the turn this long</span></span>
    <button class="btn ghost" data-act="testThumper" aria-label="Hear the thumper">Hear</button>
    <button class="btn" data-act="nudgeCycle">${nudgeLabel(st.nudge)}</button>
  </div>
  <div class="row card">
    <span class="grow">End-of-round checklist<br><span class="small muted">Makers spice, recall, first player: shown on New round</span></span>
    <button class="btn" data-act="roundCheckToggle">${st.roundCheck !== false ? 'On' : 'Off'}</button>
  </div>
  <button class="btn primary big" data-act="start" ${ready ? '' : 'disabled'}>Start game </button>
  <p class="small muted" style="text-align:center">${ready ? '' : 'Every seat needs a leader.'}</p>
  <button class="btn ghost big" data-act="manual" ${ready ? '' : 'disabled'}>Log a finished game (no timer)</button>
  ` : `<div class="empty">Tap the players at the table to begin.</div>`}`;
}

/* ----- live table ----- */
function liveView() {
  const L = S.live;
  return `
  <div class="clockbar">
    <div class="round">
      <span class="lbl">Round</span>
      <div class="ctl"><button class="mini" data-act="round-" aria-label="Undo a round (correction)" title="Correct the round number">−</button><b class="rnum">${roman(L.round)}</b><button class="mini" data-act="newRound" aria-label="New round">+</button></div>
    </div>
    <div class="drum"><div class="clock ${liveRunning() ? '' : 'paused'}" id="clock">0:00</div></div>
    <div class="pausebox"><button class="btn ${liveRunning() ? '' : 'primary'}" data-act="pause">${liveRunning() ? 'Pause' : '▶ Resume'}</button></div>
  </div>
  <div class="seats n${L.seats.length} ${L.active == null ? 'parley' : ''}">
    ${L.seats.map((s, i) => `
    <div class="seat ${L.active === i ? 'active' : ''} ${firstSeat(L) === i ? 'first' : ''}" style="--c:${seatColor(s, i)}" data-act="setActive" data-i="${i}" data-seat="${i}">
      ${firstSeat(L) === i ? fpBadge('fp') : ''}
      <div class="idrow">
        ${leaderImg(s.leaderId) ? `<img class="limg ava" src="${esc(leaderImg(s.leaderId))}" alt="">` : `<span class="ava none"></span>`}
        <div class="idtxt"><div class="who">${esc(pName(s.playerId))}</div><div class="ldr">${esc(lName(s.leaderId))}</div></div>
      </div>
      <div class="tbig"><span id="turn-${i}">0:00</span></div>
      <div class="nbar"><i id="nb-${i}"></i></div>
      <div class="vpl">${L.active === i ? `<span class="turnflag">Their turn</span> · ${ordinal(rTurns(s))} this round` : `${rTurns(s)} turn${rTurns(s) === 1 ? '' : 's'} this round`}</div>
      ${perkChips(s, i)}
    </div>`).join('')}
  </div>
  <div class="nudge-bar" id="nudge" hidden>
    <div class="grow"><b id="nudge-msg"></b><div class="small">The thumper is calling. Forgot to pass the turn?</div></div>
    <button class="btn primary" data-act="next">Next ▶</button>
    <button class="btn ghost" data-act="snooze">Still thinking</button>
  </div>
  <div class="livebar">
    <button class="btn primary" data-act="next">Next turn ▶</button>
    <button class="btn table ${L.active == null ? 'on' : ''}" data-act="tableTime"><span>Parley</span><span class="tt" id="table-time">0:00</span></button>
    <button class="btn danger" data-act="end">End</button>
  </div>
  <div class="livebar2">
    <button class="btn ghost" data-act="undoTurn" ${(S.live.hist || []).length ? '' : 'disabled'} aria-label="Undo the last turn change">↶ Undo</button>
    <button class="btn ghost" data-act="quadOn">Table view</button>
    <button class="btn ghost moretoggle ${moreOpen ? 'on' : ''}" data-act="moreToggle" aria-expanded="${moreOpen}">${moreOpen ? 'Less ▴' : 'More ▾'}</button>
  </div>
  ${!moreOpen ? '' : `<div class="morebody">
  <button class="btn ghost newround" data-act="leaveGame">⇄ All games${liveIds().length > 1 ? ` (${liveIds().length} in progress)` : ''}</button>
  <button class="btn ghost newround" data-act="newRound">↻ New round ${L.round + 1} · ${esc(pName(L.seats[num(L.round) % L.seats.length].playerId))} goes first</button>
  <div class="row" style="justify-content:center;margin-top:8px">
    <button class="btn ghost small" data-act="nudgeCycle">Thumper: ${nudgeLabel(L.nudge)}</button>
    <button class="btn ghost small" data-act="testThumper">Hear the thumper</button>
    <button class="btn ghost small" data-act="roundCheckToggle">Checklist: ${L.roundCheck !== false ? 'On' : 'Off'}</button>
    <button class="btn ghost small" data-act="autoFlatToggle">Lay flat → table view: ${autoFlat ? 'On' : 'Off'}</button>
  </div>
  <p class="small muted" style="text-align:center">${L.active == null
    ? 'Parley: the game clock runs but no player is charged. Tap a card or Next turn to resume turns.'
    : 'Tap a card to give that player the turn. Use Parley for combat, discussion or the end of a round.'}</p>
  </div>`}`;
}

function perkChips(s, i) {
  return `<div class="perks">${PERKS.map(([k, ico, , short]) => {
    const r = perkVal(s[k]);
    return `<button class="perk ${r !== null ? 'on' : ''}" data-act="perk" data-k="${k}" data-i="${i}" aria-pressed="${r !== null}">${short}${r !== null ? ` <small>${roman(r)}</small>` : ''}</button>`;
  }).join('')}</div>`;
}

/* ----- table view: one quadrant per player, like a life-counter app ----- */
function quadOrder(n) {
  // Seat 1 bottom-left, then clockwise: up the left, across the top, back along the bottom.
  if (n <= 1) return { top: [], bottom: [0] };
  const b = Math.floor(n / 2), t = n - b;
  const top = Array.from({ length: t }, (_, k) => k + 1);
  const bottom = [0, ...Array.from({ length: b - 1 }, (_, k) => n - 1 - k)];
  return { top, bottom };
}

function quadCard(i) {
  const L = S.live, s = L.seats[i], img = leaderImg(s.leaderId);
  return `
  <div class="qcard ${L.active === i ? 'active' : ''}" style="--c:${seatColor(s, i)}" data-act="setActive" data-i="${i}" data-seat="${i}">
    ${img ? `<img class="limg qimg" src="${esc(img)}" alt="">` : ''}
    <div class="qshade"></div>
    <div class="qinner">
      <div class="qhead">
        <div><div class="who">${esc(pName(s.playerId))}</div><div class="ldr">${esc(lName(s.leaderId))}</div></div>
        <div class="qturn">${firstSeat(L) === i ? fpBadge('qfp') : ''}<span>${rTurns(s)} turn${rTurns(s) === 1 ? '' : 's'} this round</span></div>
      </div>
      <div class="qtime">
        <span id="turn-${i}">0:00</span>
        <div class="qflag">${L.active === i ? 'Their turn' : ''}</div>
      </div>
      ${perkChips(s, i)}
    </div>
  </div>`;
}

function quadView() {
  const L = S.live, n = L.seats.length, { top, bottom } = quadOrder(n);
  // Upright phone with 3-4 players: two columns, seat 1 bottom-left, then
  // clockwise (up the left side, down the right side).
  const side = portraitMQ.matches && n >= 3;
  const left = [1, 0], right = n === 4 ? [2, 3] : [2]; // 3 players: bottom-right stays empty so the hub never covers a timer
  const cards = side
    ? `<div class="qcol qleft" style="--n:2">${left.map(quadCard).join('')}</div>
       <div class="qcol qright" style="--n:2">${right.map(quadCard).join('')}${n === 3 ? '<div class="qempty"></div>' : ''}</div>`
    : `${top.length ? `<div class="qrow qtop" style="--n:${top.length}">${top.map(quadCard).join('')}</div>` : ''}
    <div class="qrow qbottom" style="--n:${bottom.length}">${bottom.map(quadCard).join('')}</div>`;
  return `
  <div class="quad ${side ? 'side' : ''} ${faceFlip ? 'flip' : ''} ${L.active == null ? 'parley' : ''}">
    ${cards}
    <div class="hub ${hubOpen ? 'open' : ''}">
      <div class="hubmain">
        <span class="hround">R${L.round}</span>
        <span class="clock ${liveRunning() ? '' : 'paused'}" id="clock">0:00</span>
        <button class="hbtn primary" data-act="next" aria-label="Next turn">▶</button>
        <button class="hbtn ${L.active == null ? 'on' : ''}" data-act="tableTime" aria-label="Parley"><svg class="star" viewBox="0 0 20 20" aria-hidden="true"><path d="M10 1 C10.6 6.5 13.5 9.4 19 10 C13.5 10.6 10.6 13.5 10 19 C9.4 13.5 6.5 10.6 1 10 C6.5 9.4 9.4 6.5 10 1 Z"/></svg></button>
        <button class="hbtn" data-act="hubMenu" aria-label="Menu">☰</button>
      </div>
      ${hubOpen ? `
      <div class="hubmenu">
        <button class="btn" data-act="undoTurn">↶ Undo turn</button>
        <button class="btn" data-act="pause">${liveRunning() ? 'Pause' : '▶ Resume'}</button>
        <button class="btn" data-act="newRound">↻ New round ${L.round + 1}</button>
        <button class="btn" data-act="nudgeCycle">Thumper ${nudgeLabel(L.nudge)}</button>
        <button class="btn" data-act="roundCheckToggle">Checklist ${L.roundCheck !== false ? 'on' : 'off'}</button>
        <button class="btn" data-act="autoFlatToggle">Auto when flat: ${autoFlat ? 'on' : 'off'}</button>
        <button class="btn" data-act="flip">⟲ ${faceFlip ? 'Facing players' : 'All upright'}</button>
        <button class="btn" data-act="quadOff">Exit table view</button>
        <button class="btn" data-act="leaveGame">⇄ All games</button>
        <button class="btn danger" data-act="end">End game</button>
      </div>` : ''}
    </div>
    <div class="nudge-bar" id="nudge" hidden>
      <div class="grow"><b id="nudge-msg"></b></div>
      <button class="btn primary" data-act="next">Next ▶</button>
      <button class="btn ghost" data-act="snooze">Still thinking</button>
    </div>
  </div>`;
}

/* ----- end of game ----- */
function rankSeats(seats) {
  // Tiebreakers: VP, then spice, solari, water.
  return seats.map((s, i) => ({ s, i })).sort((a, b) => {
    for (const [f] of STAT_FIELDS) { const d = num(b.s[f]) - num(a.s[f]); if (d) return d; }
    return 0;
  });
}

function endView() {
  const L = S.live;
  const ranked = rankSeats(L.seats);
  const auto = ranked[0].i;
  const winner = L.winnerOverride ?? auto;
  return `
  <h2>Final tally</h2>
  <div class="card scroll-x">
    <table class="score-table">
      <tr><th>Player</th>${STAT_FIELDS.map(([, l]) => `<th>${l}</th>`).join('')}</tr>
      ${L.seats.map((s, i) => `
      <tr style="--c:${seatColor(s, i)}">
        <td><div class="pname">${esc(pName(s.playerId))}</div><div class="small muted">${esc(lName(s.leaderId))}</div></td>
        ${STAT_FIELDS.map(([f]) => `<td><input type="number" inputmode="numeric" min="0" value="${num(s[f])}" data-field="${f}" data-i="${i}"></td>`).join('')}
      </tr>`).join('')}
    </table>
    <p class="small muted">Ties are broken by spice → solari → water.</p>
  </div>

  <div class="card">
    <div class="row">
      <span class="grow">Winner</span>
      <select data-change="winner">
        ${L.seats.map((s, i) => `<option value="${i}" ${i === winner ? 'selected' : ''}>${esc(pName(s.playerId))}${i === auto ? ' (by score)' : ''}</option>`).join('')}
      </select>
    </div>
    <div class="row" style="margin-top:10px">
      <span class="grow">Game ended in round</span>
      <input type="number" inputmode="numeric" min="0" style="width:90px" value="${esc(L.round)}" data-field="round">
    </div>
    ${L.manual ? `
    <div class="row" style="margin-top:10px">
      <span class="grow">Game length (minutes)</span>
      <input type="number" inputmode="numeric" min="0" style="width:90px" value="${esc(L.manualMinutes ?? '')}" data-field="manualMinutes">
    </div>` : `
    <p class="muted small" style="margin:10px 0 0">Game clock ${clock(tRead(L.clock))}</p>`}
  </div>

  <div class="card">
    <div class="small muted" style="margin-bottom:8px">Who got the Swordmaster and a High Council seat? (tap to toggle; the round is saved)</div>
    ${L.seats.map((s, i) => `
    <div class="row perkrow" style="--c:${seatColor(s, i)}"><span class="pname grow">${esc(pName(s.playerId))}</span>${perkChips(s, i)}</div>`).join('')}
  </div>

  <div class="card">
    <label class="small muted">Notes (trash talk, house rules, who kingmade whom)</label>
    <textarea data-field="notes">${esc(L.notes || '')}</textarea>
  </div>

  <button class="btn primary big" data-act="saveGame">Save game </button>
  <div class="row" style="margin-top:10px">
    ${L.manual ? '' : '<button class="btn ghost grow" data-act="backToTable">← Back to table</button>'}
    <button class="btn ghost grow" data-act="leaveGame">⇄ All games</button>
    <button class="btn ghost grow" data-act="discard">Discard</button>
  </div>`;
}

/* ----- stats ----- */
function computeStats() {
  const P = new Map(S.players.map(p => [p.id, { p, wins: 0, games: 0, vp: 0, turnMs: 0, turns: 0 }]));
  const Ld = new Map(S.leaders.map(l => [l.id, { l, wins: 0, games: 0, vp: 0 }]));
  let totalMs = 0, longest = null, closest = null, blowout = null;

  for (const g of S.games) {
    totalMs += g.durationMs;
    if (!longest || g.durationMs > longest.durationMs) longest = g;
    const sorted = g.seats.map(s => num(s.vp)).sort((a, b) => b - a);
    const margin = sorted.length > 1 ? sorted[0] - sorted[1] : null;
    if (margin != null) {
      if (!closest || margin < closest.m) closest = { g, m: margin };
      if (!blowout || margin > blowout.m) blowout = { g, m: margin };
    }
    g.seats.forEach((s, i) => {
      const won = i === g.winner;
      const ps = P.get(s.playerId), ls = Ld.get(s.leaderId);
      if (ps) { ps.games++; ps.vp += num(s.vp); ps.turnMs += s.turnMs || 0; ps.turns += s.turns || 0; if (won) ps.wins++; }
      if (ls) { ls.games++; ls.vp += num(s.vp); if (won) ls.wins++; }
    });
  }
  return { P: [...P.values()], L: [...Ld.values()], totalMs, longest, closest, blowout };
}

function perkStats() {
  // Only games logged since perks were tracked (their seats carry the sm/hc keys).
  const games = S.games.filter(g => g.seats.some(x => 'sm' in x || 'hc' in x));
  if (!games.length) return '';
  const rows = PERKS.map(([k, ico, name]) => {
    let got = 0, gotWin = 0, not = 0, notWin = 0, rounds = 0, timed = 0;
    for (const g of games) g.seats.forEach((x, i) => {
      const r = perkVal(x[k]), won = i === g.winner;
      if (r !== null) {
        got++; if (won) gotWin++;
        // The round it was taken only counts from live games saved since this
        // was tracked: hand-logged and older games mostly recorded the final round.
        if (g.perkRoundsTracked) { timed++; rounds += r; }
      } else { not++; if (won) notWin++; }
    });
    return `<tr><td class="nm">${ico} ${name}</td><td>${got}</td><td>${pct(gotWin, got)}</td><td>${pct(notWin, not)}</td><td>${timed ? (rounds / timed).toFixed(1) : '—'}</td></tr>`;
  }).join('');
  return `
  <h2>Swordmaster &amp; High Council <span class="small muted">(${games.length} game${games.length === 1 ? '' : 's'})</span></h2>
  <div class="card scroll-x">
    <table class="board">
      <tr><th>Perk</th><th>Taken</th><th>Win% with</th><th>Win% w/o</th><th>Avg rd</th></tr>
      ${rows}
    </table>
    <p class="small muted" style="margin:8px 0 0">Avg rd counts only games played with the timer from now on${(() => { const t = games.filter(g => g.perkRoundsTracked).length; return t ? ` (${t} so far)` : ' (none yet)'; })()}.</p>
  </div>`;
}

function orderStats() {
  // Only games saved with a known first player (from now on, or fixed in Edit).
  const games = S.games.filter(g => g.orderTracked && g.seats.length > 1);
  if (!games.length) return `
  <h2>Turn order</h2>
  <div class="card small muted">Win rate by turn order (first player, 2nd, 3rd, 4th) starts with your next saved game.</div>`;
  const maxN = Math.max(...games.map(g => g.seats.length));
  const rows = Array.from({ length: maxN }, (_, k) => {
    let plays = 0, wins = 0, vp = 0, fair = 0;
    for (const g of games) if (g.seats.length > k) {
      plays++; vp += num(g.seats[k].vp); fair += 1 / g.seats.length;
      if (num(g.winner) === k) wins++;
    }
    const ico = k === 0 ? `<img class="hfp" src="${FP_IMG}" alt="">` : '';
    return `<tr><td class="nm">${ico}${ORD[k]}${k === 0 ? ' <span class="small muted">first player</span>' : ''}</td><td>${plays}</td><td>${wins}</td><td>${pct(wins, plays)}</td><td class="muted">${pct(fair, plays)}</td><td>${plays ? (vp / plays).toFixed(1) : '—'}</td></tr>`;
  }).join('');
  return `
  <h2>Turn order <span class="small muted">(${games.length} game${games.length === 1 ? '' : 's'})</span></h2>
  <div class="card scroll-x">
    <table class="board">
      <tr><th>Went</th><th>Games</th><th>Wins</th><th>Win%</th><th>Fair share</th><th>Avg VP</th></tr>
      ${rows}
    </table>
    <p class="small muted" style="margin:8px 0 0">Fair share is the win rate you'd expect if turn order didn't matter (25% at 4 players, 33% at 3).</p>
  </div>`;
}

function statsView() {
  const st = computeStats();
  const n = S.games.length;
  // Only games where the round was really tracked (saved after the round checklist
  // existed, or fixed by hand in Edit). Older games often forgot to advance it.
  const rs = S.games.filter(g => g.roundsTracked && num(g.rounds) > 0);
  const players = st.P.map(x => ({ ...x, total: x.wins + (x.p.legacyWins || 0) }))
    .sort((a, b) => b.total - a.total || b.wins - a.wins || a.p.name.localeCompare(b.p.name));
  const leaders = st.L.map(x => ({ ...x, total: x.wins + (x.l.legacyWins || 0) }))
    .filter(x => x.total || x.games)
    .sort((a, b) => b.total - a.total || b.games - a.games);
  const maxP = Math.max(1, ...players.map(x => x.total));
  const maxL = Math.max(1, ...leaders.map(x => x.total));

  const timed = st.P.filter(x => x.turns >= 5);
  const slow = timed.sort((a, b) => b.turnMs / b.turns - a.turnMs / a.turns)[0];
  const fast = timed[timed.length - 1];
  const picked = st.L.slice().sort((a, b) => b.games - a.games)[0];
  const facts = [];
  if (n >= 2 && st.blowout && st.blowout.m > 0) facts.push(['✦', `Biggest stomp: <b>${esc(pName(st.blowout.g.seats[st.blowout.g.winner]?.playerId))}</b> won by ${st.blowout.m} VP on ${dateStr(st.blowout.g.endedAt)}`]);
  if (n >= 2 && st.closest && st.closest.g !== st.blowout?.g) facts.push(['✦', `Closest finish: ${st.closest.m === 0 ? 'a dead tie on VP, settled by tiebreakers' : `${st.closest.m} VP`} (${dateStr(st.closest.g.endedAt)})`]);
  if (n >= 2 && st.longest) facts.push(['✦', `Longest game: <b>${dur(st.longest.durationMs)}</b> on ${dateStr(st.longest.endedAt)}`]);
  if (slow && fast && slow !== fast) facts.push(['✦', `Slowest thinker: <b>${esc(slow.p.name)}</b> at ${clock(slow.turnMs / slow.turns)} per turn. Fastest: <b>${esc(fast.p.name)}</b> at ${clock(fast.turnMs / fast.turns)}`]);
  if (picked && picked.games) facts.push(['✦', `Most picked leader: <b>${esc(lName(picked.l.id))}</b> (${picked.games} game${picked.games === 1 ? '' : 's'})`]);

  return `
  <div class="kpis">
    <div class="kpi"><div class="v">${n}</div><div class="l">Games logged</div></div>
    <div class="kpi"><div class="v">${dur(st.totalMs)}</div><div class="l">Time on Arrakis</div></div>
    <div class="kpi"><div class="v">${n ? dur(st.totalMs / n) : '—'}</div><div class="l">Avg game</div></div>
    <div class="kpi"><div class="v">${players.reduce((a, x) => a + x.total, 0)}</div><div class="l">Wins all-time</div></div>
    <div class="kpi"><div class="v">${rs.length ? (rs.reduce((a, g) => a + num(g.rounds), 0) / rs.length).toFixed(1) : '—'}</div><div class="l">Avg final round${rs.length ? ` · ${rs.length} game${rs.length === 1 ? '' : 's'}` : ' · from next game'}</div></div>
    <div class="kpi"><div class="v">${rs.length ? clock(rs.reduce((a, g) => a + g.durationMs, 0) / rs.reduce((a, g) => a + num(g.rounds), 0)) : '—'}</div><div class="l">Avg round length</div></div>
  </div>
  ${perkStats()}
  ${orderStats()}

  <h2>Players</h2>
  <div class="card scroll-x">
    <table class="board">
      <tr><th></th><th>Player</th><th>Wins</th><th>Played</th><th>Win %</th><th>Avg VP</th></tr>
      ${players.map((x, i) => `
      <tr>
        <td class="rank">${i + 1}</td>
        <td><span class="nm">${esc(x.p.name)}</span><span class="trophies">${trophies(x.total)}</span><div class="bar-in" style="width:${(x.total / maxP) * 100}%"></div></td>
        <td><b>${x.total}</b></td>
        <td>${x.games || '—'}</td>
        <td>${pct(x.wins, x.games)}</td>
        <td>${x.games ? (x.vp / x.games).toFixed(1) : '—'}</td>
      </tr>`).join('')}
    </table>
    <p class="small muted">Wins include legacy wins from before the app. Played / Win % / Avg VP only count logged games.</p>
  </div>

  <h2>Leaders</h2>
  <div class="card scroll-x">
    <table class="board">
      <tr><th></th><th>Leader</th><th>Wins</th><th>Picked</th><th>Win %</th></tr>
      ${leaders.map((x, i) => `
      <tr>
        <td class="rank">${i + 1}</td>
        <td><span class="nm">${esc(lName(x.l.id))}</span>${x.l.nick ? `<div class="small muted">${esc(x.l.name)}</div>` : ''}<div class="bar-in" style="width:${(x.total / maxL) * 100}%"></div></td>
        <td><b>${x.total}</b></td>
        <td>${x.games || '—'}</td>
        <td>${pct(x.wins, x.games)}</td>
      </tr>`).join('') || '<tr><td colspan="5" class="muted">No leader wins yet.</td></tr>'}
    </table>
  </div>

  ${facts.length ? `<h2>Hall of fame &amp; shame</h2><div class="facts">${facts.map(([e, t]) => `<div class="fact"><span class="e">${e}</span><span>${t}</span></div>`).join('')}</div>` : ''}`;
}

/* ----- history ----- */
let editing = null; // working copy of a saved game being edited (this device only until saved)

function editView() {
  const g = editing;
  const auto = rankSeats(g.seats)[0].i;
  const d = new Date(g.endedAt);
  const dateVal = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const opts = (list, cur, label) => list.map(x => `<option value="${esc(x.id)}" ${x.id === cur ? 'selected' : ''}>${esc(label(x.id))}</option>`).join('');
  return `
  <h2>Edit game</h2>
  ${g.orderTracked ? '' : '<p class="small muted">Turn order wasn\'t recorded for this game. Set it with ▲▼ and the token (who went first) to add it to the turn-order stats.</p>'}
  <div class="card">
    ${g.seats.map((s, i) => `
    <div class="edit-seat" style="--c:${seatColor(s, i)}">
      <div class="row">
        <button class="dot" data-act="pickColor" data-scope="edit" data-i="${i}" aria-label="Colour: ${COLOR_NAMES[colorIdx(s, i)]}. Tap to change"></button>
        <span class="ordmove">
          <button class="mini" data-act="editMove" data-i="${i}" data-d="-1" ${i === 0 ? 'disabled' : ''} aria-label="Move ${esc(pName(s.playerId))} earlier in turn order">▲</button>
          <button class="mini" data-act="editMove" data-i="${i}" data-d="1" ${i === g.seats.length - 1 ? 'disabled' : ''} aria-label="Move ${esc(pName(s.playerId))} later in turn order">▼</button>
        </span>
        <button class="fpbtn ${i === 0 && g.orderTracked ? 'on' : ''}" data-act="editFirst" data-i="${i}" title="${i === 0 && g.orderTracked ? 'First player' : 'Make first player'}"><img src="${FP_IMG}" alt=""><span>${g.orderTracked ? ORD[i] : '?'}</span></button>
        <select class="grow" data-change="editPlayer" data-i="${i}">${opts(S.players, s.playerId, pName)}</select>
        <select class="grow" data-change="editLeader" data-i="${i}">${opts(S.leaders, s.leaderId, lFull)}</select>
      </div>
      <div class="stat-row">
        ${STAT_FIELDS.map(([f, l]) => `<label><span>${l}</span><input type="number" inputmode="numeric" min="0" value="${num(s[f])}" data-scope="edit" data-field="${f}" data-i="${i}"></label>`).join('')}
        ${PERKS.map(([k, ico, , short]) => `<label><span>${short} rd</span><input type="number" inputmode="numeric" min="0" placeholder="—" value="${perkVal(s[k]) ?? ''}" data-scope="edit" data-field="${k}" data-i="${i}"></label>`).join('')}
      </div>
    </div>`).join('')}
  </div>
  <div class="card">
    <div class="row"><span class="grow">Winner</span>
      <select data-change="editWinner">${g.seats.map((s, i) => `<option value="${i}" ${i === g.winner ? 'selected' : ''}>${esc(pName(s.playerId))}${i === auto ? ' (top score)' : ''}</option>`).join('')}</select>
    </div>
    <div class="row" style="margin-top:10px"><span class="grow">Date</span><input type="date" value="${dateVal}" data-change="editDate"></div>
    <div class="row" style="margin-top:10px"><span class="grow">Game length (minutes)</span><input type="number" inputmode="numeric" min="0" style="width:90px" value="${Math.round(num(g.durationMs) / 60000)}" data-scope="edit" data-field="minutes"></div>
    <div class="row" style="margin-top:10px"><span class="grow">Rounds</span><input type="number" inputmode="numeric" min="0" style="width:90px" value="${num(g.rounds)}" data-scope="edit" data-field="rounds"></div>
  </div>
  <div class="card">
    <label class="small muted">Notes</label>
    <textarea data-scope="edit" data-field="notes">${esc(g.notes || '')}</textarea>
  </div>
  <button class="btn primary big" data-act="saveEdit">Save changes</button>
  <div class="row" style="margin-top:10px"><button class="btn ghost grow" data-act="cancelEdit">Cancel</button></div>`;
}

function historyView() {
  if (editing) return editView();
  if (!S.games.length) return `<div class="empty">No games logged yet. Go play.</div>`;
  return S.games.slice().reverse().map(g => {
    const w = g.seats[g.winner];
    const ranked = rankSeats(g.seats);
    return `
    <details class="game">
      <summary>
        <div class="row"><span class="ttl grow">${esc(pName(w?.playerId))} <span class="muted">as ${esc(lName(w?.leaderId))}</span></span><span class="small muted">${dur(g.durationMs)}</span></div>
        <div class="small muted">${dateStr(g.endedAt)} · ${g.seats.length} players · ended round ${num(g.rounds) || '?'} · ${ranked.map(r => `${esc(pName(r.s.playerId))} ${num(r.s.vp)}`).join(' · ')}</div>
      </summary>
      <div class="body scroll-x">
        <table class="score-table">
          <tr><th>Player</th>${STAT_FIELDS.map(([, l]) => `<th>${l}</th>`).join('')}<th>Perks</th><th>Per turn</th></tr>
          ${ranked.map(({ s, i }) => `
          <tr style="--c:${seatColor(s, i)}">
            <td><div class="pname">${g.orderTracked && i === 0 ? `<img class="hfp" src="${FP_IMG}" alt="First player" title="First player">` : ''}${esc(pName(s.playerId))}${i === g.winner ? ' ' : ''}</div><div class="small muted">${esc(lName(s.leaderId))}${g.orderTracked ? ` · ${ORD[i]}` : ''}</div></td>
            ${STAT_FIELDS.map(([f]) => `<td>${num(s[f])}</td>`).join('')}
            <td class="nowrap">${PERKS.map(([k, , , short]) => perkVal(s[k]) !== null ? `${short} ${roman(perkVal(s[k]))}` : '').filter(Boolean).join(' ') || '—'}</td>
            <td>${s.turns ? clock(s.turnMs / s.turns) : '—'}</td>
          </tr>`).join('')}
        </table>
        ${g.tableMs ? `<p class="small muted">Parley time (combat, discussion, round ends): ${clock(g.tableMs)}</p>` : ''}
        ${g.notes ? `<p>“${esc(g.notes)}”</p>` : ''}
        <div class="row">
          <button class="btn ghost small" data-act="editGame" data-id="${esc(g.id)}">Edit</button>
          <button class="btn ghost small" data-act="deleteGame" data-id="${esc(g.id)}">Delete game</button>
        </div>
      </div>
    </details>`;
  }).join('');
}

/* ----- roster / settings ----- */
function rosterView() {
  return `
  <h2>Players</h2>
  <div class="card">
    <div class="row small muted"><span class="grow">Name</span><span style="width:64px;text-align:center">Legacy wins</span><span style="width:36px"></span></div>
    ${S.players.map(p => `
    <div class="list-item">
      <input type="text" value="${esc(p.name)}" data-edit="player.name" data-id="${esc(p.id)}">
      <input type="number" min="0" inputmode="numeric" value="${p.legacyWins || 0}" data-edit="player.legacyWins" data-id="${esc(p.id)}">
      <button class="mini" data-act="delPlayer" data-id="${esc(p.id)}" aria-label="remove">✕</button>
    </div>`).join('')}
    <button class="btn ghost" style="margin-top:10px" data-act="addPlayer">＋ Add player</button>
  </div>

  <h2>Leaders</h2>
  <div class="card">
    <div class="row small muted"><span class="grow">Official name / table nickname</span><span style="width:64px;text-align:center">Legacy wins</span><span style="width:36px"></span></div>
    ${S.leaders.map(l => `
    <div class="list-item">
      <label class="pic" title="Upload a picture">
        ${leaderImg(l.id) ? `<img class="limg" src="${esc(leaderImg(l.id))}" alt="">` : '<span class="addart">+ Art</span>'}
        <input type="file" accept="image/*" data-change="leaderImg" data-id="${esc(l.id)}" hidden>
      </label>
      <div class="grow" style="display:grid;gap:4px">
        <input type="text" value="${esc(l.name)}" data-edit="leader.name" data-id="${esc(l.id)}">
        <input type="text" placeholder="nickname (optional)" value="${esc(l.nick)}" data-edit="leader.nick" data-id="${esc(l.id)}">
      </div>
      <input type="number" min="0" inputmode="numeric" value="${l.legacyWins || 0}" data-edit="leader.legacyWins" data-id="${esc(l.id)}">
      <div style="display:grid;gap:4px">
        <button class="mini" data-act="delLeader" data-id="${esc(l.id)}" aria-label="remove leader">✕</button>
        ${l.img ? `<button class="mini" data-act="clearImg" data-id="${esc(l.id)}" aria-label="remove picture" title="Remove picture">✕</button>` : ''}
      </div>
    </div>`).join('')}
    <p class="small muted">Tap + Art to add a picture of a leader. It shows behind their player in table view.</p>
    <button class="btn ghost" style="margin-top:10px" data-act="addLeader">＋ Add leader (e.g. expansions)</button>
  </div>

  <h2>Data</h2>
  <div class="card">
    <p class="small muted" style="margin-top:0">${cloud.status === 'cloud' ? 'Shared ledger: everyone with access to this page sees the same games and stats.' : 'Data is stored in this browser only. Make one phone the official scorekeeper, or pass the backup file around.'}</p>
    <div class="row">
      <button class="btn" data-act="export">⬇ Export backup</button>
      <label class="btn">⬆ Import backup<input type="file" accept="application/json,.json" data-change="import" hidden></label>
      <button class="btn" data-act="exportCsv">⬇ Games as CSV</button>
    </div>
    <div class="row" style="margin-top:14px"><button class="btn danger" data-act="reset">Delete all games</button></div>
  </div>`;
}

/* ---------- actions ---------- */
function referenced(kind, id) {
  const key = kind === 'player' ? 'playerId' : 'leaderId';
  return S.games.some(g => g.seats.some(s => s[key] === id)) || !!S.live?.seats.some(s => s[key] === id);
}

async function download(name, text, type) {
  if (RT) {
    let d = null;
    try { d = await window.claude.use('downloads'); } catch (_) { d = null; }
    if (!d) return toast('Downloads are not available here.');
    try { await d.save({ filename: name, data: text }); }
    catch (e) { if (e?.code !== 'declined') toast('Could not save the file here.'); }
    return;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

// A player's colour from their most recent game if it's free, else the first free one.
function pickColor(playerId, seats) {
  const used = new Set(seats.map((x, k) => colorIdx(x, k)));
  for (let k = S.games.length - 1; k >= 0; k--) {
    const seat = S.games[k].seats.find(x => x.playerId === playerId);
    if (seat && Number.isInteger(seat.color)) { if (!used.has(seat.color)) return seat.color; break; }
  }
  const free = SEAT_COLORS.findIndex((_, k) => !used.has(k));
  return free >= 0 ? free : seats.length % SEAT_COLORS.length;
}

function newSeat(s) {
  return { playerId: s.playerId, leaderId: s.leaderId, color: s.color, sm: null, hc: null, vp: 0, spice: 0, solari: 0, water: 0, turns: 0, rturns: 0, turn: { acc: 0, since: null } };
}

const actions = {
  togglePlayer({ id }) {
    const st = ensureSetup();
    const i = st.seats.findIndex(s => s.playerId === id);
    if (i >= 0) st.seats.splice(i, 1);
    else if (busyPlayers().has(id)) return toast(`${pName(id)} is already playing at table ${busyPlayers().get(id)}.`);
    else if (st.seats.length >= MAX_SEATS) return toast('Four players max. Someone sits this one out (or starts another table).');
    else st.seats.push({ playerId: id, leaderId: '', color: pickColor(id, st.seats) });
  },
  async pickColor({ i, scope }) {
    // One tap on the swatch you want. If someone else has it, you swap.
    const seats = scope === 'edit' ? editing?.seats : ensureSetup().seats;
    if (!seats) return;
    seats.forEach((x, k) => { x.color = colorIdx(x, k); });
    const me = seats[+i];
    const k = await pickColorDialog(pName(me.playerId), me.color, seats.map((x, n) => n === +i ? null : x));
    if (k == null || k === me.color) return;
    const other = seats.find(x => x !== me && x.color === k);
    if (other) { other.color = me.color; toast(`${pName(me.playerId)} ⇄ ${pName(other.playerId)}: colours swapped`); }
    me.color = k;
  },
  cycleColor({ i, scope }) {
    // Next colour; if another seat already has it, the two swap.
    const seats = scope === 'edit' ? editing?.seats : ensureSetup().seats;
    if (!seats) return;
    seats.forEach((x, k) => { x.color = colorIdx(x, k); });
    const me = seats[i], next = (me.color + 1) % SEAT_COLORS.length;
    // With more seats than colours someone has to share, so only swap when there's room.
    const other = seats.length <= SEAT_COLORS.length && seats.find(x => x !== me && x.color === next);
    if (other) other.color = me.color;
    me.color = next;
  },
  async addPlayerQuick() {
    const name = await ask('New player name?', { ok: 'Add', input: true, placeholder: 'e.g. Chani' });
    if (!name) return;
    const p = { id: uid(), name, legacyWins: 0 };
    S.players.push(p);
    actions.togglePlayer({ id: p.id });
  },
  randLeaders() {
    const st = ensureSetup();
    const pool = shuffle(S.leaders.map(l => l.id));
    st.seats.forEach((s, i) => { s.leaderId = pool[i] || ''; });
  },
  makeFirst({ i }) {
    const st = ensureSetup(); i = +i;
    if (!i) return;
    st.seats = rotateSeats(st.seats, i);
    toast(`${pName(st.seats[0].playerId)} has the first-player marker`);
  },
  editMove({ i, d }) {
    if (!editing) return;
    const a = +i, b = a + +d, seats = editing.seats;
    if (b < 0 || b >= seats.length) return;
    seats.forEach((x, k) => { if (!Number.isInteger(x.color)) x.color = colorIdx(x, k); });
    [seats[a], seats[b]] = [seats[b], seats[a]];
    const w = num(editing.winner);
    editing.winner = w === a ? b : w === b ? a : w;
    editing.orderTracked = true;
  },
  editFirst({ i }) {
    if (!editing) return;
    i = +i; const n = editing.seats.length;
    if (i) { editing.seats = rotateSeats(editing.seats, i); editing.winner = (num(editing.winner) - i + n) % n; }
    editing.orderTracked = true;
  },
  shuffleSeats() { shuffle(ensureSetup().seats); toast(`${pName(S.setup.seats[0]?.playerId)} goes first`); },
  start() {
    const st = ensureSetup();
    const clash = st.seats.find(x => busyPlayers().has(x.playerId));
    if (clash) return toast(`${pName(clash.playerId)} is already playing at table ${busyPlayers().get(clash.playerId)}.`);
    openGame({ startedAt: now(), vpTarget: st.vpTarget, round: 1, active: null, clock: { acc: 0, since: now() }, table: { acc: 0, since: null }, nudge: st.nudge ?? 90, roundCheck: st.roundCheck !== false, host: DEVICE, seats: st.seats.map(newSeat) });
    unlockAudio();
    setActive(0);
    keepAwake(true);
    S.setup = { ...st, seats: [] }; // this phone's setup is free for another table
  },
  manual() {
    const st = ensureSetup();
    const clash = st.seats.find(x => busyPlayers().has(x.playerId));
    if (clash) return toast(`${pName(clash.playerId)} is already playing at table ${busyPlayers().get(clash.playerId)}.`);
    openGame({ manual: true, ending: true, startedAt: now(), vpTarget: st.vpTarget, round: 0, active: null, clock: { acc: 0, since: null }, seats: st.seats.map(newSeat) });
    S.setup = { ...st, seats: [] };
  },
  pause() {
    const L = S.live;
    if (liveRunning()) {
      tStop(L.clock);
      tStop(curTimer(L));
      keepAwake(false);
    } else {
      tStart(L.clock);
      tStart(curTimer(L));
      keepAwake(true);
    }
  },
  setActive({ i }) { setActive(+i); buzz(); },
  tableTime() { setTableTime(); buzz(); },
  undoTurn() {
    const L = S.live;
    const hist = Array.isArray(L.hist) ? L.hist : [];
    const rec = hist[hist.length - 1];
    if (!rec) return toast('Nothing to undo yet.');
    L.hist = hist.slice(0, -1);
    if ((L.active ?? null) !== rec.t) return toast('The turn changed on another phone. Nothing undone.');
    tStop(curTimer(L));                              // time already counted stays where it is
    if (rec.inc && rec.t != null) { const x = L.seats[rec.t]; x.turns = Math.max(0, num(x.turns) - 1); x.rturns = Math.max(0, rTurns(x) - 1); }
    L.active = rec.f; L.lastActive = rec.la; L.turnStartAcc = rec.ts;
    if (liveRunning()) tStart(curTimer(L));
    const who = rec.f == null ? 'Parley' : `${pName(L.seats[rec.f].playerId)}'s turn`;
    toast(`Undone: back to ${who}`);
    buzz();
  },
  next() {
    const L = S.live;
    const n = L.seats.length;
    const from = L.active ?? L.lastActive ?? -1;
    const nxt = (from + 1) % n;
    setActive(nxt);
    buzz();
  },
  'round-'() { S.live.round = Math.max(1, num(S.live.round) - 1); toast(`Round corrected to ${S.live.round}`); },
  async newRound() {
    // While the round is being resolved (combat, makers, recall) the clock is
    // table time, not anyone's turn. Once done, the new first player is up.
    const id = myGame;
    if (S.live?.roundCheck !== false) {
      const prev = S.live.active;
      setTableTime(); save(); render(); // other phones see table time too
      const r = await roundChecklist(S.live);
      if (myGame !== id || !S.live) return; // the game changed meanwhile
      if (!r) { // "Not yet": hand the turn back if nobody else moved it
        const L = S.live;
        if (prev != null && L.active == null) { // resume their turn without counting a new one
          tStop(curTimer(L)); L.active = prev; if (Array.isArray(L.hist)) L.hist = L.hist.slice(0, -1); if (liveRunning()) tStart(curTimer(L));
        }
        return;
      }
      if (r === 'off') S.live.roundCheck = false;
    }
    const L = S.live;
    L.round = num(L.round) + 1;
    L.seats.forEach(x => { x.rturns = 0; });
    const first = firstSeat(L);
    tStop(curTimer(L));
    L.active = null;
    L.lastActive = null;
    setActive(first);
    buzz(30);
    toast(`Round ${L.round}: ${pName(L.seats[first].playerId)} has the first-player marker`);
  },
  roundCheckToggle() {
    const target = S.live && !S.live.ending ? S.live : ensureSetup();
    target.roundCheck = target.roundCheck === false;
  },
  joinGame({ id }) {
    if (!S.lives[id]) return;
    setMyGame(id); tab = 'play'; hubOpen = false;
    if (liveRunning()) keepAwake(true);
    window.scrollTo(0, 0);
  },
  leaveGame() { setMyGame(null); hubOpen = false; keepAwake(false); if (quadPref === 'on') quadPref = 'auto'; },
  async discardGame({ id }) {
    const L = S.lives[id];
    if (!L) return;
    const who = L.seats.map(x => pName(x.playerId)).join(', ');
    if (!await ask(`Discard the game in progress with ${who}? Nothing will be recorded.`, { ok: 'Discard', danger: true })) return;
    await dropLive(id);
  },
  perk({ k, i }) {
    const L = S.live, s = L?.seats[i];
    if (!s) return;
    const [, ico, name] = PERKS.find(p => p[0] === k);
    if (perkVal(s[k]) === null) { s[k] = num(L.round) || 1; buzz(30); toast(`${pName(s.playerId)} takes the ${name} (round ${s[k]})`); return; }
    // already held: fix the round it was taken in, or remove it
    return perkDialog(`${pName(s.playerId)} · ${name}`, perkVal(s[k]), Math.max(num(L.round), perkVal(s[k]), 1)).then(r => {
      if (r == null || !S.live || S.live.seats[i] !== s) return;
      if (r === 'remove') { s[k] = null; toast(`${pName(s.playerId)}: ${name} removed`); }
      else { s[k] = r; toast(`${pName(s.playerId)}: ${name} taken in round ${r}`); }
      save(); render();
    });
  },
  quadOn() {
    quadPref = 'on'; hubOpen = false;
    try { document.documentElement.requestFullscreen?.().catch(() => {}); } catch (_) { /* not allowed here */ }
  },
  quadOff() {
    quadPref = 'off'; hubOpen = false;
    try { if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {}); } catch (_) { /* ignore */ }
  },
  hubMenu() { hubOpen = !hubOpen; },
  autoFlatToggle() {
    autoFlat = !autoFlat; lsSet('arrakis-ledger.autoflat', autoFlat ? '1' : '0');
    if (autoFlat) { tiltAsked = false; askTilt(); }
    toast(autoFlat ? (tiltSeen ? 'Table view opens when the phone lies flat' : 'Lay the phone flat to open table view (needs the tilt sensor)') : 'Auto table view off');
  },
  flip() { faceFlip = !faceFlip; lsSet('arrakis-ledger.flip', faceFlip ? '1' : '0'); },
  clearImg({ id }) { const l = leader(id); if (l) l.img = ''; },
  nudgeCycle() {
    const opts = [60, 90, 120, 180, 0];
    const target = S.live && !S.live.ending ? S.live : ensureSetup();
    const cur = target.nudge ?? 90;
    target.nudge = opts[(opts.indexOf(cur) + 1) % opts.length];
    nudgeSeen = nudgeLevel(); hideNudge();
  },
  moreToggle() { moreOpen = !moreOpen; },
  async testThumper() { unlockAudio(); try { await audioCtx?.resume(); } catch (_) {} beep(); },
  snooze() { nudgeSeen = nudgeLevel(); hideNudge(); },
  end() {
    const L = S.live;
    tStop(L.clock);
    tStop(curTimer(L));
    L.ending = true;
    keepAwake(false);
  },
  backToTable() {
    const L = S.live;
    L.ending = false;
    L.winnerOverride = null;
    tStart(L.clock);
    tStart(curTimer(L));
    keepAwake(true);
  },
  async discard() {
    if (!await ask('Throw this game away? Nothing will be recorded.', { ok: 'Discard', danger: true })) return;
    await dropLive(myGame);
    keepAwake(false);
  },
  async saveGame() {
    const L = S.live;
    const winner = L.winnerOverride ?? rankSeats(L.seats)[0].i;
    const durationMs = L.manual ? num(L.manualMinutes) * 60000 : tRead(L.clock);
    S.games.push({
      id: uid(), startedAt: L.startedAt, endedAt: now(), durationMs, tableMs: L.manual ? 0 : tRead(curTimer({ ...L, active: null })), rounds: num(L.round), roundsTracked: true, orderTracked: true, perkRoundsTracked: !L.manual, vpTarget: L.vpTarget,
      manual: !!L.manual, winner, notes: (L.notes || '').trim(),
      seats: L.seats.map(s => ({
        playerId: s.playerId, leaderId: s.leaderId, color: s.color, sm: perkVal(s.sm), hc: perkVal(s.hc), vp: num(s.vp), spice: num(s.spice), solari: num(s.solari),
        water: num(s.water), turns: s.turns, turnMs: tRead(s.turn),
      })),
    });
    storeGame(S.games[S.games.length - 1]);
    const w = L.seats[winner];
    await dropLive(myGame);
    // Same table, same seats for a rematch (leaders cleared).
    S.setup = { ...ensureSetup(), vpTarget: L.vpTarget, seats: L.seats.map(x => ({ playerId: x.playerId, leaderId: '', color: x.color })) };
    tab = 'stats';
    toast(`${pName(w.playerId)} wins as ${lName(w.leaderId)}. The spice must flow.`);
  },
  editGame({ id }) {
    const g = S.games.find(x => x.id === id);
    if (g) { editing = clone(g); window.scrollTo(0, 0); }
  },
  cancelEdit() { editing = null; },
  async saveEdit() {
    const g = editing;
    const dup = new Set();
    for (const s of g.seats) { if (dup.has(s.playerId)) return toast('The same player is in two seats.'); dup.add(s.playerId); }
    g.winner = Math.min(Math.max(0, num(g.winner)), g.seats.length - 1);
    S.games = S.games.map(x => x.id === g.id ? g : x).sort((a, b) => num(a.endedAt) - num(b.endedAt));
    editing = null;
    await storeGame(g);
    toast('Game updated.');
  },
  async deleteGame({ id }) {
    if (!await ask('Delete this game permanently?', { ok: 'Delete', danger: true })) return;
    S.games = S.games.filter(g => g.id !== id);
    await dropGame(id);
  },
  addPlayer() { S.players.push({ id: uid(), name: 'New player', legacyWins: 0 }); },
  addLeader() { S.leaders.push({ id: uid(), name: 'New leader', nick: '', legacyWins: 0 }); },
  async delPlayer({ id }) {
    if (referenced('player', id)) return toast('This player has logged games. Rename them instead.');
    if (!await ask(`Remove ${pName(id)} from the roster?`, { ok: 'Remove', danger: true })) return;
    S.players = S.players.filter(p => p.id !== id);
    if (S.setup) S.setup.seats = S.setup.seats.filter(s => s.playerId !== id);
  },
  async delLeader({ id }) {
    if (referenced('leader', id)) return toast('This leader has logged games. Rename it instead.');
    if (!await ask(`Remove ${lFull(id)}?`, { ok: 'Remove', danger: true })) return;
    S.leaders = S.leaders.filter(l => l.id !== id);
    if (S.setup) S.setup.seats.forEach(s => { if (s.leaderId === id) s.leaderId = ''; });
  },
  export() {
    download(`arrakis-ledger-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(S, null, 2), 'application/json');
  },
  exportCsv() {
    const rows = [['date', 'duration_min', 'rounds', 'player', 'leader', 'winner', ...STAT_FIELDS.map(([f]) => f), 'swordmaster_round', 'high_council_round', 'turns', 'avg_turn_sec']];
    for (const g of S.games) g.seats.forEach((s, i) => rows.push([
      new Date(g.endedAt).toISOString(), Math.round(g.durationMs / 60000), g.rounds, pName(s.playerId), lFull(s.leaderId),
      i === g.winner ? 1 : 0, ...STAT_FIELDS.map(([f]) => num(s[f])), perkVal(s.sm) ?? '', perkVal(s.hc) ?? '', s.turns || 0, s.turns ? Math.round(s.turnMs / s.turns / 1000) : '',
    ]));
    download('arrakis-ledger-games.csv', rows.map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n'), 'text/csv');
  },
  async reset() {
    if (!await ask('Delete ALL logged games? Players, leaders and legacy wins are kept.', { ok: 'Delete all games', danger: true })) return;
    if (!await ask('Seriously. Export a backup first if you care. Delete them?', { ok: 'Yes, delete', danger: true })) return;
    const ids = S.games.map(g => g.id);
    S.games = [];
    for (const id of ids) await dropGame(id);
    tab = 'stats';
  },
};

/* ---------- events ---------- */
const READ_ONLY_OK = new Set(['export', 'exportCsv', 'snooze', 'quadOn', 'quadOff', 'hubMenu', 'flip', 'joinGame', 'leaveGame', 'autoFlatToggle', 'moreToggle', 'testThumper']);
document.addEventListener('click', async e => {
  if (S.live) unlockAudio();
  if (S.live || e.target.closest?.("[data-act=start],[data-act=joinGame]")) askTilt();
  const t = e.target.closest('[data-tab],[data-act]');
  if (!t || t.closest('#modal')) return;
  if (t.dataset.tab) { if (t.dataset.tab !== 'history') editing = null; tab = t.dataset.tab; render(); window.scrollTo(0, 0); return; }
  const fn = actions[t.dataset.act];
  if (t.closest('.morebody') && !['nudgeCycle', 'roundCheckToggle', 'autoFlatToggle'].includes(t.dataset.act)) moreOpen = false;
  if (!fn || t.disabled) return;
  e.stopPropagation();
  if (cloud.readOnly && !READ_ONLY_OK.has(t.dataset.act)) return toast('View only. Ask the owner to invite you by email as an Editor.');
  if (cloud.status === 'connecting' && !READ_ONLY_OK.has(t.dataset.act)) return toast('Still connecting to the ledger…');
  await fn({ ...t.dataset });
  if (hubOpen && t.closest('.hubmenu') && !['nudgeCycle', 'flip', 'pause', 'roundCheckToggle', 'autoFlatToggle'].includes(t.dataset.act)) hubOpen = false;
  save();
  render();
});

// Inputs that should NOT re-render on every keystroke (keeps focus while typing).
document.addEventListener('input', e => {
  const t = e.target;
  if (cloud.readOnly || t.closest('#modal')) return;
  if (t.dataset.scope === 'edit' && editing) {
    const f = t.dataset.field;
    if (t.dataset.i != null) editing.seats[t.dataset.i][f] = (f === 'sm' || f === 'hc') ? perkVal(t.value.trim()) : num(t.value);
    else if (f === 'minutes') editing.durationMs = Math.max(0, num(t.value)) * 60000;
    else if (f === 'rounds') { editing.rounds = Math.max(0, num(t.value)); editing.roundsTracked = true; }
    else if (f === 'notes') editing.notes = t.value;
    return;
  }
  if (t.dataset.field && S.live) {
    const f = t.dataset.field;
    if (t.dataset.i != null) {
      S.live.seats[t.dataset.i][f] = num(t.value);
      if (f === 'vp' || STAT_FIELDS.some(([k]) => k === f)) refreshWinnerHint();
    } else S.live[f] = f === 'round' ? Math.max(0, num(t.value)) : t.value;
    save();
  } else if (t.dataset.edit) {
    const [kind, f] = t.dataset.edit.split('.');
    const obj = (kind === 'player' ? S.players : S.leaders).find(x => x.id === t.dataset.id);
    if (obj) { obj[f] = f === 'legacyWins' ? Math.max(0, num(t.value)) : t.value; save(); }
  }
});

function refreshWinnerHint() {
  // Re-render only the winner dropdown so the score inputs keep focus.
  const sel = document.querySelector('[data-change=winner]');
  if (!sel) return;
  const L = S.live, auto = rankSeats(L.seats)[0].i;
  L.winnerOverride = null;
  sel.innerHTML = L.seats.map((s, i) => `<option value="${i}" ${i === auto ? 'selected' : ''}>${esc(pName(s.playerId))}${i === auto ? ' (by score)' : ''}</option>`).join('');
}

document.addEventListener('change', e => {
  const t = e.target;
  const kind = t.dataset.change;
  if (!kind) return;
  if (cloud.readOnly) { toast('View only.'); render(); return; }
  if (kind === 'seatLeader') { ensureSetup().seats[t.dataset.i].leaderId = t.value; }
  else if (kind.startsWith('edit') && editing) {
    if (kind === 'editPlayer') editing.seats[t.dataset.i].playerId = t.value;
    else if (kind === 'editLeader') editing.seats[t.dataset.i].leaderId = t.value;
    else if (kind === 'editWinner') editing.winner = +t.value;
    else if (kind === 'editDate' && t.value) {
      const [y, m, d] = t.value.split('-').map(Number), old = new Date(editing.endedAt);
      editing.endedAt = new Date(y, m - 1, d, old.getHours(), old.getMinutes()).getTime();
    }
    return;
  }
  else if (kind === 'winner') { S.live.winnerOverride = +t.value; save(); return; }
  else if (kind === 'leaderImg') {
    const file = t.files[0], id = t.dataset.id;
    t.value = '';
    if (file) uploadLeaderImg(id, file);
    return;
  }
  else if (kind === 'import') {
    const file = t.files[0];
    if (!file) return;
    t.value = '';
    file.text().then(async txt => {
      const data = JSON.parse(txt);
      if (!Array.isArray(data.players) || !Array.isArray(data.leaders) || !Array.isArray(data.games)) throw new Error('bad file');
      if (!await ask(`Replace the whole ledger with this backup (${data.games.length} games)?`, { ok: 'Replace', danger: true })) return;
      const old = S.games.map(g => g.id);
      S.players = data.players; S.leaders = data.leaders; S.games = data.games.filter(g => g && g.id && Array.isArray(g.seats));
      save();
      if (cloud.status === 'cloud') {
        const keep = new Set(S.games.map(g => g.id));
        for (const id of old) if (!keep.has(id)) await dropGame(id);
        for (const g of S.games) await storeGame(g);
      }
      render(); toast('Backup imported.');
    }).catch(() => toast('That file is not an Imperial Diary backup.'));
    return;
  }
  save();
  render();
});

/* ---------- leader pictures ---------- */
async function shrinkImage(file, max, quality) {
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  return c;
}
async function uploadLeaderImg(id, file) {
  const l = leader(id);
  if (!l) return;
  try {
    if (cloud.status === 'cloud') {
      let assets = null;
      try { assets = await window.claude.use('assets'); } catch (_) { assets = null; }
      if (!assets) return toast('Only the owner or an Editor can upload pictures.');
      toast('Uploading…');
      const canvas = await shrinkImage(file, 900, 0.85);
      const blob = await new Promise(r => canvas.toBlob(r, 'image/jpeg', 0.85));
      const res = await assets.upload(blob, { type: 'image/jpeg' });
      l.img = res.id;
    } else {
      const canvas = await shrinkImage(file, 420, 0.8);
      l.img = canvas.toDataURL('image/jpeg', 0.8);
    }
    save(); render(); toast(`Picture added for ${lName(id)}.`);
  } catch (e) {
    toast(e?.code === 'too_large' ? 'That picture is too big.' : e?.code === 'quota_or_state' ? 'Picture storage is full.' : 'Could not add that picture.');
  }
}

/* ---------- drag to reorder seats (pointer events: works with touch and mouse) ---------- */
let drag = null;
document.addEventListener('pointerdown', e => {
  const h = e.target.closest('[data-drag]');
  if (!h || cloud.readOnly) return;
  e.preventDefault();
  const row = h.closest('.seat-setup');
  drag = { row, list: row.parentElement, moved: false };
  row.classList.add('dragging');
});
document.addEventListener('pointermove', e => {
  if (!drag) return;
  e.preventDefault();
  const { row, list } = drag;
  const prev = row.previousElementSibling, next = row.nextElementSibling;
  // Move the neighbour rather than the dragged row, so the row never leaves the document mid-drag.
  if (prev) { const r = prev.getBoundingClientRect(); if (e.clientY < r.top + r.height / 2) { list.insertBefore(prev, row.nextSibling); drag.moved = true; buzz(8); return; } }
  if (next) { const r = next.getBoundingClientRect(); if (e.clientY > r.top + r.height / 2) { list.insertBefore(next, row); drag.moved = true; buzz(8); } }
}, { passive: false });
const endDrag = () => {
  if (!drag) return;
  const { list, moved } = drag;
  drag.row.classList.remove('dragging');
  drag = null;
  if (!moved || !S.setup) return;
  const old = S.setup.seats;
  S.setup.seats = [...list.querySelectorAll('.seat-setup')].map(r => old[+r.dataset.i]);
  save();
  render();
};
document.addEventListener('pointerup', endDrag);
document.addEventListener('pointercancel', endDrag);

/* ---------- turn nudge ---------- */
const nudgeLabel = n => n ? (n < 60 ? `${n}s` : n % 60 ? `${Math.floor(n / 60)}m ${n % 60}s` : `${n / 60} min`) : 'Off';
let audioCtx = null;
function unlockAudio() {
  try {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
  } catch (_) { audioCtx = null; }
}
// The Thumper: an original synthesized thumper, built the way Foley artists layer it:
// heartbeat (rhythm) + pitched-down basketball (boom) + noise uplift (swell) +
// pitched-down hairbrush (grit) + cereal rustle (crackle) + door clunk (impact) +
// pepper-grinder ratchet (mechanism) + sand hiss. All generated here, no samples.
function beep() {
  try {
    if (!audioCtx || audioCtx.state !== 'running') return;
    const ac = audioCtx, T = ac.currentTime + 0.05, sr = ac.sampleRate;
    let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    // master: glue compressor + gentle soft clip so it carries on small speakers
    const comp = ac.createDynamicsCompressor();
    comp.threshold.value = -18; comp.ratio.value = 4; comp.attack.value = 0.003; comp.release.value = 0.15;
    const shaper = ac.createWaveShaper(), curve = new Float32Array(1024);
    for (let k = 0; k < 1024; k++) curve[k] = Math.tanh(2.2 * (k / 512 - 1));
    shaper.curve = curve;
    const master = ac.createGain(); master.gain.value = 0.95;
    // darker master: low-shelf boost + top end rolled off
    const shelf = filt0('lowshelf', 140); shelf.gain.value = 7;
    const dark = filt0('lowpass', 3200);
    comp.connect(shelf).connect(shaper).connect(dark).connect(master).connect(ac.destination);
    const nbuf = ac.createBuffer(1, sr, sr), nd = nbuf.getChannelData(0);
    for (let k = 0; k < nd.length; k++) nd[k] = rnd() * 2 - 1;
    const noise = (at, dur, filters, g) => {
      const n = ac.createBufferSource(); n.buffer = nbuf; n.loop = true;
      let node = n; for (const f of filters) { node.connect(f); node = f; }
      node.connect(g).connect(comp); n.start(at, rnd() * 0.5); n.stop(at + dur + 0.05);
    };
    function filt0(type, f) { const b = ac.createBiquadFilter(); b.type = type; b.frequency.value = f; return b; }
    const filt = (type, f, q = 1) => { const b = ac.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q; return b; };
    const hit = (g, at, peak, decay, attack = 0.004) => {
      g.gain.setValueAtTime(0.0001, at);
      g.gain.exponentialRampToValueAtTime(peak, at + attack);
      g.gain.exponentialRampToValueAtTime(0.0001, at + decay);
    };
    const tone = (at, f0, f1, glide, decay, peak, type = 'sine') => {
      const o = ac.createOscillator(), g = ac.createGain(); o.type = type;
      o.frequency.setValueAtTime(f0, at); o.frequency.exponentialRampToValueAtTime(f1, at + glide);
      hit(g, at, peak, decay); o.connect(g).connect(comp); o.start(at); o.stop(at + decay + 0.05);
    };
    const pulse = (at, s) => {
      // 1 heartbeat: deep thud
      tone(at, 55, 27, 0.22, 0.55, 1.0 * s);
      tone(at, 44, 31, 0.4, 0.8, 0.6 * s); // sub body
      // 2 basketball pitched down: hollow boom with inharmonic body modes
      tone(at + 0.004, 110, 50, 0.12, 0.6, 0.5 * s);
      tone(at + 0.004, 170, 82, 0.12, 0.4, 0.2 * s, 'triangle');
      // 6 shower door close: hard clunk with a short metallic ring
      { const g = ac.createGain(); hit(g, at, 0.5 * s, 0.09, 0.002); noise(at, 0.12, [filt('bandpass', 480, 1.4)], g); }
      [310, 570, 920].forEach((f, k) => tone(at, f, f * 0.98, 0.14, 0.18 - k * 0.04, 0.05 * s, 'triangle'));
      // 4 hairbrush pitched down: gritty bristle scrape just after the hit
      { const g = ac.createGain(); g.gain.setValueAtTime(0.0001, at + 0.02);
        for (let k = 0; k < 9; k++) { const t = at + 0.03 + k * 0.016; g.gain.setValueAtTime(0.28 * s * (1 - k / 10), t); g.gain.setValueAtTime(0.02, t + 0.008); }
        g.gain.exponentialRampToValueAtTime(0.0001, at + 0.22);
        noise(at, 0.25, [filt('lowpass', 480), filt('peaking', 210, 2)], g); }
      // 5 breakfast rustle: tiny random crackles
      for (let k = 0; k < 14; k++) { const t = at + 0.02 + rnd() * 0.25, g = ac.createGain(); hit(g, t, (0.03 + rnd() * 0.05) * s, 0.014, 0.001); noise(t, 0.02, [filt('bandpass', 1100 + rnd() * 1200, 3)], g); }
      // 8 sand: soft hiss blooming from the impact
      { const g = ac.createGain(); hit(g, at, 0.08 * s, 0.7, 0.03); noise(at, 0.75, [filt('bandpass', 1700, 0.7)], g); }
    };
    const pattern = [];
    for (let r = 0; r < 4; r++) pattern.push([T + 0.55 + r * 1.6, 1], [T + 0.55 + r * 1.6 + 0.45, 0.75]);
    pattern.forEach(([at, st], k) => {
      pulse(at, st);
      if (k % 2 === 0) {
        // 3 noise uplift: rising whoosh into the first hit of each pair
        const g = ac.createGain(), bp = filt('bandpass', 300, 1.2);
        g.gain.setValueAtTime(0.0001, at - 0.5); g.gain.exponentialRampToValueAtTime(0.13, at - 0.01); g.gain.setValueAtTime(0.0001, at);
        bp.frequency.setValueAtTime(140, at - 0.5); bp.frequency.exponentialRampToValueAtTime(1100, at);
        noise(at - 0.5, 0.52, [bp], g);
        // 7 pepper grinder: ratchet clicks winding up before the hit
        for (let c = 0; c < 7; c++) { const t = at - 0.38 + c * 0.048, gc = ac.createGain(); hit(gc, t, 0.07 + c * 0.012, 0.014, 0.001); noise(t, 0.02, [filt('bandpass', 1300, 6)], gc); }
      }
    });
  } catch (_) { /* no sound: the flash still shows */ }
}
// How many full nudge intervals the current turn has run (0 = none yet).
function turnSegment(L) {
  if (L.active == null) return 0;
  const t = L.seats[L.active].turn;
  if (L.turnStartAcc == null) L.turnStartAcc = tRead(t);
  return tRead(t) - L.turnStartAcc;
}
function nudgeLevel() {
  const L = S.live;
  if (!L || L.ending || !L.nudge || L.active == null || !liveRunning()) return 0;
  return Math.floor(turnSegment(L) / (L.nudge * 1000));
}
let nudgeSeen = 0, nudgeAlerted = 0, nudgeTurnKey = '';
// Full-screen red alarm. Lives outside #app so re-renders don't restart it.
const nudgeFlash = document.createElement('div');
nudgeFlash.id = 'nudge-flash';
nudgeFlash.setAttribute('aria-hidden', 'true');
document.body.appendChild(nudgeFlash);
function flashScreen() {
  nudgeFlash.classList.remove('burst'); void nudgeFlash.offsetWidth; // restart the burst
  nudgeFlash.classList.add('burst', 'on');
}
function hideNudge() {
  const n = document.getElementById('nudge');
  if (n) n.hidden = true;
  nudgeFlash.classList.remove('on', 'burst');
  document.querySelectorAll('.nudging').forEach(el => el.classList.remove('nudging'));
}
function nudgeTick() {
  const L = S.live;
  // Reset when the turn changes hands.
  const key = L && L.active != null ? `${L.active}:${L.seats?.[L.active]?.turns}` : '';
  if (key !== nudgeTurnKey) { nudgeTurnKey = key; nudgeSeen = 0; nudgeAlerted = 0; hideNudge(); }
  const lvl = nudgeLevel();
  if (!lvl || lvl <= nudgeSeen) { hideNudge(); return; }
  const bar = document.getElementById('nudge');
  if (!bar) return;
  // Visuals are re-applied every tick (a re-render rebuilds the page); sound only once per interval.
  bar.hidden = false;
  document.querySelector(`[data-seat="${L.active}"]`)?.classList.add('nudging');
  document.getElementById('nudge-msg').textContent = `Still ${pName(L.seats[L.active].playerId)}'s turn? ${clock(turnSegment(L))}`;
  nudgeFlash.classList.add('on');            // red edges keep pulsing until someone taps
  if (lvl > nudgeAlerted) {
    nudgeAlerted = lvl;
    flashScreen();                             // every phone flashes; only the host beeps
    if (L.host === DEVICE) { beep(); if (navigator.vibrate) navigator.vibrate([200, 100, 200]); }
  }
}

/* ---------- clock tick ---------- */
function tick() {
  if (!S.live) {
    for (const [id, L] of Object.entries(S.lives)) {
      const el = document.getElementById('gclock-' + id);
      if (el) el.textContent = clock(tRead(L.clock));
    }
    return;
  }
  if (S.live.ending) return;
  const c = document.getElementById('clock');
  if (c) c.textContent = clock(tRead(S.live.clock));
  S.live.seats.forEach((s, i) => {
    const el = document.getElementById(`turn-${i}`);
    if (el) el.textContent = clock(tRead(s.turn));
  });
  const L = S.live, lim = num(L.nudge);
  L.seats.forEach((s, i) => {
    const b = document.getElementById(`nb-${i}`);
    if (b) b.style.width = (L.active === i && lim > 0 ? Math.min(100, turnSegment(L) / (lim * 1000) * 100) : 0) + '%';
  });
  const tt = document.getElementById('table-time');
  if (tt) tt.textContent = clock(tRead(S.live.table || { acc: 0, since: null }));
  nudgeTick();
}
setInterval(tick, 500);

if (S.live && liveRunning()) keepAwake(true);
render();
if (RT) connect();

if (!RT && 'serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
