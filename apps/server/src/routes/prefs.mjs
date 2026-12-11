/* routes/prefs.mjs —— 平台偏好。
 *
 *   · 国内镜像优先（2026-12-01）—— 所有出网下载的排序：外部件（装 / 更新 / 查版本）
 *     与班底自身更新都跟随它。开关本体在「设置 › 偏好设置 › 网络」，插件页那颗旧开关
 *     2026-12-01 晚撤掉（两处状态会打架，且找不到）。
 *   · 回复模式（2026-12-11 实验）—— bandi = 每轮注入契约与任务合同；native = 不注入，
 *     只看运行时原生怎么答。开关在「设置 › 偏好设置 › 回复」，下一轮派活生效、不用重启。
 *   · 回复风格曾经也归这里（2026-10-24），**2026-12-05 撤掉**：不再让用户选，
 *     全体数字员工固定「言简意赅」（config.replyStyle 恒返回 'concise'），
 *     读写接口一并下线。
 *
 *   GET /api/prefs          { mirrorFirst, replyMode, replyModePinned }
 *   PUT /api/prefs          body { mirrorFirst } 和/或 { replyMode } → 存进 config.json
 */

import { sendJson, fail, readBody } from '../http.mjs';
import { writeMirrorFirst, replyMode, replyModePinned, writeReplyMode } from '../config.mjs';
/* 读走 bookMirrorFirst 而不是 config.mirrorFirst：前者带**旧值继承** ——
   白天那版开关存在外部件账本里，界面上必须显示用户真正在用的那个值，
   否则老用户升级后会看到"开关是关的、可下载居然走镜像"。迁移只发生一次。 */
import { bookMirrorFirst } from '../externals-book.mjs';

export async function handlePrefs(req, res, url) {
  if (url.pathname !== '/api/prefs') return false;

  if (req.method === 'GET') {
    return sendJson(res, 200, {
      mirrorFirst: bookMirrorFirst(),
      replyMode: replyMode(),
      replyModePinned: replyModePinned(),
    });
  }

  if (req.method === 'PUT') {
    const body = await readBody(req);
    const hasMirror = !!body && Object.prototype.hasOwnProperty.call(body, 'mirrorFirst');
    const hasMode = !!body && Object.prototype.hasOwnProperty.call(body, 'replyMode');
    if (!hasMirror && !hasMode) {
      return fail(res, 400, 'E1060', '要改什么？可选：mirrorFirst / replyMode');
    }
    const out = { ok: true };
    if (hasMirror) out.mirrorFirst = writeMirrorFirst(body.mirrorFirst === true);
    if (hasMode) {
      try {
        out.replyMode = writeReplyMode(body.replyMode);
      } catch (e) {
        return fail(res, 400, 'E1060', e?.message ?? String(e));
      }
    }
    return sendJson(res, 200, out);
  }

  return false;
}
