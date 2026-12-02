/**
 * research-engine.ts —— 平台无关的核心查价流水线（v1.1 流水线并行优化版）。
 *
 * 优化要点：
 *   1. 搜索早停：前 1~2 词命中足够高播放相关视频即停止多余搜索请求
 *   2. 本地视频短时复用：默认 12 小时内已抓过的视频免重复爬 B 站
 *   3. 按需展开楼中楼 + 复用主评论自带预览回复，砍掉 60%~75% 无效请求
 *   4. 抓取与模型分析流水线并行：共享全局模型并发池，抓下一个视频同时分析上一个视频
 *   5. 实时流式回调：每分析出一条有效方案立刻通知 UI 渲染
 */

import { createArkClient, isFatalArkApiError, parseModelJson } from './ark.ts';
import { fetchVideoSearch, type VideoSearchResult } from './bilibili/api.ts';
import type { BiliClient } from './bilibili/client.ts';
import { crawlVideoComments } from './comment-crawler.ts';
import { createConcurrencyLimiter } from './concurrency.ts';
import {
  assembleConversations,
  type CommentConversation,
  type ConversationSourceRow,
} from './conversation.ts';
import { buildPriceExtractionPrompt } from './extractor/prompt.ts';
import type { PriceClaim, PriceExtraction } from './extractor/types.ts';
import { validatePriceExtraction } from './extractor/validator.ts';
import { sha256Hex } from './hash.ts';
import { summaryToCsv, toSummaryRow } from './research-output.ts';
import {
  MIN_RESEARCH_VIDEO_PLAY,
  hasEnoughPlays,
  matchesRequestedProduct,
  selectResearchConversations,
  shouldExpandSubComments,
} from './research-selection.ts';
import type { CommentRow, VideoRow } from './types.ts';

export interface ResearchCacheEntry {
  promptHash: string;
  ok: true;
  extraction: PriceExtraction;
  issues: unknown[];
  [key: string]: unknown;
}

export interface ResearchStorage {
  loadStoredVideos(): Promise<VideoSearchResult[]>;
  loadStoredConversationRows(bvid: string): Promise<ConversationSourceRow[]>;
  upsertVideo(video: VideoRow): Promise<void>;
  insertComments(rows: CommentRow[]): Promise<number>;
  loadCache(hash: string): Promise<ResearchCacheEntry | null>;
  saveCache(entry: ResearchCacheEntry): Promise<void>;
  /** 可选：返回视频上次抓取的秒级时间戳，用于短时免重复抓取 */
  getVideoCrawledAt?(bvid: string): Promise<number | null>;
}

export interface ResearchProgressEvent {
  phase: 'searching' | 'videos_found' | 'crawling' | 'analyzing' | 'completed';
  message: string;
  videoIndex?: number;
  videoTotal?: number;
  candidateIndex?: number;
  candidateTotal?: number;
  bvid?: string;
}

export interface ResearchRunOptions {
  product: string;
  videoLimit?: number;
  conversationLimit?: number;
  llmConcurrency?: number;
  hotLimit?: number;
  recentLimit?: number;
  subLimit?: number;
  pageSize?: number;
  noCache?: boolean;
  /** 本地视频评论复用有效期（秒）；0 表示始终重新抓取。默认 12 小时 */
  videoCacheTtlSec?: number;
  /** 强制重新抓取 B 站评论，忽略本地视频短时缓存 */
  forceRefreshComments?: boolean;
  arkModel: string;
  signal?: AbortSignal;
  onProgress?: (event: ResearchProgressEvent) => void;
  onVideosFound?: (videos: VideoSearchResult[]) => void;
  /** 每解析出一条有效价格方案时实时触发，便于移动端流式展示 */
  onSummaryRow?: (row: SummaryPriceRow) => void;
}

export interface SummaryPriceRow {
  商品: string;
  价格: string;
  渠道与方案: string;
  评论提及时间: string;
  评论发送时间: string;
  /** 兼容旧版历史记录字段 */
  时间?: string;
  状态: string;
  证据: string;
  视频: string;
}

