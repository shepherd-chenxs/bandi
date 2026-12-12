/* store/projects.mjs —— 2026-10-22 由 store.mjs 按域拆出。SQL 只在 store/ 目录内。 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { db, dropColumn, ensureColumn, newId, nowIso } from './db.mjs';
import { getConversation } from './conversations.mjs';
import { getWorkflowRun } from './workflows.mjs';
import { createTeamSessionInTx, dissolveProjectTeam, getProjectTeam } from './projectTeam.mjs';

function ensureProjects() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS projects (
      id          TEXT PRIMARY KEY,
      name        TEXT NOT NULL,
      root        TEXT NOT NULL,
      extraRoots  TEXT,
      createdAt   TEXT NOT NULL,
      updatedAt   TEXT NOT NULL
    );
  `);
  ensureColumn('conversations', 'projectId', 'projectId TEXT');
  ensureColumn('workflow_runs', 'projectId', 'projectId TEXT');
  ensureColumn('projects', 'builtIn', 'builtIn INTEGER NOT NULL DEFAULT 0');

  /*
   * **项目档案**（2026-10-23，PRD「项目面板改造」）：打开项目先要知道它是干什么的。
   * 各列都**存平台**、可空；可空 = 没填，界面明说「未填写」，不猜也不写空串。
   *   · summary          一句话简介（「干什么」，2026-10-24 起在「基础信息」里编辑）；
   *   · startedAt / endedAt  项目起止（`YYYY-MM-DD`）。不填开始时间就退回 `createdAt`
   *     并**标明出处**（见 status.projectDetail）—— 建档时间和真正开工可能差很远，混成一个数等于骗人。
   */
  ensureColumn('projects', 'summary', 'summary TEXT');
  ensureColumn('projects', 'startedAt', 'startedAt TEXT');
  ensureColumn('projects', 'endedAt', 'endedAt TEXT');

  /*
   * **协调人**（2026-12-11）：「群助手」并入项目 —— 项目就是团队，协调人是项目的一等属性。
   * 成员名单在 `project_members`（**实时真源**，不再是每段会话的快照）。
   */
  ensureColumn('projects', 'coordinatorPersonaId', 'coordinatorPersonaId TEXT');
  db.exec(`
    CREATE TABLE IF NOT EXISTS project_members (
      projectId TEXT NOT NULL,
      personaId TEXT NOT NULL,
      joinedAt  TEXT NOT NULL,
      PRIMARY KEY (projectId, personaId)
    );
  `);

  /*
   * **「项目经理 / 成员」两列删除（2026-12-11 Phase 3 数据模型收敛）**。
   *
   * 产品口径：**项目就是一个群** —— 协调人是群助手（`groups.assistantPersonaId`），
   * 成员是群名单（`group_members`）。这两列是"项目还不是群"那会儿留下的第二份名单：
   * 前端从 2026-11-19 起就不再渲染、也不再提交它们（只剩接口层一道校验在空转），
   * 库里实测全为空。留着就是同一个事实存两处，迟早对不上。
   */
  dropColumn('projects', 'pmPersonaId');
  dropColumn('projects', 'memberPersonaIds');
  // 消息归属哪一步：**按标记取，不再靠时间窗口切**
  // （1:1 会话被多条流程共用，按时间切会把别的流程的派活也捞进来，用户实报）
  ensureColumn('messages', 'taskId', 'taskId TEXT');
  /*
   * **评论区的"回复挂在哪个议题下"**（2026-10-18）。
   * 只允许**一层**：`parentId` 永远指向一条顶层评论（议题），回复本身不再被回复。
   * NULL = 顶层议题。嵌套再深在侧栏里缩没了，人也不会那么用。
   */
  ensureColumn('messages', 'parentId', 'parentId TEXT');
  /*
   * **留言**（2026-10-19 用户定）：卡片评论里选了「只留言」的那条 —— 不叫醒执行人，
   * 但**不是丢弃**：派活时由 dispatch 把上次水位线之后的这些便签一并补给他
   * （见 dispatch.backfillBlock）。存成列而不是塞进正文前缀，是为了"再发一次"、
   * 统计和将来"把便签并进派活"这类操作都能按结构取。
   */
  ensureColumn('messages', 'note', 'note INTEGER NOT NULL DEFAULT 0');

  /*
   * **手工任务**（用户 2026-10-14，参照同类产品的看板）：在项目的某一列点「＋」直接建的任务。
   * 跟流程/聊天那两种来源并列，是"这个项目里有哪些活"的第三种来源。
   *
   *   · status 用全平台统一的那套任务状态（想法 / 待办 / 进行中 / 待验收 / 已阻塞 /
   *     失败 / 已完成 / 已取消，见 project-tasks.mjs）—— 看板按它站列；
   *   · assigneePersonaId 空 = 还没派人（只挂在看板上，不起进程）；
   *   · conversationId / runId：选了执行人并"立即开始工作"时，派到谁的会话里、跑的是哪一次。
   */
  db.exec(`
    CREATE TABLE IF NOT EXISTS project_tasks (
      id                 TEXT PRIMARY KEY,
      projectId          TEXT NOT NULL,
      title              TEXT NOT NULL,
      description        TEXT NOT NULL DEFAULT '',
      status             TEXT NOT NULL DEFAULT 'todo',
      assigneePersonaId  TEXT,
      conversationId     TEXT,
      runId              TEXT,
      createdAt          TEXT NOT NULL,
      updatedAt          TEXT NOT NULL
    );
  `);
}

