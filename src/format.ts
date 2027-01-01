/** 通知格式：橘映频道同款（播放/入库富格式）。
 *  字段缺失整行省略；简介按 Telegram caption 1024 上限截断留余量。
 *  同时产出纯文本版（Bark/Webhook/HTML 解析失败降级）与 HTML 版（Telegram，
 *  标签粗体 + 简介 blockquote + TMDb/IMDb 链接）。 */

import { EmbyEvent, ItemDetails, RenderedNotification } from './types';

const SERVER_NAME = '步兵营地';
/** caption 上限 1024，标题+正文 HTML 总长控制在 980 内留余量 */
const HTML_BUDGET = 980;

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** 北京时间 YYYY-MM-DD HH:mm:ss */
export function beijingTime(d = new Date()): string {
  const parts = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hour12: false,
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}:${get('second')}`;
}

interface Line { plain: string; html: string }

/** 标签行：👤 <b>用户：</b>xxx */
function labelLine(emoji: string, label: string, value: string): Line {
  return {
    plain: `${emoji} ${label}${value}`,
    html: `${emoji} <b>${escapeHtml(label)}</b>${escapeHtml(value)}`,
  };
}

function cleanOverview(raw?: string): string {
  const s = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!s || s === '暂无简介。' || s === '暂无简介') return '';
  return s;
}

function truncate(s: string, max: number): string {
  const chars = Array.from(s);
  if (chars.length <= max) return s;
  return chars.slice(0, Math.max(0, max - 3)).join('') + '...';
}

/** 组装：lines + 可选简介引用块 + 可选尾行（链接/时间），按预算截简介 */
function assemble(
  title: string,
  lines: Line[],
  overview: string,
  overviewPrefix: string,
  tail: Line[],
  maxOverview: number,
): { content: string; htmlContent: string } {
  const build = (ov: string) => {
    const plainParts = lines.map((l) => l.plain);
    const htmlParts = lines.map((l) => l.html);
    if (ov) {
      plainParts.push(`${overviewPrefix}${ov}`);
      htmlParts.push(`<blockquote>${escapeHtml(overviewPrefix + ov)}</blockquote>`);
    }
    for (const t of tail) { plainParts.push(t.plain); htmlParts.push(t.html); }
    return { content: plainParts.join('\n'), htmlContent: htmlParts.join('\n') };
  };
  let ov = truncate(overview, maxOverview);
  let out = build(ov);
  // 标题在渠道层以 <b>title</b> 拼上，这里把标题长度算进预算
  while (ov && out.htmlContent.length + title.length + 10 > HTML_BUDGET) {
    const next = Math.floor(Array.from(ov).length * 0.8);
    if (next < 20) { ov = ''; break; }
    ov = truncate(overview, next);
    out = build(ov);
  }
  return out;
}

/** 展示标题：分集用「剧名 S01E29」，其余用条目名 */
function displayTitle(event: EmbyEvent, d: ItemDetails): string {
  const type = d.itemType || event.itemType;
  if (type === 'Episode') {
    const series = d.seriesName || event.seriesName;
    const s = d.seasonNumber ?? event.seasonNumber;
    const e = d.episodeNumber ?? event.episodeNumber;
    if (series && s != null && e != null) {
      return `${series} S${String(s).padStart(2, '0')}E${String(e).padStart(2, '0')}`;
    }
    if (series) return series;
  }
  return d.name || event.title;
}

export interface UserDisplay { header: string; name: string }

/** 番号链接：零额外请求、构造即准。
 *  全部走 JavDB 搜索（javdb.com/search?q=<番号>&f=all）：JavBus 不收录
 *  MDON 等厂牌、直达链接会 404（2027-01-01 用户实测），搜索链接不挑厂牌。
 *  提取不到/拿不准就不加，黄果短剧、正剧等无番号标题不会拼错链。
 *  只拼链接，不抓取对方站点。 */
export function codeLink(rawName: string): { label: string; url: string } | null {
  const name = String(rawName ?? '').toUpperCase();
  const search = (code: string) => ({
    label: 'JavDB',
    url: `https://javdb.com/search?q=${encodeURIComponent(code)}&f=all`,
  });
  // FC2-PPV-1234567 / FC2-1234567
  const fc2 = name.match(/(?<![A-Z0-9])FC2(?:-PPV)?-(\d{5,8})(?!\d)/);
  if (fc2) return search(`FC2-PPV-${fc2[1]}`);
  // 无码日期码：010123_001（一本道）/ 010123-001（加勒比），分隔符原样保留
  const date = name.match(/(?<![0-9])(\d{6}[-_]\d{2,4})(?!\d)/);
  if (date) return search(date[1]);
  // 标准番号：JUQ-591 / MDON-0064 / 259LUXU-0761 / 230ORECO-237 / T28-123 / HEYZO-1234
  // 后缀 -C/-UC 等标记不属于番号，正则只取到数字段为止自然截断
  const std = name.match(/(?<![A-Z0-9])((?:\d{1,3}[A-Z]{1,6}|[A-Z]\d{1,3}|[A-Z]{2,6})-\d{2,5})(?!\d)/);
  if (std) return search(std[1]);
  return null;
}

function codeLinkLine(rawName: string): Line | null {
  const link = codeLink(rawName);
  if (!link) return null;
  return {
    plain: `🔗 ${link.label}: ${link.url}`,
    html: `🔗 <a href="${escapeHtml(link.url)}">${link.label}</a>`,
  };
}

