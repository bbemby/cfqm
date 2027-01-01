/** 事件类型 */
export type EventType =
  | 'media_added'
  | 'playback_start'
  | 'playback_pause'
  | 'playback_stop';

/** Emby webhook 解析后的事件 */
export interface EmbyEvent {
  type: EventType;
  title: string;
  userId: string;
  userName: string;
  deviceId: string;
  deviceName: string;
  client: string;
  itemId: string;
  seriesId: string;
  itemType: string;
  year: string;
  library: string;
  position: string;
  duration: string;
  progress: string;
  seriesName: string;
  seasonNumber: number | null;
  episodeNumber: number | null;
  overview: string;
}

/** 条目详情（webhook 不全的字段，调 FYMS 详情补；取不到全为空，降级发已有字段） */
export interface ItemDetails {
  name?: string;
  itemType?: string;
  year?: string;
  overview?: string;
  rating?: number;
  genres?: string[];
  runtimeMinutes?: number;
  studios?: string[];
  directors?: string[];
  actors?: string[];
  providerIds?: Record<string, string>;
  seriesName?: string;
  seasonNumber?: number | null;
  episodeNumber?: number | null;
}

/** 渲染后的通知 */
export interface RenderedNotification {
  title: string;
  content: string;
  /** Telegram HTML 版正文（标签粗体/blockquote/链接）；缺省时渠道层转义 content */
  htmlContent?: string;
  /** 封面候选 URL（按优先级，逐个试，全部失败降级纯文本） */
  imageUrls: string[];
}

/** 通知规则 */
export interface Rule {
  enabled: boolean;
  titleTemplate: string;
  bodyTemplate: string;
  image: boolean;
  skipEpisodes?: boolean; // 入库事件是否跳过单集（防批量入库刷屏）
}

/** 渠道配置 */
export interface Channel {
  id: string;
  type: 'telegram' | 'bark' | 'webhook';
  name: string;
  enabled: boolean;
  config: Record<string, string>;
  events: EventType[];
}

/** 完整配置（存 KV） */
export interface AppConfig {
  channels: Channel[];
  rules: Record<string, Rule>;
  embyServerUrl: string;
  embyApiKey: string;
  embybossApiUrl: string;
  whitelistTitle: string;
  tgAdminChatId: string;
}

/** 默认规则 */
export const DEFAULT_RULES: Record<string, Rule> = {
  // 模板为默认（未在 KV 自定义）时走 format.ts 富格式；模板仅作管理面板展示/自定义兜底
  media_added: {
    enabled: true,
    titleTemplate: '🎬 新入库电影：{{title}} ({{year}})',
    bodyTemplate: '📅 年份：{{year}}\n🖥️ 服务器：步兵营地',
    image: true,
    skipEpisodes: true,
  },
  playback_start: {
    enabled: true,
    titleTemplate: '▶️ 播放 · {{title}}',
    bodyTemplate: '{{user}}\n📺 设备：{{device}}（{{client}}）\n🖥️ 服务器：步兵营地',
    image: true,
  },
  playback_pause: {
    enabled: true,
    titleTemplate: '⏸️ 暂停 · {{title}}',
    bodyTemplate: '{{user}}\n📺 设备：{{device}}（{{client}}）\n⏱️ 进度：{{progress}}%\n🖥️ 服务器：步兵营地',
    image: true,
  },
  playback_stop: {
    enabled: true,
    titleTemplate: '⏹️ 停止 · {{title}}',
    bodyTemplate: '{{user}}\n📺 设备：{{device}}（{{client}}）\n⏱️ 进度：{{progress}}%\n🖥️ 服务器：步兵营地',
    image: true,
  },
};

