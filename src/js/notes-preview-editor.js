import TurndownService from '../vendor/markdown/turndown.js';
import { gfm } from '../vendor/markdown/turndown-gfm.js';
import { composePreviewBlocks } from './notes-markdown.js';
import { imageMarkup } from './notes-content.js';

export function initPreviewEditor({ page, preview, source, onChange, canEdit }) {
  const converter = new TurndownService({
    headingStyle: 'atx',
    codeBlockStyle: 'fenced',
    bulletListMarker: '-',
    emDelimiter: '*',
    strongDelimiter: '**',
    hr: '---',
  });
  converter.use(gfm);
  // Turndown 会裁掉首尾换行，先用标记保留；末尾的额外 BR 是浏览器的光标占位。
  const lineBreakToken = '\uE000' + Math.random().toString(36).slice(2) + '\uE001';
  converter.addRule('noteLineBreak', {
    filter: 'br',
    replacement: (_, node) =>
      !node.nextSibling && (!node.previousSibling || node.previousSibling.nodeName === 'BR')
        ? ''
        : lineBreakToken,
  });
  converter.addRule('noteImage', {
    filter: (node) => node.nodeName === 'IMG' || node.dataset?.notePlaceholder === 'image',
    replacement: (_, node) => {
      const src = node.dataset.noteSource || node.getAttribute('src') || '';
      const alt = node.getAttribute('alt') || node.dataset.noteAlt || '图片';
      const width = Number(node.getAttribute('width'));
      return width
        ? imageMarkup(src, alt, width)
        : '![' + alt.replace(/[\[\]]/g, '\\$&') + '](' + src + ')';
    },
  });
  converter.addRule('notePre', {
    filter: 'pre',
    replacement: (_, node) => {
      const code = node.querySelector('code') || node;
      const language = code.className?.match(/language-([\w-]+)/)?.[1] || '';
      const text = code.textContent.replace(/\n$/, '');
      const fence = '`'.repeat(
        Math.max(3, ...[...text.matchAll(/`+/g)].map((m) => m[0].length + 1)),
      );
      return '\n\n' + fence + language + '\n' + text + '\n' + fence + '\n\n';
    },
  });
  let records = [],
    trailing = '',
    savedRange = null,
    composing = false,
    suppressBlur = false;
  const inertDocument = document.implementation.createHTMLDocument('');

  function cleanClone(element) {
    const clone = inertDocument.importNode(element, true);
    for (const wrapper of clone.querySelectorAll('.nt-image-block')) {
      const image = wrapper.querySelector('img,[data-note-placeholder="image"]');
      if (image) wrapper.replaceWith(image);
      else wrapper.remove();
    }
    clone.querySelectorAll('.nt-image-resize,.nt-image-size').forEach((el) => el.remove());
    clone.querySelectorAll('img,[data-note-placeholder="image"]').forEach((image) => {
      const clean = inertDocument.createElement('img');
      clean.setAttribute('src', image.dataset.noteSource || image.getAttribute('src') || '');
      clean.setAttribute('alt', image.getAttribute('alt') || image.dataset.noteAlt || '');
      const width = image.getAttribute('width') || image.dataset.noteWidth;
      if (width) clean.setAttribute('width', width);
      image.replaceWith(clean);
    });
    clone
      .querySelectorAll('input[type="checkbox"]')
      .forEach((input) => input.toggleAttribute('checked', input.checked));
    clone
      .querySelectorAll('a[data-note-href]')
      .forEach((link) => link.setAttribute('href', link.dataset.noteHref));
    clone
      .querySelectorAll('[contenteditable]')
      .forEach((el) => el.removeAttribute('contenteditable'));
    return clone;
  }
  function canonical(block) {
    return cleanClone(block).innerHTML;
  }
  function markdown(block) {
    return converter.turndown(cleanClone(block)).split(lineBreakToken).join('\n');
  }
  function children() {
    return [...preview.childNodes]
      .filter((node) => node.nodeType === Node.ELEMENT_NODE || node.textContent.trim())
      .map((node) => {
        if (node.nodeType === Node.ELEMENT_NODE) return node;
        const span = document.createElement('span');
        span.textContent = node.textContent;
        return span;
      });
  }
  function collect() {
    const nodes = children();
    const seen = new Set();
    const parts = nodes.map((block, index) => {
      const key = block.dataset.noteBlock ?? 'new-' + index;
      const record = records.find((r) => r.key === key);
      const unchanged = !!record && !seen.has(key) && canonical(block) === record.canonical;
      seen.add(key);
      return { key, unchanged, markdown: unchanged ? '' : markdown(block) };
    });
    return { ...composePreviewBlocks(records, parts, trailing), nodes };
  }
  function commit() {
    if (!canEdit() || composing) return;
    const value = collect().content;
    if (value !== source.value) onChange(value);
  }
  function rememberSelection() {
    const selection = window.getSelection();
    if (
      selection?.rangeCount &&
      preview.contains(selection.anchorNode) &&
      preview.contains(selection.focusNode)
    )
      savedRange = selection.getRangeAt(0).cloneRange();
  }
  document.addEventListener('selectionchange', rememberSelection);
  const linkDialog = document.createElement('dialog');
  linkDialog.id = 'nt-previewLink';
  linkDialog.setAttribute('aria-label', '插入链接');
  linkDialog.innerHTML =
    '<form><div class="dialog-head"><h2>插入链接</h2></div><label class="dialog-label" for="nt-previewLinkLabel">链接文字</label><input class="dialog-input" id="nt-previewLinkLabel" required><label class="dialog-label" for="nt-previewLinkUrl">链接地址</label><input class="dialog-input" id="nt-previewLinkUrl" type="text" placeholder="https://example.com" required><div class="dialog-actions"><button class="btn" type="button">取消</button><button class="btn primary" type="submit">插入</button></div></form>';
  page.append(linkDialog);
  const linkLabel = linkDialog.querySelector('#nt-previewLinkLabel'),
    linkUrl = linkDialog.querySelector('#nt-previewLinkUrl');
  let linkRange = null;
  const escapeHtml = (text) =>
    String(text).replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
    );
  function closeLink() {
    linkDialog.close();
    savedRange = linkRange;
    restore();
    linkRange = null;
    suppressBlur = false;
  }
  linkDialog.querySelector('[type="button"]').addEventListener('click', closeLink);
  linkDialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    closeLink();
  });
  linkUrl.addEventListener('input', () => linkUrl.setCustomValidity(''));
  linkDialog.querySelector('form').addEventListener('submit', (event) => {
    event.preventDefault();
    const url = linkUrl.value.trim();
    if (!/^(https?:\/\/|mailto:|#)/i.test(url)) {
      linkUrl.setCustomValidity('请输入 https://、http://、mailto: 或 # 开头的地址');
      linkUrl.reportValidity();
      return;
    }
    closeLink();
    document.execCommand(
      'insertHTML',
      false,
      '<a href="' + escapeHtml(url) + '">' + escapeHtml(linkLabel.value) + '</a>',
    );
    rememberSelection();
    commit();
  });
  source.addEventListener('focus', () => {
    savedRange = null;
  });
  preview.addEventListener('input', (event) => {
    if (!event.isComposing) commit();
  });
  preview.addEventListener('change', (event) => {
    const input = event.target;
    if (!input.matches('input[type="checkbox"]')) return;
    if (canEdit()) commit();
    else input.checked = !input.checked;
  });
  preview.addEventListener('compositionstart', () => {
    composing = true;
  });
  preview.addEventListener('compositionend', () => {
    composing = false;
    commit();
  });
  preview.addEventListener('focusout', () => {
    queueMicrotask(() => {
      if (
        suppressBlur ||
        linkDialog.open ||
        composing ||
        page.querySelector('.toolbar')?.contains(document.activeElement) ||
        preview.contains(document.activeElement)
      )
        return;
      commit();
      savedRange = null;
    });
  });
  preview.addEventListener('paste', (event) => {
    if ([...(event.clipboardData?.items || [])].some((item) => item.type.startsWith('image/')))
      return;
    event.preventDefault();
    document.execCommand('insertText', false, event.clipboardData?.getData('text/plain') || '');
    commit();
  });
  // 不允许浏览器直接把拖入的 HTML 放进带 IPC 权限的编辑区。
  preview.addEventListener('drop', (event) => {
    event.preventDefault();
  });
  preview.addEventListener('beforeinput', (event) => {
    if (event.inputType === 'insertFromDrop') event.preventDefault();
    if (event.inputType !== 'insertParagraph' || event.isComposing || !canEdit()) return;
    const selection = window.getSelection();
    const node = selection?.anchorNode;
    const element = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
    // 普通正文的回车对应一个换行；列表、标题、引用和代码仍使用各自的块编辑行为。
    if (!element || element.closest('li,h1,h2,h3,h4,h5,h6,blockquote,pre,td,th')) return;
    event.preventDefault();
    document.execCommand('insertLineBreak');
    rememberSelection();
    commit();
  });

  function restore() {
    if (!savedRange || !preview.contains(savedRange.startContainer) || !canEdit()) return false;
    suppressBlur = true;
    preview.focus();
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(savedRange);
    queueMicrotask(() => {
      suppressBlur = false;
    });
    return true;
  }
  function format(kind) {
    if (!restore()) return false;
    if (kind === 'link') {
      linkRange = savedRange.cloneRange();
      suppressBlur = true;
      linkLabel.value = linkRange.toString() || '链接文字';
      linkUrl.value = '';
      linkUrl.setCustomValidity('');
      linkDialog.showModal();
      linkUrl.focus();
      return true;
    }
    document.execCommand('styleWithCSS', false, false);
    const commands = {
      bold: ['bold'],
      italic: ['italic'],
      heading: ['formatBlock', 'h2'],
      list: ['insertUnorderedList'],
      quote: ['formatBlock', 'blockquote'],
      code: ['formatBlock', 'pre'],
      hr: ['insertHorizontalRule'],
    };
    if (kind === 'task')
      document.execCommand(
        'insertHTML',
        false,
        '<ul><li><input type="checkbox" contenteditable="false" aria-label="待办状态">待办事项</li></ul>',
      );
    else if (commands[kind]) document.execCommand(commands[kind][0], false, commands[kind][1]);
    else return false;
    rememberSelection();
    commit();
    return true;
  }
  page.addEventListener(
    'click',
    (event) => {
      const button = event.target.closest('[data-format]');
      if (!button) return;
      if (format(button.dataset.format)) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    },
    true,
  );
  page.addEventListener(
    'mousedown',
    (event) => {
      if (event.target.closest('[data-format]') && savedRange) event.preventDefault();
    },
    true,
  );

  return {
    bind(model) {
      preview.querySelectorAll('input[type="checkbox"]').forEach((input) => {
        input.disabled = false;
        input.contentEditable = 'false';
      });
      savedRange = null;
      records = model.blocks.map((record) => ({
        ...record,
        canonical: canonical(preview.querySelector('[data-note-block="' + record.key + '"]')),
      }));
      trailing = model.trailing;
    },
    isComposing: () => composing,
    prepareInsertion() {
      if (!savedRange || !preview.contains(savedRange.startContainer)) return false;
      commit();
      const collected = collect();
      const block =
        savedRange.startContainer.nodeType === Node.ELEMENT_NODE
          ? savedRange.startContainer
          : savedRange.startContainer.parentElement;
      const wrapper = block.closest('[data-note-block]');
      const position = collected.positions.find((p) => p.key === wrapper?.dataset.noteBlock);
      const offset = position?.end ?? source.value.length;
      source.setSelectionRange(offset, offset);
      savedRange = null;
      return true;
    },
  };
}
