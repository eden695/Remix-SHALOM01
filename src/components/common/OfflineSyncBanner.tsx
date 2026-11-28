import React from 'react';
import { WifiOff, RefreshCw, CheckCircle2, CloudOff } from 'lucide-react';
import { useOnlineSync } from '../../hooks/useOnlineSync';
import { useLanguage } from '../../contexts/LanguageContext';

export const OfflineSyncBanner: React.FC = () => {
  const { isOnline, serverReachable, serverSupported, status, pendingCount, justSynced } =
    useOnlineSync();
  const { lang } = useLanguage();
  const isEn = lang === 'en';

  // Stay completely hidden during normal idle online usage
  if (isOnline && status !== 'syncing' && !justSynced && !(serverSupported && !serverReachable && pendingCount > 0)) {
    return null;
  }

  if (!isOnline) {
    return (
      <div
        role="status"
        aria-live="polite"
        className="fixed bottom-20 lg:bottom-4 left-4 z-40 max-w-xs sm:max-w-sm flex items-center gap-2 rounded-xl bg-amber-600/95 backdrop-blur-md px-3.5 py-2 text-xs font-semibold text-white shadow-lg border border-amber-400/40"
      >
        <WifiOff className="w-4 h-4 shrink-0" />
        <span className="leading-snug">
          {isEn
            ? 'Offline mode — Local data active'
            : 'Mode hors ligne — Données locales actives'}
          {pendingCount > 0
            ? isEn
              ? ` (${pendingCount} queued)`
              : ` (${pendingCount} en attente)`
            : ''}
        </span>
      </div>
    );
  }

  if (status === 'syncing') {
    return (
      <div
        role="status"
        aria-live="polite"
        className="fixed bottom-20 lg:bottom-4 left-4 z-40 max-w-xs sm:max-w-sm flex items-center gap-2 rounded-xl bg-blue-700/95 backdrop-blur-md px-3.5 py-2 text-xs font-semibold text-white shadow-lg border border-blue-400/40"
      >
        <RefreshCw className="w-3.5 h-3.5 shrink-0 animate-spin" />
        <span>
          {isEn ? 'Auto-syncing changes...' : 'Synchronisation automatique...'}
        </span>
      </div>
    );
  }

  if (justSynced) {
    return (
      <div
        role="status"
        aria-live="polite"
        className="fixed bottom-20 lg:bottom-4 left-4 z-40 max-w-xs sm:max-w-sm flex items-center gap-2 rounded-xl bg-emerald-600/95 backdrop-blur-md px-3.5 py-2 text-xs font-semibold text-white shadow-lg border border-emerald-400/40"
      >
        <CheckCircle2 className="w-4 h-4 shrink-0" />
        <span>
          {isEn
            ? 'Connection restored — Data synchronized'
            : 'Connexion rétablie — Données synchronisées'}
        </span>
      </div>
    );
  }

  // Online but server unreachable with queued items waiting in IndexedDB
  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-20 lg:bottom-4 left-4 z-40 max-w-xs sm:max-w-sm flex items-center gap-2 rounded-xl bg-slate-800/95 backdrop-blur-md px-3.5 py-2 text-xs font-semibold text-white shadow-lg border border-slate-600/50"
    >
      <CloudOff className="w-4 h-4 text-amber-300 shrink-0" />
      <span>
        {isEn
          ? `Server unreachable — Local mode (${pendingCount} queued)`
          : `Serveur inaccessible — Mode local (${pendingCount} en attente)`}
      </span>
    </div>
  );
};
