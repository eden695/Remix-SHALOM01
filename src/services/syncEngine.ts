// Non-Blocking Offline-First Automatic Sync Engine for SHALOM
// Local IndexedDB is always the immediate source of truth; server sync runs asynchronously
// with strict AbortController timeouts so unreachable servers NEVER block the UI.

import { dbService, STORES, StoreName, SYNCABLE_STORES, SyncMetaRecord, SyncQueueEntry } from './db';
import { requestBackgroundSync } from '../hooks/usePWAInstall';

export type SyncStatus = 'idle' | 'syncing' | 'synced' | 'offline' | 'server_unreachable';

export interface SyncSnapshot {
  isOnline: boolean;
  serverReachable: boolean;
  serverSupported: boolean;
  status: SyncStatus;
  pendingCount: number;
  lastSyncedAt: string | null;
  syncKey: string;
  justSynced: boolean;
  lastMessage: string | null;
}

const SYNCABLE_STORE_SET = new Set<string>(SYNCABLE_STORES);

function generateOpaqueKey(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID().replace(/-/g, '')}`;
  }
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${prefix}_${hex}`;
}

async function fetchWithTimeout(
  url: string,
  options: RequestInit = {},
  timeoutMs = 3500
): Promise<Response> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...options,
      signal: controller.signal,
      cache: 'no-store',
    });
  } finally {
    window.clearTimeout(timer);
  }
}

class SyncEngine {
  private started = false;
  private syncingPromise: Promise<boolean> | null = null;
  private debounceTimer: number | null = null;
  private justSyncedTimer: number | null = null;
  private pollTimer: number | null = null;
  private listeners = new Set<(snap: SyncSnapshot) => void>();

  private state: SyncSnapshot = {
    isOnline: typeof navigator !== 'undefined' ? navigator.onLine : true,
    serverReachable: true,
    serverSupported:
      typeof window !== 'undefined' ? window.location.protocol !== 'file:' : true,
    status: typeof navigator !== 'undefined' && !navigator.onLine ? 'offline' : 'idle',
    pendingCount: 0,
    lastSyncedAt: null,
    syncKey: '',
    justSynced: false,
    lastMessage: null,
  };

  public getSnapshot(): SyncSnapshot {
    return { ...this.state };
  }

  public subscribe(listener: (snap: SyncSnapshot) => void): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(patch: Partial<SyncSnapshot>): void {
    this.state = { ...this.state, ...patch };
    const snap = this.getSnapshot();
    this.listeners.forEach((fn) => fn(snap));
  }

  public start(): void {
    if (this.started || typeof window === 'undefined') return;
    this.started = true;

    this.initMetaAndInitialSync().catch(() => {});

    window.addEventListener('online', this.handleOnline);
    window.addEventListener('offline', this.handleOffline);
    window.addEventListener('shalom-sync-queued', this.handleQueueEvent);
    window.addEventListener('shalom-sw-sync-trigger', this.handleSwSyncTrigger);
    document.addEventListener('visibilitychange', this.handleVisibilityChange);

    // Periodic non-blocking check when online and items are waiting or server was unreachable
    this.pollTimer = window.setInterval(() => {
      if (!navigator.onLine) return;
      if (this.state.pendingCount > 0 || !this.state.serverReachable) {
        void this.syncNow();
      }
    }, 25000);
  }

  private async ensureMeta(): Promise<SyncMetaRecord> {
    let meta = await dbService.getSyncMeta();
    if (!meta || !meta.syncKey) {
      meta = {
        id: 'primary',
        syncKey: generateOpaqueKey('shalom'),
        deviceId: generateOpaqueKey('dev'),
      };
      await dbService.saveSyncMeta(meta);
    }
    return meta;
  }

  private async initMetaAndInitialSync(): Promise<void> {
    const meta = await this.ensureMeta();
    const queue = await dbService.getSyncQueue();
    this.emit({
      syncKey: meta.syncKey,
      lastSyncedAt: meta.lastSyncedAt || null,
      pendingCount: queue.length,
      isOnline: navigator.onLine,
      status: navigator.onLine ? 'idle' : 'offline',
    });

    if (!meta.lastSyncedAt && queue.length === 0) {
      // Seed initial sync queue with existing local records (non-blocking)
      await dbService.enqueueAllLocalRecordsForSync();
    }

    if (navigator.onLine && this.state.serverSupported) {
      void this.syncNow();
    }
  }

  private handleOnline = () => {
    this.emit({
      isOnline: true,
      lastMessage: 'Connexion Internet rétablie',
    });
    void this.syncNow({ showRecoveredToast: true });
  };

