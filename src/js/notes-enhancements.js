import { imageMarkup, resizeMarkdownImage } from './notes-content.js';
import { initNoteImageViewer } from './notes-image-viewer.js';

const parent = (path) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');
const nameOf = (path) => path.split('/').at(-1);
const message = (error) => String(error?.message ?? error);

export function initNotesEnhancements(ctx) {
  const { page, $, storage, prefs, toast, withBusy, flush, state } = ctx;
  let interaction = false,
    syncing = false,
    menuPath = '',
    menuFolder = false,
    actionMode = '',
    actionPath = '',
    actionFolder = false,
    actionPaths = [],
    dragging = null,
    suppressClick = false;
  const node = (tag, attrs = {}, html = '') => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    el.innerHTML = html;
    return el;
  };
  const menu = node(
    'div',
    { class: 'nt-context', id: 'nt-context', role: 'menu', hidden: '' },
    '<button role="menuitem" data-action="new-note" hidden>新建笔记</button><button role="menuitem" data-action="new-folder" hidden>新建子文件夹</button><button role="menuitem" data-action="rename">重命名 <kbd>F2</kbd></button><button role="menuitem" data-action="move">移动到文件夹…</button><button role="menuitem" data-action="reveal">打开本地文件位置</button><hr><button role="menuitem" class="danger" data-action="delete">删除 <kbd>Delete</kbd></button>',
  );
  const dialog = node(
    'dialog',
    { id: 'nt-manageDialog', 'aria-labelledby': 'nt-manageTitle' },
    '<form id="nt-manageForm"><div class="dialog-head"><h2 id="nt-manageTitle"></h2></div><p id="nt-manageDescription"></p><label class="dialog-label" for="nt-manageName">笔记名称</label><input id="nt-manageName" class="dialog-input" maxlength="100" autocomplete="off"><label class="dialog-label" for="nt-manageFolder">目标文件夹</label><select id="nt-manageFolder" class="dialog-input"></select><p id="nt-manageError" role="alert"></p><div class="dialog-actions"><button class="btn" type="button" id="nt-manageCancel">取消</button><button class="btn primary" id="nt-manageOk">确定</button></div></form>',
  );
  const viewer = node(
    'dialog',
    {
      class: 'nt-image-viewer',
      id: 'nt-imageViewer',
      'aria-label': '图片查看',
    },
    '<header><span id="nt-imageDimensions"></span><span class="nt-viewer-hint">滚轮缩放 · 左键拖动</span><div class="nt-viewer-actions"><button type="button" class="btn" id="nt-imageFit">适应窗口</button><button type="button" class="btn" id="nt-imageActual">100%</button><button type="button" class="btn" id="nt-imageClose">关闭 · Esc</button></div></header><div class="nt-viewer-scroll"><img id="nt-originalImage" alt="笔记图片" draggable="false"></div>',
  );
  page.append(menu, dialog, viewer);
  const imageViewer = initNoteImageViewer({ viewer, $ });
  const pictureInput = node('input', {
    type: 'file',
    accept: 'image/png,image/jpeg,image/gif,image/webp,image/bmp',
    multiple: '',
    hidden: '',
    id: 'nt-pictureInput',
  });
  page.append(pictureInput);
  const pictureButton = node(
    'button',
    {
      class: 'icon',
      id: 'nt-insertImage',
      title: '插入图片 · 也可 Ctrl+V 粘贴',
      'aria-label': '插入图片',
    },
    '<svg viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8" cy="8" r="2"/><path d="m3 18 6-6 4 4 4-6 4 5"/></svg>',
  );
  const ruleButton = node(
    'button',
    {
      class: 'icon',
      title: '插入 Markdown 分割线',
      'aria-label': '插入分割线',
      'data-format': 'hr',
    },
    '—',
  );
  // 格式按钮在原模块初始化后追加，横线操作单独绑定。
  ruleButton.addEventListener('click', () => {
    if (!state().session || state().busy) return;
    const el = $('editor');
    el.setRangeText('\n\n---\n\n', el.selectionStart, el.selectionEnd, 'end');
    ctx.editContent(el.value);
    el.focus();
  });
  const fontLabel = node('label', { class: 'nt-font-label' }, '字号 ');
  const font = node('select', { id: 'nt-fontSize', 'aria-label': '笔记字号' });
  for (const size of [12, 14, 16, 18, 20, 24, 28, 32]) font.append(new Option(size + ' px', size));
  fontLabel.append(font);
  page.querySelector('.format-tools').append(ruleButton, pictureButton, fontLabel);
  function fontSize(value) {
    const size = Math.min(32, Math.max(12, Number(value) || 14));
    page.style.setProperty('--note-font', size + 'px');
    font.value = String(size);
    prefs.fontSize = size;
    ctx.persistPrefs();
  }
  fontSize(prefs.fontSize);
  font.addEventListener('change', () => fontSize(font.value));
  const dropRoot = node(
    'button',
    {
      class: 'nt-root-drop',
      'data-move-folder': '',
      title: '把笔记拖到这里移回笔记库根目录',
    },
    '笔记库根目录',
  );
  $('tree').before(dropRoot);
  $('tree').dataset.moveFolder = '';

  function hideMenu() {
    menu.hidden = true;
    menuPath = '';
  }
  $('tree').addEventListener('contextmenu', (event) => {
    const row = event.target.closest('[data-note],[data-folder]');
    if (!row || state().busy) return;
    event.preventDefault();
    event.stopPropagation();
    menuFolder = row.hasAttribute('data-folder');
    menuPath = menuFolder ? row.dataset.folder : row.dataset.note;
    if (!menuFolder) ctx.selectContextNote(menuPath);
    const multiple = !menuFolder && state().selectedNotes.length > 1;
    menu.querySelector('[data-action="new-note"]').hidden = !menuFolder;
    menu.querySelector('[data-action="new-folder"]').hidden = !menuFolder;
    menu.querySelector('[data-action="move"]').hidden = menuFolder;
    menu.querySelector('[data-action="rename"]').hidden = multiple;
    menu.querySelector('[data-action="reveal"]').hidden = multiple;
    menu.querySelector('[data-action="reveal"]').textContent = menuFolder
      ? '打开本地文件夹'
      : '打开本地文件位置';
    menu.hidden = false;
    menu.style.left = Math.min(event.clientX, window.innerWidth - 210) + 'px';
    menu.style.top =
      Math.max(8, Math.min(event.clientY, window.innerHeight - menu.offsetHeight - 8)) + 'px';
    menu.querySelector('button:not([hidden])').focus();
  });
  document.addEventListener('pointerdown', (event) => {
    if (!menu.contains(event.target)) hideMenu();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') hideMenu();
  });
  menu.addEventListener('keydown', (event) => {
    const items = [...menu.querySelectorAll('button:not([hidden])')];
    const i = items.indexOf(document.activeElement);
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      items[(i + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus();
    }
  });
  function manage(kind, path, folder = false) {
    if (state().busy) return;
    hideMenu();
    actionMode = kind;
    actionPath = path;
    actionFolder = folder;
    actionPaths =
      !folder && state().selectedNotes.includes(path) ? [...state().selectedNotes] : [path];
    const multiple = !folder && actionPaths.length > 1;
    const noun = folder ? '文件夹' : '笔记';
    $('manageTitle').textContent =
      (kind === 'delete' ? '删除' : kind === 'rename' ? '重命名' : '移动') + noun;
    if (multiple) $('manageTitle').textContent += '（' + actionPaths.length + ' 篇）';
    $('manageDescription').textContent =
      kind === 'delete'
        ? '删除「' +
          nameOf(path) +
          '」？' +
          (folder
            ? storage.desktop
              ? '文件夹及其全部内容将移入系统回收站。'
              : '这会删除文件夹及其中的全部浏览器草稿。'
            : storage.desktop
              ? '文件将移入系统回收站，引用的图片附件会保留。'
              : '这会删除当前浏览器中的笔记草稿。')
        : folder
          ? '文件夹及其内容会同步更名，当前打开的笔记会继续保留。'
          : '修改会同步到本地 MD 文件。';
    if (multiple)
      $('manageDescription').textContent =
        (kind === 'delete' ? '删除所选 ' : '移动所选 ') +
        actionPaths.length +
        ' 篇笔记：' +
        actionPaths.map(nameOf).join('、') +
        (kind === 'delete' && storage.desktop ? '。文件将移入系统回收站。' : '');
    $('manageName').previousElementSibling.textContent = noun + '名称';
    $('manageName').value = folder ? nameOf(path) : nameOf(path).replace(/\.(md|markdown)$/i, '');
    $('manageName').hidden = kind !== 'rename';
    $('manageName').previousElementSibling.hidden = kind !== 'rename';
    $('manageFolder').replaceChildren(new Option('笔记库根目录', ''));
    for (const entry of state().entries.filter((e) => e.folder))
      $('manageFolder').append(new Option(entry.relative, entry.relative));
    $('manageFolder').value = parent(path);
    $('manageFolder').hidden = kind !== 'move';
    $('manageFolder').previousElementSibling.hidden = kind !== 'move';
    $('manageError').textContent = '';
    $('manageOk').textContent = kind === 'delete' ? '删除' : kind === 'rename' ? '重命名' : '移动';
    dialog.showModal();
    (kind === 'rename' ? $('manageName') : $('manageOk')).focus();
  }
  menu.addEventListener('click', (event) => {
    const action = event.target.closest('[data-action]')?.dataset.action,
      path = menuPath,
      folder = menuFolder;
    if (!action || !path) return;
    if (action === 'new-note' || action === 'new-folder') {
      hideMenu();
      ctx.openNew(action === 'new-folder' ? 'folder' : 'new', '', path);
    } else if (action === 'reveal') {
      hideMenu();
      void (folder ? storage.open(ctx.fullPath(path)) : storage.reveal(ctx.fullPath(path))).catch(
        (e) => toast(message(e)),
      );
    } else manage(action, path, folder);
  });
  $('manageCancel').addEventListener('click', () => {
    if (!state().busy) dialog.close();
  });
  dialog.addEventListener('cancel', (event) => {
    if (state().busy) event.preventDefault();
  });
  async function moveNote(relative, destination) {
    if (relative === destination) return true;
    if (!(await flush())) return false;
    const s = state(),
      document = await storage.read({ root: s.root, relative });
    const result = await storage.move({
      root: s.root,
      relative,
      destination,
      expected: document.revision,
    });
    ctx.writeDraft(null, s.root, relative);
    ctx.prefsMoved(relative, destination);
    const selected = s.session?.relative === relative;
    await ctx.refreshEntries();
    if (selected) {
      ctx.createSession(destination, result, null);
      ctx.sessionStatus('saved');
    }
    toast('已移动到 ' + (parent(destination) || '笔记库根目录'));
    return true;
  }
  function destinations(paths, folder) {
    const targets = paths.map((path) => (folder ? folder + '/' : '') + nameOf(path));
    const existing = state().entries.map((entry) => entry.relative.toLowerCase());
    const used = new Set();
    targets.forEach((target, index) => {
      const key = target.toLowerCase();
      if (used.has(key) || (target !== paths[index] && existing.includes(key)))
        throw new Error('目标位置已有同名文件或所选笔记重名：' + nameOf(target));
      used.add(key);
    });
    return targets;
  }
  async function moveNotes(paths, folder) {
    const targets = destinations(paths, folder);
    const completed = [];
    try {
      for (let i = 0; i < paths.length; i++) {
        if (paths[i] !== targets[i] && !(await moveNote(paths[i], targets[i]))) return false;
        completed.push(targets[i]);
      }
    } catch (error) {
      throw new Error('已移动 ' + completed.length + '/' + paths.length + ' 篇。' + message(error));
    } finally {
      ctx.selectNotes([...completed, ...paths.slice(completed.length)]);
    }
    toast('已移动 ' + paths.length + ' 篇笔记');
    return true;
  }
  $('manageForm').addEventListener('submit', (event) => {
    event.preventDefault();
    void withBusy(async () => {
      $('manageOk').disabled = true;
      try {
        if (actionFolder) {
          if (!(await flush())) return;
          const s = state();
          const selected = s.session?.relative.startsWith(actionPath + '/')
            ? s.session.relative
            : null;
          let destination = null;
          if (actionMode === 'rename') {
            const name = $('manageName').value.trim();
            if (!ctx.validNoteName(name)) throw new Error('请输入有效的文件夹名称');
            destination = (parent(actionPath) ? parent(actionPath) + '/' : '') + name;
            if (destination === actionPath) {
              dialog.close();
              return;
            }
            await storage.renameFolder({
              root: s.root,
              relative: actionPath,
              name,
            });
          } else {
            await storage.removeFolder({ root: s.root, relative: actionPath });
            if (selected) ctx.clearSession();
          }
          ctx.folderPathsChanged(actionPath, destination);
          await ctx.refreshEntries();
          if (selected && destination)
            await ctx.loadNote(destination + selected.slice(actionPath.length));
          toast(
            destination
              ? '文件夹已重命名'
              : storage.desktop
                ? '文件夹已移入回收站'
                : '文件夹已删除',
          );
        } else if (actionPaths.length > 1 && actionMode === 'move') {
          if (!(await moveNotes(actionPaths, $('manageFolder').value))) return;
        } else if (actionMode === 'delete') {
          if (!(await flush())) return;
          const s = state();
          let completed = 0;
          try {
            for (const path of actionPaths) {
              const document = await storage.read({
                root: s.root,
                relative: path,
              });
              await storage.remove({
                root: s.root,
                relative: path,
                expected: document.revision,
              });
              ctx.writeDraft(null, s.root, path);
              delete prefs.stars[s.root + '/' + path];
              if (state().session?.relative === path) ctx.clearSession();
              completed++;
            }
          } catch (error) {
            throw new Error(
              '已删除 ' + completed + '/' + actionPaths.length + ' 篇。' + message(error),
            );
          } finally {
            ctx.persistPrefs();
            await ctx.refreshEntries();
            ctx.selectNotes(actionPaths.slice(completed));
          }
          toast(storage.desktop ? '笔记已移入回收站' : '笔记已删除');
        } else {
          const original = nameOf(actionPath),
            suffix = /\.(md|markdown)$/i.exec(original)?.[0] || '.md';
          let destination;
          if (actionMode === 'rename') {
            const name = $('manageName')
              .value.trim()
              .replace(/\.(md|markdown)$/i, '');
            if (!name || /[<>:"/\\|?*\u0000-\u001f]/.test(name) || /[. ]$/.test(name))
              throw new Error('请输入有效的笔记名称');
            destination = (parent(actionPath) ? parent(actionPath) + '/' : '') + name + suffix;
          } else
            destination = ($('manageFolder').value ? $('manageFolder').value + '/' : '') + original;
          if (!(await moveNote(actionPath, destination))) return;
        }
        dialog.close();
      } catch (error) {
        $('manageError').textContent = message(error);
      } finally {
        $('manageOk').disabled = false;
      }
    });
  });
  $('tree').addEventListener('keydown', (event) => {
    const row = event.target.closest('[data-note],[data-folder]');
    const path = row?.dataset.note ?? row?.dataset.folder;
    if (path && ['F2', 'Delete'].includes(event.key)) {
      if (
        event.key === 'F2' &&
        !row.hasAttribute('data-folder') &&
        state().selectedNotes.length > 1
      )
        return;
      event.preventDefault();
      manage(event.key === 'F2' ? 'rename' : 'delete', path, row.hasAttribute('data-folder'));
    }
  });

  $('tree').addEventListener('pointerdown', (event) => {
    const row = event.target.closest('[data-note]');
    if (
      !row ||
      event.button !== 0 ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      state().busy
    )
      return;
    event.preventDefault();
    row.focus({ preventScroll: true });
    interaction = true;
    dragging = {
      path: row.dataset.note,
      paths: state().selectedNotes.includes(row.dataset.note)
        ? [...state().selectedNotes]
        : [row.dataset.note],
      x: event.clientX,
      y: event.clientY,
      active: false,
      target: null,
    };
    row.setPointerCapture(event.pointerId);
  });
  const dragLabel = node('div', { class: 'nt-drag-label', hidden: '' });
  page.append(dragLabel);
  document.addEventListener('pointermove', (event) => {
    if (!dragging) return;
    if (!dragging.active && Math.hypot(event.clientX - dragging.x, event.clientY - dragging.y) < 7)
      return;
    event.preventDefault();
    dragging.active = true;
    interaction = true;
    dragLabel.hidden = false;
    dragLabel.textContent =
      dragging.paths.length > 1 ? dragging.paths.length + ' 篇笔记' : nameOf(dragging.path);
    dragLabel.style.left = event.clientX + 13 + 'px';
    dragLabel.style.top = event.clientY + 13 + 'px';
    dragging.target?.classList.remove('nt-drop-over');
    const hovered = document
      .elementFromPoint(event.clientX, event.clientY)
      ?.closest('[data-folder],[data-move-folder]');
    dragging.target =
      hovered && ($('tree').contains(hovered) || hovered === dropRoot) ? hovered : null;
    dragging.target?.classList.add('nt-drop-over');
    const rect = $('tree').getBoundingClientRect();
    if (event.clientY < rect.top + 28) $('tree').scrollTop -= 12;
    if (event.clientY > rect.bottom - 28) $('tree').scrollTop += 12;
  });
  function endDrag(event) {
    if (!dragging) return;
    const drag = dragging;
    dragging = null;
    interaction = false;
    dragLabel.hidden = true;
    drag.target?.classList.remove('nt-drop-over');
    if (!drag.active) return;
    suppressClick = true;
    setTimeout(() => {
      suppressClick = false;
    }, 0);
    if (event.type === 'pointercancel' || !drag.target) return;
    const folder = drag.target.dataset.folder ?? drag.target.dataset.moveFolder;
    void withBusy(() => moveNotes(drag.paths, folder));
  }
  document.addEventListener('pointerup', endDrag);
  document.addEventListener('pointercancel', endDrag);
  $('tree').addEventListener(
    'click',
    (event) => {
      if (suppressClick) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    },
    true,
  );

  const shell = page.querySelector('.shell'),
    area = $('editorArea');
  const sideSeparator = node('button', {
    class: 'nt-splitter nt-side-splitter',
    role: 'separator',
    'aria-label': '调整目录宽度',
    'aria-orientation': 'vertical',
    title: '拖动调整目录宽度',
  });
  const editSeparator = node('button', {
    class: 'nt-splitter nt-edit-splitter',
    role: 'separator',
    'aria-label': '调整编辑与预览宽度',
    'aria-orientation': 'vertical',
    title: '拖动调整编辑与预览宽度',
  });
  shell.querySelector('.sidebar').after(sideSeparator);
  area.querySelector('.source-pane').after(editSeparator);
  function layout() {
    page.style.setProperty(
      '--notes-sidebar',
      Math.min(400, Math.max(170, Number(prefs.sidebarWidth) || 258)) + 'px',
    );
    page.style.setProperty(
      '--notes-edit-ratio',
      Math.min(75, Math.max(25, Number(prefs.editorRatio) || 48)) + '%',
    );
  }
  layout();
  function splitter(button, side) {
    let moving = false;
    button.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      moving = true;
      interaction = true;
      button.setPointerCapture(event.pointerId);
    });
    button.addEventListener('pointermove', (event) => {
      if (!moving) return;
      const rect = (side ? shell : area).getBoundingClientRect();
      if (side)
        prefs.sidebarWidth = Math.min(rect.width * 0.45, Math.max(170, event.clientX - rect.left));
      else
        prefs.editorRatio = Math.min(
          75,
          Math.max(25, ((event.clientX - rect.left) / rect.width) * 100),
        );
      layout();
    });
    for (const type of ['pointerup', 'pointercancel'])
      button.addEventListener(type, () => {
        moving = false;
        interaction = false;
        ctx.persistPrefs();
      });
    button.addEventListener('keydown', (event) => {
      if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
      event.preventDefault();
      if (side)
        prefs.sidebarWidth =
          (Number(prefs.sidebarWidth) || 258) + (event.key === 'ArrowLeft' ? -10 : 10);
      else
        prefs.editorRatio =
          (Number(prefs.editorRatio) || 48) + (event.key === 'ArrowLeft' ? -2 : 2);
      layout();
      ctx.persistPrefs();
    });
  }
  splitter(sideSeparator, true);
  splitter(editSeparator, false);

  async function addPictures(files) {
    if (!files.length || !state().session) return;
    ctx.prepareInsertion?.();
    const selection = [$('editor').selectionStart, $('editor').selectionEnd];
    await withBusy(async () => {
      if (!(await flush())) return;
      const s = state(),
        markup = [];
      for (const file of files) {
        if (file.size > 32 * 1024 * 1024) throw new Error('图片不能超过 32 MB');
        const bitmap = await createImageBitmap(file);
        const width = Math.min(640, bitmap.width);
        bitmap.close();
        const source = await storage.addImage({
          root: s.root,
          relative: s.session.relative,
          bytes: new Uint8Array(await file.arrayBuffer()),
          type: file.type || 'image/png',
        });
        markup.push(imageMarkup(source, file.name || '粘贴的图片', width));
      }
      const editor = $('editor');
      editor.setRangeText('\n\n' + markup.join('\n\n') + '\n\n', selection[0], selection[1], 'end');
      ctx.editContent(editor.value);
      await flush();
      toast('已插入 ' + markup.length + ' 张图片');
    });
  }
  pictureButton.addEventListener('click', () => {
    if (state().session && !state().busy) pictureInput.click();
    else toast('请先打开一篇笔记');
  });
  pictureInput.addEventListener('change', () => {
    const files = [...pictureInput.files];
    pictureInput.value = '';
    void addPictures(files);
  });
  $('editor').addEventListener('paste', (event) => {
    const files = [...(event.clipboardData?.items || [])]
      .filter((item) => item.type.startsWith('image/'))
      .map((item) => item.getAsFile())
      .filter(Boolean);
    if (files.length) {
      event.preventDefault();
      void addPictures(files);
    }
  });
  $('preview').addEventListener('paste', (event) => {
    const files = [...(event.clipboardData?.items || [])]
      .filter((item) => item.type.startsWith('image/'))
      .map((item) => item.getAsFile())
      .filter(Boolean);
    if (files.length) {
      event.preventDefault();
      void addPictures(files);
    }
  });

  function originalImage(image) {
    imageViewer.open(image);
  }
  page.addEventListener('notes:preview', () => {
    for (const image of $('preview').querySelectorAll('img')) {
      const wrapper = node('span', { class: 'nt-image-block' });
      wrapper.contentEditable = 'false';
      image.replaceWith(wrapper);
      wrapper.append(image);
      image.title = '点击查看大图，滚轮缩放、左键拖动；拖动右下角调整笔记显示宽度';
      image.tabIndex = 0;
      const resize = node(
        'button',
        {
          class: 'nt-image-resize',
          title: '拖动缩放图片',
          'aria-label': '缩放图片',
        },
        '↘',
      );
      const size = node('span', { class: 'nt-image-size' });
      wrapper.append(resize, size);
      const refresh = () => {
        size.textContent = Math.round(image.getBoundingClientRect().width) + ' px';
      };
      image.addEventListener('load', refresh);
      requestAnimationFrame(refresh);
      image.addEventListener('click', () => originalImage(image));
      image.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          originalImage(image);
        }
      });
      let resizing = null;
      resize.addEventListener('pointerdown', (event) => {
        if (state().busy) return;
        event.preventDefault();
        event.stopPropagation();
        resizing = {
          x: event.clientX,
          width: image.getBoundingClientRect().width,
        };
        interaction = true;
        resize.setPointerCapture(event.pointerId);
      });
      resize.addEventListener('pointermove', (event) => {
        if (!resizing) return;
        image.style.width =
          Math.max(40, Math.min(8192, resizing.width + event.clientX - resizing.x)) + 'px';
        image.style.height = 'auto';
        refresh();
      });
      for (const type of ['pointerup', 'pointercancel'])
        resize.addEventListener(type, (event) => {
          if (!resizing) return;
          resizing = null;
          interaction = false;
          if (event.type === 'pointercancel') return;
          const s = state();
          if (!s.session) return;
          const content = resizeMarkdownImage(
            s.session.content,
            Number(image.dataset.noteIndex),
            image.dataset.noteSource,
            parseFloat(image.style.width) || image.getBoundingClientRect().width,
          );
          if (content === null) {
            toast('此图片语法暂不支持拖动缩放，可在 MD 中设置 width');
            return;
          }
          ctx.editContent(content);
        });
    }
  });

  async function syncLocal() {
    const s = state();
    if (
      !storage.desktop ||
      ctx.isComposing?.() ||
      !s.root ||
      s.busy ||
      s.session?.saving ||
      syncing ||
      interaction ||
      page.classList.contains('hidden') ||
      document.hidden ||
      page.querySelector('dialog[open]')
    )
      return;
    const revision = s.session?.revision;
    syncing = true;
    try {
      const library = await storage.library(s.root);
      const now = state();
      if (
        now.root !== s.root ||
        now.busy ||
        interaction ||
        now.session !== s.session ||
        now.session?.saving ||
        now.session?.revision !== revision
      )
        return;
      const before = s.entries.map((e) => e.relative + ':' + e.modified).join('|'),
        after = library.entries.map((e) => e.relative + ':' + e.modified).join('|');
      if (before !== after) ctx.replaceEntries(library.entries);
      if (!s.session) return;
      let disk;
      try {
        disk = await storage.read({
          root: s.root,
          relative: s.session.relative,
        });
      } catch (error) {
        if (
          state().session !== s.session ||
          state().root !== s.root ||
          state().busy ||
          interaction ||
          s.session.saving ||
          s.session.revision !== revision
        )
          return;
        if (library.entries.some((e) => !e.folder && e.relative === s.session.relative))
          throw error;
        if (s.session.dirty) {
          ctx.setBlocked(true);
          ctx.showError('本地文件已被删除或移动，未保存修改仍保留。请另存为新笔记。', true);
        } else {
          ctx.clearSession();
          toast('笔记已同步本地删除或移动');
        }
        return;
      }
      if (
        state().session !== s.session ||
        state().root !== s.root ||
        state().busy ||
        interaction ||
        s.session.saving ||
        s.session.revision !== revision
      )
        return;
      if (disk.revision !== s.session.revision) {
        if (s.session.dirty) {
          ctx.setBlocked(true);
          ctx.showError('文件已在本地修改，当前编辑内容已保留。可重新载入或另存为。', true);
        } else {
          const editor = $('editor'),
            position = [
              editor.selectionStart,
              editor.selectionEnd,
              editor.scrollTop,
              $('previewScroll').scrollTop,
            ];
          ctx.createSession(s.session.relative, disk, null);
          ctx.sessionStatus('saved');
          editor.setSelectionRange(position[0], position[1]);
          editor.scrollTop = position[2];
          $('previewScroll').scrollTop = position[3];
          toast('笔记已同步本地修改');
        }
      }
    } catch (error) {
      ctx.showError('同步本地笔记失败：' + message(error));
    } finally {
      syncing = false;
    }
  }
  setInterval(() => void syncLocal(), 1600);
  window.addEventListener('focus', () => void syncLocal());
  new MutationObserver(() => {
    hideMenu();
    if (page.classList.contains('hidden')) {
      if (viewer.open) viewer.close();
    } else void syncLocal();
  }).observe(page, { attributes: true, attributeFilter: ['class'] });
}
