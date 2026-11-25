import assert from 'node:assert/strict';
import test from 'node:test';
import { createNoteSession } from '../src/js/notes-session.js';
import { imageMarkup, imageRanges, resizeMarkdownImage } from '../src/js/notes-content.js';
import { notesMarkdown, previewBlocks, composePreviewBlocks } from '../src/js/notes-markdown.js';
import { createNoteSelection } from '../src/js/notes-selection.js';
import { createNotesStorage } from '../src/js/notes-storage.js';
import {
  fitNoteImage,
  zoomNoteImage,
  panNoteImage,
  initNoteImageViewer,
} from '../src/js/notes-image-viewer.js';

test('viewer wheel zooms with or without Ctrl, supports zooming out and resets to fit', () => {
  const target = (extra = {}) => ({
    listeners: {},
    style: {},
    classList: { add() {}, remove() {} },
    addEventListener(type, callback) {
      this.listeners[type] = callback;
    },
    ...extra,
  });
  const stage = target({
    clientWidth: 1000,
    clientHeight: 600,
    getBoundingClientRect: () => ({ left: 20, top: 50 }),
    hasPointerCapture: () => false,
  });
  const image = target({
    removeAttribute(name) {
      delete this[name];
    },
  });
  const elements = Object.fromEntries(
    ['imageFit', 'imageActual', 'imageClose', 'imageDimensions'].map((id) => [id, target()]),
  );
  elements.originalImage = image;
  const viewer = target({
    querySelector: () => stage,
    showModal() {
      this.open = true;
    },
  });
  const previousObserver = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class {
    observe() {}
  };
  try {
    const controller = initNoteImageViewer({ viewer, $: (id) => elements[id] });
    controller.open({ src: 'fixture.png', naturalWidth: 4000, naturalHeight: 2000 });
    const fittedWidth = image.style.width;
    let prevented = 0,
      stopped = 0;
    const wheel = {
      ctrlKey: false,
      deltaY: -100,
      deltaMode: 0,
      clientX: 520,
      clientY: 350,
      preventDefault() {
        prevented++;
      },
      stopPropagation() {
        stopped++;
      },
    };
    stage.listeners.wheel(wheel);
    const wheelWidth = parseFloat(image.style.width);
    assert.ok(wheelWidth > parseFloat(fittedWidth));
    stage.listeners.wheel({ ...wheel, ctrlKey: true });
    assert.ok(parseFloat(image.style.width) > wheelWidth);
    stage.listeners.wheel({ ...wheel, deltaY: 100 });
    assert.ok(Math.abs(parseFloat(image.style.width) - wheelWidth) < 1e-6);
    assert.equal(prevented, 3);
    assert.equal(stopped, 3);
    elements.imageFit.listeners.click();
    assert.equal(image.style.width, fittedWidth);
  } finally {
    globalThis.ResizeObserver = previousObserver;
  }
});

test('large note images fit both dimensions while smaller images keep their original size', () => {
  const large = fitNoteImage(4000, 2000, 1000, 600);
  assert.equal(large.scale, 968 / 4000);
  assert.ok(large.width * large.scale <= 1000 - 32);
  assert.ok(large.height * large.scale <= 600 - 32);
  assert.equal(large.x, 16);
  const small = fitNoteImage(200, 100, 1000, 600);
  assert.equal(small.scale, 1);
  assert.deepEqual([small.x, small.y], [400, 250]);
});

test('image zoom stays anchored under the pointer and panning cannot lose the whole image', () => {
  const view = fitNoteImage(4000, 2000, 1000, 600);
  const point = [360, 250];
  const zoomed = zoomNoteImage(view, view.scale * 2, ...point);
  assert.equal((point[0] - view.x) / view.scale, (point[0] - zoomed.x) / zoomed.scale);
  assert.equal((point[1] - view.y) / view.scale, (point[1] - zoomed.y) / zoomed.scale);
  const moved = panNoteImage(zoomed, 40, -30);
  assert.equal(moved.x, zoomed.x + 40);
  assert.equal(moved.y, zoomed.y - 30);
  const far = panNoteImage(zoomed, 1e9, -1e9);
  assert.ok(far.x <= far.viewportWidth - 48);
  assert.ok(far.y + far.height * far.scale >= 48);
});

test('Ctrl toggles notes, Shift selects a visible range and Ctrl+Shift adds a range', () => {
  const selection = createNoteSelection(),
    visible = ['a', 'b', 'c', 'd', 'e'];
  selection.click('b', visible);
  assert.deepEqual(selection.click('e', visible, { shift: true }), ['b', 'c', 'd', 'e']);
  assert.deepEqual(selection.click('c', visible, { ctrl: true }), ['b', 'd', 'e']);
  assert.deepEqual(selection.click('a', visible, { ctrl: true, shift: true }), [
    'b',
    'd',
    'e',
    'a',
    'c',
  ]);
  assert.deepEqual(selection.click('a', visible), ['a']);
  selection.retain(['b']);
  assert.deepEqual(selection.paths, []);
});

test('browser folder rename moves nested notes and deletion leaves sibling names intact', async () => {
  const savedStorage = globalThis.localStorage;
  const data = new Map();
  globalThis.localStorage = {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
  };
  try {
    const store = createNotesStorage();
    await store.folder({ relative: '工作' });
    await store.folder({ relative: '工作/子目录' });
    await store.folder({ relative: '工作副本' });
    await store.folder({ relative: 'attachments' });
    const doc = await store.save({
      relative: '工作/子目录/note.md',
      content: 'keep',
      expected: null,
    });
    await store.renameFolder({ relative: '工作', name: '项目' });
    assert.deepEqual(await store.read({ relative: '项目/子目录/note.md' }), doc);
    await assert.rejects(store.renameFolder({ relative: '项目', name: '工作副本' }));
    assert.equal(
      (await store.library()).entries.some((e) => e.relative === 'attachments'),
      false,
    );
    await store.removeFolder({ relative: '项目' });
    await assert.rejects(store.read({ relative: '项目/子目录/note.md' }));
    assert.ok((await store.library()).entries.some((e) => e.relative === '工作副本'));
  } finally {
    globalThis.localStorage = savedStorage;
  }
});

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
    const result = composePreviewBlocks(
      model.blocks,
      [{ key: '0', unchanged: false, markdown: '1\n2\n3\n' }],
      model.trailing,
    );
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
