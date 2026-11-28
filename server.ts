import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const isProduction = process.env.NODE_ENV === 'production';

const SYNC_DATA_DIR = path.resolve(__dirname, '.shalom-sync-data');
const SYNC_KEY_REGEX = /^[a-zA-Z0-9_-]{12,64}$/;
const ALLOWED_SYNC_STORES = new Set([
  'profiles',
  'prayers',
  'testimonies',
  'prayer_groups',
  'contacts',
  'calendar_activities',
  'recordings',
  'message_templates',
  'share_history',
  'weekly_altar',
  'life_goals',
  'intercession_people',
  'commitments',
  'habit_logs',
  'personal_programs',
  'vault_documents',
  'bible_studies',
  'church_programs',
]);

interface StoredSyncEntry {
  storeName: string;
  recordId: string;
  operation: 'upsert' | 'delete';
  payload?: Record<string, unknown>;
  updatedAt: string;
  serverReceivedAt: string;
}

interface WorkspaceSyncFile {
  syncKey: string;
  updatedAt: string;
  records: Record<string, StoredSyncEntry>;
}

const workspaceLocks = new Map<string, Promise<unknown>>();

function withWorkspaceLock<T>(syncKey: string, task: () => Promise<T>): Promise<T> {
  const previous = workspaceLocks.get(syncKey) ?? Promise.resolve();
  const next = previous.then(task, task);
  workspaceLocks.set(syncKey, next);
  next.finally(() => {
    if (workspaceLocks.get(syncKey) === next) {
      workspaceLocks.delete(syncKey);
    }
  });
  return next;
}

function resolveWorkspaceFilePath(syncKey: string): string | null {
  if (!SYNC_KEY_REGEX.test(syncKey)) return null;
  const resolved = path.resolve(SYNC_DATA_DIR, `${syncKey}.json`);
  if (!resolved.startsWith(SYNC_DATA_DIR + path.sep)) return null;
  return resolved;
}

function sanitizePlainObject(input: unknown, depth = 0): Record<string, unknown> | null {
  if (depth > 6 || !input || typeof input !== 'object' || Array.isArray(input)) {
    return null;
  }
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      result[key] = value;
    } else if (Array.isArray(value)) {
      result[key] = value.slice(0, 500).map((item) => {
        if (item && typeof item === 'object' && !Array.isArray(item)) {
          return sanitizePlainObject(item, depth + 1);
        }
        return item;
      });
    } else if (typeof value === 'object') {
      result[key] = sanitizePlainObject(value, depth + 1);
    }
  }
  return result;
}

async function readWorkspaceFile(filePath: string, syncKey: string): Promise<WorkspaceSyncFile> {
  try {
    const raw = await fs.promises.readFile(filePath, 'utf8');
    const parsed = JSON.parse(raw) as WorkspaceSyncFile;
    if (parsed && typeof parsed.records === 'object' && parsed.records !== null) {
      return parsed;
    }
  } catch {
    // Workspace does not exist yet
  }
  return {
    syncKey,
    updatedAt: new Date().toISOString(),
    records: {},
  };
}

async function writeWorkspaceFile(filePath: string, data: WorkspaceSyncFile): Promise<void> {
  await fs.promises.mkdir(SYNC_DATA_DIR, { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fs.promises.writeFile(tempPath, JSON.stringify(data), 'utf8');
  await fs.promises.rename(tempPath, filePath);
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '4mb' }));

  app.get('/api/health', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, serverTime: new Date().toISOString() });
  });

  app.post('/api/sync/push', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const body = req.body as {
      syncKey?: unknown;
      operations?: unknown;
    };

    if (typeof body?.syncKey !== 'string') {
      res.status(400).json({ ok: false, error: 'Clé de synchronisation invalide.' });
      return;
    }

    const filePath = resolveWorkspaceFilePath(body.syncKey);
    if (!filePath) {
      res.status(400).json({ ok: false, error: 'Format de clé de synchronisation invalide.' });
      return;
    }

    if (!Array.isArray(body.operations) || body.operations.length > 500) {
      res.status(400).json({ ok: false, error: 'Liste d’opérations invalide.' });
      return;
    }

    const syncKey = body.syncKey;
    const rawOps = body.operations;

    try {
      const result = await withWorkspaceLock(syncKey, async () => {
        const workspace = await readWorkspaceFile(filePath, syncKey);
        const serverNow = new Date().toISOString();
        let applied = 0;
        let skipped = 0;
        const acceptedIds: string[] = [];

        for (const opItem of rawOps) {
          if (!opItem || typeof opItem !== 'object') {
            skipped++;
            continue;
          }
          const rawOp = opItem as Record<string, unknown>;
          const storeName = typeof rawOp.storeName === 'string' ? rawOp.storeName : '';
          const recordId = typeof rawOp.recordId === 'string' ? rawOp.recordId : '';
          const operation = rawOp.operation;
          const updatedAt =
            typeof rawOp.updatedAt === 'string' && rawOp.updatedAt ? rawOp.updatedAt : serverNow;

          if (
            !ALLOWED_SYNC_STORES.has(storeName) ||
            !recordId ||
            recordId.length > 128 ||
            (operation !== 'upsert' && operation !== 'delete')
          ) {
            skipped++;
            continue;
          }

          const compositeKey = `${storeName}::${recordId}`;
          const existing = workspace.records[compositeKey];

          // Last-Write-Wins comparison
          if (existing && existing.updatedAt > updatedAt) {
            if (typeof rawOp.id === 'string') acceptedIds.push(rawOp.id);
            skipped++;
            continue;
          }

          if (operation === 'upsert') {
            const cleanPayload = sanitizePlainObject(rawOp.payload);
            if (!cleanPayload || typeof cleanPayload.id !== 'string') {
              skipped++;
              continue;
            }
            workspace.records[compositeKey] = {
              storeName,
              recordId,
              operation: 'upsert',
              payload: cleanPayload,
              updatedAt,
              serverReceivedAt: serverNow,
            };
          } else {
            workspace.records[compositeKey] = {
              storeName,
              recordId,
              operation: 'delete',
              updatedAt,
              serverReceivedAt: serverNow,
            };
          }

          if (typeof rawOp.id === 'string') acceptedIds.push(rawOp.id);
          applied++;
        }

        workspace.updatedAt = serverNow;
        await writeWorkspaceFile(filePath, workspace);
        return { ok: true, applied, skipped, acceptedIds, serverTime: serverNow };
      });

      res.json(result);
    } catch (err) {
      console.error('Sync push error:', err);
      res.status(500).json({ ok: false, error: 'Erreur interne lors de la synchronisation.' });
    }
  });

  app.get('/api/sync/pull', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const syncKey = typeof req.query.syncKey === 'string' ? req.query.syncKey : '';
    const since = typeof req.query.since === 'string' ? req.query.since : '';

    const filePath = resolveWorkspaceFilePath(syncKey);
    if (!filePath) {
      res.status(400).json({ ok: false, error: 'Clé de synchronisation invalide.' });
      return;
    }

    try {
      const workspace = await readWorkspaceFile(filePath, syncKey);
      const serverTime = new Date().toISOString();
      const changes = Object.values(workspace.records).filter((entry) => {
        if (!since) return true;
        return entry.serverReceivedAt > since || entry.updatedAt > since;
      });

      res.json({
        ok: true,
        serverTime,
        changes,
      });
    } catch (err) {
      console.error('Sync pull error:', err);
      res.status(500).json({ ok: false, error: 'Erreur interne lors de la récupération.' });
    }
  });

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`SHALOM server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start SHALOM server:', err);
  process.exit(1);
});