ensureProjects();

/*
 * 本地卡（`project_tasks`：手工建的、以及**仓库值班写进来的**）—— 同一张表同一族：
 *   · `source`：'manual' = 人在列头「＋」建的；'repo' = 仓库巡检写进来的（看板上标「仓库值班」）；
 *   · `externalKey`：**去重键**（如 `pr:3` / `issue:2` / `note:branch-protection`）——
 *     同一个 PR 巡检十次也只该有一张卡，重复写要更新而不是再建一张。
 * 两者都能拖、都能删（**卡的状态就是人给它的指令**）。
 */

ensureColumn('project_tasks', 'source', "source TEXT NOT NULL DEFAULT 'manual'");

ensureColumn('project_tasks', 'externalKey', 'externalKey TEXT');
// 排队标记：派活撞上"人满了 / 项目正忙"时落一个时间，30 秒节拍重试（见 schedules.mjs）。
// ⚠️ 必须放在 project_tasks 建表**之后**（放前面会在新库上 no such table）

ensureColumn('project_tasks', 'queuedAt', 'queuedAt TEXT');

// 创建人是哪位员工（2026-10-24）：项目经理经"工作证"接口建的卡带这个（routes/agent-cards.mjs），
// 人手建的卡是 null。只用来在详情页标「创建人」，不改卡的脾气 —— 照样能拖、能改、能派活。
ensureColumn('project_tasks', 'createdBy', 'createdBy TEXT');

/*
 * 团队协作模式（2026-11-09，2026-12-11 改名）：
 *   · `assigneeProjectId`：这张卡派给**哪个项目的团队**办（与 assigneePersonaId / assigneeUserId /
 *     flowTemplateId 互斥）。卡上**不记协调人** —— 执行/派发/子卡授权/回执每次都现读
 *     项目的 `coordinatorPersonaId`（协调人），换人自动跟随，不会出现"卡上写的协调人早退群了"。
 *   · `parentTaskId`：协作子卡挂在哪个主卡下（只允许一层，子卡不能再拆）。
 */
ensureColumn('project_tasks', 'assigneeProjectId', 'assigneeProjectId TEXT');
ensureColumn('project_tasks', 'parentTaskId', 'parentTaskId TEXT');

/*
 * 这张卡是**哪条定时任务**到点建的（2026-12-04）：
 *   · 只有「团队协作」那种定时动作会建卡（每次触发一张，拆卡机制要挂在父卡上），
 *     它建出来的卡 `source` 仍是 `'manual'` —— 卡本身确实是张手工卡，能拖能改能派活；
 *   · 但列表上跟人亲手建的卡长得一模一样，人分不清"这活是闹钟推过来的"还是"我刚点的"。
 *     所以单独记一条来路，只影响**显示**（列表上那枚「定时」小标 + 来源 tooltip），
 *     不改任何派活/状态/可编辑性判断。
 *   · 存的是 `schedule_jobs.id`；任务被删了不级联清空 —— 留的是"当时是哪条闹钟"的事实
 *     （与 createdBy / assigneeUserId 同一口径，名字现读，读不到就叫「定时任务」）。
 */
