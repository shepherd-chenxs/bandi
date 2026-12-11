/* externals-sso.mjs —— 外部件单点登录（2026-12-11，第一例：词元驿站）。
 *
 * 用户口径："bandi 打开词元驿站还要再登录一次，不太舒服；想要打开就直接进去。"
 *
 * 它的登录口径（读它的源码确认过）：
 *   POST /api/management/session  { key }
 *   → 200 + Set-Cookie: <随机名>=<随机会话 id>; Path=/api/management; HttpOnly; SameSite=Strict
 *
 * 做法：班底服务端用它的 `managementKey` 向 `/api/management/session` 换一个会话
 * （**密钥不出服务端**），然后由班底的 **HTTP 302 响应**把会话 cookie 种下去并跳到它的控制台。
 *
 * 为什么必须走 HTTP 响应、不能由前端 document.cookie 写（2026-12-11 实报：
 * "插件点进去还是会显示登录页面"）：
 *   · 它登录成功时种的是 **HttpOnly** cookie；浏览器**不允许**脚本用同名 cookie 覆盖它。
 *     用户手动登录过一次之后，前端再写就会被静默忽略 —— 控制台带着旧会话去请求，仍然回登录页。
 *   · HTTP 响应不受这条限制：同一个 host（只是端口不同）上的 Set-Cookie 可以替换已有的
 *     HttpOnly cookie。于是改成"班底 302 → 浏览器按响应种 cookie → 跳 18063"，一次到位。
 *
 * 边界（与「只认命令与端口」那条一致）：只读它的 settings.json 一个字段，不写；
 * 会话 id 只在这一次响应里出现，不落库、不落日志。
 */

/** 支持单点登录的外部件（目前只有词元驿站；哪天别的有了，在这里加） */
export const SSO_FAMILIES = new Set(['tokenstation']);

const SESSION_PATH = '/api/management/session';

/**
 * 向它换一个管理会话。返回 `{name, value, path}`；失败抛错（调用方转成人话）。
 * 超时写死 4 秒：这是个本地回环请求，慢成这样只会是它卡住了。
 */
export async function mintSessionCookie({ port, key, timeoutMs = 4000 }) {
  let res;
  try {
    res = await fetch(`http://127.0.0.1:${port}${SESSION_PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    const name = String(e?.name ?? '');
    if (name === 'TimeoutError' || name === 'AbortError') throw new Error(`它 ${Math.round(timeoutMs / 1000)} 秒内没应答`);
    throw new Error(`连不上它：${String(e?.message ?? e)}`);
  }
  if (!res.ok) {
    if (res.status === 401) throw new Error('管理令牌不对（它可能刚换了令牌）');
    throw new Error(`它的登录接口回了 ${res.status}`);
  }

  // Node 的 fetch 把 Set-Cookie 合并在一个头里；这里只有一条会话 cookie
  const raw = res.headers.get('set-cookie') ?? '';
  const first = raw.split(';')[0] ?? '';
  const eq = first.indexOf('=');
  if (!first || eq <= 0) throw new Error('它没有返回登录会话');
  const name = first.slice(0, eq).trim();
  const value = first.slice(eq + 1).trim();
  if (!/^[A-Za-z0-9_.-]+$/.test(name) || !value) throw new Error('它返回的会话 cookie 不对');
  const path = /;\s*path=([^;]+)/i.exec(raw)?.[1]?.trim() || '/api/management';
  // 原样转发整个 Set-Cookie：Max-Age / HttpOnly / SameSite 都由它决定，我们不重造
  if (/[\r\n]/.test(raw)) throw new Error('它返回的会话 cookie 不对');
  return { name, value, path, header: raw };
}
