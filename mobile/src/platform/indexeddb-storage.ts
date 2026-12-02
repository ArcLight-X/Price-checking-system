import type { VideoSearchResult } from '@core/bilibili/api.ts';
import type { ConversationSourceRow } from '@core/conversation.ts';
import type {
  ResearchCacheEntry,
  ResearchRunResult,
  ResearchStorage,
  SummaryPriceRow,
} from '@core/research-engine.ts';
import type { CommentRow, VideoRow } from '@core/types.ts';

const DB_NAME = 'ex_mall_android_db';
const DB_VERSION = 1;

const STORE_VIDEOS = 'videos';
const STORE_COMMENTS = 'comments';
const STORE_CACHE = 'cache';
const STORE_RUNS = 'runs';

interface StoredVideoRecord extends VideoRow {
  crawledAt: number;
}

interface StoredCommentRecord {
  rpid: string;
  bvid: string;
  oid: string;
  parent: string;
  root: string;
  is_root: number;
  uname: string;
  content: string;
  like_count: number;
  ctime: number;
  location: string;
  sub_count: number;
  sub_fetched_count: number | null;
  sub_context_complete: number | null;
  raw: string;
  crawled_at: number;
}

export interface ResearchHistoryRecord {
  id: string;
  createdAt: number;
  product: string;
  videos: VideoSearchResult[];
  summaryRows: SummaryPriceRow[];
  jsonlText: string;
  csvText: string;
  stats: ResearchRunResult['stats'];
}

export interface LocalDbStats {
  videos: number;
  comments: number;
  cacheEntries: number;
  historyRuns: number;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openIndexedDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_VIDEOS)) {
        db.createObjectStore(STORE_VIDEOS, { keyPath: 'bvid' });
      }
      if (!db.objectStoreNames.contains(STORE_COMMENTS)) {
        const store = db.createObjectStore(STORE_COMMENTS, { keyPath: 'rpid' });
        store.createIndex('by_bvid', 'bvid', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_CACHE)) {
        db.createObjectStore(STORE_CACHE, { keyPath: 'promptHash' });
      }
      if (!db.objectStoreNames.contains(STORE_RUNS)) {
        const runsStore = db.createObjectStore(STORE_RUNS, { keyPath: 'id' });
        runsStore.createIndex('by_createdAt', 'createdAt', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('打开本地 IndexedDB 失败'));
  });
  return dbPromise;
}

function reqToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB 操作失败'));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB 事务失败'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB 事务中止'));
  });
}

export function createIndexedDbStorage(): ResearchStorage {
  return {
    async loadStoredVideos(): Promise<VideoSearchResult[]> {
      const db = await openIndexedDb();
      const tx = db.transaction(STORE_VIDEOS, 'readonly');
      const rows = (await reqToPromise(tx.objectStore(STORE_VIDEOS).getAll())) as StoredVideoRecord[];
      return rows.map((row) => ({
        bvid: row.bvid,
        title: row.title,
        author: row.upName,
        play: row.view,
        review: row.reply,
        pubdate: row.pubdate,
      }));
    },

    async getVideoCrawledAt(bvid: string): Promise<number | null> {
      const db = await openIndexedDb();
      const tx = db.transaction(STORE_VIDEOS, 'readonly');
      const row = (await reqToPromise(tx.objectStore(STORE_VIDEOS).get(bvid))) as
        | StoredVideoRecord
        | undefined;
      return typeof row?.crawledAt === 'number' && row.crawledAt > 0 ? row.crawledAt : null;
    },

    async loadStoredConversationRows(bvid: string): Promise<ConversationSourceRow[]> {
      const db = await openIndexedDb();
      const tx = db.transaction(STORE_COMMENTS, 'readonly');
      const index = tx.objectStore(STORE_COMMENTS).index('by_bvid');
      const rows = (await reqToPromise(index.getAll(bvid))) as StoredCommentRecord[];
      rows.sort(
        (a, b) =>
          b.is_root - a.is_root || a.ctime - b.ctime || a.rpid.localeCompare(b.rpid),
      );
      return rows.map((r) => ({
        rpid: r.rpid,
        parent: r.parent,
        root: r.root,
        is_root: r.is_root,
        uname: r.uname,
        content: r.content,
        ctime: r.ctime,
        like_count: r.like_count,
        sub_count: r.sub_count,
        sub_fetched_count: r.sub_fetched_count,
        sub_context_complete: r.sub_context_complete,
      }));
    },

    async upsertVideo(video: VideoRow): Promise<void> {
      const db = await openIndexedDb();
      const tx = db.transaction(STORE_VIDEOS, 'readwrite');
      const record: StoredVideoRecord = {
        ...video,
        crawledAt: Math.floor(Date.now() / 1000),
      };
      tx.objectStore(STORE_VIDEOS).put(record);
      await txDone(tx);
    },

    async insertComments(rows: CommentRow[]): Promise<number> {
      if (rows.length === 0) return 0;
      const db = await openIndexedDb();
      const tx = db.transaction(STORE_COMMENTS, 'readwrite');
      const store = tx.objectStore(STORE_COMMENTS);
      const now = Math.floor(Date.now() / 1000);

      for (const row of rows) {
        const existing = (await reqToPromise(store.get(row.rpid))) as StoredCommentRecord | undefined;
        const incomingComplete =
          row.subContextComplete === null ? null : row.subContextComplete ? 1 : 0;
        const nextRecord: StoredCommentRecord = {
          rpid: row.rpid,
          bvid: row.bvid,
          oid: row.oid,
          parent: row.parent,
          root: row.root,
          is_root: row.isRoot ? 1 : 0,
          uname: row.uname,
          content: row.content,
          like_count: row.likeCount,
          ctime: row.ctime,
          location: row.location,
          sub_count: row.subCount,
          sub_fetched_count: row.subFetchedCount ?? existing?.sub_fetched_count ?? null,
          sub_context_complete: incomingComplete ?? existing?.sub_context_complete ?? null,
          raw: row.raw,
          crawled_at: now,
        };
        store.put(nextRecord);
      }

      await txDone(tx);
      return rows.length;
    },

    async loadCache(hash: string): Promise<ResearchCacheEntry | null> {
      const db = await openIndexedDb();
      const tx = db.transaction(STORE_CACHE, 'readonly');
      const raw = (await reqToPromise(tx.objectStore(STORE_CACHE).get(hash))) as
        | ResearchCacheEntry
        | undefined;
      if (!raw || raw.ok !== true || raw.promptHash !== hash || !Array.isArray(raw.issues)) {
        return null;
      }
      if (!raw.extraction || !Array.isArray(raw.extraction.claims)) return null;
      return raw;
    },

    async saveCache(entry: ResearchCacheEntry): Promise<void> {
      const db = await openIndexedDb();
      const tx = db.transaction(STORE_CACHE, 'readwrite');
      tx.objectStore(STORE_CACHE).put(entry);
      await txDone(tx);
    },
  };
}

