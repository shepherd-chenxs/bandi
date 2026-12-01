/* routes/update.mjs —— **班底自身的检查更新 / 一键升级**（2026-12-01）。
 *
 * 三条都是本机"升级这台机器上的班底"的入口，语义跟本机软件商店那组
 * （/api/install/tasks）同类：登录用户全权（route-policy 里 auth: 'session'）。
 *
 * 本体在 ../update.mjs —— 这里只做"方法 + 路径 → 调谁"的分发，不写业务。
 * 主分发顺序见 ./chain.mjs 的 CHAIN。
 */

import { sendJson, fail } from '../http.mjs';
import * as update from '../update.mjs';

export async function handleUpdate(req, res, url) {
  /*
   * 查最新版（只读，不碰本机任何文件）。
   * 前端每 30 分钟来一次；`?force=1` 是「去查一次」按钮用（绕过 10 分钟缓存）。
   * 查不到**照实报**：不能把"网络不通"说成"已是最新"——那是两件事，
   * 用户接下来要做的动作也完全不同。
   */
  if (req.method === 'GET' && url.pathname === '/api/update/check') {
    try {
      const info = await update.checkLatest({ force: url.searchParams.get('force') === '1' });
      return sendJson(res, 200, { ok: true, ...info });
    } catch (err) {
      return fail(res, 502, 'E1098', `查不到最新版本：${err?.message ?? err}`);
    }
  }

  /* 就地进度（前端 1 秒轮询一次，按钮文案跟着走） */
  if (req.method === 'GET' && url.pathname === '/api/update/status') {
    return sendJson(res, 200, { ok: true, ...update.updateStatus() });
  }

  /*
   * 开始升级：检查 → 下载 → 校验 → 静默跑安装器。响应是**当前状态**，
   * 不是"装完了"——下载在后台跑，前端靠 /status 跟；安装器接手之后这个进程会被关掉。
   */
  if (req.method === 'POST' && url.pathname === '/api/update/apply') {
    try {
      return sendJson(res, 202, { ok: true, ...(await update.startUpdate()) });
    } catch (err) {
      return fail(res, 502, 'E1097', `升级没能开始：${err?.message ?? err}`);
    }
  }

  return false;
}