ensureColumn('project_tasks', 'scheduleId', 'scheduleId TEXT');

// 「状态改动」归因（2026-11-03）：**最后一次由人改状态**是谁（users.id）、什么时候。
// 只在 PATCH /api/projects/tasks/:id 这条人走的路写（project-tasks.mjs 的 updateProjectTask）；
// 系统动作（跑完收状态、协作卡同步、PR 巡检）走 store 直写，不经过它 —— 不会把人的署名冲掉，
// 但也不会冒充人（那些改动详情页不显示署名，只有"人批的"才显示）。
// 手机上批的卡 = 归属人批的（auth.actorUser 对设备返回归属人，2026-11-03 设备绑人）。
ensureColumn('project_tasks', 'statusByUserId', 'statusByUserId TEXT');
ensureColumn('project_tasks', 'statusAt', 'statusAt TEXT');

/*
 * **真人执行人 / 真人创建人**（2026-10-31 用户概念落地）：
 *   · `assigneeUserId` —— 卡派给一个**真人**（users 表）：挂名负责，看板署名与筛选都认它；
 *     与 `assigneePersonaId` 互斥（二选一），真人不起会话、不派活。
 *   · `createdByUserId` —— 人手建卡的是哪位真人（登录用户 / 回环操作员），员工经接口建的卡是 null。
 * 真人被删不级联清空：留的是"当时是谁"的事实（与 createdBy 同一口径）。
 */
ensureColumn('project_tasks', 'assigneeUserId', 'assigneeUserId TEXT');
ensureColumn('project_tasks', 'createdByUserId', 'createdByUserId TEXT');

// 卡片回执（2026-10-24）：`creatorConvId` = 建卡那次运行所在的会话（PM 在哪个会话里建的卡，
// 回执就送回哪个会话）；`notifiedFor` = 已经给建卡人回执过的状态（同一张卡收成同一状态只报一次）。
// run 收尾 / PR 合并把卡收成「待验收」「已阻塞」「失败」时，往这个会话投一条回执并唤醒建卡人 ——
// 他答应雇主"有产出我回话"，不投这句话就是空话（见 project-tasks.mjs notifyCardOwner）。
ensureColumn('project_tasks', 'creatorConvId', 'creatorConvId TEXT');

ensureColumn('project_tasks', 'notifiedFor', 'notifiedFor TEXT');

/*
 * 任务状态更名（2026-10-24 状态体系重设计）：「待确认」→「待验收」，workflow_tasks
 * 那张表的同一条迁移在 store/db.mjs（来龙去脉写在那边）。幂等：改过之后匹配不到，重启不再动。
 */
db.prepare(`UPDATE project_tasks SET status = 'review' WHERE status = '待确认'`).run();

/*
 * 流程的一步 ↔ 一张卡（2026-10-19）：`sourceKey` = `flow:<runId>:<nodeId>:<visit>`，
 * `sourceRunId` 单独存一份只是为了以后按流程反查不用解字符串。
 *
 * ⚠️ 这两列**只用来认身份**，不改卡的脾气 —— 它照样能拖、能改状态、能派活。
 *    流程自己的状态在 `workflow_tasks`，两处各记各的、不强行同步
 *    （同步了会互相覆盖：流程说"这一步办完了"，卡可能是人后来手动标了新状态）。
 * 老卡这两列是 null —— `ensureTaskCardForStep` 会按标题把它们认下来并补上。
 */

ensureColumn('project_tasks', 'sourceKey', 'sourceKey TEXT');

ensureColumn('project_tasks', 'sourceRunId', 'sourceRunId TEXT');

/*
 * 热路径索引（2026-10-28 性能审查）：收尾钩子按 runId 反查卡、PR 巡检按
 * (projectId, externalKey) 去重、流程步骤按 sourceKey 认卡、流程实例页按
 * taskId 取每步往来 —— 都是无索引点查。
 * ⚠️ 必须放在建表与 ensureColumn 之后（同上"no such table"的老坑）。
 */
