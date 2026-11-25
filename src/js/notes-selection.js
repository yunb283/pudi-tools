export function createNoteSelection() {
  let selected = new Set(),
    anchor = null;
  return {
    get paths() {
      return [...selected];
    },
    has(path) {
      return selected.has(path);
    },
    replace(paths) {
      selected = new Set(paths);
      anchor = paths[0] ?? null;
    },
    retain(paths) {
      const existing = new Set(paths);
      selected = new Set([...selected].filter((path) => existing.has(path)));
    },
    click(path, visible, { ctrl = false, shift = false } = {}) {
      const from = visible.indexOf(anchor),
        to = visible.indexOf(path);
      if (shift && from >= 0 && to >= 0) {
        const range = visible.slice(Math.min(from, to), Math.max(from, to) + 1);
        selected = new Set(ctrl ? [...selected, ...range] : range);
      } else if (ctrl) {
        selected.has(path) ? selected.delete(path) : selected.add(path);
        anchor = path;
      } else {
        selected = new Set([path]);
        anchor = path;
      }
      return [...selected];
    },
  };
}
