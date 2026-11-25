import assert from 'node:assert/strict';
import test from 'node:test';
import { createNoteSession } from '../src/js/notes-session.js';
import { imageMarkup, imageRanges, resizeMarkdownImage } from '../src/js/notes-content.js';
import { notesMarkdown, previewBlocks, composePreviewBlocks } from '../src/js/notes-markdown.js';

test('ordinary newlines remain visible in note previews', () => {
  const html = notesMarkdown.parse('# 1\n1\n2\n3\n4\n5');
  assert.match(html, /<p>1<br>2<br>3<br>4<br>5<\/p>/);
  assert.match(notesMarkdown.parse('```text\na\nb\n```'), /a\nb/);
});
test('untouched preview blocks preserve source spelling, references and whitespace', () => {
  const source =
    '\n# heading\n\ntext with __bold__ and [link][r]\n\n```js\na();\n```\n\n[r]: https://example.com\n';
  const model = previewBlocks(source);
  const result = composePreviewBlocks(
    model.blocks,
    model.blocks.map((b) => ({ key: b.key, unchanged: true, markdown: '' })),
    model.trailing,
  );
  assert.equal(result.content, source);
});
test('editing a paragraph does not rewrite neighbouring code or reference definitions', () => {
  const source = '# Header\n\nold text\n\n```js\nlet x = 1;\n```\n\n[ref]: https://example.com\n';
  const model = previewBlocks(source);
  const result = composePreviewBlocks(
    model.blocks,
    model.blocks.map((b) => ({
      key: b.key,
      unchanged: !b.raw.includes('old text'),
      markdown: 'new text\nnext line',
    })),
    model.trailing,
  );
  assert.equal(result.content, source.replace('old text', 'new text\nnext line'));
});
test('browser-created paragraphs and duplicated block ids remain editable', () => {
  const model = previewBlocks('first');
  const result = composePreviewBlocks(
    model.blocks,
    [
      { key: '0', unchanged: false, markdown: 'first' },
      { key: '0', unchanged: false, markdown: 'second' },
    ],
    model.trailing,
  );
  assert.equal(result.content, 'first\n\nsecond\n');
});

test('preview line breaks do not duplicate the existing source newline', () => {
  for (const source of ['1', '1\n']) {
    const model = previewBlocks(source);
    const result = composePreviewBlocks(model.blocks, [
      { key: '0', unchanged: false, markdown: '1\n2\n3\n' },
    ], model.trailing);
    assert.equal(result.content, '1\n2\n3\n');
  }
});

test('image resizing targets the selected image and leaves code examples unchanged', () => {
  const source =
    '`![example](code.png)`\n\n```md\n![example](code.png)\n```\n\n![中文](attachments/a.png)\n<img src="attachments/b.png" alt="第二张" width="400" />';
  assert.equal(imageRanges(source).length, 2);
  const resized = resizeMarkdownImage(source, 1, 'attachments/b.png', 233);
  assert.ok(resized.includes('width="233"'));
  assert.ok(resized.includes('![中文](attachments/a.png)'));
  assert.ok(resized.includes('```md\n![example](code.png)\n```'));
  assert.equal(resizeMarkdownImage(source, 1, 'wrong.png', 100), null);
});
test('inserted images escape attributes and persist an explicit display width', () => {
  assert.equal(
    imageMarkup('attachments/a.png', 'x" onerror="bad', 640),
    '<img src="attachments/a.png" alt="x&quot; onerror=&quot;bad" width="640" />',
  );
});
import { validNoteName } from '../src/js/notes-page.js';

function fixture(save) {
  let draft = null;
  const states = [];
  const session = createNoteSession({
    root: 'library',
    relative: '工作/note.md',
    content: 'original',
    revision: 'v1',
    save,
    draft: (value) => {
      draft = value;
    },
    status: (state, error) => states.push({ state, error }),
  });
  return {
    session,
    get draft() {
      return draft;
    },
    states,
  };
}
function deferred() {
  let resolve, reject;
  const promise = new Promise((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
}

test('typing during an IPC save keeps the latest draft and serializes revisions', async () => {
  const requests = [],
    first = deferred(),
    second = deferred();
  const f = fixture((args) => {
    requests.push(args);
    return requests.length === 1 ? first.promise : second.promise;
  });
  f.session.edit('first change');
  const a = f.session.flush(),
    b = f.session.flush();
  f.session.edit('latest change');
  assert.equal(f.draft.content, 'latest change');
  first.resolve({ revision: 'v2' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(requests.length, 2);
  assert.equal(requests[1].expected, 'v2');
  assert.equal(requests[1].content, 'latest change');
  assert.equal(f.draft.content, 'latest change');
  second.resolve({ revision: 'v3' });
  await Promise.all([a, b]);
  assert.equal(f.session.revision, 'v3');
  assert.equal(f.session.dirty, false);
  assert.equal(f.draft, null);
});

test('reverting to the previous content while a save is pending remains recoverable', async () => {
  const first = deferred(),
    requests = [];
  const f = fixture(async (args) => {
    requests.push(args);
    return requests.length === 1 ? first.promise : { revision: 'v3' };
  });
  f.session.edit('temporary');
  const saving = f.session.flush();
  f.session.edit('original');
  assert.equal(f.session.dirty, true);
  assert.equal(f.draft.content, 'original');
  first.resolve({ revision: 'v2' });
  await saving;
  assert.equal(requests[1].content, 'original');
  assert.equal(requests[1].expected, 'v2');
  assert.equal(f.draft, null);
});

test('failed and conflicting saves preserve content and recovery drafts', async () => {
  let failed = true;
  const f = fixture(async () => {
    if (failed) throw new Error('CONFLICT: changed externally');
    return { revision: 'v2' };
  });
  f.session.edit('keep this');
  await assert.rejects(f.session.flush(), /CONFLICT/);
  assert.equal(f.session.content, 'keep this');
  assert.equal(f.session.revision, 'v1');
  assert.equal(f.session.dirty, true);
  assert.equal(f.draft.content, 'keep this');
  assert.equal(f.states.at(-1).state, 'error');
  failed = false;
  await f.session.flush();
  assert.equal(f.draft, null);
});

test('unchanged notes do not write, empty notes do', async () => {
  const requests = [];
  const f = fixture(async (args) => {
    requests.push(args);
    return { revision: 'v2' };
  });
  await f.session.flush();
  assert.equal(requests.length, 0);
  f.session.edit('');
  await f.session.flush();
  assert.equal(requests[0].content, '');
});

test('Windows file name validation preserves normal Chinese names and rejects paths/devices', () => {
  for (const name of ['工作记录', '2026.11.25', 'COM10', ' hello ', '纹理_v01'])
    assert.equal(validNoteName(name), true, name);
  for (const name of [
    '',
    '.',
    '..',
    '../escape',
    'foo\\bar',
    'NUL',
    'com1.txt',
    'CON',
    'LPT9',
    'COM¹',
    'a:b',
    'trailing.',
    'a\u0000b',
  ])
    assert.equal(validNoteName(name), false, name);
});