export async function saveResearchHistory(result: ResearchRunResult): Promise<ResearchHistoryRecord> {
  const db = await openIndexedDb();
  const tx = db.transaction(STORE_RUNS, 'readwrite');
  const record: ResearchHistoryRecord = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    createdAt: Date.now(),
    product: result.product,
    videos: result.videos,
    summaryRows: result.summaryRows,
    jsonlText: result.jsonlText,
    csvText: result.csvText,
    stats: result.stats,
  };
  tx.objectStore(STORE_RUNS).put(record);
  await txDone(tx);
  return record;
}

export async function listResearchHistory(): Promise<ResearchHistoryRecord[]> {
  const db = await openIndexedDb();
  const tx = db.transaction(STORE_RUNS, 'readonly');
  const rows = (await reqToPromise(tx.objectStore(STORE_RUNS).getAll())) as ResearchHistoryRecord[];
  return rows.sort((a, b) => b.createdAt - a.createdAt);
}

export async function deleteResearchHistory(id: string): Promise<void> {
  const db = await openIndexedDb();
  const tx = db.transaction(STORE_RUNS, 'readwrite');
  tx.objectStore(STORE_RUNS).delete(id);
  await txDone(tx);
}

export async function getLocalDbStats(): Promise<LocalDbStats> {
  const db = await openIndexedDb();
  const tx = db.transaction([STORE_VIDEOS, STORE_COMMENTS, STORE_CACHE, STORE_RUNS], 'readonly');
  const [videos, comments, cacheEntries, historyRuns] = await Promise.all([
    reqToPromise(tx.objectStore(STORE_VIDEOS).count()),
    reqToPromise(tx.objectStore(STORE_COMMENTS).count()),
    reqToPromise(tx.objectStore(STORE_CACHE).count()),
    reqToPromise(tx.objectStore(STORE_RUNS).count()),
  ]);
  return { videos, comments, cacheEntries, historyRuns };
}

export async function clearModelCache(): Promise<void> {
  const db = await openIndexedDb();
  const tx = db.transaction(STORE_CACHE, 'readwrite');
  tx.objectStore(STORE_CACHE).clear();
  await txDone(tx);
}

export async function clearAllLocalData(): Promise<void> {
  const db = await openIndexedDb();
  const tx = db.transaction([STORE_VIDEOS, STORE_COMMENTS, STORE_CACHE, STORE_RUNS], 'readwrite');
  tx.objectStore(STORE_VIDEOS).clear();
  tx.objectStore(STORE_COMMENTS).clear();
  tx.objectStore(STORE_CACHE).clear();
  tx.objectStore(STORE_RUNS).clear();
  await txDone(tx);
}
