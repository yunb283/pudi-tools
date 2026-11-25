const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

export function fitNoteImage(width, height, viewportWidth, viewportHeight) {
  const scale = Math.min(
    1,
    Math.max(1, viewportWidth - 32) / width,
    Math.max(1, viewportHeight - 32) / height,
  );
  return {
    width,
    height,
    viewportWidth,
    viewportHeight,
    scale,
    x: (viewportWidth - width * scale) / 2,
    y: (viewportHeight - height * scale) / 2,
  };
}

export function panNoteImage(view, dx, dy) {
  const width = view.width * view.scale,
    height = view.height * view.scale;
  // 保留一小部分图片在窗口内，防止缩放或拖动后找不到图片。
  const visibleX = Math.min(48, width),
    visibleY = Math.min(48, height);
  return {
    ...view,
    x: clamp(view.x + dx, visibleX - width, view.viewportWidth - visibleX),
    y: clamp(view.y + dy, visibleY - height, view.viewportHeight - visibleY),
  };
}

export function zoomNoteImage(view, scale, x, y) {
  const fit = fitNoteImage(view.width, view.height, view.viewportWidth, view.viewportHeight).scale;
  const next = clamp(scale, Math.min(0.05, fit / 4), 16);
  const ratio = next / view.scale;
  return panNoteImage(
    { ...view, scale: next, x: x - (x - view.x) * ratio, y: y - (y - view.y) * ratio },
    0,
    0,
  );
}

export function initNoteImageViewer({ viewer, $ }) {
  const stage = viewer.querySelector('.nt-viewer-scroll'),
    image = $('originalImage');
  let view = null,
    fitMode = true,
    drag = null;
  function paint() {
    if (!view) return;
    image.style.width = view.width * view.scale + 'px';
    image.style.height = view.height * view.scale + 'px';
    image.style.transform = `translate(${view.x}px, ${view.y}px)`;
    const percent = view.scale * 100;
    $('imageDimensions').textContent =
      (percent < 1 ? percent.toFixed(1) : Math.round(percent)) +
      '% · ' +
      view.width +
      ' × ' +
      view.height;
  }
  function fit() {
    if (!view || !viewer.open) return;
    fitMode = true;
    view = fitNoteImage(view.width, view.height, stage.clientWidth, stage.clientHeight);
    paint();
  }
  function endDrag() {
    if (drag && stage.hasPointerCapture(drag.id)) stage.releasePointerCapture(drag.id);
    drag = null;
    stage.classList.remove('is-dragging');
  }
  $('imageFit').addEventListener('click', fit);
  $('imageActual').addEventListener('click', () => {
    if (!view) return;
    fitMode = false;
    view = zoomNoteImage(view, 1, stage.clientWidth / 2, stage.clientHeight / 2);
    paint();
  });
  $('imageClose').addEventListener('click', () => viewer.close());
  viewer.addEventListener('click', (event) => {
    if (event.target === viewer) viewer.close();
  });
  viewer.addEventListener('close', () => {
    endDrag();
    view = null;
    image.removeAttribute('src');
  });
  stage.addEventListener(
    'wheel',
    (event) => {
      if (!view) return;
      event.preventDefault();
      event.stopPropagation();
      fitMode = false;
      const rect = stage.getBoundingClientRect();
      const delta =
        event.deltaY *
        (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? stage.clientHeight : 1);
      view = zoomNoteImage(
        view,
        view.scale * Math.exp(-clamp(delta, -600, 600) / 500),
        event.clientX - rect.left,
        event.clientY - rect.top,
      );
      paint();
    },
    { passive: false },
  );
  stage.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || !view) return;
    event.preventDefault();
    fitMode = false;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, view };
    stage.setPointerCapture(event.pointerId);
    stage.classList.add('is-dragging');
  });
  stage.addEventListener('pointermove', (event) => {
    if (!drag || drag.id !== event.pointerId) return;
    view = panNoteImage(drag.view, event.clientX - drag.x, event.clientY - drag.y);
    paint();
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'])
    stage.addEventListener(type, endDrag);
  new ResizeObserver(() => {
    if (!view || !viewer.open) return;
    if (fitMode) fit();
    else {
      view = panNoteImage(
        { ...view, viewportWidth: stage.clientWidth, viewportHeight: stage.clientHeight },
        (stage.clientWidth - view.viewportWidth) / 2,
        (stage.clientHeight - view.viewportHeight) / 2,
      );
      paint();
    }
  }).observe(stage);
  return {
    open(source) {
      if (!source.src || !source.naturalWidth || !source.naturalHeight) return;
      image.src = source.currentSrc || source.src;
      image.alt = source.alt || '笔记图片';
      view = { width: source.naturalWidth, height: source.naturalHeight };
      viewer.showModal();
      fit();
    },
  };
}
