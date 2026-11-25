import { isTauri } from './platform.js';

export const NOTES_LIMIT = 8 * 1024 * 1024;
const browserKey = 'pudi-notes-browser-v1';
const welcome =
  '# 欢迎使用笔记\n\n用 Markdown 记录工作、灵感和学习过程。\n\n> 左侧整理目录，右侧编辑与实时预览。\n\n## 常用操作\n\n- **Ctrl + N** 新建笔记\n- **Ctrl + S** 保存当前笔记\n- **Ctrl + K** 搜索笔记\n\n## 我的清单\n\n- [x] 打开第一篇笔记\n- [ ] 写下今天的想法\n\n```text\n每篇笔记都是一个独立的 .md 文件。\n```\n';

export function createNotesStorage() {
  if (isTauri) {
    const invoke = (command, args) => window.__TAURI__.core.invoke(command, args);
    return {
      desktop: true,
      library: (root) => invoke('notes_library', { root: root || null }),
      read: (args) => invoke('notes_read', args),
      image: async (args) =>
        window.__TAURI__.core.convertFileSrc(await invoke('notes_image', args)),
      save: (args) => invoke('notes_save', args),
      folder: (args) => invoke('notes_create_folder', args),
      move: (args) => invoke('notes_move', args),
      remove: (args) => invoke('notes_delete', args),
      renameFolder: (args) => invoke('notes_rename_folder', args),
      removeFolder: (args) => invoke('notes_delete_folder', args),
      async addImage({ root, relative, bytes }) {
        const header = new TextEncoder().encode(JSON.stringify({ root, relative }));
        const payload = new Uint8Array(4 + header.length + bytes.length);
        new DataView(payload.buffer).setUint32(0, header.length, true);
        payload.set(header, 4);
        payload.set(bytes, 4 + header.length);
        return invoke('notes_add_image', payload);
      },
      choose: () => invoke('pick_dir'),
      reveal: (path) => invoke('reveal_file', { path }),
      open: (path) => invoke('open_path', { path }),
    };
  }
  // 静态预览模式明确标注为浏览器草稿；桌面模式绝不将此数据当作磁盘文件。
  let files = {
    '欢迎使用笔记.md': {
      content: welcome,
      modified: Date.now(),
      revision: 'initial',
    },
  };
  let folders = [];
  try {
    const saved = JSON.parse(localStorage.getItem(browserKey));
    if (
      saved?.files &&
      typeof saved.files === 'object' &&
      !Array.isArray(saved.files) &&
      Object.values(saved.files).every(
        (f) => typeof f.content === 'string' && typeof f.revision === 'string',
      )
    ) {
      files = saved.files;
      folders = Array.isArray(saved.folders)
        ? saved.folders.filter((f) => typeof f === 'string')
        : [];
    }
  } catch {}
  function persist(nextFiles, nextFolders) {
    // 写入成功后才更新内存，存储失败不会伪报已保存。
    localStorage.setItem(browserKey, JSON.stringify({ files: nextFiles, folders: nextFolders }));
    files = nextFiles;
    folders = nextFolders;
  }
  return {
    desktop: false,
    async library() {
      return {
        root: 'browser-drafts',
        entries: [
          ...folders
            .filter((path) => path.split('/')[0].toLowerCase() !== 'attachments')
            .map((relative) => ({ relative, folder: true, modified: 0 })),
          ...Object.entries(files)
            .filter(([path]) => path.split('/')[0].toLowerCase() !== 'attachments')
            .map(([relative, f]) => ({
              relative,
              folder: false,
              modified: f.modified,
            })),
        ],
      };
    },
    async read({ relative }) {
      if (!Object.hasOwn(files, relative)) throw new Error('笔记不存在');
      return {
        content: files[relative].content,
        revision: files[relative].revision,
      };
    },
    async save({ relative, content, expected }) {
      if (new TextEncoder().encode(content).length > NOTES_LIMIT)
        throw new Error('笔记不能超过 8 MB');
      const existing = Object.hasOwn(files, relative) ? files[relative] : null;
      if (expected != null && existing?.revision !== expected)
        throw new Error('CONFLICT: 笔记已发生变更，请另存为或重新载入');
      if (expected == null && (existing || folders.includes(relative)))
        throw new Error('同名笔记已存在');
      const revision = Date.now() + '-' + Math.random().toString(36).slice(2);
      persist({ ...files, [relative]: { content, revision, modified: Date.now() } }, folders);
      return { content, revision };
    },
    async folder({ relative }) {
      if (folders.includes(relative) || Object.hasOwn(files, relative))
        throw new Error('同名文件或文件夹已存在');
      persist(files, [...folders, relative]);
    },
    async renameFolder({ relative, name }) {
      if (!folders.includes(relative)) throw new Error('文件夹不存在');
      const destination = relative.slice(0, relative.lastIndexOf('/') + 1) + name;
      if (relative === destination) return;
      if (
        folders.some((path) => path.toLowerCase() === destination.toLowerCase()) ||
        Object.keys(files).some((path) => path.toLowerCase() === destination.toLowerCase())
      )
        throw new Error('同名文件或文件夹已存在');
      const remap = (path) =>
        path === relative || path.startsWith(relative + '/')
          ? destination + path.slice(relative.length)
          : path;
      persist(
        Object.fromEntries(Object.entries(files).map(([path, file]) => [remap(path), file])),
        folders.map(remap),
      );
    },
    async removeFolder({ relative }) {
      if (!folders.includes(relative)) throw new Error('文件夹不存在');
      persist(
        Object.fromEntries(
          Object.entries(files).filter(([path]) => !path.startsWith(relative + '/')),
        ),
        folders.filter((path) => path !== relative && !path.startsWith(relative + '/')),
      );
    },
    async move({ relative, destination, expected }) {
      const document = await this.read({ relative });
      if (document.revision !== expected) throw new Error('CONFLICT: 笔记已被修改');
      if (relative !== destination && Object.hasOwn(files, destination))
        throw new Error('已有同名笔记');
      const next = { ...files };
      delete next[relative];
      next[destination] = { ...document, modified: Date.now() };
      persist(next, folders);
      return document;
    },
    async remove({ relative, expected }) {
      if ((await this.read({ relative })).revision !== expected)
        throw new Error('CONFLICT: 笔记已被修改');
      const next = { ...files };
      delete next[relative];
      persist(next, folders);
    },
    async addImage({ bytes, type }) {
      return await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsDataURL(new Blob([bytes], { type }));
      });
    },
    async choose() {
      throw new Error('请选择桌面版中的笔记库目录；浏览器模式可导入与导出 MD 文件');
    },
    async reveal() {
      throw new Error('浏览器无法打开资源管理器，请在桌面版使用本地文件位置入口');
    },
    async open() {
      throw new Error('浏览器模式的笔记暂存在浏览器中，可使用「导出 MD」下载');
    },
  };
}
