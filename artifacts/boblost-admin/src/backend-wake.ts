/** Wake the sleeping Render service using its public, credential-free health endpoint.
 * A Render loading page can return HTML with 200, so only a valid health response counts.
 * Poll only while the owner is actively opening the app; no artificial 24h keepalive.
 */
export async function waitForBackend(
  serverUrl: string,
  options: { signal?: AbortSignal; timeoutMs?: number; fetcher?: typeof fetch; pause?: (ms: number) => Promise<void> } = {},
): Promise<void> {
  const { signal, timeoutMs = 120_000, fetcher = fetch, pause = (ms) => new Promise<void>(resolve => setTimeout(resolve, ms)) } = options;
  const deadline = Date.now() + timeoutMs;
  do {
    if (signal?.aborted) throw new DOMException('Cancelado', 'AbortError');
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(abort, Math.max(1, Math.min(15_000, deadline - Date.now())));
    try {
      const response = await fetcher(serverUrl + '/api/healthz', {
        method: 'GET', credentials: 'omit', redirect: 'error', cache: 'no-store',
        signal: controller.signal,
      });
      if (response.ok && response.headers.get('content-type')?.includes('application/json')) {
        const payload = await response.json();
        if (payload?.success === true && payload?.data?.status === 'ok' && !signal?.aborted) return;
      }
    } catch { /* sleeping/starting/unreachable: retry until deadline */ }
    finally { clearTimeout(timer); signal?.removeEventListener('abort', abort); }
    if (signal?.aborted) throw new DOMException('Cancelado', 'AbortError');
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await pause(Math.min(3000, remaining));
  } while (Date.now() < deadline);
  throw new Error('O servidor ainda não respondeu. Verifique a internet e tente acordá-lo novamente. Sua autorização foi preservada.');
}
