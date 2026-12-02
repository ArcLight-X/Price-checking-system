import { useState } from 'react';
import { ArrowLeft, Clock, Database, Trash2 } from 'lucide-react';
import type { LocalDbStats, ResearchHistoryRecord } from '../platform/indexeddb-storage.ts';
import { PriceResultList } from './PriceResultList.tsx';

interface HistoryTabProps {
  records: ResearchHistoryRecord[];
  stats: LocalDbStats | null;
  onDelete: (id: string) => Promise<void>;
  onToast: (message: string) => void;
}

function formatTime(ts: number): string {
  const date = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

export function HistoryTab({ records, stats, onDelete, onToast }: HistoryTabProps) {
  const [selected, setSelected] = useState<ResearchHistoryRecord | null>(null);

  if (selected) {
    return (
      <>
        <div className="card" style={{ padding: '10px 14px' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <button
              type="button"
              className="btn btn-outline btn-sm"
              onClick={() => setSelected(null)}
            >
              <ArrowLeft size={14} />
              返回列表
            </button>
            <div style={{ textAlign: 'right', minWidth: 0 }}>
              <div style={{ fontWeight: 700, fontSize: 14 }}>{selected.product}</div>
              <div className="muted">{formatTime(selected.createdAt)}</div>
            </div>
          </div>
        </div>

        <PriceResultList
          product={selected.product}
          videos={selected.videos}
          summaryRows={selected.summaryRows}
          csvText={selected.csvText}
          jsonlText={selected.jsonlText}
          stats={selected.stats}
          onToast={onToast}
        />
      </>
    );
  }

  return (
    <>
      {stats && (
        <div className="card">
          <div className="card-title">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <Database size={16} />
              手机本地数据库
            </span>
          </div>
          <div className="stats-grid">
            <div className="stat-cell">
              <div className="stat-value">{stats.historyRuns}</div>
              <div className="stat-label">查价记录</div>
            </div>
            <div className="stat-cell">
              <div className="stat-value">{stats.videos}</div>
              <div className="stat-label">缓存视频</div>
            </div>
            <div className="stat-cell">
              <div className="stat-value">{stats.comments}</div>
              <div className="stat-label">本地评论</div>
            </div>
            <div className="stat-cell">
              <div className="stat-value">{stats.cacheEntries}</div>
              <div className="stat-label">模型缓存</div>
            </div>
          </div>
        </div>
      )}

      <div className="card">
        <div className="card-title">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <Clock size={16} />
            历史查价（{records.length}）
          </span>
        </div>

        {records.length === 0 ? (
          <div className="muted" style={{ padding: '16px 4px', textAlign: 'center' }}>
            暂无历史记录，去「查价」页搜索商品后会自动保存在本机。
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {records.map((record) => (
              <div
                key={record.id}
                style={{ display: 'flex', alignItems: 'stretch', gap: 8 }}
              >
                <button
                  type="button"
                  className="history-item"
                  style={{ flex: 1 }}
                  onClick={() => setSelected(record)}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 700, fontSize: 15 }}>{record.product}</div>
                    <div className="muted" style={{ marginTop: 2 }}>
                      {formatTime(record.createdAt)} · {record.videos.length} 个视频
                    </div>
                  </div>
                  <span className="header-badge" style={{ flexShrink: 0 }}>
                    {record.summaryRows.length} 条方案
                  </span>
                </button>
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  style={{ minHeight: 'auto', padding: '0 10px', color: 'var(--danger)' }}
                  aria-label="删除记录"
                  onClick={() => void onDelete(record.id)}
                >
                  <Trash2 size={15} />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  );
}
