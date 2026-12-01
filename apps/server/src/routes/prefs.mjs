/* routes/prefs.mjs —— 平台偏好（2026-10-24）。
 *
 * 两项，都是"雇主的 / 这台机器的"偏好，不属于某个员工或某个功能页：
 *
 *   · 回复风格（2026-10-24）—— 派活时全员注入对应技能（见 dispatch.stylePrefBlock）。
 *   · 国内镜像优先（2026-12-01）—— 所有出网下载的排序：外部件（装 / 更新 / 查版本）
 *     与班底自身更新都跟随它。开关本体在「设置 › 偏好设置 › 网络」，插件页那颗旧开关
 *     2026-12-01 晚撤掉（两处状态会打架，且找不到）。
 *
 *   GET /api/prefs          { replyStyle, mirrorFirst, styles: [{id, label}] }
 *   PUT /api/prefs          body { replyStyle? , mirrorFirst? } → 存进 config.json
 */

import { sendJson, fail, readBody } from '../http.mjs';
import { REPLY_STYLES, replyStyle, writeReplyStyle, writeMirrorFirst } from '../config.mjs';
/* 读走 bookMirrorFirst 而不是 config.mirrorFirst：前者带**旧值继承** ——
   白天那版开关存在外部件账本里，界面上必须显示用户真正在用的那个值，
   否则老用户升级后会看到"开关是关的、可下载居然走镜像"。迁移只发生一次。 */
import { bookMirrorFirst } from '../externals-book.mjs';

export async function handlePrefs(req, res, url) {
  if (url.pathname !== '/api/prefs') return false;

  if (req.method === 'GET') {
    return sendJson(res, 200, {
      replyStyle: replyStyle(),
      mirrorFirst: bookMirrorFirst(),
      styles: REPLY_STYLES.map(({ id, label }) => ({ id, label })),
    });
  }

  if (req.method === 'PUT') {
    const body = await readBody(req);
    const out = {};
    let touched = 0;

    /* 只处理 body 里真带了的键：一次 PUT 改一项，另一项原样不动
       （早先这接口只认 replyStyle 且缺了就 400，现在两个字段并存要按存在性分派）。 */
    if (body && Object.prototype.hasOwnProperty.call(body, 'replyStyle')) {
      const id = String(body.replyStyle ?? '').trim();
      if (!REPLY_STYLES.some((x) => x.id === id)) {
        return fail(res, 400, 'E1060', `回复风格只能是：${REPLY_STYLES.map((x) => `「${x.label}」`).join(' / ')}`);
      }
      out.replyStyle = writeReplyStyle(id);
      touched += 1;
    }

    if (body && Object.prototype.hasOwnProperty.call(body, 'mirrorFirst')) {
      out.mirrorFirst = writeMirrorFirst(body.mirrorFirst === true);
      touched += 1;
    }

    if (!touched) return fail(res, 400, 'E1060', '要改什么？可选：replyStyle、mirrorFirst');
    return sendJson(res, 200, { ok: true, ...out });
  }

  return false;
}
