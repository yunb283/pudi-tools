import assert from 'node:assert/strict';
import test from 'node:test';
import { initNoteTreeDrag } from '../src/js/notes-tree-drag.js';

class Element {
  constructor(dataset = {}) {
    this.dataset = dataset;
    this.children = [];
    this.style = {};
    this.listeners = {};
    this.isConnected = true;
    this.scrollTop = 0;
    const classes = new Set();
    this.classList = {
      add: (name) => classes.add(name),
      remove: (name) => classes.delete(name),
      contains: (name) => classes.has(name),
    };
  }
  addEventListener(type, callback) {
    (this.listeners[type] ??= []).push(callback);
  }
  emit(type, event = {}) {
    for (const callback of this.listeners[type] ?? []) callback(event);
  }
  matches(selector) {
    const key = {
      '[data-note]': 'note',
      '[data-folder]': 'folder',
      '[data-move-folder]': 'moveFolder',
    }[selector];
    return key !== undefined && Object.hasOwn(this.dataset, key);
  }
  closest(selector) {
    return this.matches(selector) ? this : this.parentElement?.closest(selector);
  }
  contains(el) {
    return el === this || this.children.some((child) => child.contains(el));
  }
  insertBefore(row, before) {
    row.parentElement?.children.splice(row.parentElement.children.indexOf(row), 1);
    this.children.splice(before === null ? this.children.length : this.children.indexOf(before), 0, row);
    row.parentElement = this;
  }
  getBoundingClientRect() {
    const y = this.parentElement ? this.parentElement.children.indexOf(this) * 50 + 100 : 80;
    const translate = parseFloat(this.style.translate?.split(' ')[1]) || 0;
    const top = y - (this.parentElement?.scrollTop || 0) + translate;
    return { left: 0, right: 240, top, bottom: top + 48, height: 48 };
  }
  focus() {}
  setPointerCapture(id) { this.captured = id; }
  hasPointerCapture(id) { return this.captured === id; }
  releasePointerCapture() { this.captured = null; }
}

function fixture(t, selected = ['c.md']) {
  const old = {};
  const tree = new Element();
  tree.getBoundingClientRect = () => ({ left: 0, right: 240, top: 80, bottom: 600 });
  const rows = ['a.md', 'b.md', 'c.md'].map((note) => new Element({ note }));
  for (const row of rows) tree.insertBefore(row, null);
  const folder = new Element({ folder: 'archive' });
  tree.insertBefore(folder, null);
  const dropRoot = new Element();
  const document = new Element();
  const window = new Element();
  let hit = rows[0];
  document.elementFromPoint = () => hit;
  const globals = {
    document, window,
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    getComputedStyle: () => ({ marginBottom: '2px' }),
  };
  for (const [key, value] of Object.entries(globals)) {
    old[key] = globalThis[key];
    globalThis[key] = value;
  }
  t.after(() => {
    for (const key of Object.keys(globals)) {
      if (old[key] === undefined) delete globalThis[key];
      else globalThis[key] = old[key];
    }
  });
  const moves = [], reorders = [], interactions = [];
  const state = { selectedNotes: selected, root: 'test', canReorder: true, busy: false };
  initNoteTreeDrag({
    tree, dropRoot, state: () => state,
    move: (...args) => moves.push(args),
    reorder: (...args) => reorders.push(args),
    interaction: (value) => interactions.push(value),
  });
  const event = (y, extra = {}) => ({
    pointerId: 1, button: 0, clientX: 100, clientY: y,
    preventDefault() {}, ...extra,
  });
  return {
    rows, tree, folder, dropRoot, state, moves, reorders, interactions,
    down(row = rows[2]) {
      tree.emit('pointerdown', event(row.getBoundingClientRect().top + 24, { target: row }));
    },
    over(el, y) { hit = el; document.emit('pointermove', event(y)); },
    up(y, extra) { document.emit('pointerup', event(y, extra)); },
    cancel() { document.emit('pointercancel', event(0)); },
    escape() { document.emit('keydown', { key: 'Escape', preventDefault() {} }); },
    order: () => tree.children.filter((row) => row.matches('[data-note]')).map((row) => row.dataset.note),
  };
}

test('dropping among sibling notes inserts between them and never moves a file', (t) => {
  const f = fixture(t);
  f.down();
  f.over(f.rows[0], 110);
  assert.equal(f.rows[0].classList.contains('nt-drop-over'), false);
  assert.equal(f.rows[0].style.translate, '0 50px');
  f.up(110);
  assert.deepEqual(f.order(), ['c.md', 'a.md', 'b.md']);
  assert.deepEqual(f.reorders, [[['c.md'], 'a.md']]);
  assert.deepEqual(f.moves, []);
  assert.equal(f.rows[2].captured, null);
});

test('a note in another folder is never a destination or a root fallback', (t) => {
  const f = fixture(t);
  const otherNote = new Element({ note: 'archive/d.md', moveFolder: 'archive' });
  f.down();
  f.over(otherNote, 400);
  f.up(400);
  assert.deepEqual(f.moves, []);
  assert.deepEqual(f.reorders, []);
  assert.deepEqual(f.order(), ['a.md', 'b.md', 'c.md']);
});

