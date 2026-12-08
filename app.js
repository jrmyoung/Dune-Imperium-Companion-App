/* Arrakis Ledger — Dune: Imperium Uprising companion.
   Everything lives in localStorage under one key. No server, no build step. */
'use strict';

const KEY = 'arrakis-ledger.v1';
const SEAT_COLORS = ['#c4452f', '#3f7fd1', '#5fa548', '#e0b52f', '#9b5cc9', '#d9d9d9'];
const STAT_FIELDS = [
  ['vp', 'VP'], ['spice', 'Spice'], ['solari', 'Solari'], ['water', 'Water'], ['troops', 'Troops'],
];

// Uprising base-game leaders. Add expansion leaders in the Roster tab.
const BASE_LEADERS = [
  "Muad'Dib", 'Feyd-Rautha Harkonnen', 'Lady Margot Fenring', 'Shaddam Corrino IV',
  'Staban Tuek', 'Gurney Halleck', 'Lady Jessica', 'Lady Amber Metulli',
  'Princess Irulan', "Steersman Y'rkoon",
];

/* ---------- state ---------- */
const uid = () => Math.random().toString(36).slice(2, 10);
const now = () => Date.now();

function seed() {
  const players = [
    ['Yana', 5], ['Dea', 2], ['Jerm', 3], ['Basti', 2], ['Shaun', 1], ['Phil', 1], ['Alex', 0],
  ].map(([name, legacyWins]) => ({ id: uid(), name, legacyWins }));

  // Wins carried over from before the app. Nicknames are the table's own names for leaders.
  const legacy = {
    "Muad'Dib": [3, ''], 'Shaddam Corrino IV': [3, 'Shaddam'], 'Lady Margot Fenring': [3, 'Léa Seydoux'],
    'Feyd-Rautha Harkonnen': [2, 'Feyd'], 'Staban Tuek': [1, 'Staban'], 'Gurney Halleck': [1, 'Gurney'],
  };
  const leaders = BASE_LEADERS.map(name => ({
    id: uid(), name, nick: legacy[name]?.[1] || '', legacyWins: legacy[name]?.[0] || 0,
  }));
  // Unknown which leader this is: rename it in the Roster tab.
  leaders.push({ id: uid(), name: 'Black Girl (rename me)', nick: '', legacyWins: 1 });

  return { players, leaders, games: [], live: null, setup: null };
}

function load() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY));
    if (s && Array.isArray(s.players)) return s;
  } catch (_) { /* fall through to seed */ }
  return seed();
}

let S = load();
let tab = S.live ? 'play' : 'stats';
const save = () => localStorage.setItem(KEY, JSON.stringify(S));
save();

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
const trophies = n => n > 0 ? '🏆'.repeat(Math.min(n, 12)) + (n > 12 ? ` ×${n}` : '') : '😢';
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

