/* WHOOP 4.0 history decoding and sleep staging.
   Protocol facts and stage rules ported from Atria, (c) 2026 adidshaft, MIT License.
   See THIRD_PARTY_NOTICES.txt. Differences from Atria are marked "Ours". */
const Sleep = (() => {
  /* Frames: AA | length u16 | crc8(length) | inner | crc32(inner) */
  const TABLE = Uint32Array.from({length: 256}, (_, n) => {
    for (let k = 0; k < 8; k++) n = n & 1 ? 0xEDB88320 ^ (n >>> 1) : n >>> 1;
    return n;
  });
  const crc32 = b => {
    let c = -1;
    for (const x of b) c = TABLE[(c ^ x) & 255] ^ (c >>> 8);
    return (c ^ -1) >>> 0;
  };
  const crc8 = b => {
    let c = 0;
    for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = (c & 128 ? (c << 1) ^ 7 : c << 1) & 255; }
    return c;
  };
  const view = b => new DataView(b.buffer, b.byteOffset, b.byteLength);

  function encode(inner) {
    const out = new Uint8Array(inner.length + 8), v = view(out), n = inner.length + 4;
    out[0] = 0xAA;
    v.setUint16(1, n, true);
    out[3] = crc8(out.subarray(1, 3));
    out.set(inner, 4);
    v.setUint32(n, crc32(inner), true);
    return out;
  }
  const command = (seq, op, body) => encode(Uint8Array.from([0x23, seq & 255, op, ...body]));

  // Rebuilds frames that Bluetooth split across notifications.
  function reader(onInner) {
    let buf = new Uint8Array(0);
    return chunk => {
      const joined = new Uint8Array(buf.length + chunk.length);
      joined.set(buf); joined.set(chunk, buf.length);
      buf = joined;
      for (;;) {
        const start = buf.indexOf(0xAA);
        if (start < 0) { buf = new Uint8Array(0); return; }
        buf = buf.subarray(start);
        if (buf.length < 4) return;
        const n = buf[1] | buf[2] << 8;
        if (crc8(buf.subarray(1, 3)) !== buf[3] || n < 5 || n > 4096) { buf = buf.subarray(1); continue; }
        if (buf.length < n + 4) return;
        const inner = buf.slice(4, n);
        const good = crc32(inner) === view(buf).getUint32(n, true);
        buf = buf.subarray(good ? n + 4 : 1);
        if (good) onInner(inner);
      }
    };
  }

  // One stored second, record version 24.
  function decodeRow(p) {
    if (p[0] !== 0x2F || p[1] !== 24 || p.length < 70) return null;
    const v = view(p), t = v.getUint32(7, true);
    if (t < 1.5e9 || t > 2.2e9) return null;
    const rr = [];
    for (let i = 0; i < Math.min(p[18], 4); i++) {
      const ms = v.getUint16(19 + 2 * i, true);
      if (ms >= 300 && ms <= 2000) rr.push(ms);
    }
    return {t, hr: p[17], rr, x: v.getFloat32(36, true), y: v.getFloat32(40, true), z: v.getFloat32(44, true), worn: p[51] > 0};
  }

  const mean = a => a.reduce((s, x) => s + x, 0) / a.length;
  const median = a => { const s = [...a].sort((p, q) => p - q); return s[s.length >> 1]; };
  const goodHr = r => r.worn && r.hr >= 25 && r.hr <= 220;
  const goodG = r => { const m = Math.hypot(r.x, r.y, r.z); return m >= .5 && m <= 1.5; };
  function below(rows, t) { // first index with rows[i].t >= t
    let lo = 0, hi = rows.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (rows[m].t < t) lo = m + 1; else hi = m; }
    return lo;
  }
  const between = (rows, a, b) => rows.slice(below(rows, a), below(rows, b));

  /* Ours: find sleep as long stretches where the wrist angle holds within 5 degrees for
     5 minutes or more (the published van Hees approach) and heart rate is near resting. */
  function findSleeps(rows) {
    const bins = [];
    for (const r of rows) {
      if (!goodHr(r) || !goodG(r)) continue;
      const t = Math.floor(r.t / 5) * 5;
      if (bins.at(-1)?.t !== t) bins.push({t, a: [], hr: r.hr});
      bins.at(-1).a.push(Math.atan2(r.z, Math.hypot(r.x, r.y)) * 180 / Math.PI);
    }
    for (const b of bins) b.a = median(b.a);
    const still = [];
    let from = 0;
    for (let i = 1; i <= bins.length; i++) {
      if (i < bins.length && Math.abs(bins[i].a - bins[i - 1].a) <= 5 && bins[i].t - bins[i - 1].t <= 90) continue;
      if (bins[i - 1].t - bins[from].t >= 300) still.push({a: bins[from].t, b: bins[i - 1].t + 5, hr: median(bins.slice(from, i).map(b => b.hr))});
      from = i;
    }
    if (!still.length) return [];
    const spans = [];
    for (const s of still) {
      // Compare with the calmest stretch within 12 hours, so each night has its own baseline.
      const calm = Math.min(...still.filter(o => Math.abs(o.a - s.a) < 43200).map(o => o.hr));
      if (s.hr > calm + 18) continue;
      const last = spans.at(-1);
      if (last && s.a - last.b < 3600) { last.b = s.b; last.still += s.b - s.a; }
      else spans.push({a: s.a, b: s.b, still: s.b - s.a});
    }
    return spans.filter(s => s.b - s.a >= 7200 && s.still / (s.b - s.a) >= .5);
  }

  const rmssd = rows => {
    const d = [];
    let last;
    for (const r of rows) for (const ms of r.rr) { if (last) d.push((ms - last) ** 2); last = ms; }
    return d.length ? Math.sqrt(mean(d)) : null;
  };

  // Atria's per-epoch rules, night version.
  function classify(f, nightRmssd) {
    const {delta, trend, sd, still, move, progress} = f;
    if (delta >= 18 || (trend >= 7 && sd >= 4)) return 'awake';
    if (still === null ? delta >= 13 || trend >= 5 : still < .55 || move > .35) return 'awake';
    if (still !== null && still < .7 && sd >= 6) return 'awake';
    if ((progress < .06 || progress > .94) && delta >= 10) return 'awake';
    if (progress >= .18 && progress <= .88 && delta >= 2 && delta <= 12 && sd >= 3.2 && trend > -1) return 'rem';
    if (f.rmssd !== null && nightRmssd !== null && f.rmssd > nightRmssd * 1.2 &&
        progress >= .15 && progress <= .91 && delta >= 1 && delta <= 14 && sd >= 2.4 && trend > -1.5) return 'rem';
    if (delta <= 2 && trend <= 1.5 && sd <= 3.5) {
      if (still !== null || f.rmssd === null || nightRmssd === null) return 'deep';
      return trend <= 1 && sd <= 3 && f.rmssd < nightRmssd ? 'deep' : 'light';
    }
    // Ours: Atria shows its looser "slow wave" band (delta <= 7) as deep. That would label
    // most of a calm night deep, so it counts as light here.
    return 'light';
  }

  function stageNight(rows, a, b) {
    const hr = between(rows, a, b).filter(goodHr);
    if (hr.length < (b - a) / 60 * 6) return null;
    const resting = hr.map(r => r.hr).sort((p, q) => p - q)[Math.floor(hr.length * .05)];
    const smooth = (center, sigma) => {
      let s = 0, w = 0;
      for (let i = below(hr, center - 3 * sigma); i < hr.length && hr[i].t <= center + 3 * sigma; i++) {
        const k = Math.exp(-.5 * ((hr[i].t - center) / sigma) ** 2);
        s += hr[i].hr * k; w += k;
      }
      return s / w;
    };
    const features = [];
    for (let t = a; t + 30 <= b; t += 30) {
      const here = between(hr, t, t + 30);
      if (!here.length) continue;
      const near = between(hr, t - 285, t + 315).map(r => r.hr), m = mean(near);
      const g = between(rows, t, t + 30).filter(goodG), moves = [];
      for (let i = 1; i < g.length; i++) if (g[i].t - g[i - 1].t <= 5) moves.push(Math.hypot(g[i].x - g[i - 1].x, g[i].y - g[i - 1].y, g[i].z - g[i - 1].z));
      const enough = moves.length >= 10, beats = here.reduce((n, r) => n + r.rr.length, 0);
      features.push({
        t, progress: (t - a) / (b - a),
        delta: mean(here.map(r => r.hr)) - resting,
        trend: smooth(t + 15, 120) - smooth(t + 15, 600),
        sd: Math.sqrt(mean(near.map(x => (x - m) ** 2))),
        still: enough ? moves.filter(d => d <= .05).length / moves.length : null,
        move: enough ? mean(moves) : 0,
        rmssd: beats >= 15 ? rmssd(here) : null
      });
    }
    const known = features.map(f => f.rmssd).filter(x => x !== null);
    const nightRmssd = known.length ? median(known) : null;
    const segments = [], total = {awake: 0, rem: 0, light: 0, deep: 0};
    for (const f of features) {
      const s = classify(f, nightRmssd), last = segments.at(-1);
      total[s] += 30;
      if (last && last[2] === s && last[1] === f.t) last[1] += 30; else segments.push([f.t, f.t + 30, s]);
    }
    return {start: a, end: b, segments, total, resting, hrv: nightRmssd === null ? null : Math.round(nightRmssd)};
  }

  function analyse(input) {
    const rows = [...input].sort((a, b) => a.t - b.t).filter((r, i, all) => !i || r.t !== all[i - 1].t);
    return findSleeps(rows).map(s => stageNight(rows, s.a, s.b)).filter(Boolean);
  }

  // Heart rate per minute: {t: minute in ms, sum, n, lo, hi}.
  function minutes(rows) {
    const out = new Map();
    for (const r of rows) {
      if (!goodHr(r)) continue;
      const t = Math.floor(r.t / 60) * 6e4, m = out.get(t);
      if (m) { m.sum += r.hr; m.n++; m.lo = Math.min(m.lo, r.hr); m.hi = Math.max(m.hi, r.hr); }
      else out.set(t, {t, sum: r.hr, n: 1, lo: r.hr, hi: r.hr});
    }
    return [...out.values()];
  }

  /* IndexedDB "whoop". batches: raw strap seconds, one record per download batch.
     hr: one record per minute, from live heart rate and from the strap's history.
     nights: staged sleep. journal: one record per local day. trackers: the user's own. */
  const ALL = ['batches', 'hr', 'nights', 'journal', 'trackers'];
  let opening;
  const open = () => opening ??= new Promise((yes, no) => {
    const q = indexedDB.open('whoop', 3), fail = e => { opening = undefined; no(e); };
    q.onupgradeneeded = () => {
      const keys = {batches: 'id', hr: 't', nights: 'start', journal: 'day', trackers: 'id'};
      for (const name in keys)
        if (!q.result.objectStoreNames.contains(name)) q.result.createObjectStore(name, {keyPath: keys[name]});
    };
    q.onsuccess = () => {
      const drop = () => { opening = undefined; };
      q.result.onversionchange = () => { q.result.close(); drop(); };
      q.result.onclose = drop;
      yes(q.result);
    };
    q.onblocked = () => fail(new Error('Close other tabs of this page'));
    q.onerror = () => fail(q.error);
  });
  async function work(names, mode, job) {
    const db = await open();
    return new Promise((yes, no) => {
      const tx = db.transaction(names, mode), q = job(n => tx.objectStore(n));
      tx.oncomplete = () => yes(q?.result);
      tx.onabort = tx.onerror = () => no(tx.error || new Error('Storage failed'));
    });
  }
  // The same minute can arrive live and from the strap: keep whichever saw more of it.
  const merge = (s, list) => {
    for (const m of list) {
      const q = s.get(m.t);
      q.onsuccess = () => { if (!(q.result?.n > m.n)) s.put(m); };
    }
  };
  const store = {
    save: rows => work(['batches', 'hr'], 'readwrite', s => { s('batches').put({id: rows[0].t, rows}); merge(s('hr'), minutes(rows)); }),
    load: async from => (await work(['batches'], 'readonly', s => s('batches').getAll(IDBKeyRange.lowerBound(from)))).flatMap(b => b.rows),
    prune: before => work(['batches'], 'readwrite', s => { s('batches').delete(IDBKeyRange.upperBound(before)); }),
    saveHr: list => work(['hr'], 'readwrite', s => { merge(s('hr'), list); }),
    loadHr: from => work(['hr'], 'readonly', s => s('hr').getAll(IDBKeyRange.lowerBound(from))),
    countHr: () => work(['hr'], 'readonly', s => s('hr').count()),
    all: name => work([name], 'readonly', s => s(name).getAll()),
    put: (name, list) => work([name], 'readwrite', s => { for (const r of list) s(name).put(r); }),
    remove: (name, key) => work([name], 'readwrite', s => { s(name).delete(key); }),
    replaceNights: (from, list) => work(['nights'], 'readwrite', s => {
      s('nights').delete(IDBKeyRange.lowerBound(from));
      for (const n of list) s('nights').put(n);
    }),
    clear: () => work(ALL, 'readwrite', s => { for (const name of ALL) s(name).clear(); })
  };

  return {encode, command, reader, decodeRow, analyse, minutes, store};
})();
if (typeof module !== 'undefined') module.exports = Sleep;
