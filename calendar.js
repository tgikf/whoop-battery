/* Calendar: period and medication days from the journal, and when the next period may start. */
const Cycle = {
  gap: (a, b) => Math.round((Days.date(b) - Days.date(a)) / DAY),
  mid: a => { const s = [...a].sort((p, q) => p - q), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; },

  /* Period days at most 3 apart are one period. Bleeding that starts under 15 days after the last
     start is kept on the calendar but does not begin a new cycle. Gaps over 60 days are more
     likely missed logging than a cycle, so they are left out of the average. */
  read(list, today, usual) {
    const runs = [], periods = [];
    for (const k of [...list].filter(k => k <= today).sort()) {
      const p = runs.at(-1);
      if (p && Cycle.gap(p.end, k) <= 3) p.end = k; else runs.push({start: k, end: k});
    }
    for (const p of runs) if (!periods.length || Cycle.gap(periods.at(-1).start, p.start) >= 15) periods.push(p);
    periods.forEach((p, i) => { p.days = Cycle.gap(p.start, p.end) + 1; if (periods[i + 1]) p.cycle = Cycle.gap(p.start, periods[i + 1].start); });
    const last = periods.at(-1), lengths = periods.map(p => p.cycle).filter(n => n && n <= 60).slice(-6);
    const out = {periods, lengths, last};
    if (!last) return out;
    out.day = Cycle.gap(last.start, today) + 1;
    out.bleeding = Cycle.gap(last.end, today) <= 2;
    const len = lengths.length ? Math.round(Cycle.mid(lengths)) : usual;
    if (!len || out.day > 90) return out;
    const room = lengths.length > 2 ? 2 : 4; // few cycles say little about how much yours vary
    out.length = len;
    out.next = Days.add(last.start, len);
    out.early = Days.add(last.start, Math.min(len - room, ...lengths));
    out.late = Days.add(last.start, Math.max(len + room, ...lengths));
    const done = periods.filter(p => p.days > 1 && (p !== last || !out.bleeding)).slice(-6).map(p => p.days);
    out.bleed = done.length ? Math.round(Cycle.mid(done)) : 5;
    out.soon = new Set();
    if (today <= out.late) for (let c = 0; c < 3; c++) for (let d = 0; d < out.bleed; d++) {
      const k = Days.add(last.start, len * (c + 1) + d);
      if (k > today) out.soon.add(k);
    }
    return out;
  }
};

