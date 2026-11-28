import { useEffect, useState } from 'react';
import { syncEngine, SyncSnapshot } from '../services/syncEngine';

export function useOnlineSync() {
  const [snapshot, setSnapshot] = useState<SyncSnapshot>(() => syncEngine.getSnapshot());

  useEffect(() => {
    syncEngine.start();
    const unsubscribe = syncEngine.subscribe(setSnapshot);
    return () => {
      unsubscribe();
    };
  }, []);

  return {
    ...snapshot,
    syncNow: () => syncEngine.syncNow({ force: true, showRecoveredToast: true }),
    updateSyncKey: (key: string) => syncEngine.updateSyncKey(key),
  };
}