  private handleOffline = () => {
    this.emit({
      isOnline: false,
      status: 'offline',
      justSynced: false,
      lastMessage: 'Données enregistrées sur l’appareil.',
    });
  };

  private handleQueueEvent = () => {
    void this.refreshPendingCount();
    void requestBackgroundSync('shalom-outbox-sync');

    if (!navigator.onLine) {
      this.emit({ isOnline: false, status: 'offline' });
      return;
    }

    if (this.debounceTimer !== null) {
      window.clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = window.setTimeout(() => {
      this.debounceTimer = null;
      void this.syncNow();
    }, 750);
  };

  private handleSwSyncTrigger = () => {
    if (navigator.onLine) {
      void this.syncNow({ showRecoveredToast: true });
    }
  };

  private handleVisibilityChange = () => {
    if (document.visibilityState === 'visible' && navigator.onLine) {
      if (this.state.pendingCount > 0 || !this.state.serverReachable) {
        void this.syncNow();
      }
    }
  };

  public async refreshPendingCount(): Promise<number> {
    try {
      const queue = await dbService.getSyncQueue();
      this.emit({ pendingCount: queue.length });
      return queue.length;
    } catch {
      return this.state.pendingCount;
    }
  }

  public async updateSyncKey(nextKey: string): Promise<{ ok: boolean; message: string }> {
    const cleaned = nextKey.trim();
    if (!/^[a-zA-Z0-9_-]{12,64}$/.test(cleaned)) {
      return {
        ok: false,
        message: 'La clé doit contenir entre 12 et 64 caractères (lettres, chiffres, - ou _).',
      };
    }

    const meta = await this.ensureMeta();
    const updated: SyncMetaRecord = {
      ...meta,
      syncKey: cleaned,
      lastPullCursor: undefined,
    };
    await dbService.saveSyncMeta(updated);
    await dbService.enqueueAllLocalRecordsForSync();
    this.emit({ syncKey: cleaned });
    void this.syncNow({ force: true, showRecoveredToast: true });
    return {
      ok: true,
      message: 'Clé de synchronisation mise à jour.',
    };
  }

  public async syncNow(options: { force?: boolean; showRecoveredToast?: boolean } = {}): Promise<boolean> {
    if (typeof window === 'undefined') return false;
    if (window.location.protocol === 'file:') {
      this.emit({ serverSupported: false, serverReachable: false, status: 'idle' });
      return false;
    }

    if (!navigator.onLine) {
      await this.refreshPendingCount();
      this.emit({ isOnline: false, status: 'offline' });
      return false;
    }

    if (!this.state.serverSupported && !options.force) {
      return false;
    }

    if (this.syncingPromise) {
      return this.syncingPromise;
    }

    this.syncingPromise = this.performSync(options).finally(() => {
      this.syncingPromise = null;
    });
    return this.syncingPromise;
  }

  private async performSync(options: { force?: boolean; showRecoveredToast?: boolean }): Promise<boolean> {
    const hadPendingOrUnreachable =
      this.state.pendingCount > 0 || !this.state.serverReachable || Boolean(options.showRecoveredToast);

    this.emit({ isOnline: true, status: 'syncing' });

    try {
      const meta = await this.ensureMeta();
      const queue = await dbService.getSyncQueue();

      // 1. Fast non-blocking health probe (2s max)
      const healthRes = await fetchWithTimeout('./api/health', { method: 'GET' }, 2000);
      const contentType = healthRes.headers.get('content-type') || '';
      if (healthRes.status === 404 || !contentType.includes('application/json')) {
        // Static hosting (no backend sync API) — stay gracefully in offline-first IndexedDB mode
        this.emit({
          serverSupported: false,
          serverReachable: false,
          status: 'idle',
          pendingCount: queue.length,
        });
        return false;
      }
      if (!healthRes.ok) {
        this.emit({
          serverReachable: false,
          status: 'server_unreachable',
          pendingCount: queue.length,
          lastMessage: 'Serveur temporairement inaccessible — données conservées localement.',
        });
        return false;
      }

      this.emit({ serverSupported: true, serverReachable: true });

      // 2. Push queued local IndexedDB changes in batches of up to 200
      let pushedCount = 0;
      if (queue.length > 0) {
        for (let i = 0; i < queue.length; i += 200) {
          const batch = queue.slice(i, i + 200);
          const pushRes = await fetchWithTimeout(
            './api/sync/push',
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                syncKey: meta.syncKey,
                deviceId: meta.deviceId,
                operations: batch,
              }),
            },
            4500
          );

          if (!pushRes.ok) {
            await dbService.markSyncQueueError(
              batch.map((b) => b.id),
              `HTTP ${pushRes.status}`
            );
            this.emit({
              serverReachable: false,
              status: 'server_unreachable',
              pendingCount: (await dbService.getSyncQueue()).length,
            });
            return false;
          }

          const pushData = (await pushRes.json()) as {
            ok?: boolean;
            acceptedIds?: string[];
          };

          const acceptedIds = Array.isArray(pushData.acceptedIds)
            ? pushData.acceptedIds
            : batch.map((b) => b.id);

          if (acceptedIds.length > 0) {
            await dbService.removeSyncQueueItems(acceptedIds);
            pushedCount += acceptedIds.length;
          }
        }
      }

