'use strict';

(() => {
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const pad = n => String(n).padStart(2, '0');
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  function svgEl(name, attrs) {
    const el = document.createElementNS(SVG_NS, name);
    for (const k in attrs) el.setAttribute(k, attrs[k]);
    return el;
  }

  // ---------- zone-aware clock parts ----------
  const formatters = new Map();
  function partsFormatter(tz) {
    const key = tz || '';
    if (formatters.has(key)) return formatters.get(key);
    const opts = { weekday: 'short', hour: 'numeric', minute: 'numeric', second: 'numeric', hourCycle: 'h23' };
    let f;
    try {
      f = new Intl.DateTimeFormat('en-GB', tz ? { ...opts, timeZone: tz } : opts);
    } catch { // a zone this browser does not know
      f = new Intl.DateTimeFormat('en-GB', opts);
    }
    formatters.set(key, f);
    return f;
  }
  function clockParts(epoch, tz) {
    const out = { day: 0, hour: 0, minute: 0, second: 0 };
    for (const p of partsFormatter(tz).formatToParts(new Date(epoch * 1000))) {
      if (p.type === 'weekday') out.day = Math.max(0, WEEKDAYS.indexOf(p.value));
      else if (p.type === 'hour') out.hour = Number(p.value) % 24;
      else if (p.type === 'minute') out.minute = Number(p.value);
      else if (p.type === 'second') out.second = Number(p.value);
    }
    return out;
  }
  function hhmm(epoch, tz) {
    const p = clockParts(epoch, tz);
    return `${pad(p.hour)}:${pad(p.minute)}`;
  }

  const dateFormatters = new Map();
  function todayIn(tz) {
    const key = tz || '';
    let f = dateFormatters.get(key);
    if (!f) {
      const opts = { year: 'numeric', month: '2-digit', day: '2-digit' };
      try {
        f = new Intl.DateTimeFormat('en-CA', tz ? { ...opts, timeZone: tz } : opts);
      } catch {
        f = new Intl.DateTimeFormat('en-CA', opts);
      }
      dateFormatters.set(key, f);
    }
    return f.format(new Date());
  }

  // ---------- gauge ----------
  let gaugeSvg = null;
  const ARC = 'M20,110 A90,90 0 0 1 200,110';

  function polar(value, r) {
    const a = (180 - value / 4 * 180) * Math.PI / 180;
    return [110 + r * Math.cos(a), 110 - r * Math.sin(a)];
  }

  function buildGauge(host) {
    host.innerHTML = '';
    const svg = svgEl('svg', { viewBox: '0 0 220 128', role: 'img' });
    svg.appendChild(svgEl('path', { class: 'gauge-arc', d: ARC, fill: 'none' }));
    svg.appendChild(svgEl('path', { class: 'gauge-fill', d: ARC, fill: 'none' }));
    for (let v = 0; v <= 4; v++) {
      const [x1, y1] = polar(v, 90);
      const [x2, y2] = polar(v, 98);
      const [lx, ly] = polar(v, 108);
      svg.appendChild(svgEl('line', { class: 'gauge-tick', x1, y1, x2, y2 }));
      const label = svgEl('text', { class: 'gauge-label', x: lx, y: ly, 'text-anchor': 'middle' });
      label.textContent = `${v}×`;
      svg.appendChild(label);
    }
    const needle = svgEl('line', { class: 'gauge-needle', x1: 110, y1: 110, x2: 110, y2: 26 });
    needle.style.transformOrigin = '110px 110px';
    svg.appendChild(needle);
    svg.appendChild(svgEl('circle', { class: 'gauge-pivot', cx: 110, cy: 110, r: 3 }));
    svg.appendChild(svgEl('text', { class: 'gauge-value', x: 110, y: 100, 'text-anchor': 'middle' }));
    host.appendChild(svg);
    return svg;
  }

  function drawGauge() {
    const host = document.getElementById('gauge');
    if (!host) return;
    const raw = host.dataset.value;
    const value = raw === undefined || raw === '' ? NaN : Number(raw);
    if (!Number.isFinite(value)) {
      if (gaugeSvg && host.contains(gaugeSvg)) host.innerHTML = '';
      gaugeSvg = null;
      return;
    }
    if (!gaugeSvg || !host.contains(gaugeSvg)) gaugeSvg = buildGauge(host);
    const label = host.dataset.label || `${value}×`;
    const v = clamp(value, 0, 4);
    gaugeSvg.setAttribute('aria-label', `Leverage ${label} on a 0 to 4 scale`);

    const fill = gaugeSvg.querySelector('.gauge-fill');
    let len = 0;
    try { len = fill.getTotalLength(); } catch { len = 0; }
    if (!len) len = Math.PI * 90;
    fill.setAttribute('stroke-dasharray', String(len));
    fill.setAttribute('stroke-dashoffset', String(len * (1 - v / 4)));

    gaugeSvg.querySelector('.gauge-needle').style.transform = `rotate(${-90 + v / 4 * 180}deg)`;
    gaugeSvg.querySelector('.gauge-value').textContent = label;

    let over = gaugeSvg.querySelector('.gauge-over');
    if (value > 4) {
      if (!over) {
        over = svgEl('text', { class: 'gauge-over', x: 200, y: 124, 'text-anchor': 'end' });
        over.textContent = '+ beyond scale';
        gaugeSvg.appendChild(over);
      }
    } else if (over) {
      over.remove();
    }
  }

  // ---------- readout tween ----------
  const tweens = new WeakMap(); // element -> { value, raf, final }
  const lastValues = []; // by readout position: app.js rebuilds the elements on every render
  const running = new Set();
  const TWEEN_MS = 500;

  function fmtNum(v, kind) {
    if (kind === 'secs') return fmtDur(Math.max(0, v));
    if (kind === 'x') return v.toFixed(2) + '×';
    return String(Math.round(v));
  }

  function tweenNums() {
    // Readouts replaced by a repaint keep no tween alive.
    for (const el of running) {
      if (el.isConnected) continue;
      const t = tweens.get(el);
      if (t && t.raf) cancelAnimationFrame(t.raf);
      running.delete(el);
    }
    const host = document.getElementById('readouts');
    if (!host) return;
    const still = (typeof reducedMotion === 'function' && reducedMotion())
      || document.body.classList.contains('calm');
    host.querySelectorAll('.k-num[data-tween]').forEach((el, idx) => {
      const target = Number(el.dataset.tween);
      if (!Number.isFinite(target)) return;
      const prev = tweens.get(el);
      const wasRunning = Boolean(prev && prev.raf);
      if (wasRunning) cancelAnimationFrame(prev.raf);
      // Mid-tween the text is a frame, not the truth app.js wrote.
      const final = wasRunning ? prev.final : el.textContent;
      const from = prev ? prev.value : (lastValues[idx] ?? 0);
      lastValues[idx] = target;
      const t = { value: target, raf: 0, final };
      tweens.set(el, t);
      running.delete(el);
      if (still || from === target) {
        el.textContent = final;
        return;
      }
      const kind = el.dataset.fmt;
      const start = performance.now();
      running.add(el);
      const step = now => {
        const p = Math.min(1, (now - start) / TWEEN_MS);
        if (p >= 1) {
          el.textContent = final;
          t.raf = 0;
          running.delete(el);
          return;
        }
        const eased = 1 - (1 - p) ** 3;
        el.textContent = fmtNum(from + (target - from) * eased, kind);
        t.raf = requestAnimationFrame(step);
      };
      t.raf = requestAnimationFrame(step);
    });
  }

  // ---------- rhythm heatmap ----------
  function drawRhythm(days) {
    const grid = document.getElementById('rhythm-grid');
    const panel = document.getElementById('rhythm');
    if (!grid) return;
    const cells = new Array(7 * 24).fill(0);
    for (const row of Array.isArray(days) ? days : []) {
      for (const b of row.blocks || []) {
        const s = Number(b[0]), e = Number(b[1]);
        if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) continue;
        // One formatter call per local hour; every 600 s step inside it lands in the same cell.
        let left = 0, cell = 0;
        for (let t = s; t < e; t += 600, left -= 600) {
          if (left <= 0) {
            const p = clockParts(t, row.tz);
            cell = p.day * 24 + p.hour;
            left = 3600 - (p.minute * 60 + p.second);
          }
          cells[cell] += Math.min(600, e - t);
        }
      }
    }
    let max = 0, maxAt = 0;
    cells.forEach((v, i) => { if (v > max) { max = v; maxAt = i; } });

    let html = '';
    const totals = [];
    for (let d = 0; d < 7; d++) {
      let row = `<div class="rhythm-row"><span class="rhythm-day k-mono">${WEEKDAYS[d]}</span>`;
      let total = 0;
      for (let h = 0; h < 24; h++) {
        const v = cells[d * 24 + h];
        total += v;
        const level = v > 0 && max > 0 ? Math.min(4, Math.ceil(v / max * 4)) : 0;
        row += `<i class="rhythm-cell" data-level="${level}" title="${WEEKDAYS[d]} ${pad(h)}:00 · ${esc(fmtDur(v))}"></i>`;
      }
      totals.push(total);
      html += row + '</div>';
    }
    html += '<div class="rhythm-hours"><span></span><span class="rhythm-hour">0</span><span class="rhythm-hour">6</span>'
      + '<span class="rhythm-hour">12</span><span class="rhythm-hour">18</span></div>';
    html += '<ul class="k-sr">' + totals.map((t, d) => `<li>${WEEKDAYS[d]}: ${esc(fmtDur(t))}</li>`).join('') + '</ul>';
    grid.innerHTML = html;

    if (panel) {
      panel.setAttribute('aria-label', max > 0
        ? `Rhythm: busiest ${WEEKDAYS[Math.floor(maxAt / 24)]} ${pad(maxAt % 24)}:00, ${fmtDur(max)}`
        : 'Rhythm: no work in this range');
    }
  }

  // ---------- day tapes ----------
  function minuteOfDay(epoch, tz) {
    const p = clockParts(epoch, tz);
    return p.hour * 60 + p.minute;
  }

  function drawTapes() {
    const table = document.getElementById('days-table');
    if (!table || typeof allDayRows === 'undefined') return;
    table.querySelectorAll('.tape[data-date]').forEach(tape => {
      const date = tape.dataset.date;
      const tz = tape.dataset.tz || undefined;
      const rows = allDayRows.filter(r => r.date === date);
      let segs = '';
      let first = Infinity, last = -Infinity, n = 0;
      for (const r of rows) {
        for (const b of r.blocks || []) {
          const s = Number(b[0]), e = Number(b[1]);
          if (!Number.isFinite(s) || !Number.isFinite(e)) continue;
          const x = minuteOfDay(s, tz);
          const w = Math.max(1, Math.min(1440 - x, (e - s) / 60));
          segs += `<rect class="tape-seg" data-pid="${esc(r.project_id)}" x="${x}" y="1" width="${w}" height="8">`
            + `<title>${esc(r.project)} ${hhmm(s, tz)}–${hhmm(e, tz)}</title></rect>`;
          if (s < first) first = s;
          if (e > last) last = e;
          n++;
        }
      }
      let rules = '';
      for (const x of [0, 360, 720, 1080, 1440]) rules += `<line class="tape-rule" x1="${x}" y1="0" x2="${x}" y2="10"></line>`;
      const now = date === todayIn(tz)
        ? (m => `<line class="tape-now" x1="${m}" y1="0" x2="${m}" y2="10"></line>`)(minuteOfDay(Date.now() / 1000, tz))
        : '';
      tape.innerHTML = `<svg viewBox="0 0 1440 10" preserveAspectRatio="none" aria-hidden="true">${rules}${segs}${now}</svg>`;
      tape.setAttribute('aria-label', n
        ? `Worked from ${hhmm(first, tz)} to ${hhmm(last, tz)}, ${n} blocks`
        : 'No blocks');
    });
  }

  // Only the now mark moves, one attribute pair per minute.
  setInterval(() => {
    document.querySelectorAll('#days-table .tape[data-date] .tape-now').forEach(line => {
      const tz = line.closest('.tape').dataset.tz || undefined;
      const m = String(minuteOfDay(Date.now() / 1000, tz));
      line.setAttribute('x1', m);
      line.setAttribute('x2', m);
    });
  }, 60000);

  function hotRow(target) {
    const tr = target && target.closest ? target.closest('tr.day-row[data-pid]') : null;
    if (!tr || typeof allDayRows === 'undefined') return null;
    const row = allDayRows[Number(tr.dataset.i)];
    return row ? { tr, pid: tr.dataset.pid, date: row.date } : null;
  }
  function setHot(hit, on) {
    const tape = document.querySelector(`#days-table .tape[data-date="${CSS.escape(hit.date)}"]`);
    if (!tape) return;
    tape.querySelectorAll(`.tape-seg[data-pid="${CSS.escape(hit.pid)}"]`)
      .forEach(seg => seg.classList.toggle('is-hot', on));
  }
  const tbody = document.querySelector('#days-table tbody');
  if (tbody) {
    const enter = e => { const hit = hotRow(e.target); if (hit) setHot(hit, true); };
    const leave = e => {
      const hit = hotRow(e.target);
      if (!hit || (e.relatedTarget && hit.tr.contains(e.relatedTarget))) return;
      setHot(hit, false);
    };
    tbody.addEventListener('mouseover', enter);
    tbody.addEventListener('mouseout', leave);
    tbody.addEventListener('focusin', enter);
    tbody.addEventListener('focusout', leave);
  }

  // ---------- wiring ----------
  document.addEventListener('worklog:render', e => {
    drawGauge();
    tweenNums();
    drawRhythm(e.detail && e.detail.days);
  });
  document.addEventListener('worklog:days', e => drawTapes(e.detail && e.detail.groups));

  const gaugeHost = document.getElementById('gauge');
  if (gaugeHost && gaugeHost.dataset.value !== undefined) drawGauge();

  window.__wl = { gauge: drawGauge, tapes: drawTapes, rhythm: drawRhythm, tween: tweenNums };
})();
