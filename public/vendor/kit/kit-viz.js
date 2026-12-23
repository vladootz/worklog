'use strict';

// kit-viz.js: hand-rolled SVG instruments. One global, KitViz. No dependencies.
// bars(el, data, opts)   stacked bars with fold, legend, drill, rise, keyboard
// line(el, data, opts)   line chart or sparkline, dash patterns per series
// gauge(el, data, opts)  half-dial with ticks, pointer and a figure
// heatmap(el, data, opts) weekday x hour grid, five levels of the accent
// tween(host, opts)      readouts count from the last value to the new one
// hourCells(intervals)   epochs to the 168 weekday x hour cells
// clock(epoch, tz)       weekday, hour, minute, second in a zone
// mount(root)            draws every [data-kviz] from its JSON script child
// Styles go through the CSSOM, never a style attribute: a strict style-src blocks the attribute.
(() => {
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  // Eight categorical fills, each at least 3.89:1 on a dark surface, plus the fold colour.
  const PALETTE = ['#3987e5', '#199e70', '#c98500', '#4ca82f', '#9b6ef3', '#e66767', '#d55181', '#d95926'];
  const OTHER_COLOR = '#6b7686';
  const pad2 = n => String(n).padStart(2, '0');
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  function esc(s) {
    return String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  }
  function svgEl(name, attrs) {
    const el = document.createElementNS(SVG_NS, name);
    for (const k in attrs) el.setAttribute(k, attrs[k]);
    return el;
  }
  function svgText(svg, x, y, content, cls) {
    const el = svgEl('text', { x, y });
    if (cls) el.setAttribute('class', cls);
    el.textContent = content;
    svg.appendChild(el);
    return el;
  }
  function still() {
    return matchMedia('(prefers-reduced-motion: reduce)').matches
      || document.body.classList.contains('calm');
  }

  // ---------- tooltip (one per page) ----------
  function tip() {
    let t = document.getElementById('k-viz-tip');
    if (!t) {
      t = document.createElement('div');
      t.id = 'k-viz-tip';
      t.className = 'k-tip';
      t.hidden = true;
      document.body.appendChild(t);
    }
    return t;
  }
  function showTip(cx, cy, html) {
    const t = tip();
    t.innerHTML = html;
    t.hidden = false;
    const gap = 12;
    let left = cx + gap, top = cy + gap;
    const r = t.getBoundingClientRect();
    if (left + r.width > window.innerWidth - 8) left = cx - r.width - gap;
    if (top + r.height > window.innerHeight - 8) top = cy - r.height - gap;
    t.style.left = Math.max(8, left) + 'px';
    t.style.top = Math.max(8, top) + 'px';
  }
  function hideTip() { tip().hidden = true; }

  // ---------- zone-aware clock ----------
  const partFormatters = new Map();
  function partsFormatter(tz) {
    const key = tz || '';
    if (partFormatters.has(key)) return partFormatters.get(key);
    const opts = { weekday: 'short', hour: 'numeric', minute: 'numeric', second: 'numeric', hourCycle: 'h23' };
    let f;
    try {
      f = new Intl.DateTimeFormat('en-GB', tz ? { ...opts, timeZone: tz } : opts);
    } catch { // a zone this browser does not know
      f = new Intl.DateTimeFormat('en-GB', opts);
    }
    partFormatters.set(key, f);
    return f;
  }
  function clock(epoch, tz) {
    const out = { day: 0, hour: 0, minute: 0, second: 0 };
    for (const p of partsFormatter(tz).formatToParts(new Date(epoch * 1000))) {
      if (p.type === 'weekday') out.day = Math.max(0, WEEKDAYS.indexOf(p.value));
      else if (p.type === 'hour') out.hour = Number(p.value) % 24;
      else if (p.type === 'minute') out.minute = Number(p.value);
      else if (p.type === 'second') out.second = Number(p.value);
    }
    return out;
  }

  // [[start, end, tz?], ...] epochs -> seconds per weekday x hour cell.
  function hourCells(intervals) {
    const cells = new Array(7 * 24).fill(0);
    for (const iv of Array.isArray(intervals) ? intervals : []) {
      const s = Number(iv[0]), e = Number(iv[1]), tz = iv[2] || undefined;
      if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) continue;
      // One formatter call per local hour; every 600 s step inside it lands in the same cell.
      let left = 0, cell = 0;
      for (let t = s; t < e; t += 600, left -= 600) {
        if (left <= 0) {
          const p = clock(t, tz);
          cell = p.day * 24 + p.hour;
          left = 3600 - (p.minute * 60 + p.second);
        }
        cells[cell] += Math.min(600, e - t);
      }
    }
    return cells;
  }

  // ---------- bars ----------
  const barDefaults = {
    legend: null, bucket: 'day', rise: false,
    fmt: v => String(v), fmtShort: null, labelOf: b => String(b), isWeekend: null, todayKey: null,
    title: 'Series per bucket', itemsName: 'series', hint: 'activate to select', tipHint: 'click to select',
    otherName: 'Other', onActivate: null, announce: null,
    palette: PALETTE, otherColor: OTHER_COLOR, foldMinShare: 0.03, maxSeries: PALETTE.length,
    gridColor: null,
  };

  function seriesTotal(s) {
    return Object.values(s.values).reduce((a, b) => a + b, 0);
  }

  // Stable colour slots: id modulo palette size, probed to be unique in the shown set.
  function assignSlots(series, palette) {
    const taken = new Set();
    const n = palette.length;
    return series.map(s => {
      if (s.id === -1) return -1;
      let slot = ((s.id % n) + n) % n;
      // Bounded probe: an unbounded loop spins forever once the series count reaches n.
      for (let i = 0; i < n && taken.has(slot); i++) slot = (slot + 1) % n;
      taken.add(slot);
      return slot;
    });
  }

  // Fold by share, not by rank; "Other" can be opened so folding hides nothing for good.
  function foldSeries(data, drillIds, o) {
    const { buckets } = data;
    const pool = drillIds ? data.series.filter(s => drillIds.includes(s.id)) : data.series;
    const grand = pool.reduce((a, s) => a + seriesTotal(s), 0) || 1;
    const ranked = pool.map(s => ({ s, t: seriesTotal(s) })).sort((a, b) => b.t - a.t);
    const kept = [], folded = [];
    for (const r of ranked) {
      if (kept.length < o.maxSeries && r.t / grand >= o.foldMinShare) kept.push(r.s);
      else folded.push(r.s);
    }
    if (!kept.length) {
      kept.push(...ranked.slice(0, o.maxSeries).map(r => r.s));
      folded.length = 0;
      folded.push(...ranked.slice(o.maxSeries).map(r => r.s));
    }
    if (!folded.length) return { buckets, series: kept, folded: [], foldedCount: 0, foldedShare: 0, grand };
    const other = { id: -1, name: o.otherName, values: {} };
    let otherTotal = 0;
    for (const s of folded) {
      for (const [k, v] of Object.entries(s.values)) {
        other.values[k] = (other.values[k] || 0) + v;
        otherTotal += v;
      }
    }
    return { buckets, series: [...kept, other], folded: folded.map(s => s.id), foldedCount: folded.length, foldedShare: otherTotal / grand, grand };
  }

  function roundedTopRect(x, y, w, h, r) {
    if (h <= 0) h = 1;
    r = Math.min(r, h, w / 2);
    if (r <= 0) return `M${x},${y} h${w} v${h} h${-w} Z`;
    return `M${x},${y + r} a${r},${r} 0 0 1 ${r},${-r} h${w - 2 * r} a${r},${r} 0 0 1 ${r},${r} v${h - r} h${-w} Z`;
  }

  function bars(el, data, opts) {
    const o = { ...barDefaults, ...(opts || {}) };
    if (!o.fmtShort) o.fmtShort = o.fmt;
    const h = { el, data, o, drill: null, hidden: new Set(), focused: null };
    h.repaint = () => paintBars(h, false);
    // New data keeps the drill and the hidden set; opts that depend on the data (bucket, todayKey) come along.
    h.update = (next, rise, more) => { if (more) Object.assign(h.o, more); h.data = next; paintBars(h, Boolean(rise)); };
    paintBars(h, Boolean(o.rise));
    return h;
  }

  function say(h, msg) {
    if (typeof h.o.announce === 'function') h.o.announce(msg);
  }

  function paintBars(h, rise) {
    const { el, o } = h;
    const legendEl = o.legend;
    const folded = foldSeries(h.data, h.drill, o);
    const buckets = folded.buckets;
    const series = folded.series.filter(s => !h.hidden.has(s.id));

    h.focused = null;
    el.innerHTML = '';
    if (!buckets.length || !folded.series.length) {
      el.innerHTML = '<p class="k-empty">No data for this range.</p>';
      if (legendEl) legendEl.innerHTML = '';
      return;
    }
    if (h.drill) el.appendChild(drillBar(h));

    const slots = assignSlots(folded.series, o.palette);
    const colorOf = s => (s.id === -1 ? o.otherColor : o.palette[slots[folded.series.indexOf(s)]]);

    if (!series.length) {
      const p = document.createElement('p');
      p.className = 'k-empty';
      p.textContent = 'Every series is hidden — re-enable one from the legend.';
      el.appendChild(p);
      paintLegend(h, folded, colorOf);
      return;
    }

    const H = 260, padL = 44, padB = 26, padT = 16, gap = 2;
    const availW = Math.max(el.clientWidth - 8, 320);
    const step = Math.min(76, Math.max(28, Math.floor((availW - padL) / buckets.length)));
    const barW = Math.min(64, step - 6);
    const W = padL + step * buckets.length + 8;
    const totals = buckets.map(b => series.reduce((acc, s) => acc + (s.values[b] || 0), 0));
    const maxTotal = Math.max(...totals, 1);
    const plotH = H - padT - padB;
    const y = v => padT + plotH - (v / maxTotal) * plotH;
    const rising = rise && !still();

    const svg = svgEl('svg', { class: 'k-viz' + (rising ? ' is-rising' : ''), width: W, height: H, tabindex: '0', role: 'group' });
    svg.setAttribute('aria-label',
      `${o.title}, ${buckets[0]} to ${buckets[buckets.length - 1]}, ${series.length} series shown.` +
      ' The same figures are in the table that follows. Use the arrow keys to move between bars.');
    if (o.gridColor) svg.style.setProperty('--k-viz-grid', o.gridColor);

    if (typeof o.isWeekend === 'function') {
      buckets.forEach((bucket, bi) => {
        if (!o.isWeekend(bucket)) return;
        svg.appendChild(svgEl('rect', { class: 'k-viz-weekend', x: padL + step * bi, y: padT, width: step, height: plotH }));
      });
    }

    const ticks = 4;
    for (let t = 0; t <= ticks; t++) {
      const gy = y((maxTotal / ticks) * t);
      svg.appendChild(svgEl('line', { class: 'k-viz-grid', x1: padL, x2: W - 4, y1: gy, y2: gy }));
      svgText(svg, padL - 6, gy + 4, o.fmtShort((maxTotal / ticks) * t)).setAttribute('text-anchor', 'end');
    }

    const maxBucketIdx = totals.indexOf(Math.max(...totals));
    const labelEvery = Math.ceil(buckets.length / 10);

    buckets.forEach((bucket, bi) => {
      const x = padL + step * bi + (step - barW) / 2;
      let cursor = padT + plotH;
      const group = svgEl('g', { class: 'k-viz-bucket' });
      group.style.setProperty('--i', bi);
      svg.appendChild(group);
      const segs = series.map(s => ({ s, v: s.values[bucket] || 0 })).filter(s => s.v > 0).sort((a, b) => b.v - a.v);
      segs.forEach((seg, k) => {
        const rawH = (seg.v / maxTotal) * plotH;
        const hPx = Math.max(rawH - (k > 0 ? gap : 0), 1);
        const yTop = cursor - (k > 0 ? gap : 0) - hPx;
        const isTop = k === segs.length - 1;
        const isOther = seg.s.id === -1;
        const path = svgEl('path', {
          d: roundedTopRect(x, yTop, barW, hPx, isTop ? 4 : 0), fill: colorOf(seg.s), class: 'k-viz-seg',
          tabindex: '-1', role: 'button', 'data-bi': String(bi), 'data-k': String(k),
        });
        path.setAttribute('aria-label', `${seg.s.name}, ${o.labelOf(bucket)}, ${o.fmt(seg.v)}` +
          (isOther ? `, ${folded.foldedCount} folded ${o.itemsName} — activate to open` : ` — ${o.hint}`));
        const html = `<strong>${esc(seg.s.name)}</strong><br>${esc(o.labelOf(bucket))} · ${esc(o.fmt(seg.v))}<br>` +
          `<span class="k-muted">bucket total ${esc(o.fmt(totals[bi]))}</span>` +
          (isOther ? `<br><span class="k-muted">${folded.foldedCount} ${esc(o.itemsName)} — open</span>`
            : `<br><span class="k-muted">${esc(o.tipHint)}</span>`);
        path.addEventListener('mousemove', e => showTip(e.clientX, e.clientY, html));
        path.addEventListener('mouseleave', hideTip);
        path.addEventListener('focus', () => {
          h.focused = path;
          const r = path.getBoundingClientRect();
          showTip(r.left + r.width / 2, r.top, html);
        });
        path.addEventListener('blur', hideTip);
        const activate = isOther
          ? () => openOther(h, folded)
          : () => { if (typeof o.onActivate === 'function') o.onActivate({ series: seg.s, bucket, value: seg.v, bucketKind: o.bucket }); };
        path.addEventListener('click', activate);
        path.addEventListener('keydown', e => {
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); activate(); }
        });
        group.appendChild(path);
        cursor = yTop;
      });
      if (bi === maxBucketIdx && totals[bi] > 0) {
        svgText(svg, x + barW / 2, cursor - 5, o.fmtShort(totals[bi]), 'k-viz-total').setAttribute('text-anchor', 'middle');
      }
      if (bi % labelEvery === 0) {
        svgText(svg, x + barW / 2, H - 8, o.labelOf(bucket)).setAttribute('text-anchor', 'middle');
      }
    });

    const withData = totals.filter(t => t > 0);
    if (withData.length >= 2) {
      const mean = withData.reduce((a, b) => a + b, 0) / withData.length;
      const my = y(mean);
      svg.appendChild(svgEl('line', { class: 'k-viz-mean', x1: padL, x2: W - 4, y1: my, y2: my }));
      // The label sits at the end whose bars stay below the mean, so it never covers a bar.
      const endTotal = i => Math.max(...totals.slice(i, i + 3));
      const atStart = endTotal(0) <= endTotal(totals.length - 3);
      svgText(svg, atStart ? padL + 4 : W - 4, my - 4, `avg ${o.fmtShort(mean)}`, 'k-viz-mean-label')
        .setAttribute('text-anchor', atStart ? 'start' : 'end');
    }

    if (o.todayKey) {
      const ti = buckets.indexOf(o.todayKey);
      if (ti !== -1) {
        const cx = padL + step * ti + step / 2;
        svg.appendChild(svgEl('line', { class: 'k-viz-today', x1: cx, x2: cx, y1: H - padB + 2, y2: H - padB + 8 }));
      }
    }

    // Roving focus: the svg is the one tab stop, arrows move between segments.
    const segsIn = bi => Array.from(svg.querySelectorAll(`.k-viz-seg[data-bi="${bi}"]`));
    const filled = buckets.map((_, bi) => bi).filter(bi => segsIn(bi).length);
    const topOf = bi => { const s = segsIn(bi); return s[s.length - 1] || null; };
    const defaultSeg = () => topOf(maxBucketIdx) || svg.querySelector('.k-viz-seg');
    svg.addEventListener('focus', e => {
      if (e.target !== svg) return;
      // Shift+Tab out of a bar lands here; bouncing back in would trap the keyboard.
      if (e.relatedTarget && svg.contains(e.relatedTarget)) return;
      const target = (h.focused && svg.contains(h.focused)) ? h.focused : defaultSeg();
      if (target) target.focus();
    });
    svg.addEventListener('keydown', e => {
      if (!svg.contains(e.target)) return;
      if (!['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return;
      e.preventDefault();
      if (!filled.length) return;
      const cur = e.target.classList && e.target.classList.contains('k-viz-seg') ? e.target : null;
      let target = null;
      if (e.key === 'Home') target = topOf(filled[0]);
      else if (e.key === 'End') target = topOf(filled[filled.length - 1]);
      else if (!cur) target = defaultSeg();
      else {
        const bi = Number(cur.dataset.bi), k = Number(cur.dataset.k);
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          const list = segsIn(bi);
          target = list[clamp(k + (e.key === 'ArrowUp' ? 1 : -1), 0, list.length - 1)];
        } else {
          const np = filled.indexOf(bi) + (e.key === 'ArrowRight' ? 1 : -1);
          if (np >= 0 && np < filled.length) {
            const list = segsIn(filled[np]);
            target = list[Math.min(k, list.length - 1)];
          }
        }
      }
      if (target) target.focus();
    });

    el.appendChild(svg);
    el.appendChild(dataTable(h, buckets, series));
    paintLegend(h, folded, colorOf);
  }

  // A text alternative with the real numbers, so the chart is not a dead end.
  function dataTable(h, buckets, series) {
    const wrap = document.createElement('div');
    wrap.className = 'k-sr';
    const head = series.map(s => `<th scope="col">${esc(s.name)}</th>`).join('');
    const rows = buckets.map(b => `<tr><th scope="row">${esc(h.o.labelOf(b))}</th>${series.map(s => `<td>${esc(h.o.fmt(s.values[b] || 0))}</td>`).join('')}</tr>`).join('');
    wrap.innerHTML = `<table><caption>${esc(h.o.title)} per bucket</caption><thead><tr><th scope="col">Bucket</th>${head}</tr></thead><tbody>${rows}</tbody></table>`;
    return wrap;
  }

  function drillBar(h) {
    const bar = document.createElement('p');
    bar.className = 'k-viz-drill';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'k-btn';
    btn.textContent = `← All ${h.o.itemsName}`;
    btn.addEventListener('click', () => closeOther(h));
    bar.appendChild(btn);
    const span = document.createElement('span');
    span.className = 'k-muted';
    span.textContent = ` Showing the ${h.drill.length} smaller ${h.o.itemsName}`;
    bar.appendChild(span);
    return bar;
  }

  function openOther(h, folded) {
    if (!folded.folded.length) return;
    h.drill = folded.folded;
    h.hidden.clear();
    h.repaint();
    say(h, `Opened ${h.o.otherName}: ${folded.folded.length} smaller ${h.o.itemsName}.`);
    const back = h.el.querySelector('.k-viz-drill button');
    if (back) back.focus();
  }
  function closeOther(h) {
    h.drill = null;
    h.hidden.clear();
    h.repaint();
    say(h, `Showing all ${h.o.itemsName}.`);
  }

  function paintLegend(h, folded, colorOf) {
    const legendEl = h.o.legend;
    if (!legendEl) return;
    legendEl.innerHTML = '';
    folded.series.forEach(s => {
      const off = h.hidden.has(s.id);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'k-chip k-legend-item' + (off ? ' is-off' : '');
      btn.setAttribute('aria-pressed', String(!off));
      const share = s.id === -1 && folded.foldedShare
        ? ` — ${folded.foldedCount} ${h.o.itemsName} · ${Math.round(folded.foldedShare * 100)}%` : '';
      btn.innerHTML = '<span class="k-legend-swatch" aria-hidden="true"></span>' +
        `<span class="k-legend-name">${esc(s.name)}${esc(share)}</span>`;
      btn.querySelector('.k-legend-swatch').style.background = colorOf(s);
      btn.addEventListener('click', () => {
        if (h.hidden.has(s.id)) h.hidden.delete(s.id); else h.hidden.add(s.id);
        h.repaint();
        say(h, `${s.name} ${h.hidden.has(s.id) ? 'hidden' : 'shown'}.`);
      });
      legendEl.appendChild(btn);
    });
    if (folded.folded.length) {
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'k-btn k-legend-open';
      open.textContent = h.drill ? `← Back to all ${h.o.itemsName}` : `Open ${h.o.otherName} →`;
      open.addEventListener('click', () => (h.drill ? closeOther(h) : openOther(h, folded)));
      legendEl.appendChild(open);
    }
  }

  // ---------- line ----------
  const lineDefaults = {
    width: 0, height: 160, sparkline: false, xMin: null, xMax: null, yMin: 0, yMax: null, yTicks: 4,
    fmtY: v => String(Math.round(v)), fmtX: x => String(x), title: 'Series', ariaLabel: null, legend: null, hover: true,
  };
  const DASH = ['', 'is-dash-a', 'is-dash-b'];

  function line(el, data, opts) {
    const o = { ...lineDefaults, ...(opts || {}) };
    const series = (data && data.series) || [];
    el.innerHTML = '';
    const pts = series.flatMap(s => s.points || []);
    if (!pts.length) {
      el.innerHTML = '<p class="k-empty">No data.</p>';
      return null;
    }
    const W = o.width || Math.max(el.clientWidth, 120);
    const H = o.height || (o.sparkline ? 56 : 160);
    const padL = o.sparkline ? 28 : 44, padR = 6, padT = o.sparkline ? 4 : 10, padB = o.sparkline ? 4 : 22;
    const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
    const xMin = o.xMin ?? Math.min(...xs), xMax = o.xMax ?? Math.max(...xs);
    const yMin = o.yMin ?? Math.min(...ys), yMax = o.yMax ?? Math.max(...ys, yMin + 1);
    const plotW = W - padL - padR, plotH = H - padT - padB;
    const X = x => padL + (xMax === xMin ? plotW / 2 : (x - xMin) / (xMax - xMin) * plotW);
    const Y = v => padT + plotH - (clamp(v, yMin, yMax) - yMin) / (yMax - yMin || 1) * plotH;

    const svg = svgEl('svg', { class: 'k-viz', viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img' });
    svg.setAttribute('aria-label', o.ariaLabel || `${o.title}: ${series.map(s => s.name).join(', ')}, ${o.fmtX(xMin)} to ${o.fmtX(xMax)}`);
    const ticks = Math.max(1, o.yTicks);
    for (let t = 0; t <= ticks; t++) {
      const v = yMin + (yMax - yMin) / ticks * t;
      const gy = Y(v);
      svg.appendChild(svgEl('line', { class: 'k-viz-grid', x1: padL, x2: W - padR, y1: gy, y2: gy }));
      if (!o.sparkline || t === 0 || t === ticks || t === ticks / 2) {
        const lbl = svgText(svg, padL - 6, gy + 3, o.fmtY(v));
        lbl.setAttribute('text-anchor', 'end');
        if (o.sparkline) lbl.setAttribute('font-size', '9');
      }
    }
    if (!o.sparkline) {
      const n = Math.min(6, Math.max(2, Math.floor(plotW / 90)));
      for (let i = 0; i <= n; i++) {
        const x = xMin + (xMax - xMin) / n * i;
        const lbl = svgText(svg, X(x), H - 6, o.fmtX(x));
        lbl.setAttribute('text-anchor', i === 0 ? 'start' : i === n ? 'end' : 'middle');
      }
    }
    series.forEach((s, i) => {
      const points = (s.points || []).filter(p => Number.isFinite(p[0]) && Number.isFinite(p[1])).sort((a, b) => a[0] - b[0]);
      if (!points.length) return;
      const d = points.map((p, j) => `${j ? 'L' : 'M'}${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`).join('');
      const path = svgEl('path', { class: 'k-viz-line ' + (DASH[s.dash ?? i % 3] || ''), d });
      if (s.color) path.style.stroke = s.color;
      path.appendChild(svgEl('title', {})).textContent = s.name;
      svg.appendChild(path);
    });

    if (o.hover) {
      const cursor = svgEl('line', { class: 'k-viz-cursor', x1: 0, x2: 0, y1: padT, y2: padT + plotH });
      cursor.setAttribute('visibility', 'hidden');
      svg.appendChild(cursor);
      svg.addEventListener('mousemove', e => {
        const r = svg.getBoundingClientRect();
        const px = (e.clientX - r.left) / r.width * W;
        const x = xMin + (clamp(px, padL, W - padR) - padL) / plotW * (xMax - xMin);
        const rows = series.map(s => {
          const pts2 = s.points || [];
          let best = null;
          for (const p of pts2) if (!best || Math.abs(p[0] - x) < Math.abs(best[0] - x)) best = p;
          return best ? { s, p: best } : null;
        }).filter(Boolean);
        if (!rows.length) return;
        const nx = rows[0].p[0];
        cursor.setAttribute('x1', X(nx));
        cursor.setAttribute('x2', X(nx));
        cursor.setAttribute('visibility', 'visible');
        showTip(e.clientX, e.clientY, `<strong>${esc(o.fmtX(nx))}</strong>` +
          rows.map(r => `<br>${esc(r.s.name)} · ${esc(o.fmtY(r.p[1]))}`).join(''));
      });
      svg.addEventListener('mouseleave', () => { cursor.setAttribute('visibility', 'hidden'); hideTip(); });
    }
    el.appendChild(svg);

    if (o.legend) {
      o.legend.innerHTML = '';
      series.forEach((s, i) => {
        const item = document.createElement('span');
        item.className = 'k-chip k-legend-item';
        const dash = DASH[s.dash ?? i % 3] || '';
        item.innerHTML = `<span class="k-legend-swatch ${dash}" aria-hidden="true"></span><span class="k-legend-name">${esc(s.name)}</span>`;
        if (s.color) {
          const sw = item.querySelector('.k-legend-swatch');
          sw.style.color = s.color;
          if (!dash) sw.style.background = s.color;
        }
        o.legend.appendChild(item);
      });
    }
    return svg;
  }

  // ---------- gauge ----------
  const gauges = new WeakMap(); // host -> svg
  const gaugeDefaults = { max: 4, tickLabel: v => `${v}×`, ariaLabel: null, over: '+ beyond scale', ticks: null };
  const ARC = 'M20,110 A90,90 0 0 1 200,110';

  function polar(frac, r) {
    const a = (180 - frac * 180) * Math.PI / 180;
    return [110 + r * Math.cos(a), 110 - r * Math.sin(a)];
  }
  function buildGauge(host, o) {
    host.innerHTML = '';
    host.classList.add('k-gauge');
    const svg = svgEl('svg', { viewBox: '0 0 220 128', role: 'img' });
    svg.appendChild(svgEl('path', { class: 'k-gauge-arc', d: ARC }));
    svg.appendChild(svgEl('path', { class: 'k-gauge-fill', d: ARC }));
    const ticks = o.ticks || Array.from({ length: Math.round(o.max) + 1 }, (_, v) => v * (o.max / Math.round(o.max)));
    for (const v of ticks) {
      const f = v / o.max;
      const [x1, y1] = polar(f, 90), [x2, y2] = polar(f, 98), [lx, ly] = polar(f, 108);
      svg.appendChild(svgEl('line', { class: 'k-gauge-tick', x1, y1, x2, y2 }));
      svgText(svg, lx, ly, o.tickLabel(v), 'k-gauge-label').setAttribute('text-anchor', 'middle');
    }
    // A pointer across the rim (radius 70 to 96), so it never crosses the figure.
    const needle = svgEl('line', { class: 'k-gauge-needle', x1: 110, y1: 40, x2: 110, y2: 14 });
    needle.style.transformOrigin = '110px 110px';
    svg.appendChild(needle);
    svg.appendChild(svgEl('text', { class: 'k-gauge-value', x: 110, y: 100, 'text-anchor': 'middle' }));
    host.appendChild(svg);
    gauges.set(host, svg);
    return svg;
  }

  function gauge(host, data, opts) {
    const o = { ...gaugeDefaults, ...(opts || {}) };
    const value = data && data.value !== undefined && data.value !== '' ? Number(data.value) : NaN;
    let svg = gauges.get(host);
    if (!Number.isFinite(value)) {
      if (svg && host.contains(svg)) host.innerHTML = '';
      gauges.delete(host);
      return null;
    }
    if (!svg || !host.contains(svg)) svg = buildGauge(host, o);
    const label = (data && data.label) || String(value);
    const v = clamp(value, 0, o.max);
    svg.setAttribute('aria-label', o.ariaLabel || `${label} on a 0 to ${o.max} scale`);
    const fill = svg.querySelector('.k-gauge-fill');
    let len = 0;
    try { len = fill.getTotalLength(); } catch { len = 0; }
    if (!len) len = Math.PI * 90;
    fill.setAttribute('stroke-dasharray', String(len));
    fill.setAttribute('stroke-dashoffset', String(len * (1 - v / o.max)));
    svg.querySelector('.k-gauge-needle').style.transform = `rotate(${-90 + v / o.max * 180}deg)`;
    svg.querySelector('.k-gauge-value').textContent = label;
    let over = svg.querySelector('.k-gauge-over');
    if (value > o.max && o.over) {
      if (!over) {
        over = svgText(svg, 200, 124, o.over, 'k-gauge-over');
        over.setAttribute('text-anchor', 'end');
      }
    } else if (over) {
      over.remove();
    }
    return svg;
  }

  // ---------- tween ----------
  const tweens = new WeakMap();   // element -> { value, raf, final }
  const lastByHost = new WeakMap(); // host -> last target per readout position
  const running = new Set();
  const TWEEN_MS = 500;

  function tween(host, opts) {
    const o = { selector: '.k-num[data-tween]', fmt: (v, kind) => String(Math.round(v)), still: false, ...(opts || {}) };
    for (const el of running) {
      if (el.isConnected) continue;
      const t = tweens.get(el);
      if (t && t.raf) cancelAnimationFrame(t.raf);
      running.delete(el);
    }
    if (!host) return;
    let lastValues = lastByHost.get(host);
    if (!lastValues) { lastValues = []; lastByHost.set(host, lastValues); }
    const hold = o.still || still();
    host.querySelectorAll(o.selector).forEach((el, idx) => {
      const target = Number(el.dataset.tween);
      if (!Number.isFinite(target)) return;
      const prev = tweens.get(el);
      const wasRunning = Boolean(prev && prev.raf);
      if (wasRunning) cancelAnimationFrame(prev.raf);
      // Mid-tween the text is a frame, not the truth the app wrote.
      const final = wasRunning ? prev.final : el.textContent;
      const from = prev ? prev.value : (lastValues[idx] ?? 0);
      lastValues[idx] = target;
      const t = { value: target, raf: 0, final };
      tweens.set(el, t);
      running.delete(el);
      if (hold || from === target) { el.textContent = final; return; }
      const kind = el.dataset.fmt;
      const start = performance.now();
      running.add(el);
      const step = now => {
        const p = Math.min(1, (now - start) / TWEEN_MS);
        if (p >= 1) { el.textContent = final; t.raf = 0; running.delete(el); return; }
        const eased = 1 - (1 - p) ** 3;
        el.textContent = o.fmt(from + (target - from) * eased, kind);
        t.raf = requestAnimationFrame(step);
      };
      t.raf = requestAnimationFrame(step);
    });
  }

  // ---------- heatmap ----------
  const heatDefaults = { fmt: v => String(v), days: WEEKDAYS, panel: null, title: 'Rhythm', emptyLabel: 'nothing in this range' };

  function heatmap(el, data, opts) {
    const o = { ...heatDefaults, ...(opts || {}) };
    const cells = (data && data.cells) || new Array(168).fill(0);
    let max = 0, maxAt = 0;
    cells.forEach((v, i) => { if (v > max) { max = v; maxAt = i; } });
    let html = '';
    const totals = [];
    for (let d = 0; d < 7; d++) {
      let row = `<div class="k-heat-row"><span class="k-heat-day">${esc(o.days[d])}</span>`;
      let total = 0;
      for (let h = 0; h < 24; h++) {
        const v = cells[d * 24 + h] || 0;
        total += v;
        const level = v > 0 && max > 0 ? Math.min(4, Math.ceil(v / max * 4)) : 0;
        row += `<i class="k-heat-cell" data-level="${level}" title="${esc(o.days[d])} ${pad2(h)}:00 · ${esc(o.fmt(v))}"></i>`;
      }
      totals.push(total);
      html += row + '</div>';
    }
    html += '<div class="k-heat-hours"><span></span><span class="k-heat-hour">0</span><span class="k-heat-hour">6</span>'
      + '<span class="k-heat-hour">12</span><span class="k-heat-hour">18</span></div>';
    html += '<ul class="k-sr">' + totals.map((t, d) => `<li>${esc(o.days[d])}: ${esc(o.fmt(t))}</li>`).join('') + '</ul>';
    el.classList.add('k-heat');
    el.innerHTML = html;
    const label = max > 0
      ? `${o.title}: busiest ${o.days[Math.floor(maxAt / 24)]} ${pad2(maxAt % 24)}:00, ${o.fmt(max)}`
      : `${o.title}: ${o.emptyLabel}`;
    (o.panel || el).setAttribute('aria-label', label);
    return { cells, max, maxAt, totals };
  }

  // ---------- mount ----------
  // hook(el, cfg) may return the opts to use: JSON cannot carry formatter functions.
  const kinds = { bars, line, gauge, heatmap };
  function mount(root, hook) {
    const scope = root && root.querySelectorAll ? root : document;
    const list = [...scope.querySelectorAll('[data-kviz]')];
    if (scope !== document && scope.matches && scope.matches('[data-kviz]')) list.unshift(scope);
    const drawn = [];
    for (const el of list) {
      const fn = kinds[el.dataset.kviz];
      const script = el.querySelector(':scope > script[type="application/json"]');
      if (!fn || !script) continue;
      let cfg;
      try { cfg = JSON.parse(script.textContent); } catch { continue; }
      let opts = { ...(cfg.opts || {}) };
      if (typeof hook === 'function') opts = hook(el, cfg) || opts;
      if (typeof opts.legend === 'string') opts.legend = document.querySelector(opts.legend);
      if (typeof opts.panel === 'string') opts.panel = document.querySelector(opts.panel);
      const keep = script.cloneNode(true);
      drawn.push(fn(el, cfg.data || {}, opts));
      // The JSON stays in place so a later mount can draw again.
      el.appendChild(keep);
    }
    return drawn;
  }

  window.KitViz = { bars, line, gauge, heatmap, tween, hourCells, clock, mount, esc, PALETTE, OTHER_COLOR, WEEKDAYS };
})();