function setActive(i) {
  const L = S.live;
  if (L.active === i) return;
  if (L.active != null) tStop(L.seats[L.active].turn);
  L.active = i;
  L.seats[i].turns++;
  if (liveRunning()) tStart(L.seats[i].turn);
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

function render() {
  document.querySelectorAll('.tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
  const inTable = tab === 'play' && S.live && !S.live.ending;
  document.body.classList.toggle('live', !!inTable);
  view().innerHTML =
    tab === 'play' ? (S.live ? (S.live.ending ? endView() : liveView()) : setupView())
    : tab === 'stats' ? statsView()
    : tab === 'history' ? historyView()
    : rosterView();
  tick();
}

/* ----- setup ----- */
function ensureSetup() {
  if (!S.setup) S.setup = { seats: [], vpTarget: 10 };
  return S.setup;
}

function setupView() {
  const st = ensureSetup();
  const chosen = new Set(st.seats.map(s => s.playerId));
  const usedLeaders = new Set(st.seats.map(s => s.leaderId).filter(Boolean));
  const leaderOpts = cur => `<option value="">Pick leader…</option>` + S.leaders
    .slice().sort((a, b) => lName(a.id).localeCompare(lName(b.id)))
    .map(l => `<option value="${l.id}" ${l.id === cur ? 'selected' : ''} ${usedLeaders.has(l.id) && l.id !== cur ? 'disabled' : ''}>${esc(lFull(l.id))}</option>`).join('');

  const ready = st.seats.length >= 1 && st.seats.every(s => s.leaderId);
  return `
  <h2>Who's playing?</h2>
  <div class="chips">
    ${S.players.map(p => `<button class="chip ${chosen.has(p.id) ? 'on' : ''}" data-act="togglePlayer" data-id="${p.id}">${esc(p.name)}</button>`).join('')}
    <button class="chip" data-act="addPlayerQuick">＋ New</button>
  </div>

  ${st.seats.length ? `
  <h2>Seats &amp; leaders <span class="small muted">(seat 1 goes first)</span></h2>
  <div class="card">
    ${st.seats.map((s, i) => `
      <div class="seat-setup" style="--c:${SEAT_COLORS[i]}">
        <span class="dot"></span>
        <div class="row">
          <b style="min-width:64px">${esc(pName(s.playerId))}</b>
          <select class="grow" data-change="seatLeader" data-i="${i}">${leaderOpts(s.leaderId)}</select>
        </div>
      </div>`).join('')}
    <div class="row" style="margin-top:12px">
      <button class="btn ghost" data-act="randLeaders">🎲 Random leaders</button>
      <button class="btn ghost" data-act="shuffleSeats">🔀 Shuffle seats</button>
    </div>
  </div>
  <div class="row card">
    <span class="grow">Victory points to trigger the end</span>
    <button class="mini" data-act="vpt-">−</button><b style="min-width:28px;text-align:center">${st.vpTarget}</b><button class="mini" data-act="vpt+">+</button>
  </div>
  <button class="btn primary big" data-act="start" ${ready ? '' : 'disabled'}>Start game ⏳</button>
  <p class="small muted" style="text-align:center">${ready ? '' : 'Every seat needs a leader.'}</p>
  <button class="btn ghost big" data-act="manual" ${ready ? '' : 'disabled'}>Log a finished game (no timer)</button>
  ` : `<div class="empty"><div class="e">🏜️</div>Tap the players at the table to begin.</div>`}`;
}

/* ----- live table ----- */
function liveView() {
  const L = S.live;
  return `
  <div class="clockbar">
    <div class="round">
      <span class="lbl">Round</span>
      <div class="ctl"><button class="mini" data-act="round-">−</button><b>${L.round}</b><button class="mini" data-act="round+">+</button></div>
    </div>
    <div class="clock ${liveRunning() ? '' : 'paused'}" id="clock">0:00</div>
    <div class="pausebox"><button class="btn ${liveRunning() ? '' : 'primary'}" data-act="pause">${liveRunning() ? '⏸ Pause' : '▶ Resume'}</button></div>
  </div>
  <div class="seats n${L.seats.length}">
    ${L.seats.map((s, i) => `
    <div class="seat ${L.active === i ? 'active' : ''}" style="--c:${SEAT_COLORS[i]}" data-act="setActive" data-i="${i}">
      <div class="who">${esc(pName(s.playerId))}</div>
      <div class="ldr">${esc(lName(s.leaderId))}</div>
      <div class="vp">
        <button data-act="vp-" data-i="${i}" aria-label="minus">−</button>
        <span class="${s.vp >= L.vpTarget ? 'hit' : ''}">${s.vp}</span>
        <button class="plus" data-act="vp+" data-i="${i}" aria-label="plus">+</button>
      </div>
      <div class="vpl">victory points</div>
      <div class="foot">
        <span>${L.active === i ? '<span class="turnflag">● THEIR TURN</span>' : `${s.turns} turns`}</span>
        <span>⏱ <span id="turn-${i}">0:00</span></span>
      </div>
    </div>`).join('')}
  </div>
  <div class="livebar">
    <button class="btn primary" data-act="next">Next turn ▶</button>
    <button class="btn danger" data-act="end">End game</button>
  </div>
  <p class="small muted" style="text-align:center">Tap a card to give that player the turn. Turn time is tracked per player.</p>`;
}

/* ----- end of game ----- */
function rankSeats(seats) {
  // Uprising tiebreakers: VP, then spice, solari, water, garrisoned troops.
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
      <tr style="--c:${SEAT_COLORS[i]}">
        <td><div class="pname">${esc(pName(s.playerId))}</div><div class="small muted">${esc(lName(s.leaderId))}</div></td>
        ${STAT_FIELDS.map(([f]) => `<td><input type="number" inputmode="numeric" min="0" value="${num(s[f])}" data-field="${f}" data-i="${i}"></td>`).join('')}
      </tr>`).join('')}
    </table>
    <p class="small muted">Ties are broken by spice → solari → water → troops in garrison.</p>
  </div>

  <div class="card">
    <div class="row">
      <span class="grow">Winner</span>
      <select data-change="winner">
        ${L.seats.map((s, i) => `<option value="${i}" ${i === winner ? 'selected' : ''}>${esc(pName(s.playerId))}${i === auto ? ' (by score)' : ''}</option>`).join('')}
      </select>
    </div>
    ${L.manual ? `
    <div class="row" style="margin-top:10px">
      <span class="grow">Game length (minutes)</span>
      <input type="number" inputmode="numeric" min="0" style="width:90px" value="${L.manualMinutes ?? ''}" data-field="manualMinutes">
    </div>
    <div class="row" style="margin-top:10px">
      <span class="grow">Rounds</span>
      <input type="number" inputmode="numeric" min="0" style="width:90px" value="${L.round}" data-field="round">
    </div>` : `
    <p class="muted small" style="margin:10px 0 0">⏱ ${clock(tRead(L.clock))} · ${L.round} rounds</p>`}
  </div>

  <div class="card">
    <label class="small muted">Notes (trash talk, house rules, who kingmade whom)</label>
    <textarea data-field="notes">${esc(L.notes || '')}</textarea>
  </div>

  <button class="btn primary big" data-act="saveGame">Save game 🏆</button>
  <div class="row" style="margin-top:10px">
    ${L.manual ? '' : '<button class="btn ghost grow" data-act="backToTable">← Back to table</button>'}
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

function statsView() {
  const st = computeStats();
  const n = S.games.length;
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
  if (n >= 2 && st.blowout && st.blowout.m > 0) facts.push(['💀', `Biggest stomp: <b>${esc(pName(st.blowout.g.seats[st.blowout.g.winner]?.playerId))}</b> won by ${st.blowout.m} VP on ${dateStr(st.blowout.g.endedAt)}`]);
  if (n >= 2 && st.closest && st.closest.g !== st.blowout?.g) facts.push(['🔪', `Closest finish: ${st.closest.m === 0 ? 'a dead tie on VP, settled by tiebreakers' : `${st.closest.m} VP`} (${dateStr(st.closest.g.endedAt)})`]);
  if (n >= 2 && st.longest) facts.push(['🐌', `Longest game: <b>${dur(st.longest.durationMs)}</b> on ${dateStr(st.longest.endedAt)}`]);
  if (slow && fast && slow !== fast) facts.push(['🧠', `Slowest thinker: <b>${esc(slow.p.name)}</b> at ${clock(slow.turnMs / slow.turns)} per turn. Fastest: <b>${esc(fast.p.name)}</b> at ${clock(fast.turnMs / fast.turns)}`]);
  if (picked && picked.games) facts.push(['🎭', `Most picked leader: <b>${esc(lName(picked.l.id))}</b> (${picked.games} game${picked.games === 1 ? '' : 's'})`]);

  return `
  <div class="kpis">
    <div class="kpi"><div class="v">${n}</div><div class="l">Games logged</div></div>
    <div class="kpi"><div class="v">${dur(st.totalMs)}</div><div class="l">Time on Arrakis</div></div>
    <div class="kpi"><div class="v">${n ? dur(st.totalMs / n) : '—'}</div><div class="l">Avg game</div></div>
    <div class="kpi"><div class="v">${players.reduce((a, x) => a + x.total, 0)}</div><div class="l">Wins all-time</div></div>
  </div>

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
function historyView() {
  if (!S.games.length) return `<div class="empty"><div class="e">📜</div>No games logged yet. Go play.</div>`;
  return S.games.slice().reverse().map(g => {
    const w = g.seats[g.winner];
    const ranked = rankSeats(g.seats);
    return `
    <details class="game">
      <summary>
        <div class="row"><span class="ttl grow">🏆 ${esc(pName(w?.playerId))} <span class="muted">as ${esc(lName(w?.leaderId))}</span></span><span class="small muted">${dur(g.durationMs)}</span></div>
        <div class="small muted">${dateStr(g.endedAt)} · ${g.seats.length} players · ${g.rounds} rounds · ${ranked.map(r => `${esc(pName(r.s.playerId))} ${num(r.s.vp)}`).join(' · ')}</div>
      </summary>
      <div class="body scroll-x">
        <table class="score-table">
          <tr><th>Player</th>${STAT_FIELDS.map(([, l]) => `<th>${l}</th>`).join('')}<th>⏱/turn</th></tr>
          ${ranked.map(({ s, i }) => `
          <tr style="--c:${SEAT_COLORS[i]}">
            <td><div class="pname">${esc(pName(s.playerId))}${i === g.winner ? ' 🏆' : ''}</div><div class="small muted">${esc(lName(s.leaderId))}</div></td>
            ${STAT_FIELDS.map(([f]) => `<td>${num(s[f])}</td>`).join('')}
            <td>${s.turns ? clock(s.turnMs / s.turns) : '—'}</td>
          </tr>`).join('')}
        </table>
        ${g.notes ? `<p>“${esc(g.notes)}”</p>` : ''}
        <button class="btn ghost small" data-act="deleteGame" data-id="${g.id}">Delete game</button>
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
      <input type="text" value="${esc(p.name)}" data-edit="player.name" data-id="${p.id}">
      <input type="number" min="0" inputmode="numeric" value="${p.legacyWins || 0}" data-edit="player.legacyWins" data-id="${p.id}">
      <button class="mini" data-act="delPlayer" data-id="${p.id}" aria-label="remove">✕</button>
    </div>`).join('')}
    <button class="btn ghost" style="margin-top:10px" data-act="addPlayer">＋ Add player</button>
  </div>

  <h2>Leaders</h2>
  <div class="card">
    <div class="row small muted"><span class="grow">Official name / table nickname</span><span style="width:64px;text-align:center">Legacy wins</span><span style="width:36px"></span></div>
    ${S.leaders.map(l => `
    <div class="list-item">
      <div class="grow" style="display:grid;gap:4px">
        <input type="text" value="${esc(l.name)}" data-edit="leader.name" data-id="${l.id}">
        <input type="text" placeholder="nickname (optional)" value="${esc(l.nick)}" data-edit="leader.nick" data-id="${l.id}">
      </div>
      <input type="number" min="0" inputmode="numeric" value="${l.legacyWins || 0}" data-edit="leader.legacyWins" data-id="${l.id}">
      <button class="mini" data-act="delLeader" data-id="${l.id}" aria-label="remove">✕</button>
    </div>`).join('')}
    <button class="btn ghost" style="margin-top:10px" data-act="addLeader">＋ Add leader (e.g. expansions)</button>
  </div>

  <h2>Data</h2>
  <div class="card">
    <p class="small muted" style="margin-top:0">Data is stored on this device only. Make one phone the official scorekeeper, or pass the backup file around.</p>
    <div class="row">
      <button class="btn" data-act="export">⬇ Export backup</button>
      <label class="btn">⬆ Import backup<input type="file" accept="application/json,.json" data-change="import" hidden></label>
      <button class="btn" data-act="exportCsv">⬇ Games as CSV</button>
    </div>
    <div class="row" style="margin-top:14px"><button class="btn danger" data-act="reset">Reset everything</button></div>
  </div>`;
}

/* ---------- actions ---------- */
function referenced(kind, id) {
  const key = kind === 'player' ? 'playerId' : 'leaderId';
  return S.games.some(g => g.seats.some(s => s[key] === id)) || !!S.live?.seats.some(s => s[key] === id);
}

function download(name, text, type) {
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

function newSeat(s) {
  return { playerId: s.playerId, leaderId: s.leaderId, vp: 0, spice: 0, solari: 0, water: 0, troops: 0, turns: 0, turn: { acc: 0, since: null } };
}

const actions = {
  togglePlayer({ id }) {
    const st = ensureSetup();
    const i = st.seats.findIndex(s => s.playerId === id);
    if (i >= 0) st.seats.splice(i, 1);
    else if (st.seats.length >= 6) return toast('Six seats max. Someone sits this one out.');
    else st.seats.push({ playerId: id, leaderId: '' });
  },
  addPlayerQuick() {
    const name = prompt('New player name?')?.trim();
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
  shuffleSeats() { shuffle(ensureSetup().seats); toast(`${pName(S.setup.seats[0]?.playerId)} goes first`); },
  'vpt-'() { const st = ensureSetup(); st.vpTarget = Math.max(1, st.vpTarget - 1); },
  'vpt+'() { const st = ensureSetup(); st.vpTarget++; },
  start() {
    const st = ensureSetup();
    S.live = { startedAt: now(), vpTarget: st.vpTarget, round: 1, active: null, clock: { acc: 0, since: now() }, seats: st.seats.map(newSeat) };
    setActive(0);
    keepAwake(true);
  },
  manual() {
    const st = ensureSetup();
    S.live = { manual: true, ending: true, startedAt: now(), vpTarget: st.vpTarget, round: 0, active: null, clock: { acc: 0, since: null }, seats: st.seats.map(newSeat) };
  },
  pause() {
    const L = S.live;
    if (liveRunning()) {
      tStop(L.clock);
      if (L.active != null) tStop(L.seats[L.active].turn);
      keepAwake(false);
    } else {
      tStart(L.clock);
      if (L.active != null) tStart(L.seats[L.active].turn);
      keepAwake(true);
    }
  },
  setActive({ i }) { setActive(+i); buzz(); },
  next() {
    const L = S.live;
    const n = L.seats.length;
    const nxt = L.active == null ? 0 : (L.active + 1) % n;
    setActive(nxt);
    buzz();
  },
  'round-'() { S.live.round = Math.max(1, S.live.round - 1); },
  'round+'() { S.live.round++; buzz(); },
  'vp-'({ i }) { const s = S.live.seats[i]; s.vp = Math.max(0, s.vp - 1); buzz(); },
  'vp+'({ i }) {
    const L = S.live, s = L.seats[i];
    s.vp++; buzz();
    if (s.vp === L.vpTarget) toast(`${pName(s.playerId)} hit ${L.vpTarget} VP. Game ends after this round.`);
  },
  end() {
    const L = S.live;
    tStop(L.clock);
    if (L.active != null) tStop(L.seats[L.active].turn);
    L.ending = true;
    keepAwake(false);
  },
  backToTable() {
    const L = S.live;
    L.ending = false;
    L.winnerOverride = null;
    tStart(L.clock);
    if (L.active != null) tStart(L.seats[L.active].turn);
    keepAwake(true);
  },
  discard() {
    if (!confirm('Throw this game away? Nothing will be recorded.')) return;
    S.live = null;
    keepAwake(false);
  },
  saveGame() {
    const L = S.live;
    const winner = L.winnerOverride ?? rankSeats(L.seats)[0].i;
    const durationMs = L.manual ? num(L.manualMinutes) * 60000 : tRead(L.clock);
    S.games.push({
      id: uid(), startedAt: L.startedAt, endedAt: now(), durationMs, rounds: num(L.round), vpTarget: L.vpTarget,
      manual: !!L.manual, winner, notes: (L.notes || '').trim(),
      seats: L.seats.map(s => ({
        playerId: s.playerId, leaderId: s.leaderId, vp: num(s.vp), spice: num(s.spice), solari: num(s.solari),
        water: num(s.water), troops: num(s.troops), turns: s.turns, turnMs: tRead(s.turn),
      })),
    });
    const w = L.seats[winner];
    S.live = null;
    S.setup = { seats: S.setup?.seats || [], vpTarget: L.vpTarget };
    tab = 'stats';
    toast(`🏆 ${pName(w.playerId)} wins as ${lName(w.leaderId)}. The spice must flow.`);
  },
  deleteGame({ id }) {
    if (!confirm('Delete this game permanently?')) return;
    S.games = S.games.filter(g => g.id !== id);
  },
  addPlayer() { S.players.push({ id: uid(), name: 'New player', legacyWins: 0 }); },
  addLeader() { S.leaders.push({ id: uid(), name: 'New leader', nick: '', legacyWins: 0 }); },
  delPlayer({ id }) {
    if (referenced('player', id)) return toast('This player has logged games. Rename them instead.');
    if (!confirm(`Remove ${pName(id)}?`)) return;
    S.players = S.players.filter(p => p.id !== id);
    if (S.setup) S.setup.seats = S.setup.seats.filter(s => s.playerId !== id);
  },
  delLeader({ id }) {
    if (referenced('leader', id)) return toast('This leader has logged games. Rename it instead.');
    if (!confirm(`Remove ${lFull(id)}?`)) return;
    S.leaders = S.leaders.filter(l => l.id !== id);
    if (S.setup) S.setup.seats.forEach(s => { if (s.leaderId === id) s.leaderId = ''; });
  },
  export() {
    download(`arrakis-ledger-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(S, null, 2), 'application/json');
  },
  exportCsv() {
    const rows = [['date', 'duration_min', 'rounds', 'player', 'leader', 'winner', ...STAT_FIELDS.map(([f]) => f), 'turns', 'avg_turn_sec']];
    for (const g of S.games) g.seats.forEach((s, i) => rows.push([
      new Date(g.endedAt).toISOString(), Math.round(g.durationMs / 60000), g.rounds, pName(s.playerId), lFull(s.leaderId),
      i === g.winner ? 1 : 0, ...STAT_FIELDS.map(([f]) => num(s[f])), s.turns || 0, s.turns ? Math.round(s.turnMs / s.turns / 1000) : '',
    ]));
    download('arrakis-ledger-games.csv', rows.map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n'), 'text/csv');
  },
  reset() {
    if (!confirm('Wipe ALL games and roster and go back to the starting legacy stats?')) return;
    if (!confirm('Seriously. Export a backup first if you care. Wipe it?')) return;
    S = seed();
    tab = 'stats';
  },
};

/* ---------- events ---------- */
document.addEventListener('click', e => {
  const t = e.target.closest('[data-tab],[data-act]');
  if (!t) return;
  if (t.dataset.tab) { tab = t.dataset.tab; render(); window.scrollTo(0, 0); return; }
  const fn = actions[t.dataset.act];
  if (!fn || t.disabled) return;
  e.stopPropagation();
  fn(t.dataset);
  save();
  render();
});

// Inputs that should NOT re-render on every keystroke (keeps focus while typing).
document.addEventListener('input', e => {
  const t = e.target;
  if (t.dataset.field && S.live) {
    const f = t.dataset.field;
    if (t.dataset.i != null) {
      S.live.seats[t.dataset.i][f] = num(t.value);
      if (f === 'vp' || STAT_FIELDS.some(([k]) => k === f)) refreshWinnerHint();
    } else S.live[f] = t.value;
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
  if (kind === 'seatLeader') { ensureSetup().seats[t.dataset.i].leaderId = t.value; }
  else if (kind === 'winner') { S.live.winnerOverride = +t.value; save(); return; }
  else if (kind === 'import') {
    const file = t.files[0];
    if (!file) return;
    file.text().then(txt => {
      const data = JSON.parse(txt);
      if (!Array.isArray(data.players) || !Array.isArray(data.games)) throw new Error('bad file');
      if (!confirm(`Replace everything on this device with the backup (${data.games.length} games)?`)) return;
      S = data; save(); render(); toast('Backup imported.');
    }).catch(() => toast('That file is not an Arrakis Ledger backup.'));
    return;
  }
  save();
  render();
});

/* ---------- clock tick ---------- */
function tick() {
  if (!S.live || S.live.ending) return;
  const c = document.getElementById('clock');
  if (c) c.textContent = clock(tRead(S.live.clock));
  S.live.seats.forEach((s, i) => {
    const el = document.getElementById(`turn-${i}`);
    if (el) el.textContent = clock(tRead(s.turn));
  });
}
setInterval(tick, 500);

if (S.live && liveRunning()) keepAwake(true);
render();

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
