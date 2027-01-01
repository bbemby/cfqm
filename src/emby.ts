/** Emby webhook 解析 */

import { EmbyEvent, EventType, ItemDetails } from './types';
import { fetchWithTimeout } from './http';

const EVENT_MAP: Record<string, EventType> = {
  'item.added': 'media_added',
  'library.new': 'media_added',
  'library.media.added': 'media_added',
  'PlaybackStart': 'playback_start',
  'playback.start': 'playback_start',
  'PlaybackStop': 'playback_stop',
  'playback.stop': 'playback_stop',
  'PlaybackPause': 'playback_pause',
  'playback.pause': 'playback_pause',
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
  if (!d || d <= 0 || isNaN(p) || isNaN(d) || p <= 0) return '';
  return (Math.min(100, (p / d) * 100)).toFixed(1);
}

function numOrNull(v: unknown): number | null {
  const n = Number(v);
  return v == null || v === '' || isNaN(n) ? null : n;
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
    progress: type === 'media_added' ? '' : progressPct(posTicks, runTicks),
    seriesName: String(item.SeriesName ?? ''),
    seasonNumber: numOrNull(item.ParentIndexNumber),
    episodeNumber: numOrNull(item.IndexNumber),
    overview: String(item.Overview ?? ''),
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

const DETAIL_FIELDS =
  'Overview,Genres,People,Studios,ProviderIds,CommunityRating,ProductionYear,RunTimeTicks,SeriesId,SeriesName,ParentIndexNumber,IndexNumber,ImageTags';

function toDetails(item: any): ItemDetails {
  const people: any[] = Array.isArray(item?.People) ? item.People : [];
  const names = (t: string) =>
    people.filter((x) => x?.Type === t).map((x) => String(x?.Name ?? '')).filter(Boolean);
  const runTicks = Number(item?.RunTimeTicks ?? 0);
  const rating = Number(item?.CommunityRating ?? 0);
  return {
    name: String(item?.Name ?? ''),
    itemType: String(item?.Type ?? ''),
    year: item?.ProductionYear ? String(item.ProductionYear) : '',
    overview: String(item?.Overview ?? ''),
    rating: rating > 0 ? rating : undefined,
    genres: Array.isArray(item?.Genres) ? item.Genres.map(String) : [],
    runtimeMinutes: runTicks > 0 ? Math.round(runTicks / 10_000_000 / 60) : undefined,
    studios: (Array.isArray(item?.Studios) ? item.Studios : [])
      .map((x: any) => String(x?.Name ?? x ?? '')).filter(Boolean),
    directors: names('Director'),
    actors: names('Actor'),
    providerIds: (item?.ProviderIds && typeof item.ProviderIds === 'object')
      ? Object.fromEntries(Object.entries(item.ProviderIds).map(([k, v]) => [k, String(v)]))
      : {},
    seriesName: String(item?.SeriesName ?? ''),
    seasonNumber: numOrNull(item?.ParentIndexNumber),
    episodeNumber: numOrNull(item?.IndexNumber),
  };
}

/** 一次详情请求同时拿富格式字段与海报候选。
 *  路径：有 userId 走 /Users/{userId}/Items/{id}，无 userId（入库事件）走裸
 *  /Items/{id}（2027-01-01 实测 cfqm key 经域名 200）；首选失败再试另一条。
 *  全部失败返回空详情 + 兜底海报，绝不丢通知。
 *  分集优先剧集封面：分集 Primary 多是剧照原图（数 MB），剧集 poster 通常几十 KB。 */
export async function fetchItemDetailsAndPosters(
  serverUrl: string,
  apiKey: string,
  itemId: string,
  userId = '',
  seriesIdHint = '',
  itemType = '',
): Promise<{ details: ItemDetails; imageUrls: string[] }> {
  const own = buildPosterUrl(serverUrl, apiKey, itemId);
  const seriesUrl = (sid: string) => buildPosterUrl(serverUrl, apiKey, sid);
  const dedup = (urls: string[]) => [...new Set(urls.filter(Boolean))];
  const fallback = () => dedup(seriesIdHint ? [seriesUrl(seriesIdHint), own] : [own]);
  if (!serverUrl || !itemId) return { details: {}, imageUrls: [] };
  if (!apiKey) return { details: {}, imageUrls: fallback() };

  const base = serverUrl.replace(/\/$/, '');
  const q = `?api_key=${encodeURIComponent(apiKey)}&Fields=${DETAIL_FIELDS}`;
  const paths = userId
    ? [`/Users/${encodeURIComponent(userId)}/Items/${encodeURIComponent(itemId)}${q}`,
       `/Items/${encodeURIComponent(itemId)}${q}`]
    : [`/Items/${encodeURIComponent(itemId)}${q}`];

  for (const path of paths) {
    try {
      const resp = await fetchWithTimeout(base + path, {
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
      }, 10000);
      if (!resp.ok) {
        console.error('条目详情查询失败 status=', resp.status);
        continue;
      }
      const item: any = await resp.json();
      const seriesId = String(item?.SeriesId ?? seriesIdHint ?? '');
      const isEpisode = itemType === 'Episode' || item?.Type === 'Episode' || !!seriesId;
      const imageUrls = isEpisode && seriesId
        ? dedup([seriesUrl(seriesId), item?.ImageTags?.Primary ? own : ''])
        : item?.ImageTags?.Primary
          ? [own]
          : seriesId
            ? dedup([seriesUrl(seriesId), own])
            : [own];
      return { details: toDetails(item), imageUrls };
    } catch (e) {
      console.error('条目详情查询异常:', String(e).slice(0, 200));
    }
  }
  return { details: {}, imageUrls: fallback() };
}

/** 解析海报候选 URL（兼容旧调用） */
export async function resolvePosterUrls(
  serverUrl: string,
  apiKey: string,
  itemId: string,
  userId = '',
  seriesIdHint = '',
  itemType = '',
): Promise<string[]> {
  return (await fetchItemDetailsAndPosters(serverUrl, apiKey, itemId, userId, seriesIdHint, itemType)).imageUrls;
}
