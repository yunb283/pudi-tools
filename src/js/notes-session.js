// 保存串行化：IPC 等待期间继续输入，旧请求返回时不能清除新内容的草稿。
export function createNoteSession({ root, relative, content, revision, save, draft, status }) {
  let text = content;
  let saved = content;
  let version = revision;
  let pending = null;
  let inFlightContent = null;
  const notifyDraft = () =>
    draft(session.dirty ? { root, relative, content: text, revision: version } : null);
  const session = {
    root,
    relative,
    get content() {
      return text;
    },
    get revision() {
      return version;
    },
    get saving() {
      return pending !== null;
    },
    get dirty() {
      return text !== saved || (inFlightContent !== null && text !== inFlightContent);
    },
    edit(next) {
      text = next;
      notifyDraft();
      status(session.dirty ? 'dirty' : 'saved');
    },
    async flush() {
      if (pending) {
        await pending;
        return session.flush();
      }
      if (!session.dirty) return;
      const snapshot = text;
      inFlightContent = snapshot;
      status('saving');
      pending = (async () => {
        try {
          const result = await save({ root, relative, content: snapshot, expected: version });
          version = result.revision;
          saved = snapshot;
          inFlightContent = null;
          notifyDraft();
          status(session.dirty ? 'dirty' : 'saved');
        } catch (error) {
          inFlightContent = null;
          status('error', error);
          throw error;
        }
      })();
      try {
        await pending;
      } finally {
        pending = null;
      }
      if (session.dirty) await session.flush();
    },
  };
  return session;
}