db.exec(`
  CREATE INDEX IF NOT EXISTS idx_project_tasks_run  ON project_tasks (runId);
  CREATE INDEX IF NOT EXISTS idx_project_tasks_src  ON project_tasks (sourceKey);
  CREATE INDEX IF NOT EXISTS idx_project_tasks_ext  ON project_tasks (projectId, externalKey);
  CREATE INDEX IF NOT EXISTS idx_messages_task      ON messages (taskId);
`);

/*
 * **任务卡由流程执行**（用户 2026-10-26 定的新执行方式：建卡时不再只能选人，也能选一条流程）。
 *
 *   · `flowTemplateId`：这张卡选了哪条流程模板（建卡时就有）；
 *   · `flowRunId`：真正发起后的那条实例（「想法」列建卡时先挂着，之后拖进「进行中」才发起）。
 *
 * 口径跟 `sourceKey`/`sourceRunId`（流程的一步 → 一张卡）**反过来**：
 *   那两列是"流程生卡"，卡是这一步的档案；这两列是"卡起流程"，卡是这件事本身，
 *   流程实例是它的执行过程。所以看板/员工详情里**以卡为一行**，状态/经办人从
 *   实例当前那一步派生（见 project-tasks.mjs 的 flowCardRow），该实例的分步行不再单独出现 ——
 *   同一件事在两个地方各记一行，看板上就是重影。
 *
 * ⚠️ 它们**只由平台派活链路写**（createProjectTask / startProjectTask），不接受前端 PATCH：
 *    发不发流程、发哪条，是"开始工作"那一下决定的，不是改字段改出来的。
 */
ensureColumn('project_tasks', 'flowTemplateId', 'flowTemplateId TEXT');

ensureColumn('project_tasks', 'flowRunId', 'flowRunId TEXT');

/**
 * 内置的默认项目：`<文档>\bandi\default-workspace`。
 *
 * 为什么要内置：一个项目都没有时，跟数字员工说"去改 xxx"，它**没有任何地方能干活**。
 * 先给一个真实存在的目录兜住。
 * 目录不存在就**建出来** —— 光有条记录、点进去发现目录不在，比没有更糟。
 *
 * ⚠️ 它以前叫「默认工作区」。词汇统一之后 —— **项目就是那个实体，不再有"工作区"这个别名**
 *    （同一个东西两个名字，用户在发起流程那个下拉里看到的是"工作区"、去工作台却只能"新建项目"）。
 */

export const DEFAULT_PROJECT_NAME = '默认项目';

export function defaultProjectRoot() {
  // 中文系统上"文档"这个 shell 文件夹的真实名仍是 Documents，所以这条路走得通
  return path.join(os.homedir(), 'Documents', 'bandi', 'default-workspace');
}


function ensureDefaultWorkspace() {
  const root = defaultProjectRoot();
  const builtIn = db.prepare('SELECT id, root, name FROM projects WHERE builtIn = 1').get();
  if (builtIn) {
    // 词汇统一的一次性订正：内置那个项目以前叫「默认工作区」。
    // **只改还叫旧名的那条** —— 用户自己改过名字（或改过规则）就别动他的。
    if (builtIn.name === '默认工作区') {
      db.prepare('UPDATE projects SET name = ? WHERE id = ?').run(DEFAULT_PROJECT_NAME, builtIn.id);
    }
    try {
      fs.mkdirSync(builtIn.root, { recursive: true }); // 目录被删了 → 补回来
    } catch { /* 建不出来也不该拦住启动 */ }
    return;
  }
  try {
    fs.mkdirSync(root, { recursive: true });
  } catch (e) {
    console.warn(`默认项目目录建不出来（${root}）：${e.message}`);
  }
  // 同路径如果已经有人手建过，就把它转成内置，别多出一条重复的
  const same = db.prepare('SELECT id FROM projects WHERE root = ?').get(root);
  if (same) {
    db.prepare('UPDATE projects SET builtIn = 1, name = ? WHERE id = ?').run(DEFAULT_PROJECT_NAME, same.id);
    return;
  }
  const t = nowIso();
  db.prepare(
    'INSERT INTO projects (id, name, root, extraRoots, builtIn, createdAt, updatedAt) VALUES (?, ?, ?, ?, 1, ?, ?)',
  ).run(
    newId('pj'),
    DEFAULT_PROJECT_NAME,
    root,
    '[]',
    t,
    t,
  );
  console.log(`内置默认项目：${root}`);
}