export interface ResearchRunResult {
  product: string;
  videos: VideoSearchResult[];
  summaryRows: SummaryPriceRow[];
  outputLines: string[];
  jsonlText: string;
  csvText: string;
  stats: {
    analyzedCount: number;
    cacheHits: number;
    failedCount: number;
    durationMs: number;
    reusedVideos?: number;
  };
}

export const DEFAULT_VIDEO_CACHE_TTL_SEC = 12 * 3600;

export function createPromptFingerprint(
  model: string,
  prompt: { system: string; user: string },
  bvid: string,
): string {
  return sha256Hex(JSON.stringify({ model, prompt, bvid, cacheVersion: 1 }));
}

function normalizeSearchText(value: string): string {
  return value.toLowerCase().replace(/[\s\-_+·.,，。/\\()[\]（）]/g, '');
}

function productParts(value: string): string[] {
  return value.toLowerCase().match(/[a-z]+|\d+[a-z]*|[\u4e00-\u9fff]{2,}/g) ?? [];
}

function createVideoTitleConversation(title: string, pubdate = 0): CommentConversation {
  const safePubdate = Number.isFinite(pubdate) && pubdate > 0 ? pubdate : 0;
  return {
    conversationLabel: 'V001',
    rootRpid: 'video-title',
    expectedReplyCount: 0,
    storedReplyCount: 0,
    contextStatus: 'complete',
    messages: [{
      label: 'V001',
      rpid: 'video-title',
      parentRpid: null,
      parentLabel: null,
      relation: 'root',
      uname: '视频标题',
      content: title,
      ctime: safePubdate,
      timeIso: safePubdate > 0 ? new Date(safePubdate * 1000).toISOString() : 'unknown',
      likeCount: 0,
    }],
    text: `[V001] 视频标题: ${title}`,
  };
}

function checkAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    const err = new Error('任务已取消');
    err.name = 'AbortError';
    throw err;
  }
}

export function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

export async function searchResearchVideos(
  client: BiliClient,
  storage: ResearchStorage,
  product: string,
  limit: number,
  signal?: AbortSignal,
): Promise<VideoSearchResult[]> {
  const keywords = [`${product} 价格`, `${product} 好价`, `${product} 入手价`];
  const rows: VideoSearchResult[] = [...(await storage.loadStoredVideos())];
  const targetParts = productParts(product)
    .map(normalizeSearchText)
    .filter((part) => part.length >= 2);

  const countQualified = (list: VideoSearchResult[]): number => {
    const seen = new Set<string>();
    let count = 0;
    for (const row of list) {
      if (seen.has(row.bvid)) continue;
      seen.add(row.bvid);
      if (!hasEnoughPlays(row) || !matchesRequestedProduct(row.title, product)) continue;
      const title = normalizeSearchText(row.title);
      if (targetParts.some((part) => title.includes(part))) count += 1;
    }
    return count;
  };

  for (let i = 0; i < keywords.length; i += 1) {
    checkAborted(signal);
    const keyword = keywords[i]!;
    rows.push(...(await fetchVideoSearch(client, keyword, 20)));
    const qualifiedCount = countQualified(rows);
    // 第 1 词已命中充足候选，或第 2 词已凑够目标视频数时早停，省去多余搜索请求
    if (i === 0 && qualifiedCount >= Math.max(limit * 2, limit + 2)) break;
    if (i === 1 && qualifiedCount >= limit) break;
  }

  const unique = new Map(rows.map((row) => [row.bvid, row]));
  const normalizedProduct = normalizeSearchText(product);

  const filtered = [...unique.values()]
    .filter(hasEnoughPlays)
    .filter((row) => matchesRequestedProduct(row.title, product));

  const scored: Array<{ row: VideoSearchResult; matchedParts: number; score: number }> = [];
  for (const row of filtered) {
    const title = normalizeSearchText(row.title);
    const productMatch = title.includes(normalizedProduct);
    const matchedParts = targetParts.filter((part) => title.includes(part)).length;
    if (matchedParts <= 0) continue;
    const priceIntent = /价格|好价|低价|入手|到手|多少钱|选购|优惠|双十一|618/i.test(row.title);
    const storedRows = await storage.loadStoredConversationRows(row.bvid);
    const hasStoredPriceCandidate =
      storedRows.length > 0 &&
      selectResearchConversations(assembleConversations(storedRows), product, 1, {
        videoTitle: row.title,
      }).length > 0;
    scored.push({
      row,
      matchedParts,
      score:
        (hasStoredPriceCandidate ? 100 : 0) +
        (productMatch ? 20 : 0) +
        matchedParts * 4 +
        (priceIntent ? 10 : 0) +
        Math.log10(row.review + 1),
    });
  }

  return scored
    .sort((left, right) => right.score - left.score)
    .slice(0, limit)
    .map((item) => item.row);
}

