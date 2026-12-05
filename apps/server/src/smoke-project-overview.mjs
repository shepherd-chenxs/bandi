/**
 * 验收：**项目主页的聚合**（2026-12-04，「B 关系显形」批 1）。
 *
 * 验的是这次改动定的形状：
 *   · `GET /api/projects/:id/overview` 一次给全：任务统计 + 流程实例 + 群 + 定时任务（**只给统计，不带明细**，2026-12-05）；
 *   · **数字口径与看板同源**：`overview.tasks.total` 与 `/tasks` 的 total 一致，
 *     `overview.runs.total` 与 `/tasks` 的 `flow_count` 一致（不是另算一套）；
 *   · 定时任务只收**挂在本项目**的（`config.projectId`），未关联的不出现在任何项目页；
 *   · `GET /api/workflows/runs?projectId=&status=` 是实例总览的口子，
 *     带 projectId 只剩这一项，不带就是原来那 100 条同口径。
 *
 * 隔离：临时数据库 + 临时数据目录 + 临时端口 —— 不碰真账。
 * 跑法：node apps/server/src/smoke-project-overview.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const PORT = Number(process.env.SMOKE_PORT ?? 8797);
const BASE = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bandi-overview-'));
process.env.BANDI_DATA = tmp;
process.env.BANDI_DB = path.join(tmp, 'bandi.db');

// ⚠️ 必须在设好 BANDI_DATA / BANDI_DB 之后再 import —— config 在模块加载时读环境变量
const { repoRoot, dbPath } = await import('./config.mjs');
const store = await import('./store.mjs');
const workflows = await import('./workflows.mjs');
const { createProjectTask } = await import('./project-tasks.mjs');

if (!path.resolve(dbPath).toLowerCase().startsWith(path.resolve(tmp).toLowerCase())) {
  console.log(`✗ 临时库没生效：dbPath=${dbPath} 不在 ${tmp} 下 —— 拒绝继续（避免写进真库）`);
  process.exit(1);
}

let failed = 0;
let total = 0;
const check = (label, ok, detail = '') => {
  total += 1;
  console.log(`  ${ok ? '✓' : '✗'} ${label}${detail ? ' — ' + detail : ''}`);
  if (!ok) failed += 1;
};

/* ---------------------------------------------------------------- 造数据 */
const rootA = path.join(tmp, 'proj-a');
const rootB = path.join(tmp, 'proj-b');
fs.mkdirSync(rootA, { recursive: true });
fs.mkdirSync(rootB, { recursive: true });
const projA = store.createProject({ name: '项目甲', root: rootA });
const projB = store.createProject({ name: '项目乙', root: rootB });
const pA = store.getProject(projA.id);
const pB = store.getProject(projB.id);

const worker = store.createPersona({ name: '甲项目的经办人', runtime: 'codex', cwd: rootA, instructions: '' });

// 模板：第一步不点名 → 到站即「已阻塞」，不会真叫起 agent
const TPL = 't-overview-flow';
store.upsertWorkflowTemplate({
  id: TPL,
  name: '概览用流程',
  start: 'n1',
  nodes: [
    { id: 'n1', name: '需求', approve: 'n2', reject: 'end' },
    { id: 'n2', name: '实现', personaId: worker.id, approve: 'end', reject: 'end' },
  ],
});
workflows.publishTemplate(TPL, true);

// 甲：一张流程卡（带一条实例）+ 一张手工卡
const flowCard = createProjectTask(pA, { title: '甲：流程执行的活', flowTemplateId: TPL, startNow: true });
const manualCard = createProjectTask(pA, { title: '甲：手工建的活', status: 'todo' });
// 乙：一张手工卡（用来证明"不串项目"）
createProjectTask(pB, { title: '乙：别人的活', status: 'todo' });

