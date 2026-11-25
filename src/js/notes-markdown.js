import { Marked } from '../vendor/markdown/marked.js';

// 笔记按用户输入保留软换行；源码、预览编辑回写和代码块使用同一份解析配置。
export const notesMarkdown = new Marked({ gfm: true, breaks: true });

export function previewBlocks(source) {
  const tokens = notesMarkdown.lexer(source);
  const blocks = [];
  let cursor = 0,
    leading = '';
  for (const token of tokens) {
    const start = source.indexOf(token.raw, cursor);
    // 源码如有不同的换行编码，退回单块，避免把偏移不一致的片段拼回文件。
    if (start < 0)
      return {
        blocks: [{ key: '0', raw: source, leading: '', html: notesMarkdown.parse(source) }],
        trailing: '',
      };
    leading += source.slice(cursor, start);
    cursor = start + token.raw.length;
    if (token.type === 'space') {
      leading += token.raw;
      continue;
    }
    blocks.push({
      key: String(blocks.length),
      raw: token.raw,
      leading,
      html: token.type === 'def' ? '' : notesMarkdown.parser([token]),
    });
    leading = '';
  }
  return {
    blocks: blocks.length ? blocks : [{ key: '0', raw: '', leading: '', html: '<p><br></p>' }],
    trailing: leading + source.slice(cursor),
  };
}

// 不变的块逐字保留；只有用户实际改过的块才从 DOM 转为 Markdown。
export function composePreviewBlocks(records, parts, trailing = '') {
  const seen = new Set();
  let content = '';
  const positions = [];
  for (const part of parts) {
    const record = seen.has(part.key) ? undefined : records.find((r) => r.key === part.key);
    seen.add(part.key);
    const ending = record ? record.raw.match(/\n*$/)?.[0] || '' : '\n';
    const raw =
      record && part.unchanged
        ? record.raw
        : part.markdown + ending.slice((part.markdown.match(/\n*$/)?.[0] || '').length);
    let before = record ? record.leading : '';
    // 新插入的段落需要与前一个块隔开，避免标题、列表或 HTML 图片吞掉后续文字。
    if (content && !record)
      before = '\n'.repeat(Math.max(0, 2 - (content.match(/\n*$/)?.[0].length || 0)));
    content += before;
    positions.push({ key: part.key, start: content.length, end: content.length + raw.length });
    content += raw;
  }
  return { content: content + trailing, positions };
}
