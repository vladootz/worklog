'use strict';

// Worklog instruments on top of KitViz (vendor/kit/kit-viz.js): the gauge, the readout tween and the
// rhythm heatmap are the kit's; the day tapes and the zone maths of the work log stay here.
(() => {
  const pad = n => String(n).padStart(2, '0');

  // ---------- zone-aware clock parts ----------
  function hhmm(epoch, tz) {
    const p = KitViz.clock(epoch, tz);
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
  function drawGauge() {
    const host = document.getElementById('gauge');
    if (!host) return;
    const raw = host.dataset.value;
    const label = host.dataset.label || `${raw}×`;
    KitViz.gauge(host, { value: raw, label }, {
      max: 4,
      tickLabel: v => `${v}×`,
      ariaLabel: `Leverage ${label} on a 0 to 4 scale`,
      over: '+ beyond scale',
    });
  }

  // ---------- readout tween ----------
  function fmtNum(v, kind) {
    if (kind === 'secs') return fmtDur(Math.max(0, v));
    if (kind === 'x') return v.toFixed(2) + '×';
    return String(Math.round(v));
  }
  function tweenNums() {
    KitViz.tween(document.getElementById('readouts'), { fmt: fmtNum });
  }

  // ---------- rhythm heatmap ----------
  function drawRhythm(days) {
    const grid = document.getElementById('rhythm-grid');
    if (!grid) return;
    const intervals = [];
    for (const row of Array.isArray(days) ? days : []) {
      for (const b of row.blocks || []) intervals.push([b[0], b[1], row.tz]);
    }
    KitViz.heatmap(grid, { cells: KitViz.hourCells(intervals) }, {
      fmt: fmtDur,
      title: 'Rhythm',
      emptyLabel: 'no work in this range',
      panel: document.getElementById('rhythm'),
    });
  }

  // ---------- day tapes ----------
  function minuteOfDay(epoch, tz) {
    const p = KitViz.clock(epoch, tz);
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