test('an explicit folder accepts all selected notes', (t) => {
  const f = fixture(t, ['a.md', 'c.md']);
  f.down();
  f.over(f.folder, 90);
  assert.equal(f.folder.classList.contains('nt-drop-over'), true);
  f.up(90);
  assert.deepEqual(f.moves, [[['a.md', 'c.md'], 'archive']]);
  assert.deepEqual(f.reorders, []);
  assert.equal(f.folder.classList.contains('nt-drop-over'), false);
});

test('the explicit root button accepts a nested note', (t) => {
  const f = fixture(t, ['archive/c.md']);
  f.rows[2].dataset.note = 'archive/c.md';
  f.down();
  f.over(f.dropRoot, 60);
  f.up(60);
  assert.deepEqual(f.moves, [[['archive/c.md'], '']]);
});

test('dragging a nested note into blank root space moves it out of the folder', (t) => {
  const f = fixture(t, ['archive/c.md']);
  f.rows[2].dataset.note = 'archive/c.md';
  f.down();
  f.over(f.tree, 400);
  assert.equal(f.tree.classList.contains('nt-drop-over'), true);
  f.up(400);
  assert.deepEqual(f.moves, [[['archive/c.md'], '']]);
  assert.deepEqual(f.reorders, []);
  assert.equal(f.tree.classList.contains('nt-drop-over'), false);
});

test('blank parent folder space moves a note up one level', (t) => {
  const f = fixture(t, ['archive/nested/c.md']);
  f.rows[2].dataset.note = 'archive/nested/c.md';
  const parentSpace = new Element({ moveFolder: 'archive' });
  f.tree.insertBefore(parentSpace, null);
  f.down();
  f.over(parentSpace, 400);
  f.up(400);
  assert.deepEqual(f.moves, [[['archive/nested/c.md'], 'archive']]);
  assert.deepEqual(f.reorders, []);
});

test('blank space in the same folder sorts locally and never moves files', (t) => {
  const f = fixture(t);
  f.down(f.rows[0]);
  f.over(f.tree, 400);
  f.up(400);
  assert.deepEqual(f.moves, []);
  assert.deepEqual(f.order(), ['b.md', 'c.md', 'a.md']);
});

test('outside the directory and cancelled blank-space drops never move files', (t) => {
  const f = fixture(t, ['archive/c.md']);
  f.rows[2].dataset.note = 'archive/c.md';
  f.down();
  f.over(f.tree, 700);
  f.up(700);
  assert.deepEqual(f.moves, []);
  f.down();
  f.over(f.tree, 400);
  f.cancel();
  assert.deepEqual(f.moves, []);
  assert.equal(f.tree.classList.contains('nt-drop-over'), false);
});

test('pointer cancellation and Escape restore the list without committing', (t) => {
  const f = fixture(t);
  for (const cancel of [f.cancel, f.escape]) {
    f.down();
    f.over(f.rows[0], 110);
    cancel();
    assert.deepEqual(f.order(), ['a.md', 'b.md', 'c.md']);
    assert.ok(f.rows.every((row) => !row.style.translate && !row.classList.contains('nt-dragging')));
    assert.equal(f.tree.classList.contains('nt-reordering'), false);
  }
  assert.deepEqual(f.moves, []);
  assert.deepEqual(f.reorders, []);
  assert.deepEqual(f.interactions, [true, false, true, false]);
});

test('noncontiguous selected notes move as an ordered group using stable slots', (t) => {
  const f = fixture(t, ['a.md', 'c.md']);
  f.down();
  f.over(f.rows[1], 180);
  f.over(f.rows[1], 180);
  f.up(180);
  assert.deepEqual(f.order(), ['b.md', 'a.md', 'c.md']);
  assert.deepEqual(f.reorders, [[['a.md', 'c.md'], null]]);
});

test('a click, a foreign pointer and recent sorting do not commit a reorder', (t) => {
  const f = fixture(t);
  f.down();
  f.up(224);
  assert.deepEqual(f.reorders, []);
  f.state.canReorder = false;
  f.down();
  f.over(f.rows[0], 110);
  f.up(110, { pointerId: 2 });
  assert.equal(f.tree.classList.contains('nt-reordering'), true);
  f.up(110);
  assert.deepEqual(f.reorders, []);
  assert.deepEqual(f.moves, []);
});

test('scrolling uses content coordinates and changing libraries cancels the drag', (t) => {
  const f = fixture(t);
  f.down();
  f.tree.scrollTop = 50;
  f.over(f.rows[1], 110);
  f.up(110);
  assert.deepEqual(f.order(), ['a.md', 'c.md', 'b.md']);
  f.down();
  f.state.root = 'another-library';
  f.over(f.folder, 90);
  f.up(90);
  assert.deepEqual(f.moves, []);
  assert.equal(f.reorders.length, 1);
  assert.equal(f.tree.classList.contains('nt-reordering'), false);
});