      // 3. Pull any remote updates since lastPullCursor (with fast timeout)
      const sinceParam = meta.lastPullCursor
        ? `&since=${encodeURIComponent(meta.lastPullCursor)}`
        : '';
      const pullRes = await fetchWithTimeout(
        `./api/sync/pull?syncKey=${encodeURIComponent(meta.syncKey)}${sinceParam}`,
        { method: 'GET' },
        4000
      );

      let mergedRemoteCount = 0;
      let nextCursor = meta.lastPullCursor;

      if (pullRes.ok) {
        const pullData = (await pullRes.json()) as {
          ok?: boolean;
          serverTime?: string;
          changes?: Array<{
            storeName: string;
            recordId: string;
            operation: 'upsert' | 'delete';
            payload?: Record<string, unknown>;
            updatedAt: string;
          }>;
        };

        if (pullData.serverTime) {
          nextCursor = pullData.serverTime;
        }

        if (Array.isArray(pullData.changes) && pullData.changes.length > 0) {
          const remainingQueue = await dbService.getSyncQueue();
          const pendingMap = new Map<string, SyncQueueEntry>();
          remainingQueue.forEach((q) => pendingMap.set(q.id, q));

          for (const change of pullData.changes) {
            if (!SYNCABLE_STORE_SET.has(change.storeName) || !change.recordId) continue;
            const storeName = change.storeName as StoreName;
            const compositeKey = `${storeName}::${change.recordId}`;
            const localQueued = pendingMap.get(compositeKey);
            if (localQueued && localQueued.updatedAt >= change.updatedAt) {
              continue;
            }

            const existingLocal = await dbService.getById<{ id: string; updatedAt?: string }>(
              storeName,
              change.recordId
            );
            if (
              existingLocal &&
              typeof existingLocal.updatedAt === 'string' &&
              existingLocal.updatedAt >= change.updatedAt
            ) {
              continue;
            }

            if (change.operation === 'upsert' && change.payload && typeof change.payload.id === 'string') {
              await dbService.putFromSync(storeName, change.payload as { id: string });
              mergedRemoteCount++;
            } else if (change.operation === 'delete' && existingLocal) {
              await dbService.deleteItemFromSync(storeName, change.recordId);
              mergedRemoteCount++;
            }
          }
        }
      }

      const nowIso = new Date().toISOString();
      await dbService.saveSyncMeta({
        ...meta,
        lastSyncedAt: nowIso,
        lastPullCursor: nextCursor || nowIso,
      });

      const remaining = await dbService.getSyncQueue();

      if (mergedRemoteCount > 0) {
        window.dispatchEvent(new Event('shalom-db-updated'));
      }

      const shouldToast = hadPendingOrUnreachable && (pushedCount > 0 || mergedRemoteCount > 0 || options.showRecoveredToast);
      if (shouldToast) {
        if (this.justSyncedTimer !== null) window.clearTimeout(this.justSyncedTimer);
        this.justSyncedTimer = window.setTimeout(() => {
          this.justSyncedTimer = null;
          this.emit({ justSynced: false });
        }, 3500);
      }

      this.emit({
        isOnline: true,
        serverReachable: true,
        status: 'synced',
        pendingCount: remaining.length,
        lastSyncedAt: nowIso,
        justSynced: shouldToast,
        lastMessage:
          pushedCount > 0 || mergedRemoteCount > 0
            ? 'Données synchronisées automatiquement.'
            : 'À jour.',
      });

      return true;
    } catch {
      // Timeout, AbortError, or server offline — never block UI, keep queue safe in IndexedDB
      const remainingCount = await this.refreshPendingCount();
      this.emit({
        isOnline: navigator.onLine,
        serverReachable: false,
        status: navigator.onLine ? 'server_unreachable' : 'offline',
        pendingCount: remainingCount,
        justSynced: false,
        lastMessage: navigator.onLine
          ? 'Serveur inaccessible — vos données restent disponibles sur l’appareil.'
          : 'Données enregistrées sur l’appareil.',
      });
      return false;
    }
  }
}

export const syncEngine = new SyncEngine();
