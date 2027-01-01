/* Connection, battery, live heart rate and sleep sync. Everything shares one Bluetooth link. */
const $ = id => document.getElementById(id);
const HOUR = 36e5, DAY = 24 * HOUR;
const App = (() => {
// WHOOP's own services (4.0, then 5.0). The 4.0 one also carries the stored history.
const WHOOP = ['61080001-8d6d-82b8-614a-1c8cb0f8dcc6', 'fd4b0001-cce1-4033-93ce-002d5875f58a'];
let device, strap, busy = false, want = false, tries = 0, retryTimer, hideTimer;
let syncing = false, endSync, syncedAt = 0, oldAsked = false; // endSync ends a running download with a reason
let hrChar, hrTimer, live = [], beats = [];
let nights = [], shown = 0;

const clock = t => new Date(t).toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'});
const stamp = t => (new Date(t).toDateString() === new Date().toDateString() ? '' :
  new Date(t).toLocaleDateString([], {weekday: 'short', day: 'numeric', month: 'short'}) + ', ') + clock(t);
function span(ms) {
  const m = Math.round(ms / 6e4), h = Math.round(ms / HOUR);
  if (m < 1) return 'less than a minute';
  if (m < 60) return m + ' min';
  return h < 48 ? h + (h === 1 ? ' hour' : ' hours') : Math.floor(h / 24) + ' days' + (h % 24 ? ' ' + h % 24 + ' h' : '');
}

function save(key, rows) { try { localStorage.setItem(key, JSON.stringify(rows)); } catch {} }
function load(key) { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } }
const reading = a => Array.isArray(a) && a.length === 2 && a.every(Number.isFinite);

/* Battery: only the latest reading, and the first one since the last charge for the
   time-left estimate. Each is [time, percent]. */
let bat = load('whoop.bat');
if (!reading(bat?.last) || !reading(bat?.from)) bat = null;

/* Heart rate lives in IndexedDB. hr is the last 90 days in memory, oldest first. */
let hr = [];
const noStore = () => { $('hrmsg').textContent = 'This browser is not saving history. Check its storage or private browsing settings.'; };
const saveMinute = async () => { if (hr.length) await Sleep.store.saveHr([{...hr.at(-1)}]).catch(noStore); };
async function loadHr() {
  await saveMinute();
  hr = await Sleep.store.loadHr(Date.now() - 90 * DAY);
  drawHr();
  changed();
}
async function countSaved() {
  const n = await Sleep.store.countHr(), days = (await Sleep.store.all('journal')).length;
  $('kept').textContent = 'Heart rate: ' + (n ? span(n * 6e4) : 'nothing yet') + '. Sleep: ' + nights.length + (nights.length === 1 ? ' night' : ' nights') +
    '. Journal: ' + days + (days === 1 ? ' day.' : ' days.');
}
let changed = () => {}; // set by the patterns view

const link = () => !!device?.gatt.connected;
const say = text => { $('status').textContent = text; };

function show(value) {
  const level = value.getUint8(0), now = Date.now();
  if (level > 100) return;
  // A rise means it was charged, so the estimate starts over.
  bat = {last: [now, level], from: bat && level <= bat.last[1] ? bat.from : [now, level]};
  save('whoop.bat', bat);
  paint();
}

function paint() {
  const level = bat?.last[1];
  $('pct').textContent = level === undefined ? '–' : level + '%';
  $('fill').style.width = (level || 0) + '%';
  $('fill').style.background = level <= 15 ? '#b83a34' : level <= 30 ? '#94681a' : '#2c7a58';
  $('cell').classList.toggle('stale', !bat || (!link() && Date.now() - bat.last[0] > HOUR / 2));
  $('left').textContent = estimate();
  const on = link();
  $('go').hidden = on;
  $('off').hidden = !on;
  $('all').hidden = on || want;
  $('go').textContent = device ? 'Reconnect' : 'Connect';
  $('go').disabled = $('all').disabled = busy;
  $('sync').hidden = !on;
  $('sync').textContent = syncing ? 'Pause sync' : 'Sync now';
  if (on && !busy) say(syncing ? 'Connected, syncing history' : 'Connected');
}

// Time left, from the steady drop since the last charge.
function estimate() {
  if (!bat) return '';
  const drop = bat.from[1] - bat.last[1], time = bat.last[0] - bat.from[0];
  if (drop < 3 || time < 2 * HOUR) return '';
  const left = bat.last[1] * time / drop - (Date.now() - bat.last[0]);
  return left > 0 ? 'About ' + span(left) + ' left' : 'Probably empty by now';
}

/* Charts: one line, touch or arrow keys to inspect. */
function chart(id, readId) {
  const box = $(id);
  let o, at = null;
  function draw() {
    const W = box.clientWidth, H = box.clientHeight, w = W - 38, h = H - 26;
    if (!o || w < 50) return;
    const x = t => (t - o.from) / (o.to - o.from) * (w - 6), y = v => 6 + (o.hi - v) / (o.hi - o.lo) * (h - 12);
    let grid = '';
    for (const v of [o.lo, (o.lo + o.hi) / 2, o.hi])
      grid += `<line x1="0" x2="${w}" y1="${y(v)}" y2="${y(v)}" stroke="#2f3835"/><text x="${W}" y="${y(v) + 4}" text-anchor="end">${Math.round(v)}${o.unit}</text>`;
    let d = '', prev;
    for (const [t, v] of o.pts) {
      d += (prev === undefined || t - prev > o.gap ? 'M' : 'L') + x(t).toFixed(1) + ' ' + y(v).toFixed(1);
      prev = t;
    }
    const seen = o.pts.filter(p => p[0] >= o.from);
    let mark = '', hit;
    if (at !== null && seen.length) {
      const t = o.from + at * (o.to - o.from);
      hit = seen.reduce((a, b) => Math.abs(b[0] - t) < Math.abs(a[0] - t) ? b : a);
      mark = `<line x1="${x(hit[0])}" x2="${x(hit[0])}" y1="0" y2="${h}" stroke="#aab3ae"/>`;
    }
    const p = hit || seen.at(-1);
    if (p) mark += `<circle cx="${x(p[0])}" cy="${y(p[1])}" r="5" fill="${o.color}" stroke="#101312" stroke-width="2"/>`;
    box.innerHTML = `<svg width="${W}" height="${H}" aria-hidden="true">${grid}
      <svg width="${w}" height="${h}"><path d="${d}" fill="none" stroke="${o.color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>${mark}</svg>
      <text x="0" y="${H - 4}">${o.ticks[0]}</text><text x="${(w - 6) / 2}" y="${H - 4}" text-anchor="middle">${o.ticks[1]}</text><text x="${w - 6}" y="${H - 4}" text-anchor="end">Now</text></svg>`;
    $(readId).textContent = hit ? o.label(hit) : o.note(seen);
    box.setAttribute('aria-label', o.name + '. ' + o.note(seen));
  }
  const move = e => {
    at = Math.min(1, Math.max(0, (e.clientX - box.getBoundingClientRect().left) / (box.clientWidth - 44)));
    draw();
  };
  const clear = () => { at = null; draw(); };
  box.addEventListener('pointerdown', move);
  box.addEventListener('pointermove', move);
  for (const n of ['pointerleave', 'pointercancel', 'blur']) box.addEventListener(n, clear);
  box.addEventListener('keydown', e => {
    const step = {ArrowLeft: -.03, ArrowRight: .03}[e.key];
    if (!step) return;
    e.preventDefault();
    at = Math.min(1, Math.max(0, (at ?? 1) + step));
    draw();
  });
  new ResizeObserver(draw).observe(box);
  return options => { o = options; draw(); };
}

const RANGES = {
  '5 min': [3e5, '5 min ago', ''], '24 h': [DAY, '24 h ago', '12 h ago'],
  '7 d': [7 * DAY, '7 days ago', ''], '30 d': [30 * DAY, '30 days ago', '']
};
function segments(id, names, start, redraw) {
  let current = start;
  for (const name of names) {
    const b = document.createElement('button');
    b.textContent = name;
    b.setAttribute('aria-pressed', name === start);
    b.onclick = () => {
      current = name;
      for (const c of $(id).children) c.setAttribute('aria-pressed', c === b);
      redraw();
    };
    $(id).append(b);
  }
  return {get: () => current, set: name => [...$(id).children].find(b => b.textContent === name).click()};
}

const hrChart = chart('hchart', 'hread');
const hRange = segments('hseg', ['5 min', '24 h', '7 d', '30 d'], '24 h', () => drawHr());

function averages(list, step) {
  const out = [];
  for (const m of list) {
    const t = Math.floor(m.t / step) * step, last = out.at(-1);
    if (last?.[0] === t) { last[2] += m.sum; last[3] += m.n; } else out.push([t, 0, m.sum, m.n]);
  }
  for (const p of out) p[1] = p[2] / p[3];
  return out;
}

function drawHr() {
  const name = hRange.get(), [len, a, b] = RANGES[name], to = Date.now(), from = to - len, isLive = name === '5 min';
  const step = {'7 d': 6e5, '30 d': 36e5}[name] || 6e4; // longer ranges show 10-minute and hourly averages
  const pts = isLive ? live.filter(p => p[0] >= from) : averages(hr.filter(m => m.t >= from), step);
  const v = pts.map(p => p[1]);
  const lo = v.length ? Math.floor((Math.min(...v) - 5) / 10) * 10 : 40;
  const hi = v.length ? Math.max(lo + 40, Math.ceil((Math.max(...v) + 5) / 20) * 20) : 120;
  hrChart({
    name: 'Heart rate over time', from, to, lo, hi, unit: '', gap: isLive ? 1e4 : step * 2.5, color: '#ef7a6d', ticks: [a, b], pts,
    label: p => Math.round(p[1]) + (isLive ? ' bpm at ' : ' bpm average at ') + stamp(p[0]),
    note: seen => seen.length ? 'Touch the chart to see a reading.' : 'No heart rate recorded in this period.'
  });
  const day = hr.filter(m => m.t >= to - DAY);
  $('range').textContent = day.length ? Math.min(...day.map(m => m.lo)) + '–' + Math.max(...day.map(m => m.hi)) : '–';
}

/* Live heart rate, from the standard Bluetooth heart rate service. */
function onHr(e) {
  const v = e.target.value, flags = v.getUint8(0), now = Date.now();
  const bpm = flags & 1 ? v.getUint16(1, true) : v.getUint8(1);
  if ((flags & 6) === 4 || bpm < 25 || bpm > 250) { // 4: contact sensor present, no skin contact
    $('bpm').textContent = '–';
    beats = [];
    $('hrmsg').textContent = 'Waiting for a pulse. Make sure the strap is on your wrist.';
    clearTimeout(hrTimer);
    return;
  }
  for (let i = (flags & 1 ? 3 : 2) + (flags & 8 ? 2 : 0); flags & 16 && i + 1 < v.byteLength; i += 2)
    beats.push([now, v.getUint16(i, true) / 1.024]);
  beats = beats.filter(b => b[0] > now - 6e4);
  live.push([now, bpm]);
  live = live.filter(p => p[0] > now - 3e5);

  const minute = Math.floor(now / 6e4) * 6e4, last = hr.at(-1);
  if (last?.t === minute) {
    last.sum += bpm; last.n++; last.lo = Math.min(last.lo, bpm); last.hi = Math.max(last.hi, bpm);
    if (last.n % 10 === 0) saveMinute();
  } else {
    saveMinute(); // the finished minute
    hr.push({t: minute, sum: bpm, n: 1, lo: bpm, hi: bpm});
    hr = hr.filter(m => m.t > now - 90 * DAY);
  }

  $('bpm').textContent = bpm;
  $('hrv').textContent = rmssd(beats.map(b => b[1]));
  $('hrmsg').textContent = '';
  watchHr();
  drawHr();
}

// RMSSD in ms, skipping missed or extra beats.
function rmssd(rr) {
  const d = [];
  for (let i = 1; i < rr.length; i++) {
    const a = rr[i - 1], b = rr[i];
    if (Math.min(a, b) > 300 && Math.max(a, b) < 2000 && Math.abs(a - b) < .2 * a) d.push((a - b) ** 2);
  }
  return d.length < 30 ? '–' : Math.round(Math.sqrt(d.reduce((a, b) => a + b) / d.length)) + ' ms';
}

function watchHr() {
  clearTimeout(hrTimer);
  hrTimer = setTimeout(() => {
    $('bpm').textContent = '–';
    $('hrmsg').textContent = 'No heart rate arriving. Turn on Heart Rate Broadcast in the WHOOP app and wear the strap.';
  }, 12000);
}

async function startHr() {
  if (hrChar) return;
  try {
    const c = await gatt(async () => (await device.gatt.getPrimaryService('heart_rate')).getCharacteristic('heart_rate_measurement'));
    c.addEventListener('characteristicvaluechanged', onHr);
    hrChar = c;
    await gatt(() => c.startNotifications());
    if (hrChar === c) watchHr();
  } catch (e) {
    stopHr();
    if (link()) $('hrmsg').textContent = e.name === 'SecurityError' ? needPick : 'Your WHOOP did not offer live heart rate. Turn on Heart Rate Broadcast in the WHOOP app, then reconnect.';
  }
}

function stopHr() {
  clearTimeout(hrTimer);
  if (hrChar) { hrChar.removeEventListener('characteristicvaluechanged', onHr); saveMinute(); }
  hrChar = undefined;
  beats = [];
  $('bpm').textContent = $('hrv').textContent = '–';
}

/* One link. Bluetooth allows a single operation at a time, so every read, write and
   subscription goes through this queue. */
const needPick = 'This page needs permission for this data. Reload it, tap Connect and pick your WHOOP again.';
let queue = Promise.resolve();
const gatt = (job, ms = 15000) => {
  const p = queue.then(() => timeout(job(), ms));
  queue = p.catch(() => {});
  return p;
};
function timeout(promise, ms) {
  let t;
  return Promise.race([promise, new Promise((_, no) => {
    t = setTimeout(() => no(new DOMException('Timed out', 'TimeoutError')), ms);
  })]).finally(() => clearTimeout(t));
}

function explain(e) {
  if (e.name === 'NotFoundError') return device?.gatt.connected
    ? 'Connected, but this device does not share its battery level. Check you picked your WHOOP.'
    : 'No device selected.';
  if (e.name === 'SecurityError' || e.name === 'NotAllowedError')
    return 'Bluetooth access was blocked. Allow it for this site in your browser and try again.';
  if (e.name === 'TimeoutError') return 'Your WHOOP did not answer. Move it closer, close the WHOOP app and try again.';
  return 'Could not connect. Move your WHOOP closer, close the WHOOP app and try again. (' + e.message + ')';
}


function adopt(chosen) {
  if (device && device !== chosen) device.removeEventListener('gattserverdisconnected', lost);
  device = chosen;
  device.addEventListener('gattserverdisconnected', lost);
  $('name').textContent = device.name || 'WHOOP';
}

let battery;
async function readBattery() {
  battery ??= await gatt(async () => (await device.gatt.getPrimaryService('battery_service')).getCharacteristic('battery_level'));
  show(await gatt(() => battery.readValue()));
}
const onBattery = e => show(e.target.value);

// Connects once, then battery, live heart rate and history sync all run on that link.
async function connect({pick, all, limit = 20000} = {}) {
  if (busy || link()) return;
  busy = true;
  clearTimeout(retryTimer);
  paint();
  let error;
  try {
    if (pick) {
      say('Choose your WHOOP from the list.');
      const options = {optionalServices: ['battery_service', 'heart_rate', WHOOP[0]]};
      if (all) options.acceptAllDevices = true;
      else options.filters = [{namePrefix: 'WHOOP'}, {namePrefix: 'Whoop'}, ...WHOOP.map(id => ({services: [id]}))];
      adopt(await navigator.bluetooth.requestDevice(options));
    }
    say('Connecting…');
    queue = Promise.resolve();
    await timeout(device.gatt.connect(), limit);
    await readBattery();
    want = true;
  } catch (e) {
    error = explain(e);
    device?.gatt.disconnect();
  }
  busy = false;
  if (!error && !link()) error = 'Your WHOOP disconnected.';
  paint();
  if (error) { say(error); if (want) retry(error); return false; }
  (async () => {
    if (battery?.properties.notify) {
      battery.addEventListener('characteristicvaluechanged', onBattery);
      await gatt(() => battery.startNotifications()).catch(() => {});
    }
    await startHr();
    await syncSleep();
  })().catch(() => {});
  return true;
}

// Runs whenever the link drops, for any reason.
function lost() {
  battery?.removeEventListener('characteristicvaluechanged', onBattery);
  battery = strap = undefined;
  oldAsked = false;
  $('old').hidden = true;
  stopHr();
  endSync?.('lost');
  paint();
  if (busy) return;
  const ago = bat ? ' Battery read ' + span(Date.now() - bat.last[0]) + ' ago.' : '';
  say('Not connected.' + ago);
  if (want) retry('Not connected.' + ago);
}

function retry(reason) {
  clearTimeout(retryTimer);
  if (document.hidden) return; // picked up again when the page is next opened
  const delay = [1, 3, 8, 15, 30][tries++];
  if (!delay) { tries = 0; want = false; paint(); say(reason + ' Tap Reconnect when your strap is near.'); return; }
  say('Connection dropped. Reconnecting…');
  retryTimer = setTimeout(() => connect({limit: 15000}), delay * 1000);
}

function disconnect() {
  want = false;
  clearTimeout(retryTimer);
  device?.gatt.disconnect();
}

$('go').onclick = () => { stay(); tries = 0; connect({pick: !device}); };
$('all').onclick = () => connect({pick: true, all: true});
$('off').onclick = disconnect;

/* After 5 minutes without a touch, ask. With no answer in a minute, let go of the strap so it
   can keep recording and other apps can reach it. A running download is allowed to finish. */
const IDLE = 5 * 6e4, ANSWER = 6e4;
let touched = Date.now(), asked = 0;
function stay(ms = 0) {
  touched = Date.now() + ms;
  asked = 0;
  $('ask').hidden = true;
}
for (const n of ['pointerdown', 'keydown', 'scroll'])
  addEventListener(n, e => { if (Date.now() > touched && !$('ask').contains(e.target)) stay(); }, {passive: true, capture: true});
$('stay').onclick = () => stay();
$('hour').onclick = () => stay(HOUR - IDLE);
$('leave').onclick = () => { stay(); disconnect(); };
setInterval(() => {
  const now = Date.now();
  if (!link() && !want) { $('ask').hidden = true; asked = 0; return; }
  if (syncing) { if (asked) stay(); else touched = Math.max(touched, now - IDLE + 1e4); return; }
  if (now - touched < IDLE) return;
  if (!asked) { asked = now; $('ask').hidden = false; }
  const left = Math.ceil((asked + ANSWER - now) / 1000);
  if (left > 0) { $('asktime').textContent = 'Disconnecting in ' + left + ' seconds so your strap can keep recording.'; return; }
  stay();
  disconnect();
  say('Disconnected after 5 minutes without a touch.');
}, 1000);

// While connected: refresh the battery, and fetch what the strap has stored since.
setInterval(() => {
  if (!link() || busy) return;
  tries = 0; // the link has held, so later drops get the full set of retries
  if (document.hidden && !syncing) { device.gatt.disconnect(); return; }
  if (Date.now() - (bat?.last[0] || 0) > 3e5) readBattery().catch(() => {});
  if (Date.now() - syncedAt > 6e5) syncSleep();
}, 3e4);

document.addEventListener('visibilitychange', () => {
  clearTimeout(hideTimer);
  if (document.hidden) {
    if (hrChar) saveMinute();
    // Let go of the strap in the background so it keeps its own recording.
    hideTimer = setTimeout(() => { if (!syncing) device?.gatt.disconnect(); }, 6e4);
  } else if (want && !link()) { tries = 0; connect({limit: 15000}); }
});

/* Sleep: download the strap's stored seconds, then stage them on this phone. */
const STAGES = {awake: ['Awake', '#d9892b'], rem: ['REM', '#1fa389'], light: ['Light', '#6b98f2'], deep: ['Deep', '#7a4fd0']};
const wait = ms => new Promise(ok => setTimeout(ok, ms));
const hm = s => { const m = Math.round(s / 60); return (m >= 60 ? Math.floor(m / 60) + ' h ' : '') + m % 60 + ' m'; };
const sleepSay = text => { $('smsg').textContent = text; };

function drawSleep() {
  const n = nights[shown];
  $('night').hidden = !n;
  $('nav').hidden = nights.length < 2;
  $('prev').disabled = shown <= 0;
  $('next').disabled = shown >= nights.length - 1;
  if (!n) { sleepSay('No night recorded yet. Wear your strap to bed with this page closed, then open it in the morning.'); return; }
  const asleep = n.total.rem + n.total.light + n.total.deep;
  $('asleep').textContent = hm(asleep) + ' asleep';
  $('sread').textContent = stamp(n.start * 1e3) + ' to ' + clock(n.end * 1e3);
  const box = $('schart'), W = box.clientWidth, H = box.clientHeight, left = 52, row = (H - 24) / 4;
  const x = t => left + (t - n.start) / (n.end - n.start) * (W - left), keys = Object.keys(STAGES);
  box.innerHTML = W < 100 ? '' : `<svg width="${W}" height="${H}" aria-hidden="true">` +
    keys.map((k, i) => `<line x1="${left}" x2="${W}" y1="${(i + .5) * row}" y2="${(i + .5) * row}" stroke="#2f3835"/><text x="0" y="${(i + .5) * row + 4}">${STAGES[k][0]}</text>`).join('') +
    n.segments.map(([a, b, k]) => `<rect x="${x(a)}" y="${keys.indexOf(k) * row + 5}" width="${Math.max(1, x(b) - x(a))}" height="${row - 10}" rx="1.5" fill="${STAGES[k][1]}"/>`).join('') +
    `<text x="${left}" y="${H - 4}">${clock(n.start * 1e3)}</text><text x="${W}" y="${H - 4}" text-anchor="end">${clock(n.end * 1e3)}</text></svg>`;
  box.setAttribute('aria-label', 'Sleep stages: ' + keys.map(k => STAGES[k][0] + ' ' + hm(n.total[k])).join(', '));
  $('stages').innerHTML = keys.map(k => `<div><dt><i style="background:${STAGES[k][1]}"></i>${STAGES[k][0]}</dt><dd>${hm(n.total[k])}</dd></div>`).join('');
  if (!syncing && !oldAsked) sleepSay('Lowest steady heart rate ' + n.resting + ' bpm' + (n.hrv ? ', HRV about ' + n.hrv + ' ms' : '') +
    '. Stages are estimates from heart rate and movement, not WHOOP’s results.');
}
$('saved').ontoggle = () => countSaved().catch(noStore);
$('prev').onclick = () => { shown--; drawSleep(); };
$('next').onclick = () => { shown++; drawSleep(); };
new ResizeObserver(() => drawSleep()).observe($('schart'));

async function restage(firstNew) {
  let from = firstNew - 16 * 3600;
  const cut = nights.find(n => n.start < from && n.end > from);
  if (cut) from = cut.start - 3600;
  // A batch is keyed by its first second, so look slightly earlier.
  const rows = (await Sleep.store.load(from - 3600)).filter(r => r.t >= from), found = Sleep.analyse(rows);
  await Sleep.store.replaceNights(from, found);
  nights = nights.filter(n => n.start < from).concat(found);
  shown = nights.length - 1;
  await Sleep.store.saveHr(Sleep.minutes(rows)); // whole minutes, where a batch ended midway
  Sleep.store.prune(Date.now() / 1e3 - 14 * 86400).catch(() => {});
}

// Opens WHOOP's own service and returns helpers for talking to it.
async function openStrap() {
  const service = await gatt(() => device.gatt.getPrimaryService(WHOOP[0]));
  const ch = n => gatt(() => service.getCharacteristic(WHOOP[0].replace('61080001', '6108000' + n)));
  const tx = await ch(2), inputs = [await ch(3), await ch(5)], waiting = new Map();
  let seq = 0, onData = () => {};
  const handlers = inputs.map(() => {
    const read = Sleep.reader(p => {
      if (p[0] === 0x24) waiting.get(p[2])?.(p); else onData(p);
    });
    return e => { const v = e.target.value; read(new Uint8Array(v.buffer, v.byteOffset, v.byteLength)); };
  });
  for (let i = 0; i < inputs.length; i++) {
    inputs[i].addEventListener('characteristicvaluechanged', handlers[i]);
    await gatt(() => inputs[i].startNotifications());
  }
  const send = (op, body) => {
    const bytes = Sleep.command(++seq, op, body);
    return gatt(() => tx.writeValueWithResponse ? tx.writeValueWithResponse(bytes) : tx.writeValue(bytes));
  };
  return {
    send,
    listen: fn => { onData = fn; },
    async ask(op, body) {
      const reply = new Promise(ok => waiting.set(op, ok));
      try { await send(op, body); return await timeout(reply, 6000); } finally { waiting.delete(op); }
    }
  };
}

// Pages waiting on the strap. A page is about 10 seconds of data.
async function backlog(strap) {
  const p = await strap.ask(0x22, [0]), v = new DataView(p.buffer);
  if (p.length < 66) throw new Error('unexpected range reply');
  const pages = v.getUint32(14, true) - v.getUint32(18, true);
  return {seconds: (pages < 0 ? pages + 131072 : pages) * 10, clock: v.getUint32(62, true)};
}

// Resolves 'done', 'stopped', 'lost', 'stalled' or 'format'.
async function download(strap, strapNow) {
  const now = Math.round(Date.now() / 1e3), shift = Math.abs(now - strapNow) > 60 ? now - strapNow : 0;
  const began = Date.now();
  let batch = [], first, newest = 0, known = 0, unknown = 0, moved = Date.now(), retries = 0, over = false, chain = Promise.resolve();
  const finished = new Promise(ok => { endSync = why => { over = true; ok(why); }; });
  const keep = async () => {
    const rows = batch;
    batch = [];
    if (rows.length) { await Sleep.store.save(rows); first = Math.min(first ?? Infinity, rows[0].t); }
  };
  strap.listen(p => {
    if (over) return;
    if (p[0] === 0x2F) {
      moved = Date.now(); retries = 0;
      const row = Sleep.decodeRow(p);
      if (!row) { if (p[1] !== 25) unknown++; return; } // 25: optical bursts, not needed
      known++;
      const reached = row.t >= strapNow - 2;
      row.t += shift;
      batch.push(row);
      newest = row.t;
      if (known % 20 === 0) {
        const speed = known / ((Date.now() - began) / 1e3);
        sleepSay('Downloaded up to ' + stamp(newest * 1e3) + '. About ' + span(Math.max(6e4, (now - newest) / speed * 1e3)) + ' left. Keep the screen on.');
      }
      if (reached) { over = true; chain = chain.then(keep).then(() => endSync('done'), () => endSync('storage')); }
    } else if (p[0] === 0x31 && p[2] === 2 && p.length >= 21) {
      moved = Date.now();
      // Confirming lets the strap forget this batch, so only after it is safely stored,
      // and never when the records are in a format this page cannot read.
      if (unknown && !known) { endSync('format'); return; }
      const token = p.slice(13, 21);
      chain = chain.then(async () => {
        try { await keep(); } catch { endSync('storage'); return; }
        if (!over) await strap.send(0x17, [1, ...token]);
      }).catch(() => endSync('lost'));
    } else if (p[0] === 0x31 && p[2] === 3) {
      chain = chain.then(keep).then(() => endSync('done'), () => endSync('storage'));
    }
  });
  const dog = setInterval(async () => {
    if (over || Date.now() - moved < 12000) return;
    if (retries++ >= 3) { endSync('stalled'); return; }
    moved = Date.now();
    await chain;
    batch = []; // the strap resends anything not confirmed
    try { await strap.send(0x14, [0]); await wait(1000); if (!over) await strap.send(0x16, [0]); } catch { endSync('lost'); }
  }, 3000);
  strap.send(0x16, [0]).catch(() => endSync('lost'));
  const why = await finished;
  clearInterval(dog);
  strap.listen(() => {});
  await chain.catch(() => {});
  if (why !== 'done') await keep().catch(() => {});
  if (device?.gatt.connected) await strap.send(0x14, [0]).catch(() => {});
  return {why, first, newest, known};
}


/* Sync runs by itself after connecting and every 10 minutes. choice: 'all' or 'fresh',
   from the buttons shown when the strap holds a long backlog. */
let pendingFrom = Infinity;
async function syncSleep(choice) {
  if (syncing || !link() || (oldAsked && !choice)) return;
  syncing = true;
  $('old').hidden = true;
  paint();
  let lock, message;
  try {
    strap ??= await openStrap();
    const stored = await backlog(strap);
    if (choice === 'fresh') {
      await strap.ask(0x19, [254, 254, 254, 254, 254, 254, 254, 254, 0]);
      await wait(1500);
      message = (await backlog(strap)).seconds < 600 ? 'Old data deleted. Wear your strap to bed with this page closed, then open it in the morning.'
        : 'Your strap did not delete the old data. Nothing else was changed.';
      oldAsked = false;
      return;
    }
    if (choice === 'all') { save('whoop.all', true); oldAsked = false; }
    if (stored.seconds > 16 * 3600 && !load('whoop.all')) {
      oldAsked = true;
      $('old').hidden = false;
      message = 'Your strap may hold about ' + span(stored.seconds * 1e3) + ' of data. It sends the oldest first, so downloading everything could take ' +
        span(stored.seconds / 15 * 1e3) + '. Or delete it and start fresh. Deleting cannot be undone.';
      return;
    }
    lock = await navigator.wakeLock?.request('screen').catch(() => {});
    if (stored.seconds > 1200) sleepSay('Downloading…');
    const result = await download(strap, stored.clock);
    if (result.why === 'done') save('whoop.all', false);
    if (result.first) {
      navigator.storage?.persist?.().catch(() => {});
      pendingFrom = Math.min(pendingFrom, result.first);
      // Restaging a night takes a moment, so small top-ups wait until there is half an hour of new data.
      if (result.newest - pendingFrom > 1800 || result.why !== 'done') { await restage(pendingFrom); pendingFrom = Infinity; }
      await loadHr();
    }
    const upTo = result.newest ? ' Saved up to ' + stamp(result.newest * 1e3) + '.' : '';
    message = {
      done: nights.length ? '' : 'Up to date at ' + clock(Date.now()) + '. No sleep of 2 hours or more found yet.',
      stopped: 'Sync paused.' + upTo, lost: 'Your strap disconnected.' + upTo + ' It carries on when reconnected.', stalled: 'Your strap stopped sending.' + upTo,
      storage: 'This browser could not save the data, so the strap was not told to clear it. Free up space and try again.',
      format: 'Your strap stores data in a format this page cannot read. Nothing was deleted.'
    }[result.why];
  } catch (e) {
    if (link()) strap = undefined;
    message = e.name === 'SecurityError' ? needPick
      : 'Sync did not work: ' + (e.name === 'TimeoutError' ? 'the strap did not answer' : e.message) + '. It tries again in 10 minutes.';
  } finally {
    lock?.release().catch(() => {});
    syncing = false;
    endSync = undefined;
    syncedAt = Date.now();
    drawSleep();
    if (message) sleepSay(message);
    paint();
  }
}
$('sync').onclick = () => syncing ? endSync?.('stopped') : syncSleep();
$('oldall').onclick = () => syncSleep('all');
// Destructive buttons need a second tap within 5 seconds.
function twice(id, text, sure, act) {
  let at = 0;
  $(id).onclick = () => {
    const ok = Date.now() - at < 5000;
    at = ok ? 0 : Date.now();
    $(id).textContent = ok ? text : sure;
    if (ok) act(); else setTimeout(() => { $(id).textContent = text; }, 5000);
  };
}
twice('oldskip', 'Delete old data and start fresh', 'Tap again to delete permanently', () => syncSleep('fresh'));
twice('clear', 'Delete everything saved', 'Tap again to delete, including your journal', async () => {
  try { localStorage.removeItem('whoop.cycle'); } catch {}
  if (syncing) { $('kept').textContent = 'Pause the sync first.'; return; }
  hr = []; live = []; nights = []; bat = null; pendingFrom = Infinity;
  save('whoop.bat', bat);
  await Sleep.store.clear().catch(noStore);
  paint(); drawSleep(); drawHr();
  await Journal.load();
  countSaved().catch(noStore);
});

async function start() {
  paint();
  if (bat) say('Not connected. Battery read ' + span(Date.now() - bat.last[0]) + ' ago.');
  drawSleep();
  drawHr();
  if (!navigator.bluetooth) {
    $('go').hidden = $('all').hidden = true;
    say(!isSecureContext ? 'Bluetooth needs a secure page. Open this site over https.'
      : /iP(hone|ad|od)/.test(navigator.userAgent) || (/Mac/.test(navigator.platform) && navigator.maxTouchPoints > 1)
      ? 'iPhone browsers such as Safari and Chrome cannot use Bluetooth. Open this page in the Bluefy app instead.'
      : 'This browser cannot use Bluetooth. Open this page in Chrome on Android.');
  }
  try {
    // Nights from earlier versions of this page.
    const old = load('whoop.sleep');
    if (Array.isArray(old)) {
      await Sleep.store.put('nights', old.filter(n => Number.isFinite(n?.start) && Array.isArray(n.segments) && n.total));
      localStorage.removeItem('whoop.sleep');
    }
    const older = load('whoop.hr');
    if (Array.isArray(older)) {
      await Sleep.store.saveHr(older.filter(m => Array.isArray(m) && m.length === 5 && m.every(Number.isFinite)).map(([t, sum, n, lo, hi]) => ({t, sum, n, lo, hi})));
      localStorage.removeItem('whoop.hr');
    }
    nights = await Sleep.store.all('nights');
    shown = nights.length - 1;
    drawSleep();
    await loadHr();
  } catch { noStore(); }
  // Reconnect by itself where the browser remembers the strap.
  const known = await navigator.bluetooth?.getDevices?.().catch(() => []);
  const found = known?.find(d => /whoop/i.test(d.name)) || (known?.length === 1 ? known[0] : undefined);
  if (!found || busy || device) return;
  adopt(found);
  if (!await connect({limit: 6000})) { found.removeEventListener('gattserverdisconnected', lost); device = undefined; paint(); }
}

return {start, twice, clock, hm, segments, nights: () => nights, hr: () => hr, onChange: fn => { changed = fn; }};
})();
