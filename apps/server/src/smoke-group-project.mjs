/**
 * 项目团队 · 后端验收（2026-12-11 Phase 3：群并入项目）。
 *
 * 用户口径：「群和项目其实是一个概念，群只是项目成员集体会话的一个体现」。
 * 所以这里**没有「群」这个实体**了：
 *   · 成员 = `project_members`（实时真源，不再有会话级快照）；
 *   · 协调人（原「群助手」）= `projects.coordinatorPersonaId`；
 *   · 团队会话 = `kind='group'` 且带 `projectId` 的会话（一次任务一段）。
 *
 * 验的几条：
 *   · `createProjectWithTeam()` 一个事务落项目 + 成员 + 协调人 + 第一段团队会话，三样都回；
 *   · `getProjectTeam()` 的成员/协调人对得上；项目不存在 → null（接口给 404 + E2011）；
 *   · `addProjectMembers` / `removeProjectMember` 改名单；协调人不能被移出（400 + E1015）；
 *   · `POST /api/projects/:id/sessions` 复用**一个字都没发**的空会话（连点不该一串空壳）；
 *   · 派活解析：团队会话自带项目 → 自动带上；调用方显式传了 → 显式赢；
 *   · `/api/state` 里的团队列表是 `teams`（原 `groups` 已退场）。
 *
 * 隔离：临时数据库 / 临时数据目录 / 临时端口 —— 不碰真账。
 * 跑法：node apps/server/src/smoke-group-project.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const PORT = Number(process.env.SMOKE_PORT ?? 8797);
const BASE = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bandi-projectteam-'));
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
console.log(`（隔离自检：dbPath=${dbPath}）`);

/* ---------------------------------------------------------------- 造数据 */
const projRoot = path.join(tmp, 'proj');
fs.mkdirSync(projRoot, { recursive: true });
const dev = store.createPersona({ name: '协调人甲', runtime: 'codex', cwd: projRoot });
const dev2 = store.createPersona({ name: '成员乙', runtime: 'codex', cwd: projRoot });
const dev3 = store.createPersona({ name: '成员丙', runtime: 'codex', cwd: projRoot });

const made = store.createProjectWithTeam({
  name: '甲项目',
  root: projRoot,
  coordinatorPersonaId: dev.id,
  memberIds: [dev2.id],
});
const pid = made.project.id;
const conv1 = made.conversation;

/* --------------------------------------------------- ① 建团队：三样一起落库 */
console.log('① 建项目 = 建团队：项目 / 成员 / 协调人 / 第一段团队会话');
check('createProjectWithTeam 回了 project / team / conversation 三样',
  !!made.project && !!made.team && !!made.conversation);
check('团队 id 就是项目 id（没有第二套 id）', made.team.id === pid && made.team.projectId === pid);
check('协调人落在 projects.coordinatorPersonaId', store.getProject(pid).coordinatorPersonaId === dev.id);
check('成员名单含协调人 + 拉进来的人（2 人）',
  made.team.members.length === 2 && [dev.id, dev2.id].every((id) => made.team.members.some((m) => m.personaId === id)),
  made.team.members.map((m) => m.name).join(','));
check('第一段团队会话：kind=group 且带 projectId',
  conv1.kind === 'group' && conv1.projectId === pid, `${conv1.kind}/${conv1.projectId}`);
check('会话上读得到协调人（现读项目，不是会话快照）',
  store.getConversation(conv1.id).coordinatorPersonaId === dev.id,
  String(store.getConversation(conv1.id).coordinatorPersonaId));
check('listProjectTeams 列出它，memberCount = 2',
  store.listProjectTeams().find((x) => x.id === pid)?.memberCount === 2,
  String(store.listProjectTeams().find((x) => x.id === pid)?.memberCount));

/* --------------------------------------------------- ② 名单：加人 / 踢人 */
console.log('\n② 名单：加人、踢人（协调人不在此列，见接口段）');
store.addProjectMembers(pid, [dev3.id]);
check('加人后 3 人', store.listProjectMembers(pid).length === 3, String(store.listProjectMembers(pid).length));
store.removeProjectMember(pid, dev3.id);
check('踢人后回到 2 人', store.listProjectMembers(pid).length === 2, String(store.listProjectMembers(pid).length));
check('踢掉的人真的不在名单里', !store.isProjectMember(pid, dev3.id));
check('原先的成员没被误伤', store.isProjectMember(pid, dev2.id));

/* --------------------------------------------------- ③ 派活解析 */
console.log('\n③ 派活时"团队会话自带项目、显式优先"');
check('团队会话派活 → 自动带上项目', withGroupProject(conv1, {}).projectId === pid);
check('调用方显式传了 → 显式赢',
  withGroupProject(conv1, { projectId: 'pj-另一个' }).projectId === 'pj-另一个');
check('没挂项目的会话不受影响（判 projectId）',
  withGroupProject({ kind: 'direct', projectId: null }, {}).projectId === undefined);

/* --------------------------------------------------- ④ HTTP 接口 */
console.log('\n④ 接口：团队详情、开新会话、加人踢人、错误码');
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

