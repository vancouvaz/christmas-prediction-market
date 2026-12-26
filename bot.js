'use strict';
/**
 * A player that predicts by itself. It uses the same doors as a phone, so it knows only what every player can see.
 *
 * Plan: when somebody moves a question far from its usual chance, it takes the other side with a few points,
 * and cashes out when other people have brought the chance back, or when it is going wrong. It never touches predictions that a person made by hand.
 *
 *   npm run bot              plays as "Robin"
 *   BOT_NAME="Zoe" npm run bot
 *   Ctrl-C                   stops it (its open predictions stay)
 */
const fs = require('fs');
const path = require('path');

const PLAN = Object.freeze({
  memory: 0.15,       // how fast the usual chance follows the last moves
  enterGap: 0.05,     // this far from the usual chance is a jump
  exitGap: 0.05,      // this close to it, the jump is over
  takeGain: 0.05,     // the jump is over and it is up this much: cash out
  bigGain: 0.4,       // up this much: cash out, whatever the chance is
  stopLoss: 0.45,     // down this much: cash out before it gets worse
  maxHoldMs: 25 * 60 * 1000,
  take: 0.7,          // this much of the jump
  minMoves: 2,        // a question needs a few moves before it has a usual chance
  minSize: 8,
  maxSize: 40,
  keepBack: 5,        // points it never uses
  maxOpen: 14,        // questions at the same time
});

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const num = (x, other = 0) => (Number.isFinite(Number(x)) ? Number(x) : other);

/** The game sends every move of a question as [time, chance]. */
function movesOf(m) {
  return (Array.isArray(m && m.history) ? m.history : [])
    .map((h) => (Array.isArray(h) ? { t: num(h[0]), p: num(h[1], NaN) } : { t: num(h && h.t), p: num(h && h.p, NaN) }))
    .filter((h) => Number.isFinite(h.p));
}

/** The usual chance: an average of all moves before the last one, where newer moves count more. */
function usualChance(moves, memory = PLAN.memory) {
  const list = moves.map((h) => h.p);
  if (!list.length) return null;
  let avg = list[0];
  for (let i = 1; i < list.length - 1; i += 1) avg = avg * (1 - memory) + list[i] * memory;
  return avg;
}

/** What this many shares pay right now, worked out like the game does it. */
function worth(m, side, shares) {
  const b = Math.max(1, num(m.b, 150));
  const cost = (y, n) => Math.max(y, n) + b * Math.log1p(Math.exp(-Math.abs(y - n) / b));
  const yes = num(m.qYes);
  const no = num(m.qNo);
  return Math.max(0, cost(yes, no) - (side === 'yes' ? cost(yes - shares, no) : cost(yes, no - shares)));
}

/**
 * The next thing to do, or null. At most one, so the board stays calm.
 * markets: as in /api/state. me: as in /api/me. mine: market id -> { side, amount, shares, chance, at }, what the bot itself holds.
 * The player may hold more there, bought by hand. The bot never counts or sells that part.
 * last: market id -> time of the bot's own last move there.
 * tips: market id -> 'yes' or 'no', what the player is sure of. The bot is never on the other side.
 */