const Calendar = (() => {
  const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');
  const short = k => Days.date(k).toLocaleDateString([], {day: 'numeric', month: 'short'});
  const FLOW = ['Light', 'Medium', 'Heavy'], FLOWS = /^(Light|Medium|Heavy)\b,?\s*/;
  let month = null, pick = null, med = '', seen = null, c = {};
  const isPeriod = k => 'period' in (Journal.days().get(k)?.items || {});
  const usual = () => { try { const n = +localStorage.getItem('whoop.cycle'); return n >= 15 && n <= 60 ? n : 0; } catch { return 0; } };
  const first = (() => { try { const l = new Intl.Locale(navigator.language); return (l.getWeekInfo?.() || l.weekInfo).firstDay % 7; } catch { return 1; } })();

  function open() { // moves on to the new day after midnight
    const t = Days.today();
    if (seen !== t) { seen = t; pick = t; month = t.slice(0, 7); }
    $('cmsg').textContent = '';
    draw();
  }

  function summary(today) {
    const n = c.lengths.length;
    $('cday').textContent = !c.last ? 'No period logged yet' : c.bleeding ? 'Period day ' + c.day : c.day > 90 ? 'Last period ' + short(c.last.start) : 'Cycle day ' + c.day;
    let next = '', basis = '';
    if (!c.last) next = 'Log your period, or add past ones below, to see when the next may start.';
    else if (c.day > 90) next = 'That is over 90 days ago. Log a more recent period to get an estimate.';
    else if (!c.next) next = 'Add one more past period, or your usual cycle length, to get an estimate.';
    else {
      const d = Cycle.gap(today, c.next);
      next = today > c.late ? 'Your period is ' + plural(-d, 'day') + ' later than expected.'
        : 'Next period around ' + short(c.next) + (d > 0 ? ', in ' + plural(d, 'day') + '.' : d ? ', ' + plural(-d, 'day') + ' ago.' : ', which is today.');
      basis = (today > c.late ? '' : 'Likely between ' + short(c.early) + ' and ' + short(c.late) + '. ') +
        (n ? 'Based on ' + plural(n, 'cycle') + (n > 1 && Math.min(...c.lengths) !== Math.max(...c.lengths) ? ' of ' + Math.min(...c.lengths) + ' to ' + Math.max(...c.lengths) : ' of ' + c.length) + ' days.' : 'Based on the ' + c.length + '-day length you entered.');
    }
    $('cnext').textContent = next;
    $('cbasis').textContent = basis;
    $('cstart').hidden = isPeriod(today);
    $('cstart').textContent = c.bleeding ? 'Still on my period today' : 'Period started today';
  }

  function draw() {
    const today = Days.today(), all = Journal.days();
    c = Cycle.read([...all.keys()].filter(isPeriod), today, usual());
    summary(today);

    const names = new Map();
    for (const r of all.values()) for (const m of Journal.medicines(r)) names.set(m.key, m.name);
    if (!names.has(med)) med = '';
    $('cmed').innerHTML = '<option value="">All medication</option>' + [...names].sort((a, b) => a[1].localeCompare(b[1])).map(([k, n]) => `<option value="${esc(k)}">${esc(n)}</option>`).join('');
    $('cmed').value = med;
    $('cmed').hidden = names.size < 2;

    const [y, m] = month.split('-').map(Number), start = new Date(y, m - 1, 1, 12), count = new Date(y, m, 0).getDate();
    $('cmonth').textContent = start.toLocaleDateString([], {month: 'long', year: 'numeric'});
    let s = '';
    for (let i = 0; i < 7; i++) s += `<span>${new Date(2023, 0, 1 + first + i, 12).toLocaleDateString([], {weekday: 'short'}).slice(0, 3)}</span>`; // 1 Jan 2023 was a Sunday
    s += '<span></span>'.repeat((start.getDay() - first + 7) % 7);
    const used = new Map();
    for (let d = 1; d <= count; d++) {
      const k = month + '-' + String(d).padStart(2, '0'), list = Journal.medicines(all.get(k)), took = list.filter(x => !med || x.key === med);
      for (const x of list) { const u = used.get(x.key) || {name: x.name, days: new Set(), n: 0}; u.days.add(k); u.n++; used.set(x.key, u); }
      const on = isPeriod(k), soon = !on && c.soon?.has(k);
      const says = [Days.date(k).toLocaleDateString([], {day: 'numeric', month: 'long'}), k === today && 'today', on && 'period', soon && 'period expected', took.length && 'medication'].filter(Boolean).join(', ');
      s += `<button data-day="${k}" aria-pressed="${k === pick}" aria-label="${esc(says)}" class="${[on && 'period', soon && 'soon', took.length && 'med', k === today && 'today', k > today && 'later'].filter(Boolean).join(' ')}">${d}</button>`;
    }
    $('cgrid').innerHTML = s;
    $('cmeds').innerHTML = [...used.values()].sort((a, b) => b.days.size - a.days.size).map(u =>
      `<li><b>${esc(u.name)}</b><span>${plural(u.days.size, 'day')}, logged ${u.n === 1 ? 'once' : u.n + ' times'}</span></li>`).join('') || '<li><span>Nothing logged this month.</span></li>';

    const r = all.get(pick), flow = FLOWS.exec(r?.items.period || '')?.[1], meds = Journal.medicines(r);
    $('cpick').innerHTML = `<h3>${esc(Days.name(pick))}</h3>` + (pick > today
      ? `<p class="dim">${c.soon?.has(pick) ? 'Your period may be under way.' : 'Nothing expected.'}</p>`
      : `<div class="chips"><button data-flow="" aria-pressed="${isPeriod(pick)}">Period</button>${FLOW.map(f => `<button data-flow="${f}" aria-pressed="${f === flow}">${f}</button>`).join('')}</div>` +
        (meds.length ? `<ul class="list">${meds.map(x => `<li><b>${esc(x.name)}</b><span>${esc(x.text)}</span></li>`).join('')}</ul>` : '') +
        '<div class="row"><button class="quiet" id="caddmed">Add medication</button><button class="quiet" id="cjournal">Open journal</button></div>');

    $('cycles').innerHTML = [...c.periods].reverse().slice(0, 12).map(p => `<li><b>${short(p.start)}${p.days > 1 ? ' to ' + short(p.end) : ''}</b><span>${
      p.cycle ? p.cycle > 60 ? 'Next one logged after ' + p.cycle + ' days, so not counted as a cycle' : p.cycle + '-day cycle, ' + plural(p.days, 'day') + ' of bleeding' : 'Current cycle'}</span></li>`).join('') || '<li><span>None yet.</span></li>';
    $('clen').value = usual() || '';
  }

  const period = (k, f) => Journal.change(r => {
    const old = r.items.period, rest = (old || '').replace(FLOWS, '');
    if (f) r.items.period = FLOWS.exec(old || '')?.[1] === f ? rest : [f, rest].filter(Boolean).join(', ');
    else if (old === undefined) r.items.period = '';
    else delete r.items.period;
  }, k);
  const move = n => { const [y, m] = month.split('-').map(Number), d = new Date(y, m - 1 + n, 1, 12); month = Days.key(d).slice(0, 7); draw(); };

  $('cprev').onclick = () => move(-1);
  $('cfwd').onclick = () => move(1);
  $('cmed').onchange = () => { med = $('cmed').value; draw(); };
  $('cstart').onclick = () => { const t = Days.today(); if (!isPeriod(t)) period(t); pick = t; month = t.slice(0, 7); draw(); };
  $('cgrid').onclick = e => {
    const k = e.target.dataset.day;
    if (!k) return;
    pick = k;
    $('cmsg').textContent = '';
    draw();
    document.querySelector(`[data-day="${k}"]`).focus();
  };
  $('cpick').onclick = e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.id === 'caddmed') Journal.add(pick);
    else if (b.id === 'cjournal') { Journal.show(pick); tab('journal'); }
    else { period(pick, b.dataset.flow); draw(); document.querySelector(`[data-flow="${b.dataset.flow}"]`).focus(); }
  };
  $('cpast').onsubmit = e => {
    e.preventDefault();
    const a = $('cfrom').value, b = $('cto').value, n = Cycle.gap(a, b) + 1, say = t => { $('cpastmsg').textContent = t; };
    if (b > Days.today()) return say('The last day cannot be in the future.');
    if (n < 1) return say('The last day is before the first day.');
    if (n > 14) return say('That is over 14 days. Check the dates.');
    for (let i = 0; i < n; i++) { const k = Days.add(a, i); if (!isPeriod(k)) period(k); }
    $('cpast').reset();
    month = a.slice(0, 7);
    pick = a;
    draw();
    say('Added ' + short(a) + (n > 1 ? ' to ' + short(b) : '') + '.');
  };
  $('clen').onchange = () => {
    const n = Math.round(+$('clen').value);
    try { if (n >= 15 && n <= 60) localStorage.setItem('whoop.cycle', n); else localStorage.removeItem('whoop.cycle'); } catch {}
    draw();
  };
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !$('calendar').hidden && seen !== Days.today()) open(); });
  return {open, draw};
})();
