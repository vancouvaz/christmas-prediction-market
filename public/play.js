/* Phone page: join, see the markets, bet yes or no, cash out, ask a question, see the standings. */
(function () {
  'use strict';

  var PM = window.PM;
  if (!PM) {
    document.body.textContent = 'The page did not load fully. Reload it.';
    return;
  }
  var el = PM.el;
  var $ = PM.$;

  var QUICK_BETS = [10, 25, 50, 100];

  var snap = null;        // latest public snapshot
  var me = null;          // my player record, or null before joining
  var clockOffset = 0;    // server time minus phone time
  var tab = 'markets';
  var TODO = 'todo', DONE = 'done';
  var which = '';         // all questions (empty), or only those this player has not predicted on yet, or has
  var cat = '';           // the group on the screen; empty shows them all
  var order = 'group';    // in their groups, the newest first, or the most points first
  try { order = localStorage.getItem('pm-order') || order; } catch (e) { /* private mode: it starts in groups */ }
  if (['group', 'newest', 'points'].indexOf(order) < 0) order = 'group';
  var groupsKey = '';
  var openId = null;      // the market whose page is open, or null for the lists
  var side = 'yes';       // side picked on the market page: yes, no, the id of a name, or empty when no name is picked yet
  var pickFor = null;     // { id, side }: what was tapped in the list, for the page that opens now
  var busy = false;
  var meTimer = null;
  var cashOut = null;     // { marketId, side, part, points, key } while the cash-out question is up; part 1 is all of it, points is a typed amount
  var betKey = null;      // { id, sig } so the same bet sent twice counts once
  var answersSeen = null; // market id -> its answer, or '' when there is none yet
  var resultsDue = [];    // { id, before }: markets whose answer just came, changed or was taken back

  var views = {
    loading: $('#view-loading'), error: $('#view-error'), join: $('#view-join'),
    rejoin: $('#view-rejoin'), main: $('#view-main')
  };
  function show(name) {
    Object.keys(views).forEach(function (k) { views[k].hidden = k !== name; });
  }
  function serverNow() {
    return Date.now() + clockOffset;
  }
  function marketById(id) {
    if (!snap || !id) return null;
    for (var i = 0; i < snap.markets.length; i += 1) if (snap.markets[i].id === id) return snap.markets[i];
    return null;
  }
  function positionFor(id) {
    if (!me || !Array.isArray(me.positions)) return null;
    for (var i = 0; i < me.positions.length; i += 1) if (me.positions[i].marketId === id) return me.positions[i];
    return null;
  }
  function holds(pos, s) {
    return PM.held(pos, s) >= 0.01;
  }
  /** The sides of this question that the player has points on. */
  function mySides(m, pos) {
    return PM.sides(m).filter(function (s) { return holds(pos, s); });
  }
  function sideClass(s) {
    return s === 'yes' || s === 'no' ? s + '-text' : '';
  }
  function capital(text) {
    return text.charAt(0).toUpperCase() + text.slice(1);
  }
  function myPoints() {
    return Math.max(0, Math.floor(PM.num(me && me.balance)));
  }
  function setError(node, message) {
    node.textContent = message || '';
    node.hidden = !message;
  }
  function newKey() {
    var out = '';
    while (out.length < 16) out += Math.random().toString(36).slice(2);
    return out.slice(0, 16);
  }

  // ---------------------------------------------------------- start

  function start() {
    show('loading');
    PM.api('/api/me').then(function (data) {
      me = data.player || null;
      readHash();
      show(me ? 'main' : 'join');
      render();
    }, function (err) {
      $('#error-text').textContent = err.message;
      show('error');
    });
  }
  $('#error-retry').addEventListener('click', start);

  PM.live(function (data) {
    snap = data;
    clockOffset = PM.num(data.now, Date.now()) - Date.now();
    noteResults();
    render();
    if (me) refreshMeSoon();
  }, function (online) {
    $('#offline').hidden = online;
  });

  function refreshMeSoon() {
    if (meTimer) return;
    meTimer = setTimeout(function () {
      meTimer = null;
      PM.api('/api/me').then(function (data) {
        if (data.player) {
          me = data.player;
          tellResults();
        } else if (me) {
          // The host removed this player, the game was reset, or the player got back in on another phone.
          me = null;
          closeSheet();
          show('join');
        }
        render();
      }, function () { /* the offline banner covers this */ });
    }, 150);
  }

  // When a market I bet on gets its answer, say what it did for me.
  function noteResults() {
    var next = {};
    snap.markets.forEach(function (m) {
      var answer = m.status === 'resolved' ? String(m.outcome) : '';
      if (answersSeen && m.id in answersSeen && answersSeen[m.id] !== answer) resultsDue.push({ id: m.id, before: answersSeen[m.id] });
      next[m.id] = answer;
    });
    answersSeen = next;
  }
  function tellResults() {
    while (resultsDue.length) {
      var due = resultsDue.shift();
      var m = marketById(due.id);
      var pos = positionFor(due.id);
      if (!m || !pos) continue;
      var still = PM.sides(m).some(function (s) { return PM.held(pos, s) > 0; });
      if (m.status !== 'resolved') PM.toast('The host took back the answer: ' + m.question + (still ? ' Your prediction counts again.' : ''));
      else PM.toast((due.before ? 'The answer changed. ' : '') + resultWord(m) + ': ' + m.question + ' ' + resultLine(m, pos));
    }
  }
  function resultWord(m) {
    return PM.answerWord(m);
  }
  function netOf(pos) {
    return PM.num(pos.payout) + PM.num(pos.got) - PM.num(pos.spent);
  }
  function resultLine(m, pos) {
    if (m.outcome === 'void') return 'You got your points back.';
    var net = netOf(pos);
    if (net >= 0.5) return 'You won ' + PM.coins(net) + ' points.';
    if (net <= -0.5) return 'You lost ' + PM.coins(-net) + ' points.';
    return 'You broke even.';
  }

  // ---------------------------------------------------------- join and get back in

  function enter(data, isNew) {
    me = data.player || null;
    show(me ? 'main' : 'join');
    render();
    if (me && isNew) openCodeSheet();
  }

  $('#join-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    if (busy) return;
    var name = $('#join-name').value.trim();
    var error = $('#join-error');
    if (!name) {
      setError(error, 'Type your name first.');
      return;
    }
    busy = true;
    $('#join-button').disabled = true;
    setError(error, '');
    PM.api('/api/join', { body: { name: name } }).then(function (data) {
      enter(data, true);
    }, function (err) {
      if (err.reason === 'name_taken') $('#rejoin-name').value = name;
      setError(error, err.message);
    }).finally(function () {
      busy = false;
      $('#join-button').disabled = false;
    });
  });
  $('#join-to-rejoin').addEventListener('click', function () {
    if (!$('#rejoin-name').value) $('#rejoin-name').value = $('#join-name').value;
    show('rejoin');
  });
  $('#rejoin-to-join').addEventListener('click', function () { show('join'); });

  $('#rejoin-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    if (busy) return;
    var error = $('#rejoin-error');
    var code = $('#rejoin-code').value.replace(/[^0-9]/g, '');
    if (code.length !== 4) {
      setError(error, 'The code has 4 digits.');
      return;
    }
    busy = true;
    $('#rejoin-button').disabled = true;
    setError(error, '');
    PM.api('/api/rejoin', { body: { name: $('#rejoin-name').value, code: code } }).then(function (data) {
      $('#rejoin-code').value = '';
      enter(data, false);
    }, function (err) {
      setError(error, err.message);
    }).finally(function () {
      busy = false;
      $('#rejoin-button').disabled = false;
    });
  });

  // ---------------------------------------------------------- moving around

  // The open market is in the address, so the phone's own Back button works.
  function readHash() {
    var match = /^#(m_[0-9a-f]{8})$/.exec(window.location.hash || '');
    var next = match ? match[1] : null;
    if (next !== openId) {
      openId = next;
      side = pickFor && pickFor.id === next ? pickFor.side : '';
      pickFor = null;
      setError($('#mk-error'), '');
      if (openId) {
        $('#mk-amount').value = String(Math.min(50, Math.max(1, myPoints())));
        window.scrollTo(0, 0);
      }
    }
  }
  window.addEventListener('hashchange', function () {
    readHash();
    render();
  });
  function openMarket(id, pick) {
    pickFor = { id: id, side: pick || '' };
    window.location.hash = id;
  }
  $('#mk-back').addEventListener('click', function () {
    window.location.hash = '';
  });
  Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (button) {
    button.addEventListener('click', function () {
      tab = button.getAttribute('data-tab');
      render();
    });
  });

  // ---------------------------------------------------------- render

  function render() {
    if (snap) {
      document.title = snap.title;
      $('#join-title').textContent = snap.title;
      var steps = [
        'You start with ' + PM.coins(snap.startBalance) + ' points.',
        'Predict an answer with some of them. If you are right, you win points.',
        PM.prizeRule(snap) || 'The person with the most points at the end of the day wins.'
      ];
      $('#join-steps').replaceChildren.apply($('#join-steps'), steps.map(function (text) { return el('li', { text: text }); }));
    }
    if (!me) return;
    $('#me-name').textContent = me.name;
    $('#me-balance').textContent = PM.coins(Math.max(0, PM.num(me.balance))); // rounded like the standings
    $('#paused').hidden = !isPaused();

    var m = openId ? marketById(openId) : null;
    $('#home').hidden = !!m;
    $('#market').hidden = !m;
    if (m) {
      $('#market').style.setProperty('--bar-height', $('#view-main .bar').offsetHeight + 'px');
      renderMarket(m);
    } else {
      Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (button) {
        button.setAttribute('aria-selected', String(button.getAttribute('data-tab') === tab));
      });
      ['markets', 'bets', 'ranks'].forEach(function (name) { $('#tab-' + name).hidden = tab !== name; });
      $('#tab-ask').hidden = tab !== 'markets';
      $('#find').hidden = true;
      $('#filters').hidden = true;
      if (tab === 'markets') {
        renderAsk();
        renderMarkets();
      }
      if (tab === 'bets') renderBets();
      if (tab === 'ranks') renderRanks();
    }
    if (cashOut) renderCashOut();
  }

  function people(n) {
    return n + (n === 1 ? ' person' : ' people');
  }
  function closesNode(m) {
    return el('span', { class: 'js-countdown', 'data-closes': m.closesAt, text: 'closes in ' + PM.countdown(m.closesAt - serverNow()) });
  }
  function facts(m) {
    var out = [el('span', { text: PM.coins(m.volume) + ' points in play' }), el('span', { text: people(m.traders) })];
    if (m.status === 'open' && m.closesAt) out.push(closesNode(m));
    return out;
  }
  function askFirst(text) {
    return el('div', { class: 'empty' },
      el('p', { text: text }),
      el('p', { style: 'margin-top:12px' },
        el('button', { class: 'btn btn-primary', type: 'button', onclick: function () { tab = 'markets'; render(); $('#ask-text').focus(); } }, 'Ask the first question')));
  }

  // ---- market list

  // Each scan gets its own order, so people do not all predict on the same first questions.
  // It stays the same while the page is open, also after a refresh.
  var ORDER_KEY = 'xmas-order';
  var orderSeed = '';
  try {
    orderSeed = window.sessionStorage.getItem(ORDER_KEY) || '';
  } catch (_) { /* private browsing: a refresh then gives a new order */ }
  if (!orderSeed) {
    orderSeed = String(Math.random());
    try { window.sessionStorage.setItem(ORDER_KEY, orderSeed); } catch (_) { /* same */ }
  }
  /** A number that looks random, but is always the same for this phone and this id. */
  function shuffled(id) {
    var text = orderSeed + id;
    var h = 2166136261;
    for (var i = 0; i < text.length; i += 1) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    return (h ^ (h >>> 13)) >>> 0;
  }

  function renderMarkets() {
    var box = $('#tab-markets');
    if (!snap) {
      box.replaceChildren(el('p', { class: 'empty', text: 'Loading the markets…' }));
      return;
    }
    // Only questions that people can still predict on. A closed or settled one stays in My picks for those who are in it.
    var list = snap.markets.filter(function (m) { return m.status === 'open'; }).sort(function (a, b) {
      return (b.highlighted ? 1 : 0) - (a.highlighted ? 1 : 0) || shuffled(a.id) - shuffled(b.id);
    });
    if (!list.length) {
      $('#find').hidden = true;
      $('#filters').hidden = true;
      box.replaceChildren(snap.markets.length
        ? el('p', { class: 'empty', text: 'No question is open right now. Your results are in My picks.' })
        : askFirst('No markets yet.'));
      return;
    }
    if (order === 'newest') list.sort(function (a, b) { return PM.num(b.openedAt) - PM.num(a.openedAt); });
    if (order === 'points') list.sort(function (a, b) { return PM.num(b.volume) - PM.num(a.volume); });
    var cats = (snap.categories || []).filter(function (c) {
      return list.some(function (m) { return m.category === c.id; });
    }).sort(function (a, b) { return shuffled(a.id) - shuffled(b.id); });
    $('#find').hidden = false;
    var wanted = findWords();
    $('#find-clear').hidden = !wanted.length;
    if (wanted.length) { // a search looks at every question, in all categories
      $('#filters').hidden = true;
      renderFound(box, list, wanted);
      return;
    }
    if (!cats.some(function (c) { return c.id === cat; })) cat = '';
    renderFilters((snap.categories || []).filter(function (c) { return cats.indexOf(c) >= 0; }), list);
    var name = cat ? cats.filter(function (c) { return c.id === cat; })[0].name : '';
    list = list.filter(function (m) { return (!cat || m.category === cat) && (!which || predicted(m) === (which === DONE)); });
    if (!list.length) {
      box.replaceChildren(el('div', { class: 'empty' },
        el('p', { text: (which === DONE ? 'You have not predicted yet' : 'You have predicted on every question') + (name ? ' in ' + name : '') + '.' }),
        el('p', { style: 'margin-top:12px' }, el('button', { class: 'btn btn-primary', type: 'button', onclick: function () {
          which = '';
          cat = '';
          renderMarkets();
        } }, 'Show all questions'))));
      return;
    }
    if (order !== 'group') {
      var head = (name ? name + ', ' : '') + (order === 'newest' ? 'newest first' : 'most points first');
      box.replaceChildren(el('section', { class: 'cat-group stack' }, el('h2', { class: 'cat-title', text: head.charAt(0).toUpperCase() + head.slice(1) }), list.map(marketCard)));
      return;
    }

    // The questions stand under their category.
    var out = [];
    var group = function (name, items) {
      if (!items.length) return;
      out.push(el('section', { class: 'cat-group stack' }, el('h2', { class: 'cat-title', text: name }), items.map(marketCard)));
    };
    cats.forEach(function (c) { group(c.name, list.filter(function (m) { return m.category === c.id; })); });
    group('', list.filter(function (m) { return !cats.some(function (c) { return c.id === m.category; }); }));
    box.replaceChildren.apply(box, out);
  }

  // ---- search

  function plain(text) {
    var t = String(text).toLowerCase();
    if (t.normalize) t = t.normalize('NFD').replace(/[\u0300-\u036f]/g, ''); // é is found with e
    return t.replace(/['\u2018\u2019]/g, '');
  }
  function findWords() {
    return plain($('#find-text').value).split(/\s+/).filter(Boolean);
  }
  function renderFound(box, list, wanted) {
    var names = {};
    (snap.categories || []).forEach(function (c) { names[c.id] = c.name; });
    var found = list.filter(function (m) {
      var text = plain(m.question + ' ' + (names[m.category] || '') + ' ' + (m.options || []).map(function (o) { return o.name; }).join(' '));
      return wanted.every(function (w) { return text.indexOf(w) >= 0; });
    });
    if (!found.length) {
      box.replaceChildren(el('div', { class: 'empty' },
        el('p', { text: 'No question has these words.' }),
        el('p', { style: 'margin-top:12px' }, el('button', { class: 'btn btn-primary', type: 'button', onclick: function () {
          clearFind();
          $('#ask-text').focus();
        } }, 'Ask it yourself'))));
      return;
    }
    box.replaceChildren(el('section', { class: 'cat-group stack' },
      el('h2', { class: 'cat-title', role: 'status', text: found.length + (found.length === 1 ? ' question found' : ' questions found') }), found.map(marketCard)));
  }
  function clearFind() {
    $('#find-text').value = '';
    renderMarkets();
  }
  $('#find-text').addEventListener('input', renderMarkets);
  $('#find-text').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') $('#find-text').blur(); // puts the keyboard away, so the results show
  });
  $('#find-clear').addEventListener('click', clearFind);

  // ---- which questions, and in which order. The three work together.

  var showParts = [].slice.call(document.querySelectorAll('.show-part'));
  showParts.forEach(function (b) {
    b.addEventListener('click', function () { which = b.getAttribute('data-show'); renderMarkets(); });
  });
  $('#pick-group').addEventListener('change', function () { cat = this.value; renderMarkets(); });
  $('#pick-order').addEventListener('change', function () {
    order = this.value;
    try { localStorage.setItem('pm-order', order); } catch (e) { /* private mode: it is kept until the page closes */ }
    renderMarkets();
  });
  function predicted(m) { return !!positionFor(m.id); }

  function renderFilters(cats, list) {
    $('#filters').hidden = false;
    var inGroup = cat ? list.filter(function (m) { return m.category === cat; }) : list;
    var done = inGroup.filter(predicted).length;
    showParts.forEach(function (b) {
      var id = b.getAttribute('data-show');
      b.setAttribute('aria-pressed', String(id === which));
      b.querySelector('strong').textContent = id === TODO ? inGroup.length - done : id === DONE ? done : inGroup.length;
    });
    $('#pick-order').value = order;
    var pick = $('#pick-group');
    if (document.activeElement === pick && pick.value === cat) return; // do not change a menu that is open under the finger
    var all = [{ id: '', name: 'All groups' }].concat(cats);
    var key = JSON.stringify(all.map(function (c) { return [c.id, c.name]; }));
    if (key !== groupsKey) {
      groupsKey = key;
      pick.replaceChildren.apply(pick, all.map(function (c) { return el('option', { value: c.id, text: c.name }); }));
    }
    pick.value = cat;
  }

  function marketCard(m) {
    var pos = positionFor(m.id);
    var settled = m.status === 'resolved';
    var many = PM.isMany(m);
    var big = settled
      ? el('span', { class: 'mc-pct ' + (m.outcome === 'yes' ? 'yes-text' : m.outcome === 'no' ? 'no-text' : 'mc-pct-word'), text: resultWord(m) })
      : el('span', { class: 'mc-pct', text: PM.pct(m.pYes) });
    var card = el('article', { class: 'card' + (m.highlighted && !settled ? ' card-featured' : '') },
      el('button', { class: 'mc-head', type: 'button', onclick: function () { openMarket(m.id); } },
        el('span', { class: 'mc-q', text: m.question }),
        many && !settled ? null : el('span', { class: 'mc-odds' }, big, el('span', { class: 'small muted', text: settled ? '' : 'yes' }))));

    if (many && m.status === 'open') {
      var first = PM.ranked(m).slice(0, 3);
      card.appendChild(el('div', { class: 'names', style: 'margin-top:12px' }, first.map(function (o) {
        return nameButton(o, false, function () { openMarket(m.id, o.id); });
      })));
      if (m.options.length > first.length) {
        card.appendChild(el('button', { class: 'btn btn-wide', type: 'button', style: 'margin-top:8px', onclick: function () { openMarket(m.id); } }, 'See all ' + m.options.length + ' names'));
      }
    } else if (m.status === 'open') {
      card.appendChild(el('div', { class: 'pair', style: 'margin-top:12px' },
        el('button', { class: 'btn btn-yes', type: 'button', onclick: function () { openMarket(m.id, 'yes'); } }, 'Yes ' + PM.price(m.pYes, 'yes')),
        el('button', { class: 'btn btn-no', type: 'button', onclick: function () { openMarket(m.id, 'no'); } }, 'No ' + PM.price(m.pYes, 'no'))));
    }
    var line = el('div', { class: 'card-facts' });
    if (!settled && pos) {
      var sides = mySides(m, pos);
      line.appendChild(el('span', { class: 'strong ' + (sides.length === 1 ? sideClass(sides[0]) : ''),
        text: sides.length ? 'You predicted ' + sides.map(function (s) { return PM.sideWord(m, s); }).join(' and ') : 'You cashed out' }));
    }
    if (settled && pos) line.appendChild(el('span', { class: 'strong', text: resultLine(m, pos) }));
    else if (m.status === 'closed') line.appendChild(el('span', { text: 'Predictions are closed' }));
    facts(m).forEach(function (node) { line.appendChild(node); });
    card.appendChild(line);
    return card;
  }

  // ---- one market

  /** The host can stop every prediction and cash-out for a while. */
  function isPaused() { return !!snap && snap.paused === true; }
  function canPlay(m) { return m.status === 'open' && !isPaused(); }

  /** One name with its chance. The bar behind it is as long as the chance. */
  function nameButton(o, pressed, onclick) {
    var b = el('button', { class: 'name', type: 'button', onclick: onclick }, el('span', { class: 'name-text' }), el('strong', {}));
    fillName(b, o, pressed);
    return b;
  }
  function fillName(b, o, pressed) {
    b.style.setProperty('--p', (PM.num(o.p) * 100).toFixed(1) + '%');
    b.setAttribute('aria-pressed', String(!!pressed));
    b.firstChild.textContent = o.name;
    b.lastChild.textContent = PM.pct(o.p);
  }
  /** All the names, in the order of the list, so that none moves away under the finger. The buttons stay the same ones. */
  function renderNames(box, m, canPick) {
    var key = m.id + JSON.stringify(m.options.map(function (o) { return o.name; }));
    if (box.getAttribute('data-key') !== key) {
      box.setAttribute('data-key', key);
      box.replaceChildren.apply(box, m.options.map(function (o) {
        return nameButton(o, false, function () {
          side = o.id;
          setError($('#mk-error'), '');
          render();
        });
      }));
    }
    m.options.forEach(function (o, i) {
      fillName(box.children[i], o, canPick ? side === o.id : m.outcome === o.id);
      box.children[i].disabled = !canPick;
    });
  }

  function renderMarket(m) {
    var settled = m.status === 'resolved';
    var many = PM.isMany(m);
    if (PM.sides(m).indexOf(side) < 0) side = many ? '' : 'yes';
    var pos = positionFor(m.id);
    $('#mk-odds').hidden = many && !settled;
    $('#mk-chart').hidden = many;
    $('#mk-names-view').hidden = !many || canPlay(m);
    if (many && !canPlay(m)) renderNames($('#mk-names-view'), m, false);
    $('#mk-question').textContent = m.question;
    $('#mk-pct').textContent = settled ? resultWord(m) : PM.pct(m.pYes);
    $('#mk-pct').className = 'mk-pct' + (settled && m.outcome === 'yes' ? ' yes-text' : settled && m.outcome === 'no' ? ' no-text' : '');
    $('#mk-pct-label').textContent = settled ? (m.outcome === 'void' ? 'everyone got their points back' : 'is the answer') : 'chance of yes';
    $('#mk-chart').replaceChildren(PM.chart(m, settled ? PM.num(m.resolvedAt, serverNow()) : serverNow(), true),
      el('span', { class: 'chart-label chart-label-top', text: '100%' }),
      el('span', { class: 'chart-label chart-label-mid', text: '50%' }),
      el('span', { class: 'chart-label chart-label-low', text: '0%' }));
    $('#mk-facts').replaceChildren.apply($('#mk-facts'), facts(m).concat([el('span', { text: 'asked by ' + m.createdByName })]));

    var mine = [];
    if (settled && pos) mine.push(el('p', { class: 'card strong', text: resultLine(m, pos) }));
    if (!settled) mySides(m, pos).forEach(function (s) { mine.push(positionCard(m, pos, s)); });
    $('#mk-mine').replaceChildren.apply($('#mk-mine'), mine);

    $('#mk-bet').hidden = !canPlay(m);
    $('#mk-paused').hidden = m.status !== 'open' || !isPaused();
    $('#mk-closed').hidden = m.status !== 'closed';
    if (canPlay(m)) renderBetBox(m);

    var recent = $('#mk-recent');
    var rows = Array.isArray(m.recent) ? m.recent : [];
    recent.replaceChildren.apply(recent, rows.length ? rows.map(function (t) {
      return el('li', {},
        el('span', { class: 'list-name', text: t.name }),
        el('span', { class: 'list-num' }, t.kind === 'buy' ? PM.coins(t.amount) + ' on ' : 'cashed out ' + PM.coins(t.amount),
          t.kind === 'buy' ? el('span', { class: sideClass(t.side), text: t.label || t.side }) : null));
    }) : [el('li', { class: 'muted', text: 'No predictions yet.' })]);

    if (many) {
      var taken = PM.ranked(m).filter(function (o) { return (o.holders || []).length > 0; });
      $('#mk-holders').replaceChildren.apply($('#mk-holders'), taken.length
        ? taken.map(function (o) { return holderList('If ' + o.name + ', they get', o.holders, 'strong'); })
        : [el('p', { class: 'muted', text: 'Nobody yet' })]);
    } else $('#mk-holders').replaceChildren(holderList('If yes, they get', m.yesHolders, 'yes-text'), holderList('If no, they get', m.noHolders, 'no-text'));
  }

  function holderList(title, rows, cls) {
    var list = el('ul', { class: 'list' });
    if (!rows || !rows.length) list.appendChild(el('li', { class: 'muted', text: 'Nobody yet' }));
    else rows.forEach(function (r) {
      list.appendChild(el('li', {}, el('span', { class: 'list-name', text: r.name }), el('span', { class: cls, text: PM.coins(r.shares) })));
    });
    return el('div', { class: 'holder' }, el('p', { class: 'small muted', text: title }), list);
  }

  function positionCard(m, pos, s) {
    var cash = PM.cashNow(pos, s);
    return el('div', { class: 'card pos' },
      el('p', {}, 'You get ', el('strong', { text: PM.coins(PM.held(pos, s)) + ' points' }), ' if the answer is ', el('strong', { class: sideClass(s), text: PM.sideWord(m, s) }), '.'),
      canPlay(m)
        ? el('button', { class: 'btn', type: 'button', onclick: function () { openCashOut(m.id, s); } }, 'Cash out ' + PM.coins(cash))
        : null);
  }

  // ---- bet box

  function betAmount() {
    var n = Math.floor(Number($('#mk-amount').value));
    return isFinite(n) && n > 0 ? n : 0;
  }
  function renderBetBox(m) {
    var points = myPoints();
    var amount = betAmount();
    var many = PM.isMany(m);
    $('#mk-sides').hidden = many;
    $('#mk-pick').hidden = !many;
    if (many) renderNames($('#mk-names'), m, true);
    else ['yes', 'no'].forEach(function (s) {
      var button = $('#mk-' + s);
      button.textContent = (s === 'yes' ? 'Yes ' : 'No ') + PM.price(m.pYes, s);
      button.setAttribute('aria-pressed', String(side === s));
    });
    var options = QUICK_BETS.filter(function (n) { return n < points; }).concat(points > 0 ? [points] : []);
    $('#mk-chips').replaceChildren.apply($('#mk-chips'), options.map(function (n) {
      return el('button', {
        class: 'chip', type: 'button', 'aria-pressed': String(amount === n),
        onclick: function () { $('#mk-amount').value = String(n); setError($('#mk-error'), ''); render(); }
      }, n === points ? 'All' : PM.coins(n));
    }));

    $('#mk-quote').hidden = !side;
    var shares = side && amount > 0 ? PM.lmsr.sharesFor(m, side, amount) : 0;
    var win = Math.max(0, Math.round(shares) - amount);
    $('#mk-quote').replaceChildren(
      el('dt', { text: 'You get if you are right' }), el('dd', { text: PM.coins(shares) + ' points' }),
      el('dt', { text: 'So you win' }), el('dd', { class: 'yes-text', text: '+' + PM.coins(win) }));

    var confirm = $('#mk-confirm');
    var tooMuch = amount > points;
    if (points < 1) confirm.textContent = 'You have no points left';
    else if (tooMuch) confirm.textContent = 'You only have ' + PM.coins(points) + ' points';
    else if (!side) confirm.textContent = 'Tap a name first';
    else confirm.textContent = busy ? 'Sending your prediction…' : amount > 0 ? 'Predict ' + PM.sideWord(m, side) + ' with ' + PM.coins(amount) + ' to win ' + PM.coins(win) : 'Type an amount';
    confirm.disabled = busy || !side || amount < 1 || tooMuch;
  }
  ['yes', 'no'].forEach(function (s) {
    $('#mk-' + s).addEventListener('click', function () {
      side = s;
      setError($('#mk-error'), '');
      render();
    });
  });
  $('#mk-amount').addEventListener('input', function () {
    var input = $('#mk-amount');
    var digits = input.value.replace(/[^0-9]/g, '').slice(0, 7);
    if (digits !== input.value) input.value = digits;
    setError($('#mk-error'), '');
    render();
  });

  /** Send a bet or a cash-out. No answer from the server means one more try, which is safe because of the key. */
  function sendOnce(path, body) {
    return PM.api(path, { body: body }).catch(function (err) {
      if (err.status) throw err;
      return PM.api(path, { body: body });
    });
  }
  $('#mk-confirm').addEventListener('click', function () {
    var m = marketById(openId);
    var amount = betAmount();
    if (busy || !m || !canPlay(m) || PM.sides(m).indexOf(side) < 0 || amount < 1 || amount > myPoints()) return;
    var picked = side;
    var sig = m.id + '/' + picked + '/' + amount;
    if (!betKey || betKey.sig !== sig) betKey = { id: newKey(), sig: sig };
    busy = true;
    setError($('#mk-error'), '');
    render();
    sendOnce('/api/buy', { marketId: m.id, side: picked, amount: amount, key: betKey.id }).then(function (data) {
      betKey = null;
      if (data.player) me = data.player;
      PM.toast('You predicted ' + PM.sideWord(m, picked) + '. You get ' + PM.coins(data.shares) + ' points if you are right.');
    }, function (err) {
      if (err.status) betKey = null; // the server refused it, so the next try is a new bet
      setError($('#mk-error'), err.message);
    }).finally(function () {
      busy = false;
      render();
    });
  });

  // ---- my bets

  var showFinished = false; // the settled questions in My picks stay folded away until the player asks
  function renderBets() {
    var box = $('#tab-bets');
    if (!snap || !me) return;
    var live = [];
    var settled = [];
    (me.positions || []).forEach(function (pos) {
      var m = marketById(pos.marketId);
      if (!m) return;
      if (m.status === 'resolved') settled.push({ m: m, pos: pos });
      else if (mySides(m, pos).length) live.push({ m: m, pos: pos });
    });
    settled.sort(function (a, b) { return PM.num(b.m.resolvedAt) - PM.num(a.m.resolvedAt); });

    var kids = [];
    if (!live.length && !settled.length) {
      kids.push(el('div', { class: 'empty' },
        el('p', { text: 'You have no predictions yet.' }),
        el('p', { style: 'margin-top:12px' },
          el('button', { class: 'btn btn-primary', type: 'button', onclick: function () { tab = 'markets'; render(); } }, 'See the markets'))));
    }
    if (live.length) kids.push(el('ul', { class: 'card picks' }, live.map(function (row) { return pickRow(row.m, row.pos); })));
    if (settled.length) {
      kids.push(el('button', { class: 'btn btn-small btn-quiet', type: 'button', 'aria-expanded': String(showFinished), onclick: function () { showFinished = !showFinished; renderBets(); } },
        showFinished ? 'Hide finished questions' : 'Show finished questions (' + settled.length + ')'));
      if (showFinished) kids.push(el('ul', { class: 'list' }, settled.map(function (row) {
        var net = netOf(row.pos);
        var isVoid = row.m.outcome === 'void';
        return el('li', {},
          el('span', { class: 'list-name list-wrap', text: row.m.question }),
          el('span', { class: 'list-num strong ' + (isVoid ? 'muted' : net >= 0.5 ? 'yes-text' : net <= -0.5 ? 'no-text' : ''), text: isVoid ? 'Called off' : PM.signed(net) }));
      })));
    }
    kids.push(el('div', { class: 'card', style: 'margin-top:24px' },
      el('p', {}, 'Your code is ', el('strong', { text: me.code || '' })),
      el('p', { class: 'small muted', style: 'margin-top:4px', text: 'You need it if you lose this page or change phones.' })));
    box.replaceChildren(el('div', { class: 'stack' }, kids));
  }

  /** One line per question, so many of them fit on the screen. A tap on the question opens it. */
  function pickRow(m, pos) {
    var sides = mySides(m, pos);
    var paid = Math.max(0, PM.num(pos.spent) - PM.num(pos.got));
    var facts = sides.map(function (s) {
      return el('span', { class: sideClass(s), text: capital(PM.sideWord(m, s)) + ' pays ' + PM.coins(PM.held(pos, s)) });
    }).concat(el('span', { text: 'You paid ' + PM.coins(paid) }));
    var right = !canPlay(m) ? el('span', { class: 'pick-wait', text: m.status === 'open' ? 'Paused' : 'Waiting for the answer' }) : el('div', { class: 'pick-buttons' }, sides.map(function (s) {
      var cash = PM.coins(PM.cashNow(pos, s));
      return el('button', {
        class: 'btn pick-out', type: 'button', 'aria-label': 'Cash out ' + cash + ' points from ' + PM.sideWord(m, s) + ': ' + m.question,
        onclick: function () { openCashOut(m.id, s); }
      }, el('span', { text: 'Cash out ' + (sides.length > 1 ? PM.sideWord(m, s) : '') }), ' ', el('strong', { text: cash }));
    }));
    return el('li', { class: 'pick' },
      el('button', { class: 'pick-main', type: 'button', onclick: function () { openMarket(m.id, sides[0]); } },
        el('span', { class: 'pick-q', text: m.question }),
        el('span', { class: 'pick-facts' }, facts)),
      right);
  }

  // Tick the countdowns without rebuilding the page.
  setInterval(function () {
    var nodes = document.querySelectorAll('.js-countdown');
    for (var i = 0; i < nodes.length; i += 1) {
      var closes = Number(nodes[i].getAttribute('data-closes'));
      if (isFinite(closes)) nodes[i].textContent = 'closes in ' + PM.countdown(closes - serverNow());
    }
  }, 1000);

  // ---------------------------------------------------------- ask

  function renderAsk() {
    var closed = !!snap && snap.questionsOpen === false;
    $('#tab-ask').hidden = closed;
    $('#ask-button').disabled = busy;
    var mine = ((me && me.questions) || []).slice(0, 3);
    var list = $('#ask-mine');
    list.replaceChildren.apply(list, mine.map(function (q) {
      return el('li', {},
        el('span', { class: 'list-name list-wrap', text: q.question }),
        el('span', { class: 'tag', text: q.status === 'pending' ? 'Waiting for the host' : 'Not used' }));
    }));
  }

  $('#ask-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    if (busy) return;
    var text = $('#ask-text').value.trim();
    var error = $('#ask-error');
    if (text.length < 8) {
      setError(error, 'Write a full question.');
      return;
    }
    busy = true;
    $('#ask-button').disabled = true;
    setError(error, '');
    PM.api('/api/ask', { body: { question: text } }).then(function (data) {
      if (data.player) me = data.player;
      $('#ask-text').value = '';
      PM.toast('Sent. It goes live when the host approves it.');
    }, function (err) {
      setError(error, err.message);
    }).finally(function () {
      busy = false;
      render();
    });
  });

  // ---------------------------------------------------------- standings

  function renderRanks() {
    var list = $('#ranks-list');
    var rows = (snap && snap.leaderboard) || [];
    var withPrize = PM.showPrizeColumn(snap);
    var rule = PM.prizeRule(snap);
    $('#ranks-note').textContent = withPrize ? 'Every market has its answer. These are the prizes.' : (rule ? rule + ' ' : '') + 'Open predictions count too.';
    if (!rows.length) {
      list.replaceChildren(el('li', { class: 'muted', text: 'Nobody has joined yet.' }));
      return;
    }
    list.replaceChildren.apply(list, rows.map(function (r, i) {
      return el('li', { class: me && r.id === me.id ? 'list-me' : '' },
        el('span', { class: 'list-rank', text: String(PM.num(r.place, i + 1)) }),
        el('span', { class: 'list-name', text: r.name }),
        el('span', { class: 'list-num', text: PM.coins(PM.num(r.points, r.netWorth)) }),
        withPrize ? el('span', { class: 'list-num prize-text', text: PM.num(r.payout) > 0 ? PM.money(r.payout) : '' }) : null);
    }));
  }

  // ---------------------------------------------------------- the panel at the bottom: my code, and cash out

  function openCodeSheet() {
    cashOut = null;
    $('#sheet-title').textContent = 'You are in, ' + me.name;
    $('#sheet-text').textContent = 'This is your code. Take a screenshot. You need it if you lose this page or change phones.';
    $('#sheet-code').textContent = me.code || '';
    $('#sheet-code').hidden = false;
    $('#sheet-parts').hidden = true;
    $('#sheet-quote').replaceChildren();
    setError($('#sheet-error'), '');
    $('#sheet-cancel').hidden = true;
    $('#sheet-confirm').hidden = false;
    $('#sheet-confirm').disabled = false;
    $('#sheet-confirm').textContent = 'Start playing';
    $('#sheet').hidden = false;
  }
  function openCashOut(marketId, s) {
    cashOut = { marketId: marketId, side: s, part: 1, points: null, key: newKey() };
    $('#sheet-points').value = '';
    $('#sheet-code').hidden = true;
    $('#sheet-cancel').hidden = false;
    setError($('#sheet-error'), '');
    $('#toast').hidden = true; // it would lie on top of the buttons
    $('#sheet').hidden = false;
    renderCashOut();
  }
  function closeSheet() {
    cashOut = null;
    $('#sheet').hidden = true;
  }
  function renderCashOut() {
    var m = marketById(cashOut.marketId);
    var pos = positionFor(cashOut.marketId);
    var confirm = $('#sheet-confirm');
    var s = cashOut.side;
    // The answer to a cash-out got lost, but the prediction is smaller now: it did go through.
    if (cashOut.lost && !busy && PM.held(pos, s) < cashOut.had - 0.005) {
      closeSheet();
      PM.toast('Your cash-out went through.');
      return;
    }
    $('#sheet-text').textContent = m ? m.question : '';
    if (!m || !canPlay(m) || !holds(pos, s)) {
      $('#sheet-title').textContent = m && m.status === 'open' && isPaused() ? 'Predictions are paused' : 'Nothing to cash out';
      $('#sheet-parts').hidden = true;
      $('#sheet-quote').replaceChildren();
      confirm.hidden = true;
      return;
    }
    var all = PM.cashNow(pos, s);
    var held = PM.held(pos, s);
    var word = PM.sideWord(m, s);
    // A part of almost nothing is nothing. But never take a choice away that the player has made.
    $('#sheet-parts').hidden = all < 4 && cashOut.part === 1 && cashOut.points === null;
    var typed = cashOut.points;
    var most = Math.round(all);
    var part = typed === null ? cashOut.part : typed >= all ? 1 : 0;
    $('#sheet-points').disabled = busy;
    Array.from($('#sheet-parts').querySelectorAll('[data-part]')).forEach(function (chip) {
      chip.setAttribute('aria-pressed', String(typed === null && Number(chip.getAttribute('data-part')) === part));
      chip.disabled = busy;
    });
    var goes = part === 1 ? held : typed === null ? held * part : Math.min(held, PM.lmsr.sharesToGet(m, s, typed));
    var cash = part === 1 ? all : typed === null ? PM.lmsr.saleValue(m, s, goes) : typed;
    $('#sheet-title').textContent = PM.isMany(m) ? 'Cash out your prediction on ' + word + '?' : 'Cash out your ' + s + ' prediction?';
    $('#sheet-quote').replaceChildren(
      el('dt', { text: 'You get now' }), el('dd', { text: PM.coins(cash) + ' points' }),
      el('dt', { text: (part === 1 ? 'You give up, if the answer is ' : 'You still get, if the answer is ') + word }),
      el('dd', { text: PM.coins(part === 1 ? held : held - goes) + ' points' }));
    confirm.hidden = false;
    var tooMuch = typed !== null && typed > most;
    confirm.disabled = busy || tooMuch || typed === 0;
    confirm.textContent = tooMuch ? 'You can get ' + PM.coins(most) + ' at most' : typed === 0 ? 'Type an amount' : 'Cash out ' + PM.coins(cash);
  }
  $('#sheet-parts').addEventListener('click', function (ev) {
    var chip = ev.target.closest('[data-part]');
    if (!chip || !cashOut || busy) return;
    cashOut.part = Number(chip.getAttribute('data-part'));
    cashOut.points = null;
    cashOut.key = newKey(); // another choice is another request
    $('#sheet-points').value = '';
    setError($('#sheet-error'), '');
    renderCashOut();
  });
  $('#sheet-points').addEventListener('input', function () {
    var input = $('#sheet-points');
    var digits = input.value.replace(/[^0-9]/g, '').slice(0, 7);
    if (digits !== input.value) input.value = digits;
    if (!cashOut) return;
    cashOut.points = digits ? Number(digits) : null;
    if (!digits) cashOut.part = 1;
    cashOut.key = newKey();
    setError($('#sheet-error'), '');
    renderCashOut();
  });
  $('#sheet-points').addEventListener('keydown', function (ev) {
    if (ev.key === 'Enter') ev.target.blur(); // puts the keyboard away, so the button can be seen
  });
  /** The keyboard of a phone lies over the bottom of the page, so lift the panel above it. */
  function liftSheet() {
    var v = window.visualViewport;
    var gap = window.innerHeight - v.height - v.offsetTop;
    var up = gap > 80 && document.activeElement === $('#sheet-points');
    $('#sheet').style.paddingBottom = up ? Math.round(gap) + 'px' : '';
    $('#sheet').firstElementChild.style.maxHeight = up ? Math.round(v.height) + 'px' : '';
  }
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', liftSheet);
    window.visualViewport.addEventListener('scroll', liftSheet);
    $('#sheet-points').addEventListener('blur', liftSheet);
  }
  $('#sheet-cancel').addEventListener('click', closeSheet);
  $('#sheet').addEventListener('click', function (ev) {
    if (ev.target === $('#sheet') && cashOut) closeSheet();
  });
  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape' && !$('#sheet').hidden) closeSheet();
  });
  $('#sheet-confirm').addEventListener('click', function () {
    if (!cashOut) {
      closeSheet();
      return;
    }
    if (busy) return;
    var current = cashOut;
    if (!current.lost) current.had = PM.held(positionFor(current.marketId), current.side);
    busy = true;
    setError($('#sheet-error'), '');
    renderCashOut();
    sendOnce('/api/sell', current.points === null
      ? { marketId: current.marketId, side: current.side, part: current.part, key: current.key }
      : { marketId: current.marketId, side: current.side, points: current.points, key: current.key }).then(function (data) {
      if (data.player) me = data.player;
      closeSheet();
      PM.toast('Cashed out for ' + PM.coins(data.proceeds) + ' points.' + (PM.num(data.left) >= 0.01 ? ' The rest of your prediction stays in.' : ''));
    }, function (err) {
      if (!err.status) current.lost = true; // no answer, so nobody knows yet if it went through
      setError($('#sheet-error'), err.message);
    }).finally(function () {
      busy = false;
      render();
    });
  });

  start();
})();