function decide(markets, me, mine, last, now, plan = PLAN, tips = {}) {
  // Only yes or no questions. One with a list of names has no usual chance to compare with.
  const open = (Array.isArray(markets) ? markets : []).filter((m) => m && m.status === 'open' && !m.options);
  const held = new Map((me.positions || []).map((p) => [p.marketId, p]));

  for (const m of open) {
    const e = mine[m.id];
    const pos = held.get(m.id);
    if (!e || !pos || !(num(pos[e.side]) > 0)) continue;
    // Right after a buy the cash value is what was paid. So a gain or a loss here comes only from what other people did.
    const total = num(pos[e.side]);
    const shares = num(e.shares) > 0 ? Math.min(num(e.shares), total) : total;
    const cash = worth(m, e.side, shares);
    const gain = (cash - e.amount) / Math.max(1, e.amount);
    const p = num(m.pYes, 0.5);
    const usual = usualChance(movesOf(m), plan.memory);
    const left = usual === null ? 0 : e.side === 'yes' ? usual - p : p - usual; // how much of the jump is left
    const reason = tips[m.id] && tips[m.id] !== e.side ? 'you said ' + tips[m.id]
      : gain >= plan.bigGain ? 'big gain'
      : gain >= plan.takeGain && left <= plan.exitGap ? 'back to normal'
        : gain <= -plan.stopLoss ? 'went the wrong way'
          : now - e.at > plan.maxHoldMs ? 'waited long enough' : null;
    if (reason) return { action: 'sell', marketId: m.id, side: e.side, part: shares >= total - 0.01 ? 1 : shares / total, question: m.question, reason, won: cash - e.amount };
  }

  if (open.filter((m) => mine[m.id]).length >= plan.maxOpen) return null;
  const free = num(me.balance) - plan.keepBack;
  let best = null;
  for (const m of open) {
    if (mine[m.id]) continue;
    const history = movesOf(m);
    if (history.length <= plan.minMoves) continue;
    if (history[history.length - 1].t <= num(last[m.id])) continue; // nobody else moved it since
    const p = num(m.pYes, 0.5);
    const gap = p - usualChance(history, plan.memory);
    if (!(Math.abs(gap) >= plan.enterGap)) continue;
    if (tips[m.id] && tips[m.id] !== (gap > 0 ? 'no' : 'yes')) continue;
    if (!best || Math.abs(gap) > Math.abs(best.gap)) best = { m, gap, p };
  }
  if (!best) return null;
  // Take only a part of the jump, or its own points would bring the chance back and leave nothing to win.
  const goal = best.p - best.gap * plan.take;
  const half = num(best.m.b, 150) * (best.gap > 0 ? Math.log(best.p / goal) : Math.log((1 - best.p) / (1 - goal)));
  const amount = Math.floor(Math.min(free, plan.maxSize, half));
  if (amount < plan.minSize) return null;
  return { action: 'buy', marketId: best.m.id, side: best.gap > 0 ? 'no' : 'yes', amount, chance: best.p, question: best.m.question, reason: 'jumped ' + Math.round(Math.abs(best.gap) * 100) + (best.gap > 0 ? ' up' : ' down') };
}

module.exports = { decide, movesOf, usualChance, worth, PLAN };
if (require.main !== module) return;

// ---------------------------------------------------------------- playing

const BASE = 'http://127.0.0.1:' + clamp(Math.round(num(process.env.PORT, 3000)), 1, 65535);
const NAME = String(process.env.BOT_NAME || 'Robin').trim().slice(0, 20);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const FILE = path.join(DATA_DIR, 'bot.json');
const PAUSE = [num(process.env.BOT_MIN_MS, 2000), num(process.env.BOT_MAX_MS, 5000)]; // like a person, not like a machine
const log = (...args) => console.log(new Date().toLocaleTimeString(), ...args);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let memory = { name: NAME, id: null, token: null, mine: {}, last: {} };
try {
  const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  if (raw && raw.name === NAME) memory = { ...memory, ...raw };
} catch (_) { /* the first time */ }
function remember() {
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(memory), { mode: 0o600 });
  fs.renameSync(tmp, FILE);
}

async function call(url, body) {
  const res = await fetch(BASE + url, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', ...(memory.token ? { Cookie: 'pm=' + memory.token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(8000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || data.message || 'Error ' + res.status), { status: res.status });
  return { data, cookie: res.headers.get('set-cookie') };
}
/** The player may also be open on a phone, which gives it a new key. The save file on this Mac has the current one. */
function currentKey() {
  try {
    const saved = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'state.json'), 'utf8'));
    const pl = (saved.players || []).find((p) => p.id === memory.id);
    return pl ? pl.token : null;
  } catch (_) {
    return undefined; // the file is being written: try again later
  }
}
async function signIn() {
  if (memory.id) {
    const { data } = await call('/api/me');
    if (data.player && data.player.id === memory.id) return data.player;
    const key = currentKey();
    if (key === undefined) throw new Error('The save file is busy.');
    if (key === null) return null; // removed by the host, or a new game
    if (key === memory.token) throw new Error('A phone has just signed in. The new key is not saved yet.');
    memory.token = key;
    remember();
    const again = (await call('/api/me')).data.player;
    if (!again) throw new Error('The key has changed again.');
    return again;
  }
  const { data, cookie } = await call('/api/join', { name: NAME });
  memory.id = data.player.id;
  memory.token = /pm=([0-9a-f]+)/.exec(cookie || '')[1];
  remember();
  log('Joined as ' + NAME + ' with ' + data.player.balance + ' points.');
  return data.player;
}

