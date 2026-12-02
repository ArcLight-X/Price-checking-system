import type { BiliClient } from './bilibili/client.ts';
import {
  COMMENT_MODE,
  fetchCommentPage,
  fetchSubComments,
  fetchVideoInfo,
} from './bilibili/api.ts';
import { selectRootComments, type RootCommentSelection } from './comment-selection.ts';
import type { CommentRow, VideoRow } from './types.ts';

interface RootStreamResult {
  rows: CommentRow[];
  previewReplies: CommentRow[];
  pagesFetched: number;
  endedEarly: boolean;
  totalCount: number;
}

export interface CrawlVideoCommentsOptions {
  hotLimit?: number;
  recentLimit?: number;
  subLimit?: number;
  pageSize?: number;
  withReplies?: boolean;
  /** 可选钩子：决定是否需要为该一级评论发额外请求展开楼中楼。未提供时默认全部展开。 */
  shouldExpandReplies?: (root: CommentRow, previewReplies: CommentRow[]) => boolean;
}

export interface CrawlVideoCommentsResult {
  video: VideoRow;
  selection: RootCommentSelection;
  rows: CommentRow[];
  pagesFetched: number;
  hotEndedEarly: boolean;
  recentEndedEarly: boolean;
  subExpandedCount: number;
  subSkippedCount: number;
  subReusedPreviewCount: number;
}

async function fetchRootStream(
  client: BiliClient,
  args: { bvid: string; oid: string; mode: number; limit: number; pageSize: number },
): Promise<RootStreamResult> {
  const rows: CommentRow[] = [];
  const previewReplies: CommentRow[] = [];
  const seen = new Set<string>();
  const seenPreview = new Set<string>();
  let cursorNext = 0;
  let pagesFetched = 0;
  let endedEarly = false;
  let totalCount = 0;

  while (rows.length < args.limit) {
    const page = await fetchCommentPage(client, {
      bvid: args.bvid,
      oid: args.oid,
      mode: args.mode,
      next: cursorNext,
      ps: args.pageSize,
    });
    pagesFetched += 1;
    totalCount = page.cursor.all_count ?? totalCount;
    for (const row of page.rows) {
      if (seen.has(row.rpid)) continue;
      seen.add(row.rpid);
      rows.push(row);
      if (rows.length >= args.limit) break;
    }
    for (const preview of page.previewReplies ?? []) {
      if (seenPreview.has(preview.rpid)) continue;
      seenPreview.add(preview.rpid);
      previewReplies.push(preview);
    }
    if (page.cursor.is_end || page.rows.length === 0) {
      endedEarly = totalCount > rows.length;
      break;
    }
    cursorNext = page.cursor.next;
  }
  return { rows, previewReplies, pagesFetched, endedEarly, totalCount };
}

/** 抓取一个视频的热门/最新评论和楼中楼，但不负责写数据库。 */
export async function crawlVideoComments(
  client: BiliClient,
  bvid: string,
  options: CrawlVideoCommentsOptions = {},
): Promise<CrawlVideoCommentsResult> {
  const hotLimit = Math.max(0, options.hotLimit ?? 20);
  const recentLimit = Math.max(0, options.recentLimit ?? 10);
  const subLimit = Math.max(1, options.subLimit ?? 10);
  const pageSize = Math.max(1, options.pageSize ?? 20);
  const withReplies = options.withReplies ?? true;
  const video = await fetchVideoInfo(client, bvid);
  const oid = String(video.aid);

  const hot = await fetchRootStream(client, {
    bvid, oid, mode: COMMENT_MODE.hot, limit: hotLimit, pageSize,
  });
  const recent = await fetchRootStream(client, {
    bvid, oid, mode: COMMENT_MODE.time, limit: recentLimit, pageSize,
  });
  const selection = selectRootComments(hot.rows, recent.rows, hotLimit, recentLimit);
  const rows = [...selection.rows];
  const seenRowIds = new Set(rows.map((row) => row.rpid));

  // 按根评论 ID 聚合主评论接口随附的预览楼中楼（免额外发请求）
  const previewByRoot = new Map<string, CommentRow[]>();
  const seenPreviewIds = new Set<string>();
  for (const preview of [...recent.previewReplies, ...hot.previewReplies]) {
    if (seenPreviewIds.has(preview.rpid)) continue;
    seenPreviewIds.add(preview.rpid);
    const rootId = preview.root !== '0' ? preview.root : preview.parent;
    const list = previewByRoot.get(rootId) ?? [];
    list.push(preview);
    previewByRoot.set(rootId, list);
  }

  let subExpandedCount = 0;
  let subSkippedCount = 0;
  let subReusedPreviewCount = 0;

  if (withReplies) {
    for (const root of selection.rows) {
      if (root.subCount <= 0) continue;
      const preview = previewByRoot.get(root.rpid) ?? [];

      // 如果主评论接口自带的预览回复就已经包含全部楼中楼（通常 1~3 条），直接复用，省掉一次请求
      if (preview.length >= root.subCount || preview.length >= subLimit) {
        const kept = preview.slice(0, subLimit);
        root.subFetchedCount = kept.length;
        root.subContextComplete = kept.length >= root.subCount;
        for (const item of kept) {
          if (seenRowIds.has(item.rpid)) continue;
          seenRowIds.add(item.rpid);
          rows.push(item);
        }
        subReusedPreviewCount += 1;
        continue;
      }

      // 按需展开过滤：纯灌水评论不额外发楼中楼请求，但仍保留自带的预览回复
      if (options.shouldExpandReplies && !options.shouldExpandReplies(root, preview)) {
        if (preview.length > 0) {
          root.subFetchedCount = preview.length;
          root.subContextComplete = false;
          for (const item of preview) {
            if (seenRowIds.has(item.rpid)) continue;
            seenRowIds.add(item.rpid);
            rows.push(item);
          }
        }
        subSkippedCount += 1;
        continue;
      }

      const replies = await fetchSubComments(client, {
        bvid,
        oid,
        root: root.rpid,
        ps: pageSize,
        maxReplies: subLimit,
      });
      root.subFetchedCount = replies.rows.length;
      root.subContextComplete = replies.isComplete;
      for (const item of replies.rows) {
        if (seenRowIds.has(item.rpid)) continue;
        seenRowIds.add(item.rpid);
        rows.push(item);
      }
      subExpandedCount += 1;
    }
  }

  return {
    video,
    selection,
    rows,
    pagesFetched: hot.pagesFetched + recent.pagesFetched,
    hotEndedEarly: hot.endedEarly,
    recentEndedEarly: recent.endedEarly,
    subExpandedCount,
    subSkippedCount,
    subReusedPreviewCount,
  };
}
