/* Admin desk: approve questions, feature and settle markets, manage players, see the prize split. */
(function () {
  'use strict';

  var PM = window.PM;
  if (!PM) {
    document.body.textContent = 'The page did not load fully. Reload it.';
    return;
  }
  var el = PM.el;
  var $ = PM.$;

  var PIN_KEY = 'xmas-market-admin-pin';
  var CLOSE_OPTIONS = [
    ['', 'Never, I close it myself'],
    ['15', 'In 15 minutes'],
    ['30', 'In 30 minutes'],
    ['60', 'In 1 hour'],
    ['120', 'In 2 hours'],
    ['time', 'At a set time']
  ];

  var pin = PM.store.get(PIN_KEY) || '';
  var data = null;        // latest admin snapshot
  var clockOffset = 0;
  var tab = 'queue';
  var busy = false;
  var loadTimer = null;
  var settingsDirty = false;
  var drafts = {};        // pending question id -> edited text, so a refresh does not wipe typing
  var closeDrafts = {};   // pending question id -> [closing choice, time], kept for the same reason

  function serverNow() {
    return Date.now() + clockOffset;
  }
  function showPin(message) {
    $('#view-desk').hidden = true;
    $('#view-pin').hidden = false;
    var error = $('#pin-error');
    error.hidden = !message;
    error.textContent = message || '';
  }
  function showDesk() {
    $('#view-pin').hidden = true;
    $('#view-desk').hidden = false;
  }

  // ---------------------------------------------------------- talking to the server

  function call(path, body) {
    return PM.api(path, { body: body, headers: { 'X-Admin-Pin': pin } });
  }
  function load() {
    return PM.api('/api/admin/state', { headers: { 'X-Admin-Pin': pin } }).then(function (d) {
      accept(d);
      showDesk();
    }, function (err) {
      if (err.status === 401 || err.status === 429) {
        if (err.status === 401) {
          pin = '';
          PM.store.del(PIN_KEY);
        }
        showPin(err.status === 429 ? err.message : '');
      }
    });
  }
  function accept(d) {
    if (!d || !Array.isArray(d.markets)) return;
    data = d;
    clockOffset = PM.num(d.now, Date.now()) - Date.now();
    render();
  }
  /** Run one admin action, then repaint from the fresh state the server sends back. */
  function act(path, body, done) {
    if (busy) return;
    busy = true;
    call(path, body).then(function (d) {
      accept(d);
      if (done) done();
    }, function (err) {
      if (err.status === 401) showPin('Enter the PIN again.');
      else PM.toast(err.message, true);
    }).finally(function () {
      busy = false;
    });
  }

  $('#pin-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    pin = $('#pin-input').value.trim();
    if (!pin) return;
    $('#pin-button').disabled = true;
    PM.api('/api/admin/state', { headers: { 'X-Admin-Pin': pin } }).then(function (d) {
      PM.store.set(PIN_KEY, pin);
      $('#pin-input').value = '';
      accept(d);
      showDesk();
    }, function (err) {
      pin = '';
      showPin(err.message);
    }).finally(function () {
      $('#pin-button').disabled = false;
    });
  });

  $('#lock').addEventListener('click', function () {
    pin = '';
    PM.store.del(PIN_KEY);
    showPin('');
  });

  // The public stream tells us something changed; then fetch the admin view of it.
  PM.live(function () {
    if (!pin || loadTimer) return;
    loadTimer = setTimeout(function () {
      loadTimer = null;
      if (!busy) load();
    }, 200);
  }, function (online) {
    $('#offline').hidden = online;
  });

  // ---------------------------------------------------------- closing-time picker

  function fillCloseSelect(select) {
    CLOSE_OPTIONS.forEach(function (o) {
      select.appendChild(el('option', { value: o[0], text: o[1] }));
    });
  }
  /** Returns epoch milliseconds, null for "never", or throws a message for the user. */
  function readClose(select, timeInput) {
    var v = select.value;
    if (v === '') return null;
    if (v !== 'time') return serverNow() + Number(v) * 60000;
    var parts = /^(\d{1,2}):(\d{2})$/.exec(timeInput.value || '');
    if (!parts) throw new Error('Pick the closing time.');
    var when = new Date();
    when.setHours(Number(parts[1]), Number(parts[2]), 0, 0);
    if (when.getTime() <= Date.now() + 5000) throw new Error('That time has already passed today.');
    return when.getTime() + clockOffset;
  }
  function wireClose(select, timeInput) {
    select.addEventListener('change', function () {
      timeInput.hidden = select.value !== 'time';
    });
  }
  fillCloseSelect($('#add-close'));
  wireClose($('#add-close'), $('#add-close-time'));

  // ---------------------------------------------------------- yes or no, or a list of names

  var ADD = 'add';
  var answers = {}; // 'add' or the id of a waiting question -> { names: true, false or null, list: names or null, typing: text }

  function answersOf(id) {
    if (!Object.prototype.hasOwnProperty.call(answers, id)) answers[id] = { names: null, list: null, typing: '' };
    return answers[id];
  }
  /** Until the host picks one, a question that starts with "who" gets names. */
  function wantsNames(st, question) {
    return st.names === null ? /^\s*(who|whose|which (one |person )?of)\b/i.test(question || '') : st.names;
  }
  /** Everybody in the game, and the other names of the last question with names (Grandpa, for example). */
  function everyone(all) {
    var names = data.players.map(function (p) { return p.name; }).sort(function (a, b) { return a.localeCompare(b); });
    var last = data.markets.filter(PM.isMany).sort(function (a, b) { return PM.num(b.openedAt) - PM.num(a.openedAt); })[0];
    (last ? last.options : []).forEach(function (o) { if (!hasName(names, o.name)) names.push(o.name); });
    return all ? names : names.slice(0, data.limits.optionsMax);
  }
  function hasName(list, name) {
    return list.some(function (n) { return n.toLowerCase() === name.toLowerCase(); });
  }
  /** The names to send, with one that is typed but not added yet. Undefined for a yes or no question. */
  function chosenNames(st, question) {
    if (!wantsNames(st, question)) return undefined;
    var list = (st.list || everyone()).slice();
    var typed = st.typing.trim();
    if (typed && !hasName(list, typed)) list.push(typed);
    return list;
  }
  /** getQuestion gives the words of the question now. The box draws itself again after every change. */
  function drawAnswers(box, id, getQuestion) {
    var st = answersOf(id);
    var names = wantsNames(st, getQuestion());
    var list = names ? st.list || everyone() : [];
    var key = JSON.stringify([names, list, names ? everyone() : 0]);
    if (box.getAttribute('data-key') === key) return;
    box.setAttribute('data-key', key);
    var again = function () { drawAnswers(box, id, getQuestion); };
    var kind = function (want, label) {
      return el('button', { class: 'chip', type: 'button', 'aria-pressed': String(names === want), onclick: function () { st.names = want; again(); } }, label);
    };
    var kids = [el('div', { class: 'row' }, el('span', { class: 'muted', text: 'Answers' }), kind(false, 'Yes or no'), kind(true, 'A list of names'))];
    if (names) {
      var field = el('input', { class: 'field', maxlength: String(data.limits.optionMax), placeholder: 'Another name', 'aria-label': 'Another name', autocomplete: 'off', enterkeyhint: 'done' });
      field.value = st.typing;
      field.addEventListener('input', function () { st.typing = field.value; });
      var add = function () {
        var name = field.value.replace(/\s+/g, ' ').trim();
        if (!name) { field.focus(); return; }
        if (hasName(list, name)) { PM.toast(name + ' is on the list already.', true); return; }
        if (list.length >= data.limits.optionsMax) { PM.toast('That is the most names for one question.', true); return; }
        st.list = list.concat(name);
        st.typing = '';
        again();
        var next = box.querySelector('input');
        if (next) next.focus();
      };
      field.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter' && !ev.isComposing) { ev.preventDefault(); add(); }
      });
      kids.push(el('div', { class: 'answers-names' }, list.map(function (name) {
        return el('button', { class: 'chip', type: 'button', 'aria-label': 'Take ' + name + ' off the list', onclick: function () {
          st.list = list.filter(function (n) { return n !== name; });
          again();
        } }, name, el('span', { 'aria-hidden': 'true', text: '\u00d7' }));
      })));
      kids.push(el('div', { class: 'answers-add' }, field, el('button', { class: 'btn', type: 'button', onclick: add }, 'Add name')));
      var missing = everyone(true).filter(function (n) { return !hasName(list, n); });
      kids.push(el('div', { class: 'row', style: 'margin-top:8px' },
        el('span', { class: 'small muted', text: list.length + (list.length === 1 ? ' name.' : ' names.') + ' Tap one to take it off. One of them will be the answer.' + (list.length >= data.limits.optionsMax && missing.length ? ' Not everybody fits. Take one off to type another.' : '') }),
        missing.length && list.length + missing.length <= data.limits.optionsMax ? el('button', { class: 'btn btn-small', type: 'button', onclick: function () { st.list = list.concat(missing); again(); } }, 'Put everyone back') : null));
    }
    box.replaceChildren.apply(box, kids);
  }
  function renderAddAnswers() {
    var box = $('#add-answers');
    if (box.contains(document.activeElement) && document.activeElement.tagName === 'INPUT') return; // a name is being typed
    drawAnswers(box, ADD, function () { return $('#add-text').value; });
  }
  $('#add-text').addEventListener('input', function () { if (data) renderAddAnswers(); });

  // ---------------------------------------------------------- tabs

  Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (button) {
    button.addEventListener('click', function () {
      tab = button.getAttribute('data-tab');
      render();
    });
  });

  // ---------------------------------------------------------- render

  function render() {
    if (!data) return;
    $('#desk-summary').textContent = data.players.length + (data.players.length === 1 ? ' player' : ' players');
    Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (button) {
      var name = button.getAttribute('data-tab');
      button.setAttribute('aria-selected', String(name === tab));
      if (name === 'queue') button.textContent = data.pending.length ? 'Queue (' + data.pending.length + ')' : 'Queue';
    });
    ['queue', 'markets', 'players', 'best', 'payouts', 'settings'].forEach(function (name) {
      $('#tab-' + name).hidden = name !== tab;
    });
    renderSetup();
    renderPause();
    renderAddAnswers();
    if (tab === 'queue') renderQueue();
    if (tab === 'markets') renderMarkets();
    if (tab === 'players') renderPlayers();
    if (tab === 'best') renderBest();
    if (tab === 'payouts') renderPayouts();
    if (tab === 'settings') renderSettings();
  }

  // ---- pause: one button that stops every prediction and cash-out, and starts them again

  function renderPause() {
    var paused = data.settings.paused === true;
    $('#pause-box').classList.toggle('is-paused', paused);
    $('#pause-text').textContent = paused
      ? 'Everything is paused. Nobody can predict or cash out. You can still settle questions.'
      : 'Predictions are on.';
    var button = $('#pause-button');
    button.textContent = paused ? 'Start predictions again' : 'Pause all predictions';
    button.className = 'btn ' + (paused ? 'btn-primary' : 'btn-danger');
  }
  $('#pause-button').addEventListener('click', function () {
    if (!data) return;
    var pause = data.settings.paused !== true;
    act('/api/admin/settings', { paused: pause }, function () {
      PM.toast(pause ? 'Paused. Nobody can predict or cash out.' : 'Predictions are on again.');
    });
  });

  // ---- setup check: can phones reach this Mac?

  function renderSetup() {
    var box = $('#setup');
    var c = data.setup;
    if (!c) {
      box.replaceChildren();
      return;
    }
    if (!c.onWifi) {
      box.replaceChildren(el('p', { class: 'banner', text: 'This Mac has no Wi-Fi address, so phones cannot join. Connect it to the house Wi-Fi. The QR code fixes itself.' }));
      return;
    }
    var phones = c.devicesLastMinute > 0
      ? c.devicesLastMinute + (c.devicesLastMinute === 1 ? ' phone' : ' phones') + ' connected in the last minute.'
      : c.lastDeviceAt
        ? 'No phone in the last minute. The last one was at ' + clockTime(c.lastDeviceAt) + '.'
        : 'No phone has reached this Mac yet. Scan the code with yours to test it.';
    box.replaceChildren(el('p', { class: 'small muted', style: 'margin-top:12px' },
      'Phones join at ', el('strong', { text: String(c.joinUrl || '').replace(/^https?:\/\//, '').replace(/\/$/, '') }), '. ' + phones));
  }
  function clockTime(ms) {
    try {
      return new Date(ms - clockOffset).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
    } catch (_) {
      return 'an earlier time';
    }
  }

  /** Lists the categories. A choice counts at once; until then the words of the question decide. */
  function categorySelect(m) {
    var select = el('select', { class: 'field', style: 'width:auto;flex:1 1 160px', 'aria-label': 'Category' });
    (data.categories || []).forEach(function (c) { select.appendChild(el('option', { value: c.id, text: c.name })); });
    if (m.unsorted) select.insertBefore(el('option', { value: '', disabled: true, text: 'Pick a category' }), select.firstChild);
    select.value = m.unsorted ? '' : m.category; // so that choosing "Everything else" is a real choice too
    select.addEventListener('change', function () {
      select.blur(); // lets the list paint again
      act('/api/admin/market', { action: 'category', id: m.id, category: select.value }, function () { PM.toast('Category changed.'); });
    });
    return el('div', { class: 'row', style: 'margin-top:12px' }, el('span', { class: 'muted', text: 'Category' }), select,
      m.unsorted ? el('p', { class: 'value-warn', style: 'flex:1 1 100%', text: 'No category fits these words. Pick the best one.' }) : null);
  }

  // ---- the host's own notes

  var noteDrafts = {};    // question id -> text that is not saved yet
  var noteSaving = {};
  var noteTimer = null;
  var DESK = 'desk';      // the notepad at the top of the Markets tab, which belongs to no question
  var deskTouchedAt = 0;  // when the notepad was last typed in or saved here

  function noteStatus(id, text) {
    var node = document.querySelector('[data-note-status="' + id + '"]');
    if (node) node.textContent = text;
  }
  function saveNote(id) {
    if (noteSaving[id] || !Object.prototype.hasOwnProperty.call(noteDrafts, id)) return;
    var text = noteDrafts[id];
    noteSaving[id] = true;
    noteStatus(id, 'Saving…');
    call('/api/admin/market', id === DESK ? { action: 'desk-note', note: text } : { action: 'note', id: id, note: text }).then(function () {
      noteSaving[id] = false;
      if (id === DESK) {
        data.deskNote = text;
        deskTouchedAt = Date.now();
        var pad = $('#desk-note textarea');
        if (pad) pad.defaultValue = text;
      }
      data.markets.concat(data.pending).forEach(function (m) { if (m.id === id) m.note = text; });
      if (noteDrafts[id] !== text) {
        saveNote(id); // more was typed in the meantime
        return;
      }
      delete noteDrafts[id];
      noteStatus(id, 'Saved');
    }, function (err) {
      noteSaving[id] = false;
      if (err.status === 401) {
        showPin('Enter the PIN again. Your note is kept.');
      } else if (id !== DESK && err.status >= 400 && err.status < 500 && err.status !== 429) {
        delete noteDrafts[id]; // the question is gone
        PM.toast(err.message, true);
      } else {
        noteStatus(id, 'Not saved yet. Trying again…');
        setTimeout(function () { saveNote(id); }, 3000);
      }
    });
  }
  function noteBox(m) {
    var desk = m.id === DESK;
    var text = el('textarea', { class: 'field', rows: desk ? '3' : '2', maxlength: desk ? '2000' : '500', 'aria-label': desk ? 'My notepad' : 'My note',
      placeholder: desk ? 'What to close, and when. For example: close the dinner question at 5.' : 'When to close it, or what you saw' });
    var saved = m.note || '';
    text.defaultValue = saved;
    text.value = Object.prototype.hasOwnProperty.call(noteDrafts, m.id) ? noteDrafts[m.id] : saved;
    text.addEventListener('input', function () {
      noteDrafts[m.id] = text.value;
      if (desk) {
        deskTouchedAt = Date.now();
        fitHeight(text);
      }
      clearTimeout(noteTimer);
      noteTimer = setTimeout(function () {
        saveNote(m.id);
        // The list stands still while the cursor is in a note. Let go after a while so the numbers move again.
        if (!desk) noteTimer = setTimeout(function () { text.blur(); }, 20000);
      }, 600);
    });
    text.addEventListener('focus', function () {
      clearTimeout(noteTimer);
      if (!desk) noteTimer = setTimeout(function () { text.blur(); }, 20000);
    });
    text.addEventListener('blur', function () {
      clearTimeout(noteTimer);
      saveNote(m.id);
      setTimeout(render, 500); // after a click on a button in the same list has landed
    });
    return el('div', desk ? {} : { style: 'margin-top:12px' },
      el('div', { class: 'row', style: 'justify-content:space-between;margin-bottom:6px' },
        el('span', { class: desk ? 'value-title' : 'muted', text: desk ? 'My notepad (only you see it)' : 'My note (only you see it)' }),
        el('span', { class: 'small muted', 'data-note-status': m.id, role: 'status' })),
      text);
  }

  // ---- queue

  function renderQueue() {
    var box = $('#tab-queue');
    // Typing in a question box must survive a live refresh.
    var active = document.activeElement;
    if (active && box.contains(active) && (active.tagName === 'TEXTAREA' || active.tagName === 'SELECT' || active.tagName === 'INPUT')) return;

    var starters = data.startersLeft > 0
      ? el('button', { class: 'btn btn-wide', type: 'button', onclick: function () {
          act('/api/admin/market', { action: 'starters' }, function () { PM.toast('Added. Fill in the names, then approve the ones you like.'); });
        } }, 'Load ' + data.startersLeft + ' starter questions')
      : null;
    if (!data.pending.length) {
      box.replaceChildren(el('p', { class: 'empty', text: data.questionsOpen
        ? 'No questions are waiting. New ones from the phones show up here.'
        : 'No questions are waiting, and players cannot send new ones. Turn that back on in Settings.' }), starters || '');
      return;
    }
    box.replaceChildren.apply(box, [starters || ''].concat(data.pending.map(function (q) {
      var text = el('textarea', { class: 'field', maxlength: '140', rows: '2', 'aria-label': 'Question text' });
      text.value = Object.prototype.hasOwnProperty.call(drafts, q.id) ? drafts[q.id] : q.question;
      text.addEventListener('input', function () { drafts[q.id] = text.value; drawAnswers(kinds, q.id, words); });
      var words = function () { return text.value; };
      var kinds = el('div', {});
      drawAnswers(kinds, q.id, words);
      var select = el('select', { class: 'field', style: 'width:auto;flex:1 1 160px', 'aria-label': 'Predictions close' });
      var time = el('input', { class: 'field', type: 'time', style: 'width:auto', hidden: true, 'aria-label': 'Closing time' });
      fillCloseSelect(select);
      wireClose(select, time);
      var kept = Object.prototype.hasOwnProperty.call(closeDrafts, q.id) ? closeDrafts[q.id] : null;
      if (kept) {
        select.value = kept[0];
        time.value = kept[1];
        time.hidden = select.value !== 'time';
      }
      var keep = function () { closeDrafts[q.id] = [select.value, time.value]; };
      select.addEventListener('change', keep);
      time.addEventListener('input', keep);
      return el('article', { class: 'card stack' },
        el('p', { class: 'muted', text: 'Asked by ' + (q.createdByName === 'Host' ? 'you' : q.createdByName) }),
        text,
        kinds,
        noteBox(q),
        categorySelect(q),
        el('div', { class: 'row' }, el('span', { class: 'muted', text: 'Predictions close' }), select, time),
        el('div', { class: 'row row-grow' },
          el('button', { class: 'btn btn-quiet', type: 'button', onclick: function () {
            delete drafts[q.id];
            act('/api/admin/market', { action: 'reject', id: q.id });
          } }, 'Reject'),
          el('button', { class: 'btn btn-primary', type: 'button', onclick: function () {
            var closesAt;
            if (text.value.indexOf('___') >= 0) {
              PM.toast('Replace the blank with a name first.', true);
              text.focus();
              return;
            }
            try { closesAt = readClose(select, time); } catch (err) { PM.toast(err.message, true); return; }
            act('/api/admin/market', { action: 'approve', id: q.id, question: text.value, closesAt: closesAt, options: chosenNames(answersOf(q.id), text.value) }, function () {
              delete drafts[q.id];
              delete answers[q.id];
              delete closeDrafts[q.id];
              PM.toast('Live on the TV.');
            });
          } }, 'Approve')));
    })));
  }

  // ---- markets

  $('#add-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var error = $('#add-error');
    var closesAt;
    try {
      closesAt = readClose($('#add-close'), $('#add-close-time'));
    } catch (err) {
      error.textContent = err.message;
      error.hidden = false;
      return;
    }
    error.hidden = true;
    act('/api/admin/market', { action: 'create', question: $('#add-text').value, closesAt: closesAt, options: chosenNames(answersOf(ADD), $('#add-text').value) }, function () {
      $('#add-text').value = '';
      delete answers[ADD];
      $('#add-answers').removeAttribute('data-key'); // the buttons still hold the old choice: draw them again
      drawAnswers($('#add-answers'), ADD, function () { return $('#add-text').value; });
      PM.toast('Added. It is on the TV and the phones now.');
    });
  });

  function statusLine(m) {
    if (m.status === 'closed') return 'Predictions closed, waiting for your call';
    if (m.closesAt) return 'Open, closes in ' + PM.countdown(m.closesAt - serverNow());
    return 'Open';
  }

  function renderDeskNote() {
    var box = $('#desk-note');
    var pad = box.querySelector('textarea');
    var saved = data.deskNote || '';
    if (!pad) {
      box.replaceChildren(noteBox({ id: DESK, note: saved }));
      fitHeight(box.querySelector('textarea'));
      return;
    }
    // The box stays the same one, so the cursor and the place in the text are kept. Only a change from another device goes in.
    if (Object.prototype.hasOwnProperty.call(noteDrafts, DESK) || Date.now() - deskTouchedAt < 6000) return;
    if (sameWords(pad.value, saved)) return;
    pad.defaultValue = saved;
    pad.value = saved;
    fitHeight(pad);
  }
  function sameWords(a, b) {
    return a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim();
  }
  /** As high as its text, up to about half the screen. */
  function fitHeight(text) {
    if (!text || !text.offsetParent) return;
    text.style.height = 'auto';
    text.style.height = Math.min(text.scrollHeight + 4, Math.round(window.innerHeight * 0.5)) + 'px';
  }

  var showAllValue = false;
  $('#value-more').addEventListener('click', function () {
    showAllValue = !showAllValue;
    renderValue();
  });
  /** The questions that are not settled yet, with the most points in play first. */
  function renderValue() {
    var FIRST = 5;
    var list = data.markets.filter(function (m) { return m.status !== 'resolved' && PM.num(m.holders) > 0; })
      .sort(function (a, b) { return b.inPlay - a.inPlay || b.holders - a.holders; });
    $('#top-value').hidden = !list.length;
    var more = $('#value-more');
    more.hidden = list.length <= FIRST;
    more.textContent = showAllValue ? 'Show the first ' + FIRST : 'Show all ' + list.length;
    var ol = $('#value-list');
    ol.replaceChildren.apply(ol, (showAllValue ? list : list.slice(0, FIRST)).map(function (m, i) {
      return el('li', {},
        el('button', { class: 'value-row', type: 'button', onclick: function () { goToCard(m.id); } },
          el('span', { class: 'list-rank', text: String(i + 1) }),
          el('span', { class: 'value-main' },
            el('span', { class: 'value-q', text: m.question }),
            el('span', { class: 'value-pays' },
              PM.isMany(m) ? m.options.slice().sort(function (a, b) { return b.pays - a.pays; }).slice(0, 4).filter(function (o) { return o.pays >= 0.5; })
                .map(function (o) { return el('span', { text: o.name + ' pays out ' + PM.coins(o.pays) }); }) : [
                el('span', { class: 'yes-text', text: 'Yes pays out ' + PM.coins(m.paysYes) }),
                el('span', { class: 'no-text', text: 'No pays out ' + PM.coins(m.paysNo) })],
              el('span', { class: 'muted', text: chanceLine(m) }),
              m.status === 'closed' ? el('span', { class: 'muted', text: 'Predictions closed' }) : null),
            m.note ? el('span', { class: 'value-note', text: m.note }) : null),
          el('span', { class: 'value-num' },
            el('strong', { text: PM.coins(m.inPlay) }),
            el('span', { class: 'small muted', text: people(m.holders) }))));
    }));
  }
  /** How the question stands now, in a few words. */
  function chanceLine(m) {
    if (!PM.isMany(m)) return PM.pct(m.pYes) + ' yes';
    var first = PM.ranked(m)[0];
    return PM.num(m.volume) > 0 ? first.name + ' ' + PM.pct(first.p) : m.options.length + ' names, all with the same chance';
  }
  function people(n) {
    return n + (n === 1 ? ' person' : ' people');
  }
  // The cards keep their order while the host works in them, so no button moves under the finger.
  var cardOrder = [];
  var holdOrderUntil = 0;
  var target = { id: null, until: 0 };
  function holdOrder(ms) {
    holdOrderUntil = Math.max(holdOrderUntil, Date.now() + ms);
  }
  $('#markets-list').addEventListener('pointerdown', function () { holdOrder(15000); });
  window.addEventListener('scroll', function () { holdOrder(5000); }, { passive: true });

  function goToCard(id) {
    var active = document.activeElement;
    if (active && $('#markets-list').contains(active)) active.blur();
    target = { id: id, until: Date.now() + 4000 };
    holdOrderUntil = 0;
    renderMarkets(); // the newest order first, then hold it
    holdOrder(30000);
    var card = document.querySelector('[data-market="' + id + '"]');
    if (card) card.scrollIntoView({ block: 'start' });
  }

  // ---- change the words of a live question

  var renaming = { id: null, text: '' }; // what is being typed, so a live refresh does not wipe it

  function nameBox(m) {
    if (renaming.id !== m.id) {
      return el('div', {},
        el('h2', { class: 'card-question', text: m.question }),
        el('button', { class: 'btn btn-small', type: 'button', style: 'margin-top:8px', onclick: function () {
          renaming = { id: m.id, text: m.question };
          renderMarkets();
          var field = document.querySelector('[data-rename="' + m.id + '"]');
          if (field) { field.focus(); field.setSelectionRange(field.value.length, field.value.length); }
        } }, 'Edit question'));
    }
    var text = el('textarea', { class: 'field', rows: '3', maxlength: '140', 'aria-label': 'The question', 'data-rename': m.id });
    text.value = renaming.text;
    var stop = function () {
      renaming = { id: null, text: '' };
      text.blur();
      renderMarkets();
    };
    var save = function () {
      var name = text.value.replace(/\s+/g, ' ').trim();
      if (!name) { PM.toast('Write the question first.', true); text.focus(); return; }
      if (name === m.question) { stop(); return; }
      act('/api/admin/market', { action: 'edit', id: m.id, question: name }, function () {
        stop();
        PM.toast('Saved. The TV and the phones show the new question.');
      });
    };
    text.addEventListener('input', function () { renaming.text = text.value; });
    text.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter' && !ev.isComposing) { ev.preventDefault(); save(); }
      if (ev.key === 'Escape') stop();
    });
    return el('div', {}, text,
      el('p', { class: 'small muted', style: 'margin-top:4px', text: 'Predictions already made stay on this question.' }),
      el('div', { class: 'row', style: 'margin-top:8px' },
        el('button', { class: 'btn btn-small btn-primary', type: 'button', onclick: save }, 'Save'),
        el('button', { class: 'btn btn-small', type: 'button', onclick: stop }, 'Cancel')));
  }

  function renderMarkets() {
    renderDeskNote();
    renderValue();
    renderSettled();
    var box = $('#markets-list');
    if (document.activeElement && /^(SELECT|TEXTAREA)$/.test(document.activeElement.tagName) && box.contains(document.activeElement)) return; // a list is open, or a note is being written
    var held = Date.now() < holdOrderUntil && cardOrder.length > 0;
    var place = function (m) { var at = cardOrder.indexOf(m.id); return at < 0 ? cardOrder.length : at; };
    var list = data.markets.filter(isLive).sort(function (a, b) {
      return (held ? place(a) - place(b) : 0) || b.inPlay - a.inPlay || b.volume - a.volume;
    });
    cardOrder = list.map(function (m) { return m.id; });
    if (!list.length) {
      box.replaceChildren(el('p', { class: 'empty', text: data.markets.length ? 'Every question is settled.' : 'No markets yet. Add one above, or approve a question from the queue.' }));
      return;
    }
    box.replaceChildren.apply(box, list.map(function (m) {
      var card = el('article', { class: 'card market-card' + (m.highlighted ? ' card-featured' : '') + (m.id === target.id && Date.now() < target.until ? ' card-target' : ''), 'data-market': m.id },
        nameBox(m),
        el('p', { style: 'margin-top:8px', text: 'Asked by ' + (m.createdByName === 'Host' ? 'you' : m.createdByName) }),
        el('div', { class: 'card-facts' },
          el('span', { text: statusLine(m) }),
          el('span', { text: chanceLine(m) }),
          el('span', { text: PM.coins(m.inPlay) + ' points in play' }),
          el('span', { text: people(m.holders) })));

      card.appendChild(noteBox(m));
      card.appendChild(categorySelect(m));
      card.appendChild(el('div', { class: 'row', style: 'margin-top:12px' },
        el('button', { class: 'btn btn-small', type: 'button', onclick: function () {
          act('/api/admin/market', { action: 'highlight', id: m.id, on: !m.highlighted });
        } }, m.highlighted ? 'Stop featuring' : 'Feature on the TV'),
        el('button', { class: 'btn btn-small', type: 'button', onclick: function () {
          act('/api/admin/market', { action: m.status === 'open' ? 'close' : 'reopen', id: m.id });
        } }, m.status === 'open' ? 'Close predictions' : 'Reopen predictions')));
      if (PM.isMany(m)) {
        card.appendChild(el('p', { class: 'muted', style: 'margin-top:12px', text: 'To settle it, tap the right name:' }));
        card.appendChild(el('div', { class: 'settle-names' }, m.options.map(function (o) { return settleButton(m, o.id, o.name, ''); }),
          settleButton(m, 'void', 'Call it off', 'btn-quiet')));
      } else card.appendChild(el('div', { class: 'row row-grow', style: 'margin-top:8px' },
        settleButton(m, 'yes', 'Settle yes', 'btn-yes'),
        settleButton(m, 'no', 'Settle no', 'btn-no'),
        settleButton(m, 'void', 'Call it off', '')));
      return card;
    }));
  }

  function settleButton(m, outcome, label, cls) {
    return el('button', { class: 'btn btn-small ' + cls, type: 'button', onclick: function () {
      var ask = outcome === 'void'
        ? 'Call off "' + m.question + '"? Everyone gets their points back.'
        : PM.isMany(m) ? 'Is ' + PM.sideWord(m, outcome) + ' the answer to "' + m.question + '"? Winners are paid at once.'
        : 'Settle "' + m.question + '" as ' + outcome.toUpperCase() + '? Winners are paid at once.';
      if (Date.now() < settledQuietUntil || !window.confirm(ask)) return;
      act('/api/admin/market', { action: 'resolve', id: m.id, outcome: outcome }, function () {
        settledQuietUntil = Date.now() + 1500; // the next card has moved up under the finger
        PM.toast((outcome === 'void' ? 'Called off.' : 'Settled as ' + PM.sideWord(m, outcome) + '.') + ' A mistake? Fix it under "Settled questions", near the top.');
      });
    } }, label);
  }

  // ---- settled questions: the newest first, with the buttons that fix a mistake

  var showAllSettled = false;
  var settledKey = '';
  var settledOrder = [];     // the ids as they are on the screen
  var settledQuietUntil = 0; // a second tap right after one of these buttons would hit another question
  $('#settled-more').addEventListener('click', function () {
    showAllSettled = !showAllSettled;
    renderSettled();
  });

  function isLive(m) {
    return m.status === 'open' || m.status === 'closed';
  }
  function renderSettled() {
    var settled = data.markets.filter(function (m) { return m.status === 'resolved'; });
    // A new one goes on top. The others keep their place, also after a fix, so no button moves under the finger.
    var added = settled.filter(function (m) { return settledOrder.indexOf(m.id) < 0; })
      .sort(function (a, b) { return PM.num(b.resolvedAt) - PM.num(a.resolvedAt); }).map(function (m) { return m.id; });
    settledOrder = added.concat(settledOrder.filter(function (id) { return settled.some(function (m) { return m.id === id; }); }));
    var list = settled.sort(function (a, b) { return settledOrder.indexOf(a.id) - settledOrder.indexOf(b.id); });
    var key = JSON.stringify([showAllSettled, list.map(function (m) { return [m.id, m.question, m.outcome, m.resolvedAt, m.volume, m.traders, m.note, m.openBefore]; })]);
    if (key === settledKey) return;
    settledKey = key;
    $('#settled').hidden = !list.length;
    var more = $('#settled-more');
    more.hidden = false;
    more.textContent = showAllSettled ? 'Hide settled questions' : 'Show settled questions (' + list.length + ')';
    var ol = $('#settled-list');
    ol.replaceChildren.apply(ol, (showAllSettled ? list : []).map(function (m) {
      return el('li', { 'data-settled': m.id },
        el('div', { style: 'flex:1 1 auto;min-width:0' },
          el('h3', { class: 'value-q', text: m.question }),
          el('p', { class: 'value-pays' },
            el('strong', { class: m.outcome === 'yes' ? 'yes-text' : m.outcome === 'no' ? 'no-text' : '', text: 'Answer: ' + PM.answerWord(m) }),
            el('span', { class: 'muted', text: PM.coins(m.volume) + ' points' }),
            el('span', { class: 'muted', text: people(m.traders) })),
          m.note ? el('p', { class: 'value-note', text: m.note }) : null,
          el('div', { class: 'row', style: 'margin-top:8px' },
            PM.isMany(m) ? changeSelect(m) : null,
            PM.isMany(m) || m.outcome === 'yes' ? null : changeButton(m, 'yes', 'Change to yes', 'btn-yes'),
            PM.isMany(m) || m.outcome === 'no' ? null : changeButton(m, 'no', 'Change to no', 'btn-no'),
            m.outcome === 'void' ? null : changeButton(m, 'void', 'Call it off', ''),
            el('button', { class: 'btn btn-small', type: 'button', onclick: function () { undoResult(m); } }, 'Not settled yet'),
            el('button', { class: 'btn btn-small btn-quiet', type: 'button', onclick: function () {
              if (window.confirm('Remove "' + m.question + '" from the list? Points already paid stay paid, and you cannot change the answer after that.')) {
                act('/api/admin/market', { action: 'delete', id: m.id });
              }
            } }, 'Remove'))));
    }));
  }
  /** For a question with names: pick the right one from a list. */
  function changeSelect(m) {
    var select = el('select', { class: 'field', style: 'width:auto;flex:1 1 160px', 'aria-label': 'Change the answer' }, el('option', { value: '', text: 'Change the answer' }),
      m.options.filter(function (o) { return o.id !== m.outcome; }).map(function (o) { return el('option', { value: o.id, text: o.name }); }));
    select.addEventListener('change', function () {
      var outcome = select.value;
      select.value = '';
      select.blur();
      if (outcome) changeAnswer(m, outcome);
    });
    return select;
  }
  function changeButton(m, outcome, label, cls) {
    return el('button', { class: 'btn btn-small ' + cls, type: 'button', onclick: function () { changeAnswer(m, outcome); } }, label);
  }
  function changeAnswer(m, outcome) {
    var word = PM.sideWord(m, outcome);
    var ask = outcome === 'void'
      ? 'Call off "' + m.question + '"? The points that were paid are taken back, and everyone gets the points they used back.'
      : 'Change the answer to ' + (PM.isMany(m) ? word : word.toUpperCase()) + ' for "' + m.question + '"? The points that were paid are taken back, and everyone who said ' + word + ' is paid.';
    if (Date.now() < settledQuietUntil || !window.confirm(ask)) return;
    act('/api/admin/market', { action: 'change-result', id: m.id, outcome: outcome }, function () {
      settledQuietUntil = Date.now() + 1500;
      PM.toast(outcome === 'void' ? 'Called off. The points are corrected.' : 'The answer is now ' + word + '. The points are corrected.');
    });
  }
  function undoResult(m) {
    if (Date.now() < settledQuietUntil || !window.confirm('Take back the answer for "' + m.question + '"? The points that were paid are taken back, and ' +
      (m.openBefore && !(m.closesAt && m.closesAt <= serverNow()) ? 'people can predict on it again.' : 'predictions stay closed until you reopen them.'))) return;
    act('/api/admin/market', { action: 'unresolve', id: m.id }, function () {
      goToCard(m.id);
      PM.toast('Taken back. You can settle it again when you know the answer.');
    });
  }

  // ---- players

  var openPlayer = null; // the player whose predictions are on the screen

  function holdingsBox(p) {
    var rows = p.holdings || [];
    var open = openPlayer === p.id;
    var list = null;
    if (open) {
      list = el('ol', { class: 'list held-list', id: 'held-' + p.id }, rows.map(function (h) {
        var m = data.markets.filter(function (x) { return x.id === h.marketId; })[0];
        if (!m) return null;
        var side = function (yes, pays) {
          return PM.num(pays) > 0 ? el('span', { class: yes ? 'yes-text' : 'no-text', text: (yes ? 'Yes' : 'No') + ', gets ' + PM.coins(pays) }) : null;
        };
        return el('li', {},
          el('button', { class: 'value-row', type: 'button', onclick: function () { tab = 'markets'; render(); goToCard(m.id); } },
            el('span', { class: 'value-main' },
              el('span', { class: 'value-q', text: m.question }),
              el('span', { class: 'value-pays' }, side(true, h.paysYes), side(false, h.paysNo),
                (h.picks || []).map(function (p) { return el('span', { text: p.name + ', gets ' + PM.coins(p.pays) }); }),
                el('span', { class: 'muted', text: chanceLine(m) + (PM.isMany(m) ? '' : ' now') }))),
            el('span', { class: 'value-num' }, el('strong', { text: PM.coins(h.inPlay) }), el('span', { class: 'small muted', text: 'points in' }))));
      }));
    }
    return el('div', { style: 'margin-top:12px' },
      rows.length
        ? el('button', { class: 'btn btn-wide', type: 'button', 'aria-expanded': String(open), onclick: function () {
            openPlayer = open ? null : p.id;
            renderPlayers();
          } }, open ? 'Hide predictions' : 'See ' + (rows.length === 1 ? 'the 1 prediction' : 'all ' + rows.length + ' predictions'))
        : el('p', { class: 'muted', text: 'No open predictions' }),
      list);
  }

  function renderPlayers() {
    var box = $('#tab-players');
    if (!data.players.length) {
      box.replaceChildren(el('p', { class: 'empty', text: 'Nobody has joined yet. Players scan the code on the TV.' }));
      return;
    }
    box.replaceChildren(el('div', { class: 'stack' },
      el('p', { class: 'small muted', text: 'Somebody lost their page? Read them their code. They tap "I already joined" and type it. Points you give count toward the prize.' }),
      data.players.map(function (p) {
      return el('article', { class: 'card' + (openPlayer === p.id ? ' card-target' : '') },
        el('div', { class: 'row', style: 'justify-content:space-between' },
          el('strong', { text: p.name }),
          el('span', { text: PM.coins(p.balance) + ' points' })),
        el('p', { class: 'muted', style: 'font-size:14px', text: PM.coins(p.netWorth) + ' with open predictions. Code ' + p.code + (p.rejoinOpen ? '. Can join again without the code.' : '') }),
        holdingsBox(p),
        el('div', { class: 'row', style: 'margin-top:12px' },
          el('button', { class: 'btn btn-small', type: 'button', onclick: function () { adjust(p, 100); } }, 'Give 100'),
          el('button', { class: 'btn btn-small', type: 'button', onclick: function () { adjust(p, -100); } }, 'Take 100'),
          el('button', { class: 'btn btn-small', type: 'button', onclick: function () {
            act('/api/admin/player', { action: 'rejoin', id: p.id, on: !p.rejoinOpen }, function () {
              if (!p.rejoinOpen) PM.toast(p.name + ' can now join again under the same name, on any phone.');
            });
          } }, p.rejoinOpen ? 'Cancel rejoin' : 'Let back in without code'),
          el('button', { class: 'btn btn-small btn-danger', type: 'button', onclick: function () {
            if (window.confirm('Remove ' + p.name + '? Their points and predictions are gone for good.')) {
              act('/api/admin/player', { action: 'remove', id: p.id });
            }
          } }, 'Remove')));
    })));
  }
  function adjust(p, delta) {
    act('/api/admin/player', { action: 'adjust', id: p.id, delta: delta });
  }

  // ---- payouts

  // ---------------------------------------------------------- the best trades and traders so far

  var showAllTrades = false;
  function signed(n) {
    var v = Math.round(PM.num(n));
    return (v > 0 ? '+' : v < 0 ? '\u2212' : '') + PM.coins(Math.abs(v));
  }
  function signClass(n) {
    var v = Math.round(PM.num(n));
    return v > 0 ? 'yes-text' : v < 0 ? 'no-text' : 'muted';
  }
  function renderBest() {
    var FIRST = 10;
    var box = $('#tab-best');
    var trades = data.best.trades;
    var traders = data.best.traders;
    if (!traders.length) {
      box.replaceChildren(el('p', { class: 'empty', text: 'Nobody has made a prediction yet. The best trades show here when the first question is settled.' }));
      return;
    }
    var kids = [el('h2', { text: 'Best trades' })];
    if (!trades.length) kids.push(el('p', { class: 'muted', text: 'No trade has won points yet.' }));
    else kids.push(el('ol', { class: 'best-list' }, (showAllTrades ? trades : trades.slice(0, FIRST)).map(function (t, i) {
      return el('li', { class: 'best-row' },
        el('span', { class: 'list-rank', text: String(i + 1) }),
        el('span', { class: 'value-main' },
          el('strong', { text: t.name }),
          el('span', { class: 'best-q', text: t.question }),
          el('span', { class: 'value-pays muted' },
            el('span', { text: t.side ? 'Said ' + t.side : 'Cashed out early' }),
            el('span', { text: 'Used ' + PM.coins(t.used) + ', got ' + PM.coins(t.back) }))),
        el('strong', { class: 'best-made ' + signClass(t.made), text: signed(t.made) }));
    })));
    if (trades.length > FIRST) {
      kids.push(el('button', { class: 'btn btn-small', type: 'button', onclick: function () { showAllTrades = !showAllTrades; renderBest(); } },
        showAllTrades ? 'Show the first ' + FIRST : 'Show ' + trades.length));
    }
    kids.push(el('h2', { style: 'margin-top:24px', text: 'Best traders' }));
    kids.push(el('table', { class: 'table' },
      el('thead', {}, el('tr', {},
        el('th', { text: 'Player' }),
        el('th', { class: 'num', text: 'Right' }),
        el('th', { class: 'num', text: 'Still open' }),
        el('th', { class: 'num', text: 'Points won' }))),
      el('tbody', {}, traders.map(function (r) {
        return el('tr', {},
          el('td', { text: r.name }),
          el('td', { class: 'num', text: r.answered ? r.right + ' of ' + r.answered : 'None yet' }),
          el('td', { class: 'num', text: String(r.open) }),
          el('td', { class: 'num strong ' + signClass(r.made), text: signed(r.made) }));
      }))));
    kids.push(el('p', { class: 'muted', style: 'margin-top:12px;font-size:14px', text: 'Only finished trades count here: the question is settled, or the player cashed out completely. The standings also count points that are still open.' }));
    box.replaceChildren.apply(box, kids);
  }

  function renderPayouts() {
    var box = $('#tab-payouts');
    if (!data.players.length) {
      box.replaceChildren(el('p', { class: 'empty', text: 'No players yet, so nothing to split.' }));
      return;
    }
    var total = data.players.reduce(function (s, p) { return s + PM.num(p.payout); }, 0);
    var showing = data.settings.tvView === 'awards';
    var kids = [el('button', { class: 'btn btn-wide' + (showing ? '' : ' btn-primary'), style: 'margin:4px 0 12px', type: 'button', onclick: function () {
      act('/api/admin/settings', { tvView: showing ? 'auto' : 'awards' }, function () { PM.toast(showing ? 'The TV is back to the board.' : 'The awards are on the TV.'); });
    } }, showing ? 'Stop showing the awards' : 'Show the awards on the TV')];
    if (data.unresolvedCount > 0) {
      kids.push(el('p', { class: 'banner', text: data.unresolvedCount + (data.unresolvedCount === 1 ? ' market is' : ' markets are') +
        ' not settled yet. Open predictions are counted at the current chance, so these numbers will change.' }));
    }
    if (total === 0 && data.settings.prizePool > 0 && data.settings.payoutMode === 'profit') {
      kids.push(el('p', { class: 'muted', text: 'Nobody is above the starting amount yet, so there is nothing to split.' }));
    }
    var body = el('tbody');
    data.players.forEach(function (p) {
      body.appendChild(el('tr', {},
        el('td', { text: p.name }),
        el('td', { class: 'num', text: PM.coins(PM.num(p.points, p.netWorth)) }),
        el('td', { class: 'num', text: PM.usd(p.payout) })));
    });
    kids.push(el('table', { class: 'table' },
      el('thead', {}, el('tr', {},
        el('th', { text: 'Player' }),
        el('th', { class: 'num', text: 'Points' }),
        el('th', { class: 'num', text: 'You pay' }))),
      body,
      el('tfoot', {}, el('tr', {},
        el('td', { text: 'Total' }),
        el('td', {}),
        el('td', { class: 'num', text: PM.usd(total) })))));
    var how = data.settings.payoutMode === 'places'
      ? 'The three people with the most points get 50%, 30% and 20% of the prize. People with the same points share.'
      : data.settings.payoutMode === 'profit'
        ? 'Everyone above the starting ' + PM.coins(data.settings.startBalance) + ' points shares the prize, in proportion to the points they won. A big market has more points to win, so it counts for more.'
        : 'Split by each person\'s points.';
    kids.push(el('p', { class: 'muted', style: 'margin-top:12px;font-size:14px', text: how + ' Change this in Settings.' }));
    kids.push(el('p', { class: 'muted', style: 'font-size:14px', text: 'This page only does the sums. You send the money yourself.' }));
    box.replaceChildren.apply(box, kids);
  }

  // ---- settings

  function renderSettings() {
    var form = $('#settings-form');
    if (settingsDirty || (document.activeElement && form.contains(document.activeElement))) return;
    var s = data.settings;
    $('#set-title').value = s.title;
    $('#set-tv').value = s.tvView;
    $('#set-pool').value = String(s.prizePool);
    $('#set-mode').value = s.payoutMode;
    $('#set-start').value = String(s.startBalance);
    $('#set-liquidity').value = String(s.liquidity);
    $('#set-join').checked = !!s.joinOpen;
    $('#set-questions').checked = !!s.questionsOpen;
    $('#set-sound').checked = !!s.sound;
  }
  $('#settings-form').addEventListener('input', function () { settingsDirty = true; });
  $('#settings-form').addEventListener('change', function () { settingsDirty = true; });

  $('#settings-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var error = $('#settings-error');
    var pool = Number($('#set-pool').value);
    var start = Number($('#set-start').value);
    var liquidity = Number($('#set-liquidity').value);
    var problem = null;
    if (!isFinite(pool) || pool < 0 || pool > 100) problem = 'The prize pool must be between 0 and 100 dollars.';
    else if (!isFinite(start) || start < 10 || start > 100000) problem = 'Starting points must be between 10 and 100,000.';
    else if (!isFinite(liquidity) || liquidity < 10 || liquidity > 10000) problem = 'Liquidity must be between 10 and 10,000.';
    error.hidden = !problem;
    error.textContent = problem || '';
    if (problem) return;
    act('/api/admin/settings', {
      title: $('#set-title').value,
      tvView: $('#set-tv').value,
      prizePool: pool,
      payoutMode: $('#set-mode').value,
      startBalance: start,
      liquidity: liquidity,
      joinOpen: $('#set-join').checked,
      questionsOpen: $('#set-questions').checked,
      sound: $('#set-sound').checked
    }, function () {
      settingsDirty = false;
      if (document.activeElement && typeof document.activeElement.blur === 'function') document.activeElement.blur();
      renderSettings();
      PM.toast('Saved.');
    });
  });

  $('#reset-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var typed = $('#reset-text').value.trim();
    if (typed !== 'RESET') {
      PM.toast('Type RESET in capitals to confirm.', true);
      return;
    }
    act('/api/admin/reset', { confirm: 'RESET' }, function () {
      $('#reset-text').value = '';
      drafts = {};
      delete answers[ADD];
      $('#add-text').value = '';
      $('#add-answers').removeAttribute('data-key');
      drawAnswers($('#add-answers'), ADD, function () { return $('#add-text').value; });
      PM.toast('The game was reset.');
    });
  });

  // The setup check counts phones by the minute, so ask again now and then.
  setInterval(function () {
    if (pin && data && !busy && !document.hidden) load();
  }, 20000);

  // Keep "closes in" fresh on the markets tab.
  setInterval(function () {
    if (data && tab === 'markets' && !busy) renderMarkets();
  }, 5000);

  if (pin) load().then(function () { if (!data) showPin(''); });
  else showPin('');
})();
