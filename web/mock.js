/* PREVIEW ONLY. Loaded only when the URL has ?mock=1 (seeded), ?mock=empty or ?mock=fail.
   Stubs fetch for /api/* with contract-shaped sample data so the pages can be viewed
   without the backend. The sample medicine text is placeholder data, not advice. */
(function () {
  'use strict';
  var mode = new URLSearchParams(location.search).get('mock');
  var realFetch = window.fetch.bind(window);
  var medSeq = 1, doseSeq = 100;
  var meds = [], doses = [];

  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function iso(d) {
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  }
  function label(lines) {
    var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400"><rect width="600" height="400" fill="#f4f1e8"/>' +
      '<rect x="20" y="20" width="560" height="360" fill="#fff" stroke="#999"/>' +
      lines.map(function (l, i) { return '<text x="40" y="' + (80 + i * 52) + '" font-family="Helvetica,Arial" font-size="' + (i ? 28 : 36) + '" font-weight="' + (i ? 400 : 700) + '">' + l + '</text>'; }).join('') +
      '</svg>';
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  }
  function addMed(m) {
    var med = Object.assign({}, m, { id: medSeq++ });
    meds.push(med);
    var now = new Date();
    (med.bucket === 'scheduled' ? med.times : []).forEach(function (t, i) {
      var due = new Date(now); due.setHours(+t.slice(0, 2), +t.slice(3, 5), 0, 0);
      var past = due < now, d = { id: doseSeq++, med_id: med.id, due_at: iso(due), taken_at: null, source: null, escalated: false };
      if (past && i === 0) { d.taken_at = iso(new Date(due.getTime() + 4 * 60000)); d.source = med.id % 2 ? 'device' : 'telegram'; }
      else if (past && now - due > 15 * 60000) d.escalated = true;
      doses.push(d);
    });
    return med.id;
  }

  var SAMPLE = [
    { name: 'SAMPLE TABLET A 500MG', dose_text: '1 tablet', frequency_text: 'twice daily', timing_text: 'after food', cautions: 'Do not crush or chew.', bucket: 'scheduled', times: [], times_source: 'label', photo_path: label(['SAMPLE TABLET A 500MG', 'Take 1 tablet twice daily', 'after food', 'Do not crush or chew.']), compartment: null },
    { name: 'SAMPLE TABLET B 5MG', dose_text: '1 tablet', frequency_text: 'every morning at 8am', timing_text: '', cautions: '', bucket: 'scheduled', times: ['08:00'], times_source: 'label', photo_path: label(['SAMPLE TABLET B 5MG', 'Take 1 tablet', 'every morning at 8am']), compartment: null },
    { name: 'SAMPLE PAIN RELIEF 500MG', dose_text: '2 tablets', frequency_text: 'when necessary', timing_text: '', cautions: 'Not more than 8 tablets in 24 hours. May cause drowsiness, avoid driving or operating machinery.', bucket: 'asneeded', times: [], times_source: 'label', photo_path: label(['SAMPLE PAIN RELIEF 500MG', 'Take 2 tablets when necessary', 'Max 8 tablets in 24 hours']), compartment: null },
    { name: '', dose_text: '', frequency_text: '', timing_text: '', cautions: 'For external use only', bucket: 'drawer', times: [], times_source: 'label', photo_path: label(['(smudged label)', '', 'For external use only']), compartment: null }
  ];

  if (mode !== 'empty') {
    addMed(Object.assign({}, SAMPLE[0], { times: ['08:00', '13:00', '23:45'], times_source: 'user', compartment: 1 }));
    addMed(Object.assign({}, SAMPLE[1], { times: ['00:05', '00:10'], compartment: 2 }));
    addMed(Object.assign({}, SAMPLE[2]));
    addMed(Object.assign({}, SAMPLE[3], { name: 'SAMPLE CREAM' }));
  }

  function reply(status, body, delay) {
    return new Promise(function (resolve) {
      setTimeout(function () {
        resolve(new Response(JSON.stringify(body), { status: status, headers: { 'Content-Type': 'application/json' } }));
      }, delay || 150);
    });
  }

  window.fetch = function (url, opts) {
    var u = String(url);
    if (u.indexOf('/api/') !== 0) return realFetch(url, opts);
    var body = opts && opts.body ? JSON.parse(opts.body) : null;
    console.log('[mock]', (opts && opts.method) || 'GET', u, body && body.image_b64 ? { image_b64: body.image_b64.length + ' chars' } : body);
    if (u === '/api/extract') {
      if (mode === 'fail') return reply(502, { detail: 'Vision model request failed' }, 1500);
      return reply(200, { items: SAMPLE }, 2500);
    }
    if (u === '/api/meds') return reply(200, { ok: true, ids: body.items.map(addMed) });
    if (u.indexOf('/api/schedule') === 0) {
      var by = function (b) { return meds.filter(function (m) { return m.bucket === b; }); };
      return reply(200, {
        scheduled: by('scheduled').map(function (m) { return Object.assign({}, m, { doses: doses.filter(function (d) { return d.med_id === m.id; }) }); }),
        asneeded: by('asneeded'), drawer: by('drawer')
      });
    }
    if (u === '/api/demo/fire') {
      var d = { id: doseSeq++, med_id: body.med_id, due_at: iso(new Date()), taken_at: null, source: null, escalated: false };
      doses.push(d);
      setTimeout(function () { d.taken_at = iso(new Date()); d.source = 'device'; }, 15000); // pretend the lid was opened
      return reply(200, { ok: true });
    }
    return reply(404, { detail: 'Not found in mock' });
  };
})();
