/**
 * 媒体 dataUrl 的批量读取 hook。
 *
 * 单独成文件是为了让「时间轴 / 摘要 / 语音气泡」都能用，而不必互相 import
 * 组件（语音气泡与通用附件组件曾因互相引用绕成循环依赖）。
 */
import { useEffect, useState } from 'react';
import { posterAssetId, type MediaAttachment } from '@convo/shared';
import { getMediaAssets } from './mediaStore';

export function useMediaDataUrls(attachments: MediaAttachment[]): Record<string, string> {
  const idsKey = attachments
    .filter((item) => item.hasAsset)
    .flatMap((item) => (item.posterPath ? [item.id, posterAssetId(item.id)] : [item.id]))
    .sort()
    .join('|');
  const [urls, setUrls] = useState<Record<string, string>>({});

  useEffect(() => {
    let cancelled = false;
    const ids = idsKey ? idsKey.split('|') : [];
    if (ids.length === 0) {
      setUrls({});
      return;
    }
    void getMediaAssets(ids).then((result) => {
      if (!cancelled) setUrls(result);
    });
    return () => {
      cancelled = true;
    };
  }, [idsKey]);

  return urls;
}
