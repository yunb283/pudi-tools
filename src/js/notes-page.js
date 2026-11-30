import DOMPurify from '../vendor/markdown/purify.js';
import { createNoteSession } from './notes-session.js';
import { createNotesStorage, NOTES_LIMIT } from './notes-storage.js';
import { pickImages, readEntryBytes, saveBlob } from './platform.js';
import { initNotesEnhancements } from './notes-enhancements.js';
import { previewBlocks } from './notes-markdown.js';
import { initPreviewEditor } from './notes-preview-editor.js';
import { createNoteSelection } from './notes-selection.js';

const settingsKey = 'pudi-notes-settings-v1';
const draftsPrefix = 'pudi-notes-draft-v1:';
const errorText = (error) => String(error?.message ?? error).replace(/^Error:\s*/, '');
const escapeHTML = (text) =>
  String(text).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const basename = (path) => path.split('/').at(-1);
const folderOf = (path) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');
const titleOf = (path) => basename(path).replace(/\.(md|markdown)$/i, '');
const icon = (name, cls = '') =>
  '<svg class="' + cls + '" aria-hidden="true"><use href="#nt-i-' + name + '"/></svg>';

export function validNoteName(value) {
  const name = value.trim();
  if (
    !name ||
    name.length > 100 ||
    /[<>:"/\\|?*\u0000-\u001f]/.test(name) ||
    /[. ]$/.test(name) ||
    name === '.' ||
    name === '..'
  )
    return false;
  return !/^(con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name);
}

export function initNotesPage() {
  const page = document.getElementById('page-notes');
  const $ = (id) => document.getElementById('nt-' + id);
  const storage = createNotesStorage();
  const selection = createNoteSelection();
  const tree = $('tree');
  let prefs = {};
  try {
    prefs = JSON.parse(localStorage.getItem(settingsKey)) || {};
  } catch {}
  if (!prefs || typeof prefs !== 'object' || Array.isArray(prefs)) prefs = {};
  if (!prefs.stars || typeof prefs.stars !== 'object' || Array.isArray(prefs.stars))
    prefs.stars = {};
  if (!prefs.selected || typeof prefs.selected !== 'object' || Array.isArray(prefs.selected))
    prefs.selected = {};
  if (!prefs.noteOrder || typeof prefs.noteOrder !== 'object' || Array.isArray(prefs.noteOrder))
    prefs.noteOrder = {};
  let root = '',
    entries = [],
    session = null,
    initialized = false,
    loading = null,
    busy = false;
  let filter = 'all',
    mode = 'preview';
  let closed = new Set(),
    saveTimer,
    renderTimer,
    toastTimer,
    dialogMode = 'new',
    copyContent = '',
    blocked = false;
  let confirmResolve;
  const imageCache = new Map();
  let renderedSource = '';
  const previewEditor = initPreviewEditor({
    page,
    preview: $('preview'),
    source: $('editor'),
    canEdit: () => !!session && !busy,
    onChange(content) {
      $('editor').value = content;
      edited({ render: false });
    },
  });
  function persistPrefs() {
    try {
      localStorage.setItem(settingsKey, JSON.stringify(prefs));
    } catch {}
  }
  const draftKey = (library, relative) =>
    draftsPrefix + encodeURIComponent(library) + ':' + encodeURIComponent(relative);
  const starKey = (relative) => root + '/' + relative;
  const starred = (relative) => prefs.stars[starKey(relative)] === true;
  const fullPath = (relative) =>
    storage.desktop
      ? root.replace(/[\\/]$/, '') +
        (root.includes('\\') ? '\\' : '/') +
        relative.replace(/\//g, root.includes('\\') ? '\\' : '/')
      : '浏览器草稿 / ' + relative;

  function toast(message) {
    $('toast').textContent = message;
    $('toast').classList.add('visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => $('toast').classList.remove('visible'), 3500);
  }
  function showError(message, recovery = false) {
    $('errorText').textContent = message;
    $('errorBanner').hidden = false;
    $('reloadNote').hidden = !recovery;
    $('saveAs').hidden = !recovery;
  }
  function clearError() {
    $('errorBanner').hidden = true;
  }
  function writeDraft(value, library, relative) {
    try {
      if (value) localStorage.setItem(draftKey(library, relative), JSON.stringify(value));
      else localStorage.removeItem(draftKey(library, relative));
    } catch {
      showError('恢复草稿暂存失败，请及时点击保存或导出 MD。');
    }
  }
  function getDraft(library, relative) {
    try {
      const draft = JSON.parse(localStorage.getItem(draftKey(library, relative)));
      if (
        draft?.root === library &&
        draft.relative === relative &&
        typeof draft.content === 'string' &&
        typeof draft.revision === 'string'
      )
        return draft;
    } catch {}
    return null;
  }
  function addRecoverableEntries() {
    try {
      const prefix = draftsPrefix + encodeURIComponent(root) + ':';
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (!key?.startsWith(prefix)) continue;
        const relative = decodeURIComponent(key.slice(prefix.length));
        if (!entries.some((e) => e.relative === relative) && getDraft(root, relative))
          entries.push({
            relative,
            folder: false,
            modified: 0,
            recovered: true,
          });
      }
    } catch {}
  }
  function formatTime(timestamp) {
    if (!timestamp) return '恢复草稿';
    const date = new Date(timestamp),
      today = new Date();
    return date.toDateString() === today.toDateString()
      ? '今天 ' +
          date.toLocaleTimeString('zh-CN', {
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
          })
      : date.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' }).replace('/', '-');
  }
  let treeDrag = null;
  let selectionBox = null;
  let suppressTreeClick = false;

  function isTreeBlank(target) {
    return target === tree || target.classList?.contains('empty');
  }

  function treeViewport() {
    const rect = tree.getBoundingClientRect();
    return {
      left: rect.left + tree.clientLeft,
      top: rect.top + tree.clientTop,
      right: rect.left + tree.clientLeft + tree.clientWidth,
      bottom: rect.top + tree.clientTop + tree.clientHeight,
    };
  }

  function ensureSelectionBox() {
    if (!selectionBox) {
      selectionBox = document.createElement('div');
      selectionBox.className = 'tree-selection-box';
      selectionBox.hidden = true;
    }
    if (selectionBox.parentElement !== tree) tree.append(selectionBox);
    return selectionBox;
  }

  function paintTreeDrag() {
    if (!treeDrag) return;
    const viewport = treeViewport();
    const left = Math.max(viewport.left, Math.min(treeDrag.startX, treeDrag.currentX));
    const right = Math.min(viewport.right, Math.max(treeDrag.startX, treeDrag.currentX));
    const top = Math.max(viewport.top, Math.min(treeDrag.startY, treeDrag.currentY));
    const bottom = Math.min(viewport.bottom, Math.max(treeDrag.startY, treeDrag.currentY));
    const box = ensureSelectionBox();
    box.hidden = false;
    box.style.left = left - viewport.left + tree.scrollLeft + 'px';
    box.style.top = top - viewport.top + tree.scrollTop + 'px';
    box.style.width = Math.max(0, right - left) + 'px';
    box.style.height = Math.max(0, bottom - top) + 'px';
    const visible = new Set(visibleNotes());
    const matches = [...tree.querySelectorAll('[data-note]')].filter((row) => {
      if (!visible.has(row.dataset.note)) return false;
      const rect = row.getBoundingClientRect();
      return rect.left < right && rect.right > left && rect.top < bottom && rect.bottom > top;
    });
    selection.replace([...new Set([...treeDrag.base, ...matches.map((row) => row.dataset.note)])]);
    paintSelection();
  }

  function scrollTreeDuringDrag() {
    if (!treeDrag) return;
    const viewport = treeViewport();
    const edge = 28;
    const before = tree.scrollTop;
    if (treeDrag.currentY < viewport.top + edge)
      tree.scrollTop -= Math.ceil((viewport.top + edge - treeDrag.currentY) / 3);
    else if (treeDrag.currentY > viewport.bottom - edge)
      tree.scrollTop += Math.ceil((treeDrag.currentY - viewport.bottom + edge) / 3);
    if (tree.scrollTop !== before) paintTreeDrag();
    treeDrag.frame = requestAnimationFrame(scrollTreeDuringDrag);
  }

  function finishTreeDrag(cancelled = false) {
    if (!treeDrag) return;
    const drag = treeDrag;
    if (!cancelled && drag.moved) paintTreeDrag();
    treeDrag = null;
    cancelAnimationFrame(drag.frame);
    tree.classList.remove('selecting');
    if (selectionBox) selectionBox.hidden = true;
    if (tree.hasPointerCapture(drag.pointerId)) tree.releasePointerCapture(drag.pointerId);
    if (cancelled) {
      selection.replace(drag.base);
      paintSelection();
    } else if (drag.moved) {
      suppressTreeClick = true;
      setTimeout(() => {
        suppressTreeClick = false;
      }, 0);
    }
  }

  tree.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || busy || treeDrag || !isTreeBlank(event.target)) return;
    const viewport = treeViewport();
    if (
      event.clientX < viewport.left ||
      event.clientX > viewport.right ||
      event.clientY < viewport.top ||
      event.clientY > viewport.bottom
    )
      return;
    treeDrag = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      currentX: event.clientX,
      currentY: event.clientY,
      base: event.ctrlKey || event.metaKey ? selection.paths : [],
      moved: false,
      frame: 0,
    };
    tree.setPointerCapture(event.pointerId);
    tree.classList.add('selecting');
  });

  tree.addEventListener('pointermove', (event) => {
    if (!treeDrag || event.pointerId !== treeDrag.pointerId) return;
    treeDrag.currentX = event.clientX;
    treeDrag.currentY = event.clientY;
    if (!treeDrag.moved && Math.hypot(event.clientX - treeDrag.startX, event.clientY - treeDrag.startY) >= 4) {
      treeDrag.moved = true;
      treeDrag.frame = requestAnimationFrame(scrollTreeDuringDrag);
    }
    if (treeDrag.moved) {
      event.preventDefault();
      paintTreeDrag();
    }
  });

  tree.addEventListener('pointerup', (event) => {
    if (!treeDrag || event.pointerId !== treeDrag.pointerId) return;
    treeDrag.currentX = event.clientX;
    treeDrag.currentY = event.clientY;
    finishTreeDrag();
  });

  tree.addEventListener('pointercancel', (event) => {
    if (!treeDrag || event.pointerId !== treeDrag.pointerId) return;
    finishTreeDrag(true);
  });

  tree.addEventListener('scroll', () => {
    if (treeDrag?.moved) paintTreeDrag();
  });

  function renderTree() {
    finishTreeDrag(true);
    if (selectionBox) {
      selectionBox.remove();
      selectionBox = null;
    }
    const files = entries.filter(
      (e) => !e.folder && e.relative !== 'attachments' && !e.relative.startsWith('attachments/'),
    );
    selection.retain(files.map((e) => e.relative));
    $('totalCount').textContent = files.length;
    const query = $('search').value.trim().toLocaleLowerCase();
    let visible = files.filter(
      (e) =>
        e.relative.toLocaleLowerCase().includes(query) &&
        (filter !== 'starred' || starred(e.relative)),
    );
    if (filter === 'recent')
      visible = [...visible].sort((a, b) => b.modified - a.modified).slice(0, 20);
    const folders = new Set(
      entries
        .filter(
          (e) => e.folder && e.relative !== 'attachments' && !e.relative.startsWith('attachments/'),
        )
        .map((e) => e.relative),
    );
    for (const file of files) {
      let parent = folderOf(file.relative);
      while (parent) {
        folders.add(parent);
        parent = folderOf(parent);
      }
    }
    const ordered = [...folders].sort((a, b) => a.localeCompare(b, 'zh-CN', { numeric: true }));
    const savedOrder = Array.isArray(prefs.noteOrder[root]) ? prefs.noteOrder[root] : [];
    const ranks = new Map(savedOrder.map((path, i) => [path, i]));
    const matches = (folder) => visible.some((e) => e.relative.startsWith(folder + '/'));
    const noteHTML = (note, depth) =>
      '<button class="note ' +
      (session?.relative === note.relative ? 'active' : '') +
      '" data-note="' +
      escapeHTML(note.relative) +
      '" style="--depth:' +
      depth +
      '" title="' +
      escapeHTML(note.relative) +
      '" ' +
      (session?.relative === note.relative ? 'aria-current="true"' : '') +
      '>' +
      icon('note') +
      '<span class="note-info"><span class="note-name">' +
      escapeHTML(titleOf(note.relative)) +
      '</span><span class="note-meta">' +
      formatTime(note.modified) +
      ' · ' +
      (note.recovered ? '待恢复' : 'Markdown') +
      '</span></span>' +
      (starred(note.relative) ? '<span class="note-star" aria-label="已收藏">☆</span>' : '') +
      '</button>';
    function branch(parent, depth) {
      let html = ordered
        .filter(
          (path) => folderOf(path) === parent && ((!query && filter === 'all') || matches(path)),
        )
        .map((path) => {
          const expanded = query || filter !== 'all' || !closed.has(path);
          return (
            '<div><button class="folder" style="--depth:' +
            depth +
            '" data-folder="' +
            escapeHTML(path) +
            '" aria-expanded="' +
            !!expanded +
            '">' +
            icon('chevron', 'chevron') +
            icon('folder', 'folder-icon') +
            '<span>' +
            escapeHTML(basename(path)) +
            '</span><span class="folder-count">' +
            visible.filter((e) => e.relative.startsWith(path + '/')).length +
            '</span></button>' +
            '<div data-move-folder="' +
            escapeHTML(path) +
            '" ' +
            (expanded ? '' : 'hidden') +
            '>' +
            branch(path, depth + 1) +
            '</div></div>'
          );
        })
        .join('');
      const direct = visible.filter((e) => folderOf(e.relative) === parent);
      direct.sort((a, b) => {
        if (filter === 'recent') return b.modified - a.modified;
        return (ranks.get(a.relative) ?? Infinity) - (ranks.get(b.relative) ?? Infinity) ||
          a.relative.localeCompare(b.relative, 'zh-CN', { numeric: true });
      });
      return html + direct.map((e) => noteHTML(e, depth)).join('');
    }
    const html = branch('', 0);
    $('tree').innerHTML =
      html ||
      '<div class="empty">' +
        (query || filter !== 'all'
          ? '没有找到笔记<br>试试其他关键词或筛选'
          : '笔记库还是空的<br>点击 + 创建第一篇笔记') +
        '</div>';
    paintSelection();
  }
  function visibleNotes() {
    return [...$('tree').querySelectorAll('[data-note]')]
      .filter((row) => !row.closest('[hidden]'))
      .map((row) => row.dataset.note);
  }
  function paintSelection() {
    $('tree')
      .querySelectorAll('[data-note]')
      .forEach((row) => {
        const selected = selection.has(row.dataset.note);
        row.classList.toggle('selected', selected);
        row.setAttribute('aria-pressed', String(selected));
      });
  }
  function updateCursor() {
    const before = $('editor').value.slice(0, $('editor').selectionStart).split('\n');
    $('cursorPosition').textContent = '行 ' + before.length + '，列 ' + (before.at(-1).length + 1);
  }
  function renderPreview() {
    clearTimeout(renderTimer);
    const text = $('editor').value;
    renderedSource = text;
    const model = previewBlocks(text);
    const fragment = document.createDocumentFragment();
    for (const block of model.blocks) {
      const wrapper = document.createElement('div');
      wrapper.className = 'nt-preview-block';
      wrapper.dataset.noteBlock = block.key;
      if (!block.html) {
        wrapper.hidden = true;
        wrapper.contentEditable = 'false';
      }
      // 在带 Tauri IPC 权限的页面中绝不直接插入 Markdown 生成的原始 HTML。
      wrapper.append(
        DOMPurify.sanitize(block.html, {
          RETURN_DOM_FRAGMENT: true,
          USE_PROFILES: { html: true },
          SANITIZE_NAMED_PROPS: true,
          FORBID_TAGS: [
            'style',
            'form',
            'button',
            'textarea',
            'select',
            'iframe',
            'object',
            'embed',
            'video',
            'audio',
            'source',
          ],
          FORBID_ATTR: [
            'style',
            'srcset',
            'id',
            'name',
            'contenteditable',
            'data-note-block',
            'data-note-source',
            'data-note-index',
            'data-note-href',
            'data-note-placeholder',
          ],
        }),
      );
      wrapper.querySelectorAll('[class]').forEach((element) => {
        for (const name of [...element.classList])
          if (name.startsWith('nt-')) element.classList.remove(name);
      });
      fragment.append(wrapper);
    }
    // 仅保留任务复选框，并从零构建元素，不能携带原始 HTML 的属性。
    fragment.querySelectorAll('input').forEach((input) => {
      const li = input.closest('li');
      if (!li || input.type !== 'checkbox') {
        input.remove();
        return;
      }
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.disabled = true;
      box.checked = input.checked;
      box.setAttribute('aria-label', '待办状态');
      input.replaceWith(box);
      li.classList.add('task-list-item');
    });
    // 预览中的外链交给默认浏览器；阻止未知协议与自动加载的远程图片。
    fragment.querySelectorAll('a').forEach((link) => {
      const href = link.getAttribute('href') || '';
      link.dataset.noteHref = href;
      if (!/^(https?:\/\/|mailto:|#)/i.test(href)) link.removeAttribute('href');
      link.setAttribute('rel', 'noopener noreferrer');
    });
    fragment.querySelectorAll('img').forEach((image, index) => {
      const source = image.getAttribute('src') || '';
      image.dataset.noteSource = source;
      image.dataset.noteIndex = index;
      if (/^data:image\/(png|jpeg|gif|webp);base64,/i.test(source)) return;
      image.removeAttribute('src');
      if (storage.desktop && session && source && !/^([a-z][\w+.-]*:|[\/\\])/i.test(source)) {
        const args = { root, relative: session.relative, source: '' };
        try {
          args.source = decodeURIComponent(source.split(/[?#]/)[0]);
        } catch {
          args.source = source;
        }
        const key = JSON.stringify(args);
        if (!imageCache.has(key)) {
          const promise = storage.image(args).catch((error) => {
            imageCache.delete(key);
            throw error;
          });
          imageCache.set(key, promise);
        }
        void imageCache
          .get(key)
          .then((url) => {
            if (image.isConnected) image.src = url;
          })
          .catch(() => {
            if (image.isConnected) {
              const missing = document.createElement('span');
              missing.dataset.notePlaceholder = 'image';
              missing.dataset.noteSource = source;
              missing.dataset.noteAlt = image.alt;
              missing.dataset.noteWidth = image.getAttribute('width') || '';
              missing.textContent = '[图片未找到：' + (image.alt || source) + ']';
              image.replaceWith(missing);
            }
          });
        return;
      }
      // 保留说明文字，避免本地笔记预览悄悄发起联网请求。
      const alt = document.createElement('span');
      alt.className = 'image-placeholder';
      alt.dataset.notePlaceholder = 'image';
      alt.dataset.noteSource = source;
      alt.dataset.noteAlt = image.alt;
      alt.dataset.noteWidth = image.getAttribute('width') || '';
      alt.textContent = '[图片：' + (image.alt || source) + ']';
      image.replaceWith(alt);
    });
    $('preview').replaceChildren(fragment);
    page.dispatchEvent(new Event('notes:preview'));
    previewEditor.bind(model);
    updateTextStats();
  }
  function updateTextStats() {
    const text = $('editor').value;
    $('lineNumbers').textContent = text
      .split('\n')
      .map((_, i) => i + 1)
      .join('\n');
    $('lineNumbers').scrollTop = $('editor').scrollTop;
    $('wordCount').textContent = text.replace(/\s/g, '').length + ' 字符';
    updateCursor();
  }
  function setMode(next) {
    mode = next;
    $('editorArea').dataset.mode = mode;
    page.querySelectorAll('.view-switch [data-mode]').forEach((button) => {
      button.classList.toggle('active', button.dataset.mode === mode);
      button.setAttribute('aria-pressed', button.dataset.mode === mode);
    });
  }
  function updateHeader() {
    const opened = !!session;
    $('emptyState').hidden = opened;
    $('editorArea').hidden = !opened;
    for (const id of ['saveNote', 'starNote', 'openLocation', 'footerLocation', 'exportNote'])
      $(id).disabled = !opened || busy;
    $('editor').disabled = !opened || busy;
    $('preview').contentEditable = String(opened && !busy);
    $('preview').setAttribute('aria-readonly', String(!opened || busy));
    page.querySelectorAll('[data-format]').forEach((button) => {
      button.disabled = !opened || busy;
    });
    if (!opened) {
      $('noteTitle').textContent = '笔记';
      $('updatedAt').textContent = '尚未打开笔记';
      $('saveStatus').textContent = '未打开笔记';
      $('filePath').textContent = storage.desktop ? root : '浏览器草稿';
      $('wordCount').textContent = '';
      return;
    }
    $('noteTitle').textContent = titleOf(session.relative);
    $('filePath').textContent = fullPath(session.relative);
    $('footerLocation').title = fullPath(session.relative);
    const entry = entries.find((e) => e.relative === session.relative);
    $('updatedAt').textContent = '更新于 ' + formatTime(entry?.modified);
    $('starNote').classList.toggle('active', starred(session.relative));
    $('starNote').setAttribute('aria-pressed', starred(session.relative));
    $('starNote').setAttribute(
      'aria-label',
      starred(session.relative) ? '取消收藏当前笔记' : '收藏当前笔记',
    );
    $('starNote').title = starred(session.relative) ? '取消收藏' : '收藏笔记';
  }
  function sessionStatus(state, error) {
    $('saveStatus').textContent = {
      saved: storage.desktop ? '已保存到本地' : '浏览器草稿已暂存',
      dirty: '待保存',
      saving: '正在保存…',
      error: '保存失败',
    }[state];
    page
      .querySelector('.doc-meta .save-dot')
      .classList.toggle('save-error', state === 'error' || state === 'dirty');
    if (state === 'error') {
      if (errorText(error).includes('CONFLICT:')) blocked = true;
      showError(errorText(error).replace('CONFLICT: ', ''), true);
    }
    if (state === 'saved') {
      updateHeader();
      renderTree();
    }
  }
  function createSession(relative, document, draft) {
    selection.replace([relative]);
    const libraryRoot = root;
    const recovering = draft && draft.content !== document.content;
    session = createNoteSession({
      root,
      relative,
      content: document.content,
      revision: recovering ? draft.revision : document.revision,
      save: async (args) => {
        const result = await storage.save(args);
        clearError();
        const entry = entries.find((e) => e.relative === relative);
        if (entry) {
          entry.modified = Date.now();
          entry.recovered = false;
        }
        return result;
      },
      draft: (value) => writeDraft(value, libraryRoot, relative),
      status: sessionStatus,
    });
    if (draft && draft.content !== document.content) session.edit(draft.content);
    else if (draft) writeDraft(null, root, relative);
    $('editor').value = session.content;
    $('editor').setSelectionRange(0, 0);
    $('editor').scrollTop = 0;
    $('previewScroll').scrollTop = 0;
    updateHeader();
    renderPreview();
    renderTree();
  }
  async function flush() {
    clearTimeout(saveTimer);
    if (!session?.dirty) return true;
    if (blocked) {
      toast('磁盘文件已变更，请先重新载入或另存为当前内容');
      return false;
    }
    try {
      await session.flush();
      return true;
    } catch (error) {
      toast('保存失败，修改仍保留在编辑器和恢复草稿中');
      return false;
    }
  }
  async function withBusy(action) {
    if (busy) return;
    busy = true;
    updateHeader();
    try {
      return await action();
    } catch (error) {
      showError(errorText(error), !!session);
      toast(errorText(error));
    } finally {
      busy = false;
      updateHeader();
    }
  }
  async function loadNote(relative) {
    clearError();
    blocked = false;
    const draft = getDraft(root, relative);
    let document;
    try {
      document = await storage.read({ root, relative });
    } catch (error) {
      if (!draft) throw error;
      document = { content: '', revision: draft.revision };
      blocked = true;
      showError('原文件已丢失或无法读取。已恢复未保存草稿，请另存为新笔记。', true);
    }
    createSession(relative, document, draft);
    prefs.selected[root] = relative;
    persistPrefs();
    if (draft && draft.content !== document.content) {
      if (blocked || draft.revision !== document.revision) {
        blocked = true;
        sessionStatus(
          'error',
          'CONFLICT: 已恢复未保存草稿，但磁盘文件发生过变更。请另存为，或重新载入磁盘版本。',
        );
      } else {
        toast('已恢复未保存草稿');
        saveTimer = setTimeout(() => {
          void flush();
        }, 800);
      }
    } else sessionStatus('saved');
  }
  async function selectNote(relative) {
    if (session?.relative === relative) return;
    await withBusy(async () => {
      if (await flush()) await loadNote(relative);
    });
  }
  async function refreshEntries() {
    const library = await storage.library(root || null);
    root = library.root;
    entries = library.entries;
    addRecoverableEntries();
    renderTree();
  }
  async function openLibrary(nextRoot) {
    const library = await storage.library(nextRoot || null);
    root = library.root;
    entries = library.entries;
    addRecoverableEntries();
    session = null;
    blocked = false;
    closed = new Set();
    clearError();
    if (storage.desktop) {
      prefs.root = root;
      persistPrefs();
    }
    renderTree();
    updateHeader();
    const selected = prefs.selected[root],
      files = entries.filter((e) => !e.folder);
    if (files.length)
      await loadNote(files.find((e) => e.relative === selected)?.relative || files[0].relative);
  }
  async function activate() {
    if (loading) return loading;
    if (initialized) return;
    loading = withBusy(async () => {
      await openLibrary(storage.desktop && typeof prefs.root === 'string' ? prefs.root : null);
      initialized = true;
    }).finally(() => {
      loading = null;
    });
    return loading;
  }
  function edited({ render = true } = {}) {
    if (!session) return;
    session.edit($('editor').value);
    clearTimeout(renderTimer);
    if (render) renderTimer = setTimeout(renderPreview, 100);
    else updateTextStats();
    clearTimeout(saveTimer);
    if (!blocked)
      saveTimer = setTimeout(() => {
        void flush();
      }, 700);
  }
  function openNew(
    kind = 'new',
    initialName = '',
    targetFolder = folderOf(session?.relative || ''),
  ) {
    if (busy) return;
    if (!root) {
      toast('请先选择可用的笔记库');
      return;
    }
    dialogMode = kind;
    copyContent = kind === 'copy' ? session?.content || '' : '';
    $('newTitle').textContent =
      kind === 'folder' ? '新建文件夹' : kind === 'copy' ? '另存为新笔记' : '新建笔记';
    $('nameLabel').textContent = kind === 'folder' ? '文件夹名称' : '笔记名称';
    $('newName').value = initialName;
    $('newName').setCustomValidity('');
    $('newName').placeholder = kind === 'folder' ? '输入文件夹名称' : '给这篇笔记起个名字';
    $('newHelp').textContent =
      kind === 'folder'
        ? storage.desktop
          ? '将创建真实的本地子文件夹。'
          : '在浏览器草稿中创建文件夹分组。'
        : storage.desktop
          ? '笔记将以 UTF-8 编码保存为独立的 .md 文件。'
          : '浏览器模式暂存草稿，可通过「导出 MD」下载文件。';
    $('createButton').textContent =
      kind === 'folder' ? '创建文件夹' : kind === 'copy' ? '另存为' : '创建笔记';
    const folders = entries
      .filter((e) => e.folder)
      .map((e) => e.relative)
      .sort((a, b) => a.localeCompare(b, 'zh-CN'));
    $('targetFolder').innerHTML =
      '<option value="">笔记库根目录</option>' +
      folders
        .map((path) => '<option value="' + escapeHTML(path) + '">' + escapeHTML(path) + '</option>')
        .join('');
    $('targetFolder').value = targetFolder;
    $('newDialog').showModal();
    $('newName').focus();
  }
  function confirmReload() {
    $('confirmText').textContent =
      '重新载入会放弃当前编辑内容，读取磁盘上的最新版本。需要保留当前修改时，请先另存为新笔记。';
    $('confirmDialog').showModal();
    return new Promise((resolve) => {
      confirmResolve = resolve;
    });
  }
  function finishConfirm(value) {
    $('confirmDialog').close();
    confirmResolve?.(value);
    confirmResolve = null;
  }
  $('confirmOk').addEventListener('click', () => finishConfirm(true));
  $('confirmCancel').addEventListener('click', () => finishConfirm(false));
  $('confirmDialog').addEventListener('cancel', (event) => {
    event.preventDefault();
    finishConfirm(false);
  });
  $('newForm').addEventListener('submit', (event) => {
    event.preventDefault();
    if (busy) return;
    let name = $('newName').value.trim();
    if (dialogMode !== 'folder') name = name.replace(/\.(md|markdown)$/i, '');
    if (!validNoteName(name)) {
      $('newName').setCustomValidity('请输入有效的名称，不能含路径字符或 Windows 保留名称');
      $('newName').reportValidity();
      return;
    }
    const folder = $('targetFolder').value;
    const relative = (folder ? folder + '/' : '') + name + (dialogMode === 'folder' ? '' : '.md');
    const kind = dialogMode,
      snapshot = copyContent;
    void withBusy(async () => {
      $('createButton').disabled = true;
      try {
        if (kind !== 'copy' && !(await flush())) return;
        if (kind === 'folder') await storage.folder({ root, relative });
        else {
          const result = await storage.save({
            root,
            relative,
            content: kind === 'copy' ? snapshot : '# ' + name + '\n\n',
            expected: null,
          });
          // 另存为成功后才能清除原笔记的恢复草稿，磁盘上的原文件保持原样。
          if (kind === 'copy' && session) writeDraft(null, root, session.relative);
          entries.push({ relative, folder: false, modified: Date.now() });
          blocked = false;
          clearError();
          createSession(relative, result, null);
          sessionStatus('saved');
          prefs.selected[root] = relative;
          persistPrefs();
        }
        await refreshEntries();
        closed.delete(folder);
        $('search').value = '';
        filter = 'all';
        syncFilters();
        renderTree();
        $('newDialog').close();
        toast(kind === 'folder' ? '已创建文件夹' : '笔记已保存');
      } catch (error) {
        $('newName').setCustomValidity(errorText(error));
        $('newName').reportValidity();
      } finally {
        $('createButton').disabled = false;
      }
    });
  });
  $('newName').addEventListener('input', () => $('newName').setCustomValidity(''));
  $('targetFolder').addEventListener('change', () => $('newName').setCustomValidity(''));
  page.querySelectorAll('[data-close]').forEach((button) =>
    button.addEventListener('click', () => {
      if (!busy) document.getElementById(button.dataset.close).close();
    }),
  );
  $('newDialog').addEventListener('cancel', (event) => {
    if (busy) event.preventDefault();
  });
  $('newNote').addEventListener('click', () => openNew());
  $('emptyNew').addEventListener('click', () => openNew());
  $('newFolder').addEventListener('click', () => openNew('folder'));
  $('saveAs').addEventListener('click', () => openNew('copy', titleOf(session.relative) + ' 副本'));
  $('reloadNote').addEventListener('click', async () => {
    if (busy || !session) return;
    if (session.dirty && !(await confirmReload())) return;
    void withBusy(async () => {
      const relative = session.relative,
        document = await storage.read({ root, relative });
      writeDraft(null, root, relative);
      clearError();
      blocked = false;
      createSession(relative, document, null);
      sessionStatus('saved');
    });
  });
  $('editor').addEventListener('input', edited);
  $('editor').addEventListener('blur', () => {
    if (renderedSource !== $('editor').value) renderPreview();
  });
  $('editor').addEventListener('scroll', () => {
    $('lineNumbers').scrollTop = $('editor').scrollTop;
  });
  $('editor').addEventListener('click', updateCursor);
  $('editor').addEventListener('keyup', updateCursor);
  document.addEventListener(
    'keydown',
    (event) => {
      if (
        event.key === 'Tab' &&
        !page.classList.contains('hidden') &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey
      ) {
        event.preventDefault();
        event.stopPropagation();
      }
    },
    true,
  );
  $('search').addEventListener('input', renderTree);
  tree.addEventListener('click', (event) => {
    if (suppressTreeClick) {
      suppressTreeClick = false;
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (busy) return;
    const note = event.target.closest('[data-note]');
    if (note) {
      selection.click(note.dataset.note, visibleNotes(), {
        ctrl: event.ctrlKey || event.metaKey,
        shift: event.shiftKey,
      });
      paintSelection();
      if (!event.ctrlKey && !event.metaKey && !event.shiftKey) void selectNote(note.dataset.note);
    }
    const folder = event.target.closest('[data-folder]');
    if (folder) {
      const path = folder.dataset.folder;
      closed.has(path) ? closed.delete(path) : closed.add(path);
      renderTree();
    } else if (!note && isTreeBlank(event.target)) {
      selection.replace([]);
      paintSelection();
    }
  });
  function syncFilters() {
    page.querySelectorAll('[data-filter]').forEach((button) => {
      button.classList.toggle('active', button.dataset.filter === filter);
      button.setAttribute('aria-pressed', button.dataset.filter === filter);
    });
  }
  page.querySelectorAll('[data-filter]').forEach((button) =>
    button.addEventListener('click', () => {
      filter = button.dataset.filter;
      syncFilters();
      renderTree();
    }),
  );
  page
    .querySelectorAll('.view-switch [data-mode]')
    .forEach((button) => button.addEventListener('click', () => setMode(button.dataset.mode)));
  $('starNote').addEventListener('click', () => {
    if (!session) return;
    const key = starKey(session.relative);
    prefs.stars[key] = !prefs.stars[key];
    persistPrefs();
    renderTree();
    updateHeader();
  });
  $('saveNote').addEventListener('click', async () => {
    if (await flush())
      toast(storage.desktop ? '已保存到本地' : '浏览器草稿已暂存，可导出为 MD 文件');
  });
  $('refreshLibrary').addEventListener('click', () => {
    void withBusy(async () => {
      if (!(await flush())) return;
      imageCache.clear();
      await refreshEntries();
      if (session) await loadNote(session.relative);
      toast('笔记目录已刷新');
    });
  });
  $('changeLibrary').addEventListener('click', () => {
    void withBusy(async () => {
      if (!(await flush())) return;
      const selected = await storage.choose();
      if (selected) {
        await openLibrary(selected);
        initialized = true;
      }
    });
  });
  const reveal = async () => {
    if (!session) return;
    try {
      await storage.reveal(fullPath(session.relative));
    } catch (error) {
      toast(errorText(error));
    }
  };
  $('openLocation').addEventListener('click', reveal);
  $('footerLocation').addEventListener('click', reveal);
  $('exportNote').addEventListener('click', async () => {
    if (!session) return;
    const filename = basename(session.relative),
      content = session.content;
    try {
      const dir = storage.desktop ? await storage.choose() : null;
      if (storage.desktop && !dir) return;
      const path = await saveBlob(filename, new TextEncoder().encode(content), dir, {
        unique: true,
      });
      if (path) toast('已导出 Markdown 文件');
    } catch (error) {
      toast(errorText(error));
    }
  });
  async function importEntries(list) {
    if (!list?.length) return;
    await withBusy(async () => {
      if (!root || !(await flush())) return;
      let last = '',
        imported = 0;
      const errors = [];
      for (const file of list) {
        try {
          if (!/\.(md|markdown)$/i.test(file.name)) throw new Error('只支持 Markdown 文件');
          if (file.file?.size > NOTES_LIMIT) throw new Error('文件超过 8 MB');
          if (file.path && storage.desktop) {
            const size = await window.__TAURI__.core.invoke('file_size', {
              path: file.path,
            });
            if (size > NOTES_LIMIT) throw new Error('文件超过 8 MB');
          }
          const bytes = await readEntryBytes(file);
          if (bytes.length > NOTES_LIMIT) throw new Error('文件超过 8 MB');
          const content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
          const name = file.name.replace(/\.(md|markdown)$/i, '');
          if (!validNoteName(name)) throw new Error('文件名不受支持');
          const folder = folderOf(session?.relative || ''),
            prefix = folder ? folder + '/' : '';
          let relative = prefix + name + '.md',
            suffix = 2;
          while (
            entries.some((e) => e.relative.toLocaleLowerCase() === relative.toLocaleLowerCase())
          )
            relative = prefix + name + ' ' + suffix++ + '.md';
          await storage.save({ root, relative, content, expected: null });
          entries.push({ relative, folder: false, modified: Date.now() });
          last = relative;
          imported++;
        } catch (error) {
          errors.push(file.name + '：' + errorText(error));
        }
      }
      await refreshEntries();
      if (last) {
        $('search').value = '';
        filter = 'all';
        syncFilters();
        await loadNote(last);
      }
      if (errors.length) showError(errors.join('\n'));
      toast(
        '已导入 ' +
          imported +
          ' 篇笔记' +
          (errors.length ? '，' + errors.length + ' 篇失败' : '，源文件保持原样'),
      );
    });
  }
  $('importNote').addEventListener('click', () => {
    void (async () => {
      if (busy) return;
      try {
        const list = await pickImages(true, ['md', 'markdown'], {
          title: '导入 Markdown 笔记（复制到笔记库）',
          label: 'Markdown 笔记',
        });
        await importEntries(list);
      } catch (error) {
        toast(errorText(error));
      }
    })();
  });
  page.querySelectorAll('[data-format]').forEach((button) => {
    button.addEventListener('mousedown', (event) => event.preventDefault());
    button.addEventListener('click', () => {
      if (!session || busy) return;
      if (mode === 'preview') setMode('split');
      const editor = $('editor'),
        start = editor.selectionStart,
        end = editor.selectionEnd,
        selected = editor.value.slice(start, end);
      const formats = {
        heading: ['## ', '', '标题'],
        bold: ['**', '**', '加粗文字'],
        italic: ['*', '*', '斜体文字'],
        list: ['- ', '', '列表内容'],
        task: ['- [ ] ', '', '待办事项'],
        quote: ['> ', '', '引用内容'],
        link: ['[', '](https://example.com)', '链接文字'],
        code: ['```text\n', '\n```', '代码内容'],
        hr: ['\n---\n', '', ''],
      };
      const [prefix, suffix, fallback] = formats[button.dataset.format];
      const block = ['heading', 'list', 'task', 'quote', 'code', 'hr'].includes(
        button.dataset.format,
      );
      const leading = block && start > 0 && editor.value[start - 1] !== '\n' ? '\n' : '';
      const text = selected || fallback;
      editor.setRangeText(leading + prefix + text + suffix, start, end, 'end');
      editor.focus();
      editor.setSelectionRange(
        start + leading.length + prefix.length,
        start + leading.length + prefix.length + text.length,
      );
      edited();
    });
  });
  $('preview').addEventListener('click', (event) => {
    const link = event.target.closest('a');
    if (!link) return;
    event.preventDefault();
    if (!event.ctrlKey && !event.metaKey) return;
    const href = link.getAttribute('href') || '';
    if (/^(https?:\/\/|mailto:)/i.test(href)) {
      if (storage.desktop) void storage.open(href).catch((error) => toast(errorText(error)));
      else window.open(href, '_blank', 'noopener,noreferrer');
    }
  });
  document.addEventListener('keydown', (event) => {
    if (
      page.classList.contains('hidden') ||
      !(event.ctrlKey || event.metaKey) ||
      event.altKey ||
      page.querySelector('dialog[open]')
    )
      return;
    const key = event.key.toLowerCase();
    if (['s', 'k', 'n'].includes(key)) {
      event.preventDefault();
      if (key === 's') void flush();
      if (key === 'k') $('search').focus();
      if (key === 'n') openNew();
    }
  });
  // 切去其他工具时仍会自动保存；退出前 flush，异常退出则在下次打开时恢复草稿。
  new MutationObserver(() => {
    if (page.classList.contains('hidden')) void flush();
  }).observe(page, { attributes: true, attributeFilter: ['class'] });
  window.addEventListener('beforeunload', (event) => {
    if (session?.dirty) {
      event.preventDefault();
      event.returnValue = '';
    }
  });
  if (!storage.desktop) $('storageHint').textContent = '浏览器模式 · 暂存草稿，可导出 MD';
  setMode(mode);
  updateHeader();
  initNotesEnhancements({
    page,
    $,
    storage,
    prefs,
    persistPrefs,
    toast,
    showError,
    clearError,
    state: () => ({
      root,
      entries,
      session,
      busy,
      blocked,
      canReorder: filter !== 'recent',
      selectedNotes: selection.paths,
    }),
    selectNotes(paths) {
      selection.replace(paths);
      paintSelection();
    },
    selectContextNote(path) {
      if (!selection.has(path)) selection.replace([path]);
      paintSelection();
    },
    flush,
    withBusy,
    refreshEntries,
    loadNote,
    openNew,
    validNoteName,
    createSession,
    writeDraft,
    fullPath,
    renderTree,
    reorderNotes(paths, before) {
      const folder = folderOf(paths[0]);
      const saved = Array.isArray(prefs.noteOrder[root]) ? prefs.noteOrder[root] : [];
      const ranks = new Map(saved.map((path, i) => [path, i]));
      const siblings = entries.filter((e) => !e.folder && folderOf(e.relative) === folder)
        .map((e) => e.relative)
        .sort((a, b) => (ranks.get(a) ?? Infinity) - (ranks.get(b) ?? Infinity) ||
          a.localeCompare(b, 'zh-CN', { numeric: true }));
      const moving = siblings.filter((path) => paths.includes(path));
      const remaining = siblings.filter((path) => !paths.includes(path));
      const index = before === null ? remaining.length : remaining.indexOf(before);
      if (index < 0) return;
      remaining.splice(index, 0, ...moving);
      prefs.noteOrder[root] = [...saved.filter((path) => folderOf(path) !== folder), ...remaining];
      persistPrefs();
    },
    updateHeader,
    sessionStatus,
    prepareInsertion: () => previewEditor.prepareInsertion(),
    isComposing: () => previewEditor.isComposing(),
    editContent(content) {
      $('editor').value = content;
      edited();
    },
    replaceEntries(next) {
      entries = next;
      addRecoverableEntries();
      renderTree();
    },
    setBlocked(value) {
      blocked = value;
      clearTimeout(saveTimer);
    },
    clearSession() {
      session = null;
      blocked = false;
      clearTimeout(saveTimer);
      clearError();
      updateHeader();
      renderTree();
    },
    prefsMoved(from, to) {
      if (Array.isArray(prefs.noteOrder[root]))
        prefs.noteOrder[root] = prefs.noteOrder[root].map((path) => path === from ? to : path);
      if (prefs.stars[root + '/' + from]) {
        prefs.stars[root + '/' + to] = true;
        delete prefs.stars[root + '/' + from];
      }
      if (prefs.selected[root] === from) prefs.selected[root] = to;
      persistPrefs();
    },
    folderPathsChanged(from, to) {
      const prefix = from + '/';
      const remap = (path) => to + path.slice(from.length);
      if (Array.isArray(prefs.noteOrder[root]))
        prefs.noteOrder[root] = prefs.noteOrder[root].flatMap((path) =>
          path.startsWith(prefix) ? (to ? [remap(path)] : []) : [path]);
      for (const entry of entries.filter((e) => !e.folder && e.relative.startsWith(prefix))) {
        const draft = getDraft(root, entry.relative);
        if (to && draft) {
          try {
            localStorage.setItem(
              draftKey(root, remap(entry.relative)),
              JSON.stringify({ ...draft, relative: remap(entry.relative) }),
            );
          } catch {
            showError('恢复草稿迁移失败，已保留旧路径下的草稿，请及时另存为。');
            continue;
          }
        }
        writeDraft(null, root, entry.relative);
      }
      for (const key of Object.keys(prefs.stars)) {
        if (!key.startsWith(root + '/' + prefix)) continue;
        if (to) prefs.stars[root + '/' + remap(key.slice(root.length + 1))] = prefs.stars[key];
        delete prefs.stars[key];
      }
      if (prefs.selected[root]?.startsWith(prefix)) {
        if (to) prefs.selected[root] = remap(prefs.selected[root]);
        else delete prefs.selected[root];
      }
      closed = new Set(
        [...closed].flatMap((path) =>
          path === from || path.startsWith(prefix) ? (to ? [remap(path)] : []) : [path],
        ),
      );
      persistPrefs();
    },
  });
  return { activate, flush, importEntries };
}
