/*
 * routes/users.mjs —— 账号与安全。
 *
 * 账号（2026-11-07 起）只是「中枢账号在本机的影子」：**登录入口只有 `POST /hub/login`**
 * （routes/hub.mjs 转给中枢），本文件不再管认证 —— 剩下的是影子账号的维护与"我是谁"：
 *
 *   POST   /api/logout       → 退出（**免令牌**，凭据就是那张会话票本身）
 *   GET    /api/me           → 我是谁（只有 `user` 一种答案；带 `via` 的是"没有登录态"的机主）
 *   POST   /api/me/password  → 改中枢账号的密码（转发中枢 /v1/auth/password，2026-11-10）
 *   GET    /api/users        → 账号列表（**不含任何凭据字段**；2026-11-21 起全量只对机主开放，
 *                               其他登录会话只看到自己一行、hubAccounts 恒空）
 *   POST   /api/users        → 建影子账号（预占名字，等中枢账号首次登录时绑定）
 *   PATCH  /api/users/:id    → 改名 / 改昵称 / 启用禁用
 *   DELETE /api/users/:id    → 删账号
 *   GET    /api/security/*   → 会话列表 / 审计日志（只认会话里的身份）
 *
 * **两条不能松的口径**：
 *   1. 会话票**绝不进日志、不回显**；列表接口不出现任何凭据字段。
 *   2. 内置账号（第一个账号）不可删、不可禁用 —— hub 绑定（hub_links）都指向它，
 *      那是"把自己关在门外"的同义词。
 *
 * 本文件用掉的错误码（E38xx 段）：
 *   E3801 用户名不能为空 / 超过 20 字      （400）
 *   E3802 用户名已被占用                   （409）
 *   E3807 账号不存在                       （404）
 *   E3808 内置账号不可禁用 / 不可删        （403）
 *   E3810 还没登录                         （401）
 *   E3812 账号接口不支持这个方法           （405）
 *   E3813 昵称最多 20 个字                 （400）
 *   E3814 密码不能为空 / 新密码至少 8 位   （400）
 *   E3815 这台机器还没在中枢上登录过       （400）
 *   E3816 改密码转发失败                   （502）
 */

import { sendJson, fail, readBody } from '../http.mjs';
import * as auth from '../auth.mjs';
import * as store from '../store.mjs';
import * as csrf from '../security/csrf.mjs';
import * as shellLogout from '../security/shell-logout.mjs';
import { dataDir } from '../config.mjs';
import { readHubConfig, hubBaseUrl } from '../hub/config.mjs';
import { changePassword, HubError } from '../hub/client.mjs';

const NAME_MAX = 20;
/** 昵称长度上限（与账号名同一档：20 个字，超了界面上也放不下） */
const NICK_MAX = 20;

/** 内置账号 = 第一个账号（判据只在这里和 store 里各一处） */
const isBuiltin = (u) => !!u?.builtin;

