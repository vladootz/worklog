/* kit.js: opt-in behaviours for kit.css — data-kit-copy and data-kit-dialog */
(function () {
  'use strict';

  function flash(el, label) {
    if (el.dataset.kitBusy) return;
    var original = el.textContent;
    el.dataset.kitBusy = '1';
    el.textContent = label;
    setTimeout(function () {
      el.textContent = original;
      delete el.dataset.kitBusy;
    }, 1200);
  }

  function copy(el) {
    if (el.dataset.kitBusy) return;
    var text = el.getAttribute('data-kit-copy') || el.textContent.trim();
    try {
      // navigator.clipboard is missing outside a secure context (plain http)
      navigator.clipboard.writeText(text).then(
        function () { flash(el, 'copied'); },
        function () { flash(el, 'copy failed'); }
      );
    } catch (err) {
      flash(el, 'copy failed');
    }
  }

  function openDialog(el) {
    var dialog;
    try { dialog = document.querySelector(el.getAttribute('data-kit-dialog')); } catch (err) { return; }
    if (!(dialog instanceof HTMLDialogElement)) return;
    if (!dialog.hasAttribute('data-kit-dialog-ready')) {
      dialog.setAttribute('data-kit-dialog-ready', '');
      // a click whose target is the dialog itself landed on the backdrop
      dialog.addEventListener('click', function (e) { if (e.target === dialog) dialog.close(); });
    }
    if (!dialog.open) dialog.showModal();
  }

  document.addEventListener('click', function (e) {
    if (!(e.target instanceof Element)) return;
    var copyEl = e.target.closest('[data-kit-copy]');
    if (copyEl) { copy(copyEl); return; }
    var dialogEl = e.target.closest('[data-kit-dialog]');
    if (dialogEl) openDialog(dialogEl);
  });
})();
