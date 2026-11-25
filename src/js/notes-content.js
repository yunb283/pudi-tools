const escapeAttribute = (value) =>
  String(value).replace(
    /[&"<>]/g,
    (c) => ({ '&': '&amp;', '"': '&quot;', '<': '&lt;', '>': '&gt;' })[c],
  );
const decodeAttribute = (value) =>
  value.replace(
    /&(quot|apos|lt|gt|amp);/g,
    (_, entity) => ({ quot: '"', apos: "'", lt: '<', gt: '>', amp: '&' })[entity],
  );

export function imageMarkup(source, alt, width) {
  return (
    '<img src="' +
    escapeAttribute(source) +
    '" alt="' +
    escapeAttribute(alt || '图片') +
    '" width="' +
    Math.round(width) +
    '" />'
  );
}

// 保留索引但遮掉代码区域，代码示例中的图片语法不参与缩放。
function maskCode(source) {
  return source
    .replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?^ {0,3}\1[^\n]*(?:\n|$)/gm, (s) =>
      ' '.repeat(s.length),
    )
    .replace(/(`+)([^`]|(?!\1)`)*?\1/g, (s) => ' '.repeat(s.length));
}

export function imageRanges(source) {
  const masked = maskCode(source),
    ranges = [];
  const regex = /<img\b[^>]*>|!\[([^\]\n]*)\]\(([^\s)]+)(?:\s+"[^"]*")?\)/gi;
  for (const match of masked.matchAll(regex)) {
    const raw = source.slice(match.index, match.index + match[0].length);
    const src = match[2] || /\bsrc\s*=\s*(["'])(.*?)\1/i.exec(raw)?.[2];
    if (!src) continue;
    const alt = match[1] ?? decodeAttribute(/\balt\s*=\s*(["'])(.*?)\1/i.exec(raw)?.[2] ?? '图片');
    ranges.push({
      start: match.index,
      end: match.index + raw.length,
      source: decodeAttribute(src),
      alt,
    });
  }
  return ranges;
}

export function resizeMarkdownImage(content, index, source, width) {
  const ranges = imageRanges(content);
  const range = ranges[index];
  if (!range || range.source !== source) return null;
  return (
    content.slice(0, range.start) + imageMarkup(source, range.alt, width) + content.slice(range.end)
  );
}
