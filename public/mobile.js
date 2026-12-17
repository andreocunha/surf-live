// Keep the original video mounted when rotating. The viewport layout also
// works in browsers that require a tap before entering native fullscreen.
export function setupLandscape(main, screen, expand, exit) {
  const landscape = window.matchMedia?.('(orientation: landscape) and (max-height: 540px) and (max-width: 960px), (orientation: landscape) and (max-height: 540px) and (pointer: coarse)');
  let dismissed = false;
  function sync() {
    const available = !!landscape?.matches && !!screen.querySelector('video, iframe');
    main.classList.toggle('landscape', available);
    main.classList.toggle('cinema', available && !dismissed);
    if (!available) dismissed = false;
  }
  function leave() {
    dismissed = true;
    sync();
    expand.focus({ preventScroll: true });
  }
  landscape?.addEventListener('change', sync);
  exit.addEventListener('click', leave);
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && main.classList.contains('cinema') && !document.fullscreenElement) leave();
  });
  new MutationObserver(sync).observe(screen, { childList: true });
  sync();
  return () => {
    if (!main.classList.contains('landscape')) return false;
    dismissed = false;
    sync();
    return true;
  };
}

// Only the header handles drags. Scrolling the scores or the QR instructions
// should never dismiss the sheet.
export function setupSheet(dialog) {
  const header = dialog.querySelector('.sheet-head');
  let drag;
  header.addEventListener('pointerdown', event => {
    if (event.button !== 0 || event.target.closest('button') || drag ||
        getComputedStyle(header).touchAction !== 'none') return;
    drag = { id: event.pointerId, y: event.clientY };
    header.setPointerCapture(event.pointerId);
    dialog.classList.add('dragging');
  });
  header.addEventListener('pointermove', event => {
    if (drag?.id !== event.pointerId) return;
    dialog.style.setProperty('--slide', Math.max(0, event.clientY - drag.y) + 'px');
  });
  function reset() {
    drag = null;
    dialog.classList.remove('dragging');
    dialog.style.removeProperty('--slide');
  }
  header.addEventListener('pointerup', event => {
    if (drag?.id !== event.pointerId) return;
    if (event.clientY - drag.y > Math.min(90, dialog.offsetHeight / 4)) dialog.close();
    reset();
  });
  header.addEventListener('lostpointercapture', reset);
  header.addEventListener('pointercancel', reset);
  dialog.addEventListener('close', reset);
  dialog.addEventListener('click', event => {
    if (event.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) dialog.close();
  });
}
