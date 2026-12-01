import { createCollabProvider } from './collab-client.js';
import { readWorkbookFromY, asWorkbook } from './sheet-book.js';

function waitSynced(provider, ms = 8000) {
  return new Promise((resolve) => {
    if (provider && (provider.isSynced || provider.synced)) return resolve();
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(t);
      try { provider.off('synced', finish); } catch (_) {}
      try { provider.off('sync', finish); } catch (_) {}
      resolve();
    };
    const t = setTimeout(finish, ms);
    provider.on('synced', finish);
    provider.on('sync', finish);
  });
}

export async function subscribeWorkbook({ url, token, documentName, onData, onError }) {
  try {
    const provider = createCollabProvider({ url, name: documentName, token });
    await waitSynced(provider);
    const emit = () => {
      try { onData(readWorkbookFromY(provider.document)); } catch (e) { if (onError) onError(e); }
    };
    emit();
    const doc = provider.document;
    doc.on('update', emit);
    return () => {
      try { doc.off('update', emit); } catch (_) {}
      try { provider.destroy(); } catch (_) {}
    };
  } catch (e) {
    if (onError) onError(e);
    return () => {};
  }
}

export { asWorkbook, readWorkbookFromY };
