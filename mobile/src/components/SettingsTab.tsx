import { useState } from 'react';
import {
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
  Save,
  ShieldCheck,
  Trash2,
  AlertTriangle,
} from 'lucide-react';
import { checkBiliAuth, type BiliAuthCheckResult } from '@core/bilibili/api.ts';
import { createBiliClient } from '@core/bilibili/client.ts';
import { nativeFetch } from '../platform/native-fetch.ts';
import type { AppSettings } from '../platform/settings-storage.ts';

interface SettingsTabProps {
  settings: AppSettings;
  onSave: (next: AppSettings) => Promise<void>;
  onClearCache: () => Promise<void>;
  onClearAll: () => Promise<void>;
  onToast: (message: string) => void;
}

export function SettingsTab({
  settings,
  onSave,
  onClearCache,
  onClearAll,
  onToast,
}: SettingsTabProps) {
  const [draft, setDraft] = useState<AppSettings>(settings);
  const [showArkKey, setShowArkKey] = useState(false);
  const [showSessdata, setShowSessdata] = useState(false);
  const [checkingAuth, setCheckingAuth] = useState(false);
  const [authResult, setAuthResult] = useState<BiliAuthCheckResult | null>(null);
  const [confirmClearAll, setConfirmClearAll] = useState(false);

  const handleSave = async () => {
    await onSave(draft);
    onToast('设置已保存到本机');
  };

  const handleCheckAuth = async () => {
    setCheckingAuth(true);
    setAuthResult(null);
    try {
      const client = createBiliClient({
        sessdata: draft.biliSessdata.trim(),
        buvid3: draft.biliBuvid3.trim(),
        requestIntervalMs: Math.min(draft.requestIntervalMs, 1000),
        maxRetries: 1,
        fetchImpl: nativeFetch,
      });
      const result = await checkBiliAuth(client, draft.biliSessdata);
      setAuthResult(result);
    } finally {
      setCheckingAuth(false);
    }
  };

  return (
    <>
      <div className="card">
        <div className="card-title">火山方舟（豆包 Seed）配置</div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="input-group">
            <label className="input-label" htmlFor="ark-key">
              <span>ARK_API_KEY（必填）</span>
            </label>
            <div className="input-with-action">
              <input
                id="ark-key"
                className="text-input"
                type={showArkKey ? 'text' : 'password'}
                placeholder="粘贴你的火山方舟 API Key"
                value={draft.arkApiKey}
                onChange={(e) => setDraft({ ...draft, arkApiKey: e.target.value })}
              />
              <button
                type="button"
                className="input-eye-btn"
                onClick={() => setShowArkKey((v) => !v)}
                aria-label="切换密钥可见"
              >
                {showArkKey ? <EyeOff size={18} /> : <Eye size={18} />}
              </button>
            </div>
          </div>

          <div className="input-group">
            <label className="input-label" htmlFor="ark-model">
              <span>模型名称（ARK_MODEL）</span>
            </label>
            <input
              id="ark-model"
              className="text-input"
              type="text"
              value={draft.arkModel}
              onChange={(e) => setDraft({ ...draft, arkModel: e.target.value })}
            />
          </div>

          <div className="input-group">
            <label className="input-label" htmlFor="ark-url">
              <span>接口地址（ARK_BASE_URL）</span>
            </label>
            <input
              id="ark-url"
              className="text-input"
              type="url"
              value={draft.arkBaseUrl}
              onChange={(e) => setDraft({ ...draft, arkBaseUrl: e.target.value })}
            />
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-title">B 站凭证与限速</div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="input-group">
            <label className="input-label" htmlFor="bili-sessdata">
              <span>BILI_SESSDATA（强烈建议填写）</span>
            </label>
            <div className="input-with-action">
              <input
                id="bili-sessdata"
                className="text-input"
                type={showSessdata ? 'text' : 'password'}
                placeholder="只填 Cookie 值，不要带 SESSDATA= 前缀"
                value={draft.biliSessdata}
                onChange={(e) => setDraft({ ...draft, biliSessdata: e.target.value })}
              />
              <button
                type="button"
                className="input-eye-btn"
                onClick={() => setShowSessdata((v) => !v)}
                aria-label="切换 SESSDATA 可见"
              >
                {showSessdata ? <EyeOff size={18} /> : <Eye size={18} />}
              </button>
            </div>
            <div className="muted">
              未配置登录态时 B 站接口通常只放行少量评论。获取方式：电脑浏览器登录 B 站 → F12 → Application → Cookies → 复制 SESSDATA 的值。
            </div>
          </div>

          <div className="grid-2" style={{ marginTop: 0 }}>
            <div className="input-group">
              <label className="input-label" htmlFor="bili-buvid3">
                <span>buvid3（留空自动申领）</span>
              </label>
              <input
                id="bili-buvid3"
                className="text-input"
                type="text"
                placeholder="可选"
                value={draft.biliBuvid3}
                onChange={(e) => setDraft({ ...draft, biliBuvid3: e.target.value })}
              />
            </div>

            <div className="input-group">
              <label className="input-label" htmlFor="req-interval">
                <span>请求间隔（毫秒）</span>
              </label>
              <input
                id="req-interval"
                className="text-input"
                type="number"
                min={300}
                step={100}
                value={draft.requestIntervalMs}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    requestIntervalMs: Math.max(300, Number(e.target.value) || 1200),
                  })
                }
              />
            </div>
          </div>

          <button
            type="button"
            className="btn btn-outline btn-sm"
            disabled={checkingAuth}
            onClick={() => void handleCheckAuth()}
          >
            {checkingAuth ? <Loader2 size={15} className="spin" /> : <ShieldCheck size={15} />}
            {checkingAuth ? '正在验证 B 站登录态…' : '检测 B 站登录态'}
          </button>

          {authResult && (
            <div className={`alert ${authResult.loggedIn ? 'alert-success' : 'alert-warning'}`}>
              {authResult.loggedIn ? (
                <CheckCircle2 size={16} style={{ flexShrink: 0, marginTop: 2 }} />
              ) : (
                <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
              )}
              <div>
                {authResult.loggedIn ? (
                  <div>
                    <strong>登录态有效</strong>（当前账号：{authResult.uname ?? '已登录'}）
                  </div>
                ) : (
                  <div>
                    <strong>未检测到有效登录态</strong>
                    {authResult.error ? `：${authResult.error}` : ''}
                  </div>
                )}
                {authResult.issues.length > 0 && (
                  <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
                    {authResult.issues.map((issue) => (
                      <li key={issue}>{issue}</li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      <button type="button" className="btn btn-primary btn-block" onClick={() => void handleSave()}>
        <Save size={16} />
        保存配置到本地
      </button>

      <div className="card">
        <div className="card-title">本地缓存与数据清理</div>
        <div className="muted" style={{ marginBottom: 10 }}>
          所有 API Key、Cookie、抓取评论与分析结果仅保存在你的手机本地，不会上传到任何第三方服务器。
        </div>
        <div className="btn-row">
          <button
            type="button"
            className="btn btn-outline btn-sm"
            onClick={() => void onClearCache()}
          >
            <Trash2 size={14} />
            仅清空模型缓存
          </button>
          {!confirmClearAll ? (
            <button
              type="button"
              className="btn btn-outline btn-sm"
              style={{ color: 'var(--danger)', borderColor: '#fecaca' }}
              onClick={() => setConfirmClearAll(true)}
            >
              <Trash2 size={14} />
              清空全部本地数据
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-danger btn-sm"
              onClick={async () => {
                setConfirmClearAll(false);
                await onClearAll();
              }}
            >
              确认清空视频/评论/历史
            </button>
          )}
        </div>
      </div>
    </>
  );
}
