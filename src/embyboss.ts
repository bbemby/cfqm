/** embyboss 联动：查白名单用户 */

const FETCH_TIMEOUT_MS = 3000;

export interface WhitelistResult {
  whitelist: boolean;
  privacy_mode: boolean;
}

export async function checkWhitelist(
  embybossApiUrl: string,
  embybossApiKey: string,
  embyUserId: string
): Promise<WhitelistResult> {
  if (!embybossApiUrl || !embyUserId) {
    console.log('白名单查询跳过');
    return { whitelist: false, privacy_mode: false };
  }
  try {
    const url = new URL(`${embybossApiUrl.replace(/\/$/, '')}/user/whitelist`);
    url.searchParams.set('emby_id', embyUserId);
    // 鉴权走 Authorization 头，密钥不再进 URL（避免落进接收方/代理访问日志）
    // 日志脱敏：emby_id 本身就是用户名，打码
    const logUrl = new URL(url.toString());
    logUrl.searchParams.set('emby_id', maskName(embyUserId));
    console.log('查白名单:', logUrl.toString());
    const resp = await fetch(url.toString(), {
      headers: embybossApiKey ? { Authorization: `Bearer ${embybossApiKey}` } : {},
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    console.log('白名单响应:', resp.status);
    if (!resp.ok) return { whitelist: false, privacy_mode: false };
    const data = await resp.json() as { whitelist?: boolean; privacy_mode?: boolean };
    console.log('白名单结果:', data);
    return {
      whitelist: data.whitelist === true,
      privacy_mode: data.privacy_mode === true,
    };
  } catch (e) {
    console.log('白名单异常:', e);
    return { whitelist: false, privacy_mode: false }; // 容错降级
  }
}

/** 用户名脱敏：保留首字，其余替换为 *；单字用户名整体替换为 *。
 *  按 code point 切分，emoji 开头不会切出半个代理对。 */
function maskName(name: string): string {
  if (!name) return name;
  const chars = Array.from(name);
  if (chars.length === 1) return '*';
  return chars[0] + '*'.repeat(chars.length - 1);
}

/** 结构化显示名：白名单称号 header + （隐私打码后的）用户名 */
export async function getUserDisplay(
  embybossApiUrl: string,
  embybossApiKey: string,
  whitelistTitle: string,
  embyUserId: string,
  originalName: string
): Promise<{ header: string; name: string }> {
  // 日志只写脱敏后的名字：调用方传的 embyUserId 本身就是用户名，原样打日志等于隐私模式失效
  console.log('getUserDisplay:', { embyUserId: maskName(embyUserId), name: maskName(originalName) });
  if (!embybossApiUrl || !embyUserId) return { header: '', name: originalName };
  try {
    const result = await checkWhitelist(embybossApiUrl, embybossApiKey, embyUserId);
    console.log('白名单查询结果:', result);
    if (result.whitelist) {
      const displayName = result.privacy_mode ? maskName(originalName) : originalName;
      console.log('最终显示名用户:', maskName(displayName));
      return { header: `🔱👑【${whitelistTitle}】👑🔱`, name: displayName };
    }
  } catch (e) {
    console.log('getUserDisplay 异常:', e);
  }
  return { header: '', name: originalName };
}

/** 获取显示名：白名单加尊称，并支持隐私模式脱敏 */
export async function getDisplayName(
  embybossApiUrl: string,
  embybossApiKey: string,
  whitelistTitle: string,
  embyUserId: string,
  originalName: string
): Promise<string> {
  const d = await getUserDisplay(embybossApiUrl, embybossApiKey, whitelistTitle, embyUserId, originalName);
  return d.header ? `${d.header}\n用户：${d.name}` : `用户：${d.name}`;
}
