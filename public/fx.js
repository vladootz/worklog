'use strict';

(() => {
  const body = document.body;
  const say = msg => { if (typeof announce === 'function') announce(msg); };

  // ---------- calm ----------
  const calmBtn = document.getElementById('calm');
  function readCalm() {
    try { return localStorage.getItem('worklog.calm') === '1'; } catch { return false; }
  }
  function showCalm(on) {
    body.classList.toggle('calm', on);
    if (calmBtn) {
      calmBtn.classList.toggle('is-on', on);
      calmBtn.setAttribute('aria-pressed', String(on));
    }
  }
  function toggleCalm() {
    const on = !body.classList.contains('calm');
    try { localStorage.setItem('worklog.calm', on ? '1' : '0'); } catch { /* storage blocked: the toggle still works for this page */ }
    showCalm(on);
    updateAttention();
    say(on ? 'Calm mode on.' : 'Calm mode off.');
  }
  showCalm(readCalm());
  if (calmBtn) calmBtn.addEventListener('click', toggleCalm);

  // ---------- paused ----------
  body.classList.toggle('paused', document.hidden);
  document.addEventListener('visibilitychange', () => body.classList.toggle('paused', document.hidden));

  // ---------- help dialog ----------
  const help = document.getElementById('help');
  function openHelp() {
    if (help && !help.open) help.showModal();
  }
  document.getElementById('help-btn')?.addEventListener('click', openHelp);
  document.getElementById('help-close')?.addEventListener('click', () => help?.close());
  help?.addEventListener('click', e => { if (e.target === help) help.close(); });

  // ---------- row cursor ----------
  const cursor = () => document.querySelector('tr.day-row.is-cursor');
  function clearCursor() {
    document.querySelectorAll('tr.day-row.is-cursor').forEach(tr => {
      tr.classList.remove('is-cursor');
      tr.removeAttribute('aria-current');
    });
  }
  function moveCursor(dir) {
    const rows = [...document.querySelectorAll('#days-table tbody tr.day-row')];
    if (!rows.length) return;
    const idx = rows.indexOf(cursor());
    let next;
    if (idx === -1) next = dir > 0 ? 0 : rows.length - 1;
    else next = Math.min(rows.length - 1, Math.max(0, idx + dir));
    clearCursor();
    const tr = rows[next];
    tr.classList.add('is-cursor');
    tr.setAttribute('aria-current', 'true');
    tr.scrollIntoView({ block: 'nearest' });
    tr.querySelector('button.disclosure')?.focus({ preventScroll: true });
  }
  function toggleCursorRow() {
    const tr = cursor();
    if (!tr || typeof toggleDetail !== 'function' || typeof allDayRows === 'undefined') return false;
    const row = allDayRows[Number(tr.dataset.i)];
    if (!row) return false;
    toggleDetail(tr, row);
    return true;
  }

  // ---------- keys ----------
  const click = sel => {
    const el = document.querySelector(sel);
    if (!el) return false;
    el.click();
    return true;
  };
  let chordAt = 0;

  function onKey(e) {
    if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
    if (e.target instanceof Element && e.target.closest('input, textarea, select, [contenteditable]')) return;
    if (e.key === 'Shift') return; // the Shift of `?` must not break a chord or count as a key

    const open = [...document.querySelectorAll('dialog[open]')];
    if (open.length) {
      if (e.key === 'Escape') {
        e.preventDefault();
        open[open.length - 1].close();
      }
      return;
    }

    if (chordAt) {
      const inTime = Date.now() - chordAt <= 1000;
      chordAt = 0;
      if (inTime && e.key === 's') { e.preventDefault(); location.href = '/settings'; return; }
      if (inTime && e.key === 'm') { e.preventDefault(); toggleCalm(); return; }
    }

    let handled = false;
    switch (e.key) {
      case 'g':
        chordAt = Date.now();
        handled = true;
        break;
      case '?':
        if (help) { openHelp(); handled = true; }
        break;
      case 'Escape':
        if (cursor()) { clearCursor(); handled = true; }
        break;
      case '1': case '2': case '3': case '4': {
        const chip = document.querySelectorAll('#presets .k-chip')[Number(e.key) - 1];
        if (chip) { chip.click(); handled = true; }
        break;
      }
      case '[':
        handled = click('#range-prev');
        break;
      case ']':
        handled = click('#range-next');
        break;
      case 'd': case 'w': case 'm': {
        const bucket = { d: 'day', w: 'week', m: 'month' }[e.key];
        handled = click(`#bucket-switch .k-chip[data-bucket="${bucket}"]`);
        break;
      }
      case 'r':
        handled = click('#refresh-btn');
        break;
      case 'e':
        handled = click('#export-btn');
        break;
      case '/': {
        const filter = document.getElementById('project-filter');
        if (filter) {
          filter.open = true;
          document.getElementById('project-search')?.focus();
          handled = true;
        }
        break;
      }
      case 'j':
      case 'k':
        if (document.querySelector('#days-table tbody tr.day-row')) {
          moveCursor(e.key === 'j' ? 1 : -1);
          handled = true;
        }
        break;
      case 'o':
        handled = toggleCursorRow();
        break;
      case 'Enter': {
        // On a button or link the browser's own click already toggles the row.
        const a = document.activeElement;
        if (a && a.closest && a.closest('button, a')) break;
        handled = toggleCursorRow();
        break;
      }
    }
    if (handled) e.preventDefault();
  }
  document.addEventListener('keydown', onKey);

  // ---------- ambient ----------
  const IDLE_MS = 5 * 60 * 1000;
  let lastInput = Date.now();
  let idleTimer = 0;
  function arm(ms) {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(onIdle, ms);
  }
  function onIdle() {
    const left = IDLE_MS - (Date.now() - lastInput);
    if (left > 0) { arm(left); return; }
    if (!document.hidden) body.classList.add('ambient');
  }
  // Input only stamps the time; the one timer checks it when it fires.
  function wake() {
    lastInput = Date.now();
    if (body.classList.contains('ambient')) body.classList.remove('ambient');
  }
  for (const type of ['pointermove', 'keydown', 'wheel', 'touchstart']) {
    document.addEventListener(type, wake, { passive: true });
  }
  document.addEventListener('visibilitychange', () => { wake(); arm(IDLE_MS); });
  arm(IDLE_MS);
  window.__ambient = {
    enter() { body.classList.add('ambient'); },
    leave() { wake(); },
  };

  // ---------- read stamp ----------
  const stamp = document.getElementById('read-stamp');
  const pad = n => String(n).padStart(2, '0');
  function renderStamp() {
    if (!stamp) return;
    let text = '';
    const at = Number(stamp.dataset.at);
    if (stamp.dataset.at && Number.isFinite(at) && at > 0) {
      const d = new Date(at * 1000);
      const secs = Math.max(0, Date.now() / 1000 - at);
      const mins = Math.floor(secs / 60);
      let ago;
      if (secs < 60) ago = 'just now';
      else if (mins < 60) ago = `${mins} min`;
      else if (mins < 24 * 60) ago = `${Math.floor(mins / 60)} h`;
      else ago = `${Math.floor(mins / 1440)} d`;
      text = `read ${pad(d.getHours())}:${pad(d.getMinutes())} · ${ago}`;
    }
    if (stamp.textContent !== text) stamp.textContent = text;
  }
  if (stamp) {
    renderStamp();
    setInterval(renderStamp, 30000);
    new MutationObserver(renderStamp).observe(stamp, { attributes: true, attributeFilter: ['data-at'] });
  }

  // ---------- title and favicon ----------
  const baseTitle = document.title;
  let reading = false;
  let flagged = false;
  function iconLink() {
    let link = document.querySelector('link[rel~="icon"]');
    if (!link) {
      link = document.createElement('link');
      link.rel = 'icon';
      document.head.appendChild(link);
    }
    return link;
  }
  function iconHref(color) {
    return 'data:image/svg+xml,' + encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><circle cx="8" cy="8" r="5" fill="${color}"/>`
      + `<circle cx="8" cy="8" r="7" fill="${color}" opacity=".25"/></svg>`);
  }
  function pendingCount() {
    return typeof pendingDigests !== 'undefined' && pendingDigests ? pendingDigests.size : 0;
  }
  function updateAttention() {
    const pending = pendingCount();
    let title = baseTitle;
    if (reading) title = '● reading… · ai-worklog';
    else if (pending > 0) title = `● ${pending} digest${pending === 1 ? '' : 's'} · ai-worklog`;
    flagged = reading || pending > 0;
    if (document.title !== title) document.title = title;
    const link = iconLink();
    // Calm keeps the icon still; the title alone carries the state.
    const calm = body.classList.contains('calm');
    const href = iconHref(flagged && !calm ? '#f0a742' : '#f2e6c4');
    if (link.getAttribute('href') !== href) link.setAttribute('href', href);
  }
  document.addEventListener('worklog:ingest', e => {
    const s = e.detail && e.detail.state;
    if (s === 'start') reading = true;
    else if (s === 'done' || s === 'failed') reading = false;
    updateAttention();
    renderStamp();
  });
  document.addEventListener('worklog:render', updateAttention);
  document.addEventListener('worklog:days', updateAttention);
  updateAttention();
  // Also runs once after the last pending digest lands, so the title clears.
  setInterval(() => {
    if (reading || flagged || pendingCount() > 0) updateAttention();
  }, 10000);

  window.__fx = { toggleCalm, cursor };
})();
