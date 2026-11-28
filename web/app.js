/* Medicine Box frontend. Plain JS, no build step. Built against CONTRACT.md. */
(function () {
  'use strict';

  var view = document.getElementById('view');
  var MOCK = new URLSearchParams(location.search).get('mock');
  var BUCKETS = [
    ['scheduled', 'Fixed times', 'Goes on the daily schedule with reminders'],
    ['asneeded', 'As needed', 'Taken only when needed, no reminders'],
    ['drawer', 'Drawer', 'Kept aside, no schedule']
  ];
  var TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

  // Default times offered on the confirm screen. Suggestions only: a human accepts each one.
  var FREQ_TABLE = [
    [/once a day|once daily|\bOD\b|\b1 time daily/i, ['09:00']],
    [/twice daily|\b2 times daily|\bBD\b|twice a day/i, ['09:00', '21:00']],
    [/\b3 times daily|three times daily|\bTDS\b|\bTID\b/i, ['08:00', '14:00', '20:00']],
    [/\b4 times daily|four times daily|\bQDS\b|\bQID\b/i, ['08:00', '12:00', '17:00', '21:00']],
    [/every morning|\bOM\b|\bmane\b/i, ['08:00']],
    [/at night|nightly|\bnocte\b/i, ['21:00']]
  ];
  function suggestTimes(freq) {
    freq = typeof freq === 'string' ? freq : '';
    if (/^\s*ON\s*$/i.test(freq)) return ['21:00']; // "ON" only on its own: it is also an English word
    for (var i = 0; i < FREQ_TABLE.length; i++) if (FREQ_TABLE[i][0].test(freq)) return FREQ_TABLE[i][1].slice();
    return [];
  }
  // Same-name check. Pure string matching, mirrors name_tokens() in backend/main.py.
  var FORM_WORDS = ['TAB', 'TABLET', 'TABLETS', 'CAP', 'CAPS', 'CAPSULE', 'CAPSULES', 'S'];
  function nameTokens(name) {
    var s = (typeof name === 'string' ? name : '').toUpperCase()
      .replace(/\[[^\]]*\]|\([^)]*\)/g, ' ')
      .replace(/\d+(\.\d+)?\s*(MG|MCG|G|ML)\b/g, ' ')
      .replace(/[^A-Z0-9\s]/g, ' ');
    var out = {};
    s.split(/\s+/).forEach(function (t) { if (/^[A-Z]{4,}$/.test(t) && FORM_WORDS.indexOf(t) < 0) out[t] = true; });
    return Object.keys(out);
  }
  function tokensOverlap(a, b) { return a.some(function (t) { return b.indexOf(t) >= 0; }); }

  function suggestRows(freq) {
    return suggestTimes(freq).map(function (t) { return { t: t, ok: false, src: 'suggested' }; });
  }

  // ---------- tiny DOM helper (always textContent, never innerHTML) ----------
  function h(tag, attrs) {
    var el = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        var v = attrs[k];
        if (v === null || v === undefined || v === false) return;
        if (k === 'class') el.className = v;
        else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
        else if (k === 'value') el.value = v;
        else if (v === true) el.setAttribute(k, '');
        else el.setAttribute(k, v);
      });
    }
    for (var i = 2; i < arguments.length; i++) add(el, arguments[i]);
    return el;
  }
  function add(el, kid) {
    if (kid === null || kid === undefined || kid === false) return;
    if (Array.isArray(kid)) { kid.forEach(function (k) { add(el, k); }); return; }
    el.appendChild(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  function show() {
    view.textContent = '';
    for (var i = 0; i < arguments.length; i++) add(view, arguments[i]);
  }

  // ---------- API ----------
  function api(method, path, body, timeoutMs) {
    var ctl = new AbortController();
    var timer = setTimeout(function () { ctl.abort(); }, timeoutMs || 15000);
    var opts = { method: method, signal: ctl.signal, headers: {} };
    if (body !== undefined) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    return fetch(path, opts).then(function (res) {
      return res.text().then(function (text) {
        var data = null;
        try { data = text ? JSON.parse(text) : null; } catch (e) { /* not JSON */ }
        if (!res.ok) {
          var detail = data && (data.detail || data.error || data.message);
          if (detail && typeof detail !== 'string') detail = JSON.stringify(detail);
          throw new Error((detail || (/^\s*</.test(text) ? '' : text) || res.statusText || 'The server reported a problem').slice(0, 300) + ' (error ' + res.status + ')');
        }
        if (data === null) throw new Error('The server sent an answer the app could not read.');
        return data;
      });
    }, function (err) {
      if (err && err.name === 'AbortError') throw new Error('The server took too long to answer. Check the connection and try again.');
      throw new Error('Could not reach the server. Check that this device is on the same hotspot as the laptop.');
    }).finally(function () { clearTimeout(timer); });
  }

  // ---------- draft (items waiting for human confirmation) ----------
  var draft = [];
  var keySeq = 1;
  try {
    draft = JSON.parse(sessionStorage.getItem('medbox_draft') || '[]') || [];
    draft.forEach(function (it) { it._key = keySeq++; if (!Array.isArray(it.rows)) it.rows = []; });
  } catch (e) { draft = []; }

  function saveDraft() {
    try { sessionStorage.setItem('medbox_draft', JSON.stringify(draft)); } catch (e) { /* ignore */ }
    var tab = document.getElementById('tab-confirm');
    tab.hidden = draft.length === 0;
    document.getElementById('draft-count').textContent = draft.length ? '(' + draft.length + ')' : '';
  }

  function str(v) { return typeof v === 'string' ? v : (v === null || v === undefined ? '' : String(v)); }

  // Each time is a row {t, ok, src}: src is 'label' (printed on the label), 'suggested'
  // (app default, needs an explicit Accept) or 'user' (typed by the human).
  function normalise(raw) {
    var bucket = ['scheduled', 'asneeded', 'drawer'].indexOf(raw.bucket) >= 0 ? raw.bucket : 'drawer';
    var fromLabel = raw.times_source !== 'user';
    var rows = (Array.isArray(raw.times) ? raw.times : []).map(str)
      .filter(function (t) { return TIME_RE.test(t); })
      .map(function (t) { return { t: t, ok: true, src: fromLabel ? 'label' : 'user' }; });
    var saved = raw.id !== undefined && raw.id !== null;
    var note = null;
    if (!saved && bucket === 'scheduled' && !rows.length) {
      rows = suggestRows(raw.frequency_text);
      if (!rows.length) { bucket = 'drawer'; note = 'nomatch'; }
    }
    var comp = parseInt(raw.compartment, 10);
    var verify = raw.verify && raw.verify.fields ? JSON.parse(JSON.stringify(raw.verify)) : null;
    var vb = verify && verify.fields.bucket;
    var it = {
      verify: verify,
      // the bucket the reading pointed to, for when a "how often" conflict gets resolved
      _modelBucket: vb && vb.verified ? vb.a : (verify ? null : raw.bucket),
      name: str(raw.name), dose_text: str(raw.dose_text), frequency_text: str(raw.frequency_text),
      timing_text: str(raw.timing_text), purpose_text: str(raw.purpose_text), cautions: str(raw.cautions),
      source_clinic: str(raw.source_clinic),
      bucket: bucket, rows: rows,
      photo_path: str(raw.photo_path),
      compartment: comp >= 1 && comp <= 7 ? comp : null,
      dup_checked: !!raw.dup_checked,
      // inventory: entered by the caregiver, never from the label. '' = not tracked
      tablets_remaining: raw.tablets_remaining === null || raw.tablets_remaining === undefined ? '' : String(raw.tablets_remaining),
      tablets_per_dose: String(saved && raw.tablets_per_dose ? raw.tablets_per_dose : perDoseFrom(raw.dose_text)),
      low_stock_threshold: raw.low_stock_threshold === undefined ? 5 : raw.low_stock_threshold,
      _note: note, _key: keySeq++
    };
    if (saved) it.id = raw.id;
    return it;
  }

  // "TAKE 2 TAB/S" -> 2, "TAKE ONE TABLET" -> 1. First number in the dose text; 1 when none can be read.
  var NUM_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
  function perDoseFrom(doseText) {
    var m = /\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\b/i.exec(str(doseText));
    var n = m ? (NUM_WORDS[m[1].toLowerCase()] || parseInt(m[1], 10)) : 1;
    return n >= 1 && n <= 99 ? n : 1;
  }
  function wholeOr(v, fallback) {
    var n = parseInt(str(v).trim(), 10);
    return /^\d+$/.test(str(v).trim()) && !isNaN(n) ? n : fallback;
  }
  // "12 left · about 4 days": a count, never a judgement. The estimate is for scheduled medicines only.
  function stockLine(m) {
    var n = m.tablets_remaining;
    if (n === null || n === undefined) return null;
    var perDay = (m.tablets_per_dose || 1) * ((m.times || []).length);
    var est = m.bucket === 'scheduled' && !m.held && perDay ? Math.floor(n / perDay) : null;
    var text = n === 0 ? 'none left' : n + ' left' + (est === null ? '' : ' · about ' + est + (est === 1 ? ' day' : ' days'));
    return h('div', { class: 'stock' + (n === 0 ? ' out' : n <= m.low_stock_threshold ? ' low' : '') }, text);
  }
  function restocked(m) {
    var v = window.prompt('Restocked: ' + (m.name || 'this medicine') + '\nHow many tablets/capsules do you have now, in total?', '');
    if (v === null) return;
    var n = wholeOr(v, null);
    if (n === null) { window.alert('Please type a whole number, for example 30.'); return; }
    api('POST', '/api/meds/' + m.id + '/restock', { tablets_remaining: n }).then(loadSchedule)
      .catch(function (err) { window.alert('Not saved. ' + err.message); });
  }

  function cleanTimes(it) {
    if (it.bucket !== 'scheduled') return [];
    var seen = {};
    return it.rows.filter(function (r) {
      if (!r.ok || !TIME_RE.test(r.t) || seen[r.t]) return false;
      seen[r.t] = true; return true;
    }).map(function (r) { return r.t; }).sort();
  }
  // "label" only when every time was printed on the label and left untouched
  function timesSource(it) {
    var used = it.bucket === 'scheduled' ? it.rows.filter(function (r) { return r.ok && TIME_RE.test(r.t); }) : [];
    return used.length && used.every(function (r) { return r.src === 'label'; }) ? 'label' : 'user';
  }

  function toPayload(it) {
    var out = {
      name: it.name.trim(), dose_text: it.dose_text.trim(), frequency_text: it.frequency_text.trim(),
      timing_text: it.timing_text.trim(), purpose_text: str(it.purpose_text).trim(), cautions: it.cautions.trim(),
      source_clinic: str(it.source_clinic).trim(),
      bucket: it.bucket, times: cleanTimes(it),
      times_source: timesSource(it),
      photo_path: it.photo_path, compartment: it.compartment,
      dup_checked: !!it.dup_checked,
      verify: it.verify || {},
      tablets_remaining: wholeOr(it.tablets_remaining, null), // blank = not tracked
      tablets_per_dose: Math.max(1, wholeOr(it.tablets_per_dose, 1)),
      low_stock_threshold: wholeOr(it.low_stock_threshold, 5)
    };
    if (it.id !== undefined) out.id = it.id;
    return out;
  }

  // ---------- two-model check ----------
  // it.verify = {mode: 'dual'|'single', fields: {field: {verified, a, b, resolved, edited}}}
  var VERIFY_FIELDS = ['name', 'dose_text', 'frequency_text', 'timing_text', 'purpose_text', 'cautions', 'source_clinic', 'bucket'];
  function isDual(it) { return !!(it.verify && it.verify.mode === 'dual'); }
  function vf(it, f) { return (it.verify && it.verify.fields && it.verify.fields[f]) || null; }
  function needsCheck(it, f) { var v = vf(it, f); return isDual(it) && !!v && !v.verified && !v.resolved; }
  function vstats(items) {
    var s = { total: 0, confirmed: 0, need: 0, single: 0 };
    items.forEach(function (it) {
      if (it.verify && it.verify.mode === 'single') s.single++;
      if (!isDual(it)) return;
      VERIFY_FIELDS.forEach(function (f) {
        var v = vf(it, f);
        if (!v) return;
        s.total++;
        if (v.verified) s.confirmed++; else if (!v.resolved) s.need++;
      });
    });
    return s;
  }
  function vcountText(s) {
    return s.confirmed + ' of ' + s.total + ' fields confirmed' + (s.need ? ', ' + s.need + ' need your check' : s.total > s.confirmed ? ', the rest checked by you' : '');
  }

  // ---------- image -> base64 (downscaled so it uploads fast over a hotspot) ----------
  function readRaw(file) {
    return new Promise(function (resolve, reject) {
      var r = new FileReader();
      r.onload = function () { resolve(String(r.result)); };
      r.onerror = function () { reject(new Error('Could not read that photo.')); };
      r.readAsDataURL(file);
    });
  }
  function fileToDataUrl(file) {
    return new Promise(function (resolve) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () {
        try {
          var max = 2000;
          var scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
          var c = document.createElement('canvas');
          c.width = Math.round(img.naturalWidth * scale);
          c.height = Math.round(img.naturalHeight * scale);
          c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
          var out = c.toDataURL('image/jpeg', 0.88);
          URL.revokeObjectURL(url);
          if (out.indexOf('data:image/jpeg') !== 0) throw new Error('encode failed');
          resolve(out);
        } catch (e) { resolve(readRaw(file)); }
      };
      img.onerror = function () { URL.revokeObjectURL(url); resolve(readRaw(file)); };
      img.src = url;
    });
  }

  // ---------- lightbox ----------
  var lightbox = document.getElementById('lightbox');
  lightbox.addEventListener('click', function () { lightbox.hidden = true; });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') lightbox.hidden = true; });
  function zoom(src) { lightbox.querySelector('img').src = src; lightbox.hidden = false; }

  // =====================================================================
  // VIEW 1: upload
  // =====================================================================
  var lastImage = null; // data URL of the last chosen photo, kept so "Try again" works

  function viewAdd() {
    function picker(label, sub, capture) {
      var input = h('input', { type: 'file', accept: 'image/*', capture: capture ? 'environment' : null, class: 'file-input',
        onchange: function () { if (input.files && input.files[0]) chosen(input.files[0]); } });
      return h('label', { class: 'btn big ' + (capture ? 'primary' : 'secondary') }, input,
        h('span', { class: 'btn-title' }, label), h('span', { class: 'btn-sub' }, sub));
    }
    show(
      h('h1', null, 'Add a medicine'),
      h('p', { class: 'lead' }, 'Take a clear photo of the pharmacy label. The app copies what is printed, and you check it before anything is saved.'),
      draft.length ? h('a', { class: 'notice link', href: '#confirm' },
        draft.length + (draft.length === 1 ? ' medicine is' : ' medicines are') + ' waiting for you to check. Tap to continue.') : null,
      h('div', { class: 'stack' },
        picker('Take a photo', 'Opens the camera', true),
        picker('Choose a photo', 'From this device', false)),
      h('ul', { class: 'tips' },
        h('li', null, 'Fill the frame with the label.'),
        h('li', null, 'Avoid glare; lay a curved bottle flat if you can.'),
        h('li', null, 'One photo can show more than one label.'))
    );
  }

  function chosen(file) {
    show(h('div', { class: 'loading' }, h('div', { class: 'spinner' }), h('p', null, 'Preparing the photo…')));
    fileToDataUrl(file).then(function (dataUrl) { lastImage = dataUrl; extract(); },
      function (err) { extractError(err.message); });
  }

  function extract() {
    var started = Date.now();
    var secs = h('span', null, '0');
    var timer = setInterval(function () {
      if (!secs.isConnected) { clearInterval(timer); return; }
      secs.textContent = String(Math.round((Date.now() - started) / 1000));
    }, 500);
    show(
      h('h1', null, 'Reading the label'),
      h('div', { class: 'loading', role: 'status' },
        h('img', { class: 'preview', src: lastImage, alt: 'The photo you chose' }),
        h('div', { class: 'spinner' }),
        h('p', { class: 'loading-text' }, 'Reading the label… this usually takes 5 to 20 seconds.'),
        h('p', { class: 'muted' }, secs, ' s. Please keep this page open.'))
    );
    var b64 = lastImage.slice(lastImage.indexOf(',') + 1); // raw base64, no "data:" prefix
    api('POST', '/api/extract', { image_b64: b64 }, 90000).then(function (data) {
      clearInterval(timer);
      var items = data && Array.isArray(data.items) ? data.items : null;
      if (!items) throw new Error('The server answered, but not with a list of medicines.');
      if (!items.length) { extractError('No medicine label could be read from this photo. Try a closer, sharper photo with less glare.'); return; }
      items.forEach(function (raw) { draft.push(normalise(raw || {})); });
      saveDraft();
      lastImage = null;
      go('confirm');
    }).catch(function (err) { clearInterval(timer); extractError(err.message); });
  }

  function extractError(msg) {
    show(
      h('h1', null, 'That did not work'),
      h('div', { class: 'error', role: 'alert' }, h('strong', null, 'The label could not be read. '), msg),
      lastImage ? h('img', { class: 'preview', src: lastImage, alt: 'The photo you chose' }) : null,
      h('div', { class: 'stack' },
        lastImage ? h('button', { class: 'btn primary', onclick: extract }, 'Try again with this photo') : null,
        h('button', { class: 'btn secondary', onclick: function () { lastImage = null; viewAdd(); } }, 'Use a different photo'))
    );
  }

  // =====================================================================
  // VIEW 2: confirm
  // =====================================================================
  var TEXT_FIELDS = [
    ['name', 'Medicine name', 'Not readable. Please check the label and type the name.', false],
    ['dose_text', 'Dose, as printed', 'Not readable. Please check the label.', false],
    ['frequency_text', 'How often, as printed', 'Not readable. Please check the label.', false],
    ['timing_text', 'Timing, as printed', 'Nothing was read here. Please check the label; leave blank if it says nothing.', false],
    ['purpose_text', 'What it is for, as printed (leave blank if the label does not say)', '', false, true],
    ['cautions', 'Cautions, as printed', 'Nothing was read here. Please check the label; leave blank if it says nothing.', true],
    ['source_clinic', 'Clinic or pharmacy, as printed (never a person\'s name)', '', false, true]
  ];

  function viewConfirm() {
    if (!draft.length) {
      show(h('h1', null, 'Nothing to check'),
        h('p', { class: 'lead' }, 'There are no medicines waiting to be checked.'),
        h('a', { class: 'btn primary', href: '#add' }, 'Add a medicine'));
      return;
    }
    var problems = h('div', { class: 'error', role: 'alert', hidden: true });
    var saveBtn = h('button', { class: 'btn primary big', onclick: save });
    var list = h('div', { class: 'cards' });
    function label() { saveBtn.textContent = 'Save ' + draft.length + (draft.length === 1 ? ' medicine' : ' medicines'); }

    function card(it) {
      var el = h('section', { class: 'card med-card' });
      function redraw() { var n = card(it); el.replaceWith(n); }
      var idx = draft.indexOf(it) + 1;

      var photo = it.photo_path
        ? h('button', { class: 'photo', type: 'button', 'aria-label': 'Enlarge the label photo', onclick: function () { zoom(it.photo_path); } },
            h('img', { src: it.photo_path, alt: 'Photo of the label', onerror: function () { photo.classList.add('broken'); } }),
            h('span', { class: 'photo-hint' }, 'Tap to enlarge'))
        : h('div', { class: 'photo none' }, 'No photo for this item');

      var fields = h('div', { class: 'fields' });
      TEXT_FIELDS.forEach(function (f) {
        var id = 'f' + it._key + f[0];
        var v = vf(it, f[0]);
        var conflict = isDual(it) && !!v && !v.verified; // the two readings differ: a human must choose
        var warn = h('p', { class: 'warn-text' }, f[2]);
        var status = h('p', { class: 'vstatus' });
        var input = h(f[3] ? 'textarea' : 'input', {
          id: id, type: f[3] ? null : 'text', rows: f[3] ? 2 : null, value: it[f[0]],
          autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false',
          oninput: function () {
            it[f[0]] = input.value;
            if (v) { v.edited = true; if (conflict) v.resolved = true; }
            mark(); saveDraft(); updateCount();
            if (f[0] === 'name') renderDups();
            if (f[0] === 'purpose_text' && it._suggest) it._suggest();
          },
          onchange: function () { reschedule(); if (f[0] === 'name' && it._suggest) it._suggest(); }
        });
        // hear the field while checking it against the photo (label text, read in English)
        var sayNote = h('p', { class: 'speak-note' });
        var say = h('button', { type: 'button', class: 'btn small ghost speak field-speak', 'aria-label': 'Read aloud: ' + f[1],
          onclick: function () {
            var one = [input.value.trim()];
            if (!one[0]) { sayNote.textContent = 'Nothing to read: this field is empty.'; return; }
            speak(id, one, one, function () { sayNote.textContent = speakNote && speakNote.key === id ? speakNote.text : ''; });
          } }, '🔊');
        var aiSlot = f[0] === 'purpose_text' ? h('div') : null;
        var readings = conflict ? [['Reading 1', v.a], ['Reading 2', v.b]].map(function (c) {
          var b = h('button', { type: 'button', class: 'reading', onclick: function () {
            it[f[0]] = c[1] || ''; input.value = c[1] || '';
            v.resolved = true; v.edited = false;
            mark(); saveDraft(); updateCount();
            if (f[0] === 'name') renderDups();
            reschedule();
            if (it._suggest) it._suggest();
          } }, h('span', { class: 'reading-tag' }, c[0]), c[1] ? c[1] : h('em', null, 'nothing read'));
          b._val = c[1] || '';
          return b;
        }) : null;
        var wrap = h('div', { class: 'field' }, h('label', { for: id }, f[1]),
          readings ? h('div', { class: 'readings' }, readings) : null,
          h('div', { class: 'field-row' }, input, say), sayNote, warn, status, aiSlot);
        if (aiSlot) {
          // only while the purpose is blank and settled, and only for the name as it stands now
          it._suggest = function () {
            var name = str(it.name).trim();
            var open = conflict && !v.resolved;
            aiSlot.textContent = '';
            if (!name || open || needsCheck(it, 'name') || str(it.purpose_text).trim()) return;
            fetchSuggestion(name).then(function (sug) {
              aiSlot.textContent = '';
              if (sug && str(it.name).trim() === name && !str(it.purpose_text).trim()) aiSlot.appendChild(aiBox(name, sug));
            });
          };
          it._suggest();
        }
        // once "how often" is settled, offer times if the reading pointed to a schedule
        function reschedule() {
          if (f[0] !== 'frequency_text' || it.bucket !== 'drawer' || it._modelBucket !== 'scheduled' || it._note !== 'nomatch') return;
          var rows = suggestRows(it.frequency_text);
          if (!rows.length) return;
          it.bucket = 'scheduled'; it.rows = rows; it._note = null;
          saveDraft(); redraw();
        }
        function mark() {
          var open = conflict && !v.resolved;
          wrap.classList.toggle('conflict', open);
          wrap.classList.toggle('unread', !open && !f[4] && !input.value.trim());
          if (readings) readings.forEach(function (b) { b.setAttribute('aria-pressed', String(!!v.resolved && b._val === input.value)); });
          var text = '', cls = '';
          if (it.verify && it.verify.mode === 'single') text = 'Read once only: the second check was unavailable.';
          else if (conflict) { text = v.resolved ? 'Checked by you.' : 'The two readings differ. Choose one, or type what the label says.'; cls = v.resolved ? '' : ' need'; }
          else if (isDual(it) && v) { text = v.edited ? 'Changed by you.' : '✓ confirmed by two models'; cls = v.edited ? '' : ' ok'; }
          status.textContent = text; status.className = 'vstatus' + cls;
        }
        mark();
        fields.appendChild(wrap);
      });

      var vbk = vf(it, 'bucket');
      if (needsCheck(it, 'bucket')) {
        fields.appendChild(h('div', { class: 'notice' }, 'The two readings disagree on how this is taken (' +
          vbk.a + ' / ' + vbk.b + '). Choose one below.'));
      }

      // bucket
      fields.appendChild(h('div', { class: 'field' },
        h('span', { class: 'label' }, 'How is it taken?'),
        h('div', { class: 'seg seg-3' }, BUCKETS.map(function (b) {
          return h('button', { type: 'button', 'aria-pressed': String(it.bucket === b[0]),
            onclick: function () {
              it.bucket = b[0]; it._note = null;
              if (vbk && isDual(it) && !vbk.verified) vbk.resolved = true;
              if (b[0] === 'scheduled' && !it.rows.length) it.rows = suggestRows(it.frequency_text);
              saveDraft(); redraw();
            } }, b[1]);
        })),
        h('p', { class: 'help' }, BUCKETS.filter(function (b) { return b[0] === it.bucket; })[0][2])));

      if (it.bucket === 'drawer' && it._note === 'nomatch') {
        fields.appendChild(h('div', { class: 'notice' }, needsCheck(it, 'frequency_text')
          ? 'Choose the "How often" reading above first. Times are offered after that.'
          : it.frequency_text.trim()
          ? 'The app has no default times for "' + it.frequency_text.trim() + '". Not scheduled — it\'s on your pharmacist list. Choose "Fixed times" to set times yourself.'
          : 'This label doesn\'t say how often. Not scheduled — it\'s on your pharmacist list.'));
      }

      // times (scheduled only)
      if (it.bucket === 'scheduled') {
        if (!it.rows.length) it.rows.push({ t: '', ok: false, src: 'user' });
        var waiting = it.rows.some(function (r) { return !r.ok; });
        var anySuggested = it.rows.some(function (r) { return r.src === 'suggested'; });
        var rowEls = it.rows.map(function (r, i) {
          var input = h('input', { type: 'time', value: r.t, 'aria-label': 'Time ' + (i + 1), required: true,
            onchange: function () { r.t = input.value; r.ok = TIME_RE.test(r.t); r.src = 'user'; saveDraft(); redraw(); } });
          var status = r.src === 'suggested' && !r.ok
            ? h('button', { type: 'button', class: 'btn small primary', onclick: function () { r.ok = true; saveDraft(); redraw(); } }, 'Accept')
            : h('span', { class: 'time-status' + (r.ok ? ' ok' : '') }, r.ok ? (r.src === 'label' ? 'On the label' : 'Accepted') : 'Enter a time');
          return h('div', { class: 'time-row' + (r.ok ? '' : ' waiting') }, input, status,
            h('button', { type: 'button', class: 'btn small ghost', onclick: function () { it.rows.splice(i, 1); saveDraft(); redraw(); } }, 'Remove'));
        });
        fields.appendChild(h('div', { class: 'field times' + (waiting ? ' unread' : '') },
          h('span', { class: 'label' }, 'Times of day'),
          anySuggested ? h('p', { class: 'help' }, 'The label does not print clock times. These are suggestions based on "' + it.frequency_text.trim() + '". Tap Accept on each one, or change it.') : null,
          it.timing_text.trim() ? h('p', { class: 'label-says' }, 'Label says: ' + it.timing_text.trim()) : null,
          rowEls,
          h('button', { type: 'button', class: 'btn small secondary', onclick: function () { it.rows.push({ t: '', ok: false, src: 'user' }); saveDraft(); redraw(); } }, '+ Add a time'),
          h('p', { class: 'warn-text' }, 'Accept, change or remove every time before saving.')));
      }

      // compartment
      fields.appendChild(h('div', { class: 'field' },
        h('span', { class: 'label' }, 'Pill box compartment'),
        h('div', { class: 'seg seg-8' }, [null, 1, 2, 3, 4, 5, 6, 7].map(function (c) {
          return h('button', { type: 'button', 'aria-pressed': String(it.compartment === c),
            onclick: function () { it.compartment = c; saveDraft(); redraw(); } }, c === null ? 'Not in the box' : String(c));
        })),
        h('p', { class: 'help' }, it.compartment === null ? 'Not kept in the pill box.' : 'The light on compartment ' + it.compartment + ' will show when it is due.')));

      // inventory (optional): a count typed by the caregiver
      function numInput(key, id, placeholder) {
        var n = h('input', { id: id, type: 'number', inputmode: 'numeric', min: key === 'tablets_per_dose' ? '1' : '0', step: '1',
          value: it[key], placeholder: placeholder, autocomplete: 'off',
          oninput: function () { it[key] = n.value; saveDraft(); } });
        return n;
      }
      fields.appendChild(h('div', { class: 'field stock-entry' },
        h('span', { class: 'label' }, 'How many do you have at home? (optional)'),
        h('p', { class: 'dose-src stock-src' }, 'entered by you, not from the label'),
        h('label', { for: 'sr' + it._key }, 'Tablets/capsules you have now'),
        numInput('tablets_remaining', 'sr' + it._key, 'Leave blank if you do not want to count'),
        h('label', { for: 'sp' + it._key }, 'How many per dose'),
        numInput('tablets_per_dose', 'sp' + it._key, '1'),
        h('p', { class: 'help' }, 'Left blank, this medicine is simply not counted.')));

      el.appendChild(h('div', { class: 'card-head' },
        h('h2', null, 'Medicine ' + idx + ' of ' + draft.length,
          isDual(it) ? h('span', { class: 'vstatus card-count' }, vcountText(vstats([it]))) : null),
        h('button', { type: 'button', class: 'btn small danger', onclick: function () {
          draft.splice(draft.indexOf(it), 1); saveDraft();
          if (!draft.length) viewConfirm(); else { renderList(); label(); }
          // (renderList also refreshes the same-name check)
        } }, 'Remove')));
      el.appendChild(h('div', { class: 'card-body' }, photo, fields));
      el.dataset.key = it._key;
      return el;
    }

    function renderList() { list.textContent = ''; draft.forEach(function (it) { list.appendChild(card(it)); }); renderDups(); updateCount(); }

    // ---- "7 of 9 fields confirmed, 2 need your check" ----
    var countBox = h('div', { class: 'vcount', hidden: true });
    function updateCount() {
      var s = vstats(draft);
      countBox.hidden = !s.total && !s.single;
      countBox.className = 'vcount' + (s.need || s.single ? ' need' : '');
      countBox.textContent = (s.total ? vcountText(s) + '.' : '') +
        (s.single ? ' ' + s.single + (s.single === 1 ? ' medicine was' : ' medicines were') + ' read once only, because the second check was unavailable: check every field.' : '');
      Array.prototype.forEach.call(list.querySelectorAll('.med-card'), function (el) {
        var it = draft.filter(function (d) { return String(d._key) === el.dataset.key; })[0];
        var c = el.querySelector('.card-count');
        if (it && c) c.textContent = vcountText(vstats([it]));
      });
    }

    // ---- same-name observation: against the other items here and the medicines already saved ----
    var savedMeds = [], alsoCheck = {}; // alsoCheck: saved ids to tick when this screen is saved
    var dupBox = h('div');
    api('GET', '/api/meds').then(function (d) { savedMeds = (d && d.items) || []; renderDups(); }).catch(function () { /* check runs on the server too */ });

    function dupPairs() {
      var editing = {};
      draft.forEach(function (it) { if (it.id !== undefined) editing[it.id] = true; });
      var things = draft.map(function (it) { return { it: it, name: it.name.trim() || '(no name)', tok: nameTokens(it.name) }; })
        .concat(savedMeds.filter(function (m) { return !editing[m.id]; }).map(function (m) {
          return { med: m, name: (m.name || '(no name)') + ' (already saved)', tok: nameTokens(m.name) };
        }));
      var pairs = [];
      for (var i = 0; i < things.length; i++) for (var j = i + 1; j < things.length; j++) {
        if (!things[i].it && !things[j].it) continue; // two saved medicines: shown on the Today screen
        if (tokensOverlap(things[i].tok, things[j].tok)) pairs.push([things[i], things[j]]);
      }
      return pairs;
    }
    function sideChecked(x) { return x.it ? !!x.it.dup_checked : (!!x.med.dup_checked || !!alsoCheck[x.med.id]); }
    function uncheckedPairs() { return dupPairs().filter(function (p) { return !(sideChecked(p[0]) && sideChecked(p[1])); }); }
    function renderDups() {
      dupBox.textContent = '';
      dupPairs().forEach(function (p) {
        var checked = sideChecked(p[0]) && sideChecked(p[1]);
        var box = h('input', { type: 'checkbox', onchange: function () {
          p.forEach(function (x) {
            if (x.it) x.it.dup_checked = box.checked;
            else if (box.checked) alsoCheck[x.med.id] = true;
            else delete alsoCheck[x.med.id];
          });
          saveDraft(); renderDups();
        } });
        box.checked = checked;
        dupBox.appendChild(h('div', { class: 'dup', role: 'alert' },
          h('p', null, 'Two items here name the same medicine: ' + p[0].name + ' and ' + p[1].name + '.' + DUP_TEXT),
          h('label', null, box, 'I\'ve checked this'),
          checked ? null : h('p', { class: 'help' }, 'Neither one is scheduled until this is ticked.')));
      });
    }

    function save() {
      var errs = [], firstBad = null;
      draft.forEach(function (it, i) {
        var bad = false, n = 'Medicine ' + (i + 1);
        var open = VERIFY_FIELDS.filter(function (f) { return needsCheck(it, f); });
        if (open.length) {
          var labels = open.map(function (f) {
            if (f === 'bucket') return 'How is it taken?';
            return TEXT_FIELDS.filter(function (t) { return t[0] === f; })[0][1].split(',')[0].split(' (')[0];
          });
          errs.push(n + ': the two readings differ. Choose for: ' + labels.join('; ') + '.'); bad = true;
        }
        else if (!it.name.trim()) { errs.push(n + ': type the name from the label.'); bad = true; }
        if (it.bucket === 'scheduled' && it.rows.some(function (r) { return !r.ok; })) { errs.push(n + ': accept, change or remove every time that is still waiting.'); bad = true; }
        else if (it.bucket === 'scheduled' && !cleanTimes(it).length) { errs.push(n + ': enter at least one time, or choose "As needed" or "Drawer".'); bad = true; }
        if (bad && firstBad === null) firstBad = it._key;
      });
      problems.textContent = '';
      if (errs.length) {
        problems.hidden = false;
        add(problems, [h('strong', null, 'Please fix these first:'), h('ul', null, errs.map(function (e) { return h('li', null, e); }))]);
        var target = list.querySelector('[data-key="' + firstBad + '"]');
        if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
        return;
      }
      problems.hidden = true;
      saveBtn.disabled = true; saveBtn.textContent = 'Saving…';
      var held = uncheckedPairs().length > 0;
      var tick = Object.keys(alsoCheck).map(Number);
      api('POST', '/api/meds', { items: draft.map(toPayload) }).then(function (res) {
        if (!res || res.ok !== true) throw new Error('The server did not confirm the save.');
        return tick.length ? api('POST', '/api/meds/checked', { ids: tick }) : null;
      }).then(function () {
        draft = []; saveDraft();
        flash = held ? 'Saved. Two items name the same medicine, so they are not scheduled yet. See below.'
                     : 'Saved.';
        go('today');
      }).catch(function (err) {
        saveBtn.disabled = false; label();
        problems.hidden = false;
        add(problems, [h('strong', null, 'Not saved. '), err.message]);
      });
    }

    renderList(); label();
    show(
      h('h1', null, 'Check against the label'),
      h('p', { class: 'lead' }, 'The app has copied what it could read. Compare every box with the photo and correct anything that is wrong. Highlighted boxes could not be read.'),
      countBox,
      dupBox,
      list,
      h('div', { class: 'save-bar' }, problems, saveBtn,
        h('a', { class: 'btn secondary', href: '#add' }, 'Add another photo'))
    );
  }

  // =====================================================================
  // VIEW 3: today
  // =====================================================================
  var pollTimer = null, schedule = null, scheduleErr = null, lastOk = null, flash = null;
  var fireState = {}; // med_id -> {busy, msg, err}

  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function clock(iso) {
    var d = new Date(iso);
    if (isNaN(d)) return str(iso).slice(11, 16) || '--:--';
    return pad(d.getHours()) + ':' + pad(d.getMinutes());
  }
  function doseState(d) {
    if (d.taken_at) return 'taken';
    if (d.escalated) return 'missed';
    var due = new Date(d.due_at);
    return !isNaN(due) && due.getTime() <= Date.now() ? 'due' : 'upcoming';
  }
  var STATE_LABEL = { taken: 'Taken', missed: 'Missed', due: 'Due now', upcoming: 'Later today' };

  function loadSchedule() {
    return api('GET', '/api/schedule?day=today').then(function (data) {
      if (!data || typeof data !== 'object') throw new Error('Unexpected answer from the server.');
      schedule = { scheduled: data.scheduled || [], asneeded: data.asneeded || [], drawer: data.drawer || [], duplicates: data.duplicates || [], summary: data.summary || null, send_failures: data.send_failures || [] };
      scheduleErr = null; lastOk = new Date();
    }).catch(function (err) { scheduleErr = err.message; })
      .then(function () { if (route() === 'today') renderToday(); });
  }

  function compBadge(c) {
    return c ? h('span', { class: 'badge comp' }, 'Compartment ' + c) : h('span', { class: 'badge nocomp' }, 'Not in box');
  }
  function medLine(m) {
    return [tx(m, 'dose_text'), tx(m, 'timing_text')].filter(Boolean).join(' · ');
  }

  function fire(med) {
    var st = fireState[med.id] = { busy: true };
    renderToday();
    api('POST', '/api/demo/fire', { med_id: med.id }).then(function (res) {
      if (!res || res.ok !== true) throw new Error('The server did not confirm.');
      st.busy = false;
      st.msg = 'Reminder fired at ' + clock(new Date().toISOString()) + '. Sending the Telegram message (a red banner appears at the top if it cannot be sent)' +
        (med.compartment ? '; compartment ' + med.compartment + ' lights up within 10 seconds.' : '. This medicine has no compartment, so the box stays dark.');
      return loadSchedule();
    }).catch(function (err) { st.busy = false; st.err = err.message; renderToday(); });
  }

  function deleteMed(m) {
    var name = m.name || 'this medicine';
    if (!window.confirm('Delete "' + name + '"?\n\nIt is removed from the list and its reminders stop.')) return;
    api('DELETE', '/api/meds/' + m.id).then(function () {
      draft = draft.filter(function (it) { return it.id !== m.id; }); saveDraft();
      flash = 'Deleted: ' + name;
      setTimeout(function () { flash = null; }, 8000);
      return loadSchedule();
    }).catch(function (err) { window.alert('Not deleted. ' + err.message); });
  }
  // reopen a saved medicine on the confirm screen; saving it again updates it in place
  function editMed(m) {
    draft = draft.filter(function (it) { return it.id !== m.id; });
    draft.push(normalise(m)); saveDraft();
    go('confirm');
  }
  function medActions(m) {
    var sp = medSpeech(m);
    return h('div', { class: 'med-actions' },
      speakBtn('m' + m.id, sp.parts, sp.en, renderToday),
      h('button', { type: 'button', class: 'btn small secondary', onclick: function () { editMed(m); } }, 'Edit'),
      h('button', { type: 'button', class: 'btn small secondary', onclick: function () { restocked(m); } }, 'Restocked'),
      h('button', { type: 'button', class: 'btn small danger', onclick: function () { deleteMed(m); } }, 'Delete'));
  }
  function purposeText(m) {
    var p = str(m.purpose_text).trim().replace(/[.\s]+$/, '').toLowerCase();
    if (!p) return '';
    return '(' + (/^for\b/.test(p) ? p : 'for ' + p) + ')';
  }

  // ---------- language: cached translations from the server, never translated here ----------
  var LANG = 'en';
  try { LANG = localStorage.getItem('medbox_lang') || 'en'; } catch (e) { /* ignore */ }
  var LANG_NAMES = { en: 'English', zh: 'Mandarin', ms: 'Malay', ta: 'Tamil', tl: 'Tagalog', id: 'Bahasa Indonesia', my: 'Burmese', bn: 'Bengali' };
  if (!LANG_NAMES[LANG]) LANG = 'en';
  function trOf(m) { return (LANG !== 'en' && m.translations && m.translations[LANG]) || null; }

  // ---------- read aloud: browser speech only, no API call ----------
  var SPEECH_LANG = { en: 'en-GB', zh: 'zh-CN', ms: 'ms-MY', ta: 'ta-IN', tl: 'fil-PH', id: 'id-ID', my: 'my-MM', bn: 'bn-IN' };
  var speakNote = null, speakingKey = null; // speakNote: {key, text} shown under the button that was tapped
  try { if (window.speechSynthesis) window.speechSynthesis.getVoices(); } catch (e) { /* voices load lazily */ }
  function voicesNow() { try { return window.speechSynthesis.getVoices() || []; } catch (e) { return []; } }
  function findVoice(code) {
    var pre = code === 'tl' ? ['fil', 'tl'] : [code];
    var vs = voicesNow();
    for (var i = 0; i < vs.length; i++) {
      var l = String(vs[i].lang || '').toLowerCase().replace('_', '-');
      for (var j = 0; j < pre.length; j++) if (l === pre[j] || l.indexOf(pre[j] + '-') === 0) return vs[i];
    }
    return null;
  }
  // parts: text in the selected language. enParts: the English label text, used when
  // this device has no voice for the selected language.
  function speak(key, parts, enParts, refresh) {
    try {
      var synth = window.speechSynthesis;
      if (!synth || typeof window.SpeechSynthesisUtterance === 'undefined') {
        speakNote = { key: key, text: 'This browser cannot read aloud.' };
        if (refresh) refresh();
        return;
      }
      var wasThis = speakingKey === key && (synth.speaking || synth.pending);
      synth.cancel();
      speakingKey = null; speakNote = null;
      if (wasThis) { if (refresh) refresh(); return; } // second tap stops it
      var lang = parts === enParts ? 'en' : LANG, voice = findVoice(lang), texts = parts;
      if (lang !== 'en' && !voice && voicesNow().length) { // voices are loaded and none fits
        lang = 'en'; voice = findVoice('en'); texts = enParts;
        speakNote = { key: key, text: 'No ' + LANG_NAMES[LANG] + ' voice on this device. Reading the label in English.' };
      }
      texts.filter(Boolean).forEach(function (t) {
        var u = new window.SpeechSynthesisUtterance(t);
        u.lang = SPEECH_LANG[lang]; if (voice) u.voice = voice;
        u.rate = 0.9;
        synth.speak(u);
      });
      speakingKey = key;
    } catch (e) {
      speakNote = { key: key, text: 'Reading aloud did not work on this device.' };
    }
    if (refresh) refresh();
  }
  function speakBtn(key, parts, enParts, refresh) {
    return [
      h('button', { type: 'button', class: 'btn small ghost speak', 'aria-label': 'Read aloud',
        onclick: function () { speak(key, parts, enParts, refresh); } }, '🔊 Read aloud'),
      speakNote && speakNote.key === key ? h('p', { class: 'speak-note' }, speakNote.text) : null
    ];
  }
  // name, then purpose, then dose, then timing, then cautions. Label text only:
  // the AI suggestion is never read.
  function medSpeech(m) {
    var en = [m.name, m.purpose_text, m.dose_text, m.timing_text, m.cautions];
    var t = trOf(m);
    if (!t) return { parts: en, en: en };
    var name = (t.name || m.name || '').replace(' (' + m.name + ')', ''); // do not read the bracketed original
    return { parts: [name, t.purpose_text || m.purpose_text, t.dose_text || m.dose_text, t.timing_text || m.timing_text, t.cautions || m.cautions], en: en };
  }
  // ---------- AI suggestion: never label text, always in its own warned box ----------
  var suggestCache = {}; // name -> promise of the suggestion ('' = none)
  function fetchSuggestion(name) {
    if (!suggestCache[name]) {
      suggestCache[name] = api('POST', '/api/purpose_suggestion', { name: name }, 30000)
        .then(function (res) { return (res && res.suggestion) || ''; })
        .catch(function () { delete suggestCache[name]; return ''; });
    }
    return suggestCache[name];
  }
  function aiBox(name, suggestion) {
    var q = 'What is ' + name + ' for? The label does not say.';
    var add = h('button', { type: 'button', class: 'btn small secondary', onclick: function () {
      add.disabled = true;
      api('POST', '/api/questions', { question: q, kind: 'not_on_label' })
        .then(function () { add.replaceWith(h('p', { class: 'added' }, 'Added to your pharmacist list. It will be on the printout.')); })
        .catch(function (err) { add.disabled = false; window.alert('Not added. ' + err.message); });
    } }, 'Add this question to the pharmacist list');
    return h('div', { class: 'ai-box' },
      h('div', { class: 'ai-box-tag' }, '⚠ NOT FROM THE LABEL — AI suggestion'),
      h('p', { class: 'ai-box-text' }, name + ' is commonly used for ' + suggestion + '.'),
      h('p', null, 'This is general information from an AI model, not from your label and not about this patient. Confirm with your pharmacist before giving this medicine.'),
      add);
  }
  function savedAiBox(m) {
    return m.ai_suggested_purpose && !str(m.purpose_text).trim() ? aiBox(str(m.name).trim(), m.ai_suggested_purpose) : null;
  }
  function tx(m, f) { var t = trOf(m); return (t && t[f]) || m[f] || ''; }
  function purposeShown(m) {
    var t = trOf(m);
    if (t && t.purpose_text) return '(' + t.purpose_text.trim().replace(/[.\s]+$/, '') + ')';
    return purposeText(m);
  }
  function nameLine(m) {
    return [h('div', { class: 'dose-name' }, tx(m, 'name') || '(no name)',
      purposeShown(m) ? h('span', { class: 'purpose' }, ' ' + purposeShown(m)) : null),
      // where it came from: the clinic or pharmacy printed on the label
      h('div', { class: 'clinic' }, str(m.source_clinic).trim() || 'Provider not on the label')];
  }
  // The label is the source of truth: the original English always sits under a translation.
  function asPrinted(m) {
    if (LANG === 'en') return null;
    if (!trOf(m)) return h('div', { class: 'as-printed' }, 'Translation is being prepared. Showing the label text as printed.');
    var line = [m.dose_text, m.timing_text].filter(Boolean).join(' · ');
    return h('div', { class: 'as-printed' },
      h('span', { class: 'as-printed-tag' }, 'as printed on the label'),
      h('div', null, (m.name || '(no name)') + (purposeText(m) ? ' ' + purposeText(m) : '')),
      line ? h('div', null, line) : null,
      m.cautions ? h('div', null, m.cautions) : null);
  }
  function markChecked(ids) {
    return api('POST', '/api/meds/checked', { ids: ids }).then(loadSchedule)
      .catch(function (err) { window.alert('Not saved. ' + err.message); return loadSchedule(); });
  }
  var openSlots = {}; // finished past slots the caregiver tapped open again, by time
  function tick(doseIds) {
    return Promise.all(doseIds.map(function (id) { return api('POST', '/api/doses/' + id + '/taken', { source: 'app' }); }))
      .then(loadSchedule)
      .catch(function (err) { window.alert('Not saved. ' + err.message); return loadSchedule(); });
  }
  var DUP_TEXT = ' We can\'t tell whether that\'s intended. Both are on your pharmacist list.';

  function renderToday() {
    var now = new Date();
    var head = h('div', { class: 'day-head' },
      h('h1', null, 'Today'),
      h('p', { class: 'date' }, now.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })));
    var live = h('p', { class: 'live' + (scheduleErr ? ' off' : '') },
      h('span', { class: 'dot' }),
      scheduleErr ? 'Not connected. Retrying every 10 seconds.' : (lastOk ? 'Live. Updated ' + pad(lastOk.getHours()) + ':' + pad(lastOk.getMinutes()) + ':' + pad(lastOk.getSeconds()) : 'Loading…'));
    var banner = flash ? h('div', { class: 'notice ok' }, flash) : null;

    if (!schedule) {
      show(head, live, banner,
        scheduleErr ? h('div', { class: 'error', role: 'alert' }, h('strong', null, 'Could not load today\'s schedule. '), scheduleErr)
                    : h('div', { class: 'loading' }, h('div', { class: 'spinner' })));
      return;
    }
    var s = schedule;
    var total = s.scheduled.length + s.asneeded.length + s.drawer.length;
    if (!total) {
      show(head, live, banner,
        h('div', { class: 'empty' },
          h('p', { class: 'lead' }, 'No medicines have been added yet.'),
          h('a', { class: 'btn primary big', href: '#add' }, 'Add the first medicine')));
      return;
    }

    // flatten doses
    var rows = [];
    s.scheduled.forEach(function (m) { (m.doses || []).forEach(function (d) { rows.push({ med: m, dose: d }); }); });
    rows.sort(function (a, b) { return str(a.dose.due_at) < str(b.dose.due_at) ? -1 : str(a.dose.due_at) > str(b.dose.due_at) ? 1 : 0; });
    var counts = { taken: 0, missed: 0, due: 0, upcoming: 0 };
    rows.forEach(function (r) { r.state = doseState(r.dose); counts[r.state]++; });

    // one card per time slot; every medicine due at that time sits inside it
    var nowMs = Date.now(), slots = [], byTime = {}, nextSlot = null;
    rows.forEach(function (r) {
      var t = clock(r.dose.due_at);
      if (!byTime[t]) slots.push(byTime[t] = { time: t, rows: [], at: new Date(r.dose.due_at).getTime() });
      byTime[t].rows.push(r);
    });
    slots.forEach(function (sl) {
      sl.left = sl.rows.filter(function (r) { return r.state !== 'taken'; });
      sl.past = !(sl.at > nowMs);
      if (!nextSlot && !sl.past && sl.left.length) nextSlot = sl; // what the caregiver looks for first
    });
    function userTime(r) {
      return r.med.times_source === 'user' && (r.med.times || []).indexOf(clock(r.dose.due_at)) >= 0;
    }
    var USER_TIME = 'time set by you, not on the label';

    function slotCard(sl) {
      var ids = {};
      sl.rows.forEach(function (r) { ids[r.med.id] = true; });
      var n = Object.keys(ids).length, label = n + (n === 1 ? ' medicine' : ' medicines');
      var allTaken = !sl.left.length;
      if (sl.past && allTaken && !openSlots[sl.time]) {
        return h('li', { class: 'slot done' },
          h('button', { type: 'button', class: 'slot-line', 'aria-expanded': 'false',
            onclick: function () { openSlots[sl.time] = true; renderToday(); } }, sl.time + ' · ' + label + ' · all taken'));
      }
      var users = sl.rows.filter(userTime).length;
      var allUser = users === sl.rows.length, mixed = users > 0 && !allUser;
      var c0 = sl.rows[0].med.compartment || null;
      var sameComp = sl.rows.every(function (r) { return (r.med.compartment || null) === c0; });
      var key = 's' + sl.time, parts = [], en = [];
      sl.rows.forEach(function (r) { var sp = medSpeech(r.med); parts = parts.concat(sp.parts); en = en.concat(sp.en); });
      if (LANG === 'en') parts = en;

      function medRow(r) {
        var d = r.dose, m = r.med, detail, sp = medSpeech(m);
        if (r.state === 'taken') detail = 'Taken at ' + clock(d.taken_at) + (d.source === 'device' ? ', pill box opened' : d.source === 'telegram' ? ', confirmed on Telegram' : d.source === 'app' ? ', ticked here' : '');
        else if (r.state === 'missed') detail = 'Not taken yet. A second reminder has been sent.';
        else if (r.state === 'due') detail = 'Due now. Waiting for the pill box to be opened.';
        var where = [sameComp ? null : (m.compartment ? 'Compartment ' + m.compartment : 'Not in the box'),
          str(m.source_clinic).trim() || 'Provider not on the label'].filter(Boolean).join(' · ');
        return h('li', { class: 'slot-med ' + r.state },
          h('div', { class: 'dose-name' }, tx(m, 'name') || '(no name)'),
          medLine(m) ? h('div', { class: 'dose-sub' }, medLine(m)) : null,
          h('div', { class: 'clinic' }, where),
          purposeShown(m) ? h('div', { class: 'purpose' }, purposeShown(m)) : null,
          mixed && userTime(r) ? h('div', { class: 'slot-note' }, USER_TIME) : null,
          m.cautions ? h('div', { class: 'dose-caution' }, tx(m, 'cautions')) : null,
          asPrinted(m),
          savedAiBox(m),
          stockLine(m),
          detail ? h('div', { class: 'dose-detail' }, detail) : null,
          h('div', { class: 'med-actions' }, speakBtn('d' + d.id, sp.parts, sp.en, renderToday),
            r.state === 'taken' ? null : h('button', { type: 'button', class: 'btn small secondary tick',
              'aria-label': 'Mark ' + (m.name || 'this medicine') + ' as taken',
              onclick: function () { this.disabled = true; tick([d.id]); } }, '✓ Taken')));
      }

      return h('li', { class: 'slot' + (allTaken ? ' done' : sl.past ? ' late' : '') + (sl === nextSlot ? ' next' : '') },
        h('div', { class: 'slot-head' },
          h('div', { class: 'slot-top' },
            h('span', { class: 'slot-time' }, sl.time),
            h('span', { class: 'slot-count' }, label),
            sl === nextSlot ? h('span', { class: 'badge next' }, 'Next') : null,
            allTaken ? h('span', { class: 'badge alltaken' }, 'All taken')
              : h('button', { type: 'button', class: 'btn small primary', onclick: function () {
                  if (!window.confirm('Mark ' + sl.left.length + ' as taken for ' + sl.time + '? This cannot be undone here.')) return;
                  this.disabled = true;
                  tick(sl.left.map(function (r) { return r.dose.id; }));
                } }, 'Taken all')),
          allUser ? h('div', { class: 'slot-note' }, USER_TIME) : null,
          sameComp ? h('div', { class: 'slot-note comp' }, c0 ? 'Compartment ' + c0 : 'Not in the box') : null,
          h('div', { class: 'med-actions' },
            h('button', { type: 'button', class: 'btn small ghost speak',
              onclick: function () { speak(key, parts, en, renderToday); } }, '🔊 Read the whole slot aloud'),
            sl.past && allTaken ? h('button', { type: 'button', class: 'btn small ghost', 'aria-expanded': 'true',
              onclick: function () { delete openSlots[sl.time]; renderToday(); } }, 'Hide') : null,
            speakNote && speakNote.key === key ? h('p', { class: 'speak-note' }, speakNote.text) : null)),
        h('ol', { class: 'slot-meds' }, sl.rows.map(medRow)));
    }
    var doseList = rows.length ? h('ol', { class: 'slots' }, slots.map(slotCard))
      : h('p', { class: 'muted' }, 'No doses are scheduled for today.');

    function plainList(meds, emptyText, showTimes) {
      if (!meds.length) return h('p', { class: 'muted' }, emptyText);
      return h('ul', { class: 'plain' }, meds.map(function (m) {
        var parts = [tx(m, 'dose_text'), m.frequency_text, tx(m, 'timing_text')].filter(Boolean);
        return h('li', { class: 'card flat' },
          nameLine(m),
          parts.length ? h('div', { class: 'dose-sub' }, parts.join(' · ')) : null,
          showTimes && (m.times || []).length ? h('div', { class: 'dose-sub' }, 'Reminders at ' + m.times.join(', ') +
            (m.times_source === 'user' ? ' (set by you, not on the label)' : ' (from the label)')) : null,
          m.cautions ? h('div', { class: 'dose-caution' }, tx(m, 'cautions')) : null,
          asPrinted(m),
          savedAiBox(m),
          stockLine(m),
          m.held ? h('div', { class: 'dose-detail' }, 'Not scheduled until "I\'ve checked this" is ticked above.') : null,
          m.compartment ? h('div', { class: 'dose-tags' }, compBadge(m.compartment)) : null,
          medActions(m));
      }));
    }

    var dupBoxes = (s.duplicates || []).map(function (p) {
      var names = (p.a.name || '(no name)') + ' and ' + (p.b.name || '(no name)');
      if (p.checked) return h('div', { class: 'dup checked' }, 'You ticked "I\'ve checked this" for two items that name the same medicine: ' + names + '.');
      var box = h('input', { type: 'checkbox', onchange: function () { box.disabled = true; markChecked([p.a.id, p.b.id]); } });
      return h('div', { class: 'dup', role: 'alert' },
        h('p', null, 'Two items here name the same medicine: ' + names + '.' + DUP_TEXT),
        h('label', null, box, 'I\'ve checked this'));
    });

    var demo = s.scheduled.length ? h('section', { class: 'demo' },
      h('h2', null, h('span', { class: 'demo-tag' }, 'Demo control'), ' Fire a reminder now'),
      h('p', { class: 'help' }, 'For demonstrations only. Sends the Telegram reminder and lights the pill box immediately instead of waiting for the scheduled time.'),
      s.scheduled.map(function (m) {
        var st = fireState[m.id] || {};
        return h('div', { class: 'demo-row' },
          h('button', { type: 'button', class: 'btn demo-btn', disabled: !!st.busy, onclick: function () { fire(m); } },
            st.busy ? 'Firing…' : 'Fire reminder now: ' + (m.name || 'medicine ' + m.id)),
          st.msg ? h('p', { class: 'demo-msg' }, st.msg) : null,
          st.err ? h('p', { class: 'demo-msg err' }, 'Did not fire: ' + st.err) : null);
      })) : null;

    var summary = rows.length ? h('p', { class: 'summary' },
      counts.taken + ' of ' + rows.length + ' taken' +
      (counts.due ? ' · ' + counts.due + ' due now' : '') +
      (counts.missed ? ' · ' + counts.missed + ' missed' : '')) : null;

    var sm = s.summary;
    function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }
    var strip = sm ? h('a', { class: 'strip', href: '/verification' },
      h('span', null, plural(sm.medicines, 'medicine', 'medicines')),
      h('span', null, plural(sm.providers, 'provider', 'providers')),
      h('span', { class: sm.flagged ? 'hot' : '' }, sm.flagged + ' flagged'),
      h('span', null, plural(sm.human_fields, 'field', 'fields') + ' needed your check'),
      sm.running_low ? h('span', { class: 'hot' }, sm.running_low + ' running low') : null) : null;

    var sendFail = s.send_failures.length ? h('div', { class: 'error send-fail', role: 'alert' },
      h('strong', null, 'Reminder could not be sent — check the network.'),
      h('ul', null, s.send_failures.map(function (f) {
        return h('li', null, (f.name || 'Medicine') + ', due ' + clock(f.due_at) + ': ' + (f.error || 'unknown error'));
      }))) : null;

    show(head, live, sendFail, strip, banner,
      scheduleErr ? h('div', { class: 'error', role: 'alert' }, 'Showing the last schedule received. ', scheduleErr) : null,
      dupBoxes,
      h('section', null, h('h2', null, 'Scheduled'), summary, doseList,
        s.scheduled.length ? h('details', { class: 'manage', open: true },
          h('summary', null, 'Medicines on the schedule (' + s.scheduled.length + ')'),
          plainList(s.scheduled, 'None.', true)) : null),
      h('section', null, h('h2', null, 'As needed'), h('p', { class: 'help' }, 'Taken only when needed. No reminders.'),
        plainList(s.asneeded, 'None.')),
      h('section', null, h('h2', null, 'In the drawer'), h('p', { class: 'help' }, 'Kept aside with no schedule. On your pharmacist list.'),
        plainList(s.drawer, 'None.')),
      h('div', { class: 'stack actions' },
        h('a', { class: 'btn secondary', href: '/api/printout', target: '_blank', rel: 'noopener' }, 'Print the list for the pharmacist'),
        h('a', { class: 'btn secondary', href: '#add' }, 'Add a medicine')),
      demo);
  }

  function viewToday() {
    renderToday();
    loadSchedule().then(function () { flash = null; });
    pollTimer = setInterval(function () { if (!document.hidden) loadSchedule(); }, 10000);
  }
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && route() === 'today') loadSchedule();
  });

  // =====================================================================
  // VIEW 4: ask (answers are label text chosen by the server, never free text)
  // =====================================================================
  var chat = []; // {who: 'you'|'app', text, kind, quotes, question, busy, err, added}

  function viewAsk() {
    var input = h('input', { type: 'text', id: 'ask-input', placeholder: 'What does the label say about…', autocomplete: 'off', maxlength: '300' });
    var form = h('form', { class: 'ask-form', onsubmit: function (e) {
      e.preventDefault();
      var q = input.value.trim();
      if (!q) return;
      chat.push({ who: 'you', text: q });
      var reply = { who: 'app', busy: true, question: q };
      chat.push(reply);
      input.value = '';
      draw();
      api('POST', '/api/ask', { question: q }, 60000).then(function (res) {
        reply.busy = false; reply.kind = res.kind; reply.text = res.text; reply.quotes = res.quotes || [];
        reply.matches = res.matches || [];
      }).catch(function (err) { reply.busy = false; reply.err = err.message; })
        .then(function () { if (route() === 'ask') draw(); });
    } }, input, h('button', { type: 'submit', class: 'btn primary small' }, 'Ask'));
    var log = h('div', { class: 'chat', 'aria-live': 'polite' });

    function bubble(msg) {
      if (msg.who === 'you') return h('div', { class: 'msg you' }, msg.text);
      if (msg.busy) return h('div', { class: 'msg app' }, 'Looking at your labels…');
      if (msg.err) return h('div', { class: 'msg app err' }, 'No answer just now. ', msg.err);
      var key = 'a' + chat.indexOf(msg);
      if (msg.kind === 'answer') {
        var said = [], saidEn = [];
        msg.quotes.forEach(function (q) {
          var tq = LANG !== 'en' && q.translations && q.translations[LANG];
          said.push(q.name, tq || q.text); saidEn.push(q.name, q.text);
        });
        return h('div', { class: 'msg app' }, h('div', { class: 'med-actions first' }, speakBtn(key, said, saidEn, draw)), msg.quotes.map(function (q) {
          var t = LANG !== 'en' && q.translations && q.translations[LANG];
          return h('div', { class: 'quote' },
            h('div', { class: 'quote-from' }, q.name + ' — ' + q.label),
            t ? h('div', { class: 'quote-text' }, t) : null,
            t ? h('div', { class: 'as-printed' }, h('span', { class: 'as-printed-tag' }, 'as printed on the label'), h('div', null, q.text))
              : h('div', { class: 'quote-text' }, '“' + q.text + '”'),
            t ? null : h('div', { class: 'as-printed' }, 'as printed on the label'));
        }));
      }
      var add = msg.added
        ? h('p', { class: 'added' }, 'Added to your pharmacist list. It will be on the printout.')
        : h('button', { type: 'button', class: 'btn small secondary', onclick: function () {
            api('POST', '/api/questions', { question: msg.question, kind: msg.kind }).then(function () { msg.added = true; draw(); })
              .catch(function (err) { window.alert('Not added. ' + err.message); });
          } }, msg.kind === 'not_on_label' ? 'Add this to your pharmacist list' : 'Add to pharmacist list');
      if (msg.kind === 'pharmacist' || msg.kind === 'symptom') {
        // label text first (symptom questions only), then the fixed server text, then the route to a human
        var lines = (msg.matches || []).map(function (m) { return m.text; });
        var all = lines.concat([msg.text]);
        return h('div', { class: 'msg app decline' },
          lines.map(function (t) { return h('div', { class: 'drawer-line' }, t); }),
          h('p', null, msg.text),
          h('div', { class: 'ask-buttons' },
            h('a', { class: 'btn small secondary', href: 'https://www.google.com/maps/search/?api=1&query=pharmacy+near+me', target: '_blank', rel: 'noopener' }, 'Find a pharmacy now'),
            h('a', { class: 'btn small secondary', href: 'https://www.google.com/maps/search/?api=1&query=clinic+near+me', target: '_blank', rel: 'noopener' }, 'Find a clinic now'),
            add,
            h('a', { class: 'btn small secondary', href: '/emergency.html', target: '_blank', rel: 'noopener' }, 'When is this an emergency?')),
          h('div', { class: 'med-actions' }, speakBtn(key, all, all, draw)));
      }
      var fixed = [msg.text]; // the fixed replies are English, so they are read in English
      return h('div', { class: 'msg app decline' }, h('p', null, msg.text), add,
        h('div', { class: 'med-actions' }, speakBtn(key, fixed, fixed, draw)));
    }
    function draw() {
      log.textContent = '';
      chat.forEach(function (m) { log.appendChild(bubble(m)); });
      if (log.lastChild) log.lastChild.scrollIntoView({ block: 'nearest' });
    }

    show(
      h('h1', null, 'Ask about your labels'),
      h('p', { class: 'lead' }, 'Answers are word-for-word quotes from the labels you saved. Anything else goes on your pharmacist list.'),
      log, form,
      h('a', { class: 'btn secondary actions', href: '/api/printout', target: '_blank', rel: 'noopener' }, 'Print the list for the pharmacist'),
      h('p', { class: 'ask-footer' }, 'This app reads labels. It does not give medical advice.'));
    draw();
  }

  // ---------- connection indicator: green = Telegram reachable, red = not (reason on hover / tap) ----------
  var netDot = document.getElementById('net');
  function setNet(ok, text) {
    netDot.className = 'net ' + (ok ? 'ok' : 'bad');
    netDot.title = text;
    netDot.setAttribute('aria-label', text);
  }
  function checkNet() {
    api('GET', '/api/status').then(function (d) {
      var t = (d && d.telegram) || {};
      if (t.ok) setNet(true, 'Telegram reachable' + (t.bot ? ' (@' + t.bot + ')' : '') + '. Checked ' + str(t.checked_at).slice(11, 19));
      else setNet(false, 'Telegram NOT reachable: ' + (t.error || 'unknown error') + (t.checked_at ? '. Checked ' + str(t.checked_at).slice(11, 19) : ''));
    }).catch(function (err) { setNet(false, 'Server not reachable: ' + err.message); });
  }
  netDot.addEventListener('click', function () { window.alert(netDot.title); }); // phones have no hover
  setInterval(checkNet, 15000);

  // ---------- language picker ----------
  var langSel = document.getElementById('lang');
  langSel.value = LANG;
  function pushLang() { return api('POST', '/api/settings', { lang: LANG }).catch(function () { /* Telegram keeps the last language */ }); }
  langSel.addEventListener('change', function () {
    LANG = langSel.value;
    try { localStorage.setItem('medbox_lang', LANG); } catch (e) { /* ignore */ }
    pushLang();
    render();
  });

  // ---------- router ----------
  function route() {
    var r = location.hash.replace('#', '');
    return ['today', 'add', 'confirm', 'ask'].indexOf(r) >= 0 ? r : 'today';
  }
  function go(r) { if (route() === r && location.hash) render(); else location.hash = r; }
  function render() {
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    var r = route();
    Array.prototype.forEach.call(document.querySelectorAll('#tabs a[data-route]'), function (a) {
      a.classList.toggle('active', a.dataset.route === r);
    });
    window.scrollTo(0, 0);
    if (r === 'add') viewAdd(); else if (r === 'confirm') viewConfirm(); else if (r === 'ask') viewAsk(); else viewToday();
  }
  window.addEventListener('hashchange', render);

  function start() { saveDraft(); pushLang(); checkNet(); render(); }
  if (MOCK) {
    // Offline preview only: index.html?mock=1 (or mock=empty, mock=fail). Never used in the real demo.
    var s = document.createElement('script');
    s.src = 'mock.js'; s.onload = start; s.onerror = start;
    document.head.appendChild(s);
    document.body.classList.add('is-mock');
  } else start();
})();
