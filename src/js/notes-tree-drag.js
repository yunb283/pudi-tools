const parentOf = (path) => path.slice(0, Math.max(0, path.lastIndexOf('/')));
const easing = 'cubic-bezier(0.22, 1, 0.36, 1)';

// Like the toolbar's tab list, calculate slots from a stationary snapshot.
// Animated rows must never change the hit testing or become folder targets.
export function initNoteTreeDrag({ tree, dropRoot, state, reorder, move, interaction }) {
  let drag = null;
  let suppressClick = false;

  tree.addEventListener('pointerdown', (event) => {
    const row = event.target.closest('[data-note]');
    if (
      !row || drag || event.button !== 0 || event.ctrlKey || event.metaKey ||
      event.shiftKey || state().busy
    )
      return;
    event.preventDefault();
    row.focus({ preventScroll: true });
    const paths = state().selectedNotes.includes(row.dataset.note)
      ? [...state().selectedNotes]
      : [row.dataset.note];
    const rows = [...row.parentElement.children].filter((el) => el.matches('[data-note]'));
    for (const row of rows) row.getAnimations?.().forEach((animation) => animation.finish());
    const rects = rows.map((el) => el.getBoundingClientRect());
    const moving = rows.filter((el) => paths.includes(el.dataset.note));
    drag = {
      row,
      rows,
      rects,
      paths,
      moving,
      others: rows.filter((el) => !moving.includes(el)),
      root: state().root,
      canReorder: state().canReorder && moving.length === paths.length,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      x: event.clientX,
      y: event.clientY,
      scrollTop: tree.scrollTop,
      active: false,
      target: null,
      index: null,
      frame: 0,
    };
    interaction(true);
    row.setPointerCapture(event.pointerId);
  });

  function paint() {
    const d = drag;
    if (!d?.active) return;
    if (!d.row.isConnected || state().root !== d.root || state().busy) {
      finish(true);
      return;
    }
    const scroll = tree.scrollTop - d.scrollTop;
    const dy = d.y - d.startY + scroll;
    for (const row of d.moving) row.style.translate = `0 ${dy}px`;

    d.target?.classList.remove('nt-drop-over');
    d.target = null;
    d.index = null;
    const viewport = tree.getBoundingClientRect();
    const inside =
      d.x >= viewport.left && d.x < viewport.right &&
      d.y >= viewport.top && d.y < viewport.bottom;
    // Blank directory space also accepts files, but a note never does.
    const hit = document.elementFromPoint(d.x, d.y);
    const folder = hit?.closest('[data-folder]');
    if (folder && tree.contains(folder)) d.target = folder;
    else if (hit && dropRoot.contains(hit)) d.target = dropRoot;
    else if (inside && hit && tree.contains(hit) && !hit.closest('[data-note]'))
      d.target = hit.closest('[data-move-folder]') ?? tree;
    if (d.target) {
      const destination = d.target.dataset.folder ?? d.target.dataset.moveFolder ?? '';
      if (d.paths.every((path) => parentOf(path) === destination)) d.target = null;
    }
    d.target?.classList.add('nt-drop-over');

    const first = d.rects[0];
    const last = d.rects.at(-1);
    // A note is an insertion slot only amongst its siblings, never a container.
    if (
      !folder && !d.target && inside && d.canReorder && d.y + scroll >= first.top &&
      (d.y + scroll <= last.bottom || hit === tree || hit === d.row.parentElement)
    ) {
      d.index = d.others.findIndex((row) => {
        const rect = d.rects[d.rows.indexOf(row)];
        return d.y + scroll < rect.top + rect.height / 2;
      });
      if (d.index === -1) d.index = d.others.length;
    }
    const order = [...d.others];
    if (d.index !== null) order.splice(d.index, 0, ...d.moving);
    else order.splice(0, order.length, ...d.rows);
    let top = first.top;
    for (const row of order) {
      const i = d.rows.indexOf(row);
      const rect = d.rects[i];
      if (!d.moving.includes(row)) row.style.translate = `0 ${top - rect.top}px`;
      const gap =
        i + 1 < d.rects.length
          ? d.rects[i + 1].top - rect.bottom
          : parseFloat(getComputedStyle(row).marginBottom) || 0;
      top += rect.height + gap;
    }
  }

  function autoScroll() {
    if (!drag?.active) return;
    const rect = tree.getBoundingClientRect();
    if (drag.x >= rect.left && drag.x < rect.right && drag.y >= rect.top && drag.y < rect.bottom) {
      if (drag.y < rect.top + 28) tree.scrollTop -= Math.ceil((rect.top + 28 - drag.y) / 3);
      else if (drag.y > rect.bottom - 28) tree.scrollTop += Math.ceil((drag.y - rect.bottom + 28) / 3);
    }
    paint();
    if (drag) drag.frame = requestAnimationFrame(autoScroll);
  }

  document.addEventListener('pointermove', (event) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    drag.x = event.clientX;
    drag.y = event.clientY;
    if (!drag.active) {
      if (Math.hypot(drag.x - drag.startX, drag.y - drag.startY) < 6) return;
      drag.active = true;
      tree.classList.add('nt-reordering');
      for (const row of drag.moving) row.classList.add('nt-dragging');
      drag.frame = requestAnimationFrame(autoScroll);
    }
    event.preventDefault();
    paint();
  });

  function finish(cancelled = false) {
    const d = drag;
    if (!d) return;
    drag = null;
    cancelAnimationFrame(d.frame);
    interaction(false);
    d.target?.classList.remove('nt-drop-over');
    tree.classList.remove('nt-reordering');
    if (d.row.hasPointerCapture(d.pointerId)) d.row.releasePointerCapture(d.pointerId);
    if (d.active) {
      suppressClick = true;
      setTimeout(() => { suppressClick = false; }, 0);
    }
    if (!d.active) return;
    const valid =
      !cancelled && d.row.isConnected &&
      state().root === d.root && !state().busy;
    const positions = d.rows.map((row) => row.getBoundingClientRect());
    const before = d.index === null ? null : d.others[d.index] ?? null;
    if (valid && d.index !== null) {
      for (const row of d.moving) d.row.parentElement.insertBefore(row, before);
      reorder(d.paths, before?.dataset.note ?? null);
    }
    // Keep the same DOM for the settling animation, as in the tab list.
    d.rows.forEach((row, i) => {
      row.style.transition = 'none';
      row.style.translate = '0 0px';
      const slot = row.getBoundingClientRect();
      const offset = positions[i].top - slot.top;
      row.style.translate = `0 ${offset}px`;
      row.getBoundingClientRect();
      row.style.transition = '';
      row.style.translate = '';
      row.classList.remove('nt-dragging');
      if (offset && row.animate) {
        row.animate([{ translate: `0 ${offset}px` }, { translate: '0 0px' }], {
          duration: 240,
          easing,
        });
      }
    });
    if (valid && d.target)
      move(d.paths, d.target.dataset.folder ?? d.target.dataset.moveFolder ?? '');
  }

  document.addEventListener('pointerup', (event) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    if (drag.active) {
      drag.x = event.clientX;
      drag.y = event.clientY;
      paint();
    }
    finish();
  });
  document.addEventListener('pointercancel', (event) => {
    if (event.pointerId === drag?.pointerId) finish(true);
  });
  tree.addEventListener('lostpointercapture', (event) => {
    if (event.pointerId === drag?.pointerId) finish(true);
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && drag) {
      event.preventDefault();
      finish(true);
    }
  });
  window.addEventListener('blur', () => finish(true));
  tree.addEventListener('click', (event) => {
    if (suppressClick) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, true);
}
