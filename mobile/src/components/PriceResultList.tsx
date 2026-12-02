import { useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Download,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  Loader2,
} from 'lucide-react';
import type { VideoSearchResult } from '@core/bilibili/api.ts';
import type { SummaryPriceRow } from '@core/research-engine.ts';
import { buildExportFileName, exportTextFile } from '../platform/export-file.ts';

interface PriceResultListProps {
  product: string;
  videos: VideoSearchResult[];
  summaryRows: SummaryPriceRow[];
  csvText: string;
  jsonlText: string;
  stats?: {
    analyzedCount: number;
    cacheHits: number;
    failedCount: number;
    durationMs: number;
    reusedVideos?: number;
  };
  streaming?: boolean;
  onToast: (message: string) => void;
}

const STATUS_LABELS: Record<string, string> = {
  historical_report: '历史成交报告',
  unverified: '未核验线索',
  currently_verified: '当前已核验',
  rejected: '已驳回',
};

function formatPlays(play: number): string {
  if (play >= 10_000) return `${(play / 10_000).toFixed(1)}万`;
  return String(play);
}

function formatDateOnly(raw: string | undefined): string {
  if (!raw) return '未知';
  const matched = /^(\d{4}-\d{2}-\d{2})/.exec(raw.trim());
  return matched?.[1] ?? raw;
}

export function PriceResultList({
  product,
  videos,
  summaryRows,
  csvText,
  jsonlText,
  stats,
  streaming = false,
  onToast,
}: PriceResultListProps) {
  const [expandedEvidence, setExpandedEvidence] = useState<Record<number, boolean>>({});
  const [showVideos, setShowVideos] = useState(false);

  const handleExport = async (ext: 'csv' | 'jsonl') => {
    try {
      const content = ext === 'csv' ? csvText : jsonlText;
      const mime = ext === 'csv' ? 'text/csv;charset=utf-8' : 'application/x-ndjson;charset=utf-8';
      const fileName = buildExportFileName(product, ext);
      const msg = await exportTextFile(fileName, content, mime);
      onToast(msg);
    } catch (error) {
      onToast(`导出失败：${error instanceof Error ? error.message : String(error)}`);
    }
  };

  return (
    <>
      {streaming ? (
        <div className="card" style={{ padding: '10px 14px' }}>
          <div className="card-title" style={{ marginBottom: 0 }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <Loader2 size={15} className="spin" />
              实时发现 {summaryRows.length} 条方案
            </span>
            <span className="muted">持续分析中…</span>
          </div>
        </div>
      ) : (
        stats && (
          <div className="card">
            <div className="card-title">
              <span>查价摘要（{summaryRows.length} 条方案）</span>
              <span className="muted">{(stats.durationMs / 1000).toFixed(1)}s</span>
            </div>

            <div className="stats-grid" style={{ marginBottom: 12 }}>
              <div className="stat-cell">
                <div className="stat-value">{videos.length}</div>
                <div className="stat-label">视频</div>
              </div>
              <div className="stat-cell">
                <div className="stat-value">{stats.analyzedCount}</div>
                <div className="stat-label">新分析</div>
              </div>
              <div className="stat-cell">
                <div className="stat-value">{stats.cacheHits}</div>
                <div className="stat-label">命中缓存</div>
              </div>
              <div className="stat-cell">
                <div className="stat-value">{stats.failedCount}</div>
                <div className="stat-label">失败</div>
              </div>
            </div>

            <div className="btn-row">
              <button
                type="button"
                className="btn btn-soft btn-sm"
                onClick={() => void handleExport('csv')}
              >
                <FileSpreadsheet size={15} />
                导出 / 分享 CSV
              </button>
              <button
                type="button"
                className="btn btn-outline btn-sm"
                disabled={!jsonlText}
                onClick={() => void handleExport('jsonl')}
              >
                <FileText size={15} />
                导出完整 JSONL
              </button>
            </div>
          </div>
        )
      )}

      {!streaming && summaryRows.length === 0 ? (
        <div className="card">
          <div className="alert alert-warning">
            <Download size={16} style={{ flexShrink: 0, marginTop: 2 }} />
            <div>
              本次未提取到同时包含明确金额与具体购买方案的记录。可尝试在上方高级选项中提高「视频数」或「每视频候选数」，或导出完整 JSONL 查看原始分析详情。
            </div>
          </div>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {summaryRows.map((row, idx) => {
            const isExpanded = Boolean(expandedEvidence[idx]);
            const mentionedTime = row.评论提及时间 ?? row.时间 ?? '未提及';
            const postedDate = formatDateOnly(row.评论发送时间);
            return (
              <div className="price-card" key={`${row.视频}-${idx}`}>
                <div className="price-card-header">
                  <div className="price-product">{row.商品}</div>
                  <div className="price-amount">{row.价格}</div>
                </div>

                <div className="price-plan">{row.渠道与方案}</div>

                <div className="time-grid">
                  <div className="time-item">
                    <span className="time-label">评论提及时间</span>
                    <span
                      className={`time-value ${mentionedTime === '未提及' ? 'time-value-muted' : ''}`}
                    >
                      {mentionedTime}
                    </span>
                  </div>
                  <div className="time-item">
                    <span className="time-label">评论发送日期</span>
                    <span className="time-value">{postedDate}</span>
                  </div>
                </div>

                <div className="meta-row">
                  <span className="pill">{STATUS_LABELS[row.状态] ?? row.状态}</span>
                  <a
                    className="pill pill-bili"
                    href={`https://www.bilibili.com/video/${row.视频}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {row.视频}
                    <ExternalLink size={11} />
                  </a>
                </div>

                {row.证据 ? (
                  <div>
                    <button
                      type="button"
                      className="advanced-toggle"
                      style={{ marginTop: 0, padding: '2px 0', fontSize: 12 }}
                      onClick={() =>
                        setExpandedEvidence((prev) => ({ ...prev, [idx]: !prev[idx] }))
                      }
                    >
                      <span>{isExpanded ? '收起评论原文证据' : '查看评论原文证据'}</span>
                      {isExpanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                    </button>
                    {isExpanded && <div className="evidence-box">{row.证据}</div>}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}

      {!streaming && videos.length > 0 && (
        <div className="card">
          <button
            type="button"
            className="advanced-toggle"
            style={{ marginTop: 0 }}
            onClick={() => setShowVideos((v) => !v)}
          >
            <span>来源 B 站视频（{videos.length}）</span>
            {showVideos ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
          </button>

          {showVideos && (
            <div style={{ marginTop: 6 }}>
              {videos.map((video) => (
                <div className="video-item" key={video.bvid}>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div className="video-title">{video.title}</div>
                    <div className="video-sub">
                      {video.author} · 播放 {formatPlays(video.play)} · 评论 {video.review}
                    </div>
                  </div>
                  <a
                    className="pill pill-bili"
                    href={`https://www.bilibili.com/video/${video.bvid}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    打开
                    <ExternalLink size={11} />
                  </a>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {!streaming && (
        <div className="disclaimer">
          评论价格来自用户自述，仅供参考；不代表订单已核实或当前仍能以该价格购买。
        </div>
      )}
    </>
  );
}