ensureDefaultWorkspace();

/*
 * 把「未归属」的直聊收干净（2026-12-12 用户实报："为什么会有未归属的会话"）。
 *
 * 12-10 加项目维度时，「聊天页头 › 新会话」「专家详情 › 发消息」这些入口建 1:1
 * 没有传 projectId，左栏于是多出一组「未归属」的空壳。写入端已经改成默认落项目
 * （见 conversations.mjs 的 createConversation），这里把历史空值补一次。
 *
 * 幂等：只动 projectId 为空、非工单（execScope 空）的直聊；不改 updatedAt ——
 * 回填不该把会话在列表里的顺序重排。
 */
function adoptOrphanDirectChats() {
  const builtIn = db.prepare('SELECT id FROM projects WHERE builtIn = 1 LIMIT 1').get();
  if (!builtIn) return;
  const r = db
    .prepare(
      `UPDATE conversations SET projectId = ?
        WHERE projectId IS NULL
          AND COALESCE(kind, 'direct') = 'direct'
          AND COALESCE(execScope, '') = ''`,
    )
    .run(builtIn.id);
  if (r.changes) console.log(`[项目] ${r.changes} 条未归属直聊已挂到默认项目`);
}

adoptOrphanDirectChats();


export function listProjects() {
  // 「默认项目」(内置) 永远排到最后，其余按 updatedAt 倒序。
  return db
    .prepare('SELECT * FROM projects ORDER BY builtIn ASC, updatedAt DESC')
    .all();
}

export function getProject(id) {
  return db.prepare('SELECT * FROM projects WHERE id = ?').get(id) ?? null;
}

