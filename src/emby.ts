/** Emby webhook 解析 */

import { EmbyEvent, EventType } from './types';
import { fetchWithTimeout } from './http';

const EVENT_MAP: Record<string, EventType> = {
  'item.added': 'media_added',
  'library.new': 'media_added',
  'library.media.added': 'media_added',
  'PlaybackStart': 'playback_start',
  'playback.start': 'playback_start',
  'PlaybackStop': 'playback_stop',
  'playback.stop': 'playback_stop',
};

function ticksToStr(ticks: unknown): string {
  const t = Number(ticks);
  if (!t || t <= 0 || isNaN(t)) return '0';
  const seconds = t / 10_000_000;
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (h) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function progressPct(pos: unknown, dur: unknown): string {
  const p = Number(pos), d = Number(dur);
  if (!d || d <= 0 || isNaN(p) || isNaN(d)) return '0';
  return String(Math.min(100, Math.round((p / d) * 100)));
}

export function parseEmbyWebhook(payload: any): EmbyEvent | null {
  const rawEvent = String(payload?.Event ?? '').trim();
  const type = EVENT_MAP[rawEvent];
  if (!type) return null;

  const item = payload?.Item ?? {};
  const session = payload?.Session ?? {};
  const user = payload?.User ?? {};

  const itemId = String(item.Id ?? '');
  const seriesId = String(item.SeriesId ?? '');
  const title = String(item.Name ?? '');
  const userId = String(user.Id ?? session.UserId ?? user.UserId ?? '');
  const userName = String(session.UserName ?? user.Name ?? '');

  // 设备名从 Session 或 Title 提取
  let deviceName = String(session.DeviceName ?? '');
  let client = String(session.Client ?? '');
  if (!deviceName) {
    const titleStr = String(payload?.Title ?? '');
    if (titleStr.includes(' 上 ')) {
      deviceName = titleStr.split(' 上 ')[0];
    }
  }
  // client 兜底：从 device 括号提取
  if (!client && deviceName.includes('(') && deviceName.endsWith(')')) {
    const m = deviceName.match(/\(([^)]+)\)$/);
    if (m) {
      client = m[1];
      deviceName = deviceName.replace(/\s*\([^)]+\)$/, '');
    }
  }

  const playbackInfo = payload?.PlaybackInfo ?? {};
  const posTicks = payload?.PlaybackPositionTicks
    ?? payload?.PositionTicks
    ?? playbackInfo.PositionTicks
    ?? item.PositionTicks
    ?? item.UserData?.PlaybackPositionTicks
    ?? 0;
  const runTicks = payload?.RunTimeTicks
    ?? playbackInfo.RunTimeTicks
    ?? item.RunTimeTicks
    ?? 0;

  // Emby 的 library 字段可能放在不同位置
  const library = Array.isArray(item.CollectionFolders) && item.CollectionFolders.length
    ? String(item.CollectionFolders[0].Name ?? item.CollectionFolders[0])
    : String(item.CollectionFolder ?? item.Parent ?? '');

  return {
    type,
    title,
    userId,
    userName,
    deviceId: String(session.DeviceId ?? ''),
    deviceName,
    client,
    itemId,
    seriesId,
    itemType: String(item.Type ?? ''),
    year: String(item.ProductionYear ?? ''),
    library,
    position: ticksToStr(posTicks),
    duration: ticksToStr(runTicks),
    progress: type === 'playback_stop' ? progressPct(posTicks, runTicks) : '',
  };
}

/** 渲染模板：{{var}} 替换。单次正则替换 + 函数返回值，避免两点旧毛病：
 *  1) replaceAll 字符串替换会把值里的 $&、$' 等当成替换模式；
 *  2) 逐个变量替换时，值里若含后续变量名会被二次替换。 */
export function renderTemplate(tpl: string, vars: Record<string, string>): string {
  return tpl.replace(/\{\{(\w+)\}\}/g, (m, k) => (k in vars ? vars[k] : m));
}

/** 构造海报 URL（仅 Worker 内使用：TG 路径下载后上传，不外发；Bark/Webhook 已不再接收图片） */
export function buildPosterUrl(serverUrl: string, apiKey: string, itemId: string): string {
  if (!serverUrl || !itemId) return '';
  const url = `${serverUrl.replace(/\/$/, '')}/Items/${encodeURIComponent(itemId)}/Images/Primary?maxHeight=400`;
  return apiKey ? `${url}&api_key=${encodeURIComponent(apiKey)}` : url;
}

/** 解析海报候选 URL（按优先级返回，TG 层逐个试，全部失败降级纯文本不丢通知）。
 *  分集优先用剧集封面：分集自己的 Primary 多是剧照原图（实测 4.5MB，FYMS 不认
 *  maxHeight 缩放参数），Worker 里下载+上传容易超时；剧集 poster 通常几十 KB。
 *  注意：本服裸 /Items/{id} 详情不通，详情必须走 /Users/{userId}/Items/{id}。 */
export async function resolvePosterUrls(
  serverUrl: string,
  apiKey: string,
  itemId: string,
  userId = '',
  seriesIdHint = '',
  itemType = '',
): Promise<string[]> {
  if (!serverUrl || !itemId) return [];
  const own = buildPosterUrl(serverUrl, apiKey, itemId);
  const seriesUrl = (sid: string) => buildPosterUrl(serverUrl, apiKey, sid);
  const dedup = (urls: string[]) => [...new Set(urls.filter(Boolean))];
  const fallback = () => dedup(seriesIdHint ? [seriesUrl(seriesIdHint), own] : [own]);
  if (!apiKey || !userId) return fallback();
  try {
    const detailUrl = `${serverUrl.replace(/\/$/, '')}/Users/${encodeURIComponent(userId)}/Items/${encodeURIComponent(itemId)}?api_key=${encodeURIComponent(apiKey)}&Fields=SeriesId,ImageTags`;
    const resp = await fetchWithTimeout(detailUrl, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
    }, 10000);
    if (!resp.ok) {
      console.error('海报解析: 详情查询失败 status=', resp.status);
      return fallback();
    }
    const item: any = await resp.json();
    const seriesId = String(item?.SeriesId ?? seriesIdHint ?? '');
    const isEpisode = itemType === 'Episode' || item?.Type === 'Episode' || !!seriesId;
    if (isEpisode && seriesId) {
      // 剧集封面优先，分集剧照兜底
      return dedup([seriesUrl(seriesId), item?.ImageTags?.Primary ? own : '']);
    }
    if (item?.ImageTags?.Primary) return [own];
    if (seriesId) return dedup([seriesUrl(seriesId), own]);
    return [own];
  } catch (e) {
    console.error('海报解析异常:', String(e).slice(0, 200));
    return fallback();
  }
}
