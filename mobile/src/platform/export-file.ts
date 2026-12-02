import { Capacitor } from '@capacitor/core';
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';

function safeFileName(value: string): string {
  const cleaned = value
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
    .replace(/\s+/g, '-');
  return cleaned.slice(0, 60) || 'product';
}

export function buildExportFileName(product: string, ext: 'csv' | 'jsonl'): string {
  return `${safeFileName(product)}-research.${ext}`;
}

/**
 * 导出文本文件：
 * - Android 上写入应用缓存目录后调用系统分享面板（可保存到下载/WPS/微信/文件管理）。
 * - 浏览器预览模式直接触发文件下载。
 */
export async function exportTextFile(
  fileName: string,
  content: string,
  mimeType: string,
): Promise<string> {
  if (!Capacitor.isNativePlatform()) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return `已触发浏览器下载：${fileName}`;
  }

  const saved = await Filesystem.writeFile({
    path: `exports/${fileName}`,
    data: content,
    directory: Directory.Cache,
    encoding: Encoding.UTF8,
    recursive: true,
  });

  await Share.share({
    title: fileName,
    text: `评论区查价导出文件：${fileName}`,
    url: saved.uri,
    dialogTitle: '保存或分享查价结果',
  });

  return `已生成并调用系统分享：${fileName}`;
}
