import {
  baseName,
  isSupportedName,
  isTauri,
  pickImages,
  readEntryBytes,
  releaseSrc,
} from './platform.js';

const OCR_EXTS = ['png', 'tga', 'targa', 'jpg', 'jpeg', 'bmp', 'gif', 'webp', 'tif', 'tiff'];
const SVG_NS = 'http://www.w3.org/2000/svg';
const $ = (id) => document.getElementById(id);

function imageUrl(entry) {
  if (entry.file) return URL.createObjectURL(entry.file);
  if (isTauri && entry.path) return window.__TAURI__.core.convertFileSrc(entry.path);
  return null;
}

function waitForImage(image, url) {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      image.onload = null;
      image.onerror = null;
    };
    image.onload = () => {
      cleanup();
      resolve();
    };
    image.onerror = () => {
      cleanup();
      reject(new Error('浏览器无法预览这张图片'));
    };
    image.src = url;
    if (image.complete && image.naturalWidth) {
      cleanup();
      resolve();
    }
  });
}

async function fallbackPreviewUrl(entry) {
  const bytes = await readEntryBytes(entry);
  const lower = entry.name.toLowerCase();
  let decoded;
  if (lower.endsWith('.tif') || lower.endsWith('.tiff')) {
    const { decodeTiff } = await import('./tiff.js');
    decoded = await decodeTiff(bytes);
  } else if (lower.endsWith('.tga') || lower.endsWith('.targa')) {
    const { decodeTga } = await import('./tga.js');
    decoded = decodeTga(bytes);
  } else {
    throw new Error('没有可用的图片预览解码器');
  }
  const canvas = document.createElement('canvas');
  canvas.width = decoded.width;
  canvas.height = decoded.height;
  const context = canvas.getContext('2d');
  context.putImageData(new ImageData(new Uint8ClampedArray(decoded.data), decoded.width, decoded.height), 0, 0);
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(URL.createObjectURL(blob));
      else reject(new Error('图片预览转换失败'));
    }, 'image/png');
  });
}

async function copyText(text) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const field = document.createElement('textarea');
  field.value = text;
  field.style.position = 'fixed';
  field.style.left = '-9999px';
  document.body.appendChild(field);
  field.select();
  const copied = document.execCommand('copy');
  field.remove();
  if (!copied) throw new Error('复制失败');
}