export async function runProductResearch(
  deps: {
    biliClient: BiliClient;
    arkClient: ReturnType<typeof createArkClient>;
    storage: ResearchStorage;
  },
  options: ResearchRunOptions,
): Promise<ResearchRunResult> {
  const product = options.product.trim();
  if (!product) throw new Error('请输入要查询的商品名称');

  const videoLimit = Math.max(1, options.videoLimit ?? 3);
  const conversationLimit = Math.max(1, options.conversationLimit ?? 10);
  const llmConcurrency = Math.max(1, options.llmConcurrency ?? 5);
  const hotLimit = Math.max(0, options.hotLimit ?? 20);
  const recentLimit = Math.max(0, options.recentLimit ?? 10);
  const subLimit = Math.max(1, options.subLimit ?? 10);
  const pageSize = Math.max(1, options.pageSize ?? 20);
  const noCache = options.noCache ?? false;
  const videoCacheTtlSec = options.forceRefreshComments
    ? 0
    : Math.max(0, options.videoCacheTtlSec ?? DEFAULT_VIDEO_CACHE_TTL_SEC);
  const emit = options.onProgress;

  const runStartedAt = Date.now();
  const outputLines: string[] = [];
  const summaryRows: SummaryPriceRow[] = [];
  let failedCount = 0;
  let analyzedCount = 0;
  let cacheHits = 0;
  let reusedVideos = 0;

  emit?.({
    phase: 'searching',
    message: `搜索「${product}」相关视频（播放量 >= ${MIN_RESEARCH_VIDEO_PLAY}）…`,
  });
  const videos = await searchResearchVideos(
    deps.biliClient,
    deps.storage,
    product,
    videoLimit,
    options.signal,
  );
  if (videos.length === 0) {
    throw new Error(`没有找到播放量达到 ${MIN_RESEARCH_VIDEO_PLAY} 的“${product}”相关视频`);
  }

  options.onVideosFound?.(videos);
  emit?.({
    phase: 'videos_found',
    message: `找到 ${videos.length} 个相关视频，启动边抓取边分析流水线（并发 ${llmConcurrency}）`,
    videoTotal: videos.length,
  });

  const limiter = createConcurrencyLimiter(llmConcurrency);
  const pendingAnalysis: Array<Promise<void>> = [];
  let fatalError: unknown = null;
  let queuedCandidates = 0;
  let finishedCandidates = 0;
  let crawledVideos = 0;

  const scheduleCandidate = (
    searchVideo: VideoSearchResult,
    videoTitle: string,
    conversation: CommentConversation,
    videoIndex: number,
  ) => {
    queuedCandidates += 1;
    const task = limiter.run(async () => {
      if (fatalError || options.signal?.aborted) return;
      const startedAt = Date.now();
      try {
        const prompt = buildPriceExtractionPrompt(conversation, {
          targetProduct: product,
          videoTitle,
        });
        const promptHash = createPromptFingerprint(options.arkModel, prompt, searchVideo.bvid);
        const cached = noCache ? null : await deps.storage.loadCache(promptHash);
        let record: Record<string, unknown>;
        if (cached) {
          cacheHits += 1;
          record = {
            ...cached,
            product,
            bvid: searchVideo.bvid,
            videoTitle,
            rootRpid: conversation.rootRpid,
            conversationLabel: conversation.conversationLabel,
            cached: true,
            durationMs: 0,
          };
        } else {
          const response = await deps.arkClient.extractJson(prompt);
          const validation = validatePriceExtraction(
            parseModelJson(response.content),
            conversation,
            { targetProduct: product },
          );
          analyzedCount += 1;
          record = {
            product,
            bvid: searchVideo.bvid,
            videoTitle,
            rootRpid: conversation.rootRpid,
            conversationLabel: conversation.conversationLabel,
            promptHash,
            model: response.model,
            requestId: response.requestId,
            durationMs: Date.now() - startedAt,
            usage: response.usage,
            ok: validation.ok,
            extraction: validation.value,
            issues: validation.issues,
            rawModelOutput: validation.ok ? undefined : response.content,
          };
          if (validation.ok && validation.value) {
            try {
              await deps.storage.saveCache({
                ...record,
                promptHash,
                ok: true,
                extraction: validation.value,
                issues: validation.issues,
              });
            } catch {
              // 缓存写入失败不阻断本次结果输出
            }
          }
        }

        outputLines.push(JSON.stringify(record));
        const extraction = record['extraction'] as { claims?: PriceClaim[] } | null;
        for (const claim of extraction?.claims ?? []) {
          const row = toSummaryRow(claim, product, searchVideo.bvid, conversation);
          if (row) {
            const typedRow = row as unknown as SummaryPriceRow;
            summaryRows.push(typedRow);
            options.onSummaryRow?.(typedRow);
          }
        }
      } catch (error) {
        if (isAbortError(error) || isFatalArkApiError(error)) {
          if (!fatalError) fatalError = error;
          return;
        }
        failedCount += 1;
        outputLines.push(
          JSON.stringify({
            product,
            bvid: searchVideo.bvid,
            videoTitle,
            rootRpid: conversation.rootRpid,
            conversationLabel: conversation.conversationLabel,
            durationMs: Date.now() - startedAt,
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          }),
        );
      } finally {
        finishedCandidates += 1;
        if (!fatalError && !options.signal?.aborted) {
          emit?.({
            phase: 'analyzing',
            message: `模型分析进度 ${finishedCandidates}/${queuedCandidates}（已出 ${summaryRows.length} 条方案）`,
            videoIndex: Math.max(crawledVideos, videoIndex + 1),
            videoTotal: videos.length,
            candidateIndex: finishedCandidates,
            candidateTotal: queuedCandidates,
            bvid: searchVideo.bvid,
          });
        }
      }
    });
    pendingAnalysis.push(task);
  };

  for (const [videoIndex, searchVideo] of videos.entries()) {
    if (fatalError) break;
    checkAborted(options.signal);

    try {
      let videoTitle = searchVideo.title;
      let videoPubdate = searchVideo.pubdate;
      let storedRows = await deps.storage.loadStoredConversationRows(searchVideo.bvid);
      let usedCachedComments = false;

      if (videoCacheTtlSec > 0 && storedRows.length > 0 && deps.storage.getVideoCrawledAt) {
        const lastCrawledAt = await deps.storage.getVideoCrawledAt(searchVideo.bvid);
        const ageSec = lastCrawledAt ? Math.floor(Date.now() / 1000) - lastCrawledAt : Infinity;
        if (ageSec >= 0 && ageSec <= videoCacheTtlSec) {
          usedCachedComments = true;
          reusedVideos += 1;
          const ageLabel = ageSec < 3600
            ? `${Math.max(1, Math.round(ageSec / 60))} 分钟前`
            : `${(ageSec / 3600).toFixed(1)} 小时前`;
          emit?.({
            phase: 'crawling',
            message: `[${videoIndex + 1}/${videos.length}] 复用本地缓存（${ageLabel}已抓 ${storedRows.length} 条评论）：${searchVideo.bvid}`,
            videoIndex: videoIndex + 1,
            videoTotal: videos.length,
            candidateIndex: finishedCandidates,
            candidateTotal: queuedCandidates,
            bvid: searchVideo.bvid,
          });
        }
      }

      if (!usedCachedComments) {
        emit?.({
          phase: 'crawling',
          message: `[${videoIndex + 1}/${videos.length}] 抓取 ${searchVideo.bvid}：${searchVideo.title}`,
          videoIndex: videoIndex + 1,
          videoTotal: videos.length,
          candidateIndex: finishedCandidates,
          candidateTotal: queuedCandidates,
          bvid: searchVideo.bvid,
        });

        const crawled = await crawlVideoComments(deps.biliClient, searchVideo.bvid, {
          hotLimit,
          recentLimit,
          subLimit,
          pageSize,
          withReplies: true,
          shouldExpandReplies: (root, previews) =>
            shouldExpandSubComments(
              root.content,
              previews.map((item) => item.content),
            ),
        });
        videoTitle = crawled.video.title;
        videoPubdate = crawled.video.pubdate;
        await deps.storage.upsertVideo(crawled.video);
        await deps.storage.insertComments(crawled.rows);
        storedRows = await deps.storage.loadStoredConversationRows(searchVideo.bvid);

        const savedReqCount = crawled.subSkippedCount + crawled.subReusedPreviewCount;
        emit?.({
          phase: 'analyzing',
          message: `[${videoIndex + 1}/${videos.length}] 抓取完成：一级 ${crawled.selection.rows.length} 条，按需展开 ${crawled.subExpandedCount} 条楼中楼${savedReqCount > 0 ? `（跳过/复用 ${savedReqCount} 条）` : ''}`,
          videoIndex: videoIndex + 1,
          videoTotal: videos.length,
          candidateIndex: finishedCandidates,
          candidateTotal: queuedCandidates,
          bvid: searchVideo.bvid,
        });
      }

      crawledVideos = videoIndex + 1;
      const conversations = assembleConversations(storedRows);
      const titleCandidates = selectResearchConversations(
        [createVideoTitleConversation(videoTitle, videoPubdate)],
        product,
        1,
      );
      const commentCandidates = selectResearchConversations(
        conversations,
        product,
        conversationLimit,
        { videoTitle },
      );
      const candidates = [...titleCandidates, ...commentCandidates].slice(0, conversationLimit);

      if (candidates.length === 0) {
        outputLines.push(
          JSON.stringify({
            product,
            bvid: searchVideo.bvid,
            videoTitle,
            ok: true,
            skipped: true,
            reason: '没有发现包含价格信号的评论对话',
          }),
        );
        continue;
      }

      emit?.({
        phase: 'analyzing',
        message: `[${videoIndex + 1}/${videos.length}] 筛出 ${candidates.length} 个价格候选，已投递后台并发分析`,
        videoIndex: videoIndex + 1,
        videoTotal: videos.length,
        candidateIndex: finishedCandidates,
        candidateTotal: queuedCandidates + candidates.length,
        bvid: searchVideo.bvid,
      });

      // 不等待当前视频分析完成，立即投递到全局并发池并继续抓下一个视频
      for (const conversation of candidates) {
        scheduleCandidate(searchVideo, videoTitle, conversation, videoIndex);
      }
    } catch (error) {
      if (isAbortError(error) || isFatalArkApiError(error)) {
        if (!fatalError) fatalError = error;
        break;
      }
      const message = error instanceof Error ? error.message : String(error);
      outputLines.push(
        JSON.stringify({
          product,
          bvid: searchVideo.bvid,
          videoTitle: searchVideo.title,
          ok: false,
          error: message,
        }),
      );
    }
  }

  await Promise.allSettled(pendingAnalysis);
  if (fatalError) throw fatalError;
  checkAborted(options.signal);

  const durationMs = Date.now() - runStartedAt;
  const jsonlText = outputLines.length > 0 ? `${outputLines.join('\n')}\n` : '';
  const csvText = summaryToCsv(summaryRows as unknown as ReadonlyArray<Record<string, unknown>>);

  emit?.({
    phase: 'completed',
    message: `查价完成：找到 ${summaryRows.length} 条有效方案（新分析 ${analyzedCount}，模型缓存 ${cacheHits}${reusedVideos > 0 ? `，复用本地视频 ${reusedVideos}` : ''}，失败 ${failedCount}）`,
    videoIndex: videos.length,
    videoTotal: videos.length,
    candidateIndex: finishedCandidates,
    candidateTotal: queuedCandidates,
  });

  return {
    product,
    videos,
    summaryRows,
    outputLines,
    jsonlText,
    csvText,
    stats: {
      analyzedCount,
      cacheHits,
      failedCount,
      durationMs,
      reusedVideos,
    },
  };
}