// 甲：一个群（一项目一群）。
// ⚠️ createGroup 返回的是**第一段会话**（前端拿到它直接进群聊），群的 id 在 `groupId` 上 ——
// 拿 conv.id 去 updateGroup 会一条也更新不到（这个坑本节自己踩过一次）
const groupConv = store.createGroup({ title: '甲项目群', assistantPersonaId: worker.id, memberIds: [worker.id] });
const groupId = groupConv.groupId;
store.updateGroup(groupId, { projectId: pA.id });

// 定时任务：一个挂甲、一个挂乙、一个**不挂项目**
store.createSchedule({
  name: '甲：每天巡检', action: 'team-task', everyMinutes: 1440,
  config: { projectId: pA.id, title: '巡检一下', personaId: worker.id },
});
store.createSchedule({
  name: '乙：每天巡检', action: 'team-task', everyMinutes: 1440,
  config: { projectId: pB.id, title: '巡检一下', personaId: worker.id },
});
store.createSchedule({
  name: '全局：备份', action: 'backup-db', everyMinutes: 1440, config: {},
});

/* ------------------------------------------------------------ 起服务 */
const logFd = fs.openSync(path.join(tmp, 'server.log'), 'a');
const child = spawn(process.execPath, [path.join(repoRoot, 'apps', 'server', 'src', 'server.mjs')], {
  cwd: repoRoot,
  env: { ...process.env, BANDI_HOST: '127.0.0.1', BANDI_PORT: String(PORT), BANDI_DB: process.env.BANDI_DB },
  windowsHide: true,
  stdio: ['ignore', logFd, logFd],
});
fs.closeSync(logFd);

const getJson = async (p) => {
  const r = await fetch(BASE + p);
  let body = null;
  try { body = await r.json(); } catch { /* 空响应 */ }
  return { status: r.status, body };
};