export function createProject({ name, root, extraRoots = [], summary = null }) {
  const id = newId('pj');
  const t = nowIso();
  db.prepare(
    'INSERT INTO projects (id, name, root, extraRoots, summary, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run(id, name, root, JSON.stringify(extraRoots ?? []), summary, t, t);
  return getProject(id);
}

/**
 * 建项目 = 同时把**团队**（成员 + 协调人）和第一段团队会话落库（2026-12-10 用户拍板，2026-12-11 收敛）。
 *
 * 项目就是团队：协调人由调用方选好（接口层默认选项目经理岗 / 第一位员工），
 * 成员默认包含协调人。三者必须在**同一个事务**里落库：任一步失败都回滚，
 * 绝不能出现「列表里有项目、点进去没有会话」的半截状态。
 *
 * 返回项目、团队、第一段团队会话三样，前端建完直接进这段会话。
 */
export function createProjectWithTeam({
  name, root, extraRoots = [], summary = null,
  coordinatorPersonaId, memberIds = [],
}) {
  if (!coordinatorPersonaId) throw new Error('createProjectWithTeam: coordinatorPersonaId required');
  db.exec('BEGIN');
  try {
    const project = createProject({ name, root, extraRoots, summary });
    db.prepare('UPDATE projects SET coordinatorPersonaId = ? WHERE id = ?').run(coordinatorPersonaId, project.id);
    const ts = nowIso();
    const ins = db.prepare('INSERT OR IGNORE INTO project_members (projectId, personaId, joinedAt) VALUES (?, ?, ?)');
    for (const pid of new Set([coordinatorPersonaId, ...memberIds].filter(Boolean))) ins.run(project.id, pid, ts);
    const conversation = createTeamSessionInTx(project.id);
    db.exec('COMMIT');
    return { project: getProject(project.id), team: getProjectTeam(project.id), conversation };
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

/**
 * 空串归一成 NULL —— 「没填」和「填了个空」在库里是同一件事，存两副样子迟早要分叉。
 */
function emptyToNull(v) {
  const s = String(v ?? '').trim();
  return s || null;
}

/**
 * 改项目。**PATCH 语义**：字段不传 = 不动；传空串 / null = 明确清掉。
 * （档案字段和名字/目录走同一张单，界面上也是一起自动存的。）
 */
export function updateProject(id, fields) {
  const cur = getProject(id);
  if (!cur) return null;
  const next = {
    name: fields.name ?? cur.name,
    root: fields.root ?? cur.root,
    extraRoots: fields.extraRoots === undefined ? cur.extraRoots : JSON.stringify(fields.extraRoots ?? []),
    // 档案三列：同样"不传不动、传空清掉"
    summary: fields.summary === undefined ? cur.summary : emptyToNull(fields.summary),
    startedAt: fields.startedAt === undefined ? cur.startedAt : emptyToNull(fields.startedAt),
    endedAt: fields.endedAt === undefined ? cur.endedAt : emptyToNull(fields.endedAt),
  };
  db.prepare(
    `UPDATE projects SET name = ?, root = ?, extraRoots = ?,
       summary = ?, startedAt = ?, endedAt = ?, updatedAt = ?
     WHERE id = ?`,
  ).run(
    next.name, next.root, next.extraRoots,
    next.summary, next.startedAt, next.endedAt, nowIso(), id,
  );
  // 项目就是团队：改了项目名，团队会话的标题跟着改（列表/聊天头部读的是会话上的标题）
  if (cur.name !== next.name) {
    db.prepare("UPDATE conversations SET title = ?, updatedAt = ? WHERE projectId = ? AND kind = 'group'")
      .run(next.name, nowIso(), id);
  }
  return getProject(id);
}
/** 删项目**不动会话**：把绑在它上面的会话解绑（回到员工默认工作目录） */

export function deleteProject(id) {
  const cur = getProject(id);
  if (!cur) return false;
  // 内置的不能删：删了就没有兜底的地方了。要换地方就改它的目录，或者另建一个
  if (cur.builtIn) return false;
  /*
   * 项目就是团队：删项目 = 团队结束。团队会话**不物理删**，只打 dissolvedAt 变只读
   * （跟以前「解散群」同一个原则：记录留着，入口消失）。
   */
  dissolveProjectTeam(id);
  db.exec('BEGIN');
  try {
    // 普通会话解绑（回到员工默认工作目录）；团队会话**保留 projectId** ——
    // 它已经是只读历史，「同一团队的这几段」还要靠它归集（删除并清空聊天记录一次清完）
    db.prepare("UPDATE conversations SET projectId = NULL WHERE projectId = ? AND kind <> 'group'").run(id);
    db.prepare('UPDATE workflow_runs SET projectId = NULL WHERE projectId = ?').run(id);
    db.prepare('DELETE FROM project_members WHERE projectId = ?').run(id);
    // 手工任务是"这个项目的活"，项目没了它们也没了归属 —— 一起删（跟上面两处"解绑"不同：
    // 会话和流程实例是独立的东西，手工任务不是，它的全部意义就是挂在某个项目上）
    db.prepare('DELETE FROM project_tasks WHERE projectId = ?').run(id);
    db.prepare('DELETE FROM projects WHERE id = ?').run(id);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return true;
}

/* --------------------------------------------------------- 手工任务（看板上的卡） */


export function projectRoots(p) {
  if (!p) return null;
  let extra = [];
  try {
    extra = JSON.parse(p.extraRoots || '[]');
  } catch {
    extra = [];
  }
  return [p.root, ...extra.filter(Boolean)];
}


export function setConversationProject(id, projectId) {
  db.prepare('UPDATE conversations SET projectId = ? WHERE id = ?').run(projectId || null, id);
  return getConversation(id);
}


export function setWorkflowRunProject(id, projectId) {
  db.prepare('UPDATE workflow_runs SET projectId = ? WHERE id = ?').run(projectId || null, id);
  return getWorkflowRun(id);
}

/* ---------------------------------------------------------------- personas */

/**
 * 员工列表，带"最近一段对话"的摘要 —— 前端要把它当联系人列表渲染。
 */

ensureColumn('project_tasks', 'prRepo', 'prRepo TEXT');

ensureColumn('project_tasks', 'prNumber', 'prNumber INTEGER');

ensureColumn('project_tasks', 'prState', 'prState TEXT');      // open | merged | closed

ensureColumn('project_tasks', 'prTitle', 'prTitle TEXT');

ensureColumn('project_tasks', 'prCheckedAt', 'prCheckedAt TEXT');

/*
 * PR 上**自动检查**的结论（2026-11-21 用户："卡算不算完成，要看客观事实"）。
 *
 * 在这之前卡上只有 `prState`（open/merged/closed）—— 能回答"合没合"，回答不了
 * "CI 绿没绿"。而"代码推上去了、检查全过"恰恰是**除合并之外最硬的一条完成证据**，
 * 也是"员工忘了写 [完成]"时唯一能替他把卡推进「待验收」的东西。
 *   · `prCiState`：success | failure | pending | none | unknown（归约口径见 git-repos 的 summarizeChecks）
 *   · `prCiFailed`：红了的检查名（顿号分隔，最多 5 个）—— 界面要能说清"红在哪"
 *   · `prCiAt`：这次结论是什么时候取的（CI 会变，隔夜的"全绿"不能当今天的证据）
 * 查不到就**不写**（保留上一次结论）：接口抖动不该把已有的证据抹成未知。
 */
ensureColumn('project_tasks', 'prCiState', 'prCiState TEXT');

ensureColumn('project_tasks', 'prCiFailed', 'prCiFailed TEXT');

ensureColumn('project_tasks', 'prCiAt', 'prCiAt TEXT');

/** 所有关联了 PR 的卡（批量刷新用） */

/* ============================================================================
 * 2026-12-11（Phase 3）：**群并入项目**
 *
 * 用户口径：「群和项目其实是一个概念，群只是项目成员集体会话的一个体现」。
 * 这段迁移把旧结构一次性搬进新结构，然后把旧表旧列拆掉（幂等：搬完下次启动直接跳过）。
 *
 *   ① 每个群 → 一个项目（已有关联项目就用那个；没有就补建一个，id 沿用群 id，
 *      这样已有引用 —— 比如派给群的任务卡 —— 不用改）；
 *   ② 群助手 → `projects.coordinatorPersonaId`；群成员 → `project_members`；
 *   ③ 群会话 → `conversations.projectId`（团队会话 = kind='group' + projectId）；
 *   ④ 已解散的群 → 会话补 `dissolvedAt`（只读历史）；
 *   ⑤ `project_tasks.assigneeGroupId` 改成指向项目，列名换成 `assigneeProjectId`；
 *   ⑥ 最后 drop 掉 groups / group_members / thread_members 与两列镜像字段。
 *
 * 为什么放在文件最后：必须在 projects / project_tasks 的建表与补列**全部完成之后**跑，
 * 否则老库上会出现「表还没建就查列」。
 * ========================================================================== */

function hasTable(name) {
  return !!db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
}

function hasColumn(table, column) {
  return db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
}

function migrateGroupsIntoProjects() {
  const hasGroups = hasTable('groups');
  const hasGroupMembers = hasTable('group_members');
  const hasThreadMembers = hasTable('thread_members');
  const convHasGroupId = hasColumn('conversations', 'groupId');
  const convHasAssistant = hasColumn('conversations', 'assistantPersonaId');
  const ptHasOldAssignee = hasColumn('project_tasks', 'assigneeGroupId');
  if (!hasGroups && !hasGroupMembers && !hasThreadMembers && !convHasGroupId && !convHasAssistant && !ptHasOldAssignee) {
    return; // 已经迁完
  }

  const ts = nowIso();
  const groupHasProjectId = hasGroups && hasColumn('groups', 'projectId');
  const groups = hasGroups ? db.prepare('SELECT * FROM groups').all() : [];
  const projectTake = db.prepare('SELECT id FROM projects WHERE id = ?');
  const insertProject = db.prepare(
    `INSERT OR IGNORE INTO projects (id, name, root, extraRoots, createdAt, updatedAt, builtIn, coordinatorPersonaId)
     VALUES (?, ?, ?, '[]', ?, ?, 0, ?)`,
  );
  const insertMember = db.prepare('INSERT OR IGNORE INTO project_members (projectId, personaId, joinedAt) VALUES (?, ?, ?)');

  db.exec('BEGIN');
  try {
    for (const g of groups) {
      // ① 这个群对应哪个项目
      let pid = groupHasProjectId && g.projectId && projectTake.get(g.projectId) ? g.projectId : null;
      if (!pid && !g.dissolvedAt) {
        // 有活群没项目：补建（群名 = 项目名，id 沿用群 id）
        insertProject.run(g.id, g.title, defaultProjectRoot(), g.createdAt ?? ts, g.updatedAt ?? ts, g.assistantPersonaId ?? null);
        pid = g.id;
      }
      if (!pid) {
        // 已解散且没关联项目：不复活项目行，但 projectId 仍指向群 id（悬空），
        // 让「删除并清空聊天记录」还能按团队归集同一批历史
        pid = g.id;
      }
      // ② 协调人（原群助手）
      if (g.assistantPersonaId) {
        db.prepare('UPDATE projects SET coordinatorPersonaId = COALESCE(coordinatorPersonaId, ?) WHERE id = ?')
          .run(g.assistantPersonaId, pid);
        insertMember.run(pid, g.assistantPersonaId, g.createdAt ?? ts);
      }
      // ③ 成员名单
      if (hasGroupMembers) {
        db.prepare(
          `INSERT OR IGNORE INTO project_members (projectId, personaId, joinedAt)
           SELECT ?, personaId, joinedAt FROM group_members WHERE groupId = ?`,
        ).run(pid, g.id);
      }
      // ④ 团队会话挂到项目上
      if (convHasGroupId) {
        db.prepare('UPDATE conversations SET projectId = ? WHERE groupId = ?').run(pid, g.id);
      } else if (convHasAssistant && g.id) {
        // 极老库：还没有 groupId 这一代，用「会话 id = 群 id」的老约定兜
        db.prepare("UPDATE conversations SET projectId = ? WHERE kind = 'group' AND id = ?").run(pid, g.id);
      }
      if (g.dissolvedAt) {
        db.prepare("UPDATE conversations SET dissolvedAt = COALESCE(dissolvedAt, ?) WHERE projectId = ? AND kind = 'group'")
          .run(g.dissolvedAt, pid);
      }
      // ⑤ 派给这个群的卡 → 派给这个项目的团队
      if (ptHasOldAssignee && pid !== g.id) {
        db.prepare('UPDATE project_tasks SET assigneeGroupId = ? WHERE assigneeGroupId = ?').run(pid, g.id);
      }
    }

    // ⑥ 兜底：还有 kind='group' 却没挂项目的会话 → 一段补一个项目（极老库/异常数据）
    const orphans = db
      .prepare("SELECT id, title, dissolvedAt, createdAt, updatedAt FROM conversations WHERE kind = 'group' AND (projectId IS NULL OR projectId = '')")
      .all();
    for (const c of orphans) {
      if (!c.dissolvedAt) {
        insertProject.run(c.id, c.title, defaultProjectRoot(), c.createdAt ?? ts, c.updatedAt ?? ts, null);
      }
      db.prepare('UPDATE conversations SET projectId = ? WHERE id = ?').run(c.id, c.id);
    }

    // ⑦ 任务卡的列名跟着概念一起改
    if (ptHasOldAssignee) {
      if (!hasColumn('project_tasks', 'assigneeProjectId')) {
        db.exec('ALTER TABLE project_tasks RENAME COLUMN assigneeGroupId TO assigneeProjectId');
      } else {
        db.exec('UPDATE project_tasks SET assigneeProjectId = assigneeGroupId WHERE assigneeGroupId IS NOT NULL');
        db.exec('ALTER TABLE project_tasks DROP COLUMN assigneeGroupId');
      }
    }

    // ⑧ 拆掉旧结构
    db.exec('DROP TABLE IF EXISTS thread_members');
    db.exec('DROP TABLE IF EXISTS group_members');
    db.exec('DROP TABLE IF EXISTS groups');
    dropColumn('conversations', 'groupId');
    dropColumn('conversations', 'assistantPersonaId');

    db.exec('COMMIT');
    if (groups.length || orphans.length) {
      console.log(`[迁移] 群并入项目：处理了 ${groups.length} 个群、${orphans.length} 段无主团队会话`);
    }
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

migrateGroupsIntoProjects();

