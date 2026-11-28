// IndexedDB Persistent Storage Service for SHALOM (Personal Edition)
// 100% Client-side, Serverless, and WebView compatible

import {
  PrayerItem,
  TestimonyItem,
  Contact,
  CalendarActivity,
  RecordedParole,
  MessageTemplate,
  UserProfile,
  VaultDocument,
  WeeklyAltarDay,
  LifeChangeGoal,
  IntercessionPerson,
  SpiritualCommitment,
  SpiritualHabitLog,
  PersonalProgram,
  ShareHistoryItem,
  ChurchProgram,
} from '../types';

const DB_NAME = 'shalom_db';
const DB_VERSION = 6;

export const STORES = {
  PROFILES: 'profiles',
  PRAYERS: 'prayers',
  TESTIMONIES: 'testimonies',
  PRAYER_GROUPS: 'prayer_groups',
  CONTACTS: 'contacts',
  CALENDAR_ACTIVITIES: 'calendar_activities',
  RECORDINGS: 'recordings',
  MEDIA_BLOBS: 'media_blobs',
  MESSAGE_TEMPLATES: 'message_templates',
  SHARE_HISTORY: 'share_history',
  WEEKLY_ALTAR: 'weekly_altar',
  LIFE_GOALS: 'life_goals',
  INTERCESSION_PEOPLE: 'intercession_people',
  COMMITMENTS: 'commitments',
  HABIT_LOGS: 'habit_logs',
  PERSONAL_PROGRAMS: 'personal_programs',
  VAULT_DOCUMENTS: 'vault_documents',
  BIBLE_STUDIES: 'bible_studies',
  CHURCH_PROGRAMS: 'church_programs',
  SYNC_QUEUE: 'sync_queue',
  SYNC_META: 'sync_meta',
} as const;

export type StoreName = (typeof STORES)[keyof typeof STORES];

export const SYNCABLE_STORES: StoreName[] = [
  STORES.PROFILES,
  STORES.PRAYERS,
  STORES.TESTIMONIES,
  STORES.PRAYER_GROUPS,
  STORES.CONTACTS,
  STORES.CALENDAR_ACTIVITIES,
  STORES.RECORDINGS,
  STORES.MESSAGE_TEMPLATES,
  STORES.SHARE_HISTORY,
  STORES.WEEKLY_ALTAR,
  STORES.LIFE_GOALS,
  STORES.INTERCESSION_PEOPLE,
  STORES.COMMITMENTS,
  STORES.HABIT_LOGS,
  STORES.PERSONAL_PROGRAMS,
  STORES.VAULT_DOCUMENTS,
  STORES.BIBLE_STUDIES,
  STORES.CHURCH_PROGRAMS,
];

const SYNCABLE_STORE_SET = new Set<string>(SYNCABLE_STORES);

export interface SyncQueueEntry {
  id: string; // `${storeName}::${recordId}` so multiple offline edits to the same record coalesce cleanly
  storeName: StoreName;
  recordId: string;
  operation: 'upsert' | 'delete';
  payload?: Record<string, unknown>;
  updatedAt: string;
  createdAt: string;
  attempts: number;
  lastError?: string;
}

export interface SyncMetaRecord {
  id: 'primary';
  syncKey: string;
  deviceId: string;
  lastSyncedAt?: string;
  lastPullCursor?: string;
}

class ShalomDB {
  private dbPromise: Promise<IDBDatabase> | null = null;
  private useFallbackStore = false;
  private memoryStore = new Map<string, Array<{ id: string } & Record<string, unknown>>>();
  private fallbackSeeded = false;

