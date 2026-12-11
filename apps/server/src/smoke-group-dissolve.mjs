/**
 * 删项目 → 团队只读 · 后端验收（2026-12-11 Phase 3：群并入项目）。
 *
 * 用户口径：「群和项目其实是一个概念」。删项目 = 团队结束，但**记录不抹**
 * （跟仓库里其它破坏性操作同一条原则：解散 ≠ 删档）：
 *   · 团队会话**不物理删**，只打 `conversations.dissolvedAt` 变只读 ——
 *     消息照旧留在消息列表里（用户 2026-10-20 定的）；
 *   · `projects` 与 `project_members` 行被删：团队名单没了，「没 @ 就找协调人」这条规则失效；
 *   · 团队会话保留 `projectId` 作为历史归集键 ——「删除并清空聊天记录」还按它整批清；
 *   · `purgeTeamHistory` 只接受**已解散**的团队，且有一段还在跑就拒绝；
 *   · 前端兜底：发消息接口对已解散的会话回 409 + E2049（否则表现成"点了没反应"）。
 *
 * 隔离：临时数据库 / 临时数据目录 / 临时端口 —— 不碰真账。
 * 跑法：node apps/server/src/smoke-group-dissolve.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const PORT = Number(process.env.SMOKE_PORT ?? 8796);
const BASE = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bandi-dissolve-'));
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

if (!path.resolve(dbPath).toLowerCase().startsWith(path.resolve(tmp).toLowerCase())) {
  console.log(`✗ 临时库没生效：dbPath=${dbPath} 不在 ${tmp} 下 —— 拒绝继续（避免写进真库）`);
  process.exit(1);
}
console.log(`（隔离自检：dbPath=${dbPath}）`);

const openDb = async () => {
  const { DatabaseSync } = await import('node:sqlite');
  return new DatabaseSync(process.env.BANDI_DB, { readOnly: true });
};
const countOf = (db, sql, ...args) => db.prepare(sql).get(...args).c;

const mkTeam = (name, dev, mate) =>
  store.createProjectWithTeam({
    name,
    root: path.join(tmp, name),
    coordinatorPersonaId: dev.id,
    memberIds: [mate.id],
  });

/* ---------------------------------------------------------------- 造数据 */
const projRoot = path.join(tmp, 'proj');
fs.mkdirSync(projRoot, { recursive: true });
const dev = store.createPersona({ name: '协调人甲', runtime: 'codex', cwd: projRoot });
const dev2 = store.createPersona({ name: '成员乙', runtime: 'codex', cwd: projRoot });

const made = mkTeam('待解散项目', dev, dev2);
const pid = made.project.id;
const seg1 = made.conversation.id;
store.addMessage({ conversationId: seg1, role: 'user', text: '第一段：说句话' });
const run1 = store.createRun({ conversationId: seg1, runtime: 'codex', personaId: dev.id });
store.finishRun(run1.id, { status: 'done', exitCode: 0 });

const seg2 = store.createTeamConversation(pid).id;
store.addMessage({ conversationId: seg2, role: 'user', text: '第二段：也说一句' });

// 一段**本来就「不显示」**的：删除项目不该把它翻出来。
// ⚠️ 不能调 store.hideConversation：那是**整个团队一起隐**（2026-10-20 的口径），会把 seg1/seg2 也隐掉。
// 这里直接改库造"单段隐藏"的历史状态（老数据里可能就有），验的是删除项目时不要顺手清 hiddenAt。
const seg3 = store.createTeamConversation(pid).id;
store.addMessage({ conversationId: seg3, role: 'user', text: '这段收起来了' });
{
  const { DatabaseSync: W } = await import('node:sqlite');
  const w = new W(process.env.BANDI_DB);
  w.prepare('UPDATE conversations SET hiddenAt = ? WHERE id = ?').run(new Date().toISOString(), seg3);
  w.close();
}

/* --------------------------------------------------- ① 删除前：三段的可见性 */
console.log('① 删除前：两段可见、一段隐藏');
let list = store.listConversations().filter((c) => c.projectId === pid);
check('可见的是 2 段（seg3 被「不显示」）', list.length === 2 && list.every((c) => c.id !== seg3), String(list.map((c) => c.id).join(',')));
check('删除前没有 dissolvedAt', list.every((c) => !c.dissolvedAt));

/* --------------------------------------------------- ② 删项目 */
console.log('\n② 删项目：项目与成员行消失，团队会话打 dissolvedAt（不物理删）');
store.deleteProject(pid);
list = store.listConversations().filter((c) => c.projectId === pid);
check('**两段照旧在列表里**（解散 ≠ 收走）', list.length === 2 && list.some((c) => c.id === seg1) && list.some((c) => c.id === seg2), String(list.map((c) => c.id).join(',')));
check('每段都带 dissolvedAt（前端据此画只读）', list.every((c) => !!c.dissolvedAt));
check('dissolvedAt 是同一个时间点', new Set(list.map((c) => c.dissolvedAt)).size === 1);

const db = await openDb();
check('项目行没了（projects）', countOf(db, 'SELECT COUNT(*) c FROM projects WHERE id = ?', pid) === 0);
check('成员名单没了（project_members）', countOf(db, 'SELECT COUNT(*) c FROM project_members WHERE projectId = ?', pid) === 0);
check('三段会话都还在（团队会话不物理删，保留 projectId 作归集键）',
  countOf(db, 'SELECT COUNT(*) c FROM conversations WHERE projectId = ? AND kind = ?', pid, 'group') === 3);
