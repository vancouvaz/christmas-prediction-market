/* Helpers shared by the phone page, the TV board and the admin desk. */
(function () {
  'use strict';

  var PM = {};

  // Older phone browsers lack replaceChildren.
  if (typeof Element !== 'undefined' && !Element.prototype.replaceChildren) {
    Element.prototype.replaceChildren = function () {
      while (this.lastChild) this.removeChild(this.lastChild);
      for (var i = 0; i < arguments.length; i += 1) {
        var kid = arguments[i];
        this.appendChild(kid && kid.nodeType ? kid : document.createTextNode(String(kid)));
      }
    };
  }

  /** Build a DOM node. Text always goes in as text, never as HTML. */
  PM.el = function (tag, props) {
    var node = document.createElement(tag);
    if (props && typeof props === 'object') {
      Object.keys(props).forEach(function (key) {
        var v = props[key];
        if (v === null || v === undefined || v === false) return;
        if (key === 'class') node.className = v;
        else if (key === 'text') node.textContent = String(v);
        else if (key.slice(0, 2) === 'on' && typeof v === 'function') node.addEventListener(key.slice(2), v);
        else node.setAttribute(key, v === true ? '' : String(v));
      });
    }
    for (var i = 2; i < arguments.length; i += 1) appendKid(node, arguments[i]);
    return node;
  };
  function appendKid(node, kid) {
    if (kid === null || kid === undefined || kid === false) return;
    if (Array.isArray(kid)) {
      kid.forEach(function (k) { appendKid(node, k); });
      return;
    }
    node.appendChild(kid && kid.nodeType ? kid : document.createTextNode(String(kid)));
  }

  PM.$ = function (selector) {
    return document.querySelector(selector);
  };

  function num(v, fallback) {
    var n = Number(v);
    return isFinite(n) ? n : (fallback === undefined ? 0 : fallback);
  }
  PM.num = num;

  var whole = safeFormat({ maximumFractionDigits: 0 });
  var oneDp = safeFormat({ minimumFractionDigits: 1, maximumFractionDigits: 1 });
  var usd = safeFormat({ style: 'currency', currency: 'USD' });
  function safeFormat(options) {
    try {
      return new Intl.NumberFormat('en-US', options);
    } catch (_) {
      return { format: function (n) { return String(Math.round(n * 100) / 100); } };
    }
  }
  PM.coins = function (n) { return whole.format(Math.round(num(n))); };
  PM.shares = function (n) { return num(n) >= 100 ? whole.format(num(n)) : oneDp.format(num(n)); };
  PM.usd = function (n) { return usd.format(num(n)); };
  /** Whole dollars read as "$50". Any other amount keeps its cents. */
  PM.money = function (n) {
    var v = num(n);
    return Math.abs(v - Math.round(v)) < 0.005 ? '$' + whole.format(Math.round(v)) : usd.format(v);
  };
  var ORDINALS = ['1st', '2nd', '3rd'];
  /** Prize text for each place, for example ["1st $50", "2nd $30", "3rd $20"]. */
  PM.prizeList = function (prizes) {
    var out = [];
    if (!Array.isArray(prizes)) return out;
    for (var i = 0; i < prizes.length && i < ORDINALS.length; i += 1) {
      if (num(prizes[i]) > 0) out.push(ORDINALS[i] + ' ' + PM.money(prizes[i]));
    }
    return out;
  };
  /** True when at least one market exists and every market has its result. */
  PM.allSettled = function (snap) {
    if (!snap || !Array.isArray(snap.markets) || !snap.markets.length) return false;
    return snap.markets.every(function (m) { return m.status === 'resolved'; });
  };
  /** Prize money per person shows only once every market has its result, so the board shows one number: points. */
  PM.showPrizeColumn = function (snap) {
    return !!snap && num(snap.prizePool) > 0 && PM.allSettled(snap);
  };
  /** One sentence that says how the points turn into prize money. Empty when there is no prize. */
  PM.prizeRule = function (snap) {
    if (!snap || !(num(snap.prizePool) > 0)) return '';
    var pool = PM.money(snap.prizePool);
    if (snap.payoutMode === 'places') {
      var list = PM.prizeList(snap.prizes);
      return list.length ? 'The people with the most points at the end of the day win the prizes: ' + list.join(', ') + '.' : '';
    }
    if (snap.payoutMode === 'balance') return 'At the end of the day ' + pool + ' is shared out by how many points each person has.';
    return 'Finish the day above ' + PM.coins(snap.startBalance) + ' points and you get a share of ' + pool + '. More points, bigger share.';
  };
  /** Points won or lost since the start, for example "+93", "-20" or "0". */
  PM.signed = function (n) {
    var v = Math.round(num(n));
    return v > 0 ? '+' + whole.format(v) : v < 0 ? '\u2212' + whole.format(-v) : '0';
  };
  /** What one share costs, as a whole number of points out of 100. */
  PM.price = function (pYes, side) {
    var yes = Math.min(99, Math.max(1, Math.round(num(pYes, 0.5) * 100)));
    return side === 'no' ? 100 - yes : yes;
  };

  /**
   * Chance of yes over time, as a stepped line: the price holds until the next bet moves it.
   * The caller sizes the svg with CSS. `now` is the server time, so the line reaches the right edge.
   */
  PM.chart = function (market, now, withGrid) {
    var NS = 'http://www.w3.org/2000/svg';
    var W = 1000;
    var H = 300;
    var svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', 'chart');
    svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', 'Chance of yes over time');
    if (withGrid) {
      [0.25, 0.5, 0.75].forEach(function (level) {
        var line = document.createElementNS(NS, 'line');
        line.setAttribute('class', 'chart-mid');
        line.setAttribute('x1', '0');
        line.setAttribute('x2', String(W));
        line.setAttribute('y1', String(H * level));
        line.setAttribute('y2', String(H * level));
        svg.appendChild(line);
      });
    }
    var pts = ((market && market.history) || []).filter(function (h) {
      return Array.isArray(h) && isFinite(h[0]) && isFinite(h[1]);
    });
    var end = Math.max(num(now, Date.now()), pts.length ? pts[pts.length - 1][0] : 0);
    if (!pts.length) pts = [[end - 1, 0.5]];
    var startT = pts[0][0];
    var span = Math.max(1, end - startT);
    var x = function (t) { return ((t - startT) / span) * W; };
    var y = function (p) { return (H - 8) * (1 - Math.min(1, Math.max(0, p))) + 4; };
    var d = 'M' + x(pts[0][0]).toFixed(1) + ' ' + y(pts[0][1]).toFixed(1);
    for (var i = 1; i < pts.length; i += 1) d += ' H' + x(pts[i][0]).toFixed(1) + ' V' + y(pts[i][1]).toFixed(1);
    d += ' H' + W;
    var path = document.createElementNS(NS, 'path');
    path.setAttribute('class', 'chart-line');
    path.setAttribute('d', d);
    svg.appendChild(path);
    return svg;
  };
  /** A live market never shows 0% or 100%: that would read as settled. */
  PM.pct = function (p) {
    return Math.min(99, Math.max(1, Math.round(num(p, 0.5) * 100))) + '%';
  };

  PM.countdown = function (ms) {
    var s = Math.max(0, Math.floor(num(ms) / 1000));
    var h = Math.floor(s / 3600);
    var m = Math.floor((s % 3600) / 60);
    var sec = s % 60;
    if (h > 0) return h + 'h ' + (m < 10 ? '0' : '') + m + 'm';
    return m + ':' + (sec < 10 ? '0' : '') + sec;
  };

  // A question has two sides, yes and no, or a list of names (m.options). Then every name is a side with its own id.
  PM.isMany = function (m) { return !!m && Array.isArray(m.options) && m.options.length > 0; };
  PM.sides = function (m) { return PM.isMany(m) ? m.options.map(function (o) { return o.id; }) : ['yes', 'no']; };
  PM.option = function (m, side) {
    return PM.isMany(m) ? m.options.filter(function (o) { return o.id === side; })[0] || null : null;
  };
  /** How a side reads in a sentence: yes, no, or the name. */
  PM.sideWord = function (m, side) {
    var o = PM.option(m, side);
    return o ? o.name : String(side || '');
  };
  /** The names with the best chance first. Equal ones keep the order of the list. */
  PM.ranked = function (m) {
    if (!PM.isMany(m)) return [];
    return m.options.map(function (o, i) { return { o: o, i: i }; })
      .sort(function (a, b) { return num(b.o.p) - num(a.o.p) || a.i - b.i; }).map(function (x) { return x.o; });
  };
  /** What the player gets when this side is the answer. */
  PM.held = function (pos, side) {
    if (!pos) return 0;
    if (side === 'yes' || side === 'no') return num(pos[side]);
    var pick = (pos.picks || []).filter(function (p) { return p.id === side; })[0];
    return pick ? num(pick.shares) : 0;
  };
  /** What a cash-out of this side gives right now. */
  PM.cashNow = function (pos, side) {
    if (!pos) return 0;
    if (side === 'yes' || side === 'no') return num(side === 'yes' ? pos.cashYes : pos.cashNo);
    var pick = (pos.picks || []).filter(function (p) { return p.id === side; })[0];
    return pick ? num(pick.cash) : 0;
  };
  /** The answer of a settled question. */
  PM.answerWord = function (m) {
    if (m.outcome === 'yes') return 'Yes';
    if (m.outcome === 'no') return 'No';
    var o = PM.option(m, m.outcome);
    return o ? o.name : 'Called off';
  };

  // The same market maths as the server, so a phone can show a quote before the bet is sent.
  function amounts(market) {
    return PM.isMany(market) ? market.options.map(function (o) { return num(o.q); }) : [num(market.qYes), num(market.qNo)];
  }
  /** own: what is on this side. other: all the other sides together. cost: the whole question. */
  function around(market, side) {
    var qs = amounts(market);
    var at = PM.sides(market).indexOf(side);
    var b = num(market.b, 150);
    return { b: b, qs: qs, at: at, own: num(qs[at]), cost: PM.lmsr.cost(qs, b), other: PM.lmsr.cost(qs.filter(function (_, i) { return i !== at; }), b) };
  }
  PM.lmsr = {
    cost: function (qs, b) {
      var m = Math.max.apply(null, qs);
      return m + b * Math.log(qs.reduce(function (sum, q) { return sum + Math.exp((q - m) / b); }, 0));
    },
    sharesFor: function (market, side, amount) {
      var a = around(market, side);
      if (a.at < 0) return 0;
      var target = a.cost + amount;
      var x = target + a.b * Math.log1p(-Math.exp((a.other - target) / a.b)) - a.own;
      return isFinite(x) && x > 0 ? x : 0;
    },
    /** Points that `shares` of `side` give back right now. */
    saleValue: function (market, side, shares) {
      var a = around(market, side);
      if (a.at < 0) return 0;
      var v = a.cost - PM.lmsr.cost(a.qs.map(function (q, i) { return i === a.at ? q - shares : q; }), a.b);
      return isFinite(v) && v > 0 ? v : 0;
    },
    /** How many shares of `side` must go to get `points` right now. */
    sharesToGet: function (market, side, points) {
      var a = around(market, side);
      if (a.at < 0) return 0;
      var target = a.cost - points;
      var x = a.own - target - a.b * Math.log1p(-Math.exp((a.other - target) / a.b));
      return isFinite(x) && x > 0 ? x : 0;
    }
  };

  PM.api = function (path, opts) {
    opts = opts || {};
    var ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, opts.timeout || 8000) : null;
    var headers = { Accept: 'application/json' };
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    Object.keys(opts.headers || {}).forEach(function (k) { headers[k] = opts.headers[k]; });

    return fetch(path, {
      method: opts.method || (opts.body !== undefined ? 'POST' : 'GET'),
      headers: headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      credentials: 'same-origin',
      cache: 'no-store',
      signal: ctrl ? ctrl.signal : undefined
    }).then(function (res) {
      return res.json().catch(function () { return null; }).then(function (data) {
        if (!res.ok) {
          var err = new Error((data && typeof data.error === 'string' && data.error) || 'That did not work (' + res.status + '). Try again.');
          err.status = res.status;
          err.reason = (data && data.reason) || null;
          throw err;
        }
        return data || {};
      });
    }, function () {
      throw new Error('Cannot reach the market. Check that you are on the house Wi-Fi.');
    }).finally(function () {
      if (timer) clearTimeout(timer);
    });
  };

  var typedAt = 0;
  var touchedAt = 0;
  document.addEventListener('input', function () { typedAt = Date.now(); }, true);
  document.addEventListener('pointerdown', function () { touchedAt = Date.now(); }, true);

  /** True while a dialog is open, a field has the cursor, somebody has just typed or tapped. */
  PM.busy = function () {
    var sheet = document.querySelector('[role="dialog"]');
    if (sheet && sheet.getClientRects().length) return true;
    var now = Date.now();
    if (now - touchedAt < 12000) return true;
    var fields = document.querySelectorAll('input:not([type=checkbox]):not([type=radio]), textarea');
    for (var i = 0; i < fields.length; i += 1) {
      if (!fields[i].getClientRects().length) continue;
      if (fields[i] === document.activeElement || (now - typedAt < 300000 && fields[i].value !== fields[i].defaultValue)) return true;
    }
    return false;
  };

  /**
   * Keep a page in step with the server: a live stream, with polling as the fallback.
   * onState gets each snapshot; onStatus gets true or false when the connection comes or goes.
   */
  PM.live = function (onState, onStatus) {
    var es = null;
    var lastHeard = 0;
    var lastOpen = 0;
    var lastSeq = -1;
    var lastBoot = null;
    var online = null;
    var failures = 0;
    var build = null;
    var updateTimer = null;

    /** The page files changed on the Mac. Load them, but never while somebody types or predicts. */
    function update() {
      updateTimer = null;
      if (PM.busy()) {
        updateTimer = setTimeout(update, 3000);
        return;
      }
      // Ask first: a reload without an answer would leave an error page on the TV.
      PM.api('/api/state').then(function () { window.location.reload(); }, function () { updateTimer = setTimeout(update, 3000); });
    }

    function setOnline(v) {
      if (online === v) return;
      online = v;
      try { if (onStatus) onStatus(v); } catch (err) { console.error(err); }
    }
    function accept(data) {
      if (!data || typeof data !== 'object' || !Array.isArray(data.markets)) return;
      lastHeard = Date.now();
      failures = 0;
      setOnline(true);
      if (data.boot === lastBoot && num(data.seq, 0) < lastSeq) return; // an older answer arrived late
      lastBoot = data.boot;
      lastSeq = num(data.seq, 0);
      if (data.build) {
        if (build === null) build = data.build;
        else if (build !== data.build && !updateTimer) updateTimer = setTimeout(update, 300);
      }
      try { onState(data); } catch (err) { console.error(err); }
    }
    function openStream() {
      closeStream();
      lastOpen = Date.now();
      if (typeof EventSource !== 'function') return;
      try {
        es = new EventSource('/api/events');
      } catch (_) {
        es = null;
        return;
      }
      es.addEventListener('state', function (ev) {
        try { accept(JSON.parse(ev.data)); } catch (_) { /* skip a broken message; the next one replaces it */ }
      });
      es.addEventListener('error', poll); // the stream broke: ask at once, so the page says so within seconds
      es.addEventListener('hb', function () {
        lastHeard = Date.now();
        setOnline(true);
      });
    }
    // A browser allows six open connections to one address, and every stream holds one for good.
    // A tab that nobody looks at gives its connection back, or a seventh tab could not load at all.
    function closeStream() {
      if (!es) return;
      try { es.close(); } catch (_) { /* already closed */ }
      es = null;
    }
    function poll() {
      return PM.api('/api/state').then(accept, function () {
        failures += 1;
        if (failures >= 2) setOnline(false);
      });
    }
    setInterval(function () {
      if (Date.now() - lastHeard < 22000) return;
      poll();
      if (!document.hidden && Date.now() - lastOpen > 15000) openStream();
    }, 5000);
    var hideTimer = null;
    function onVisibility() {
      if (hideTimer) clearTimeout(hideTimer);
      hideTimer = document.hidden ? setTimeout(function () { if (document.hidden) closeStream(); }, 2000) : null;
      wake();
    }
    function wake() {
      if (document.hidden) return;
      poll();
      // A phone that was locked often comes back with a dead stream that still looks open.
      if (!es || es.readyState === 2 || Date.now() - lastHeard > 16000) openStream();
    }
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pageshow', wake);
    window.addEventListener('online', wake);
    if (!document.hidden) openStream();
    poll();
    return { refresh: poll };
  };

  /** localStorage that never throws (private browsing, storage turned off). */
  PM.store = {
    get: function (key) {
      try { return window.localStorage.getItem(key); } catch (_) { return null; }
    },
    set: function (key, value) {
      try { window.localStorage.setItem(key, value); } catch (_) { /* stays in memory only */ }
    },
    del: function (key) {
      try { window.localStorage.removeItem(key); } catch (_) { /* nothing stored */ }
    }
  };

  var toastTimer = null;
  PM.toast = function (message, isError) {
    var node = document.getElementById('toast');
    if (!node) return;
    node.textContent = String(message || '');
    node.className = 'toast' + (isError ? ' toast-error' : '');
    node.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { node.hidden = true; }, Math.max(isError ? 5000 : 2600, node.textContent.length * 65)); // long messages stay longer
  };

  window.PM = PM;
})();