/** data/tips.json: { "market id": "yes" or "no" }. It is read on every turn, so a change counts at once. */
function readTips() {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'tips.json'), 'utf8'));
    return Object.fromEntries(Object.entries(raw || {}).filter(([, side]) => side === 'yes' || side === 'no'));
  } catch (_) {
    return {}; // no tips, or the file is being written
  }
}
/** Remember its own move, so that it does not take it for one made by hand. */
function saw(data, id) {
  const p = ((data.player || {}).positions || []).find((x) => x.marketId === id);
  if (p && memory.seen) memory.seen[id] = num(p.spent) + num(p.got);
}

let isPaused; // said once, not on every turn
async function turn() {
  const me = await signIn();
  if (!me) return 'gone';
  const { markets, paused } = (await call('/api/state')).data;
  if (paused !== isPaused) {
    isPaused = paused;
    if (paused !== undefined) log(paused ? 'The host paused the game. No moves until it starts again.' : 'The game is on.');
  }
  if (paused) return 'paused';
  for (const id of Object.keys(memory.mine)) { // settled, removed, or cashed out by hand
    const m = markets.find((x) => x.id === id);
    const pos = (me.positions || []).find((p) => p.marketId === id);
    const e = memory.mine[id];
    const total = pos ? num(pos[e.side]) : 0;
    if (!m || m.status === 'resolved' || !(total > 0)) {
      delete memory.mine[id];
    } else if (!(num(e.shares) > 0)) {
      e.shares = total;
    } else if (total < e.shares - 0.01) { // a person cashed out some of the bot's part too: the rest starts again at today's value
      e.shares = total;
      e.amount = worth(m, e.side, total);
    }
  }
  // A jump that this player made by hand is not a mistake to trade against: wait until somebody else moves the question.
  const first = !memory.seen;
  if (first) memory.seen = {};
  for (const p of me.positions || []) {
    const sum = num(p.spent) + num(p.got);
    if (!first && Math.abs(sum - num(memory.seen[p.marketId])) > 0.01) memory.last[p.marketId] = Date.now();
    memory.seen[p.marketId] = sum;
  }
  const next = decide(markets, me, memory.mine, memory.last, Date.now(), PLAN, readTips());
  if (next) {
    const key = 'bot' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8); // the same one is never counted twice
    if (next.action === 'buy') {
      const { data } = await call('/api/buy', { marketId: next.marketId, side: next.side, amount: next.amount, key });
      memory.mine[next.marketId] = { side: next.side, amount: next.amount, shares: num(data.shares), chance: next.chance, at: Date.now() };
      saw(data, next.marketId);
      log('In:  ' + next.side + ', ' + next.amount + ' points. ' + next.question + ' (' + next.reason + ')');
    } else {
      const { data } = await call('/api/sell', { marketId: next.marketId, side: next.side, key, ...(next.part < 1 ? { part: next.part } : {}) });
      saw(data, next.marketId);
      delete memory.mine[next.marketId];
      log('Out: ' + (next.won >= 0 ? '+' : '') + Math.round(next.won) + ' points. ' + next.question + ' (' + next.reason + ')');
    }
    memory.last[next.marketId] = Date.now() + 1000;
  }
  remember();
  return 'ok';
}

(async () => {
  log('The bot plays as ' + NAME + '. Ctrl-C stops it.');
  for (;;) {
    try {
      if ((await turn()) === 'gone') {
        log(NAME + ' is no longer in the game, so the bot stops. Delete data/bot.json to let it join again.');
        return;
      }
    } catch (err) {
      log('Waiting: ' + err.message); // a restart of the game, or a question that has just closed
    }
    await sleep(PAUSE[0] + Math.random() * Math.max(0, PAUSE[1] - PAUSE[0]));
  }
})();
