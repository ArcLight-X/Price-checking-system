import { useCallback, useEffect, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { StatusBar, Style } from '@capacitor/status-bar';
import {
  AlertCircle,
  ChevronDown,
  ChevronUp,
  History,
  Loader2,
  Search,
  Settings,
  Square,
  SlidersHorizontal,
} from 'lucide-react';
import { createArkClient } from '@core/ark.ts';
import type { VideoSearchResult } from '@core/bilibili/api.ts';
import { createBiliClient } from '@core/bilibili/client.ts';
import {
  isAbortError,
  runProductResearch,
  type ResearchProgressEvent,
  type ResearchRunResult,
  type SummaryPriceRow,
} from '@core/research-engine.ts';
import { HistoryTab } from './components/HistoryTab.tsx';
import { PriceResultList } from './components/PriceResultList.tsx';
import { SettingsTab } from './components/SettingsTab.tsx';
import {
  clearAllLocalData,
  clearModelCache,
  createIndexedDbStorage,
  deleteResearchHistory,
  getLocalDbStats,
  listResearchHistory,
  saveResearchHistory,
  type LocalDbStats,
  type ResearchHistoryRecord,
} from './platform/indexeddb-storage.ts';
import { nativeFetch } from './platform/native-fetch.ts';
import {
  DEFAULT_SETTINGS,
  loadAppSettings,
  saveAppSettings,
  type AppSettings,
} from './platform/settings-storage.ts';

type TabKey = 'research' | 'history' | 'settings';

const QUICK_PRODUCTS = ['RTX 5070 Ti', 'iPhone 17', '小米 17', 'MacBook Air'];

export function App() {
  const [activeTab, setActiveTab] = useState<TabKey>('research');
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [settingsLoaded, setSettingsLoaded] = useState(false);

  const [product, setProduct] = useState('');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [videoLimit, setVideoLimit] = useState(DEFAULT_SETTINGS.videoLimit);
  const [conversationLimit, setConversationLimit] = useState(DEFAULT_SETTINGS.conversationLimit);
  const [llmConcurrency, setLlmConcurrency] = useState(DEFAULT_SETTINGS.llmConcurrency);
  const [hotLimit, setHotLimit] = useState(DEFAULT_SETTINGS.hotLimit);
  const [recentLimit, setRecentLimit] = useState(DEFAULT_SETTINGS.recentLimit);
  const [subLimit, setSubLimit] = useState(DEFAULT_SETTINGS.subLimit);
  const [noCache, setNoCache] = useState(false);
  const [forceRefreshComments, setForceRefreshComments] = useState(false);

  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<ResearchProgressEvent | null>(null);
  const [logs, setLogs] = useState<string[]>([]);
  const [showLogs, setShowLogs] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [result, setResult] = useState<ResearchRunResult | null>(null);
  const [liveSummaryRows, setLiveSummaryRows] = useState<SummaryPriceRow[]>([]);
  const [liveVideos, setLiveVideos] = useState<VideoSearchResult[]>([]);

  const [history, setHistory] = useState<ResearchHistoryRecord[]>([]);
  const [dbStats, setDbStats] = useState<LocalDbStats | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const storageRef = useRef(createIndexedDbStorage());

  const showToast = useCallback((message: string) => {
    setToastMsg(message);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => setToastMsg(null), 2600);
  }, []);

  const refreshHistory = useCallback(async () => {
    try {
      const [records, stats] = await Promise.all([listResearchHistory(), getLocalDbStats()]);
      setHistory(records);
      setDbStats(stats);
    } catch {
      // IndexedDB 不可用时静默忽略
    }
  }, []);

  useEffect(() => {
    if (Capacitor.isNativePlatform()) {
      void StatusBar.setStyle({ style: Style.Light }).catch(() => {});
      void StatusBar.setBackgroundColor({ color: '#ffffff' }).catch(() => {});
    }

    void loadAppSettings().then((loaded) => {
      setSettings(loaded);
      setVideoLimit(loaded.videoLimit);
      setConversationLimit(loaded.conversationLimit);
      setLlmConcurrency(loaded.llmConcurrency);
      setHotLimit(loaded.hotLimit);
      setRecentLimit(loaded.recentLimit);
      setSubLimit(loaded.subLimit);
      setSettingsLoaded(true);
    });

    void refreshHistory();
  }, [refreshHistory]);

  const appendLog = useCallback((line: string) => {
    const now = new Date();
    const stamp = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(
      2,
      '0',
    )}:${String(now.getSeconds()).padStart(2, '0')}`;
    setLogs((prev) => [...prev.slice(-120), `[${stamp}] ${line}`]);
  }, []);

  const handleStart = async () => {
    const trimmedProduct = product.trim();
    if (!trimmedProduct) {
      showToast('请先输入要查询的商品名称');
      return;
    }
    if (!settings.arkApiKey.trim()) {
      setErrorMsg('尚未配置火山方舟 ARK_API_KEY，请先前往「设置」页填写。');
      setActiveTab('settings');
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    setRunning(true);
    setErrorMsg(null);
    setResult(null);
    setLiveSummaryRows([]);
    setLiveVideos([]);
    setLogs([]);
    setShowLogs(true);
    setProgress({ phase: 'searching', message: `准备查询「${trimmedProduct}」…` });
    appendLog(
      `开始查价：${trimmedProduct}（视频 ${videoLimit} / 候选 ${conversationLimit} / 并发 ${llmConcurrency}）`,
    );

    try {
      const biliClient = createBiliClient({
        sessdata: settings.biliSessdata.trim(),
        buvid3: settings.biliBuvid3.trim(),
        requestIntervalMs: settings.requestIntervalMs,
        maxRetries: 3,
        fetchImpl: nativeFetch,
        signal: controller.signal,
      });

      const arkClient = createArkClient({
        apiKey: settings.arkApiKey.trim(),
        baseUrl: settings.arkBaseUrl.trim(),
        model: settings.arkModel.trim(),
        fetchImpl: nativeFetch,
        signal: controller.signal,
        reasoningEffort: 'minimal',
      });

      const runResult = await runProductResearch(
        {
          biliClient,
          arkClient,
          storage: storageRef.current,
        },
        {
          product: trimmedProduct,
          videoLimit,
          conversationLimit,
          llmConcurrency,
          hotLimit,
          recentLimit,
          subLimit,
          noCache,
          forceRefreshComments,
          arkModel: settings.arkModel.trim(),
          signal: controller.signal,
          onVideosFound: (foundVideos) => setLiveVideos(foundVideos),
          onSummaryRow: (row) => setLiveSummaryRows((prev) => [...prev, row]),
          onProgress: (event) => {
            setProgress(event);
            appendLog(event.message);
          },
        },
      );

      setResult(runResult);
      setShowLogs(false);
      await saveResearchHistory(runResult);
      await refreshHistory();
      showToast(`查价完成，共找到 ${runResult.summaryRows.length} 条有效方案`);
    } catch (error) {
      if (isAbortError(error)) {
        appendLog('已手动停止本次查价任务');
        showToast('已取消本次查价');
      } else {
        const message = error instanceof Error ? error.message : String(error);
        setErrorMsg(message);
        appendLog(`错误：${message}`);
      }
    } finally {
      setRunning(false);
      abortRef.current = null;
    }
  };

  const handleStop = () => {
    abortRef.current?.abort();
  };

  const computePercent = (): number => {
    if (!progress) return 0;
    if (progress.phase === 'completed') return 100;
    if (progress.phase === 'searching') return 10;
    if (progress.phase === 'videos_found') return 18;
    const vTotal = Math.max(1, progress.videoTotal ?? 1);
    const vRatio = Math.min(1, (progress.videoIndex ?? 0) / vTotal);
    const cTotal = progress.candidateTotal ?? 0;
    const cRatio = cTotal > 0 ? Math.min(1, (progress.candidateIndex ?? 0) / cTotal) : 0;
    return Math.min(96, Math.round(18 + vRatio * 34 + cRatio * 44));
  };

  return (
    <div className="app-shell">
      <header className="app-header">
        <h1 className="app-header-title">
          评论区查价
          <span className="header-badge">v1.1</span>
        </h1>
        {!Capacitor.isNativePlatform() && (
          <span className="pill" title="在 Android APK 中会自动使用原生网络层">
            Web 预览
          </span>
        )}
      </header>

      <main className="app-content">
        {activeTab === 'research' && (
          <>
            {settingsLoaded && !settings.arkApiKey.trim() && (
              <div className="alert alert-warning">
                <AlertCircle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
                <div style={{ flex: 1 }}>
                  尚未配置火山方舟 <strong>ARK_API_KEY</strong>，无法调用豆包提取价格。
                  <button
                    type="button"
                    className="btn btn-soft btn-sm"
                    style={{ marginTop: 8, display: 'flex' }}
                    onClick={() => setActiveTab('settings')}
                  >
                    前往设置填写
                  </button>
                </div>
              </div>
            )}

            {settingsLoaded && settings.arkApiKey.trim() && !settings.biliSessdata.trim() && (
              <div className="alert alert-info">
                <AlertCircle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
                <div>
                  当前未填写 B 站 <strong>SESSDATA</strong>，评论抓取条数会受限，建议在「设置」页补充。
                </div>
              </div>
            )}

            <div className="card">
              <div className="input-group">
                <label className="input-label" htmlFor="product-input">
                  <span>商品名称</span>
                  <span className="muted">自动搜 B 站评论 + 豆包提取</span>
                </label>
                <input
                  id="product-input"
                  className="text-input"
                  type="text"
                  placeholder="例如：RTX 5070 Ti、iPhone 17、小米 17"
                  value={product}
                  disabled={running}
                  onChange={(e) => setProduct(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !running) void handleStart();
                  }}
                />
              </div>

              <div className="chip-row">
                {QUICK_PRODUCTS.map((item) => (
                  <button
                    key={item}
                    type="button"
                    className="chip"
                    disabled={running}
                    onClick={() => setProduct(item)}
                  >
                    {item}
                  </button>
                ))}
              </div>

              <button
                type="button"
                className="advanced-toggle"
                onClick={() => setShowAdvanced((v) => !v)}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <SlidersHorizontal size={14} />
                  高级参数（视频 {videoLimit} / 候选 {conversationLimit} / 并发 {llmConcurrency}）
                </span>
                {showAdvanced ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
              </button>

              {showAdvanced && (
                <>
                  <div className="grid-2">
                    <div className="input-group">
                      <label className="input-label">最多处理视频数</label>
                      <input
                        className="text-input"
                        type="number"
                        min={1}
                        max={10}
                        disabled={running}
                        value={videoLimit}
                        onChange={(e) => setVideoLimit(Math.max(1, Number(e.target.value) || 1))}
                      />
                    </div>
                    <div className="input-group">
                      <label className="input-label">每视频分析候选数</label>
                      <input
                        className="text-input"
                        type="number"
                        min={1}
                        max={30}
                        disabled={running}
                        value={conversationLimit}
                        onChange={(e) =>
                          setConversationLimit(Math.max(1, Number(e.target.value) || 1))
                        }
                      />
                    </div>
                    <div className="input-group">
                      <label className="input-label">模型并发数</label>
                      <input
                        className="text-input"
                        type="number"
                        min={1}
                        max={8}
                        disabled={running}
                        value={llmConcurrency}
                        onChange={(e) =>
                          setLlmConcurrency(Math.max(1, Math.min(8, Number(e.target.value) || 1)))
                        }
                      />
                    </div>
                    <div className="input-group">
                      <label className="input-label">热门一级评论数</label>
                      <input
                        className="text-input"
                        type="number"
                        min={0}
                        max={60}
                        disabled={running}
                        value={hotLimit}
                        onChange={(e) => setHotLimit(Math.max(0, Number(e.target.value) || 0))}
                      />
                    </div>
                    <div className="input-group">
                      <label className="input-label">最新一级评论数</label>
                      <input
                        className="text-input"
                        type="number"
                        min={0}
                        max={60}
                        disabled={running}
                        value={recentLimit}
                        onChange={(e) => setRecentLimit(Math.max(0, Number(e.target.value) || 0))}
                      />
                    </div>
                    <div className="input-group">
                      <label className="input-label">每条楼中楼上限</label>
                      <input
                        className="text-input"
                        type="number"
                        min={1}
                        max={20}
                        disabled={running}
                        value={subLimit}
                        onChange={(e) => setSubLimit(Math.max(1, Number(e.target.value) || 1))}
                      />
                    </div>
                  </div>

                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={noCache}
                      disabled={running}
                      onChange={(e) => setNoCache(e.target.checked)}
                    />
                    <span>忽略本地模型缓存，强制重新调用豆包（可能计费）</span>
                  </label>

                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={forceRefreshComments}
                      disabled={running}
                      onChange={(e) => setForceRefreshComments(e.target.checked)}
                    />
                    <span>忽略 12 小时本地评论缓存，强制重新抓取 B 站评论</span>
                  </label>
                </>
              )}

              <div style={{ marginTop: 12 }}>
                {!running ? (
                  <button
                    type="button"
                    className="btn btn-primary btn-block"
                    onClick={() => void handleStart()}
                  >
                    <Search size={17} />
                    开始本地查价
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn btn-danger btn-block"
                    onClick={handleStop}
                  >
                    <Square size={15} />
                    停止当前任务
                  </button>
                )}
              </div>
            </div>

            {(running || logs.length > 0) && (
              <div className="card">
                <div className="card-title" style={{ marginBottom: 4 }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    {running && <Loader2 size={15} className="spin" />}
                    {running ? '正在执行查价…' : '运行日志'}
                  </span>
                  <button
                    type="button"
                    className="btn btn-outline btn-sm"
                    style={{ minHeight: 28, padding: '0 8px' }}
                    onClick={() => setShowLogs((v) => !v)}
                  >
                    {showLogs ? '收起' : '展开'}
                  </button>
                </div>

                {progress && <div className="muted">{progress.message}</div>}
                {running && (
                  <div className="progress-bar-track">
                    <div
                      className="progress-bar-fill"
                      style={{ width: `${computePercent()}%` }}
                    />
                  </div>
                )}

                {showLogs && logs.length > 0 && <div className="log-box">{logs.join('\n')}</div>}
              </div>
            )}

            {errorMsg && (
              <div className="alert alert-danger">
                <AlertCircle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
                <div style={{ wordBreak: 'break-word' }}>{errorMsg}</div>
              </div>
            )}

            {running && liveSummaryRows.length > 0 && (
              <PriceResultList
                product={product.trim()}
                videos={liveVideos}
                summaryRows={liveSummaryRows}
                csvText=""
                jsonlText=""
                streaming
                onToast={showToast}
              />
            )}

            {result && (
              <PriceResultList
                product={result.product}
                videos={result.videos}
                summaryRows={result.summaryRows}
                csvText={result.csvText}
                jsonlText={result.jsonlText}
                stats={result.stats}
                onToast={showToast}
              />
            )}
          </>
        )}

        {activeTab === 'history' && (
          <HistoryTab
            records={history}
            stats={dbStats}
            onDelete={async (id) => {
              await deleteResearchHistory(id);
              await refreshHistory();
              showToast('已删除该条历史记录');
            }}
            onToast={showToast}
          />
        )}

        {activeTab === 'settings' && (
          <SettingsTab
            key={settingsLoaded ? 'loaded' : 'loading'}
            settings={settings}
            onSave={async (next) => {
              await saveAppSettings(next);
              setSettings(next);
            }}
            onClearCache={async () => {
              await clearModelCache();
              await refreshHistory();
              showToast('已清空模型分析缓存');
            }}
            onClearAll={async () => {
              await clearAllLocalData();
              setResult(null);
              await refreshHistory();
              showToast('已清空全部本地视频、评论与历史记录');
            }}
            onToast={showToast}
          />
        )}
      </main>

      {toastMsg && <div className="toast">{toastMsg}</div>}

      <nav className="tab-bar" aria-label="主导航">
        <div className="tab-bar-inner">
          <button
            type="button"
            className={`tab-btn ${activeTab === 'research' ? 'active' : ''}`}
            onClick={() => setActiveTab('research')}
          >
            <Search size={19} />
            <span>查价</span>
          </button>
          <button
            type="button"
            className={`tab-btn ${activeTab === 'history' ? 'active' : ''}`}
            onClick={() => {
              setActiveTab('history');
              void refreshHistory();
            }}
          >
            <History size={19} />
            <span>历史</span>
          </button>
          <button
            type="button"
            className={`tab-btn ${activeTab === 'settings' ? 'active' : ''}`}
            onClick={() => setActiveTab('settings')}
          >
            <Settings size={19} />
            <span>设置</span>
          </button>
        </div>
      </nav>
    </div>
  );
}
