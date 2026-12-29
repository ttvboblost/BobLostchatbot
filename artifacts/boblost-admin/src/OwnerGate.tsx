import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { setBaseUrl, setAuthTokenGetter } from '@workspace/api-client-react';
import { waitForBackend } from './backend-wake';
import { ShieldCheck } from 'lucide-react';
import { isAndroidOwnerApp, normalizeServerUrl, OwnerAccess, validDeviceToken, type DeviceAccess } from './owner-access';

export function OwnerGate({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [loading, setLoading] = useState(true);
  const [storageFailed, setStorageFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [server, setServer] = useState(import.meta.env.VITE_API_BASE_URL || '');
  const [code, setCode] = useState('');
  const [stored, setStored] = useState<DeviceAccess | null>(null);
  const [waking, setWaking] = useState(false);
  const wakeController = useRef<AbortController | null>(null);
  const sleepAt = useRef<number | null>(null);

  const authorize = (access: DeviceAccess) => {
    setBaseUrl(access.serverUrl);
    setAuthTokenGetter(() => access.token);
    setReady(true);
  };
  const wakeAndAuthorize = async (access: DeviceAccess) => {
    wakeController.current?.abort();
    const controller = new AbortController();
    wakeController.current = controller;
    setWaking(true);
    setError('');
    try {
      await waitForBackend(access.serverUrl, { signal: controller.signal });
      if (!controller.signal.aborted) authorize(access);
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'Servidor indisponível.');
    } finally {
      if (!controller.signal.aborted) setWaking(false);
    }
  };
  useEffect(() => {
    if (!isAndroidOwnerApp()) { setLoading(false); return; }
    let active = true;
    OwnerAccess.get().then(data => {
      if (!active) return;
      if (data.serverUrl && validDeviceToken(data.token)) {
        const serverUrl = normalizeServerUrl(data.serverUrl);
        setServer(serverUrl);
        const access = { serverUrl, token: data.token };
        setStored(access);
        void wakeAndAuthorize(access);
      }
    }).catch(() => {
      if (active) { setStorageFailed(true); setError('Não foi possível ler o armazenamento seguro do aparelho.'); }
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; wakeController.current?.abort(); };
  }, []);
  useEffect(() => {
    const reset = () => {
      wakeController.current?.abort();
      setStored(null);
      setWaking(false);
      setReady(false);
      setAuthTokenGetter(null);
      setCode('');
      setError('O dispositivo precisa de um novo código de ativação do servidor.');
      void OwnerAccess.clear().catch(() => { setStorageFailed(true); });
    };
    window.addEventListener('owner-relink', reset);
    return () => window.removeEventListener('owner-relink', reset);
  }, []);

  useEffect(() => {
    if (!stored || !ready) return;
    const resume = () => {
      if (document.hidden) { sleepAt.current = Date.now(); return; }
      // Reopening after a long background period can encounter Render hibernation.
      const elapsed = sleepAt.current === null ? 0 : Date.now() - sleepAt.current;
      sleepAt.current = null;
      if (elapsed >= 10 * 60_000) {
        // Keep the mounted dashboard and draft text while waking the backend.
        void wakeAndAuthorize(stored);
      }
    };
    document.addEventListener('visibilitychange', resume);
    return () => document.removeEventListener('visibilitychange', resume);
  }, [stored, ready]);

  async function activate(event: FormEvent) {
    event.preventDefault();
    if (busy || storageFailed) return;
    setBusy(true); setError('');
    try {
      const serverUrl = normalizeServerUrl(server);
      if (!/^[a-f0-9]{32,128}$/i.test(code.trim())) throw new Error('Informe o código de ativação válido.');
      // Do not consume the one-time code while Render is still waking.
      await waitForBackend(serverUrl);
      const response = await fetch(serverUrl + '/api/owner/activate', {
        method: 'POST', credentials: 'omit', redirect: 'error', cache: 'no-store',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: code.trim() }),
      });
      if (!response.ok) throw new Error(response.status === 403 ? 'Código inválido, utilizado ou aparelho já cadastrado.' : 'O servidor não aceitou a ativação. Confira se está disponível.');
      const payload = await response.json();
      if (!validDeviceToken(payload?.data?.token)) throw new Error('Resposta inválida do servidor.');
      const access = { serverUrl, token: payload.data.token };
      try { await OwnerAccess.save(access); }
      catch { setStorageFailed(true); throw new Error('Não foi possível salvar a autorização no aparelho. Revogue a autorização no servidor antes de tentar novamente.'); }
      setCode('');
      setStored(access);
      authorize(access);
    } catch (err) { setError(err instanceof Error ? err.message : 'Falha na ativação.'); }
    finally { setBusy(false); }
  }

  if (ready) return <>
    {(waking || error) && <div role="status" className="owner-wake-banner">
      {waking ? 'Reconectando ao servidor…' : <>
        <span>{error}</span>
        {stored && <button type="button" className="button button-secondary button-small" onClick={() => void wakeAndAuthorize(stored)}>Tentar novamente</button>}
      </>}
    </div>}
    {children}
  </>;
  return <div className="owner-screen"><section className="owner-card">
    <div className="owner-mark"><ShieldCheck size={26} /></div>
    <div className="owner-label">BobLost Chatbot</div>
    {loading ? <><h1>Preparando o aplicativo</h1><p>Verificando o acesso do aparelho…</p></> :
      !isAndroidOwnerApp() ? <><h1>Aplicativo privado</h1><p>Abra o APK Android instalado no seu aparelho.</p></> :
      stored ? <><h1>{waking ? 'Acordando o servidor…' : 'Servidor aguardando conexão'}</h1><p>{waking ? 'A hospedagem gratuita pode levar até dois minutos para iniciar. Seus dados e o vínculo permanecem salvos.' : 'Sua autorização continua salva. Tente iniciar o servidor novamente.'}</p>{!waking && <button className="button button-primary" onClick={() => void wakeAndAuthorize(stored)}>Acordar servidor</button>}</> :
      <><h1>Ativar dispositivo</h1><p>Configure uma única vez. Depois, o painel abre diretamente, sem conta ou login.</p>
        {storageFailed ? <button className="button button-primary" onClick={async () => { try { await OwnerAccess.clear(); setStorageFailed(false); setError('Use um novo código de ativação após revogar o dispositivo no servidor.'); } catch { setError('O armazenamento seguro continua indisponível.'); } }}>Redefinir acesso local</button> :
          <form onSubmit={activate} className="owner-form">
            <label htmlFor="owner-server">Endereço do servidor</label>
            <input id="owner-server" type="url" placeholder="https://seu-servidor.example" value={server} onChange={e => setServer(e.target.value)} required autoCapitalize="none" autoCorrect="off" />
            <label htmlFor="owner-code">Código de ativação único</label>
            <input id="owner-code" type="password" value={code} onChange={e => setCode(e.target.value)} required minLength={32} maxLength={128} autoComplete="off" autoCapitalize="none" />
            <button className="button button-primary" type="submit" disabled={busy}>{busy ? 'Acordando e ativando…' : 'Ativar meu aparelho'}</button>
          </form>}
        {error && <p className="owner-error" role="alert">{error}</p>}
      </>}
  </section></div>;
}
