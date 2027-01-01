/* Journal: one record per local day, {day, feel, stress, mood, items: {trackerId: detail}, note,
   meds: [{id, name, brand, dose, time}]}.
   Patterns: lines each day's entries up with the night that followed it. */
const esc = s => String(s).replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
const Days = {
  key: d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'),
  date: k => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d, 12); },
  add: (k, n) => { const d = Days.date(k); d.setDate(d.getDate() + n); return Days.key(d); },
  today: () => Days.key(new Date()),
  name: k => k === Days.today() ? 'Today' : k === Days.add(Days.today(), -1) ? 'Yesterday'
    : Days.date(k).toLocaleDateString([], {weekday: 'short', day: 'numeric', month: 'short'})
};

const Journal = (() => {
  const GROUPS = ['Travel', 'Food and drink', 'Medicines and drugs', 'Body', 'Day', 'Hormonal', 'Type of stress'], MEDS = 2, STRESS = 6; // drawn under the stress score
  const BUILT_IN = [
    ['travel', 'Travelled', 0], ['jetlag', 'Jet lag', 0], ['newbed', 'Different bed', 0],
    ['alcohol', 'Alcohol', 1], ['caffeine', 'Late caffeine', 1], ['latemeal', 'Late meal', 1], ['heavymeal', 'Heavy meal', 1], ['fasting', 'Fasting', 1],
    ['meds', 'Medication', 2], ['supplements', 'Supplements', 2], ['sleepaid', 'Sleep aid', 2], ['cannabis', 'Cannabis', 2], ['nicotine', 'Nicotine', 2], ['drugs', 'Other drugs', 2],
    ['sick', 'Sick', 3], ['pain', 'Pain', 3], ['workout', 'Hard workout', 3], ['sex', 'Sex', 3],
    ['bigday', 'Stressful event', 4], ['screens', 'Late screens', 4], ['nap', 'Nap', 4],
    ['period', 'Period', 5], ['cramps', 'Cramps', 5], ['hotflush', 'Hot flushes', 5], ['nightsweats', 'Night sweats', 5], ['spotting', 'Spotting', 5], ['bloating', 'Bloating', 5], ['tender', 'Tender breasts', 5], ['moodswings', 'Mood swings', 5],
    ['workstress', 'Work stress', STRESS], ['anxiety', 'Anxiety', STRESS], ['restless', 'Restlessness', STRESS]
  ].map(([id, name, group]) => ({id, name, group}));
  const SCALES = {
    feel: ['How did last night’s sleep feel?', 'Awful', 'Great'],
    stress: ['Stress', 'Calm', 'Very stressed'],
    mood: ['Mood', 'Low', 'Great']
  };
  let days = new Map(), own = [], day = Days.today(), opened = day;
  const trackers = () => [...BUILT_IN, ...own];
  /* Each medicine name is its own event in Patterns. One that matches a tracker by name joins it. */
  const medKey = name => trackers().find(t => t.name.toLowerCase() === name.toLowerCase())?.id || 'med:' + name.toLowerCase();
  const clock = t => t ? new Date(2000, 0, 1, ...t.split(':').map(Number)).toLocaleTimeString([], {hour: 'numeric', minute: '2-digit'}) : '';
  const medText = m => [m.brand, m.dose, clock(m.time)].filter(Boolean).join(', ');
  function events(r) {
    const out = {...r.items};
    for (const m of r.meds || []) { const k = medKey(m.name); out[k] = [out[k], medText(m)].filter(Boolean).join('; '); }
    return out;
  }
  function kinds() {
    const seen = new Map(trackers().map(t => [t.id, t]));
    for (const r of days.values()) for (const m of r.meds || []) { const id = medKey(m.name); if (!seen.has(id)) seen.set(id, {id, name: m.name}); }
    return [...seen.values()];
  }
  const empty = r => !r || !(r.feel || r.stress || r.mood || r.note || r.meds?.length || Object.keys(r.items).length);

  async function load() {
    try {
      days = new Map((await Sleep.store.all('journal')).map(r => [r.day, r]));
      own = await Sleep.store.all('trackers');
    } catch { $('jmsg').textContent = 'This browser is not saving the journal.'; }
    draw();
  }

  const tell = text => { $('jmsg').textContent = $('cmsg').textContent = text; };
  function change(edit, key = day) {
    const r = days.get(key) || {day: key, items: {}};
    edit(r);
    const gone = empty(r);
    if (gone) days.delete(key); else days.set(key, r);
    (gone ? Sleep.store.remove('journal', key) : Sleep.store.put('journal', [r]))
      .then(() => tell('Saved.'), () => tell('Not saved. This browser refused to store it.'));
  }

  function draw() {
    const r = days.get(day) || {items: {}}, today = Days.today(), before = Days.add(today, -1);
    $('jday').textContent = Days.name(day);
    $('jnext').disabled = day >= today;
    $('jhint').hidden = !(day === today && empty(days.get(before)));
    const meds = [...r.meds || []].sort((a, b) => (a.time || '').localeCompare(b.time || ''));
    const chips = i => `<div class="chips">${trackers().filter(t => t.group === i && (t.id !== 'meds' || t.id in r.items)).map(t =>
      `<button data-item="${esc(t.id)}" aria-pressed="${t.id in r.items}">${esc(t.name)}</button>`).join('')}</div>` +
      trackers().filter(t => t.group === i && t.id in r.items).map(t =>
        `<label class="detail"><span>${esc(t.name)}</span><input data-detail="${esc(t.id)}" maxlength="120" placeholder="Amount, time or name" value="${esc(r.items[t.id])}"></label>`).join('');
    $('scales').innerHTML = Object.entries(SCALES).map(([k, [q, lo, hi]]) =>
      `<fieldset><legend>${q}</legend><div class="five">${[1, 2, 3, 4, 5].map(n =>
        `<button data-scale="${k}" data-n="${n}" aria-pressed="${r[k] === n}" aria-label="${n} of 5">${n}</button>`).join('')}</div><div class="ends"><span>${lo}</span><span>${hi}</span></div>${k === 'stress' ? `<div class="kind" role="group" aria-label="Type of stress"><p>What kind?</p>${chips(STRESS)}</div>` : ''}</fieldset>`).join('');
    $('groups').innerHTML = GROUPS.map((g, i) => i === STRESS ? '' : `<h3>${g}</h3>` + (i === MEDS ? `<ul class="meds">${meds.map(m =>
      `<li><span><b>${esc(m.name)}</b>${esc(medText(m))}</span><button class="quiet" data-med="${esc(m.id)}" aria-label="Edit ${esc(m.name)}">Edit</button></li>`).join('')}</ul><button id="addmed" class="quiet wide">Add medication</button>` : '') + chips(i)).join('');
    if ($('note') !== document.activeElement) $('note').value = r.note || '';
    $('own').innerHTML = own.map(t => `<li><span>${esc(t.name)}</span><button data-drop="${esc(t.id)}" class="quiet">Remove</button></li>`).join('');
  }

  const go = k => { day = k; $('jmsg').textContent = ''; draw(); };
  function open() { // a page left open overnight moves on to the new day
    if (opened !== Days.today()) { if (day === opened) day = Days.today(); opened = Days.today(); }
    draw();
  }

  /* One form for both ways in: "Log something now" always writes to today, "Add medication" to the day on screen. */
  let editing = null, back = 0, recent = [], from = 'journal';
  const now = () => new Date().toTimeString().slice(0, 5);
  function fill(m) { for (const k of ['name', 'brand', 'dose']) $('med' + k).value = m[k] || ''; }
  function form(quick, m) {
    back = scrollY;
    from = $('calendar').hidden ? 'journal' : 'calendar';
    if (quick) { opened = Days.today(); day = opened; draw(); }
    editing = m?.id || null;
    fill(m || {});
    $('medtime').value = m ? m.time || '' : day === Days.today() ? now() : '';
    $('logtitle').textContent = quick ? 'Log something now' : m ? 'Edit medication' : 'Add medication';
    $('logday').textContent = Days.name(day);
    $('logother').hidden = !quick;
    $('meddrop').hidden = !m;
    $('medmsg').textContent = '';
    const seen = new Map();
    for (const r of [...days.values()].sort((a, b) => b.day.localeCompare(a.day))) for (const x of r.meds || []) {
      const k = [x.name, x.brand, x.dose].join('|').toLowerCase();
      if (!seen.has(k)) seen.set(k, x);
    }
    recent = m ? [] : [...seen.values()].slice(0, 8);
    $('medrecent').hidden = !recent.length;
    $('medrecent').innerHTML = '<p>Used before</p><div class="chips">' + recent.map((x, i) =>
      `<button type="button" data-recent="${i}">${esc([x.name, x.brand && '(' + x.brand + ')', x.dose].filter(Boolean).join(' '))}</button>`).join('') + '</div>';
    $('logchips').innerHTML = trackers().filter(t => t.id !== 'meds').map(t => `<button data-now="${esc(t.id)}">${esc(t.name)}</button>`).join('');
    $(from).hidden = true;
    $('log').hidden = false;
    scrollTo(0, 0);
  }
  function shut() {
    $('log').hidden = true;
    $(from).hidden = false;
    draw();
    if (from === 'calendar') Calendar.draw();
    scrollTo(0, back);
  }
  $('lognow').onclick = () => form(true);
  $('logcancel').onclick = () => shut();
  $('medrecent').onclick = e => {
    const i = e.target.dataset.recent;
    if (i !== undefined) { fill(recent[i]); $('medmsg').textContent = ''; }
  };
  $('logchips').onclick = e => {
    const id = e.target.dataset.now;
    if (!id) return;
    change(r => { r.items[id] = [r.items[id], clock(now())].filter(Boolean).join(', ').slice(0, 120); });
    shut();
  };
  $('medform').onsubmit = e => {
    e.preventDefault();
    const m = {id: editing || Date.now().toString(36) + Math.random().toString(36).slice(2, 6), time: $('medtime').value};
    for (const k of ['name', 'brand', 'dose']) m[k] = $('med' + k).value.trim();
    if (!m.name) { $('medmsg').textContent = 'Add the name of the medicine.'; $('medname').focus(); return; }
    change(r => { r.meds = [...(r.meds || []).filter(x => x.id !== m.id), m]; });
    shut();
  };
  $('meddrop').onclick = () => {
    change(r => { r.meds = r.meds.filter(x => x.id !== editing); if (!r.meds.length) delete r.meds; });
    shut();
  };

  $('jprev').onclick = () => go(Days.add(day, -1));
  $('jnext').onclick = () => go(Days.add(day, 1));
  $('jhint').onclick = () => go(Days.add(Days.today(), -1));
  $('journal').addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    const {scale, n, item, drop, med} = b.dataset;
    if (b.id === 'addmed') return form(false);
    if (med) return form(false, days.get(day).meds.find(m => m.id === med));
    if (scale) change(r => { if (r[scale] === +n) delete r[scale]; else r[scale] = +n; });
    else if (item) change(r => { if (item in r.items) delete r.items[item]; else r.items[item] = ''; });
    else if (drop) {
      own = own.filter(t => t.id !== drop);
      Sleep.store.remove('trackers', drop).catch(() => {});
    } else return;
    draw();
    (scale ? document.querySelector(`[data-scale="${scale}"][data-n="${n}"]`) : item ? document.querySelector(`[data-item="${CSS.escape(item)}"]`) : null)?.focus();
  });
  $('journal').addEventListener('input', e => {
    const id = e.target.dataset.detail;
    if (id) change(r => { r.items[id] = e.target.value; });
  });
  $('note').oninput = () => change(r => { r.note = $('note').value; });
  $('newgroup').innerHTML = GROUPS.map((g, i) => `<option value="${i}">${g}</option>`).join('');
  $('newgroup').value = '3';
  $('newform').onsubmit = e => {
    e.preventDefault();
    const name = $('newname').value.trim();
    if (!name) return;
    if (trackers().some(t => t.name.toLowerCase() === name.toLowerCase())) { $('jmsg').textContent = name + ' is already there.'; return; }
    const t = {id: 'own-' + Date.now(), name, group: +$('newgroup').value};
    own.push(t);
    Sleep.store.put('trackers', [t]).catch(() => { $('jmsg').textContent = 'Not saved. This browser refused to store it.'; });
    $('newname').value = '';
    draw();
  };

  /* Backup: journal, own trackers and staged nights as text. */
  const isDay = k => /^\d{4}-\d{2}-\d{2}$/.test(k) && Days.key(Days.date(k)) === k;
  const score = x => Number.isInteger(x) && x >= 1 && x <= 5 ? x : undefined;
  $('backup').onclick = async () => {
    const text = JSON.stringify({whoopJournal: 1, journal: [...days.values()], trackers: own, nights: App.nights()});
    $('backuptext').value = text;
    $('backuptext').hidden = false;
    try { await navigator.clipboard.writeText(text); $('backupmsg').textContent = 'Copied. Paste it into Notes or a message to yourself.'; }
    catch { $('backuptext').select(); $('backupmsg').textContent = 'Copy the text below and keep it somewhere safe.'; }
  };
  $('restore').onclick = async () => {
    if ($('backuptext').hidden || !$('backuptext').value.trim()) {
      $('backuptext').hidden = false;
      $('backuptext').focus();
      $('backupmsg').textContent = 'Paste a backup below, then tap Restore again.';
      return;
    }
    try {
      const d = JSON.parse($('backuptext').value);
      if (d.whoopJournal !== 1) throw 0;
      const list = d.journal.filter(r => isDay(r.day)).map(r => {
        const out = {day: r.day, items: {}};
        for (const k in SCALES) if (score(r[k])) out[k] = r[k];
        for (const k in r.items || {}) out.items[k] = String(r.items[k]).slice(0, 120);
        if (r.note) out.note = String(r.note);
        const meds = (Array.isArray(r.meds) ? r.meds : []).filter(m => m && m.name).map((m, i) => ({
          id: r.day + '-' + i, name: String(m.name).slice(0, 40), brand: String(m.brand || '').slice(0, 40), dose: String(m.dose || '').slice(0, 40),
          time: /^([01]\d|2[0-3]):[0-5]\d$/.test(m.time) ? m.time : ''}));
        if (meds.length) out.meds = meds;
        return out;
      });
      const mine = d.trackers.filter(t => typeof t.id === 'string' && t.name && GROUPS[t.group]).map(t => ({id: t.id, name: String(t.name).slice(0, 40), group: t.group}));
      await Sleep.store.put('journal', list);
      await Sleep.store.put('trackers', mine);
      $('backuptext').value = '';
      $('backuptext').hidden = true;
      $('backupmsg').textContent = 'Restored ' + list.length + (list.length === 1 ? ' day.' : ' days.');
      await load();
    } catch { $('backupmsg').textContent = 'That is not a complete backup. Nothing was changed.'; }
  };

  // Days a medicine was taken: dosed entries, plus the medicine trackers tapped without a dose.
  function medicines(r) {
    const out = (r?.meds || []).map(m => ({key: medKey(m.name), name: m.name, text: medText(m)}));
    for (const t of trackers()) if (r && t.id in r.items && (['meds', 'supplements', 'sleepaid'].includes(t.id) || own.includes(t) && t.group === MEDS)) out.push({key: t.id, name: t.name, text: r.items[t.id]});
    return out;
  }

  return {change, medicines, show: k => { day = k; }, add: k => { day = k; form(false); }, load, open: () => { if ($('log').hidden) open(); }, shut: () => { if (!$('log').hidden) shut(); }, days: () => days, kinds, events, empty};
})();

