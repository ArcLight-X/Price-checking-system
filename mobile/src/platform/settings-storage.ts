import { Preferences } from '@capacitor/preferences';

const SETTINGS_KEY = 'ex_mall_android_settings_v1';
const CURRENT_SETTINGS_VERSION = 2;

export interface AppSettings {
  settingsVersion?: number;
  arkApiKey: string;
  arkBaseUrl: string;
  arkModel: string;
  biliSessdata: string;
  biliBuvid3: string;
  requestIntervalMs: number;
  videoLimit: number;
  conversationLimit: number;
  llmConcurrency: number;
  hotLimit: number;
  recentLimit: number;
  subLimit: number;
}

export const DEFAULT_SETTINGS: AppSettings = {
  settingsVersion: CURRENT_SETTINGS_VERSION,
  arkApiKey: '',
  arkBaseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
  arkModel: 'doubao-seed-2-0-lite-260428',
  biliSessdata: '',
  biliBuvid3: '',
  requestIntervalMs: 800,
  videoLimit: 3,
  conversationLimit: 10,
  llmConcurrency: 5,
  hotLimit: 20,
  recentLimit: 10,
  subLimit: 10,
};

function sanitizePositive(value: unknown, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

function sanitizeNonNegative(value: unknown, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}

export async function loadAppSettings(): Promise<AppSettings> {
  try {
    const { value } = await Preferences.get({ key: SETTINGS_KEY });
    if (!value) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(value) as Partial<AppSettings>;
    const prevVersion = typeof parsed.settingsVersion === 'number' ? parsed.settingsVersion : 1;

    let requestIntervalMs = sanitizePositive(
      parsed.requestIntervalMs,
      DEFAULT_SETTINGS.requestIntervalMs,
    );
    let llmConcurrency = sanitizePositive(
      parsed.llmConcurrency,
      DEFAULT_SETTINGS.llmConcurrency,
    );

    // 从 v1.0 升级到 v1.1 时，将未改过的旧默认值平滑升级为更快的默认配置
    if (prevVersion < CURRENT_SETTINGS_VERSION) {
      if (requestIntervalMs === 1200) requestIntervalMs = DEFAULT_SETTINGS.requestIntervalMs;
      if (llmConcurrency === 3) llmConcurrency = DEFAULT_SETTINGS.llmConcurrency;
    }

    return {
      settingsVersion: CURRENT_SETTINGS_VERSION,
      arkApiKey: typeof parsed.arkApiKey === 'string' ? parsed.arkApiKey : DEFAULT_SETTINGS.arkApiKey,
      arkBaseUrl:
        typeof parsed.arkBaseUrl === 'string' && parsed.arkBaseUrl.trim()
          ? parsed.arkBaseUrl.trim()
          : DEFAULT_SETTINGS.arkBaseUrl,
      arkModel:
        typeof parsed.arkModel === 'string' && parsed.arkModel.trim()
          ? parsed.arkModel.trim()
          : DEFAULT_SETTINGS.arkModel,
      biliSessdata:
        typeof parsed.biliSessdata === 'string' ? parsed.biliSessdata : DEFAULT_SETTINGS.biliSessdata,
      biliBuvid3:
        typeof parsed.biliBuvid3 === 'string' ? parsed.biliBuvid3 : DEFAULT_SETTINGS.biliBuvid3,
      requestIntervalMs,
      videoLimit: sanitizePositive(parsed.videoLimit, DEFAULT_SETTINGS.videoLimit),
      conversationLimit: sanitizePositive(parsed.conversationLimit, DEFAULT_SETTINGS.conversationLimit),
      llmConcurrency,
      hotLimit: sanitizeNonNegative(parsed.hotLimit, DEFAULT_SETTINGS.hotLimit),
      recentLimit: sanitizeNonNegative(parsed.recentLimit, DEFAULT_SETTINGS.recentLimit),
      subLimit: sanitizePositive(parsed.subLimit, DEFAULT_SETTINGS.subLimit),
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export async function saveAppSettings(settings: AppSettings): Promise<void> {
  await Preferences.set({
    key: SETTINGS_KEY,
    value: JSON.stringify({
      ...settings,
      settingsVersion: CURRENT_SETTINGS_VERSION,
    }),
  });
}