export function buildRichNotification(
  event: EmbyEvent,
  details: ItemDetails,
  user: UserDisplay,
  imageUrls: string[],
): RenderedNotification {
  const name = displayTitle(event, details);
  const overview = cleanOverview(details.overview || event.overview);
  const time = beijingTime();

  if (event.type === 'media_added') {
    const type = details.itemType || event.itemType;
    const kind = type === 'Series' ? '剧集' : type === 'Episode' ? '分集' : type === 'Season' ? '季' : '电影';
    const year = details.year || event.year;
    const title = `🎬 新入库${kind}：${name}${year ? ` (${year})` : ''}`;
    const lines: Line[] = [];
    if (year) lines.push(labelLine('📅', '年份：', year));
    if (details.rating && details.rating > 0) {
      lines.push(labelLine('⭐', '评分：', `${details.rating.toFixed(1)}/10`));
    }
    const peopleNames = new Set([...(details.actors ?? []), ...(details.directors ?? [])]);
    const genres = (details.genres ?? [])
      .map((g) => g.trim())
      // AV 库 Genres 混有厂牌码（JUQ/LTX/4K）、发行/片商/系列前缀与演员名，滤掉只留真类型
      .filter((g) => g && g.length <= 16 && !/^(发行|片商|系列)[:：]/.test(g)
        && !/^[A-Za-z]{2,}-?\d*$/.test(g) && !peopleNames.has(g))
      .slice(0, 4);
    if (genres.length) lines.push(labelLine('🎭', '类型：', genres.join(' / ')));
    if (details.runtimeMinutes && details.runtimeMinutes > 0) {
      lines.push(labelLine('⏱️', '时长：', `${details.runtimeMinutes}分钟`));
    }
    const studios = (details.studios ?? []).filter(Boolean).slice(0, 3);
    if (studios.length) lines.push(labelLine('🏭', '制作：', studios.join(' / ')));
    const directors = (details.directors ?? []).filter(Boolean).slice(0, 3);
    if (directors.length) lines.push(labelLine('🎬', '导演：', directors.join(' / ')));
    const actors = (details.actors ?? []).filter(Boolean);
    if (actors.length) {
      const extra = actors.length > 3 ? ` +${actors.length - 3}` : '';
      lines.push(labelLine('🌟', '演员：', actors.slice(0, 3).join(' / ') + extra));
    }
    lines.push(labelLine('🖥️', '服务器：', SERVER_NAME));
    if (overview) lines.push({ plain: '📖 简介：', html: '📖 <b>简介：</b>' });

    const tail: Line[] = [];
    const links: { label: string; url: string }[] = [];
    const jav = codeLink(`${details.name || event.title} ${details.seriesName || event.seriesName || ''}`);
    if (jav) links.push(jav);
    const pid = details.providerIds ?? {};
    const tmdb = pid.Tmdb || pid.TMDb || pid.tmdb;
    const imdb = pid.Imdb || pid.IMDb || pid.imdb;
    if (tmdb) links.push({ label: 'TMDb', url: `https://www.themoviedb.org/${type === 'Series' || type === 'Episode' || type === 'Season' ? 'tv' : 'movie'}/${encodeURIComponent(tmdb)}` });
    if (imdb) links.push({ label: 'IMDb', url: `https://www.imdb.com/title/${encodeURIComponent(imdb)}` });
    if (links.length) {
      tail.push({
        plain: `🔗 ${links.map((l) => `${l.label}: ${l.url}`).join(' | ')}`,
        html: `🔗 ${links.map((l) => `<a href="${escapeHtml(l.url)}">${l.label}</a>`).join(' | ')}`,
      });
    }
    tail.push({
      plain: `🕐 ${time}`,
      html: `<blockquote>🕐 ${escapeHtml(time)}</blockquote>`,
    });
    const { content, htmlContent } = assemble(title, lines, overview, '', tail, 300);
    return { title, content, htmlContent, imageUrls };
  }

  // 播放类：start / pause / stop
  const verb = event.type === 'playback_pause' ? '⏸️ 暂停' : event.type === 'playback_stop' ? '⏹️ 停止' : '▶️ 播放';
  const title = `${verb} · ${name}`;
  const lines: Line[] = [];
  if (user.header) lines.push({ plain: user.header, html: escapeHtml(user.header) });
  if (user.name) lines.push(labelLine('👤', '用户：', user.name));
  const device = event.deviceName && event.client && !event.deviceName.includes(event.client)
    ? `${event.deviceName}（${event.client}）`
    : event.deviceName || event.client;
  if (device) lines.push(labelLine('📺', '设备：', device));
  const pct = Number(event.progress);
  if (event.progress && !isNaN(pct) && pct > 0) {
    lines.push(labelLine('⏱️', '进度：', `${pct.toFixed(1)}%`));
  }
  lines.push(labelLine('🖥️', '服务器：', SERVER_NAME));
  lines.push({ plain: `🕐 ${time}`, html: `🕐 ${escapeHtml(time)}` });
  const javLine = codeLinkLine(`${details.name || event.title} ${details.seriesName || event.seriesName || ''}`);
  const { content, htmlContent } = assemble(title, lines, overview, '📖 ', javLine ? [javLine] : [], 220);
  return { title, content, htmlContent, imageUrls };
}
