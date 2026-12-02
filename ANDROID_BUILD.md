# Android 纯本地 APK 构建与使用说明

本项目（`ex_mall_android`）已改造为**纯本地运行的 Android APK 工程**（Capacitor 8 + React + Vite + 原生 Android `RawHttpPlugin`），无需任何后端服务器：所有 B 站接口请求、WBI 签名、豆包 Seed 调用、评论数据库与分析缓存全部在手机本地完成。

## 架构要点

- **核心业务复用**：[src/research-engine.ts](src/research-engine.ts) 直接复用原有搜索、抓评论、对话组装、Prompt 构造与校验逻辑；[src/hash.ts](src/hash.ts) 使用纯 TS 实现 MD5 / SHA-256 替代 `node:crypto`。
- **Android 原生网络层**：[RawHttpPlugin.java](android/app/src/main/java/com/exmall/pricechecker/RawHttpPlugin.java) 直接通过 `HttpURLConnection` 发请求，支持 `Cookie` / `Referer` / `User-Agent`，绕过 WebView CORS，并始终返回原始 UTF-8 文本，防止 B 站 16 位以上评论 `rpid` 精度丢失。
- **手机本地存储**：使用 IndexedDB 存储视频、评论、模型缓存和历史查价记录；使用 `@capacitor/preferences` 存储 `ARK_API_KEY` 与 `BILI_SESSDATA`；导出 CSV / JSONL 调用系统原生分享面板。

---

## 生成 APK 的两种方式

### 方式一：本机打包（需安装 Android Studio 或 Android SDK）

1. 安装 **Android Studio**（会自动安装 Android SDK 与 Platform 36），或在命令行安装 Android Command-line Tools 并设置 `ANDROID_HOME`。
2. 在 `ex_mall_android` 目录同步前端资源到 Android 工程：

```powershell
npm run android:sync
```

3. 打开 Android Studio 构建，或直接用 Gradle 命令行打出测试版 APK：

```powershell
# 方式 A：打开 Android Studio，点击 Build -> Build Bundle(s) / APK(s) -> Build APK(s)
npm run android:open

# 方式 B：命令行直接构建 Debug APK
cd android
.\gradlew.bat assembleDebug
```

构建完成后，APK 位于：
`android\app\build\outputs\apk\debug\app-debug.apk`

直接传到安卓手机即可安装。

### 方式二：GitHub Actions 云端自动打 APK（本机免装 Android Studio）

仓库已内置 [.github/workflows/build-android-apk.yml](.github/workflows/build-android-apk.yml)：

1. 将 `ex_mall_android` 推送到 GitHub（建议设为私有仓库，且不要提交 `.env`）。
2. 在仓库页面进入 **Actions -> Build Android APK -> Run workflow**。
3. 等待构建完成后，在 **Artifacts** 处下载 `comment-price-checker-debug-apk` 解压即可得到 `app-debug.apk`。

---

## 首次安装后的手机端配置

1. 打开「评论区查价」App，切换到**「设置」**页。
2. 填入你的火山方舟 `ARK_API_KEY`（必填）与 B 站 `BILI_SESSDATA`（强烈建议填写，否则 B 站只返回少量评论）。
3. 点击**「检测 B 站登录态」**确认 Cookie 有效，点击**「保存配置到本地」**。
4. 回到**「查价」**页输入商品名称即可开始本地抓取与分析，完成后可一键导出/分享 CSV 或完整 JSONL。
