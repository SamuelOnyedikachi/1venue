import { HocuspocusProvider } from '@hocuspocus/provider';

/**
 * Build a Hocuspocus provider that always sends a token.
 * `token` may be a string or an async function (preferred, so reconnects refresh it).
 * onAuthenticationFailed refetches and retries the connection once.
 */
export function createCollabProvider({
  url,
  name,
  token,
  onStatus,
  onAwarenessChange,
  onStateless,
  onAuthenticationFailed,
} = {}) {
  let retried = false;
  const resolveToken = async () => {
    if (typeof token === 'function') return token();
    return token;
  };

  const provider = new HocuspocusProvider({
    url,
    name,
    token: resolveToken,
    onStatus: ({ status }) => { if (onStatus) onStatus(status); },
    onAwarenessChange: (payload) => { if (onAwarenessChange) onAwarenessChange(payload); },
    onStateless: (payload) => { if (onStateless) onStateless(payload); },
    onAuthenticationFailed: async (data) => {
      if (retried) {
        if (onAuthenticationFailed) onAuthenticationFailed(data);
        return;
      }
      retried = true;
      try {
        await resolveToken();
        if (provider && typeof provider.connect === 'function') await provider.connect();
      } catch (_) {
        if (onAuthenticationFailed) onAuthenticationFailed(data);
      }
    },
  });
  return provider;
}