export class UserError extends Error {
  constructor(status, code, message, extra = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

/* ------------------------------------------------------------------ 校验 */

function checkName(raw) {
  const name = String(raw ?? '').trim();
  if (!name) throw new UserError(400, 'E3801', '用户名不能为空');
  if ([...name].length > NAME_MAX) throw new UserError(400, 'E3801', `用户名最多 ${NAME_MAX} 个字`);
  return name;
}

function meOf(who) {
  const u = store.getUser(who.userId);
  if (!u) return null;
  // hub = 这个本机名条绑着的**中枢账号**（登录用的手机号）——「我的」页身份卡用它；
  // 本机名条的名字随每次登录与中枢对齐（routes/hub.mjs），所以 name 一般就等于 hub。
  // nickname（2026-11-08）= 显示用昵称，没设是 null —— **全端显示名**（2026-11-09 起
  // 通讯录 / 聊天署名 / 派活选人都先看它，不再只限「我的」页），没设退回账号名；
  // 与账号名分开存：改昵称不改署名（理由见 store/users.mjs 的 nickname 列注释）。
  const link = store.listHubLinks().find((l) => l.userId === u.id);
  return { kind: 'user', user: { id: u.id, name: u.name, nickname: u.nickname ?? null, hub: link?.login ?? null } };
}

/* ------------------------------------------------------------------ 主体 */

export async function handleUsers(req, res, url) {
  const method = req.method;
  const p = url.pathname;
  const touched =
    p === '/api/logout' ||
    p === '/api/me' ||
    p === '/api/me/password' ||
    p.startsWith('/api/users') ||
    p.startsWith('/api/security');
  if (!touched) return false;

  try {
    /* ------------------------------------------------ 退出（免令牌） */
    if (method === 'POST' && p === '/api/logout') {
      const sid = auth.sessionTokenOf(req);
      if (sid) store.deleteSession(sid);
      /*
       * **本机退出要留个记号**（2026-11-29）：桌面壳启动时读 `local_secret` 自动进门
       * （`/shell/enter`），不落这个标记的话，关窗再开又签一张 180 天的票 —— 用户实报的
       * 「点了退出登录，再点应用还是直接进去了」。只认**本机直连**：手机、局域网里别的
       * 浏览器退出，不该把主机这个人踢回登录页（它们不是"这台机器上的人"）。
       */
      if (auth.isDirectLocalRequest(req)) shellLogout.mark(dataDir);
      /*
       * **两张票一起清**：除了登录会话票，还要让浏览器丢掉访问令牌 Cookie ——
       * 否则一个填过令牌的浏览器永远被"令牌优先"放进面板，退出登录退了个寂寞。
       * 脚本用头带令牌，不受 Cookie 影响。
       */
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'Set-Cookie': [auth.clearedSessionCookie(), auth.clearedTokenCookie()],
      });
      res.end(JSON.stringify({ ok: true }));
      return true;
    }

    /* ------------------------------------------------ 安全（会话 / 审计） */
    /*
     * 安全口子认"人"的身份（kind:user）—— 2026-11-20 operator 下线后，登录会话、本机钥匙
     * （X-Bandi-Token）、回环免登录都合成成机主本人，权限一致。空库时（还没任何账号）本机
     * 钥匙的 userId 为 null，下面 store.getUser 拿不到 → 401；有了机主就放行。
     * 唯一例外：revoke-others 要"保留当前这张票"，在 handler 里额外验会话票有效性。
     *   GET  /api/security/sessions               → 我的活动会话（设备/IP/最近活跃）
     *   POST /api/security/sessions/revoke-others → 踢掉我其它设备（保留当前这张票，需有效会话票）
     *   GET  /api/security/audit                  → 审计日志（kind/limit 游标翻页）
     *   GET  /api/security/audit/export           → 审计日志全量导出
     *   POST /api/security/audit/clear            → 彻底清空（主表+归档一起删，不留痕迹；2026-11-10 定）
     */
    if (p.startsWith('/api/security')) {
      const who = req.bandiAuth;
      if (who?.kind !== 'user') throw new UserError(401, 'E3810', '还没登录');
      const me = store.getUser(who.userId);
      if (!me) throw new UserError(401, 'E3810', '这个账号已经不在了，请重新登录');

      if (method === 'GET' && p === '/api/security/sessions') {
        return sendJson(res, 200, { sessions: store.listSessionsOf(me.id) }), true;
      }

      if (method === 'POST' && p === '/api/security/sessions/revoke-others') {
        const sid = auth.sessionTokenOf(req);
        const hit = sid ? store.userBySession(sid) : null; // 顺手验一遍：票还有效才配"保留自己"
        if (!hit) throw new UserError(401, 'E3810', '会话已过期，请重新登录');
        const kicked = store.deleteOtherSessions(me.id, hit.tokenHash);
        return sendJson(res, 200, { ok: true, kicked }), true;
      }

      if (method === 'GET' && p === '/api/security/audit') {
        const events = store.list({
          kind: url.searchParams.get('kind') ?? '',
          actorId: url.searchParams.get('actorId') ?? '',
          before: url.searchParams.get('before') ?? '',
          limit: Number(url.searchParams.get('limit') ?? 50),
        });
        return sendJson(res, 200, { events }), true;
      }

      /*
       * 导出：同一套类型筛选，全量返回（上限 5000 行）。
       * 回 JSON 而不是 CSV —— 前端自己拼 CSV 再下载，服务端不管编码 / 换行 / BOM 这些浏览器侧的事。
       */
      if (method === 'GET' && p === '/api/security/audit/export') {
        const events = store.listForExport({ kind: url.searchParams.get('kind') ?? '' });
        return sendJson(res, 200, { events }), true;
      }

      /*
       * 清空（2026-11-10 改）：**真清空、不留备份** —— 主表和归档表一起删，不留 audit.clear 痕迹。
       * 旧做法（先归档再删 + 留痕）被用户否掉：确认过之后就要真的清除，不要能恢复的"备份"。
       */
      if (method === 'POST' && p === '/api/security/audit/clear') {
        const { events, archived } = store.clearAll();
        return sendJson(res, 200, { ok: true, cleared: events, archived }), true;
      }

      throw new UserError(405, 'E3812', '安全接口不支持这个方法');
    }

    /* ------------------------------------------------ 我是谁 */
    if (method === 'GET' && p === '/api/me') {
      const who = req.bandiAuth;
      /*
       * `via` 只在**不是登录态**时带上（2026-11-01 实报："点退出登录没反应"）：
       *   · `loopback`  = 回环免登录信任（单机形态）；
       *   · `local-key` = 本机钥匙（数据目录 token）代表机主；
       * 两种都**没有登录态可退** —— 清了 Cookie 重载还是同一个机主，前端据此不摆
       * 退出按钮。真正的会话（含 `session-loopback` / `hub`）不带 via。
       */
      if (who?.kind === 'user') {
        const me = meOf(who);
        const synthesized = who.via === 'loopback' || who.via === 'local-key';
        if (synthesized) {
          return sendJson(res, 200, me ? { ...me, via: who.via } : { kind: 'user', via: who.via }), true;
        }
        // 会话有效但账号被删了：当成没登录（前端会回登录页）
        if (!me) throw new UserError(401, 'E3810', '这个账号已经不在了，请重新登录');
        return sendJson(res, 200, me), true;
      }
      /*
       * 到这儿只剩运行钥匙（一轮活的临时凭证）：它没有"我是谁"可言。
       */
      throw new UserError(401, 'E3810', '还没登录');
    }

    /* ------------------------------------------------ 改中枢密码（2026-11-10） */
    /*
     * `POST /api/me/password`：要求**有一个真实账号**（运行钥匙没有账号，过不来）。
     * 2026-11-20 起本机钥匙也算"机主本人"，所以它也能改密码 —— 这与它本来就能
     * 用 `local_secret` 换一张机主会话是同一种信任，不是新开的能力。
     * 验参 → 读 hub.json 拿设备凭据 → 转发中枢 `/v1/auth/password`（真验证在中枢：
     * 主机不存密码，这里也只过手明文一次，不落日志）。会话/票据不吊销 ——
     * 已登录的设备不受影响，下次登录用新密码。
     */
    if (method === 'POST' && p === '/api/me/password') {
      const who = req.bandiAuth;
      if (who?.kind !== 'user') throw new UserError(401, 'E3810', '还没登录');
      const body = await readBody(req);
      const oldPassword = String(body?.oldPassword ?? '');
      const newPassword = String(body?.newPassword ?? '');
      if (!oldPassword) throw new UserError(400, 'E3814', '请填写当前密码');
      if (newPassword.length < 8) throw new UserError(400, 'E3814', '新密码至少 8 位');
      if (newPassword.length > 128) throw new UserError(400, 'E3814', '新密码最多 128 位');
      const cfg = readHubConfig(dataDir);
      if (!cfg?.deviceId || !cfg?.deviceToken) {
        throw new UserError(400, 'E3815', '这台机器还没在中枢上登录过，改不了密码');
      }
      try {
        await changePassword(hubBaseUrl(dataDir), {
          deviceId: cfg.deviceId,
          deviceToken: cfg.deviceToken,
          oldPassword,
          newPassword,
        });
      } catch (e) {
        if (e instanceof HubError) {
          // E71xx = 网络层没到中枢（连不上/超时/不是 JSON），是服务侧的问题给 502；
          // 其余（H1004 旧密码错、H3001 新密码不合规…）是用户能改的，原样带话给 400。
          const status = String(e.code ?? '').startsWith('E71') ? 502 : 400;
          throw new UserError(status, e.code ?? 'E3816', e.message);
        }
        throw new UserError(502, 'E3816', `改密码没成功：${e?.message ?? e}`);
      }
      return sendJson(res, 200, { ok: true }), true;
    }

    /* ------------------------------------------------ 账号 CRUD（登录即全权） */

    if (method === 'GET' && p === '/api/users') {
      /*
       * **名册只对机主开放**（2026-11-21 用户拍板：「中枢是将军令，每个人登录都是独立的
       * 操作平台。看到别的成员，这个不合理」）。回环 / 本地钥匙的操作员 = 机主 = 第一个
       * 用户，能看到全量名册与 `hubAccounts`（CLI `bandi user list` 走的正是这条路）；
       * 其他登录会话（影子账号）只看到自己一行，hubAccounts 恒空 —— 别人的手机号、
       * 谁什么时候进过门，都不是同事该知道的事。
       * `hubAccounts`（2026-11-07）：这台机器认下的**中枢账号**名单 —— 「认证在中枢、
       * 授权在本机」里"授权"那一半的可视形态：有行 = 票验过后能进门。
       * userName 带出来是给「中枢账号绑着哪个影子账号」看的（一机一用户是常态，
       * 但预占影子账号时会出现多行绑同一个人的情况，页面上要能对上号）。
       */
      const actor = auth.actorUser(req);
      const isOwner = !!actor && actor.id === store.firstUser()?.id;
      if (!isOwner) {
        return sendJson(res, 200, {
          users: actor ? [store.userBrief(actor.id)] : [],
          hasUsers: store.hasUsers(),
          hubAccounts: [],
        }), true;
      }
      const hubAccounts = store
        .listHubLinks()
        .map((l) => ({
          accountId: l.accountId,
          login: l.login ?? null,
          userId: l.userId,
          userName: store.getUser(l.userId)?.name ?? null,
          createdAt: l.createdAt ?? null,
          lastEnterAt: l.lastEnterAt ?? null,
        }));
      return sendJson(res, 200, { users: store.listUsers(), hasUsers: store.hasUsers(), hubAccounts }), true;
    }

    if (method === 'POST' && p === '/api/users') {
      /*
       * 建影子账号：预占一个名字（多台设备/多个中枢账号要提前排好绑定时用）。
       * 真正"进人"靠中枢账号首次登录时的自动绑定（routes/hub.mjs → firstUser ?? createUser）。
       */
      const body = await readBody(req);
      const name = checkName(body?.name);
      if (store.nameTaken(name)) throw new UserError(409, 'E3802', `用户名「${name}」已经有人用了`);
      const user = store.createUser({ name });
      return sendJson(res, 201, { user, first: !!user.builtin }), true;
    }

    const one = /^\/api\/users\/([^/]+)$/.exec(p);
    if (!one) return fail(res, 404, 'E2036', '没有这个账号接口'), true;
    const id = decodeURIComponent(one[1]);
    const cur = store.getUser(id);
    if (!cur) throw new UserError(404, 'E3807', '没有这个账号');

    if (method === 'PATCH') {
      const body = await readBody(req);
      let out = cur;

      if (body?.name !== undefined) {
        const name = checkName(body.name);
        if (store.nameTaken(name, id)) throw new UserError(409, 'E3802', `用户名「${name}」已经有人用了`);
        out = store.renameUser(id, name) ?? out;
      }
      /*
       * 昵称（2026-11-08）：只改展示名，「我的」页身份卡用；与账号名（署名）分开。
       * 空白 = 清除（存 null，界面退回手机号）；不查重 —— 昵称重名是允许的。
       */
      if (body?.nickname !== undefined) {
        const nick = String(body.nickname ?? '').replace(/\s+/g, ' ').trim();
        if ([...nick].length > NICK_MAX) throw new UserError(400, 'E3813', `昵称最多 ${NICK_MAX} 个字`);
        out = store.setNickname(id, nick) ?? out;
      }
      if (body?.disabled !== undefined) {
        const want = !!body.disabled;
        if (isBuiltin(cur) && want) throw new UserError(403, 'E3808', '内置账号不能被禁用');
        out = store.setDisabled(id, want) ?? out;
      }
      return sendJson(res, 200, { user: out }), true;
    }

    if (method === 'DELETE') {
      if (isBuiltin(cur)) throw new UserError(403, 'E3808', '内置账号不能删除');
      store.deleteUser(id);
      return sendJson(res, 200, { ok: true, id }), true;
    }

    return fail(res, 405, 'E3812', `账号接口不支持 ${method}`), true;
  } catch (err) {
    if (err instanceof UserError) return fail(res, err.status, err.code, err.message, err.extra), true;
    throw err; // 其余交给 server.mjs 顶层 catch（E5004 那一层）
  }
}
