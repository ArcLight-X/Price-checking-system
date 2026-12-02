import { Capacitor, CapacitorHttp, registerPlugin } from '@capacitor/core';

interface RawHttpRequestOptions {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  connectTimeoutMs?: number;
  readTimeoutMs?: number;
}

interface RawHttpResponse {
  status: number;
  statusText: string;
  url: string;
  headers: Record<string, string>;
  body: string;
}

interface RawHttpPlugin {
  request(options: RawHttpRequestOptions): Promise<RawHttpResponse>;
}

const RawHttp = registerPlugin<RawHttpPlugin>('RawHttp');

function normalizeHeaders(headersInit?: HeadersInit): Record<string, string> {
  const result: Record<string, string> = {};
  if (!headersInit) return result;
  if (headersInit instanceof Headers) {
    headersInit.forEach((value, key) => {
      result[key] = value;
    });
    return result;
  }
  if (Array.isArray(headersInit)) {
    for (const [key, value] of headersInit) {
      result[key] = value;
    }
    return result;
  }
  for (const [key, value] of Object.entries(headersInit)) {
    if (value !== undefined) result[key] = String(value);
  }
  return result;
}

function makeAbortError(): Error {
  const err = new Error('任务已取消');
  err.name = 'AbortError';
  return err;
}

function buildTextResponse(status: number, statusText: string, bodyText: string, url: string): Response {
  // 204/304 等状态码在标准 Response 构造函数里不能带 body，做兜底
  const safeStatus = status >= 200 && status <= 599 ? status : 500;
  const response = new Response(safeStatus === 204 || safeStatus === 304 ? null : bodyText, {
    status: safeStatus,
    statusText: statusText || '',
  });
  Object.defineProperty(response, 'url', { value: url });
  return response;
}

/**
 * 跨平台 fetch 适配：
 * - Android APK 内优先走自定义原生 RawHttp 插件（直接 HttpURLConnection，
 *   支持 Cookie / Referer / User-Agent，绕过 WebView CORS，并原样返回 UTF-8 文本，
 *   避免 JSONObject 破坏 B 站 16 位以上 rpid 精度）。
 * - 若未注册 RawHttp 则降级到 CapacitorHttp。
 * - 浏览器预览模式降级到标准 fetch。
 */
export const nativeFetch: typeof fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
  const method = (init?.method ?? 'GET').toUpperCase();
  const headers = normalizeHeaders(init?.headers);
  const body = typeof init?.body === 'string' ? init.body : undefined;
  const signal = init?.signal;

  if (signal?.aborted) throw makeAbortError();

  if (!Capacitor.isNativePlatform()) {
    return fetch(input, init);
  }

  const runNative = async (): Promise<Response> => {
    if (Capacitor.isPluginAvailable('RawHttp')) {
      const res = await RawHttp.request({
        url,
        method,
        headers,
        body,
        connectTimeoutMs: 20_000,
        readTimeoutMs: 60_000,
      });
      return buildTextResponse(res.status, res.statusText, res.body ?? '', res.url || url);
    }

    const res = await CapacitorHttp.request({
      url,
      method,
      headers,
      data: body,
      responseType: 'text',
      connectTimeout: 20_000,
      readTimeout: 60_000,
    });
    const text = typeof res.data === 'string' ? res.data : JSON.stringify(res.data ?? '');
    return buildTextResponse(res.status, '', text, res.url || url);
  };

  if (!signal) {
    return runNative();
  }

  return new Promise<Response>((resolve, reject) => {
    const onAbort = () => reject(makeAbortError());
    signal.addEventListener('abort', onAbort, { once: true });
    runNative().then(
      (res) => {
        signal.removeEventListener('abort', onAbort);
        if (signal.aborted) {
          reject(makeAbortError());
        } else {
          resolve(res);
        }
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(signal.aborted ? makeAbortError() : err);
      },
    );
  });
};