check('每段都打了 dissolvedAt（含隐藏的那段）',
  countOf(db, 'SELECT COUNT(*) c FROM conversations WHERE projectId = ? AND dissolvedAt IS NOT NULL', pid) === 3);
check('协调人随项目行一起没（projects 没了，不存在悬空协调人）',
  countOf(db, 'SELECT COUNT(*) c FROM projects WHERE coordinatorPersonaId = ?', dev.id) === 0);

console.log('\n③ 记录一条没少、隐藏的那段保持隐藏');
check('三段的消息都在', countOf(db, 'SELECT COUNT(*) c FROM messages WHERE conversationId IN (?,?,?)', seg1, seg2, seg3) === 3);
check('运行记录还在', countOf(db, 'SELECT COUNT(*) c FROM runs WHERE id = ?', run1.id) === 1);
check('seg3 仍然 hiddenAt 非空（不因为删除被翻出来）',
  !!db.prepare('SELECT hiddenAt FROM conversations WHERE id = ?').get(seg3)?.hiddenAt);
check('seg1/seg2 的 hiddenAt 仍是空', !db.prepare('SELECT hiddenAt FROM conversations WHERE id = ?').get(seg1)?.hiddenAt);
db.close();

console.log('\n④ 团队列表只列"还在"的团队；历史会话仍按项目 id 归集');
check('listProjectTeams 里没有它', !store.listProjectTeams().some((x) => x.id === pid));
check('getProjectTeam 返回 null（项目没了 = 团队没了）', store.getProjectTeam(pid) === null);
check('listProjectSessions 仍能读回三段（只读历史）', store.listProjectSessions(pid).length === 3,
  String(store.listProjectSessions(pid).length));

/* --------------------------------------------------- ④b 清档：整批清掉 */
console.log('\n④b 已解散的团队「删除并清空聊天记录」：所有段 + 消息一起没');
// 另造一个已解散的项目做靶子（上面的 pid 马上要在接口段当对照组）
const target = mkTeam('清档靶项目', dev, dev2);
const pid2 = target.project.id;
const tSeg = target.conversation.id;
store.addMessage({ conversationId: tSeg, role: 'user', text: '要被清掉的话' });
store.deleteProject(pid2);
const rWipe = store.purgeTeamHistory(pid2);
check('清档 → ok，changes = 段数（1）', rWipe.ok === true && rWipe.changes === 1, JSON.stringify(rWipe));
const db2 = await openDb();
check('靶项目：会话清零', countOf(db2, 'SELECT COUNT(*) c FROM conversations WHERE projectId = ?', pid2) === 0);
check('靶项目：消息清零', countOf(db2, 'SELECT COUNT(*) c FROM messages WHERE conversationId = ?', tSeg) === 0);
check('对照组（只删项目未清档的 pid）没被误伤',
  countOf(db2, 'SELECT COUNT(*) c FROM conversations WHERE projectId = ?', pid) === 3);
db2.close();

// 还在跑 / 还没解散 → 拒绝
const live = mkTeam('活着的项目', dev, dev2);
const pid3 = live.project.id;
const livePurge = store.purgeTeamHistory(pid3);
check('还没解散就清档 → 拒绝 why=not-dissolved', livePurge.ok === false && livePurge.why === 'not-dissolved', JSON.stringify(livePurge));

const seg4 = live.conversation.id;
store.addMessage({ conversationId: seg4, role: 'user', text: '这段一直在跑' });
const liveRun = store.createRun({ conversationId: seg4, runtime: 'codex', personaId: dev.id });
store.deleteProject(pid3);
const busyPurge = store.purgeTeamHistory(pid3);
check('已解散但还有一段在跑 → 拒绝 why=running，并带上 runId',
  busyPurge.ok === false && busyPurge.why === 'running' && busyPurge.runId === liveRun.id, JSON.stringify(busyPurge));
store.finishRun(liveRun.id, { status: 'stopped', exitCode: 1 });
const afterPurge = store.purgeTeamHistory(pid3);
check('跑完之后再清 → ok', afterPurge.ok === true, JSON.stringify(afterPurge));

/* --------------------------------------------------- ⑤ 接口：发消息被拒 */
console.log('\n⑤ 接口：给已解散的团队会话发消息 → 409 + E2049；团队详情 404');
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

if (up) {
  const r = await fetch(`${BASE}/api/conversations/${encodeURIComponent(seg1)}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: '解散之后还能说话吗' }),
  });
  const b = await r.json().catch(() => ({}));
  check('发消息 → 409', r.status === 409, String(r.status));
  check('错误码 E2049 + 中文说清"只能查看聊天记录"',
    b.code === 'E2049' && /解散/.test(String(b.error ?? '')) && /只能查看/.test(String(b.error ?? '')),
    `${b.code} ${b.error}`);

  const conv = await fetch(`${BASE}/api/conversations/${encodeURIComponent(seg1)}`);
  const cb = await conv.json().catch(() => ({}));
  check('会话详情仍可读（记录在，只是只读）', conv.status === 200 && !!cb.conversation?.dissolvedAt,
    `${conv.status} ${cb.conversation?.dissolvedAt}`);

  const team = await fetch(`${BASE}/api/projects/${encodeURIComponent(pid)}/team`);
  const tb = await team.json().catch(() => ({}));
  check('团队详情 → 404 + E2011（项目/团队已经没了）', team.status === 404 && tb.code === 'E2011',
    `${team.status} ${tb.code}`);
}

srv.kill();
try { fs.closeSync(logFd); } catch {}
console.log(`\n结论：${failed ? `有 ${failed} 项没通过` : '全通过'}`);
process.exit(failed ? 1 : 0);
