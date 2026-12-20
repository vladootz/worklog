'use strict';

// kit-fx.js: page modes and keys. One global, KitFx. No dependencies.
// init(opts)        calm (stored), paused (hidden tab), ambient (idle), the help dialog, one keydown dispatcher
// toggleCalm()      flips body.calm and stores it
// isCalm()
// ambient.enter()   forces ambient on; ambient.leave() wakes
// setIcon(color)    a data-URL SVG favicon: one dot in the colour
(() => {
  const body = document.body;
  const cfg = {
    storageKey: 'kit.calm', calmButton: null, helpDialog: null, helpButton: null, helpClose: null,
    keys: {}, chords: {}, onKeyEscape: null, onCalm: null, announce: null, idleMs: 5 * 60 * 1000,
  };
  const $ = sel => (sel instanceof Element ? sel : (sel ? document.querySelector(sel) : null));
  const say = msg => { if (typeof cfg.announce === 'function') cfg.announce(msg); };

  // ---------- calm ----------
  function isCalm() { return body.classList.contains('calm'); }
  function readCalm() {
    try { return localStorage.getItem(cfg.storageKey) === '1'; } catch { return false; }
  }
  function showCalm(on) {
    body.classList.toggle('calm', on);
    const btn = $(cfg.calmButton);
    if (btn) {
      btn.classList.toggle('is-on', on);
      btn.setAttribute('aria-pressed', String(on));
    }
  }
  function toggleCalm() {
    const on = !isCalm();
    try { localStorage.setItem(cfg.storageKey, on ? '1' : '0'); } catch { /* storage blocked: the toggle still works for this page */ }
    showCalm(on);
    if (typeof cfg.onCalm === 'function') cfg.onCalm(on);
    say(on ? 'Calm mode on.' : 'Calm mode off.');
  }

  // ---------- help dialog ----------
  function openHelp() {
    const help = $(cfg.helpDialog);
    if (help && !help.open) help.showModal();
  }

  // ---------- keys ----------
  let chordAt = 0;
  let chordKey = '';
  function inField(e) {
    return e.target instanceof Element && e.target.closest('input, textarea, select, [contenteditable]');
  }
  function onKey(e) {
    if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
    if (inField(e)) return;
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
      const name = `${chordKey} ${e.key}`;
      chordAt = 0;
      chordKey = '';
      if (inTime && typeof cfg.chords[name] === 'function') {
        e.preventDefault();
        cfg.chords[name](e);
        return;
      }
    }

    let handled = false;
    const prefixes = Object.keys(cfg.chords).map(c => c.split(' ')[0]);
    if (prefixes.includes(e.key)) {
      chordAt = Date.now();
      chordKey = e.key;
      handled = true;
    } else if (e.key === '?' && $(cfg.helpDialog)) {
      openHelp();
      handled = true;
    } else if (e.key === 'Escape') {
      handled = typeof cfg.onKeyEscape === 'function' && cfg.onKeyEscape(e) !== false;
    } else if (typeof cfg.keys[e.key] === 'function') {
      handled = cfg.keys[e.key](e) !== false;
    }
    if (handled) e.preventDefault();
  }

  // ---------- ambient ----------
  let lastInput = Date.now();
  let idleTimer = 0;
  function arm(ms) {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(onIdle, ms);
  }
  function onIdle() {
    const left = cfg.idleMs - (Date.now() - lastInput);
    if (left > 0) { arm(left); return; }
    if (!document.hidden) body.classList.add('ambient');
  }
  // Input only stamps the time; the one timer checks it when it fires.
  function wake() {
    lastInput = Date.now();
    if (body.classList.contains('ambient')) body.classList.remove('ambient');
  }
  const ambient = {
    enter() { body.classList.add('ambient'); },
    leave() { wake(); },
  };

  // ---------- favicon ----------
  function iconHref(color) {
    return 'data:image/svg+xml,' + encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><circle cx="8" cy="8" r="5" fill="${color}"/>`
      + `<circle cx="8" cy="8" r="7" fill="${color}" opacity=".25"/></svg>`);
  }
  function setIcon(color) {
    let link = document.querySelector('link[rel~="icon"]');
    if (!link) {
      link = document.createElement('link');
      link.rel = 'icon';
      document.head.appendChild(link);
    }
    const href = iconHref(color);
    if (link.getAttribute('href') !== href) link.setAttribute('href', href);
  }

  // ---------- init ----------
  let ready = false;
  function init(opts) {
    Object.assign(cfg, opts || {});
    showCalm(readCalm());
    const calmBtn = $(cfg.calmButton);
    if (calmBtn) calmBtn.addEventListener('click', toggleCalm);

    const help = $(cfg.helpDialog);
    $(cfg.helpButton)?.addEventListener('click', openHelp);
    $(cfg.helpClose)?.addEventListener('click', () => help?.close());
    help?.addEventListener('click', e => { if (e.target === help) help.close(); });

    if (ready) return;
    ready = true;
    body.classList.toggle('paused', document.hidden);
    document.addEventListener('visibilitychange', () => body.classList.toggle('paused', document.hidden));
    document.addEventListener('keydown', onKey);
    for (const type of ['pointermove', 'keydown', 'wheel', 'touchstart']) {
      document.addEventListener(type, wake, { passive: true });
    }
    document.addEventListener('visibilitychange', () => { wake(); arm(cfg.idleMs); });
    arm(cfg.idleMs);
  }

  window.KitFx = { init, toggleCalm, isCalm, openHelp, ambient, setIcon, iconHref };
})();