try {
  let up = false;
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(BASE + '/api/ping')).ok) { up = true; break; } } catch { /* 还没起 */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  check('服务端起来了', up);

  console.log('\n① 概览：一次请求给全');
  const ov = await getJson(`/api/projects/${pA.id}/overview`);
  check('GET /overview 200', ov.status === 200, String(ov.status));
  check('项目对得上', ov.body?.project?.id === pA.id, String(ov.body?.project?.id));
  check('有任务分区', Array.isArray(ov.body?.tasks?.columns), typeof ov.body?.tasks?.columns);
  check('列只带 key/label/count（不带 cards）',
    (ov.body?.tasks?.columns ?? []).every((c) => !('cards' in c)),
    JSON.stringify(Object.keys(ov.body?.tasks?.columns?.[0] ?? {})));
  // 2026-12-05：项目页只做统计入口，明细一律不下发（前端拿它画的列表已撤）
  check('不再下发最近卡明细（recent_tasks）', !('recent_tasks' in (ov.body ?? {})), JSON.stringify(Object.keys(ov.body ?? {})));
  check('实例分区在', typeof ov.body?.runs?.total === 'number', String(ov.body?.runs?.total));
  check('群分区是甲项目群', ov.body?.group?.id === groupId, String(ov.body?.group?.id));
  check('群带人数', (ov.body?.group?.memberCount ?? 0) >= 1, String(ov.body?.group?.memberCount));

  console.log('\n② 数字口径：与看板 / 列表同源');
  const tasks = await getJson(`/api/projects/${pA.id}/tasks`);
  check('overview.tasks.total === /tasks 的 total',
    ov.body?.tasks?.total === tasks.body?.total,
    `${ov.body?.tasks?.total} / ${tasks.body?.total}`);
  check('overview.runs.total === /tasks 的 flow_count（= 实例数 1）',
    ov.body?.runs?.total === tasks.body?.flow_count && ov.body?.runs?.total === 1,
    `${ov.body?.runs?.total} / ${tasks.body?.flow_count}`);
  /* 三档（进行中 / 待验收 / 卡住）2026-12-05 改成**按实例、互斥**：
   * 上一版 total 按实例、failed 按步，页面上出现"实例 4 · 卡住 2"这种自相矛盾的组合。
   * 这条守着"加起来不超过总数"—— 谁再把某一档改成按步算，这里会红。 */
  {
    const r = ov.body?.runs ?? {};
    const sum = (r.doing ?? 0) + (r.review ?? 0) + (r.stuck ?? 0);
    check('实例三档互斥：加起来不超过 total', sum <= (r.total ?? 0), `${sum} / ${r.total}`);
    check('不再下发旧的 failed（按步算）字段', !('failed' in r), JSON.stringify(r));
  }
  check('不再下发最近实例明细（runs.recent）', !('recent' in (ov.body?.runs ?? {})), JSON.stringify(ov.body?.runs ?? {}));
  check('实例明细仍从实例列表接口拿（前端不靠概览）',
    !!((await getJson('/api/workflows/runs?projectId=' + encodeURIComponent(pA.id))).body?.runs ?? []).length);

  console.log('\n③ 不串项目：乙的活与全局自动化不该出现');
  // 概览只算甲：甲有 2 张活，乙的活要是串进来 total 就不止 2
  check('总张数只算甲的（乙的活没串进来）', ov.body?.tasks?.total === 2, String(ov.body?.tasks?.total));
  check('定时任务只剩甲的那一个',
    (ov.body?.schedules ?? []).length === 1 && ov.body.schedules[0].name === '甲：每天巡检',
    (ov.body?.schedules ?? []).map((s) => s.name).join(' | '));
  check('定时任务带说明与上次结果字段',
    (ov.body?.schedules ?? []).every((s) => 'text' in s && 'lastStatus' in s),
    JSON.stringify(ov.body?.schedules?.[0] ?? null));

  console.log('\n④ 实例总览：按项目 / 状态筛');
  const runsAll = await getJson('/api/workflows/runs?limit=50');
  check('不带参数能列出实例', (runsAll.body?.runs ?? []).length === 1, String((runsAll.body?.runs ?? []).length));
  const runsA = await getJson(`/api/workflows/runs?projectId=${encodeURIComponent(pA.id)}`);
  check('projectId 筛出甲的实例',
    (runsA.body?.runs ?? []).length === 1 && runsA.body.runs[0].projectId === pA.id,
    JSON.stringify((runsA.body?.runs ?? []).map((r) => r.projectId)));
  /* 实例视图带**流程名**（2026-12-05 用户：「显示是哪个流程」）：
   * 实例标题是发起时自由填的（「水煮沉浮」），没有这个字段的话，
   * 混排的实例清单上没有任何东西能回答"这是哪条流程的单子"。 */
  check('实例带得出流程名（templateName）',
    !!runsA.body?.runs?.[0]?.templateName && runsA.body.runs[0].templateName === store.getWorkflowTemplate(runsA.body.runs[0].templateId)?.name,
    JSON.stringify({ n: runsA.body?.runs?.[0]?.templateName, t: runsA.body?.runs?.[0]?.templateId }));
  const runsB = await getJson(`/api/workflows/runs?projectId=${encodeURIComponent(pB.id)}`);
  check('projectId 筛乙 → 0 条（不串）', (runsB.body?.runs ?? []).length === 0, String((runsB.body?.runs ?? []).length));
  const runsDoing = await getJson('/api/workflows/runs?status=doing');
  check('status 筛得动', (runsDoing.body?.runs ?? []).every((r) => r.status === 'doing'), String((runsDoing.body?.runs ?? []).length));
  check('非法 limit 不炸（回落默认）', (await getJson('/api/workflows/runs?limit=abc')).status === 200);

  console.log('\n⑤ 项目删了 → 概览 404');
  store.deleteProject(pB.id);
  const gone = await getJson(`/api/projects/${pB.id}/overview`);
  check('删掉的项目 overview → 404', gone.status === 404, String(gone.status));
} catch (err) {
  check('接口这一段没跑挂', false, String(err?.message ?? err));
} finally {
  try { child.kill(); } catch { /* 已经退了 */ }
}

try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* 临时目录，删不掉就算了 */ }
console.log(`\n结论：${failed ? '有 ' + failed + ' 项没通过' : '全通过'}（共 ${total} 项检查）`);
process.exit(failed ? 1 : 0);
