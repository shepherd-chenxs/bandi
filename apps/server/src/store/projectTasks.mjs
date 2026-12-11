/* store/projectTasks.mjs —— 2026-10-22 由 store.mjs 按域拆出。SQL 只在 store/ 目录内。 */

import { db, newId, nowIso } from './db.mjs';

export function createProjectTask({
  projectId,
  title,
  description = '',
  status = 'todo',
  assigneePersonaId = null,
  // 派给真人（2026-10-31）：与 assigneePersonaId 互斥，真人执行不起会话不派活
  assigneeUserId = null,
  conversationId = null,
  runId = null,
  source = 'manual',
  externalKey = null,
  sourceKey = null,
  sourceRunId = null,
  // **卡由流程执行**（2026-10-26）：选了哪条模板；发起后挂在哪条实例上（见 store/projects.mjs 的注释）
  flowTemplateId = null,
  flowRunId = null,
  createdBy = null,
  // 人手建卡的是哪位真人（2026-10-31；员工经接口建的卡是 null）
  createdByUserId = null,
  creatorConvId = null,
  // 团队协作（2026-11-09，2026-12-11 改名）：派给哪个**项目的团队**办（与 assigneePersonaId /
  // assigneeUserId / flow 互斥）；卡上不记协调人 —— 每次现读 projects.coordinatorPersonaId
  assigneeProjectId = null,
  // 协作子卡：挂在哪个主卡下（只允许一层）
  parentTaskId = null,
  // 这张卡是哪条定时任务到点建的（2026-12-04）：只做来源显示，见 store/projects.mjs 的注释
  scheduleId = null,
}) {
  const ts = nowIso();
  const row = {
    id: newId('pt'),
    projectId,
    title,
    description,
    status,
    assigneePersonaId,
    assigneeUserId,
    conversationId,
    runId,
    source,
    externalKey,
    // 流程的一步开出来的卡：'flow:<runId>:<nodeId>:<visit>'；手建的卡是 null
    sourceKey,
    sourceRunId,
    // 反向的一条边：这张卡自己选了一条流程来执行（见 store/projects.mjs 的 flowTemplateId 注释）
    flowTemplateId,
    flowRunId,
    // 项目经理经"工作证"接口建的卡记他（人手建的卡是 null，见 routes/agent-cards.mjs）
    createdBy,
    createdByUserId,
    // 建卡那次运行所在的会话（PM 在哪个群里建的卡，回执就送回哪儿；人手建是 null）
    creatorConvId,
    // 团队协作 / 协作子卡（2026-11-09，见 store/projects.mjs 的 ensureColumn 注释）
    assigneeProjectId,
    parentTaskId,
    scheduleId,
    createdAt: ts,
    updatedAt: ts,
  };
  db.prepare(
    `INSERT INTO project_tasks
       (id, projectId, title, description, status, assigneePersonaId, assigneeUserId, conversationId, runId, source, externalKey, sourceKey, sourceRunId, flowTemplateId, flowRunId, createdBy, createdByUserId, creatorConvId, assigneeProjectId, parentTaskId, scheduleId, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    row.id,
    row.projectId,
    row.title,
    row.description,
    row.status,
    row.assigneePersonaId,
    row.assigneeUserId,
    row.conversationId,
    row.runId,
    row.source,
    row.externalKey,
    row.sourceKey,
    row.sourceRunId,
    row.flowTemplateId,
    row.flowRunId,
    row.createdBy,
    row.createdByUserId,
    row.creatorConvId,
    row.assigneeProjectId,
    row.parentTaskId,
    row.scheduleId,
    row.createdAt,
    row.updatedAt,
  );
  return row;
}

/** 按去重键找这张卡（同一个 PR 巡检多次只该有一张） */

export function getProjectTaskByExternalKey(projectId, externalKey) {
  if (!externalKey) return null;
  return db.prepare('SELECT * FROM project_tasks WHERE projectId = ? AND externalKey = ?').get(projectId, externalKey) ?? null;
}

/**
 * 这次运行是哪张卡的（2026-10-17）。
 *
 * 用途：运行跑完时把卡的状态收一下（完成 → 待验收；人停的 → 已阻塞；跑挂的 → 失败）。
 * **回到「待办」是错的** —— 有些待办会被自动重新派活，失败一次就再派一次，等于死循环。
 */

export function getProjectTaskByRunId(runId) {
  if (!runId) return null;
  return db.prepare('SELECT * FROM project_tasks WHERE runId = ? ORDER BY updatedAt DESC LIMIT 1').get(runId) ?? null;
}

/**
 * 这场会话是哪张卡的（2026-11-22，缺口①：会话轮换要把"这张卡干到哪了"交接过去）。
 *
 * 一个会话只挂一张卡（2026-11-22 实查库里没有一对多），所以按 conversationId 取一条。
 * 派活时 `opts.card` 里没有 id（三个入口都只传了标题/描述/状态），
 * 靠会话反查比给每个入口加字段更不容易漏。
 */
export function getProjectTaskByConversation(conversationId) {
  if (!conversationId) return null;
  return (
    db.prepare('SELECT * FROM project_tasks WHERE conversationId = ? ORDER BY updatedAt DESC LIMIT 1').get(conversationId) ??
    null
  );
}

/**
 * 按「流程的一步」找它那张卡（`sourceKey = flow:<runId>:<nodeId>:<visit>`，见 ensureTaskCardForStep）。
 * 有索引不需要（这张表最多几百行，走主键扫描也就一瞬）；真要慢了再加。
 */

export function getProjectTaskBySourceKey(sourceKey) {
  if (!sourceKey) return null;
  return db.prepare('SELECT * FROM project_tasks WHERE sourceKey = ? LIMIT 1').get(sourceKey) ?? null;
}

/* 「会话维度的立卡查询」两条都撤了：单条随立卡功能 2026-11-16 撤（只服务幂等判断）；
   批量版唯一的消费者是聊天行投影（chatRows），2026-12-10 聊天会话不再投影成任务行后一并删掉。 */

export function listProjectTasks(projectId) {
  return db
    .prepare('SELECT * FROM project_tasks WHERE projectId = ? ORDER BY createdAt DESC')
    .all(projectId);
}

/**
 * **某人的未完任务台账**（2026-11-09 检修 P3a）：每轮派活注入，问进度先看这里。
 *
 * 为什么要有（真实事故）：用户在 1:1 里问"我之前派给你的卡进度怎么样了"，员工在
 * 仓库里 `rg` 搜接口定义搜了三分多钟、最后被停掉（"这一轮没有回话"）——卡其实早已
 * 「待验收」。根因之一是**跨会话没有任务上下文**：卡只在卡评论区派活时注入。
 *
 * 口径：
 *   · 执行人 = 本人（`assigneePersonaId`）；
 *   · 或 本人当协调人的那张团队卡（`assigneeProjectId` ∈ 他当协调人的项目）；
 *   · 排除已完成 / 已取消（"还在办"的才值得每轮注入）；
 *   · 最近更新的在前，最多 N 张 —— 台账是提示，不是把看板搬进 prompt。
 */
export function listMyOpenTasks(personaId, limit = 5) {
  if (!personaId) return [];
  const n = Math.min(Math.max(Number(limit) || 5, 1), 20);
  return db
    .prepare(
      `SELECT id, title, status, projectId, updatedAt FROM project_tasks
        WHERE status NOT IN ('done', 'cancelled')
          AND (assigneePersonaId = ?
               OR assigneeProjectId IN (SELECT id FROM projects WHERE coordinatorPersonaId = ?))
        ORDER BY updatedAt DESC LIMIT ?`,
    )
    .all(personaId, personaId, n);
}

/**
 * 排队中的卡：撞上"人满了 / 项目正忙"被退回「待办」、但标了 queuedAt 的那些。
 * 30 秒节拍按先进先出重试（谁先排谁先试）。
 */

export function listQueuedProjectTasks() {
  return db
    .prepare("SELECT * FROM project_tasks WHERE queuedAt IS NOT NULL AND status = 'todo' ORDER BY queuedAt")
    .all();
}


export function getProjectTask(id) {
  return db.prepare('SELECT * FROM project_tasks WHERE id = ?').get(id) ?? null;
}

/** 一张主卡下的协作子卡（2026-11-09：团队协作拆出来的活；只一层，子卡不会再拆） */
export function listSubtasks(parentTaskId) {
  if (!parentTaskId) return [];
  return db
    .prepare('SELECT * FROM project_tasks WHERE parentTaskId = ? ORDER BY createdAt')
    .all(parentTaskId);
}

/** 只覆盖传进来的字段（undefined 不覆盖） */

export function updateProjectTask(id, fields) {
  const cur = getProjectTask(id);
  if (!cur) return null;
  const next = { ...cur };
  for (const [k, v] of Object.entries(fields)) if (v !== undefined) next[k] = v;
  db.prepare(
    `UPDATE project_tasks
        SET title = ?, description = ?, status = ?, assigneePersonaId = ?, assigneeUserId = ?,
            conversationId = ?, runId = ?, prRepo = ?, prNumber = ?, prState = ?, prTitle = ?,
            prCheckedAt = ?, prCiState = ?, prCiFailed = ?, prCiAt = ?, queuedAt = ?, sourceKey = ?, sourceRunId = ?,
            flowTemplateId = ?, flowRunId = ?,
            creatorConvId = ?, notifiedFor = ?,
            assigneeProjectId = ?, parentTaskId = ?,
            statusByUserId = ?, statusAt = ?, updatedAt = ?
      WHERE id = ?`,
  ).run(
    next.title,
    next.description,
    next.status,
    next.assigneePersonaId ?? null,
    next.assigneeUserId ?? null,
    next.conversationId,
    next.runId,
    next.prRepo ?? null,
    next.prNumber ?? null,
    next.prState ?? null,
    next.prTitle ?? null,
    next.prCheckedAt ?? null,
    // 自动检查的结论：同样是"新增列，老行 NULL"，写回 null 幂等（见 store/projects.mjs 的 ensureColumn）
    next.prCiState ?? null,
    next.prCiFailed ?? null,
    next.prCiAt ?? null,
    next.queuedAt ?? null,
    // `?? null` 而不是直接取：老库里这两列刚 ALTER 出来，历史行是 NULL —— 写回 null 是幂等的
    next.sourceKey ?? null,
    next.sourceRunId ?? null,
    next.flowTemplateId ?? null,
    next.flowRunId ?? null,
    next.creatorConvId ?? null,
    next.notifiedFor ?? null,
    // 团队协作 / 协作子卡（2026-11-09）：同 sourceKey 那两条一样，老行是 NULL，写回 null 幂等
    next.assigneeProjectId ?? null,
    next.parentTaskId ?? null,
    // 「状态改动」归因（2026-11-03）：store 层只透传，谁写进来由 project-tasks.mjs 那层
    // （人走的路）带；系统动作（跑完收状态等）不传这两列 —— `next` 是 cur 的浅拷贝，
    // 不传就原样写回，**不会把上一次人的署名冲掉**。
    next.statusByUserId ?? null,
    next.statusAt ?? null,
    nowIso(),
    id,
  );
  return getProjectTask(id);
}


export function deleteProjectTask(id) {
  return db.prepare('DELETE FROM project_tasks WHERE id = ?').run(id).changes > 0;
}

/**
 * 摘掉所有指向这段会话的卡的引用（**会话被物理抹掉时用**，2026-12-11 收敛写入口）。
 *
 * 卡本身必须留着：看板上那张卡还在、结论还要看 —— 只是不该再指向一段不存在的会话。
 * 这段 SQL 原先写在 conversations.mjs 的 purgeConversation 里，属于"别的域的表从旁边
 * 伸进去改一句"。现在 `project_tasks` 的写入口只有本文件，那边的清理动作也从这里走。
 */
export function detachConversationFromTasks(conversationId) {
  return db.prepare('UPDATE project_tasks SET conversationId = NULL WHERE conversationId = ?').run(conversationId).changes;
}

/** 项目的工作根：主目录 + 附加根（给沙箱的 writable_roots 用） */

export function listProjectTasksWithPr() {
  return db.prepare('SELECT * FROM project_tasks WHERE prRepo IS NOT NULL AND prNumber IS NOT NULL').all();
}

/* ---------------------------------------------------------------- 备份（2026-10-17） */
/**
 * 把当前库**一致地**导出一份到 `file`。
 *
 * 为什么用 `VACUUM INTO` 而不是复制文件：库开着 WAL，直接拷 `bandi.db` 会漏掉还在 `-wal` 里
 * 没落盘的事务，拷出来的是一份"旧库"。`VACUUM INTO` 由 SQLite 自己保证快照一致，
 * 而且顺带压实（备份文件通常比原库小）。
 * 目标文件必须不存在 —— 调用方用时间戳命名，重复了就让 SQLite 报错，别覆盖旧备份。
 */