const call = async (method, p, body) => {
  const r = await fetch(BASE + p, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};

if (up) {
  let r = await call('GET', `/api/projects/${encodeURIComponent(pid)}/team`);
  check('GET team → 200 且成员/协调人对得上',
    r.status === 200 && r.body.team?.assistantPersonaId === dev.id &&
      r.body.team.members.some((m) => m.personaId === dev2.id),
    `${r.status} ${JSON.stringify((r.body.team?.members ?? []).map((m) => m.personaId))}`);

  r = await call('GET', `/api/projects/${encodeURIComponent('pj-不存在')}/team`);
  check('项目不存在 → 404 + E2011', r.status === 404 && r.body.code === 'E2011', `${r.status} ${r.body.code}`);

  // 连点「发起会话」：空会话要被复用，不该一串空壳（2026-12-10 用户实报）
  const s1 = await call('POST', `/api/projects/${encodeURIComponent(pid)}/sessions`, {});
  check('开新会话 → 201 且回带 conversation + conversations',
    s1.status === 201 && !!s1.body.conversation?.id && Array.isArray(s1.body.conversations),
    `${s1.status}`);
  const s2 = await call('POST', `/api/projects/${encodeURIComponent(pid)}/sessions`, {});
  check('再点一次 → 复用同一个空会话（不多出一个空壳）',
    s2.status === 201 && s2.body.conversation?.id === s1.body.conversation?.id,
    `${s1.body.conversation?.id} / ${s2.body.conversation?.id}`);

  r = await call('POST', `/api/projects/${encodeURIComponent(pid)}/members`, { personaIds: [dev3.id] });
  check('加人 → 200 且 added 里有他', r.status === 200 && (r.body.added ?? []).includes(dev3.id),
    `${r.status} ${JSON.stringify(r.body.added)}`);
  check('加完团队名单 3 人', (r.body.team?.members ?? []).length === 3, String((r.body.team?.members ?? []).length));
  r = await call('POST', `/api/projects/${encodeURIComponent(pid)}/members`, { personaIds: [dev3.id] });
  check('重复加同一个人 → skipped 里，不报错', r.status === 200 && (r.body.skipped ?? []).includes(dev3.id),
    JSON.stringify(r.body.skipped));

  r = await call('DELETE', `/api/projects/${encodeURIComponent(pid)}/members/${encodeURIComponent(dev3.id)}`);
  check('踢人 → 200 且 removed 是他', r.status === 200 && r.body.removed === dev3.id, `${r.status} ${r.body.removed}`);
  check('踢完团队名单回到 2 人', (r.body.team?.members ?? []).length === 2, String((r.body.team?.members ?? []).length));

  r = await call('DELETE', `/api/projects/${encodeURIComponent(pid)}/members/${encodeURIComponent(dev.id)}`);
  check('移出协调人 → 400 + E1015', r.status === 400 && r.body.code === 'E1015', `${r.status} ${r.body.code}`);
  check('协调人还在名单里（拦得住就是没动）', store.isProjectMember(pid, dev.id));

  // 换协调人：必须先是项目成员
  r = await call('PUT', `/api/projects/${encodeURIComponent(pid)}`, { coordinatorPersonaId: dev3.id });
  check('换协调人成非成员 → 400 + E1013', r.status === 400 && r.body.code === 'E1013', `${r.status} ${r.body.code}`);
  r = await call('PUT', `/api/projects/${encodeURIComponent(pid)}`, { coordinatorPersonaId: dev2.id });
  check('换成成员 → 200 且团队协调人跟着换',
    r.status === 200 && r.body.team?.coordinatorPersonaId === dev2.id,
    `${r.status} ${r.body.team?.coordinatorPersonaId}`);
  check('会话上再读协调人 → 也跟着换（现读项目）',
    store.getConversation(conv1.id).coordinatorPersonaId === dev2.id);

  // 一个全新项目走接口建：项目 + 团队 + 第一段会话一起回来
  const created = await call('POST', '/api/projects', {
    name: '乙项目', root: path.join(tmp, 'proj-b'),
    coordinatorPersonaId: dev.id, memberPersonaIds: [dev2.id],
  });
  check('POST /api/projects → 201 回 project/team/conversation',
    created.status === 201 && !!created.body.project?.id && !!created.body.team?.id &&
      !!created.body.conversation?.id,
    `${created.status}`);
  check('新项目的团队协调人 / 成员对得上',
    created.body.team?.assistantPersonaId === dev.id && (created.body.team?.members ?? []).length === 2,
    JSON.stringify({ c: created.body.team?.assistantPersonaId, n: (created.body.team?.members ?? []).length }));

  const state = await call('GET', '/api/state');
  check('/api/state 的团队列表叫 teams（groups 已退场）',
    Array.isArray(state.body.teams) && !('groups' in state.body),
    `teams=${(state.body.teams ?? []).length} groups=${'groups' in state.body}`);
  check('新建的团队在 teams 里', (state.body.teams ?? []).some((t) => t.id === pid));
}

srv.kill();
try { fs.closeSync(logFd); } catch {}
console.log(`\n结论：${failed ? `有 ${failed} 项没通过` : '全通过'}`);
process.exit(failed ? 1 : 0);
