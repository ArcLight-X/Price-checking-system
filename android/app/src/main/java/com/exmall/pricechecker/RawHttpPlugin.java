package com.exmall.pricechecker;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.zip.GZIPInputStream;

/**
 * 原生 HTTP 插件：直接使用 Android HttpURLConnection 发起网络请求，
 * 绕过 WebView CORS 与受限请求头限制（支持自定义 Cookie / Referer / User-Agent），
 * 并且始终原样返回 UTF-8 文本响应，避免 JSONObject 破坏 B 站 16 位以上评论 ID 精度。
 */
@CapacitorPlugin(name = "RawHttp")
public class RawHttpPlugin extends Plugin {
    private final ExecutorService executor = Executors.newCachedThreadPool();

    @PluginMethod
    public void request(PluginCall call) {
        final String targetUrl = call.getString("url");
        if (targetUrl == null || targetUrl.trim().isEmpty()) {
            call.reject("Missing required url");
            return;
        }

        final String method = call.getString("method", "GET").toUpperCase();
        final JSObject reqHeaders = call.getObject("headers", new JSObject());
        final String body = call.getString("body", null);
        final int connectTimeoutMs = call.getInt("connectTimeoutMs", 20000);
        final int readTimeoutMs = call.getInt("readTimeoutMs", 60000);

        executor.execute(() -> {
            HttpURLConnection conn = null;
            try {
                URL url = new URL(targetUrl);
                conn = (HttpURLConnection) url.openConnection();
                conn.setRequestMethod(method);
                conn.setConnectTimeout(connectTimeoutMs);
                conn.setReadTimeout(readTimeoutMs);
                conn.setInstanceFollowRedirects(true);
                conn.setUseCaches(false);

                if (reqHeaders != null) {
                    Iterator<String> keys = reqHeaders.keys();
                    while (keys.hasNext()) {
                        String key = keys.next();
                        String value = reqHeaders.getString(key);
                        if (key != null && value != null) {
                            conn.setRequestProperty(key, value);
                        }
                    }
                }

                if (body != null && !"GET".equals(method) && !"HEAD".equals(method)) {
                    byte[] payload = body.getBytes(StandardCharsets.UTF_8);
                    conn.setDoOutput(true);
                    conn.setFixedLengthStreamingMode(payload.length);
                    try (OutputStream os = conn.getOutputStream()) {
                        os.write(payload);
                        os.flush();
                    }
                }

                int status = conn.getResponseCode();
                String statusText = conn.getResponseMessage();
                String contentEncoding = conn.getContentEncoding();

                InputStream rawStream = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
                String responseBody = "";
                if (rawStream != null) {
                    InputStream stream = rawStream;
                    if (contentEncoding != null && contentEncoding.toLowerCase().contains("gzip")) {
                        stream = new GZIPInputStream(rawStream);
                    }
                    responseBody = readAllUtf8(stream);
                }

                JSObject respHeaders = new JSObject();
                Map<String, List<String>> headerFields = conn.getHeaderFields();
                if (headerFields != null) {
                    for (Map.Entry<String, List<String>> entry : headerFields.entrySet()) {
                        String key = entry.getKey();
                        List<String> values = entry.getValue();
                        if (key != null && values != null && !values.isEmpty()) {
                            respHeaders.put(key.toLowerCase(), String.join(", ", values));
                        }
                    }
                }

                JSObject result = new JSObject();
                result.put("status", status);
                result.put("statusText", statusText != null ? statusText : "");
                result.put("url", conn.getURL() != null ? conn.getURL().toString() : targetUrl);
                result.put("headers", respHeaders);
                result.put("body", responseBody);
                call.resolve(result);
            } catch (Exception e) {
                call.reject("HTTP request failed: " + e.getMessage(), e);
            } finally {
                if (conn != null) {
                    conn.disconnect();
                }
            }
        });
    }

    private static String readAllUtf8(InputStream input) throws IOException {
        try (InputStream in = input; ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[8192];
            int n;
            while ((n = in.read(buffer)) != -1) {
                out.write(buffer, 0, n);
            }
            return out.toString(StandardCharsets.UTF_8.name());
        }
    }

    @Override
    protected void handleOnDestroy() {
        executor.shutdownNow();
        super.handleOnDestroy();
    }
}