const Patterns = (() => {
  const h = v => App.hm(v * 3600), n0 = u => v => Math.round(v) + u, n1 = v => (Math.round(v * 10) / 10) + ' of 5';
  const METRICS = {
    sleep: ['Time asleep', h], deep: ['Deep sleep', h], rem: ['REM sleep', h], resting: ['Sleeping heart rate', n0(' bpm')], hrv: ['HRV', n0(' ms')],
    feel: ['Sleep feel', n1], stress: ['Stress', n1], mood: ['Mood', n1], dayhr: ['Average heart rate', n0(' bpm')]
  };
  let metric = 'sleep', range = 30, at = null, cols = [];
  const mean = a => a.reduce((s, x) => s + x, 0) / a.length;
  const median = a => { const s = [...a].sort((p, q) => p - q), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

  /* One column per day: what happened that day, and the night that followed it. A night belongs
     to the day before the morning it ended, so tonight's sleep sits with today's events. */
  function build(count) {
    const last = Days.today(), map = new Map();
    for (let i = count - 1; i >= 0; i--) { const k = Days.add(last, -i); map.set(k, {k, items: {}, v: {}}); }
    for (const n of App.nights()) {
      const c = map.get(Days.add(Days.key(new Date(n.end * 1e3)), -1)), hours = (n.total.rem + n.total.light + n.total.deep) / 3600;
      if (!c || c.v.sleep >= hours) continue; // the longest sleep counts as the night
      Object.assign(c.v, {sleep: hours, deep: n.total.deep / 3600, rem: n.total.rem / 3600, resting: n.resting});
      if (n.hrv) c.v.hrv = n.hrv; else delete c.v.hrv;
    }
    for (const r of Journal.days().values()) {
      const c = map.get(r.day), eve = map.get(Days.add(r.day, -1));
      if (eve && r.feel) eve.v.feel = r.feel;
      if (!c) continue;
      c.items = Journal.events(r); c.note = r.note; c.logged = !Journal.empty(r);
      if (r.stress) c.v.stress = r.stress;
      if (r.mood) c.v.mood = r.mood;
    }
    const sums = new Map();
    let k, end = 0;
    for (const m of App.hr()) {
      if (m.t >= end) { const d = new Date(m.t); k = Days.key(d); end = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime(); }
      const s = sums.get(k) || [0, 0, 0];
      s[0] += m.sum; s[1] += m.n; s[2]++;
      sums.set(k, s);
    }
    for (const [key, s] of sums) if (s[2] >= 120 && map.has(key)) map.get(key).v.dayhr = s[0] / s[1]; // 2 hours or more recorded
    return [...map.values()];
  }

  // Days that sit well away from your own usual, by median and typical spread.
  function unusual(list, key) {
    const have = list.filter(c => c.v[key] !== undefined);
    if (have.length < 7) return [];
    const mid = median(have.map(c => c.v[key])), spread = median(have.map(c => Math.abs(c.v[key] - mid))) * 1.4826;
    if (!spread) return [];
    return have.map(c => ({c, mid, z: (c.v[key] - mid) / spread})).filter(u => Math.abs(u.z) >= 2).sort((a, b) => Math.abs(b.z) - Math.abs(a.z));
  }

  // With versus without each event. Chance is judged by reshuffling the days 2,000 times.
  function compare(list, key) {
    const have = list.filter(c => c.v[key] !== undefined && c.logged);
    const tests = Journal.kinds().map(t => [t.name, c => t.id in c.items]);
    if (key !== 'stress') tests.push(['High stress (4 or 5)', c => c.v.stress >= 4, c => c.v.stress !== undefined]);
    let seed = 1;
    const rand = () => (seed = seed * 16807 % 2147483647) / 2147483647;
    const out = [], thin = [];
    for (const [name, on, known] of tests) {
      const pool = known ? have.filter(known) : have, a = pool.filter(on).map(c => c.v[key]), b = pool.filter(c => !on(c)).map(c => c.v[key]);
      if (!a.length) continue;
      if (a.length < 3 || b.length < 3) { thin.push(name); continue; }
      const diff = mean(a) - mean(b), all = [...a, ...b], total = all.reduce((s, x) => s + x, 0);
      let hits = 1;
      for (let i = 0; i < 2000; i++) {
        let s = 0;
        for (let j = 0; j < a.length; j++) { const q = j + Math.floor(rand() * (all.length - j)); [all[j], all[q]] = [all[q], all[j]]; s += all[j]; }
        if (Math.abs(s / a.length - (total - s) / b.length) >= Math.abs(diff) - 1e-9) hits++;
      }
      out.push({name, a: mean(a), b: mean(b), n: a.length, diff, p: hits / 2001});
    }
    // Testing many events at once finds flukes, so the bar rises with the number tested (Benjamini-Hochberg, 10%).
    out.sort((x, y) => x.p - y.p);
    let cut = -1;
    out.forEach((x, i) => { if (x.p <= .1 * (i + 1) / out.length) cut = i; });
    out.forEach((x, i) => { x.clear = i <= cut && x.n >= 5; });
    return {out, thin};
  }

  const names = c => Journal.kinds().filter(t => t.id in c.items).map(t => t.name + (c.items[t.id] ? ' (' + c.items[t.id] + ')' : ''));
  const describe = c => {
    const v = c.v[metric], things = names(c);
    if (c.v.stress >= 4 && metric !== 'stress') things.push('high stress');
    return Days.name(c.k) + ': ' + (v === undefined ? 'no reading' : METRICS[metric][1](v)) + (things.length ? '. ' + things.join(', ') : '');
  };

  function plot(odd) {
    const box = $('pchart'), W = box.clientWidth;
    if (W < 100) return;
    const top = 150, lane = 24, counts = Journal.kinds().map(t => ({t, n: cols.filter(c => t.id in c.items).length})).filter(x => x.n).sort((a, b) => b.n - a.n).slice(0, 8);
    const left = 92, step = (W - left - 4) / cols.length, x = i => left + (i + .5) * step, H = top + 24 + counts.length * lane;
    const have = cols.map((c, i) => [i, c.v[metric]]).filter(p => p[1] !== undefined), vals = have.map(p => p[1]);
    const scale = ['feel', 'stress', 'mood'].includes(metric);
    let lo = scale ? 1 : vals.length ? Math.min(...vals) : 0, hi = scale ? 5 : vals.length ? Math.max(...vals) : 1;
    if (!scale) { const pad = Math.max((hi - lo) * .15, hi * .03, .1); lo = Math.max(0, lo - pad); hi += pad; }
    const y = v => 10 + (hi - v) / (hi - lo) * (top - 20), strange = new Set(odd.map(u => u.c));
    let s = '';
    if (at !== null) s += `<rect x="${x(at) - step / 2}" y="0" width="${Math.max(step, 3)}" height="${H}" fill="#2b3330"/>`;
    for (const v of [lo, (lo + hi) / 2, hi]) s += `<line x1="${left}" x2="${W}" y1="${y(v)}" y2="${y(v)}" stroke="#2f3835"/><text x="0" y="${y(v) + 4}">${METRICS[metric][1](v)}</text>`;
    let d = '', prev;
    for (const [i, v] of have) { d += (prev === undefined || i - prev > 2 ? 'M' : 'L') + x(i).toFixed(1) + ' ' + y(v).toFixed(1); prev = i; }
    s += `<path d="${d}" fill="none" stroke="#6b98f2" stroke-width="2"/>`;
    for (const [i, v] of have) s += strange.has(cols[i])
      ? `<circle cx="${x(i)}" cy="${y(v)}" r="6" fill="#101312" stroke="#f3f5f2" stroke-width="2.5"/>`
      : `<circle cx="${x(i)}" cy="${y(v)}" r="${step > 7 ? 4 : 2.5}" fill="#6b98f2"/>`;
    s += `<text x="${left}" y="${top + 14}">${esc(Days.name(cols[0].k))}</text><text x="${W}" y="${top + 14}" text-anchor="end">Today</text>`;
    counts.forEach(({t}, r) => {
      const cy = top + 24 + (r + .5) * lane, label = t.name.length > 13 ? t.name.slice(0, 12) + '…' : t.name;
      s += `<line x1="${left}" x2="${W}" y1="${cy}" y2="${cy}" stroke="#2f3835"/><text x="0" y="${cy + 4}">${esc(label)}</text>`;
      cols.forEach((c, i) => { if (t.id in c.items) s += `<rect x="${x(i) - Math.max(2, step / 2 - 1)}" y="${cy - 7}" width="${Math.max(4, step - 2)}" height="14" rx="3" fill="#d9892b"/>`; });
    });
    box.style.height = H + 'px';
    box.innerHTML = `<svg width="${W}" height="${H}" aria-hidden="true">${s}</svg>`;
    box.setAttribute('aria-label', METRICS[metric][0] + ' by day, with journal events below');
    $('pread').textContent = at !== null ? describe(cols[at]) : have.length ? 'Touch a day to see it. Each column is a day and the night after it.' : 'Nothing recorded for this yet.';
  }

  let odd = [];
  function draw() {
    if ($('patterns').hidden) return;
    at = null;
    cols = build(range);
    odd = unusual(cols, metric);
    plot(odd);
    const f = METRICS[metric][1];
    $('odd').innerHTML = odd.slice(0, 6).map(u => `<li><b>${esc(Days.name(u.c.k))}: ${f(u.c.v[metric])}</b><span>${u.z > 0 ? 'Higher' : 'Lower'} than your usual ${f(u.mid)}. ${names(u.c).length ? esc(names(u.c).join(', ')) : 'Nothing logged that day'}.</span></li>`).join('') ||
      `<li><span>${cols.filter(c => c.v[metric] !== undefined).length < 7 ? 'This needs at least 7 days of readings.' : 'Nothing far from your usual in this period.'}</span></li>`;
    const {out, thin} = compare(build(Math.max(range, 90)), metric), most = Math.max(...out.map(o => Math.abs(o.diff)), 1e-9);
    $('links').innerHTML = out.map(o => `<li><b>${esc(o.name)}</b><span>${f(o.a)} with, ${f(o.b)} without, over ${o.n} days</span>
      <i style="width:${Math.max(2, Math.abs(o.diff) / most * 100)}%"></i><span>${o.clear ? (o.diff > 0 ? 'Higher' : 'Lower') + ' on these days, and unlikely to be chance' : 'Could easily be chance so far'}</span></li>`).join('') ||
      '<li><span>Log an event on at least 3 days, and have at least 3 logged days without it, to compare them.</span></li>';
    $('thin').textContent = thin.length ? 'Needs more days: ' + thin.join(', ') + '.' : '';
  }
  $('metric').innerHTML = Object.entries(METRICS).map(([k, [name]]) => `<option value="${k}">${name}</option>`).join('');
  $('metric').onchange = () => { metric = $('metric').value; draw(); };
  App.segments('prange', ['30 d', '90 d'], '30 d', function () { range = parseInt(document.querySelector('#prange [aria-pressed=true]').textContent, 10); draw(); });
  const touch = e => {
    const b = $('pchart').getBoundingClientRect();
    at = Math.min(cols.length - 1, Math.max(0, Math.floor((e.clientX - b.left - 92) / (b.width - 96) * cols.length)));
    plot(odd);
  };
  $('pchart').addEventListener('pointerdown', touch);
  $('pchart').addEventListener('pointermove', e => { if (e.buttons || e.pointerType === 'mouse') touch(e); });
  $('pchart').addEventListener('keydown', e => {
    const d = {ArrowLeft: -1, ArrowRight: 1}[e.key];
    if (!d) return;
    e.preventDefault();
    at = Math.min(cols.length - 1, Math.max(0, (at ?? cols.length) + d));
    plot(odd);
  });
  let width = 0;
  new ResizeObserver(() => { const w = $('pchart').clientWidth; if (w !== width) { width = w; if (cols.length) plot(odd); } }).observe($('pchart'));
  App.onChange(draw);
  return {draw};
})();

/* Tabs */
function tab(name) {
  Journal.shut();
  for (const t of ['now', 'journal', 'calendar', 'patterns']) {
    $(t).hidden = t !== name;
    $('tab-' + t).setAttribute('aria-current', t === name ? 'page' : 'false');
  }
  scrollTo(0, 0);
  if (name === 'journal') Journal.open();
  if (name === 'calendar') Calendar.open();
  if (name === 'patterns') Patterns.draw();
}
for (const t of ['now', 'journal', 'calendar', 'patterns']) $('tab-' + t).onclick = () => tab(t);
document.addEventListener('visibilitychange', () => { if (!document.hidden && !$('journal').hidden) Journal.open(); });
Journal.load().then(App.start).then(Patterns.draw);
