// Yüzen kamera kutuları: sürükleme, köşeden ve iki parmakla boyutlandırma.
window.createTiles = (stage) => {
  'use strict';
  let overlayMode = true;

  function clampTileToStage(tile) {
    if (!overlayMode) return;
    const sr = stage.getBoundingClientRect();
    if (sr.width < 10 || sr.height < 10) return;
    const tr = tile.getBoundingClientRect();
    let left = tr.left - sr.left;
    let top = tr.top - sr.top;
    const maxW = Math.max(150, sr.width * 0.78);
    let w = Math.min(Math.max(120, tr.width), maxW);
    tile.style.width = `${Math.round(w)}px`;
    const h = w * (10 / 16);
    left = Math.max(6, Math.min(left, sr.width - w - 6));
    top = Math.max(6, Math.min(top, sr.height - h - 58));
    tile.style.left = `${Math.round(left)}px`;
    tile.style.top = `${Math.round(top)}px`;
    tile.style.right = 'auto';
    tile.style.bottom = 'auto';
  }

  // Taşınmamış kutular CSS ile sağ altta durur; yalnızca elle taşınanlar düzeltilir.
  const keepInside = (tile) => { if (tile.style.left) clampTileToStage(tile); };

  function resizeTileBy(tile, deltaPx) {
    if (!overlayMode) return;
    const sr = stage.getBoundingClientRect();
    const tr = tile.getBoundingClientRect();
    const minW = 120;
    const maxW = Math.max(220, sr.width * 0.78);
    const newW = Math.max(minW, Math.min(maxW, tr.width + deltaPx));
    // Anchor around current center-bottom so it stays natural
    const left = tr.left - sr.left - (newW - tr.width);
    const top = tr.top - sr.top - (newW - tr.width) * (10 / 16);
    tile.style.width = `${Math.round(newW)}px`;
    tile.style.left = `${Math.round(left)}px`;
    tile.style.top = `${Math.round(top)}px`;
    tile.style.right = 'auto';
    tile.style.bottom = 'auto';
    clampTileToStage(tile);
  }

  function attachFloatingControls(tile) {
    if (tile.dataset.floatBound) return;
    tile.dataset.floatBound = '1';

    // +/- zoom buttons
    tile.querySelectorAll('.zoom-btn').forEach((btn) => {
      btn.addEventListener('pointerdown', (e) => e.stopPropagation());
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        resizeTileBy(tile, btn.dataset.zoom === '+' ? 50 : -50);
      });
    });

    // Prevent volume slider from triggering drag
    const vol = tile.querySelector('.cam-vol');
    if (vol) vol.addEventListener('pointerdown', (e) => e.stopPropagation());

    // Corner resize handle (mouse + touch)
    const handle = tile.querySelector('.cam-resize-handle');
    if (handle) {
      handle.addEventListener('pointerdown', (e) => {
        if (!overlayMode) return;
        e.stopPropagation();
        e.preventDefault();
        handle.setPointerCapture(e.pointerId);
        const sr = stage.getBoundingClientRect();
        const tr = tile.getBoundingClientRect();
        const startX = e.clientX;
        const startW = tr.width;
        const startLeft = tr.left - sr.left;
        const startTop = tr.top - sr.top;
        tile.style.left = `${Math.round(startLeft)}px`;
        tile.style.top = `${Math.round(startTop)}px`;
        tile.style.right = 'auto';
        tile.style.bottom = 'auto';
        tile.classList.add('dragging');

        const onMove = (ev) => {
          const dx = ev.clientX - startX;
          const maxW = Math.max(220, sr.width * 0.78);
          const newW = Math.max(120, Math.min(maxW, startW + dx));
          tile.style.width = `${Math.round(newW)}px`;
        };
        const onUp = () => {
          tile.classList.remove('dragging');
          handle.removeEventListener('pointermove', onMove);
          handle.removeEventListener('pointerup', onUp);
          handle.removeEventListener('pointercancel', onUp);
          clampTileToStage(tile);
        };
        handle.addEventListener('pointermove', onMove);
        handle.addEventListener('pointerup', onUp);
        handle.addEventListener('pointercancel', onUp);
      });
    }

    // Drag to move + 2-finger pinch-to-zoom (Pointer Events)
    const activePointers = new Map();
    let dragStart = null;
    let pinchStart = null;

    tile.addEventListener('pointerdown', (e) => {
      if (!overlayMode) return;
      if (e.target.closest('button, input, .cam-resize-handle, .cam-vol')) return;
      e.preventDefault();
      tile.setPointerCapture(e.pointerId);
      activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      const sr = stage.getBoundingClientRect();
      const tr = tile.getBoundingClientRect();
      const curLeft = tr.left - sr.left;
      const curTop = tr.top - sr.top;
      tile.style.left = `${Math.round(curLeft)}px`;
      tile.style.top = `${Math.round(curTop)}px`;
      tile.style.right = 'auto';
      tile.style.bottom = 'auto';
      tile.classList.add('dragging');

      if (activePointers.size === 1) {
        dragStart = { x: e.clientX, y: e.clientY, left: curLeft, top: curTop };
        pinchStart = null;
      } else if (activePointers.size === 2) {
        const pts = Array.from(activePointers.values());
        const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        pinchStart = { dist: Math.max(dist, 10), width: tr.width, left: curLeft, top: curTop };
        dragStart = null;
      }
    });

    tile.addEventListener('pointermove', (e) => {
      if (!activePointers.has(e.pointerId)) return;
      activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (activePointers.size === 2 && pinchStart) {
        const pts = Array.from(activePointers.values());
        const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        const sr = stage.getBoundingClientRect();
        const maxW = Math.max(220, sr.width * 0.78);
        const newW = Math.max(120, Math.min(maxW, pinchStart.width * (dist / pinchStart.dist)));
        tile.style.width = `${Math.round(newW)}px`;
      } else if (activePointers.size === 1 && dragStart) {
        const dx = e.clientX - dragStart.x;
        const dy = e.clientY - dragStart.y;
        const sr = stage.getBoundingClientRect();
        const w = tile.offsetWidth;
        const h = tile.offsetHeight;
        const left = Math.max(6, Math.min(dragStart.left + dx, sr.width - w - 6));
        const top = Math.max(6, Math.min(dragStart.top + dy, sr.height - h - 56));
        tile.style.left = `${Math.round(left)}px`;
        tile.style.top = `${Math.round(top)}px`;
      }
    });

    const endPtr = (e) => {
      activePointers.delete(e.pointerId);
      if (activePointers.size === 0) {
        dragStart = null;
        pinchStart = null;
        tile.classList.remove('dragging');
        clampTileToStage(tile);
      }
    };
    tile.addEventListener('pointerup', endPtr);
    tile.addEventListener('pointercancel', endPtr);
  }

  window.addEventListener('resize', () => {
    if (!overlayMode) return;
    document.querySelectorAll('.cam-tile:not(.hidden)').forEach(keepInside);
  });

  attachFloatingControls(document.getElementById('localCamTile'));
  return {
    attach: attachFloatingControls,
    clampAll: () => { if (overlayMode) document.querySelectorAll('.cam-tile:not(.hidden)').forEach(keepInside); },
    get overlay() { return overlayMode; },
    set overlay(v) { overlayMode = v; },
  };
};
