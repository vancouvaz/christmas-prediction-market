/* TV board. The standings stay on the right side the whole time. The main area has two views
   that take turns, because nobody holds a remote: the board (every live market, sized by how
   much is bet on it) and the spotlight (one market with its price chart). The host can pin a
   view from the admin desk, and that includes a full-screen standings table. */
(function () {
  'use strict';

  var PM = window.PM;
  if (!PM) {
    document.body.textContent = 'The page did not load fully. Reload it.';
    return;
  }
  var el = PM.el;
  var $ = PM.$;

  var MAX_TILES = 20;
  var NEW_MS = 5 * 60000; // a question this young always has a place on the board
  var TURN_TILES = 3;      // with more questions than that, the last tiles take turns
  var TURN_MS = 12000;
  var RESULT_MS = 9000;
  var FORCED_SPOT_MS = 15000;
  var CYCLE = [['board', 32000], ['spot', 14000]];
  var MAX_RAIL_ROWS = 30;
  // Letters and space of a standings row, in % of the screen height. The first pair that shows everyone is used.
  var RAIL_SIZES = [[2.05, 0.55], [2, 0.4], [1.9, 0.28], [1.8, 0.18], [1.7, 0.1], [1.6, 0.04]];
  var RAIL_PAGE_MS = 8000;

  var snap = null;
  var clockOffset = 0;
  var bootSeen = null;
  var prevMarkets = new Map();   // id -> { status, highlighted }
  var lastFeedId = null;
  var tiles = new Map();         // market id -> tile parts

  var view = 'board';
  var viewStarted = Date.now();
  var cycleAt = 0;
  var spotTurn = 0;
  var spotId = null;
  var forcedUntil = 0;
  var resultQueue = [];
  var resultUntil = 0;
  var shownResult = null; // the answer on the result screen now: { id, outcome }
  var qrFor = null;
  var qrVersion = 0;
  var railPage = 0;      // which page of the standings the right side shows
  var railPages = 1;
  var railPageAt = Date.now();

  var nodes = {
    board: $('#view-board'), spot: $('#view-spot'), ranks: $('#view-ranks'), awards: $('#view-awards'),
    empty: $('#empty'), result: $('#result')
  };

  function serverNow() {
    return Date.now() + clockOffset;
  }
  function marketById(id) {
    if (!snap) return null;
    for (var i = 0; i < snap.markets.length; i += 1) if (snap.markets[i].id === id) return snap.markets[i];
    return null;
  }
  /** Only these are on the TV. A closed or settled question leaves the board, the tape and the big screen. */
  function isLive(m) {
    return m.status === 'open';
  }
  function liveMarkets() {
    return snap ? snap.markets.filter(isLive) : [];
  }
  /** News about a question that is no longer on the board is not shown. */
  function aboutLive(t) {
    var m = marketById(t.marketId);
    return !!m && isLive(m);
  }
  /** The words of the question now: the host may have changed them after the prediction. */
  function askedIn(t) {
    var m = marketById(t.marketId);
    return m ? m.question : t.question;
  }
  function boardMarkets() {
    return liveMarkets();
  }
  function people(n) {
    return n + (n === 1 ? ' person' : ' people');
  }

  // ---------------------------------------------------------- snapshots

  PM.live(function (data) {
    var first = snap === null || data.boot !== bootSeen;
    bootSeen = data.boot;
    snap = data;
    clockOffset = PM.num(data.now, Date.now()) - Date.now();
    noteChanges(first);
    render();
  }, function (online) {
    $('#offline').hidden = online;
  });

  function noteChanges(first) {
    var now = Date.now();
    var seen = new Map();
    snap.markets.forEach(function (m) {
      var before = prevMarkets.get(m.id);
      if (!first && before) {
        if (m.highlighted && !before.highlighted && (snap.tvView === 'auto' || snap.tvView === 'spotlight')) {
          spotId = m.id;
          forcedUntil = now + FORCED_SPOT_MS;
          setView('spot');
        }
        if (m.status === 'resolved' && (before.status !== 'resolved' || before.outcome !== m.outcome) && resultQueue.indexOf(m.id) < 0) resultQueue.push(m.id);
      }
      seen.set(m.id, { status: m.status, outcome: m.outcome, highlighted: m.highlighted });
    });
    prevMarkets = seen;
    if (shownResult) { // the host took this answer back, or changed it: do not leave the wrong one on the screen
      var shown = marketById(shownResult.id);
      if (!shown || shown.status !== 'resolved' || shown.outcome !== shownResult.outcome) {
        shownResult = null;
        resultUntil = 0;
        nodes.result.hidden = true;
      }
    }

    var newBet = false;
    (snap.trades || []).forEach(function (t) {
      if (lastFeedId !== null && t.id > lastFeedId && t.kind === 'buy') newBet = true;
    });
    if (newBet && !first) playSound('bet');
    var trades = snap.trades || [];
    lastFeedId = trades.length ? trades[trades.length - 1].id : (lastFeedId === null ? 0 : lastFeedId);
  }

  // ---------------------------------------------------------- which view is showing

  function setView(name) {
    view = name;
    viewStarted = Date.now();
    if (name === 'spot' && Date.now() >= forcedUntil) pickSpot();
    render();
  }
  function pickSpot() {
    var live = liveMarkets();
    if (!live.length) {
      spotId = null;
      return;
    }
    var featured = live.filter(function (m) { return m.highlighted; })
      .sort(function (a, b) { return PM.num(a.highlightedAt) - PM.num(b.highlightedAt); });
    var pool = featured.length ? featured : live.slice().sort(function (a, b) { return b.volume - a.volume; }).slice(0, 5);
    spotId = pool[spotTurn % pool.length].id;
    spotTurn += 1;
  }
  function canShow(name) {
    if (!snap) return name === 'board';
    if (name === 'spot') return liveMarkets().length > 0;
    if (name === 'ranks') return snap.leaderboard.length > 0;
    if (name === 'awards') return !!snap.awards;
    return true; // the board has its own empty state
  }

  function advance() {
    if (!snap) return;
    var now = Date.now();
    if (resultUntil > now) return;

    var pinned = snap.tvView === 'spotlight' ? 'spot' : snap.tvView === 'auto' ? null : snap.tvView;
    if (pinned && !nodes[pinned]) pinned = null;
    if (pinned) {
      forcedUntil = 0;
      if (!canShow(pinned)) pinned = 'board';
      if (view !== pinned) setView(pinned);
      else if (pinned === 'spot' && now - viewStarted > 14000) setView('spot');
      return;
    }
    if (forcedUntil) {
      if (now < forcedUntil && canShow('spot')) return;
      // The featured market had its moment: go back to the board and restart the turn order.
      forcedUntil = 0;
      cycleAt = 0;
      if (canShow('board')) {
        setView('board');
        return;
      }
    }

    var current = CYCLE[cycleAt % CYCLE.length];
    if (view === current[0] && canShow(view) && now - viewStarted < current[1]) return;
    for (var step = 1; step <= CYCLE.length; step += 1) {
      var next = CYCLE[(cycleAt + step) % CYCLE.length];
      if (canShow(next[0])) {
        cycleAt = (cycleAt + step) % CYCLE.length;
        if (next[0] !== view || next[0] === 'spot') setView(next[0]);
        else viewStarted = now;
        return;
      }
    }
    if (view !== 'board') setView('board');
  }

  // ---------------------------------------------------------- render

  function render() {
    if (!snap) return;
    document.title = snap.title;
    $('#title').textContent = snap.title;

    // The top bar says how points turn into prize money, so nobody has to ask.
    var pool = $('#pool');
    var prizeItems = snap.payoutMode === 'places' ? PM.prizeList(snap.prizes) : [];
    if (!(snap.prizePool > 0)) {
      pool.replaceChildren();
    } else if (prizeItems.length) {
      pool.replaceChildren.apply(pool, [el('span', { text: 'Most points wins' })].concat(
        prizeItems.map(function (text) { return el('strong', { text: text }); })));
    } else {
      pool.replaceChildren(
        el('span', { text: snap.payoutMode === 'profit' ? 'Finish above ' + PM.coins(snap.startBalance) + ' points to share' : 'More points, bigger share of' }),
        el('strong', { text: PM.money(snap.prizePool) }));
    }

    renderSoundNote();
    renderJoin();
    renderTop();
    renderActivity(); // before the board, which takes the room that is left
    renderFeed();

    var showBoard = view === 'board';
    nodes.board.hidden = !showBoard;
    nodes.spot.hidden = view !== 'spot';
    nodes.ranks.hidden = view !== 'ranks';
    nodes.awards.hidden = view !== 'awards';
    if (showBoard) renderBoard();
    else nodes.empty.hidden = true;
    if (view === 'spot') renderSpot();
    if (view === 'ranks') renderRanks();
    if (view === 'awards') renderAwards();
  }

  function renderJoin() {
    var url = String(snap.joinUrl || '');
    $('#url').textContent = url.replace(/^https?:\/\//, '').replace(/\/$/, '');
    var img = $('#qr');
    if (!snap.hasQr) {
      img.hidden = true;
    } else if (qrFor !== url) {
      qrFor = url;
      qrVersion += 1;
      img.hidden = false;
      img.src = '/qr.svg?v=' + qrVersion;
    }
    $('#join-note').textContent = snap.joinOpen ? 'Join the house Wi-Fi first' : 'Joining is closed';
    $('#paused').hidden = snap.paused !== true;
  }
  $('#qr').addEventListener('error', function () {
    $('#qr').hidden = true; // the typed address below still works
    qrFor = null;
  });

  function railRow(r, position, withPrize, lead) {
    return el('li', { class: lead ? 'lead' : '' },
      el('span', { class: 'p', text: String(PM.num(r.place, position)) }),
      el('span', { class: 'n', text: r.name }),
      el('span', { class: 'v', text: PM.coins(PM.num(r.points, r.netWorth)) }),
      withPrize ? el('span', { class: 'w', text: PM.num(r.payout) > 0 ? PM.money(r.payout) : '' }) : null);
  }

  function renderTop() {
    var list = $('#top');
    var box = $('#top-box');
    var head = $('#top-head');
    var cols = $('#top-cols');
    var all = Array.isArray(snap.leaderboard) ? snap.leaderboard : [];
    var settled = PM.allSettled(snap);
    var withPrize = PM.showPrizeColumn(snap);
    var title = settled ? 'Final standings' : 'Standings';
    $('#top-col-prize').hidden = !withPrize;
    head.textContent = title;
    railPages = 1;
    if (!all.length) {
      cols.hidden = true;
      list.replaceChildren(el('li', { class: 'muted', text: 'Nobody has joined yet' }));
      return;
    }
    cols.hidden = false;
    // The leader is bold once somebody is ahead. At the start everyone has the same points.
    var someoneAhead = PM.num(all[all.length - 1].place, all.length) > 1;
    var row = function (r, i) {
      return railRow(r, i + 1, withPrize, someoneAhead && PM.num(r.place, i + 1) === 1);
    };
    var rows = all.slice(0, MAX_RAIL_ROWS).map(row);
    list.replaceChildren.apply(list, rows);

    // Smaller rows first, so that everyone is on the screen. Only a very long list loses rows here, and turns pages below.
    var fit = rows.length;
    if (box && box.clientHeight > 0) {
      for (var size = 0; size < RAIL_SIZES.length; size += 1) {
        list.style.setProperty('--row-font', RAIL_SIZES[size][0] + 'vh');
        list.style.setProperty('--row-pad', RAIL_SIZES[size][1] + 'vh');
        if (box.scrollHeight <= box.clientHeight + 1) break;
      }
      while (fit > 1 && box.scrollHeight > box.clientHeight + 1) {
        list.lastChild.remove();
        fit -= 1;
      }
    }
    if (fit >= all.length) {
      railPage = 0;
      return;
    }
    // More players than rows: the list turns a page every few seconds, so everyone gets shown.
    railPages = Math.ceil(all.length / fit);
    railPage = railPage % railPages;
    var start = railPage * fit;
    var page = all.slice(start, start + fit);
    if (railPage > 0) {
      list.replaceChildren.apply(list, page.map(function (r, i) { return row(r, start + i); }));
    }
    head.textContent = title + ', ' + (start + 1) + ' to ' + (start + page.length) + ' of ' + all.length;
  }

  // ---- the tape: it scrolls along the bottom, like the prices on a stock channel.
  // Green and an arrow up: the chance is above where it started. Red and an arrow down: below.

  var TAPE_MAX_NODES = 60;
  var TAPE_NEWS = 4;

  function tapeSign(up, text) {
    return el('span', { class: 'tape-sign ' + (up ? 'yes-text' : 'no-text') }, el('span', { class: 'tape-tri' + (up ? '' : ' tape-tri-down') }), text);
  }
  function tapeMove(change) {
    return tapeSign(change > 0, PM.coins(Math.abs(change)));
  }
  /** A tiny line of the last predictions: one step for each, so every move shows. */
  function tapeLine(m, change) {
    var NS = 'http://www.w3.org/2000/svg';
    var pts = (m.history || []).map(function (h) { return Array.isArray(h) ? PM.num(h[1], 0.5) : 0.5; }).slice(-24);
    while (pts.length < 2) pts.unshift(0.5);
    var low = Math.min.apply(null, pts);
    var span = Math.max(0.1, Math.max.apply(null, pts) - low);
    var mid = pts.every(function (p) { return p === pts[0]; });
    var svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', 'tape-line' + (change > 0 ? ' yes-text' : change < 0 ? ' no-text' : ''));
    svg.setAttribute('viewBox', '0 0 100 30');
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('aria-hidden', 'true');
    var line = document.createElementNS(NS, 'polyline');
    line.setAttribute('points', pts.map(function (p, i) {
      return (i / (pts.length - 1) * 96 + 2).toFixed(1) + ',' + (mid ? 15 : 27 - (p - low) / span * 24).toFixed(1);
    }).join(' '));
    svg.appendChild(line);
    return svg;
  }
  function tapeMarket(m) {
    if (m.status === 'resolved') {
      return [el('span', { text: m.question }), m.outcome === 'void' ? el('span', { class: 'muted', text: 'Called off' })
        : tapeSign(m.outcome !== 'no', 'Result: ' + PM.answerWord(m))];
    }
    if (PM.isMany(m)) {
      return [el('span', { text: m.question })].concat(PM.num(m.volume) > 0
        ? PM.ranked(m).slice(0, 3).map(function (o) { return el('span', {}, el('span', { class: 'muted', text: o.name + ' ' }), PM.pct(o.p)); })
        : [el('span', { class: 'muted', text: 'Pick one of ' + m.options.length + ' names' })]);
    }
    var chance = PM.pct(m.pYes);
    var change = parseInt(chance, 10) - 50; // every question starts at 50%
    if (!change) {
      return [el('span', { text: m.question }), tapeLine(m, 0), tapeSign(true, 'Yes 50%'), tapeSign(false, 'No 50%')];
    }
    return [el('span', { text: m.question }), tapeLine(m, change), el('span', { text: chance + ' yes' }), tapeMove(change)];
  }
  function tapePlayer(r) {
    var points = Math.round(PM.num(r.points, r.netWorth));
    return [el('span', { text: r.name }), el('span', { text: PM.coins(points) }), tapeMove(points - PM.num(snap.startBalance, 1000))];
  }
  function tapeTrade(t) {
    return [el('span', { text: t.name + ' predicts' }), t.label ? el('span', { text: t.label + ', ' + PM.coins(t.amount) + ' points' })
      : tapeSign(t.side === 'yes', t.side + ', ' + PM.coins(t.amount) + ' points'), el('span', { class: 'muted', text: askedIn(t) })];
  }

  // ---- recent activity: who predicted what, and for how many points. It scrolls under the title.

  var ACTIVITY_ITEMS = 12;

  function ago(t) {
    var min = Math.floor(Math.max(0, serverNow() - PM.num(t)) / 60000);
    if (min < 1) return 'just now';
    if (min < 60) return min + ' min ago';
    var hours = Math.floor(min / 60);
    return hours + (hours === 1 ? ' hour ago' : ' hours ago');
  }
  /** A prediction or a cash-out has a side: yes, no, or a name. */
  function hasSide(t) {
    return t.side === 'yes' || t.side === 'no' || !!t.label;
  }
  /** The newest first. */
  function activityLap() {
    return (snap.trades || []).filter(function (t) {
      return (t.kind === 'buy' || t.kind === 'sell') && hasSide(t) && PM.num(t.amount) > 0 && aboutLive(t);
    }).slice(-ACTIVITY_ITEMS).reverse().map(function (t) {
      return { key: 'a:' + t.id, build: function () { return activityItem(t); } };
    });
  }
  function activityItem(t) {
    return [el('strong', { text: t.name }),
      t.kind === 'sell'
        ? el('span', { class: 'muted', text: 'cashed out ' + PM.coins(t.amount) + ' points' })
        : t.label ? el('span', { text: t.label + ', ' + PM.coins(t.amount) + ' points' })
        : tapeSign(t.side === 'yes', (t.side === 'yes' ? 'Yes, ' : 'No, ') + PM.coins(t.amount) + ' points'),
      el('span', { text: askedIn(t) }),
      el('span', { class: 'act-when', 'data-ago': String(t.t), text: ago(t.t) })];
  }
  function renderActivity() {
    $('#act').hidden = !activityLap().length; // first, because a hidden strip has no width
    activityTape.render();
  }
  setInterval(function () {
    document.querySelectorAll('[data-ago]').forEach(function (n) { n.textContent = ago(Number(n.getAttribute('data-ago'))); });
  }, 10000);

  /** Everything the tape can show now, in the order of one lap: a question, then a person or some news, and so on. */
  function tapeLap() {
    var start = PM.num(snap.startBalance, 1000);
    var main = liveMarkets().slice(-20)
      .map(function (m) { return { key: 'm:' + m.id, build: function () { return tapeMarket(m); } }; });
    var people = (snap.leaderboard || []).filter(function (r) { return Math.round(PM.num(r.points, r.netWorth)) !== Math.round(start); }).slice(0, 20)
      .map(function (r) { return { key: 'p:' + r.id, build: function () { return tapePlayer(r); } }; });
    var news = (snap.trades || []).filter(function (t) { return t.kind === 'buy' && hasSide(t) && aboutLive(t); }).slice(-TAPE_NEWS).reverse()
      .map(function (t) { return { key: 't:' + t.id, build: function () { return tapeTrade(t); } }; });
    var side = [];
    while (people.length || news.length) {
      if (news.length) side.push(news.shift());
      if (people.length) side.push(people.shift());
    }
    var lap = [];
    while (main.length || side.length) {
      if (main.length) lap.push(main.shift());
      if (side.length) lap.push(side.shift());
    }
    return lap;
  }

  /**
   * A strip of items that moves to the left without an end. The browser moves it by itself (one long animation),
   * so it stays smooth while the page draws the board. An item never moves on the strip once people can see it.
   * box: where it goes. lap: gives the items to show now. crossing: about how long one item takes to cross the box, in ms.
   * news: the items never change, and one that was not there before goes to the front of the line.
   */
  function makeTape(box, lap, crossing, news) {
    var RUN_MS = 600000;
    var track = null;
    var items = []; // on the strip now, left to right: { key, node, left, width }
    var next = 0;
    var seen = new Set();
    var room = 0;
    var speed = 0; // px per second
    var run = null;

    /** How far the strip has moved. */
    function gone() {
      return run ? speed * PM.num(run.currentTime) / 1000 : 0;
    }
    function start() {
      if (run) run.cancel();
      run = typeof track.animate !== 'function' ? null : track.animate(
        [{ transform: 'translate3d(0,0,0)' }, { transform: 'translate3d(' + -speed * RUN_MS / 1000 + 'px,0,0)' }],
        { duration: RUN_MS, easing: 'linear', fill: 'forwards' });
    }
    function put(it, left) {
      it.left = Math.round(left);
      it.node.style.left = it.left + 'px';
    }
    function widthOf(node) {
      return Math.ceil(node.getBoundingClientRect().width);
    }
    function add(item, at, left) {
      var node = el('span', { class: 'tape-item' });
      node.append.apply(node, item.build());
      track.append(node);
      var it = { key: item.key, node: node, left: 0, width: Math.max(1, widthOf(node)) };
      put(it, left);
      items.splice(at, 0, it);
      return it;
    }
    /** Make room from item `at` on. Only for items that are still behind the right edge. */
    function push(at, by) {
      for (var i = at; i < items.length; i += 1) put(items[i], items[i].left + by);
    }
    function clear() {
      if (run) run.cancel();
      run = null;
      track = null;
      items = [];
      box.replaceChildren();
    }
    function begin() {
      clear();
      room = box.clientWidth;
      if (room <= 0) return false;
      // A whole number of screen pixels in every frame of a 60 Hz screen, because an uneven step looks like shaking.
      var unit = 60 / Math.max(1, Math.round(window.devicePixelRatio || 1));
      speed = Math.max(unit, Math.round(room / (crossing / 1000) / unit) * unit);
      track = el('div', { class: 'tape' });
      box.replaceChildren(track);
      next = 0;
      start();
      return true;
    }
    /** Take away what has left the screen, and add what comes next. */
    function tend(list) {
      if (!track || box.clientWidth !== room) {
        if (!begin()) return;
      }
      var moved = gone();
      if (run && moved > speed * RUN_MS / 1000 * 0.9) { // start the long animation again from the same place
        items.forEach(function (it) { put(it, it.left - moved); });
        start();
        moved = 0;
      }
      while (items.length && items[0].left + items[0].width < moved) items.shift().node.remove();
      var last = items[items.length - 1];
      var right = last ? last.left + last.width : moved + (news ? 0 : room * 0.35); // the first item is in view at once
      while (list.length && right < moved + room * 1.5 && items.length < TAPE_MAX_NODES) {
        // The lap changes while the tape runs, so take the next item that is not on the strip already.
        var shown = new Set(items.map(function (it) { return it.key; }));
        var at = next % list.length;
        for (var k = 0; k < list.length && shown.has(list[at].key); k += 1) at = (at + 1) % list.length;
        next = at + 1;
        right += add(list[at], items.length, right).width;
      }
    }
    /** Something that has just happened goes in right behind the edge of the screen, so it comes into view next. */
    function addNews(list) {
      var edge = gone() + room;
      list.slice().reverse().forEach(function (item) {
        if (seen.has(item.key)) return;
        var at = 0;
        while (at < items.length && items[at].left < edge) at += 1;
        var before = items[at - 1];
        push(at, add(item, at, at < items.length ? items[at].left : before ? before.left + before.width : edge).width);
        // push() moved the new one as well: put it back in front of the ones that made room
        put(items[at], items[at].left - items[at].width);
      });
    }
    /** New numbers go into the items that are on the strip. */
    function refresh(list) {
      var byKey = new Map(list.map(function (item) { return [item.key, item]; }));
      var edge = gone() + room;
      var spare = window.innerWidth * 0.02; // a part of the empty space after an item
      items.forEach(function (it, i) {
        var item = byKey.get(it.key);
        if (!item) return; // old news simply scrolls away
        var before = it.node.textContent;
        var old = Array.from(it.node.childNodes);
        it.node.replaceChildren.apply(it.node, item.build());
        if (it.node.textContent === before) return;
        var more = widthOf(it.node) - it.width;
        var follower = items[i + 1];
        if (more > 0 && (!follower || follower.left >= edge)) {
          push(i + 1, more);
          it.width += more;
        } else if (more > spare) { // it would touch the next one, which people can see: keep the old text until it has left
          it.node.replaceChildren.apply(it.node, old);
          return;
        }
        // Light it up for a moment, like a price that has just changed.
        if (typeof it.node.animate === 'function') it.node.animate([{ opacity: 0.3 }, { opacity: 1 }], { duration: 900, easing: 'ease-out' });
      });
    }
    function render() {
      var list = lap();
      if (!list.length) {
        clear();
        return false;
      }
      if (track && box.clientWidth === room) {
        if (news) addNews(list);
        else refresh(list);
      }
      seen = new Set(list.map(function (item) { return item.key; }));
      tend(list);
      return true;
    }
    return {
      render: render,
      tend: function () { if (track) tend(lap()); },
    };
  }

  var feedTape = makeTape($('#feed'), tapeLap, 17000, false);
  var activityTape = makeTape($('#act-tape'), activityLap, 13000, true);

  function renderFeed() {
    if (!feedTape.render()) $('#feed').replaceChildren(el('span', { class: 'tv-feed-label', text: 'The first question will show here' }));
  }
  setInterval(function () {
    if (!snap) return;
    [feedTape, activityTape].forEach(function (tape) {
      try {
        tape.tend();
      } catch (err) { // so that one bad item cannot stop the other strip
        console.error(err);
      }
    });
  }, 400);

  // ---- board: a treemap, so a bigger market takes more of the screen

  function weightOf(m) {
    var w = Math.sqrt(60 + PM.num(m.volume)); // more points in play, bigger tile
    if (PM.isMany(m)) w = Math.max(w * 1.3, 38); // room for the names
    return m.highlighted ? w * 1.9 : w;
  }

  var blockNodes = new Map(); // category id -> { root, name }

  /** Every category is one framed block with its name on top, the biggest block first. Inside, the question with the most points comes first. */
  function groupedLayout(items, width, height) {
    var groups = new Map();
    items.forEach(function (i) {
      var id = i.m.category || 'other';
      if (!groups.has(id)) groups.set(id, { id: id, value: 0, items: [] });
      var g = groups.get(id);
      g.items.push(i);
      g.value += i.value;
    });
    var list = Array.from(groups.values()).sort(function (a, b) { return b.value - a.value; });
    var blocks = squarify(list, width, height);
    var screen = Math.max(0.5, window.innerHeight / 1080);
    var air = 4 * screen;     // between the blocks
    var frame = 8 * screen;   // the colored line and a little room inside it
    var head = 36 * screen;   // the name of the category
    var out = new Map();
    var keep = new Set();
    list.forEach(function (g) {
      var b = blocks.get(g.id);
      if (!b) return;
      keep.add(g.id);
      placeBlock(g.items[0].m, b, air, head, screen);
      var side = air + frame;
      var inside = roomyLayout(g.items.sort(function (a, c) { return c.value - a.value; }), Math.max(1, b.w - 2 * side), Math.max(1, b.h - 2 * side - head), screen);
      inside.forEach(function (r, id) { out.set(id, { x: b.x + side + r.x, y: b.y + side + head + r.y, w: r.w, h: r.h }); });
    });
    clearBlocks(keep);
    return out;
  }
  /** Sized by points. When a question would get a tile too narrow or too flat to read, the small ones get a bit more. */
  function roomyLayout(list, w, h, screen) {
    var top = list.length ? list[0].value : 0;
    var best = null;
    var bestFit = -1;
    [0, 0.45, 0.55, 0.65, 0.75, 0.85, 1].some(function (floor) {
      var rects = squarify(list.map(function (item) { return Object.assign({}, item, { value: Math.max(item.value, top * floor) }); }), w, h);
      var fit = 1;
      rects.forEach(function (r) { fit = Math.min(fit, r.w / (150 * screen), r.h / (92 * screen)); });
      if (fit > bestFit + 0.02) {
        best = rects;
        bestFit = fit;
      }
      return fit >= 1;
    });
    return best || squarify(list, w, h);
  }
  function placeBlock(m, b, air, head, screen) {
    var kind = kindOf(m);
    var id = m.category || 'other';
    var node = blockNodes.get(id);
    if (!node) {
      node = { root: el('section', {}), name: el('h3', { class: 'block-name' }) };
      node.root.append(node.name);
      blockNodes.set(id, node);
      nodes.board.appendChild(node.root);
    }
    node.root.className = 'block' + kindClass(kind);
    node.name.textContent = kind ? kind.name : 'Everything else';
    var st = node.root.style;
    st.left = Math.round(b.x + air) + 'px';
    st.top = Math.round(b.y + air) + 'px';
    st.width = Math.round(Math.max(10, b.w - 2 * air)) + 'px';
    st.height = Math.round(Math.max(10, b.h - 2 * air)) + 'px';
    st.setProperty('--head', Math.round(head) + 'px');
    // A narrow block gets a smaller name, so that all of it shows.
    var size = Math.min(23 * screen, 27 * (b.w - 2 * air - 24 * screen) / Math.max(1, textWidth(node.name.textContent) * 1.06));
    node.name.style.fontSize = Math.max(12 * screen, size).toFixed(1) + 'px';
  }
  function clearBlocks(keep) {
    blockNodes.forEach(function (node, id) {
      if (keep && keep.has(id)) return;
      node.root.remove();
      blockNodes.delete(id);
    });
  }

  // How wide a question is, so that a small tile can pick a text size that shows all of it.
  var ruler = document.createElement('canvas').getContext('2d');
  var widths = new Map();
  function textWidth(text) {
    if (!ruler) return text.length * 14;
    if (!widths.has(text)) {
      if (widths.size > 300) widths.clear();
      ruler.font = '600 27px ' + getComputedStyle(document.body).fontFamily;
      widths.set(text, ruler.measureText(text).width);
    }
    return widths.get(text);
  }

  function squarify(items, width, height) {
    var out = new Map();
    var total = items.reduce(function (s, i) { return s + i.value; }, 0);
    if (!(total > 0) || !(width > 0) || !(height > 0)) return out;
    var scale = (width * height) / total;
    var list = items.map(function (i) { return { id: i.id, area: i.value * scale }; });
    var rect = { x: 0, y: 0, w: width, h: height };

    function sum(row) {
      return row.reduce(function (s, r) { return s + r.area; }, 0);
    }
    function worst(row, side) {
      var s = sum(row);
      var max = -Infinity;
      var min = Infinity;
      row.forEach(function (r) { max = Math.max(max, r.area); min = Math.min(min, r.area); });
      return Math.max((side * side * max) / (s * s), (s * s) / (side * side * min));
    }
    function place(row) {
      var s = sum(row);
      if (rect.w >= rect.h) {
        var colW = s / rect.h;
        var y = rect.y;
        row.forEach(function (r) {
          var h = r.area / colW;
          out.set(r.id, { x: rect.x, y: y, w: colW, h: h });
          y += h;
        });
        rect = { x: rect.x + colW, y: rect.y, w: rect.w - colW, h: rect.h };
      } else {
        var rowH = s / rect.w;
        var x = rect.x;
        row.forEach(function (r) {
          var w = r.area / rowH;
          out.set(r.id, { x: x, y: rect.y, w: w, h: rowH });
          x += w;
        });
        rect = { x: rect.x, y: rect.y + rowH, w: rect.w, h: rect.h - rowH };
      }
    }

    var row = [];
    var i = 0;
    while (i < list.length) {
      var side = Math.min(rect.w, rect.h);
      if (!row.length || worst(row.concat([list[i]]), side) <= worst(row, side)) {
        row.push(list[i]);
        i += 1;
      } else {
        place(row);
        row = [];
      }
    }
    if (row.length) place(row);
    return out;
  }

  function makeTile() {
    var t = {
      root: el('article', { class: 'tile' }),
      tags: el('div', { class: 'tile-tags' }),
      q: el('h3', { class: 'tile-q' }),
      pct: el('span', { class: 'tile-pct' }),
      pctLabel: el('span', { class: 'tile-pct-label' }),
      chart: el('div', { class: 'tile-chart' }),
      names: el('div', { class: 'tile-names' }),
      more: el('span'),
      volume: el('span'),
      people: el('span'),
      closes: el('span', { class: 'js-countdown' })
    };
    t.root.append(t.tags, t.q,
      el('div', { class: 'tile-odds' }, t.pct, t.pctLabel),
      t.chart, t.names,
      el('div', { class: 'tile-facts' }, t.more, t.volume, t.people, t.closes));
    return t;
  }

  var boardPaintedAt = 0;
  var boardTurn = 0;
  function turnNow() {
    return Math.floor(Date.now() / TURN_MS);
  }
  function renderBoard() {
    boardPaintedAt = Date.now();
    var list = boardMarkets();
    var box = nodes.board;

    if (!list.length) {
      tiles.forEach(function (t) { t.root.remove(); });
      tiles.clear();
      clearBlocks(null);
      nodes.empty.hidden = false;
      var done = snap.markets.length > 0;
      $('#empty-head').textContent = !done ? 'No markets yet' : PM.allSettled(snap) ? 'Every market is settled' : 'No question is open right now';
      $('#empty-text').textContent = done
        ? 'Scan the code to ask a new question.'
        : 'Scan the code and ask the first question.';
      return;
    }
    nodes.empty.hidden = true;

    var weighted = list.map(function (m) { return { id: m.id, m: m, value: weightOf(m) }; })
      .sort(function (a, b) { return b.value - a.value; });
    boardTurn = turnNow();
    if (weighted.length > MAX_TILES) {
      // The biggest stay. The rest take turns, so a new question also gets its time on the TV.
      var rest = weighted.splice(MAX_TILES - TURN_TILES);
      // One that was just added does not wait for its turn: people look for it on the TV.
      var since = Date.now() + clockOffset - NEW_MS;
      var fresh = rest.filter(function (w) { return PM.num(w.m.openedAt) > since; })
        .sort(function (a, b) { return PM.num(b.m.openedAt) - PM.num(a.m.openedAt); }).slice(0, TURN_TILES);
      rest = rest.filter(function (w) { return fresh.indexOf(w) < 0; });
      weighted = weighted.concat(fresh);
      var turns = Math.min(TURN_TILES - fresh.length, rest.length);
      for (var i = 0; i < turns; i += 1) weighted.push(rest[(boardTurn * TURN_TILES + i) % rest.length]);
    }
    var top = weighted[0].value;
    weighted.forEach(function (w) { w.value = Math.max(w.value, top / 2.6); }); // nothing shrinks past readable

    var bounds = box.getBoundingClientRect();
    if (!(bounds.width > 0) || !(bounds.height > 0)) return;
    var layout = groupedLayout(weighted, bounds.width, bounds.height);
    var keep = new Set();
    var gap = Math.max(4, Math.round(bounds.height * 0.006));

    weighted.forEach(function (w) {
      var rect = layout.get(w.id);
      if (!rect) return;
      keep.add(w.id);
      var t = tiles.get(w.id);
      if (!t) {
        t = makeTile();
        tiles.set(w.id, t);
        box.appendChild(t.root);
      }
      fillTile(t, w.m, rect, gap);
    });
    tiles.forEach(function (t, id) {
      if (keep.has(id)) return;
      t.root.remove();
      tiles.delete(id);
      forget('pct-' + id);
      forget('vol-' + id);
    });
  }

  function kindOf(m) {
    return ((snap && snap.categories) || []).filter(function (c) { return c.id === m.category; })[0] || null;
  }
  /** The class that carries the color of the category. */
  function kindClass(kind) {
    return kind && /^[a-z]+$/.test(kind.id) ? ' cat-' + kind.id : '';
  }

  function fillTile(t, m, rect, gap) {
    var w = Math.max(40, rect.w - gap);
    var h = Math.max(40, rect.h - gap);
    var screen = Math.max(0.5, window.innerHeight / 1080);
    // Text grows with the tile, and never gets smaller than people can read from the couch.
    var s = Math.max(0.9 * screen, Math.min(2.1 * screen, Math.sqrt(w * h) / 430));
    var resolved = m.status === 'resolved';
    var many = PM.isMany(m);
    var marked = m.status === 'closed' || (m.highlighted && !resolved);
    var rest = marked ? 164 : 128; // everything in the tile except the question and the line
    s = Math.min(s, w / 200, h / (rest + 38));
    var asked = textWidth(m.question);
    var needs = function (size, room) { return Math.min(8, Math.ceil(asked * size * 1.12 / Math.max(20, room))); };
    var tooBig = function () { return (rest + 2 + 33 * needs(s, w - 46 * s)) * s > h; };
    while (s > 0.68 * screen && tooBig()) s -= 0.02; // smaller text before a question that is cut off
    var wide = w > 1.4 * h && !marked && tooBig();
    while (!wide && s > 0.58 * screen && tooBig()) s -= 0.02;
    // A low, wide tile shows only the question and the chance, next to each other.
    var low = wide || (rest + 35) * s > h || s < 0.56 * screen;
    if (low) {
      s = Math.min(0.95 * screen, h / 74, w / 330);
      while (s > 0.5 * screen && (40 + 33 * needs(s, (w - 200 * s) * 0.82)) * s > h) s -= 0.02;
    }
    var linesAt = function () { return Math.max(1, Math.min(low ? 6 : 7, Math.floor((h - (low ? 38 : rest) * s) / (27 * 1.22 * s)))); };
    var lines = linesAt();

    var st = t.root.style;
    st.left = Math.round(rect.x + gap / 2) + 'px';
    st.top = Math.round(rect.y + gap / 2) + 'px';
    st.width = Math.round(w) + 'px';
    st.height = Math.round(h) + 'px';
    st.setProperty('--s', s.toFixed(3));
    st.setProperty('--lines', String(lines));

    t.root.setAttribute('data-cat', m.category || 'other');
    t.root.className = 'tile' + (low ? ' tile-low' : '') + (many ? ' tile-many' : '') +
      (resolved && m.outcome === 'yes' ? ' tile-resolved-yes' : '') +
      (resolved && m.outcome === 'no' ? ' tile-resolved-no' : '') +
      (!resolved && m.highlighted ? ' tile-featured' : '');

    var tags = [];
    if (m.highlighted && !resolved) tags.push(el('span', { class: 'tag tag-featured', text: 'Featured' }));
    if (m.status === 'closed') tags.push(el('span', { class: 'tag', text: 'Predictions closed' }));
    t.tags.replaceChildren.apply(t.tags, tags);

    if (t.q.textContent !== m.question) t.q.textContent = m.question;
    // The lines were an estimate. If the browser still cuts the question, make the text a little smaller.
    while (s > 0.56 * screen && t.q.scrollHeight > t.q.clientHeight + 2) {
      s -= 0.03;
      lines = linesAt();
      st.setProperty('--s', s.toFixed(3));
      st.setProperty('--lines', String(lines));
    }

    if (resolved) {
      forget('pct-' + m.id);
      t.pct.textContent = PM.answerWord(m);
      t.pctLabel.textContent = m.outcome === 'void' ? 'points returned' : 'is the answer';
    } else if (many) {
      var first = PM.ranked(m)[0];
      roll('pct-' + m.id, t.pct, PM.num(first.p), PM.pct);
      t.pctLabel.textContent = PM.num(m.volume) > 0 ? first.name : 'each';
    } else {
      roll('pct-' + m.id, t.pct, PM.num(m.pYes, 0.5), PM.pct);
      t.pctLabel.textContent = 'yes';
    }
    if (many) fillNames(t, m, low ? 0 : h - 4 - (68 + (marked ? 36 : 0)) * s - (t.q.offsetHeight || 33 * lines * s), 36 * s, w > 340 * s);
    else t.more.hidden = true;
    t.chart.hidden = h - (rest + 18) * s - (t.q.offsetHeight || 33 * lines * s) < 20 * s; // a small tile keeps its words and drops the line
    if (!many) t.chart.replaceChildren(PM.chart(m, resolved ? PM.num(m.resolvedAt, serverNow()) : serverNow(), false));

    roll('vol-' + m.id, t.volume, PM.num(m.volume), function (v) { return PM.coins(v) + ' points in play'; });
    t.people.textContent = people(m.traders);
    var counting = m.status === 'open' && !!m.closesAt;
    t.closes.hidden = !counting;
    if (counting) {
      t.closes.setAttribute('data-closes', String(m.closesAt));
      t.closes.textContent = 'closes in ' + PM.countdown(m.closesAt - serverNow());
    } else {
      t.closes.removeAttribute('data-closes');
    }
  }

  /** As many names as fit, the best chance first. `room` and `row` are heights in px. */
  function fillNames(t, m, room, row, two) {
    t.names.className = 'tile-names' + (two ? ' tile-names-two' : '');
    var fit = Math.max(0, Math.min(m.options.length, Math.floor(room / row) * (two ? 2 : 1)));
    var rows = PM.ranked(m).slice(0, fit);
    var left = m.options.length - fit;
    t.more.hidden = !left;
    t.more.textContent = fit ? 'and ' + left + ' more' : m.options.length + ' names';
    while (t.names.children.length > fit) t.names.lastChild.remove();
    while (t.names.children.length < fit) t.names.append(el('div', { class: 'tile-name' }, el('span', {}), el('strong', {})));
    rows.forEach(function (o, i) { nameRow(t.names.children[i], o); });
    // Long names: smaller letters first, then one column.
    for (var size = 21; size >= 15; size -= 1) {
      t.names.style.setProperty('--name', size + 'px');
      if (!Array.from(t.names.children).some(function (n) { return n.firstChild.scrollWidth > n.firstChild.clientWidth; })) return;
    }
    if (two) fillNames(t, m, room, row, false);
  }
  function nameRow(node, o) {
    node.style.setProperty('--p', (PM.num(o.p) * 100).toFixed(1) + '%');
    node.firstChild.textContent = o.name;
    node.lastChild.textContent = PM.pct(o.p);
    return node;
  }

  // ---- numbers that roll to their new value when a bet lands

  var rolls = new Map(); // key -> { node, format, value, from, target, start }
  var rolling = false;
  var ROLL_MS = 700;
  var calm = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  function forget(key) {
    rolls.delete(key);
  }
  function roll(key, node, target, format) {
    var r = rolls.get(key);
    if (!r || calm || document.hidden) {
      rolls.set(key, { node: node, format: format, value: target, from: target, target: target, start: 0 });
      node.textContent = format(target);
      return;
    }
    r.node = node;
    r.format = format;
    if (r.target !== target) {
      r.from = r.value;
      r.target = target;
      r.start = Date.now();
      if (!rolling) {
        rolling = true;
        window.requestAnimationFrame(rollFrame);
      }
    }
    node.textContent = format(r.value);
  }
  function rollFrame() {
    var now = Date.now();
    var more = false;
    rolls.forEach(function (r) {
      if (r.value === r.target) return;
      var k = Math.min(1, Math.max(0, (now - r.start) / ROLL_MS));
      r.value = k >= 1 ? r.target : r.from + (r.target - r.from) * (1 - Math.pow(1 - k, 3));
      r.node.textContent = r.format(r.value);
      if (k < 1) more = true;
    });
    rolling = more;
    if (more) window.requestAnimationFrame(rollFrame);
  }

  // ---- spotlight

  function renderSpot() {
    var m = spotId ? marketById(spotId) : null;
    if (!m || !isLive(m)) {
      pickSpot();
      m = spotId ? marketById(spotId) : null;
    }
    if (!m) {
      nodes.spot.replaceChildren();
      return;
    }
    var facts = el('dl', { class: 'spot-facts' },
      el('dt', { text: 'Points in play' }), el('dd', { text: PM.coins(m.volume) }),
      el('dt', { text: 'People in' }), el('dd', { text: String(m.traders) }),
      el('dt', { text: 'Asked by' }), el('dd', { text: m.createdByName }));
    if (m.status === 'open' && m.closesAt) {
      facts.append(el('dt', { text: 'Closes in' }),
        el('dd', { class: 'js-countdown', 'data-closes': m.closesAt, 'data-bare': '1', text: PM.countdown(m.closesAt - serverNow()) }));
    } else if (m.status === 'closed') {
      facts.append(el('dt', { text: 'Predictions' }), el('dd', { text: 'Closed' }));
    }

    var kind = kindOf(m);
    var many = PM.isMany(m);
    var pct = el('span', { class: 'spot-pct' });
    if (!many) roll('pct-' + m.id, pct, PM.num(m.pYes, 0.5), PM.pct);
    var onNames = PM.ranked(m).filter(function (o) { return (o.holders || []).length > 0; }).slice(0, 3);
    nodes.spot.replaceChildren(el('div', { class: 'spot' + kindClass(kind) + (m.highlighted ? ' spot-featured' : '') },
      el('div', { class: 'spot-main' },
        el('p', { class: 'spot-kind' }, kind ? el('span', { class: 'spot-cat', text: kind.name }) : null,
          el('span', { text: m.highlighted ? 'Featured market' : PM.num(m.volume) > 0 ? 'One of the biggest markets' : 'No predictions yet' })),
        el('h2', { class: 'spot-q', text: m.question }),
        many ? el('div', { class: 'spot-names', style: '--n:' + m.options.length }, PM.ranked(m).map(function (o) {
          return nameRow(el('div', { class: 'spot-name' }, el('span', {}), el('strong', {})), o);
        })) : [el('div', { class: 'spot-odds' }, pct, el('span', { class: 'spot-pct-label', text: 'chance of yes' })),
        el('div', { class: 'spot-chart' }, PM.chart(m, serverNow(), true),
          el('span', { class: 'chart-label chart-label-top', text: '100%' }),
          el('span', { class: 'chart-label chart-label-mid', text: '50%' }),
          el('span', { class: 'chart-label chart-label-low', text: '0%' }))]),
      el('aside', { class: 'spot-side' },
        facts,
        many ? onNames.map(function (o) { return holders('If ' + o.name + ', they get', o.holders, '', 3); })
          : [holders('If yes, they get', m.yesHolders, 'yes-text'), holders('If no, they get', m.noHolders, 'no-text')])));
  }

  function holders(title, rows, cls, most) {
    var list = el('ol', { class: 'spot-list' });
    if (!rows || !rows.length) list.appendChild(el('li', { class: 'muted', text: 'Nobody yet' }));
    else rows.slice(0, most || 5).forEach(function (r) {
      list.appendChild(el('li', {}, el('span', { class: 'n', text: r.name }), el('span', { class: cls, text: PM.coins(r.shares) })));
    });
    return el('div', {}, el('h3', { text: title }), list);
  }

  // ---- standings

  function renderRanks() {
    var rows = snap.leaderboard;
    var settled = PM.allSettled(snap);
    var withPrize = PM.showPrizeColumn(snap);
    var body = el('tbody');
    rows.forEach(function (r, i) {
      body.appendChild(el('tr', {},
        el('td', { text: String(PM.num(r.place, i + 1)) }),
        el('td', { text: r.name }),
        el('td', { class: 'num', text: PM.coins(PM.num(r.points, r.netWorth)) }),
        withPrize ? el('td', { class: 'num win', text: PM.num(r.payout) > 0 ? PM.money(r.payout) : '' }) : null));
    });
    nodes.ranks.replaceChildren(el('div', { class: 'ranks' },
      el('h2', { text: settled ? 'Final standings' : 'Standings' }),
      el('table', {},
        el('thead', {}, el('tr', {},
          el('th', { text: 'Place' }),
          el('th', { text: 'Name' }),
          el('th', { class: 'num', text: settled ? 'Points' : 'Points, with open predictions' }),
          withPrize ? el('th', { class: 'num', text: settled ? 'Prize' : 'Prize if it ended now' }) : null)),
        body)));
    // Everyone is in the table, so it gets smaller when there are many players.
    var panel = nodes.ranks.firstChild;
    for (var part = 100; part >= 35; part -= 5) {
      panel.style.setProperty('--fit', String(part / 100));
      if (panel.scrollHeight <= panel.clientHeight + 1) break;
    }
  }

  // ---- end-of-day awards, shown when the host asks for them

  function renderAwards() {
    var a = snap.awards || {};
    var rows = [
      ['Best predictor', a.bestTrader && a.bestTrader.name, a.bestTrader && PM.signed(a.bestTrader.won) + ' points today'],
      ['Worst call', a.worstCall && a.worstCall.name, a.worstCall && 'Lost ' + PM.coins(a.worstCall.lost) + ' on: ' + a.worstCall.question],
      ['Boldest prediction', a.biggestBet && a.biggestBet.name, a.biggestBet && PM.coins(a.biggestBet.amount) + ' points on ' + a.biggestBet.side + ': ' + a.biggestBet.question],
      ['Most questions asked', a.mostQuestions && a.mostQuestions.name, a.mostQuestions && a.mostQuestions.count + (a.mostQuestions.count === 1 ? ' question' : ' questions') + ' on the board']
    ];
    nodes.awards.replaceChildren(el('div', { class: 'awards' },
      el('h2', { text: 'Awards' }),
      el('dl', {}, rows.map(function (r) {
        return el('div', { class: 'award' },
          el('dt', { text: r[0] }),
          el('dd', {}, el('strong', { class: r[1] ? '' : 'muted', text: r[1] || 'Nobody yet' }), r[1] ? el('span', { text: r[2] }) : null));
      }))));
  }

  // ---- result card, shown when the host settles a market

  function showNextResult() {
    var now = Date.now();
    if (resultUntil > now) return;
    if (!nodes.result.hidden) {
      nodes.result.hidden = true;
      shownResult = null;
      render();
    }
    while (resultQueue.length) {
      var m = marketById(resultQueue.shift());
      if (!m || m.status !== 'resolved') continue; // undone or removed before its turn
      var lines = [];
      if (m.outcome === 'void') lines.push('Everyone got their points back.');
      else {
        if (m.best) lines.push([el('strong', { text: m.best.name }), ' won the most: ', el('strong', { text: PM.signed(m.best.net) })]);
        if (m.worst) lines.push([el('strong', { text: m.worst.name }), ' lost the most: ', el('strong', { text: PM.signed(m.worst.net) })]);
        if (!lines.length) lines.push(PM.num(m.traders) ? 'Nobody won or lost points on this one.' : 'Nobody predicted this one.');
      }
      nodes.result.className = 'tv-result' + (m.outcome === 'yes' ? ' tv-result-yes' : m.outcome === 'no' ? ' tv-result-no' : m.outcomeName ? ' tv-result-name' : '');
      var word = PM.answerWord(m);
      nodes.result.replaceChildren(
        el('p', { class: 'tv-result-q', text: m.question }),
        el('p', { class: 'tv-result-word', style: m.outcomeName ? 'font-size:min(20vh, ' + (100 / Math.max(5, word.length)).toFixed(1) + 'vw)' : null, text: word }),
        el('div', { class: 'tv-result-who' }, lines.map(function (line) { return el('p', {}, line); })));
      playSound(m.outcome === 'void' ? 'bet' : m.outcomeName ? 'yes' : m.outcome);
      nodes.result.hidden = false;
      resultUntil = now + RESULT_MS;
      shownResult = { id: m.id, outcome: m.outcome };
      return;
    }
  }

  // ---------------------------------------------------------- sound

  // Two short tones for a bet, three for a result: rising for yes, falling for no.
  var TONES = { bet: [660, 880], yes: [523, 659, 784], no: [523, 415, 330] };
  var audio = null;

  function audioReady() {
    var Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return false;
    try {
      if (!audio) audio = new Ctx();
      return audio.state === 'running';
    } catch (_) {
      return false;
    }
  }
  function playSound(kind) {
    var tones = TONES[kind];
    if (!snap || !snap.sound || !tones || !audioReady()) return;
    try {
      var step = kind === 'bet' ? 0.09 : 0.2;
      tones.forEach(function (hz, i) {
        var at = audio.currentTime + i * step;
        var osc = audio.createOscillator();
        var gain = audio.createGain();
        osc.type = 'triangle';
        osc.frequency.value = hz;
        gain.gain.setValueAtTime(0.0001, at);
        gain.gain.exponentialRampToValueAtTime(kind === 'bet' ? 0.12 : 0.25, at + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, at + step * 1.8);
        osc.connect(gain);
        gain.connect(audio.destination);
        osc.start(at);
        osc.stop(at + step * 2);
      });
    } catch (err) {
      console.warn('No sound:', err && err.message);
    }
  }
  // Chrome keeps a page silent until somebody clicks it once.
  function renderSoundNote() {
    $('#sound-note').hidden = !(snap && snap.sound) || audioReady();
  }
  function unlockSound() {
    if (!snap || !snap.sound) return;
    audioReady();
    if (audio && audio.state !== 'running') audio.resume().then(renderSoundNote, renderSoundNote);
    else renderSoundNote();
  }
  document.addEventListener('click', unlockSound);
  document.addEventListener('keydown', function (ev) {
    unlockSound();
    if (ev.key !== 'f' && ev.key !== 'F') return;
    if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
    var change = document.fullscreenElement
      ? document.exitFullscreen && document.exitFullscreen()
      : document.documentElement.requestFullscreen && document.documentElement.requestFullscreen();
    if (change && change.catch) change.catch(function () { /* the browser said no; the page still works */ });
  });

  // ---------------------------------------------------------- clock and timers

  function renderClock() {
    var d = new Date();
    var h = d.getHours();
    var mins = d.getMinutes();
    var secs = d.getSeconds();
    var h12 = h % 12 === 0 ? 12 : h % 12;
    var text = h12 + ':' + (mins < 10 ? '0' : '') + mins + ':' + (secs < 10 ? '0' : '') + secs;
    $('#clock').replaceChildren(text, el('small', { text: h < 12 ? 'AM' : 'PM' }));
  }

  function everySecond() {
    renderClock();
    var list = document.querySelectorAll('.js-countdown');
    for (var i = 0; i < list.length; i += 1) {
      var closes = Number(list[i].getAttribute('data-closes'));
      if (!isFinite(closes)) continue;
      var text = PM.countdown(closes - serverNow());
      list[i].textContent = list[i].getAttribute('data-bare') ? text : 'closes in ' + text;
    }
    var now = Date.now();
    showNextResult();
    advance();
    if (snap && railPages > 1 && now - railPageAt >= RAIL_PAGE_MS) {
      railPage = (railPage + 1) % railPages;
      railPageAt = now;
      renderTop();
    }
    // Repaint the board when a settled market is due to leave it, and now and then so the charts reach the present.
    if (snap && view === 'board' && (now - boardPaintedAt > 10000 || (boardMarkets().length > MAX_TILES && turnNow() !== boardTurn) || tiles.size !== Math.min(MAX_TILES, boardMarkets().length))) renderBoard();
  }

  function guarded(fn) {
    return function () {
      try {
        fn();
      } catch (err) {
        console.error(err); // one bad frame must not stop the clock
      }
    };
  }

  renderClock();
  setInterval(guarded(everySecond), 1000);
  window.addEventListener('resize', guarded(function () { if (snap) render(); }));
})();
