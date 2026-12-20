'use strict';

// Worklog page behaviour over KitFx (vendor/kit/kit-fx.js): the key map, the row cursor, the read
// stamp, the title and the favicon. Calm, paused, ambient, the help dialog and the dispatcher are the kit's.
(() => {
  const body = document.body;
  const say = msg => { if (typeof announce === 'function') announce(msg); };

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
    if (!rows.length) return false;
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
    return true;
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
  const preset = n => {
    const chip = document.querySelectorAll('#presets .k-chip')[n - 1];
    if (!chip) return false;
    chip.click();
    return true;
  };
  const bucket = name => click(`#bucket-switch .k-chip[data-bucket="${name}"]`);

  KitFx.init({
    storageKey: 'worklog.calm',
    calmButton: '#calm',
    helpDialog: '#help',
    helpButton: '#help-btn',
    helpClose: '#help-close',
    announce: say,
    // Calm keeps the favicon still, so the icon is drawn again on every toggle.
    onCalm: () => updateAttention(),
    onKeyEscape: () => { if (!cursor()) return false; clearCursor(); return true; },
    keys: {
      '1': () => preset(1), '2': () => preset(2), '3': () => preset(3), '4': () => preset(4),
      '[': () => click('#range-prev'),
      ']': () => click('#range-next'),
      d: () => bucket('day'), w: () => bucket('week'), m: () => bucket('month'),
      r: () => click('#refresh-btn'),
      e: () => click('#export-btn'),
      '/': () => {
        const filter = document.getElementById('project-filter');
        if (!filter) return false;
        filter.open = true;
        document.getElementById('project-search')?.focus();
        return true;
      },
      j: () => moveCursor(1),
      k: () => moveCursor(-1),
      o: () => toggleCursorRow(),
      Enter: () => {
        // On a button or link the browser's own click already toggles the row.
        const a = document.activeElement;
        if (a && a.closest && a.closest('button, a')) return false;
        return toggleCursorRow();
      },
    },
    chords: {
      'g s': () => { location.href = '/settings'; },
      'g m': () => KitFx.toggleCalm(),
    },
  });
  window.__ambient = KitFx.ambient;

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
    // Calm keeps the icon still; the title alone carries the state.
    const calm = body.classList.contains('calm');
    KitFx.setIcon(flagged && !calm ? '#f0a742' : '#f2e6c4');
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

  window.__fx = { toggleCalm: KitFx.toggleCalm, cursor };
})();
