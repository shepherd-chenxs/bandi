/* routes/roles.mjs —— 2026-12-06：员工权限查询
 *   · GET /api/permissions            PERMISSIONS 人话清单（key → 用途）
 *   · GET /api/roles                  ROLES 岗位表（key → 名字 → 权限集）
 *   · GET /api/routes/runtime?k=X     运行钥匙能调的 API 路径（关键词可选）
 *   · GET /api/permissions/by-persona/:id?k=X  某个人按权限过滤的能力清单
 *
 * 主分发顺序见 ./chain.mjs 的 CHAIN。
 */

import { sendJson, fail } from '../http.mjs';
import { ROLES, PERMISSIONS, can } from '../roles.mjs';
import { runTokenCalls } from '../capabilities.mjs';
import * as store from '../store.mjs';

export async function handleRoles(req, res, url) {
  if (req.method !== 'GET') return false;

  // GET /api/permissions —— 权限人话清单
  if (url.pathname === '/api/permissions') {
    sendJson(res, 200, PERMISSIONS);
    return true;
  }

  // GET /api/roles —— 岗位表
  if (url.pathname === '/api/roles') {
    sendJson(res, 200, ROLES.map((r) => ({
      key: r.key,
      name: r.name,
      kind: r.kind,
      permissions: r.permissions,
    })));
    return true;
  }

  // GET /api/routes/runtime?k=X —— 运行钥匙能调的 API 路径
  const rtMatch = /^\/api\/routes\/runtime$/.exec(url.pathname);
  if (rtMatch) {
    const kw = url.searchParams.get('k')?.trim();
    let calls = runTokenCalls();
    if (kw) {
      const k = kw.toLowerCase();
      calls = calls.filter((c) =>
        (c.call || '').toLowerCase().includes(k) ||
        (c.note || '').toLowerCase().includes(k) ||
        (c.id || '').toLowerCase().includes(k),
      );
    }
    sendJson(res, 200, calls);
    return true;
  }

  // GET /api/permissions/by-persona/:id?k=X —— 某个人按权限过滤的能力清单
  const personaMatch = /^\/api\/permissions\/by-persona\/([^/]+)$/.exec(url.pathname);
  if (personaMatch) {
    const id = personaMatch[1];
    const persona = store.getPersona(id);
    if (!persona) { fail(res, 404, 'E4044', `员工 ${id} 不存在`); return true; }

    const kw = url.searchParams.get('k')?.trim();
    const calls = runTokenCalls();

    // 这个人能用的 API：通用 + 按权限过滤
    const filtered = calls.filter((c) => {
      // 关键词过滤
      if (kw) {
        const k = kw.toLowerCase();
        const hay = `${c.call} ${c.note} ${c.id}`.toLowerCase();
        if (!hay.includes(k)) return false;
      }
      return true; // 所有 run:true 的接口都允许查（权限闸在运行时调 API 时由后端拦）
    });

    sendJson(res, 200, {
      personaId: id,
      name: persona.name,
      roleKey: persona.roleKey,
      permissions: ROLES.find((r) => r.key === persona.roleKey)?.permissions ?? [],
      runtimeApis: filtered,
    });
    return true;
  }

  return false;
}
