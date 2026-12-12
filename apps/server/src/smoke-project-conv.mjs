/**
 * 项目页会话归属 · 后端验收（2026-12-10 项目页改版：左栏项目分组 + 会话）。
 *
 * 这一版把「项目」页改成了 agent 类工具的通用形态：左栏项目分组，组下面挂会话，
 * 右栏是聊天。要撑住这个界面，后端只需要三件事实：
 *
 *   ① `conversations.projectId` **建会话时就能写**（老入口不传 = NULL，行为不变）；
 *   ② 派活时这个 projectId 会被当成"在这个项目目录里干活"（`withGroupProject` 的兜底），
 *      显式传的（流程实例选的项目）仍然优先；
 *   ③ `POST /api/conversations` 收了不存在的项目要**当场拒**（E1055）——
 *      否则这段会话既列不出来，派活也拿不到目录，成了挂在空处的孤儿。
 *
 * 隔离：临时数据库 / 临时数据目录 / 临时端口 —— 不碰真账。
 * 跑法：node apps/server/src/smoke-project-conv.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const PORT = Number(process.env.SMOKE_PORT ?? 8798);
const BASE = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bandi-projconv-'));
process.env.BANDI_DATA = tmp;
process.env.BANDI_DB = path.join(tmp, 'bandi.db');

let failed = 0;
const check = (label, ok, detail = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${detail ? ' — ' + detail : ''}`);
  if (!ok) failed += 1;
};

// ⚠️ 必须先设 BANDI_DB 再动态 import 读 config 的模块（静态 import 会在第一行就求值）
const { dbPath } = await import('./config.mjs');
const store = await import('./store.mjs');
const { withGroupProject } = await import('./dispatch.mjs');

if (!path.resolve(dbPath).toLowerCase().startsWith(path.resolve(tmp).toLowerCase())) {
  console.log(`✗ 临时库没生效：dbPath=${dbPath} 不在 ${tmp} 下 —— 拒绝继续（避免写进真库）`);
  process.exit(1);
}

/* ---------------------------------------------------------------- 造数据 */
const projRoot = path.join(tmp, 'proj-a');
fs.mkdirSync(projRoot, { recursive: true });
const projA = store.createProject({ name: '甲项目', root: projRoot });
const projB = store.createProject({ name: '乙项目', root: path.join(tmp, 'proj-b') });
const dev = store.createPersona({ name: '员工甲', runtime: 'codex', cwd: projRoot });
// 2026-12-12：不传项目的直聊现在统一兜到内置默认项目
const builtIn = store.listProjects().find((p) => p.builtIn);

console.log('① 建会话时带项目');
const conv = store.createConversation({ title: `和 ${dev.name}`, personaId: dev.id, projectId: projA.id });
check('projectId 落库', store.getConversation(conv.id).projectId === projA.id,
  String(store.getConversation(conv.id).projectId));
check('listConversations（喂 /api/state）带得出来',
  store.listConversations().find((c) => c.id === conv.id)?.projectId === projA.id);

const plain = store.createConversation({ title: '和 无项目', personaId: dev.id });
check('不传 projectId → 兜到内置默认项目（2026-12-12）',
  store.getConversation(plain.id).projectId === builtIn.id,
  String(store.getConversation(plain.id).projectId));

console.log('\n② 派活时"会话默认项目、显式优先"');
const thread = store.getConversation(conv.id);
check('单聊会话派活 → 自动带上会话的项目', withGroupProject(thread, {}).projectId === projA.id);
check('调用方显式传了 → 显式赢', withGroupProject(thread, { projectId: projB.id }).projectId === projB.id);
check('确实没有项目的会话（历史数据）→ 派活不传（兜底语义不变）',
  withGroupProject({ kind: 'direct', projectId: null }, {}).projectId === undefined);
check('团队会话派活按自己的项目（项目就是团队，不再有二次跳转）',
  withGroupProject({ kind: 'group', projectId: 'pj-不存在' }, {}).projectId === 'pj-不存在');

console.log('\n③ 接口：POST /api/conversations 带 projectId');
let portBusy = false;
try { await fetch(BASE + '/api/state', { signal: AbortSignal.timeout(800) }); portBusy = true; } catch { /* 连不上才是对的 */ }
if (portBusy) {
  console.log(`✗ 端口 ${PORT} 上已经有一个班底实例在跑 —— 先关掉再跑（否则测的是别人家的库）`);
  process.exit(1);
}
const logFd = fs.openSync(path.join(tmp, 'server.log'), 'a');
const srv = spawn(process.execPath, [path.join(process.cwd(), 'apps/server/src/server.mjs')], {
  env: { ...process.env, BANDI_HOST: '127.0.0.1', BANDI_DATA: tmp, BANDI_PORT: String(PORT) },
  stdio: ['ignore', logFd, logFd],
});
let up = false;
for (let i = 0; i < 60; i++) {
  try { if ((await fetch(BASE + '/api/state')).ok) { up = true; break; } } catch {}
  await new Promise((r) => setTimeout(r, 250));
}
check('服务端起来了', up);

const newConv = async (body) => {
  const r = await fetch(`${BASE}/api/conversations`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};

if (up) {
  let r = await newConv({ personaId: dev.id, title: '和 员工甲', projectId: projA.id });
  check('带项目 → 201 且回带 projectId',
    r.status === 201 && r.body.conversation?.projectId === projA.id,
    `${r.status} ${JSON.stringify(r.body.conversation?.projectId)}`);

  r = await newConv({ personaId: dev.id, title: '和 员工甲' });
  check('不带项目 → 201，兜到默认项目',
    r.status === 201 && r.body.conversation?.projectId === builtIn.id,
    `${r.status} ${r.body.conversation?.projectId}`);

  r = await newConv({ personaId: dev.id, projectId: 'pj-不存在' });
  check('项目不存在 → 400 + E1055', r.status === 400 && r.body.code === 'E1055', `${r.status} ${r.body.code}`);

  r = await newConv({ personaId: 'p-不存在', projectId: projA.id });
  check('员工不存在仍先报 E1003（老闸不后退）', r.status === 400 && r.body.code === 'E1003', `${r.status} ${r.body.code}`);
}

srv.kill();
try { fs.closeSync(logFd); } catch {}
console.log(`\n结论：${failed ? `有 ${failed} 项没通过` : '全通过'}`);
process.exit(failed ? 1 : 0);