  private notifySyncQueued(): void {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event('shalom-sync-queued'));
    }
  }

  private readFallbackList<T extends { id: string }>(storeName: StoreName): T[] {
    if (this.memoryStore.has(storeName)) {
      return (this.memoryStore.get(storeName) || []) as unknown as T[];
    }
    try {
      const raw = localStorage.getItem(`shalom_fb_${storeName}`);
      if (raw) {
        const parsed = JSON.parse(raw) as T[];
        if (Array.isArray(parsed)) {
          this.memoryStore.set(storeName, parsed as unknown as Array<{ id: string } & Record<string, unknown>>);
          return parsed;
        }
      }
    } catch {
      // ignore restricted localStorage
    }
    this.memoryStore.set(storeName, []);
    return [];
  }

  private writeFallbackList<T extends { id: string }>(storeName: StoreName, list: T[]): void {
    this.memoryStore.set(storeName, list as unknown as Array<{ id: string } & Record<string, unknown>>);
    try {
      localStorage.setItem(`shalom_fb_${storeName}`, JSON.stringify(list));
    } catch {
      // keep in memory if quota/storage is blocked
    }
  }

  private ensureFallbackSeeded(): void {
    if (this.fallbackSeeded) return;
    this.fallbackSeeded = true;
    const profiles = this.readFallbackList<UserProfile>(STORES.PROFILES);
    if (profiles.length === 0) {
      this.writeFallbackList(STORES.PROFILES, [
        {
          id: 'user_main',
          fullName: 'Utilisateur',
          phone: '',
          email: '',
          theme: 'light',
          language: 'fr',
          createdAt: new Date().toISOString(),
        },
      ]);
    }
    const templates = this.readFallbackList<MessageTemplate>(STORES.MESSAGE_TEMPLATES);
    if (templates.length === 0) {
      this.writeFallbackList(STORES.MESSAGE_TEMPLATES, [
        {
          id: 'tpl_encouragement',
          title: 'Parole d’encouragement',
          category: 'encouragement',
          content:
            '« Que le Dieu de l’espérance vous remplisse de toute joie et de toute paix dans la foi » (Romains 15:13). Bon courage, je prie pour toi !',
        },
        {
          id: 'tpl_demande_priere',
          title: 'Partager un sujet de prière',
          category: 'demande_priere',
          content:
            'Bonjour, je voulais te confier un sujet de prière cette semaine. Merci pour ton soutien dans la prière !',
        },
        {
          id: 'tpl_remerciement',
          title: 'Remerciement fraternel',
          category: 'remerciement',
          content:
            'Merci infiniment pour ton soutien et tes prières. Que le Seigneur te bénisse abondamment !',
        },
        {
          id: 'tpl_anniversaire',
          title: 'Vœux d’anniversaire',
          category: 'anniversaire',
          content:
            'Joyeux anniversaire béni ! Que le Seigneur couronne cette nouvelle année de vie de paix, de santé et de grâce.',
        },
        {
          id: 'tpl_temoignage',
          title: 'Partager un témoignage',
          category: 'temoignage',
          content:
            'Bonjour, je voulais partager avec toi une grâce du Seigneur. À Lui toute la gloire !',
        },
      ]);
    }
  }

  private async tryOpenIDB(): Promise<IDBDatabase | null> {
    if (this.useFallbackStore) return null;
    try {
      return await this.openDB();
    } catch {
      this.useFallbackStore = true;
      this.ensureFallbackSeeded();
      return null;
    }
  }

  private async openDB(): Promise<IDBDatabase> {
    if (this.dbPromise) return this.dbPromise;

    this.dbPromise = new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        this.dbPromise = null;
        reject(new Error('IndexedDB non disponible sur ce navigateur.'));
        return;
      }

      let settled = false;
      const timeoutId = window.setTimeout(() => {
        if (!settled) {
          settled = true;
          this.dbPromise = null;
          reject(new Error('Délai dépassé lors de l’ouverture du stockage local.'));
        }
      }, 3000);

      let request: IDBOpenDBRequest;
      try {
        request = indexedDB.open(DB_NAME, DB_VERSION);
      } catch (err) {
        clearTimeout(timeoutId);
        this.dbPromise = null;
        reject(err);
        return;
      }

      request.onupgradeneeded = (event) => {
        const db = (event.target as IDBOpenDBRequest).result;
        Object.values(STORES).forEach((storeName) => {
          if (!db.objectStoreNames.contains(storeName)) {
            db.createObjectStore(storeName, { keyPath: 'id' });
          }
        });
      };

      request.onsuccess = async () => {
        if (settled) return;
        settled = true;
        clearTimeout(timeoutId);
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          this.dbPromise = null;
        };
        try {
          await this.seedInitialDataIfEmpty(db);
          await this.removeLegacyDemoContacts(db);
          await this.removeLegacySeededSamples(db);
        } catch (err) {
          console.warn('Seed warning:', err);
        }
        this.requestPersistentStorage().catch(() => {});
        resolve(db);
      };

      request.onblocked = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timeoutId);
        this.dbPromise = null;
        reject(new Error('IndexedDB bloqué par un autre onglet.'));
      };

      request.onerror = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timeoutId);
        this.dbPromise = null;
        reject(new Error(`Erreur d'ouverture d'IndexedDB: ${request.error?.message}`));
      };
    });

    return this.dbPromise;
  }

  async getAll<T>(storeName: StoreName): Promise<T[]> {
    const db = await this.tryOpenIDB();
    if (!db) {
      return this.readFallbackList<{ id: string }>(storeName) as unknown as T[];
    }
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(storeName, 'readonly');
      const store = transaction.objectStore(storeName);
      const request = store.getAll();
      request.onsuccess = () => resolve((request.result as T[]) || []);
      request.onerror = () => reject(request.error);
    });
  }

  async getById<T>(storeName: StoreName, id: string): Promise<T | null> {
    const db = await this.tryOpenIDB();
    if (!db) {
      const found = this.readFallbackList<{ id: string }>(storeName).find((item) => item.id === id);
      return (found as unknown as T) || null;
    }
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(storeName, 'readonly');
      const store = transaction.objectStore(storeName);
      const request = store.get(id);
      request.onsuccess = () => resolve((request.result as T) || null);
      request.onerror = () => reject(request.error);
    });
  }

  async put<T extends { id: string }>(storeName: StoreName, item: T): Promise<T> {
    const db = await this.tryOpenIDB();
    const shouldQueue = SYNCABLE_STORE_SET.has(storeName);
    if (!db) {
      const list = this.readFallbackList<T>(storeName);
      const nextList = [...list.filter((existing) => existing.id !== item.id), item];
      this.writeFallbackList(storeName, nextList);
      if (shouldQueue) {
        const now = new Date().toISOString();
        const itemRecord = item as unknown as Record<string, unknown>;
        const updatedAt =
          typeof itemRecord.updatedAt === 'string' && itemRecord.updatedAt
            ? itemRecord.updatedAt
            : now;
        const qList = this.readFallbackList<SyncQueueEntry>(STORES.SYNC_QUEUE);
        const entry: SyncQueueEntry = {
          id: `${storeName}::${item.id}`,
          storeName,
          recordId: item.id,
          operation: 'upsert',
          payload: itemRecord,
          updatedAt,
          createdAt: now,
          attempts: 0,
        };
        this.writeFallbackList(STORES.SYNC_QUEUE, [
          ...qList.filter((q) => q.id !== entry.id),
          entry,
        ]);
        this.notifySyncQueued();
      }
      return item;
    }
    const storeNames = shouldQueue ? [storeName, STORES.SYNC_QUEUE] : [storeName];

    return new Promise((resolve, reject) => {
      const transaction = db.transaction(storeNames, 'readwrite');
      const store = transaction.objectStore(storeName);
      store.put(item);

      if (shouldQueue) {
        const now = new Date().toISOString();
        const itemRecord = item as unknown as Record<string, unknown>;
        const updatedAt =
          typeof itemRecord.updatedAt === 'string' && itemRecord.updatedAt
            ? itemRecord.updatedAt
            : now;
        const queueEntry: SyncQueueEntry = {
          id: `${storeName}::${item.id}`,
          storeName,
          recordId: item.id,
          operation: 'upsert',
          payload: itemRecord,
          updatedAt,
          createdAt: now,
          attempts: 0,
        };
        transaction.objectStore(STORES.SYNC_QUEUE).put(queueEntry);
      }

      transaction.oncomplete = () => {
        if (shouldQueue) this.notifySyncQueued();
        resolve(item);
      };
      transaction.onerror = () => reject(transaction.error);
    });
  }

  async deleteItem(storeName: StoreName, id: string): Promise<boolean> {
    const db = await this.tryOpenIDB();
    const shouldQueue = SYNCABLE_STORE_SET.has(storeName);
    if (!db) {
      const list = this.readFallbackList<{ id: string }>(storeName);
      this.writeFallbackList(
        storeName,
        list.filter((item) => item.id !== id)
      );
      if (shouldQueue) {
        const now = new Date().toISOString();
        const qList = this.readFallbackList<SyncQueueEntry>(STORES.SYNC_QUEUE);
        const entry: SyncQueueEntry = {
          id: `${storeName}::${id}`,
          storeName,
          recordId: id,
          operation: 'delete',
          updatedAt: now,
          createdAt: now,
          attempts: 0,
        };
        this.writeFallbackList(STORES.SYNC_QUEUE, [
          ...qList.filter((q) => q.id !== entry.id),
          entry,
        ]);
        this.notifySyncQueued();
      }
      return true;
    }
    const storeNames = shouldQueue ? [storeName, STORES.SYNC_QUEUE] : [storeName];

    return new Promise((resolve, reject) => {
      const transaction = db.transaction(storeNames, 'readwrite');
      transaction.objectStore(storeName).delete(id);

      if (shouldQueue) {
        const now = new Date().toISOString();
        const queueEntry: SyncQueueEntry = {
          id: `${storeName}::${id}`,
          storeName,
          recordId: id,
          operation: 'delete',
          updatedAt: now,
          createdAt: now,
          attempts: 0,
        };
        transaction.objectStore(STORES.SYNC_QUEUE).put(queueEntry);
      }

      transaction.oncomplete = () => {
        if (shouldQueue) this.notifySyncQueued();
        resolve(true);
      };
      transaction.onerror = () => reject(transaction.error);
    });
  }

  async deleteItems(storeName: StoreName, ids: string[]): Promise<number> {
    if (ids.length === 0) return 0;
    const db = await this.tryOpenIDB();
    const shouldQueue = SYNCABLE_STORE_SET.has(storeName);
    if (!db) {
      const idSet = new Set(ids);
      const list = this.readFallbackList<{ id: string }>(storeName);
      this.writeFallbackList(
        storeName,
        list.filter((item) => !idSet.has(item.id))
      );
      if (shouldQueue) {
        const now = new Date().toISOString();
        const qList = this.readFallbackList<SyncQueueEntry>(STORES.SYNC_QUEUE);
        const deletedKeys = new Set(ids.map((id) => `${storeName}::${id}`));
        const nextEntries: SyncQueueEntry[] = ids.map((id) => ({
          id: `${storeName}::${id}`,
          storeName,
          recordId: id,
          operation: 'delete',
          updatedAt: now,
          createdAt: now,
          attempts: 0,
        }));
        this.writeFallbackList(STORES.SYNC_QUEUE, [
          ...qList.filter((q) => !deletedKeys.has(q.id)),
          ...nextEntries,
        ]);
        this.notifySyncQueued();
      }
      return ids.length;
    }
    const storeNames = shouldQueue ? [storeName, STORES.SYNC_QUEUE] : [storeName];

    return new Promise((resolve, reject) => {
      const transaction = db.transaction(storeNames, 'readwrite');
      const store = transaction.objectStore(storeName);
      const queueStore = shouldQueue ? transaction.objectStore(STORES.SYNC_QUEUE) : null;
      const now = new Date().toISOString();

      ids.forEach((id) => {
        store.delete(id);
        if (queueStore) {
          const queueEntry: SyncQueueEntry = {
            id: `${storeName}::${id}`,
            storeName,
            recordId: id,
            operation: 'delete',
            updatedAt: now,
            createdAt: now,
            attempts: 0,
          };
          queueStore.put(queueEntry);
        }
      });

      transaction.oncomplete = () => {
        if (shouldQueue) this.notifySyncQueued();
        resolve(ids.length);
      };
      transaction.onerror = () => reject(transaction.error);
    });
  }

  async putFromSync<T extends { id: string }>(storeName: StoreName, item: T): Promise<T> {
    const db = await this.tryOpenIDB();
    if (!db) {
      const list = this.readFallbackList<T>(storeName);
      this.writeFallbackList(storeName, [...list.filter((existing) => existing.id !== item.id), item]);
      return item;
    }
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(storeName, 'readwrite');
      const request = transaction.objectStore(storeName).put(item);
      request.onsuccess = () => resolve(item);
      request.onerror = () => reject(request.error);
    });
  }

  async deleteItemFromSync(storeName: StoreName, id: string): Promise<boolean> {
    const db = await this.tryOpenIDB();
    if (!db) {
      const list = this.readFallbackList<{ id: string }>(storeName);
      this.writeFallbackList(
        storeName,
        list.filter((item) => item.id !== id)
      );
      return true;
    }
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(storeName, 'readwrite');
      const request = transaction.objectStore(storeName).delete(id);
      request.onsuccess = () => resolve(true);
      request.onerror = () => reject(request.error);
    });
  }

  async getSyncQueue(): Promise<SyncQueueEntry[]> {
    const items = await this.getAll<SyncQueueEntry>(STORES.SYNC_QUEUE);
    return items.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async removeSyncQueueItems(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    const db = await this.tryOpenIDB();
    if (!db) {
      const idSet = new Set(ids);
      const qList = this.readFallbackList<SyncQueueEntry>(STORES.SYNC_QUEUE);
      this.writeFallbackList(
        STORES.SYNC_QUEUE,
        qList.filter((item) => !idSet.has(item.id))
      );
      return;
    }
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(STORES.SYNC_QUEUE, 'readwrite');
      const store = transaction.objectStore(STORES.SYNC_QUEUE);
      ids.forEach((id) => store.delete(id));
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
  }

  async markSyncQueueError(ids: string[], errorMessage: string): Promise<void> {
    if (ids.length === 0) return;
    const db = await this.tryOpenIDB();
    if (!db) {
      const idSet = new Set(ids);
      const qList = this.readFallbackList<SyncQueueEntry>(STORES.SYNC_QUEUE);
      this.writeFallbackList(
        STORES.SYNC_QUEUE,
        qList.map((item) =>
          idSet.has(item.id)
            ? { ...item, attempts: (item.attempts || 0) + 1, lastError: errorMessage }
            : item
        )
      );
      return;
    }
    return new Promise((resolve) => {
      const transaction = db.transaction(STORES.SYNC_QUEUE, 'readwrite');
      const store = transaction.objectStore(STORES.SYNC_QUEUE);
      ids.forEach((id) => {
        const req = store.get(id);
        req.onsuccess = () => {
          const item = req.result as SyncQueueEntry | undefined;
          if (item) {
            store.put({
              ...item,
              attempts: (item.attempts || 0) + 1,
              lastError: errorMessage,
            });
          }
        };
      });
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => resolve();
    });
  }

  async getSyncMeta(): Promise<SyncMetaRecord | null> {
    return this.getById<SyncMetaRecord>(STORES.SYNC_META, 'primary');
  }

  async saveSyncMeta(meta: SyncMetaRecord): Promise<SyncMetaRecord> {
    const db = await this.tryOpenIDB();
    if (!db) {
      const list = this.readFallbackList<SyncMetaRecord>(STORES.SYNC_META);
      this.writeFallbackList(STORES.SYNC_META, [
        ...list.filter((item) => item.id !== meta.id),
        meta,
      ]);
      return meta;
    }
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(STORES.SYNC_META, 'readwrite');
      const request = transaction.objectStore(STORES.SYNC_META).put(meta);
      request.onsuccess = () => resolve(meta);
      request.onerror = () => reject(request.error);
    });
  }

  async enqueueAllLocalRecordsForSync(): Promise<number> {
    const db = await this.tryOpenIDB();
    const now = new Date().toISOString();
    let count = 0;

    if (!db) {
      const existingQ = this.readFallbackList<SyncQueueEntry>(STORES.SYNC_QUEUE);
      const qMap = new Map(existingQ.map((q) => [q.id, q]));
      for (const storeName of SYNCABLE_STORES) {
        const items = this.readFallbackList<{ id: string; updatedAt?: string }>(storeName);
        items.forEach((item) => {
          const record = item as unknown as Record<string, unknown>;
          const updatedAt =
            typeof item.updatedAt === 'string' && item.updatedAt ? item.updatedAt : now;
          const entry: SyncQueueEntry = {
            id: `${storeName}::${item.id}`,
            storeName,
            recordId: item.id,
            operation: 'upsert',
            payload: record,
            updatedAt,
            createdAt: now,
            attempts: 0,
          };
          qMap.set(entry.id, entry);
          count++;
        });
      }
      this.writeFallbackList(STORES.SYNC_QUEUE, Array.from(qMap.values()));
      if (count > 0) this.notifySyncQueued();
      return count;
    }

    for (const storeName of SYNCABLE_STORES) {
      const items = await this.getAll<{ id: string; updatedAt?: string }>(storeName);
      if (items.length === 0) continue;

      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORES.SYNC_QUEUE, 'readwrite');
        const qStore = tx.objectStore(STORES.SYNC_QUEUE);
        items.forEach((item) => {
          const record = item as unknown as Record<string, unknown>;
          const updatedAt =
            typeof item.updatedAt === 'string' && item.updatedAt ? item.updatedAt : now;
          const entry: SyncQueueEntry = {
            id: `${storeName}::${item.id}`,
            storeName,
            recordId: item.id,
            operation: 'upsert',
            payload: record,
            updatedAt,
            createdAt: now,
            attempts: 0,
          };
          qStore.put(entry);
          count++;
        });
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    }

    if (count > 0) this.notifySyncQueued();
    return count;
  }

  async requestPersistentStorage(): Promise<boolean> {
    if (typeof navigator !== 'undefined' && navigator.storage && typeof navigator.storage.persist === 'function') {
      try {
        const already = navigator.storage.persisted ? await navigator.storage.persisted() : false;
        if (already) return true;
        return await navigator.storage.persist();
      } catch {
        return false;
      }
    }
    return false;
  }

  // Store Binary Media reliably as ArrayBuffer + mimeType
  async saveMediaBlob(id: string, blob: Blob, overrideMimeType?: string): Promise<string> {
    const buffer = await blob.arrayBuffer();
    const mimeType = overrideMimeType || blob.type || 'application/octet-stream';
    const db = await this.tryOpenIDB();
    if (!db) {
      const dataUrl = await new Promise<string>((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
        reader.onerror = () => resolve('');
        reader.readAsDataURL(new Blob([buffer], { type: mimeType }));
      });
      const list = this.readFallbackList<{ id: string; dataUrl: string; mimeType: string; size: number; updatedAt: string }>(
        STORES.MEDIA_BLOBS
      );
      this.writeFallbackList(STORES.MEDIA_BLOBS, [
        ...list.filter((item) => item.id !== id),
        { id, dataUrl, mimeType, size: buffer.byteLength, updatedAt: new Date().toISOString() },
      ]);
      return id;
    }
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(STORES.MEDIA_BLOBS, 'readwrite');
      const store = transaction.objectStore(STORES.MEDIA_BLOBS);
      const request = store.put({
        id,
        buffer,
        mimeType,
        size: buffer.byteLength,
        updatedAt: new Date().toISOString(),
      });
      request.onsuccess = () => resolve(id);
      request.onerror = () => reject(request.error);
    });
  }

  async getMediaBlob(id: string): Promise<Blob | null> {
    const db = await this.tryOpenIDB();
    if (!db) {
      const list = this.readFallbackList<{ id: string; dataUrl?: string; mimeType?: string }>(STORES.MEDIA_BLOBS);
      const found = list.find((item) => item.id === id);
      if (!found || !found.dataUrl) return null;
      try {
        const parts = found.dataUrl.split(',');
        const bin = atob(parts[1] || '');
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return new Blob([bytes], { type: found.mimeType || 'application/octet-stream' });
      } catch {
        return null;
      }
    }
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(STORES.MEDIA_BLOBS, 'readonly');
      const store = transaction.objectStore(STORES.MEDIA_BLOBS);
      const request = store.get(id);
      request.onsuccess = () => {
        const res = request.result;
        if (!res) {
          resolve(null);
          return;
        }
        if (res.buffer) {
          resolve(new Blob([res.buffer], { type: res.mimeType || 'audio/webm' }));
          return;
        }
        if (res.blob instanceof Blob) {
          resolve(res.blob);
          return;
        }
        resolve(null);
      };
      request.onerror = () => reject(request.error);
    });
  }

  async getStorageEstimate(): Promise<{
    usageMB: number;
    quotaMB: number;
    percentage: number;
    persisted: boolean;
  }> {
    let persisted = false;
    if (typeof navigator !== 'undefined' && navigator.storage) {
      if (typeof navigator.storage.persisted === 'function') {
        try {
          persisted = await navigator.storage.persisted();
        } catch {
          persisted = false;
        }
      }
      if (navigator.storage.estimate) {
        try {
          const estimate = await navigator.storage.estimate();
          const usageMB = Math.round(((estimate.usage || 0) / (1024 * 1024)) * 10) / 10;
          const quotaMB = Math.round((estimate.quota || 0) / (1024 * 1024));
          const percentage = quotaMB > 0 ? Math.min(100, Math.round((usageMB / quotaMB) * 100)) : 0;
          return { usageMB, quotaMB, percentage, persisted };
        } catch {
          // fallback
        }
      }
    }
    return { usageMB: 1.0, quotaMB: 1000, percentage: 0.1, persisted };
  }

  async purgeOrphanMediaBlobs(): Promise<number> {
    const [
      recordings,
      prayers,
      testimonies,
      calendarItems,
      vaultDocs,
      weeklyDays,
      lifeGoals,
      intercessionPeople,
      commitments,
      habitLogs,
      programs,
      shareHistory,
      churchPrograms,
      blobs,
    ] = await Promise.all([
      this.getAll<RecordedParole>(STORES.RECORDINGS),
      this.getAll<PrayerItem>(STORES.PRAYERS),
      this.getAll<TestimonyItem>(STORES.TESTIMONIES),
      this.getAll<CalendarActivity>(STORES.CALENDAR_ACTIVITIES),
      this.getAll<VaultDocument>(STORES.VAULT_DOCUMENTS),
      this.getAll<WeeklyAltarDay>(STORES.WEEKLY_ALTAR),
      this.getAll<LifeChangeGoal>(STORES.LIFE_GOALS),
      this.getAll<IntercessionPerson>(STORES.INTERCESSION_PEOPLE),
      this.getAll<SpiritualCommitment>(STORES.COMMITMENTS),
      this.getAll<SpiritualHabitLog>(STORES.HABIT_LOGS),
      this.getAll<PersonalProgram>(STORES.PERSONAL_PROGRAMS),
      this.getAll<ShareHistoryItem>(STORES.SHARE_HISTORY),
      this.getAll<ChurchProgram>(STORES.CHURCH_PROGRAMS),
      this.getAll<{ id: string }>(STORES.MEDIA_BLOBS),
    ]);
    const activeKeys = new Set<string>();
    recordings.forEach((r) => {
      if (r.blobKey) activeKeys.add(r.blobKey);
      r.photoBlobKeys?.forEach((k) => activeKeys.add(k));
    });
    prayers.forEach((p) => {
      if (p.mediaBlobKey) activeKeys.add(p.mediaBlobKey);
    });
    testimonies.forEach((t) => {
      if (t.mediaBlobKey) activeKeys.add(t.mediaBlobKey);
    });
    calendarItems.forEach((c) => {
      if (c.mediaBlobKey) activeKeys.add(c.mediaBlobKey);
    });
    vaultDocs.forEach((v) => {
      if (v.blobKey) activeKeys.add(v.blobKey);
    });
    weeklyDays.forEach((d) => {
      if (d.mediaBlobKey) activeKeys.add(d.mediaBlobKey);
    });
    lifeGoals.forEach((g) => {
      if (g.mediaBlobKey) activeKeys.add(g.mediaBlobKey);
    });
    intercessionPeople.forEach((p) => {
      if (p.mediaBlobKey) activeKeys.add(p.mediaBlobKey);
    });
    commitments.forEach((c) => {
      if (c.mediaBlobKey) activeKeys.add(c.mediaBlobKey);
    });
    habitLogs.forEach((l) => {
      if (l.mediaBlobKey) activeKeys.add(l.mediaBlobKey);
    });
    programs.forEach((p) => {
      if (p.mediaBlobKey) activeKeys.add(p.mediaBlobKey);
    });
    shareHistory.forEach((s) => {
      if (s.mediaBlobKey) activeKeys.add(s.mediaBlobKey);
    });
    churchPrograms.forEach((cp) => {
      if (cp.mediaBlobKey) activeKeys.add(cp.mediaBlobKey);
    });

    const orphanIds = blobs.map((b) => b.id).filter((id) => !activeKeys.has(id));
    if (orphanIds.length > 0) {
      await this.deleteItems(STORES.MEDIA_BLOBS, orphanIds);
    }
    return orphanIds.length;
  }

  async exportBackup(includeMediaBlobs = false): Promise<string> {
    await this.tryOpenIDB();
    const backupData: Record<string, unknown> = {
      app: 'SHALOM',
      version: '3.0.0',
      exportedAt: new Date().toISOString(),
      stores: {},
    };

    const targetStores = Object.values(STORES).filter(
      (s) =>
        s !== STORES.SYNC_QUEUE &&
        s !== STORES.SYNC_META &&
        (includeMediaBlobs || s !== STORES.MEDIA_BLOBS)
    );

    for (const storeName of targetStores) {
      const items = await this.getAll(storeName);
      (backupData.stores as Record<string, unknown>)[storeName] = items;
    }

    return JSON.stringify(backupData, null, 2);
  }

  async restoreBackup(jsonString: string): Promise<{ success: boolean; message: string; count: number }> {
    try {
      const data = JSON.parse(jsonString);
      if (!data.app || data.app !== 'SHALOM' || !data.stores) {
        return { success: false, message: 'Format de fichier de sauvegarde SHALOM invalide.', count: 0 };
      }

      let importedCount = 0;
      for (const [storeName, items] of Object.entries(data.stores)) {
        if (
          storeName !== STORES.SYNC_QUEUE &&
          storeName !== STORES.SYNC_META &&
          Object.values(STORES).includes(storeName as StoreName) &&
          Array.isArray(items)
        ) {
          for (const item of items) {
            if (item && (item as { id?: string }).id) {
              await this.put(storeName as StoreName, item as { id: string });
              importedCount++;
            }
          }
        }
      }

      return {
        success: true,
        message: `Restauration réussie (${importedCount} éléments importés).`,
        count: importedCount,
      };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Erreur inconnue';
      return { success: false, message: `Échec de la restauration : ${msg}`, count: 0 };
    }
  }

  private async removeLegacyDemoContacts(db: IDBDatabase): Promise<void> {
    try {
      if (localStorage.getItem('shalom_cleaned_demo_contacts_v1')) return;
    } catch {
      // ignore restricted localStorage
    }
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORES.CONTACTS, 'readwrite');
      const store = tx.objectStore(STORES.CONTACTS);
      const checkAndDelete = (id: string, expectedPhone: string) => {
        const req = store.get(id);
        req.onsuccess = () => {
          const item = req.result as Contact | undefined;
          if (item && item.phone === expectedPhone) {
            store.delete(id);
          }
        };
      };
      checkAndDelete('c_1', '+33612345678');
      checkAndDelete('c_2', '+33687654321');
      tx.oncomplete = () => {
        try {
          localStorage.setItem('shalom_cleaned_demo_contacts_v1', '1');
        } catch {
          // ignore
        }
        resolve();
      };
      tx.onerror = () => resolve();
    });
  }

  private async removeLegacySeededSamples(db: IDBDatabase): Promise<void> {
    try {
      if (localStorage.getItem('shalom_cleaned_seed_samples_v2')) return;
    } catch {
      // ignore
    }

    const legacyWeeklyTitles = new Set([
      'Consécration de la semaine & Direction',
      'Ma Famille & Mes Proches',
      'Santé, Force & Renouvellement',
      'Travail, Projets & Sagesse Financière',
      'Transformation Personnelle & Sanctification',
      'Intercession pour l’Église & les Autres',
      'Adoration, Reconnaissance & Sabbat',
    ]);

    const cleanStore = (
      storeName: string,
      predicate: (item: Record<string, unknown>) => boolean
    ) =>
      new Promise<void>((resolve) => {
        const tx = db.transaction(storeName, 'readwrite');
        const store = tx.objectStore(storeName);
        const req = store.getAll();
        req.onsuccess = () => {
          const items = (req.result as Array<Record<string, unknown>>) || [];
          items.forEach((item) => {
            if (predicate(item) && typeof item.id === 'string') {
              store.delete(item.id);
            }
          });
        };
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });

    await cleanStore(
      STORES.PRAYERS,
      (p) => p.id === 'p_1' && p.title === 'Sagesse et paix pour mes décisions'
    );
    await cleanStore(
      STORES.TESTIMONIES,
      (t) => t.id === 't_1' && t.title === 'Paix retrouvée dans ma semaine'
    );
    await cleanStore(
      STORES.CALENDAR_ACTIVITIES,
      (c) => c.id === 'cal_1' && c.title === 'Temps de prière & méditation du matin'
    );
    await cleanStore(
      STORES.PRAYER_GROUPS,
      (g) => g.id === 'pg_1' && g.name === 'Mes partenaires de prière'
    );
    await cleanStore(
      STORES.WEEKLY_ALTAR,
      (d) =>
        typeof d.id === 'string' &&
        d.id.startsWith('day_') &&
        typeof d.prayerTitle === 'string' &&
        legacyWeeklyTitles.has(d.prayerTitle)
    );

    // Strip legacy {{variable}} syntax in untouched seeded message templates
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORES.MESSAGE_TEMPLATES, 'readwrite');
      const store = tx.objectStore(STORES.MESSAGE_TEMPLATES);
      const req = store.getAll();
      req.onsuccess = () => {
        const templates = (req.result as MessageTemplate[]) || [];
        templates.forEach((tpl) => {
          if (tpl.content.includes('{{')) {
            const cleaned = tpl.content
              .replace(/\s*\{\{prenom\}\}/gi, '')
              .replace(/\s*\{\{nom\}\}/gi, '')
              .replace(/\s*:\s*\{\{theme\}\}/gi, '')
              .replace(/\s*\{\{theme\}\}/gi, '')
              .replace(/\s+,/g, ',')
              .trim();
            store.put({ ...tpl, content: cleaned });
          }
        });
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });

    try {
      localStorage.setItem('shalom_cleaned_seed_samples_v2', '1');
    } catch {
      // ignore
    }
  }

  private async seedInitialDataIfEmpty(db: IDBDatabase): Promise<void> {
    const checkCount = (storeName: string): Promise<number> => {
      return new Promise((resolve) => {
        const tx = db.transaction(storeName, 'readonly');
        const req = tx.objectStore(storeName).count();
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(0);
      });
    };

    const putAll = (storeName: string, items: Array<{ id: string }>) => {
      return new Promise<void>((resolve) => {
        const tx = db.transaction(storeName, 'readwrite');
        const store = tx.objectStore(storeName);
        items.forEach((item) => store.put(item));
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    };

    if ((await checkCount(STORES.PROFILES)) === 0) {
      const defaultUser: UserProfile = {
        id: 'user_main',
        fullName: 'Utilisateur',
        phone: '',
        email: '',
        theme: 'light',
        language: 'fr',
        createdAt: new Date().toISOString(),
      };
      await putAll(STORES.PROFILES, [defaultUser]);
    }

    if ((await checkCount(STORES.MESSAGE_TEMPLATES)) === 0) {
      const templates: MessageTemplate[] = [
        {
          id: 'tpl_encouragement',
          title: 'Parole d’encouragement',
          category: 'encouragement',
          content:
            '« Que le Dieu de l’espérance vous remplisse de toute joie et de toute paix dans la foi » (Romains 15:13). Bon courage, je prie pour toi !',
        },
        {
          id: 'tpl_demande_priere',
          title: 'Partager un sujet de prière',
          category: 'demande_priere',
          content:
            'Bonjour, je voulais te confier un sujet de prière cette semaine. Merci pour ton soutien dans la prière !',
        },
        {
          id: 'tpl_remerciement',
          title: 'Remerciement fraternel',
          category: 'remerciement',
          content:
            'Merci infiniment pour ton soutien et tes prières. Que le Seigneur te bénisse abondamment !',
        },
        {
          id: 'tpl_anniversaire',
          title: 'Vœux d’anniversaire',
          category: 'anniversaire',
          content:
            'Joyeux anniversaire béni ! Que le Seigneur couronne cette nouvelle année de vie de paix, de santé et de grâce.',
        },
        {
          id: 'tpl_temoignage',
          title: 'Partager un témoignage',
          category: 'temoignage',
          content:
            'Bonjour, je voulais partager avec toi une grâce du Seigneur. À Lui toute la gloire !',
        },
      ];
      await putAll(STORES.MESSAGE_TEMPLATES, templates);
    }
  }
}

export const dbService = new ShalomDB();
