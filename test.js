'use strict';

/* End-to-end check: starts the real server on a spare port with a throwaway data folder,
   plays a short game over HTTP and checks the money adds up. Run with: npm test */

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

const PORT = 3900 + Math.floor(Math.random() * 90);
const BASE = `http://127.0.0.1:${PORT}`;
const PIN = '424242';
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xmas-market-test-'));

let child = null;
let passed = 0;

function startServer() {
  child = spawn(process.execPath, [path.join(__dirname, 'server.js')], {
    env: { ...process.env, PORT: String(PORT), DATA_DIR: dataDir, ADMIN_PIN: PIN },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', (d) => process.stderr.write(d));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('server did not start in 8s')), 8000);
    child.stdout.on('data', (d) => {
      if (String(d).includes('Phones join')) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.on('exit', (code) => reject(new Error('server exited early with code ' + code)));
  });
}
function stopServer() {
  return new Promise((resolve) => {
    if (!child || child.exitCode !== null) return resolve();
    child.removeAllListeners('exit');
    child.on('exit', resolve);
    child.kill('SIGTERM');
  });
}

async function call(pathname, { body, cookie, pin, method, raw, type } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = type || 'application/json';
  if (cookie) headers.Cookie = cookie;
  if (pin) headers['X-Admin-Pin'] = pin;
  const res = await fetch(BASE + pathname, {
    method: method || (body !== undefined ? 'POST' : 'GET'),
    headers,
    body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
  });
  let data = null;
  try { data = await res.json(); } catch (_) { /* not JSON */ }
  const setCookie = res.headers.get('set-cookie');
  return { status: res.status, data, cookie: setCookie ? setCookie.split(';')[0] : null };
}
const admin = (action) => call('/api/admin/market', { body: action, pin: PIN });

async function check(name, fn) {
  await fn();
  passed += 1;
  console.log('  ok  ' + name);
}
const near = (a, b, eps = 0.02) => Math.abs(a - b) <= eps;

async function main() {
  await startServer();
  let maya, dad, ivy, marketId, pendingId;

  await check('pages and QR code are served', async () => {
    for (const p of ['/', '/tv', '/admin', '/app.css', '/shared.js', '/play.js', '/tv.js', '/admin.js']) {
      const res = await fetch(BASE + p);
      assert.strictEqual(res.status, 200, p);
      assert.ok((await res.text()).length > 200, p + ' is not empty');
    }
    const qr = await fetch(BASE + '/qr.svg');
    assert.strictEqual(qr.status, 200);
    assert.ok((await qr.text()).includes('<svg'));
    assert.strictEqual((await fetch(BASE + '/../server.js')).status, 404);
    assert.strictEqual((await fetch(BASE + '/server.js')).status, 404);
    assert.strictEqual((await fetch(BASE + '/data/state.json')).status, 404);
  });

  await check('players join, names are unique, bad names are refused', async () => {
    const a = await call('/api/join', { body: { name: '  Maya  ' } });
    assert.strictEqual(a.status, 200);
    assert.strictEqual(a.data.player.name, 'Maya');
    assert.strictEqual(a.data.player.balance, 1000);
    maya = a.cookie;
    assert.ok(/^pm=[0-9a-f]{48}$/.test(maya));
    dad = (await call('/api/join', { body: { name: 'Dad' } })).cookie;
    ivy = (await call('/api/join', { body: { name: 'Ivy' } })).cookie;
    assert.strictEqual((await call('/api/join', { body: { name: 'maya' } })).status, 409);
    assert.strictEqual((await call('/api/join', { body: { name: '   ' } })).status, 400);
    assert.strictEqual((await call('/api/join', { body: { name: 42 } })).status, 400);
    const again = await call('/api/join', { body: { name: 'Someone else' }, cookie: maya });
    assert.strictEqual(again.data.player.name, 'Maya', 'a phone that already joined keeps its player');
    const html = await call('/api/join', { body: { name: '<img src=x onerror=alert(1)>' } });
    assert.strictEqual(html.status, 200, 'odd names are stored as plain text');
  });

  await check('bad requests are refused cleanly', async () => {
    assert.strictEqual((await call('/api/buy', { body: '{nope', raw: true, cookie: maya })).status, 400);
    assert.strictEqual((await call('/api/buy', { body: 'a=1', raw: true, type: 'text/plain', cookie: maya })).status, 415);
    assert.strictEqual((await call('/api/buy', { body: { pad: 'x'.repeat(20000) }, cookie: maya })).status, 413);
    assert.strictEqual((await call('/api/buy', { body: { marketId: '__proto__', side: 'yes', amount: 5 }, cookie: maya })).status, 404);
    assert.strictEqual((await call('/api/buy', { body: { marketId: 'm_00000000', side: 'yes', amount: 5 } })).status, 401);
    assert.strictEqual((await call('/api/nope', { body: {} })).status, 404);
    assert.strictEqual((await call('/api/state', { method: 'DELETE' })).status, 405);
  });

  await check('admin needs the PIN', async () => {
    assert.strictEqual((await call('/api/admin/state')).status, 401);
    assert.strictEqual((await call('/api/admin/state', { pin: '000000' })).status, 401);
    assert.strictEqual((await call('/api/admin/market', { body: { action: 'create', question: 'Should not work at all?' } })).status, 401);
    assert.strictEqual((await call('/api/admin/state', { pin: PIN })).status, 200);
  });

  await check('a question waits for approval and is hidden until then', async () => {
    assert.strictEqual((await call('/api/ask', { body: { question: 'short' }, cookie: maya })).status, 400);
    const asked = await call('/api/ask', { body: { question: 'Will Grandpa wear a tracksuit before dinner?' }, cookie: maya });
    assert.strictEqual(asked.status, 200);
    assert.strictEqual(asked.data.player.questions.length, 1);
    assert.strictEqual((await call('/api/ask', { body: { question: 'will grandpa wear a tracksuit before dinner?' }, cookie: dad })).status, 409);
    const pub = (await call('/api/state')).data;
    assert.strictEqual(pub.markets.length, 0);
    assert.strictEqual(pub.pendingCount, 1);
    const adm = (await call('/api/admin/state', { pin: PIN })).data;
    pendingId = adm.pending[0].id;
    assert.strictEqual((await call('/api/buy', { body: { marketId: pendingId, side: 'yes', amount: 5 }, cookie: dad })).status, 409);
    const ok = await admin({ action: 'approve', id: pendingId, question: 'Will Grandpa wear a tracksuit before dinner is served?' });
    assert.strictEqual(ok.status, 200);
    marketId = pendingId;
    const live = (await call('/api/state')).data.markets[0];
    assert.strictEqual(live.status, 'open');
    assert.strictEqual(live.pYes, 0.5);
    assert.ok(live.question.endsWith('is served?'));
  });

  await check('bets move the odds and never overdraw', async () => {
    const b1 = await call('/api/buy', { body: { marketId, side: 'yes', amount: 100 }, cookie: maya });
    assert.strictEqual(b1.status, 200);
    assert.strictEqual(b1.data.player.balance, 900);
    assert.ok(b1.data.shares > 100, 'buying below 100% gives more shares than points');
    const after = (await call('/api/state')).data.markets[0];
    assert.ok(after.pYes > 0.5 && after.pYes < 1);
    assert.strictEqual(after.volume, 100);
    assert.strictEqual(after.traders, 1);

    const b2 = await call('/api/buy', { body: { marketId, side: 'no', amount: 250 }, cookie: dad });
    assert.strictEqual(b2.status, 200);
    assert.ok((await call('/api/state')).data.markets[0].pYes < after.pYes);

    for (const amount of [0, -5, 0.4, 'abc', null, 1e9, Infinity]) {
      const bad = await call('/api/buy', { body: { marketId, side: 'yes', amount }, cookie: ivy });
      assert.strictEqual(bad.status, 400, 'amount ' + amount);
    }
    assert.strictEqual((await call('/api/buy', { body: { marketId, side: 'maybe', amount: 5 }, cookie: ivy })).status, 400);
    assert.strictEqual((await call('/api/buy', { body: { marketId, side: 'yes', amount: 1001 }, cookie: ivy })).status, 400);
    const me = (await call('/api/me', { cookie: ivy })).data.player;
    assert.strictEqual(me.balance, 1000, 'refused bets cost nothing');
  });

  await check('cash out returns less than a round trip costs', async () => {
    const buy = await call('/api/buy', { body: { marketId, side: 'yes', amount: 200 }, cookie: ivy });
    assert.strictEqual(buy.data.player.balance, 800);
    const sell = await call('/api/sell', { body: { marketId, side: 'yes' }, cookie: ivy });
    assert.strictEqual(sell.status, 200);
    assert.ok(sell.data.proceeds <= 200 && sell.data.proceeds > 199, 'proceeds ' + sell.data.proceeds);
    assert.ok(near(sell.data.player.balance, 800 + sell.data.proceeds));
    assert.strictEqual((await call('/api/sell', { body: { marketId, side: 'yes' }, cookie: ivy })).status, 400);
  });

  await check('cash out a part, and the rest stays in', async () => {
    const start = (await call('/api/me', { cookie: ivy })).data.player.balance;
    const sell = (part) => call('/api/sell', { body: { marketId, side: 'yes', part }, cookie: ivy });
    const mine = async () => (await call('/api/me', { cookie: ivy })).data.player.positions.find((p) => p.marketId === marketId);
    const bought = (await call('/api/buy', { body: { marketId, side: 'yes', amount: 200 }, cookie: ivy })).data.shares;
    for (const bad of [0, -0.5, 1.01, 2, '0.5', 'half', true, [0.5], {}]) assert.strictEqual((await sell(bad)).status, 400, 'part ' + JSON.stringify(bad));
    assert.ok(near((await mine()).yes, bought), 'refused parts change nothing');

    const half = await sell(0.5);
    assert.strictEqual(half.status, 200);
    assert.ok(near((await mine()).yes, bought / 2), 'half is left');
    assert.ok(near(half.data.left, bought / 2));
    assert.ok(half.data.proceeds > 100, 'the first half goes at the better price');
    const quarter = await sell(0.25);
    assert.ok(near((await mine()).yes, bought * 0.375));
    const body = { marketId, side: 'yes', part: 0.5, key: 'partkey123' };
    const once = await call('/api/sell', { body, cookie: ivy });
    const again = await call('/api/sell', { body, cookie: ivy });
    assert.strictEqual(again.data.proceeds, once.data.proceeds);
    assert.ok(near((await mine()).yes, bought * 0.1875), 'the same request counts once');
    const rest = await sell(undefined); // a page without the choice cashes out all of it
    assert.strictEqual((await mine()).yes, 0);
    const total = half.data.proceeds + quarter.data.proceeds + once.data.proceeds + rest.data.proceeds;
    assert.ok(total <= 200 && total > 199.9, 'parts pay the same as all at once: ' + total);
    assert.ok(near((await call('/api/me', { cookie: ivy })).data.player.balance, start - 200 + total));
  });

  await check('cash out a typed amount', async () => {
    const sell = (more) => call('/api/sell', { body: { marketId, side: 'yes', ...more }, cookie: ivy });
    const me = async () => (await call('/api/me', { cookie: ivy })).data.player;
    const mine = (pl) => pl.positions.find((p) => p.marketId === marketId);
    await call('/api/buy', { body: { marketId, side: 'yes', amount: 200 }, cookie: ivy });
    const start = await me();
    for (const bad of [0, -5, 0.5, '50', true, 1e9, [50], {}]) assert.strictEqual((await sell({ points: bad })).status, 400, 'points ' + JSON.stringify(bad));
    assert.strictEqual((await sell({ points: 50, part: 0.5 })).status, 400);
    assert.strictEqual((await sell({ points: 201 })).status, 400, 'more than it is worth');
    assert.deepStrictEqual(await me(), start, 'refused amounts change nothing');
    const some = await sell({ points: 50 });
    assert.ok(near(some.data.proceeds, 50, 0.0101), 'pays what was typed: ' + some.data.proceeds);
    let now = await me();
    assert.ok(near(now.balance, start.balance + some.data.proceeds));
    assert.ok(near(mine(now).cashYes, 150), 'the rest is still worth 150: ' + mine(now).cashYes);
    const rest = await sell({ points: Math.round(mine(now).cashYes) }); // the page shows whole points
    now = await me();
    assert.strictEqual(mine(now).yes, 0, 'the whole amount on the screen means all of it');
    assert.ok(some.data.proceeds + rest.data.proceeds <= 200);
  });

  await check('feature, close and reopen', async () => {
    assert.strictEqual((await admin({ action: 'highlight', id: marketId, on: true })).status, 200);
    assert.strictEqual((await call('/api/state')).data.markets[0].highlighted, true);
    await admin({ action: 'close', id: marketId });
    assert.strictEqual((await call('/api/buy', { body: { marketId, side: 'yes', amount: 5 }, cookie: ivy })).status, 409);
    assert.strictEqual((await call('/api/sell', { body: { marketId, side: 'yes' }, cookie: maya })).status, 409);
    await admin({ action: 'reopen', id: marketId });
    assert.strictEqual((await call('/api/buy', { body: { marketId, side: 'yes', amount: 5 }, cookie: ivy })).status, 200);
  });

  await check('a pause stops every prediction and cash-out, holds through a restart, and ends cleanly', async () => {
    const pause = (on) => call('/api/admin/settings', { body: { paused: on }, pin: PIN });
    const buy = (key) => call('/api/buy', { body: { marketId, side: 'yes', amount: 5, ...(key ? { key } : {}) }, cookie: ivy });
    const pub = async () => (await call('/api/state')).data;
    assert.strictEqual((await pub()).paused, false, 'on at first');
    assert.strictEqual((await call('/api/admin/settings', { body: { paused: true } })).status, 401, 'only the host can pause');
    assert.strictEqual((await call('/api/admin/settings', { body: { paused: true }, cookie: ivy })).status, 401);
    const early = await buy('pausekey1');
    const start = (await call('/api/me', { cookie: ivy })).data.player;
    const price = (await pub()).markets.find((m) => m.id === marketId).pYes;

    assert.strictEqual((await pause(true)).data.settings.paused, true);
    assert.strictEqual((await pub()).paused, true);
    const no = await buy();
    assert.strictEqual(no.status, 409);
    assert.ok(/paused/i.test(no.data.error), 'says why: ' + no.data.error);
    for (const more of [{}, { part: 0.5 }, { points: 1 }]) {
      assert.strictEqual((await call('/api/sell', { body: { marketId, side: 'yes', ...more }, cookie: ivy })).status, 409);
    }
    const again = await buy('pausekey1'); // the answer to an earlier prediction got lost: it still counts, once
    assert.strictEqual(again.data.shares, early.data.shares);
    assert.deepStrictEqual((await call('/api/me', { cookie: ivy })).data.player, start, 'nothing moved');
    assert.strictEqual((await pub()).markets.find((m) => m.id === marketId).pYes, price);

    // The host can still run the game, and other settings do not end the pause.
    const extra = await admin({ action: 'create', question: 'Will the pause hold?' });
    assert.strictEqual(extra.status, 200);
    const id = (await pub()).markets.find((m) => m.question === 'Will the pause hold?').id;
    assert.strictEqual((await call('/api/buy', { body: { marketId: id, side: 'no', amount: 5 }, cookie: ivy })).status, 409, 'a new question is paused too');
    assert.strictEqual((await admin({ action: 'resolve', id, outcome: 'yes' })).status, 200);
    assert.strictEqual((await admin({ action: 'delete', id })).status, 200);
    assert.strictEqual((await call('/api/admin/settings', { body: { sound: false, joinOpen: true }, pin: PIN })).data.settings.paused, true);

    await stopServer();
    await startServer();
    assert.strictEqual((await pub()).paused, true, 'still paused after a restart');
    assert.strictEqual((await buy()).status, 409);
    for (const odd of ['true', 1, null, {}]) assert.strictEqual((await pause(odd)).data.settings.paused, false, 'only a real yes pauses');
    await pause(false);
    assert.strictEqual((await buy()).status, 200);
  });

  await check('settle pays winners, undo takes it back, and a second settle pays the other side', async () => {
    const before = (await call('/api/admin/state', { pin: PIN })).data.players;
    const bal = (list, name) => list.find((p) => p.name === name).balance;
    const mayaShares = (await call('/api/me', { cookie: maya })).data.player.positions[0].yes;
    const dadShares = (await call('/api/me', { cookie: dad })).data.player.positions[0].no;

    assert.strictEqual((await admin({ action: 'resolve', id: marketId, outcome: 'banana' })).status, 400);
    const yes = (await admin({ action: 'resolve', id: marketId, outcome: 'yes' })).data;
    assert.ok(near(bal(yes.players, 'Maya'), bal(before, 'Maya') + mayaShares));
    assert.strictEqual(bal(yes.players, 'Dad'), bal(before, 'Dad'));
    assert.strictEqual((await admin({ action: 'resolve', id: marketId, outcome: 'no' })).status, 409, 'cannot settle twice');
    assert.strictEqual((await call('/api/buy', { body: { marketId, side: 'yes', amount: 5 }, cookie: ivy })).status, 409);

    const undone = (await admin({ action: 'unresolve', id: marketId })).data;
    assert.ok(near(bal(undone.players, 'Maya'), bal(before, 'Maya')));

    const no = (await admin({ action: 'resolve', id: marketId, outcome: 'no' })).data;
    assert.ok(near(bal(no.players, 'Dad'), bal(before, 'Dad') + dadShares));
    assert.ok(near(bal(no.players, 'Maya'), bal(before, 'Maya')));
  });

  await check('a wrong answer can be changed in one step, and the points end up as if it was right at once', async () => {
    const state = async () => (await call('/api/admin/state', { pin: PIN })).data;
    const points = (d) => Object.fromEntries(d.players.map((p) => [p.name, p.balance]));
    const made = await admin({ action: 'create', question: 'Will the wrong answer be fixed?' });
    const id = made.data.markets.find((m) => m.question.startsWith('Will the wrong')).id;
    const other = (await admin({ action: 'create', question: 'Will the won points be used again?' })).data.markets.find((m) => m.question.startsWith('Will the won')).id;
    await call('/api/buy', { body: { marketId: id, side: 'yes', amount: 90 }, cookie: maya });
    await call('/api/buy', { body: { marketId: id, side: 'no', amount: 60 }, cookie: ivy });
    await call('/api/buy', { body: { marketId: id, side: 'yes', amount: 25 }, cookie: ivy });
    const open = points(await state());

    assert.strictEqual((await admin({ action: 'change-result', id, outcome: 'yes' })).status, 409, 'there is no answer to change yet');
    await admin({ action: 'resolve', id, outcome: 'no' });
    const right = points(await state());
    await admin({ action: 'unresolve', id });
    assert.deepStrictEqual(points(await state()), open, 'an undo gives everybody exactly the points from before');
    assert.strictEqual((await call('/api/state')).data.markets.find((m) => m.id === id).status, 'open', 'it was open, so it is open again');

    await admin({ action: 'resolve', id, outcome: 'yes' });
    assert.strictEqual((await admin({ action: 'change-result', id, outcome: 'yes' })).status, 409, 'already the answer');
    assert.strictEqual((await admin({ action: 'change-result', id, outcome: 'maybe' })).status, 400);
    const winner = (await state()).players.find((p) => p.name === 'Maya').balance;
    assert.strictEqual((await call('/api/buy', { body: { marketId: other, side: 'yes', amount: Math.floor(winner) }, cookie: maya })).status, 200);
    await admin({ action: 'change-result', id, outcome: 'void' });
    await admin({ action: 'change-result', id, outcome: 'no' });
    await admin({ action: 'resolve', id: other, outcome: 'void' }); // the points that were used again come back
    const fixed = points(await state());
    for (const name of Object.keys(right)) assert.ok(near(fixed[name], right[name], 0.02), name + ' has ' + fixed[name] + ', not ' + right[name]);
    assert.strictEqual((await call('/api/state')).data.markets.find((m) => m.id === id).outcome, 'no');

    await admin({ action: 'unresolve', id });
    await admin({ action: 'close', id });
    await admin({ action: 'resolve', id, outcome: 'yes' });
    await admin({ action: 'unresolve', id });
    assert.strictEqual((await call('/api/state')).data.markets.find((m) => m.id === id).status, 'closed', 'it was closed, so it stays closed');
    await admin({ action: 'resolve', id, outcome: 'void' });
  });

  await check('calling a market off refunds every bet', async () => {
    const made = await admin({ action: 'create', question: 'Will it snow before the day is over?' });
    const id = made.data.markets.find((m) => m.question.startsWith('Will it snow')).id;
    const start = (await call('/api/me', { cookie: maya })).data.player.balance;
    await call('/api/buy', { body: { marketId: id, side: 'yes', amount: 300 }, cookie: maya });
    await call('/api/buy', { body: { marketId: id, side: 'no', amount: 120 }, cookie: maya });
    await call('/api/sell', { body: { marketId: id, side: 'no' }, cookie: maya });
    assert.strictEqual((await admin({ action: 'delete', id })).status, 409, 'a market with bets cannot just be removed');
    await admin({ action: 'resolve', id, outcome: 'void' });
    assert.ok(near((await call('/api/me', { cookie: maya })).data.player.balance, start, 0.03));
  });

  await check('a closing time shuts betting by itself', async () => {
    assert.strictEqual((await admin({ action: 'create', question: 'Will this one close on time?', closesAt: Date.now() - 1000 })).status, 400);
    const made = await admin({ action: 'create', question: 'Will this one close on time?', closesAt: Date.now() + 6500 });
    assert.strictEqual(made.status, 200);
    const id = made.data.markets.find((m) => m.question.startsWith('Will this one')).id;
    assert.strictEqual((await call('/api/buy', { body: { marketId: id, side: 'yes', amount: 10 }, cookie: dad })).status, 200);
    await new Promise((r) => setTimeout(r, 7800));
    assert.strictEqual((await call('/api/buy', { body: { marketId: id, side: 'yes', amount: 10 }, cookie: dad })).status, 409);
    assert.strictEqual((await call('/api/state')).data.markets.find((m) => m.id === id).status, 'closed');
  });

  await check('prize split adds up to the pool exactly', async () => {
    for (const mode of ['places', 'balance', 'profit']) {
      const res = await call('/api/admin/settings', { body: { payoutMode: mode, prizePool: 100 }, pin: PIN });
      const cents = res.data.players.reduce((s, p) => s + Math.round(p.payout * 100), 0);
      assert.strictEqual(cents, 10000, mode + ' mode pays ' + cents + ' cents');
      assert.ok(res.data.players.every((p) => p.payout >= 0));
    }
    const capped = await call('/api/admin/settings', { body: { prizePool: 5000, startBalance: -4, tvView: 'nonsense' }, pin: PIN });
    assert.strictEqual(capped.data.settings.prizePool, 100, 'pool is capped at 100');
    assert.strictEqual(capped.data.settings.startBalance, 10);
    assert.strictEqual(capped.data.settings.tvView, 'auto');
    await call('/api/admin/settings', { body: { startBalance: 1000, payoutMode: 'balance' }, pin: PIN });
  });

  await check('the top three by points win the prize, and equal points share', async () => {
    for (const name of ['Tie One', 'Tie Two']) assert.strictEqual((await call('/api/join', { body: { name } })).status, 200);
    const res = await call('/api/admin/settings', { body: { payoutMode: 'places', prizePool: 100 }, pin: PIN });
    const rows = res.data.players;
    assert.ok(rows.length >= 4, 'the test needs at least four players');
    assert.deepStrictEqual((await call('/api/state')).data.prizes, [50, 30, 20]);
    assert.ok(rows.some((r, i) => i > 0 && rows[i - 1].points === r.points), 'two new players have the same points');
    const ladder = [5000, 3000, 2000];
    const cents = (list) => list.map((r) => Math.round(r.payout * 100));
    for (let i = 0; i < rows.length;) {
      let j = i;
      while (j < rows.length && rows[j].points === rows[i].points) j += 1;
      const group = rows.slice(i, j);
      assert.ok(i === 0 || rows[i - 1].points > rows[i].points, 'the list is in order of points');
      assert.ok(group.every((r) => r.place === i + 1), 'equal points share place ' + (i + 1));
      const want = ladder.slice(i, j).reduce((sum, c) => sum + c, 0);
      assert.strictEqual(cents(group).reduce((sum, c) => sum + c, 0), want, 'places ' + (i + 1) + ' to ' + j + ' pay ' + want + ' cents');
      assert.ok(Math.max(...cents(group)) - Math.min(...cents(group)) <= 1, 'a tie is shared evenly');
      i = j;
    }
    const odd = await call('/api/admin/settings', { body: { prizePool: 33.33 }, pin: PIN });
    assert.strictEqual(cents(odd.data.players).reduce((sum, c) => sum + c, 0), 3333, 'an odd pool still adds up');
    await call('/api/admin/settings', { body: { prizePool: 100, payoutMode: 'balance' }, pin: PIN });
  });

  await check('player tools: adjust, rejoin, remove', async () => {
    const list = (await call('/api/admin/state', { pin: PIN })).data.players;
    const ivyRow = list.find((p) => p.name === 'Ivy');
    const up = await call('/api/admin/player', { body: { action: 'adjust', id: ivyRow.id, delta: 100 }, pin: PIN });
    assert.ok(near(up.data.players.find((p) => p.name === 'Ivy').balance, ivyRow.balance + 100));
    await call('/api/admin/player', { body: { action: 'rejoin', id: ivyRow.id }, pin: PIN });
    const back = await call('/api/join', { body: { name: 'ivy' } });
    assert.strictEqual(back.status, 200);
    assert.ok(near(back.data.player.balance, ivyRow.balance + 100), 'rejoining keeps the points');
    assert.strictEqual((await call('/api/me', { cookie: ivy })).data.player, null, 'the old phone is signed out');
    await call('/api/admin/player', { body: { action: 'remove', id: ivyRow.id }, pin: PIN });
    assert.strictEqual((await call('/api/me', { cookie: back.cookie })).data.player, null);
    assert.strictEqual((await call('/api/admin/player', { body: { action: 'remove', id: 'p_zzzzzzzz' }, pin: PIN })).status, 404);
  });

  await check('categories fit the words, the host can change them, and notes stay with the host', async () => {
    assert.strictEqual((await admin({ action: 'create', question: 'Will the turkey be ready for dinner?' })).status, 200);
    const find = async () => (await call('/api/admin/state', { pin: PIN })).data.markets.find((m) => m.question.startsWith('Will the turkey'));
    const m = await find();
    assert.strictEqual(m.category, 'food');
    assert.strictEqual((await admin({ action: 'category', id: m.id, category: 'nonsense' })).status, 400);
    assert.strictEqual((await admin({ action: 'desk-note', note: 'SECRETNOTE close the turkey at 5' })).status, 200);
    assert.strictEqual((await admin({ action: 'category', id: m.id, category: 'gifts' })).status, 200);
    assert.strictEqual((await call('/api/admin/market', { body: { action: 'note', id: m.id, note: 'x' }, pin: '000000' })).status, 401);
    assert.strictEqual((await admin({ action: 'note', id: m.id, note: 'SECRETNOTE oven is off\nlean no' })).status, 200);
    for (const who of [undefined, maya]) {
      for (const page of ['/api/state', '/api/me']) {
        assert.ok(!JSON.stringify((await call(page, { cookie: who })).data).includes('SECRETNOTE'), 'the note is for the host only');
      }
    }
    await stopServer();
    await startServer();
    const after = await find();
    assert.strictEqual(after.note, 'SECRETNOTE oven is off\nlean no');
    assert.strictEqual(after.category, 'gifts');
    assert.strictEqual((await call('/api/admin/state', { pin: PIN })).data.deskNote, 'SECRETNOTE close the turkey at 5');
    assert.strictEqual((await admin({ action: 'desk-note', note: '' })).status, 200);
    assert.strictEqual((await admin({ action: 'delete', id: m.id })).status, 200);
  });

  await check('new questions from the phones get a category at once', async () => {
    const wanted = {
      'Will Priya beef (aka banter) with Theo tonight?': 'drama',
      'Will Dad fist bump Sam when he walks through the door?': 'people',
      'Will Ellie sit beside Mom & Dad during Dinner?': 'people',
      'Will Uncle Sam nap before dinner?': 'sleep',
      'Will Grandma open her present first?': 'gifts',
    };
    for (const question of Object.keys(wanted)) {
      assert.strictEqual((await call('/api/ask', { body: { question }, cookie: maya })).status, 200, question);
      const row = (await call('/api/admin/state', { pin: PIN })).data.pending.find((q) => q.question === question);
      assert.strictEqual(row.category, wanted[question], question);
      assert.strictEqual(row.unsorted, false);
      assert.strictEqual((await admin({ action: 'delete', id: row.id })).status, 200);
    }
    await call('/api/ask', { body: { question: 'Will xyzzy plugh frobnicate?' }, cookie: maya });
    const odd = (await call('/api/admin/state', { pin: PIN })).data.pending.find((q) => q.question.includes('xyzzy'));
    assert.deepStrictEqual([odd.category, odd.unsorted], ['other', true], 'the host is asked to choose');
    await admin({ action: 'category', id: odd.id, category: 'other' });
    assert.strictEqual((await call('/api/admin/state', { pin: PIN })).data.pending.find((q) => q.id === odd.id).unsorted, false);
    await admin({ action: 'delete', id: odd.id });
  });

  await check('cashed-out points no longer count as in play for the host', async () => {
    await admin({ action: 'create', question: 'Will the doorbell ring thrice?' });
    const find = async () => (await call('/api/admin/state', { pin: PIN })).data.markets.find((m) => m.question.includes('doorbell'));
    const m = await find();
    await call('/api/buy', { body: { marketId: m.id, side: 'no', amount: 10 }, cookie: maya });
    const sold = await call('/api/sell', { body: { marketId: m.id, side: 'no' }, cookie: maya });
    assert.strictEqual(sold.status, 200, JSON.stringify(sold.data));
    const now = await find();
    assert.deepStrictEqual([now.inPlay, now.holders, now.paysNo], [0, 0, 0]);
    await admin({ action: 'delete', id: m.id });
  });

  await check('the host sees what each answer pays out', async () => {
    assert.strictEqual((await admin({ action: 'create', question: 'Will the kettle whistle twice?' })).status, 200);
    const find = async () => (await call('/api/admin/state', { pin: PIN })).data.markets.find((m) => m.question.includes('kettle'));
    const m = await find();
    const b = await call('/api/buy', { body: { marketId: m.id, side: 'yes', amount: 10 }, cookie: maya });
    assert.strictEqual(b.status, 200);
    const now = await find();
    assert.ok(now.paysYes > 10 && now.paysNo === 0);
    assert.deepStrictEqual([now.inPlay, now.holders], [10, 1]);
    const holder = (await call('/api/admin/state', { pin: PIN })).data.players.find((p) => p.holdings.some((h) => h.marketId === m.id));
    const held = holder.holdings.find((h) => h.marketId === m.id);
    assert.deepStrictEqual([held.inPlay, held.paysYes, held.paysNo], [10, now.paysYes, 0], 'the host sees what a player picked');
    assert.ok(!JSON.stringify((await call('/api/state')).data).includes('holdings'), 'the phones do not');
    const before = (await call('/api/me', { cookie: maya })).data.player.balance;
    await admin({ action: 'resolve', id: m.id, outcome: 'yes' });
    const paid = (await call('/api/me', { cookie: maya })).data.player.balance - before;
    assert.ok(Math.abs(paid - now.paysYes) < 0.02, 'the number in the list is what is paid');
    assert.strictEqual((await call('/api/state')).data.markets.find((x) => x.id === m.id).paysYes, undefined);
  });

  await check('the game survives a restart', async () => {
    const before = (await call('/api/admin/state', { pin: PIN })).data;
    await stopServer();
    const saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'state.json'), 'utf8'));
    assert.strictEqual(saved.players.length, before.players.length);
    await startServer();
    const after = (await call('/api/admin/state', { pin: PIN })).data;
    assert.deepStrictEqual(after.players.map((p) => [p.name, p.balance]), before.players.map((p) => [p.name, p.balance]));
    assert.strictEqual(after.markets.length, before.markets.length);
    assert.strictEqual((await call('/api/me', { cookie: maya })).data.player.name, 'Maya', 'phones stay signed in');
  });

  await check('a game saved under the old prize rule moves to the shared rule once', async () => {
    await stopServer();
    const file = path.join(dataDir, 'state.json');
    const old = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.strictEqual(old.version, 3);
    old.version = 2;
    old.settings.payoutMode = 'places';
    for (const p of old.players) delete p.code;
    fs.writeFileSync(file, JSON.stringify(old));
    await startServer();
    assert.strictEqual((await call('/api/state')).data.payoutMode, 'profit');
    const me = (await call('/api/me', { cookie: maya })).data.player;
    assert.strictEqual(me.name, 'Maya', 'phones stay signed in');
    assert.match(me.code, /^\d{4}$/, 'players from an old save get a code');
    await call('/api/admin/settings', { body: { payoutMode: 'places' }, pin: PIN });
    await stopServer();
    await startServer();
    assert.strictEqual((await call('/api/state')).data.payoutMode, 'places', 'a later choice in Settings is kept');
    assert.strictEqual((await call('/api/me', { cookie: maya })).data.player.code, me.code, 'the code survives a restart');
    await call('/api/admin/settings', { body: { payoutMode: 'profit' }, pin: PIN });
  });

  await check('the prize is shared by points won, and people below the start get nothing', async () => {
    const res = await call('/api/admin/settings', { body: { payoutMode: 'profit', prizePool: 100, startBalance: 1000 }, pin: PIN });
    const rows = res.data.players;
    const ahead = rows.filter((r) => r.netWorth > 1000);
    assert.ok(ahead.length >= 1, 'the test needs somebody ahead');
    const total = ahead.reduce((sum, r) => sum + (r.netWorth - 1000), 0);
    for (const r of rows) {
      assert.strictEqual(r.won, r.points - 1000);
      const want = r.netWorth > 1000 ? ((r.netWorth - 1000) / total) * 100 : 0;
      assert.ok(Math.abs(r.payout - want) <= 0.011, r.name + ' gets ' + r.payout + ', expected about ' + want);
    }
  });

  await check('a lost phone gets back in with the name and the code, and only with the right code', async () => {
    const joined = await call('/api/join', { body: { name: 'Lost Phone' } });
    const code = joined.data.player.code;
    assert.match(code, /^\d{4}$/);
    const taken = await call('/api/join', { body: { name: 'lost phone' } });
    assert.strictEqual(taken.status, 409);
    assert.strictEqual(taken.data.reason, 'name_taken');
    const wrong = code === '0000' ? '1111' : '0000';
    assert.strictEqual((await call('/api/rejoin', { body: { name: 'Lost Phone', code: wrong } })).status, 401);
    assert.strictEqual((await call('/api/rejoin', { body: { name: 'Nobody Here', code } })).status, 401);
    assert.strictEqual((await call('/api/rejoin', { body: { name: 'Lost Phone', code: 1234 } })).status, 401);
    const back = await call('/api/rejoin', { body: { name: ' lost PHONE ', code } });
    assert.strictEqual(back.status, 200);
    assert.strictEqual(back.data.player.id, joined.data.player.id);
    assert.strictEqual((await call('/api/me', { cookie: joined.cookie })).data.player, null, 'the old page is signed out');
    assert.strictEqual((await call('/api/me', { cookie: back.cookie })).data.player.name, 'Lost Phone');
    assert.ok(!JSON.stringify((await call('/api/state')).data).includes('"code"'), 'codes are never in the public state');
  });

  await check('the same bet sent twice counts once', async () => {
    const made = await call('/api/admin/market', { body: { action: 'create', question: 'Will the double tap be handled?' }, pin: PIN });
    const id = made.data.markets.find((m) => m.question.startsWith('Will the double tap')).id;
    const who = await call('/api/join', { body: { name: 'Double Tap' } });
    const bet = { marketId: id, side: 'yes', amount: 100, key: 'abcdef123456' };
    const [a, b] = await Promise.all([call('/api/buy', { body: bet, cookie: who.cookie }), call('/api/buy', { body: bet, cookie: who.cookie })]);
    assert.strictEqual(a.status, 200);
    assert.strictEqual(b.status, 200);
    assert.strictEqual((await call('/api/me', { cookie: who.cookie })).data.player.balance, 900);
    await call('/api/buy', { body: { ...bet, key: 'abcdef999999' }, cookie: who.cookie });
    assert.strictEqual((await call('/api/me', { cookie: who.cookie })).data.player.balance, 800, 'a new key is a new bet');
  });

  await check('ten people betting at the same moment all count', async () => {
    const made = await call('/api/admin/market', { body: { action: 'create', question: 'Will ten bets land at once?' }, pin: PIN });
    const id = made.data.markets.find((m) => m.question.startsWith('Will ten bets')).id;
    const joined = await Promise.all(Array.from({ length: 10 }, (_, i) => call('/api/join', { body: { name: 'Crowd ' + i } })));
    const bets = await Promise.all(joined.map((j, i) => call('/api/buy', { body: { marketId: id, side: i % 2 ? 'no' : 'yes', amount: 20 }, cookie: j.cookie })));
    assert.ok(bets.every((r) => r.status === 200));
    const m = (await call('/api/state')).data.markets.find((x) => x.id === id);
    assert.strictEqual(m.volume, 200);
    assert.strictEqual(m.traders, 10);
    assert.ok(m.recent.length > 0 && m.recent.length <= 6, 'the market lists its latest bets');
  });

  await check('starter questions load once and need a name before they go live', async () => {
    const first = await call('/api/admin/market', { body: { action: 'starters' }, pin: PIN });
    assert.strictEqual(first.status, 200);
    const blank = first.data.pending.find((q) => q.question.includes('___'));
    assert.ok(blank, 'the queue has a question with a blank');
    const count = first.data.pending.length;
    const again = await call('/api/admin/market', { body: { action: 'starters' }, pin: PIN });
    assert.strictEqual(again.data.pending.length, count, 'a second tap adds nothing');
    assert.strictEqual(again.data.startersLeft, 0);
    assert.strictEqual((await call('/api/admin/market', { body: { action: 'approve', id: blank.id }, pin: PIN })).status, 400);
    const live = await call('/api/admin/market', { body: { action: 'approve', id: blank.id, question: blank.question.replace('___', 'Dad') }, pin: PIN });
    assert.strictEqual(live.status, 200);
  });

  await check('setup check, sound switch and awards', async () => {
    const st = (await call('/api/admin/state', { pin: PIN })).data;
    assert.ok(typeof st.setup.joinUrl === 'string' && typeof st.setup.onWifi === 'boolean');
    assert.strictEqual(st.setup.devicesLastMinute, 0, 'this Mac does not count as a phone');
    assert.strictEqual((await call('/api/state')).data.sound, false, 'sound is off at first');
    assert.strictEqual((await call('/api/state')).data.awards, null, 'awards stay hidden until the host shows them');
    await call('/api/admin/settings', { body: { sound: true, tvView: 'awards' }, pin: PIN });
    const pub = (await call('/api/state')).data;
    assert.strictEqual(pub.sound, true);
    assert.ok(pub.awards.biggestBet && pub.awards.biggestBet.amount >= 100);
    assert.ok(pub.awards.bestTrader === null || pub.awards.bestTrader.won > 0);
    await call('/api/admin/settings', { body: { sound: false, tvView: 'auto' }, pin: PIN });
  });

  await check('a question with names: predict, cash out, settle, change, undo, call off', async () => {
    const names = ['Omar', 'Priya', 'Grandpa', 'Leo'];
    const make = (options) => admin({ action: 'create', question: 'Who will eat the most dessert?', options });
    for (const bad of ['Omar', ['Omar'], ['Omar', ' omar '], [], Array.from({ length: 17 }, (_, i) => 'N' + i), {}]) {
      assert.strictEqual((await make(bad)).status, 400, JSON.stringify(bad));
    }
    const pub = async (id) => (await call('/api/state')).data.markets.find((m) => m.id === id);
    const me = async (cookie) => (await call('/api/me', { cookie })).data.player;
    assert.strictEqual((await make(names)).status, 200);
    const id = (await call('/api/state')).data.markets.find((m) => m.options).id;
    const sum = (m) => m.options.reduce((t, o) => t + o.p, 0);
    let m = await pub(id);
    assert.deepStrictEqual(m.options.map((o) => o.name), names);
    assert.ok(m.options.every((o) => near(o.p, 0.25, 0.001)));

    const start = { maya: (await me(maya)).balance, dad: (await me(dad)).balance };
    for (const side of ['yes', 'no', 'o4', 'o', '__proto__', null, 0]) {
      assert.strictEqual((await call('/api/buy', { body: { marketId: id, side, amount: 5 }, cookie: maya })).status, 400, String(side));
    }
    const a = await call('/api/buy', { body: { marketId: id, side: 'o2', amount: 50 }, cookie: maya });
    const b = await call('/api/buy', { body: { marketId: id, side: 'o0', amount: 30 }, cookie: dad });
    assert.strictEqual(a.status, 200);
    assert.strictEqual(b.status, 200);
    assert.ok(a.data.shares > 100, 'a name at 25% pays well');
    m = await pub(id);
    assert.ok(near(sum(m), 1, 0.001), 'the chances add up to 100%');
    assert.ok(m.options[2].p > m.options[0].p && m.options[0].p > m.options[1].p);
    assert.strictEqual(m.options[2].holders[0].name, 'Maya');
    assert.strictEqual(m.recent.find((t) => t.name === 'Maya').label, 'Grandpa');

    // half out and back in: the points come back as shares, and nobody can cash out a name they do not hold
    assert.strictEqual((await call('/api/sell', { body: { marketId: id, side: 'o1' }, cookie: maya })).status, 400);
    const out = await call('/api/sell', { body: { marketId: id, side: 'o2', part: 0.5 }, cookie: maya });
    assert.strictEqual(out.status, 200);
    assert.ok(near(out.data.left, a.data.shares / 2, 0.01));
    const back = await call('/api/buy', { body: { marketId: id, side: 'o2', amount: Math.floor(out.data.proceeds) }, cookie: maya });
    assert.strictEqual(back.status, 200);
    const left = (await me(maya)).balance;
    assert.ok(near(left, start.maya - 50 + (out.data.proceeds % 1), 0.02));

    await stopServer();
    await startServer();
    m = await pub(id);
    assert.deepStrictEqual(m.options.map((o) => o.name), names, 'a restart keeps the names');
    assert.ok(near(sum(m), 1, 0.001));
    const pays = (await me(maya)).positions.find((p) => p.marketId === id).picks[0].shares;
    assert.ok(near(pays, out.data.left + back.data.shares, 0.02), 'a restart keeps the predictions');

    assert.strictEqual((await admin({ action: 'resolve', id, outcome: 'yes' })).status, 400);
    assert.strictEqual((await admin({ action: 'resolve', id, outcome: 'o2' })).status, 200);
    assert.strictEqual((await pub(id)).outcomeName, 'Grandpa');
    const best = (await call('/api/admin/state', { pin: PIN })).data.best;
    const top = best.trades.find((t) => t.marketId === id);
    assert.strictEqual(top.name, 'Maya');
    assert.strictEqual(top.side, 'Grandpa');
    assert.ok(near(top.made, left + pays - start.maya, 0.05), 'the best trade shows the points it won');
    assert.ok(!best.trades.some((t) => t.marketId === id && t.name === 'Dad'), 'a loss is not a best trade');
    assert.ok(best.trades.every((t, i) => !i || best.trades[i - 1].made >= t.made));
    assert.strictEqual((await call('/api/state')).data.best, undefined, 'only the host gets the list');
    assert.ok(near((await me(maya)).balance, left + pays, 0.02));
    assert.ok(near((await me(dad)).balance, start.dad - 30, 0.02));

    assert.strictEqual((await admin({ action: 'change-result', id, outcome: 'o0' })).status, 200);
    assert.ok(near((await me(maya)).balance, left, 0.02), 'the points paid by mistake go back');
    assert.ok(near((await me(dad)).balance, start.dad - 30 + b.data.shares, 0.1));
    assert.strictEqual((await admin({ action: 'unresolve', id })).status, 200);
    assert.ok(near((await me(dad)).balance, start.dad - 30, 0.02));
    assert.strictEqual((await admin({ action: 'resolve', id, outcome: 'void' })).status, 200);
    assert.ok(near((await me(maya)).balance, start.maya, 0.05), 'called off gives the points back');
    assert.ok(near((await me(dad)).balance, start.dad, 0.05));
  });

  await check('a question from a phone can go live with names', async () => {
    const asked = await call('/api/ask', { body: { question: 'Who will fall asleep first?' }, cookie: maya });
    const waiting = (await call('/api/admin/state', { pin: PIN })).data.pending.find((m) => /asleep first/.test(m.question));
    assert.ok(waiting, 'it waits for the host ' + asked.status);
    assert.strictEqual((await admin({ action: 'approve', id: waiting.id, options: ['Maya'] })).status, 400);
    assert.strictEqual((await admin({ action: 'approve', id: waiting.id, options: ['Maya', 'Dad'] })).status, 200);
    const live = (await call('/api/state')).data.markets.find((m) => m.id === waiting.id);
    assert.deepStrictEqual(live.options.map((o) => o.name), ['Maya', 'Dad']);
    assert.ok(near(live.options[0].p, 0.5, 0.001));
  });

  await check('a damaged save file does not stop the server', async () => {
    await stopServer();
    fs.writeFileSync(path.join(dataDir, 'state.json'), '{"players": [{"id": 7}, null], "markets": "oops", ');
    await startServer();
    const pub = (await call('/api/state')).data;
    assert.ok(Array.isArray(pub.markets));
    assert.ok(fs.readdirSync(dataDir).some((f) => f.startsWith('state.corrupt-')), 'the bad file is kept aside');
  });

  await check('reset needs the word and archives the old game', async () => {
    assert.strictEqual((await call('/api/admin/reset', { body: { confirm: 'yes' }, pin: PIN })).status, 400);
    const res = await call('/api/admin/reset', { body: { confirm: 'RESET' }, pin: PIN });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.data.players.length, 0);
    assert.ok(fs.readdirSync(dataDir).some((f) => f.startsWith('archive-')));
  });

  await check('wrong PINs lock out after a few tries', async () => {
    let last = 0;
    for (let i = 0; i < 12; i += 1) last = (await call('/api/admin/state', { pin: '111111' })).status;
    assert.strictEqual(last, 429);
  });
}

main()
  .then(() => console.log(`\n${passed} checks passed.`))
  .catch((err) => {
    console.error('\nFAILED:', err && err.stack ? err.stack : err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await stopServer();
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (_) { /* temp folder, safe to leave */ }
  });