export function initOcr() {
  const importButton = $('ocr-import');
  const recognizeButton = $('ocr-recognize');
  const clearButton = $('ocr-clear');
  const copyAllButton = $('ocr-copy-all');
  const boxesButton = $('ocr-toggle-boxes');
  const detailsButton = $('ocr-toggle-details');
  const detailsPanel = $('ocr-details');
  const resultsPanel = document.querySelector('.ocr-results-panel');
  const stage = $('ocr-image-stage');
  const image = $('ocr-image');
  const empty = $('ocr-image-empty');
  const boxes = $('ocr-boxes');
  const previewStatus = $('ocr-preview-status');
  const fileName = $('ocr-file-name');
  const imageSize = $('ocr-image-size');
  const status = $('ocr-status');
  const elapsed = $('ocr-elapsed');
  const fullText = $('ocr-full-text');
  const regionsBox = $('ocr-regions');
  const regionsEmpty = $('ocr-regions-empty');
  const regionCount = $('ocr-region-count');
  const localNote = $('ocr-local-note');

  if (!isTauri) {
    localNote.textContent = '浏览器预览仅用于查看界面；本地模型推理请在桌面应用中进行。';
  }

  let entry = null;
  let result = null;
  let previewUrl = null;
  let busy = false;
  let ready = false;
  let showBoxes = true;
  let detailsOpen = false;
  let regionRanges = [];
  let selectionRect = null;
  let dragSelection = null;
  let loadVersion = 0;

  function setStatus(message, tone = '') {
    status.textContent = message;
    status.className = tone;
  }

  function syncControls() {
    importButton.disabled = busy;
    clearButton.disabled = busy || !entry;
    recognizeButton.disabled = busy || !ready || !entry || !isTauri;
    recognizeButton.textContent = busy ? '识别中…' : '开始识别';
    recognizeButton.classList.toggle('busy', busy);
    copyAllButton.disabled = busy || !result?.regions?.length;
    boxesButton.disabled = busy || !result?.regions?.length;
    detailsButton.disabled = busy || !result?.regions?.length;
  }

  function syncDetails() {
    detailsPanel.hidden = !detailsOpen;
    resultsPanel.classList.toggle('details-open', detailsOpen);
    detailsButton.textContent = detailsOpen ? '收起明细' : '识别明细';
    detailsButton.setAttribute('aria-expanded', String(detailsOpen));
  }

  function syncBoxes() {
    const visible = showBoxes && !!result?.regions?.length && !!entry;
    boxes.toggleAttribute('hidden', !visible);
    stage.classList.toggle('selectable', visible);
    boxesButton.textContent = showBoxes ? '隐藏框' : '显示框';
    boxesButton.setAttribute('aria-pressed', String(showBoxes));
  }

  function syncImageSelection() {
    const start = fullText.selectionStart;
    const end = fullText.selectionEnd;
    for (const polygon of boxes.querySelectorAll('polygon[data-region-index]')) {
      const range = regionRanges[Number(polygon.dataset.regionIndex)];
      const selected = !!range && end > start && range.start < end && range.end > start;
      polygon.classList.toggle('selected', selected);
    }
  }

  function selectRegionRange(first, last) {
    const range = regionRanges[first];
    const lastRange = regionRanges[last];
    if (!range || !lastRange) return;
    fullText.focus({ preventScroll: true });
    fullText.setSelectionRange(range.start, lastRange.end);
    syncImageSelection();
  }

  function clearTextSelection() {
    fullText.setSelectionRange(fullText.selectionStart, fullText.selectionStart);
    syncImageSelection();
  }

  function imagePoint(event) {
    const matrix = boxes.getScreenCTM();
    if (!matrix || !result) return null;
    const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
    if (point.x < 0 || point.y < 0 || point.x > result.width || point.y > result.height) return null;
    return point;
  }

  function updateSelectionRect(event) {
    if (!dragSelection || !selectionRect || !result) return;
    const point = imagePoint(event) || dragSelection.current;
    dragSelection.current = point;
    const left = Math.min(dragSelection.start.x, point.x);
    const top = Math.min(dragSelection.start.y, point.y);
    selectionRect.setAttribute('x', String(left));
    selectionRect.setAttribute('y', String(top));
    selectionRect.setAttribute('width', String(Math.abs(point.x - dragSelection.start.x)));
    selectionRect.setAttribute('height', String(Math.abs(point.y - dragSelection.start.y)));
  }

  function finishDragSelection(event) {
    if (!dragSelection || event.pointerId !== dragSelection.pointerId) return;
    updateSelectionRect(event);
    const left = Math.min(dragSelection.start.x, dragSelection.current.x);
    const top = Math.min(dragSelection.start.y, dragSelection.current.y);
    const right = Math.max(dragSelection.start.x, dragSelection.current.x);
    const bottom = Math.max(dragSelection.start.y, dragSelection.current.y);
    const selected = [];
    if (right - left >= 4 && bottom - top >= 4) {
      result.regions.forEach((region, index) => {
        const xs = region.points.map((point) => point.x);
        const ys = region.points.map((point) => point.y);
        const regionLeft = Math.min(...xs);
        const regionRight = Math.max(...xs);
        const regionTop = Math.min(...ys);
        const regionBottom = Math.max(...ys);
        if (regionLeft <= right && regionRight >= left && regionTop <= bottom && regionBottom >= top) {
          selected.push(index);
        }
      });
    }
    if (selected.length) {
      selectRegionRange(selected[0], selected[selected.length - 1]);
      setStatus(`已框选 ${selected.length} 段文字`);
    } else {
      clearTextSelection();
    }
    if (stage.hasPointerCapture(event.pointerId)) stage.releasePointerCapture(event.pointerId);
    selectionRect?.toggleAttribute('hidden', true);
    dragSelection = null;
    stage.classList.remove('selecting');
  }

  function releasePreview() {
    if (previewUrl) releaseSrc(previewUrl);
    previewUrl = null;
    image.removeAttribute('src');
  }

  function clearResults() {
    result = null;
    detailsOpen = false;
    regionRanges = [];
    dragSelection = null;
    selectionRect?.remove();
    selectionRect = null;
    stage.classList.remove('selecting');
    fullText.value = '';
    elapsed.textContent = '';
    regionCount.textContent = '0 段';
    boxes.replaceChildren();
    regionsBox.replaceChildren(regionsEmpty);
    regionsEmpty.hidden = false;
    syncDetails();
    syncBoxes();
    syncControls();
  }

  function clear() {
    loadVersion += 1;
    busy = false;
    ready = false;
    entry = null;
    releasePreview();
    image.hidden = true;
    stage.classList.remove('has-image');
    empty.hidden = false;
    previewStatus.textContent = '';
    fileName.textContent = '未选择文件';
    fileName.title = '';
    imageSize.textContent = '-';
    stage.setAttribute('aria-busy', 'false');
    clearResults();
    showBoxes = true;
    syncBoxes();
    setStatus(isTauri ? '导入图片后开始识别' : '浏览器预览：识别功能仅桌面端可用');
  }

  function pointText(points) {
    return points
      .filter((point) => Number.isFinite(point.x) && Number.isFinite(point.y))
      .map((point) => `${Math.round(point.x)},${Math.round(point.y)}`)
      .join(' · ');
  }

  function renderRegions(output) {
    const regions = output.regions;
    boxes.replaceChildren();
    boxes.setAttribute('viewBox', `0 0 ${output.width} ${output.height}`);
    let offset = 0;
    regionRanges = regions.map((region) => {
      const range = { start: offset, end: offset + region.text.length };
      offset += region.text.length + 1;
      return range;
    });
    const fragment = document.createDocumentFragment();
    regions.forEach((region, index) => {
      const points = Array.isArray(region.points) ? region.points : [];
      const polygon = document.createElementNS(SVG_NS, 'polygon');
      polygon.setAttribute('points', points.map((point) => `${point.x},${point.y}`).join(' '));
      polygon.setAttribute('vector-effect', 'non-scaling-stroke');
      polygon.dataset.regionIndex = String(index);
      polygon.appendChild(document.createElementNS(SVG_NS, 'title')).textContent = region.text;
      polygon.addEventListener('click', (event) => {
        event.stopPropagation();
        selectRegionRange(index, index);
        setStatus(`已选择第 ${index + 1} 段文字`);
      });
      polygon.addEventListener('dblclick', (event) => {
        event.preventDefault();
        event.stopPropagation();
        selectRegionRange(index, index);
        setStatus(`已全选第 ${index + 1} 段文字`);
      });
      boxes.appendChild(polygon);

      const item = document.createElement('article');
      item.className = 'ocr-region';
      item.dataset.regionIndex = String(index);

      const head = document.createElement('div');
      head.className = 'ocr-region-head';
      const label = document.createElement('span');
      label.textContent = `第 ${index + 1} 段`;
      const confidence = document.createElement('span');
      confidence.className = 'ocr-confidence';
      confidence.textContent = `置信度 ${(region.confidence * 100).toFixed(1)}%`;
      const copy = document.createElement('button');
      copy.className = 'btn tiny';
      copy.type = 'button';
      copy.textContent = '复制';
      copy.addEventListener('click', async () => {
        try {
          await copyText(region.text);
          setStatus(`已复制第 ${index + 1} 段文字`);
        } catch (_) {
          setStatus('复制失败，请手动选择文字复制', 'error');
        }
      });
      head.append(label, confidence, copy);

      const text = document.createElement('div');
      text.className = 'ocr-region-text';
      text.textContent = region.text;
      const coordinates = document.createElement('div');
      coordinates.className = 'ocr-coordinates';
      coordinates.textContent = `坐标：${pointText(points)}`;
      coordinates.title = `原图坐标：${pointText(points)}`;
      item.append(head, text, coordinates);
      fragment.appendChild(item);
    });
    selectionRect = document.createElementNS(SVG_NS, 'rect');
    selectionRect.classList.add('ocr-selection-rect');
    selectionRect.setAttribute('vector-effect', 'non-scaling-stroke');
    selectionRect.toggleAttribute('hidden', true);
    boxes.appendChild(selectionRect);
    regionsBox.replaceChildren(fragment);
    regionsEmpty.hidden = regions.length > 0;
    if (!regions.length) regionsBox.appendChild(regionsEmpty);
    regionCount.textContent = `${regions.length} 段`;
    fullText.value = regions.map((region) => region.text).join('\n');
    fullText.setSelectionRange(0, 0);
    syncImageSelection();
    syncBoxes();
    syncControls();
  }

  async function loadEntry(nextEntry) {
    if (!nextEntry || !isSupportedName(nextEntry.name, OCR_EXTS)) {
      setStatus('请选择受支持的图片文件', 'error');
      return;
    }
    const version = ++loadVersion;
    entry = nextEntry;
    ready = false;
    releasePreview();
    clearResults();
    image.hidden = true;
    stage.classList.remove('has-image');
    empty.hidden = false;
    previewStatus.textContent = '正在载入图片…';
    fileName.textContent = baseName(nextEntry.name);
    fileName.title = nextEntry.path || nextEntry.name;
    imageSize.textContent = '载入中…';
    stage.setAttribute('aria-busy', 'true');
    syncControls();

    const url = imageUrl(nextEntry);
    if (!url) {
      ready = true;
      previewStatus.textContent = '图片无法预览';
      stage.setAttribute('aria-busy', 'false');
      syncControls();
      return;
    }
    previewUrl = url;
    try {
      await waitForImage(image, url);
      if (version !== loadVersion) return;
      previewUrl = null;
      releaseSrc(url);
      image.hidden = false;
      stage.classList.add('has-image');
      empty.hidden = true;
      previewStatus.textContent = '';
      imageSize.textContent = `${image.naturalWidth} × ${image.naturalHeight}`;
      ready = true;
      setStatus(isTauri ? '图片已载入，可以开始识别' : '图片已载入；识别功能仅桌面端可用');
    } catch (_) {
      if (version !== loadVersion) return;
      releasePreview();
      if (isTauri && nextEntry.path) {
        try {
          const fallbackUrl = await fallbackPreviewUrl(nextEntry);
          if (version !== loadVersion) {
            releaseSrc(fallbackUrl);
            return;
          }
          previewUrl = fallbackUrl;
          await waitForImage(image, fallbackUrl);
          if (version !== loadVersion) return;
          image.hidden = false;
          stage.classList.add('has-image');
          empty.hidden = true;
          imageSize.textContent = `${image.naturalWidth} × ${image.naturalHeight}`;
          previewStatus.textContent = '';
          setStatus('图片已载入，可以开始识别');
        } catch (_) {
          if (version !== loadVersion) return;
          releasePreview();
          imageSize.textContent = '预览不可用';
          previewStatus.textContent = '预览失败，仍可尝试识别';
          setStatus('图片预览失败，可以尝试本地识别', 'warn');
        }
      } else {
        imageSize.textContent = '预览不可用';
        previewStatus.textContent = '浏览器无法预览这张图片';
        setStatus('图片预览失败', 'error');
      }
    } finally {
      if (version === loadVersion) {
        ready = true;
        stage.setAttribute('aria-busy', 'false');
        syncControls();
      }
    }
  }

  async function importEntries(entries) {
    if (busy) {
      setStatus('识别进行中，请稍候再更换图片', 'warn');
      return;
    }
    const selected = entries?.[0];
    if (!selected) return;
    await loadEntry(selected);
    if (entries.length > 1 && ready) setStatus('一次识别一张图片，已选择第一张', 'warn');
  }

  async function recognize() {
    if (!isTauri || busy || !ready || !entry?.path) return;
    busy = true;
    clearResults();
    previewStatus.textContent = '本地识别中…';
    setStatus('正在本地识别，首次使用需要加载模型…');
    syncControls();
    try {
      const output = await window.__TAURI__.core.invoke('ocr_recognize', { path: entry.path });
      if (!output || !Array.isArray(output.regions)) throw new Error('识别结果格式无效');
      result = output;
      renderRegions(output);
      previewStatus.textContent = '';
      elapsed.textContent = `${(output.elapsed_ms / 1000).toFixed(2)} 秒`;
      if (output.regions.length) {
        setStatus(`识别完成，共 ${output.regions.length} 段文字`);
      } else {
        setStatus('未识别到文字，请尝试更清晰的图片', 'warn');
      }
    } catch (error) {
      previewStatus.textContent = '';
      setStatus(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      busy = false;
      stage.setAttribute('aria-busy', 'false');
      syncControls();
    }
  }

  importButton.addEventListener('click', async () => {
    try {
      const entries = await pickImages(false, OCR_EXTS, {
        title: '选择要识别的图片',
        label: '图片文件',
      });
      await importEntries(entries);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error), 'error');
    }
  });
  recognizeButton.addEventListener('click', () => void recognize());
  clearButton.addEventListener('click', clear);
  copyAllButton.addEventListener('click', async () => {
    const text = result?.regions?.map((region) => region.text).join('\n');
    if (!text) return;
    try {
      await copyText(text);
      setStatus('已复制全部文字');
    } catch (_) {
      setStatus('复制失败，请手动选择文字复制', 'error');
    }
  });
  boxesButton.addEventListener('click', () => {
    showBoxes = !showBoxes;
    syncBoxes();
  });
  detailsButton.addEventListener('click', () => {
    detailsOpen = !detailsOpen;
    syncDetails();
  });
  fullText.addEventListener('select', syncImageSelection);
  fullText.addEventListener('keyup', syncImageSelection);
  fullText.addEventListener('click', syncImageSelection);
  document.addEventListener('selectionchange', () => {
    if (document.activeElement === fullText) syncImageSelection();
  });
  stage.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || !result?.regions.length || boxes.hasAttribute('hidden')) return;
    if (event.target instanceof Element && event.target.closest('polygon')) return;
    const point = imagePoint(event);
    if (!point) return;
    dragSelection = { pointerId: event.pointerId, start: point, current: point };
    selectionRect?.toggleAttribute('hidden', false);
    stage.classList.add('selecting');
    stage.setPointerCapture(event.pointerId);
    event.preventDefault();
  });
  stage.addEventListener('pointermove', (event) => {
    if (!dragSelection || event.pointerId !== dragSelection.pointerId) return;
    updateSelectionRect(event);
    event.preventDefault();
  });
  stage.addEventListener('pointerup', finishDragSelection);
  stage.addEventListener('pointercancel', (event) => {
    if (!dragSelection || event.pointerId !== dragSelection.pointerId) return;
    if (stage.hasPointerCapture(event.pointerId)) stage.releasePointerCapture(event.pointerId);
    selectionRect?.toggleAttribute('hidden', true);
    dragSelection = null;
    stage.classList.remove('selecting');
  });

  clear();
  return { importEntries };
}
