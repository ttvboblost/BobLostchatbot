import { createRoot } from 'react-dom/client';
import { setBaseUrl } from '@workspace/api-client-react';

// Android builds can point the bundled dashboard at the separately hosted API.
import { isOwnerApp } from './owner-access';
import { OwnerGate } from './OwnerGate';
if (!isOwnerApp) setBaseUrl(import.meta.env.VITE_API_BASE_URL || null);

import App from './App';
import { ErrorBoundary } from '@/components/error-boundary';

import './index.css';

createRoot(document.getElementById('root')!, {
  // Keeps caught errors off reportError(), which would raise the dev overlay.
  onCaughtError: (error, errorInfo) => {
    console.error(error, errorInfo.componentStack);
  },
}).render(
  <ErrorBoundary>
    {isOwnerApp ? <OwnerGate><App /></OwnerGate> : <App />}
  </ErrorBoundary>,
);

// Never cache API data or authentication; installation is same-origin HTTPS only.
if ('serviceWorker' in navigator && import.meta.env.PROD && location.protocol === 'https:' && !import.meta.env.VITE_API_BASE_URL && !isOwnerApp) {
  window.addEventListener('load', () => { void navigator.serviceWorker.register('/sw.js').catch(console.warn); });
}
