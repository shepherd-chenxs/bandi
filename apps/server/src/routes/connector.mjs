/* routes/connector.mjs —— 2026-10-22 由 server.mjs 按域拆出，handler 逻辑原样搬运。
 * 主分发顺序（先匹配先赢）见 ./chain.mjs 的 CHAIN。 */

import { sendJson, fail, readBody } from '../http.mjs';
import * as runtimes from '../runtimes.mjs';
import * as connectors from '../connectors.mjs';
import * as catalog from '../catalog.mjs';

/**
 * 装/改完顺手实探一次，把工具名记进账本（2026-11-22）。
 *
 * 卡片第三行要「简述接过来的能力」，不探就只有启动命令 —— 用户看不出它能干什么。
 * fire-and-forget：探不到就当没探（前端退回 note / 命令摘要），**不许挡保存**，
 * 也不给它加超时兜底 —— probe 自己 20s 会放弃。
 */
function rememberTools(id) {
  try {
    if (connectors.get(id)?.transport !== 'stdio') return;
    connectors
      .probe(id)
      .then((r) => {
        if (r.ok) connectors.setTools(id, r.tools);
      })
      .catch(() => {});
  } catch {
    /* 记不上不影响保存 */
  }
}

export async function handleConnector(req, res, url) {
  const one = /^\/api\/connectors\/([^/]+)$/.exec(url.pathname);
  const probeOne = /^\/api\/connectors\/([^/]+)\/probe$/.exec(url.pathname);

  if (req.method === 'GET' && url.pathname === '/api/connectors/catalog') {
    const installed = new Set(connectors.list().map((e) => e.id));
    return sendJson(res, 200, {
      error: catalog.catalogError(),
      catalog: catalog.listCatalog().map((c) => ({
        ...c,
        installed: installed.has(c.id),
        // 清单里点名要的凭据，环境里有没有 —— 界面据此提示，别让人装完才发现跑不起来
        requires: c.requires.map((key) => ({ key, present: process.env[key] !== undefined })),
      })),
    });
  }

  if (req.method === 'POST' && url.pathname === '/api/connectors') {
    const body = await readBody(req);

    // ① 从推荐清单装：清单条目就是一份模板
    if (body.from) {
      const c = catalog.getCatalog(String(body.from));
      if (!c) return fail(res, 404, 'E2019', '推荐清单里没有这一条');
      const r = connectors.saveEntry(c.id, {
        label: c.label,
        source: c.source,
        transport: c.transport,
        command: c.command,
        args: c.args,
        cwd: c.cwd,
        url: c.url,
        env: c.env,
        check: c.check ?? null,
        note: c.note,
        enabled: true,
      });
      if (r.error) return fail(res, 400, 'E1040', r.error, r);
      rememberTools(c.id);
      return sendJson(res, 201, { ...r, needs: c.requires, note: c.note });
    }

    // ② 手工装 / 改一条
    const id = String(body.id ?? '').trim();
    const r = connectors.saveEntry(id, body);
    if (r.error) return fail(res, 400, 'E1041', r.error, r);
    rememberTools(id);
    return sendJson(res, 201, r);
  }

  if (req.method === 'POST' && probeOne) {
    const id = decodeURIComponent(probeOne[1]);
    const r = await connectors.probe(id);
    if (r.ok) connectors.setTools(id, r.tools); // 探到了就记下来，卡片下次就能说明能力
    return sendJson(res, 200, r);
  }

  if ((req.method === 'PUT' || req.method === 'PATCH') && one) {
    const id = decodeURIComponent(one[1]);
    if (!connectors.get(id)) return fail(res, 404, 'E2020', '没有这条连接器');
    const body = await readBody(req);
    const r = connectors.saveEntry(id, body);
    if (r.error) return fail(res, 400, 'E1042', r.error, r);
    /* 停用就别再把它拉起来实探了 —— 卡上开关一点就走到这里，探针会把刚关掉的进程又启一遍 */
    if (connectors.get(id)?.enabled) rememberTools(id);
    return sendJson(res, 200, r);
  }

  if (req.method === 'DELETE' && one) {
    // 内置连接器（远程连接 SSH）不可卸载 —— 路由层也拦一道，绕过界面直接 DELETE 一样没门
    const r = connectors.removeEntry(decodeURIComponent(one[1]));
    if (r.error) return fail(res, 403, 'E2060', r.message ?? '内置连接器不能卸载');
    return sendJson(res, 200, { ...r });
  }

  return false;
}
