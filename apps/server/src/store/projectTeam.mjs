/* store/projectTeam.mjs —— 项目团队：成员 / 协调人 / 团队会话。
 * 2026-12-11 由 store/groups.mjs 改写（Phase 3 数据模型收敛）。
 *
 * 用户口径（2026-12-11）：「群和项目其实是一个概念，群只是项目成员集体会话的一个体现」。
 * 所以这里**没有「群」这个实体**：
 *   · `project_members`            —— 项目成员（**实时真源**，不再往会话里拷快照）
 *   · `projects.coordinatorPersonaId` —— 协调人（原「群助手」）
 *   · `kind='group'` + `projectId` 的会话 —— 团队会话（一次任务一段）
 *
 * 为什么不再拷快照：以前 thread_members 是"建会话那一刻的成员"，于是拉人/退人之后，
 * dispatch 读到的名单跟项目详情对不上（两处事实）。现在只有一个真源，读到什么就是什么。
 *
 * SQL 只在 store/ 目录内。
 */

import { db, newId, nowIso } from './db.mjs';
import { LOCAL_USER, getConversation, purgeConversation } from './conversations.mjs';
import { activeRun } from './runs.mjs';
import { getPersona } from './personas.mjs';

/* ------------------------------------------------------------- 成员 / 协调人 */

/** 项目成员（实时真源）。 */

export function listProjectMembers(projectId) {
  return db
    .prepare(
      `SELECT pm.personaId, pm.joinedAt, p.name, p.role, p.roleKey, p.runtime, p.sandbox, p.cwd, p.model, p.instructions, p.rootDirs
         FROM project_members pm JOIN personas p ON p.id = pm.personaId
        WHERE pm.projectId = ? ORDER BY pm.joinedAt, p.name`,
    )
    .all(projectId);
}

export function isProjectMember(projectId, personaId) {
  return !!db
    .prepare('SELECT 1 AS x FROM project_members WHERE projectId = ? AND personaId = ?')
    .get(projectId, personaId);
}

/**
 * 把项目投影成「团队」。
 *
 * 形状沿用原来的「群」（`id` / `title` / `assistantPersonaId` / `members`），
 * 让 dispatch、任务卡、前端这些读者只认一套字段；`projectId` 与 `id` 相同 ——
 * 团队的身份就是项目本身，没有第二套 id。
 */

export function getProjectTeam(projectId) {
  const p = db
    .prepare('SELECT id, name, coordinatorPersonaId, builtIn, createdAt, updatedAt FROM projects WHERE id = ?')
    .get(projectId) ?? null;
  if (!p) return null;
  return {
    id: p.id,
    projectId: p.id,
    title: p.name,
    assistantPersonaId: p.coordinatorPersonaId ?? null,
    coordinatorPersonaId: p.coordinatorPersonaId ?? null,
    builtIn: p.builtIn,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
    // 项目在 = 团队在。团队会话解散（项目被删）之后项目行本身也没了，所以这里恒为 null；
    // 保留字段是为了让「群已解散」那类判断读起来不变。
    dissolvedAt: null,
    members: listProjectMembers(p.id),
  };
}

/**
 * 所有项目的团队（喂 `/api/state`）。
 *
 * 跟以前 `listGroups` 同一条规矩：**零成员的也列**（没人不代表项目不存在），
 * `lastActiveAt` 给前端排序 —— 有团队会话看最近一段，没有就看项目自己的 updatedAt。
 */

export function listProjectTeams() {
  return db
    .prepare(
      `SELECT p.id, p.name AS title, p.coordinatorPersonaId AS assistantPersonaId,
              p.builtIn, p.createdAt, p.updatedAt,
              (SELECT COUNT(*) FROM project_members m WHERE m.projectId = p.id) AS memberCount,
              (SELECT MAX(c.updatedAt) FROM conversations c WHERE c.projectId = p.id AND c.kind = 'group') AS lastActiveAt
         FROM projects p
        ORDER BY p.builtIn ASC,
                 COALESCE((SELECT MAX(c.updatedAt) FROM conversations c WHERE c.projectId = p.id AND c.kind = 'group'), p.updatedAt) DESC`,
    )
    .all()
    .map((t) => ({ ...t, projectId: t.id }));
}

/** 协调人是这个人的项目（删员工前的拦截用）。 */

export function projectsWhereCoordinator(personaId) {
  return db.prepare('SELECT id, name FROM projects WHERE coordinatorPersonaId = ?').all(personaId);
}

/**
 * 改协调人。协调人必须先是项目成员 —— 与旧「群助手得先是群里的人」同一条约束，
 * 调用方（路由）负责校验，这里只在落库时把人补进成员表，避免出现"协调人不在名单里"。
 */

export function setProjectCoordinator(projectId, personaId) {
  const ts = nowIso();
  db.exec('BEGIN');
  try {
    db.prepare('UPDATE projects SET coordinatorPersonaId = ?, updatedAt = ? WHERE id = ?').run(personaId || null, ts, projectId);
    if (personaId) {
      db.prepare('INSERT OR IGNORE INTO project_members (projectId, personaId, joinedAt) VALUES (?, ?, ?)')
        .run(projectId, personaId, ts);
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

/** 项目加人：落名单，并给项目的**每一段团队会话**补这条人的背景水位线。 */

export function addProjectMembers(projectId, personaIds = []) {
  const ts = nowIso();
  const sessions = db.prepare("SELECT id FROM conversations WHERE projectId = ? AND kind = 'group'").all(projectId);
  db.exec('BEGIN');
  try {
    const ins = db.prepare('INSERT OR IGNORE INTO project_members (projectId, personaId, joinedAt) VALUES (?, ?, ?)');
    for (const pid of personaIds) ins.run(projectId, pid, ts);
    for (const s of sessions) for (const pid of personaIds) seedMemberWatermark(s.id, pid);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return listProjectMembers(projectId);
}

/** 项目踢人：名单 + 他在这个项目各段团队会话里的会话/水位线一起清（再拉回来是干净的开始）。 */

export function removeProjectMember(projectId, personaId) {
  const sessions = db.prepare("SELECT id FROM conversations WHERE projectId = ? AND kind = 'group'").all(projectId);
  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM project_members WHERE projectId = ? AND personaId = ?').run(projectId, personaId);
    for (const s of sessions) {
      db.prepare('DELETE FROM member_sessions WHERE threadId = ? AND personaId = ?').run(s.id, personaId);
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

/* ------------------------------------------------------------- 团队会话 */

/**
 * 落一段团队会话（**事务由调用方管**）。
 *
 * 标题/协调人从项目上取，成员**不拷**（实时读 project_members）。
 * 每个成员补一条背景水位线：让刚进团队的人能读到最近 20 条作为背景，
 * 而不是把整段历史灌进 prompt；刚建的会话没有消息，自然就是 0。
 */

export function createTeamSessionInTx(projectId) {
  const p = db.prepare('SELECT id, name, coordinatorPersonaId FROM projects WHERE id = ?').get(projectId);
  if (!p) return null;
  const ts = nowIso();
  const id = newId('c');
  /* 参数与列逐位对齐：
     id, title, personaId=''(字面量：团队会话不带 personaId), ownerPersonaId=NULL,
     ownerUserId, kind='group'(字面量), projectId, sessionId=NULL, status, createdAt, updatedAt */
  db.prepare(
    `INSERT INTO conversations
       (id, title, personaId, ownerPersonaId, ownerUserId, kind, projectId, sessionId, status, createdAt, updatedAt)
     VALUES (?, ?, '', NULL, ?, 'group', ?, NULL, 'pending', ?, ?)`,
  ).run(id, p.name, LOCAL_USER.id, projectId, ts, ts);
  for (const m of listProjectMembers(projectId)) seedMemberWatermark(id, m.personaId);
  return getConversation(id);
}

/** 给项目开一段新团队会话（项目页「发消息」走这里）。项目不存在 → null。 */

export function createTeamConversation(projectId) {
  const p = db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId);
  if (!p) return null;
  const conv = createTeamSessionInTx(projectId);
  // 发起新会话 = 明确要用这个团队，把整项目的「不显示」一起撤掉
  // （跟 hideConversation 的团队级隐藏对称：藏是一起藏，回是一起回）
  db.prepare("UPDATE conversations SET hiddenAt = NULL WHERE projectId = ? AND kind = 'group'").run(projectId);
  return conv;
}

/**
 * 复用项目下**一个字都没发**的空团队会话（2026-12-10 用户实报「点击发起会话，出现多个群记录」）：
 * 「新会话」连点会一串空壳。有空的就直接拿它，没有才落新段。
 */

export function reuseEmptyTeamConversation(projectId) {
  const row = db
    .prepare(
      `SELECT c.id FROM conversations c
        WHERE c.projectId = ? AND c.kind = 'group' AND c.dissolvedAt IS NULL
          AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.conversationId = c.id)
        ORDER BY c.createdAt DESC LIMIT 1`,
    )
    .get(projectId);
  if (!row) return null;
  db.prepare("UPDATE conversations SET hiddenAt = NULL WHERE projectId = ? AND kind = 'group'").run(projectId);
  return getConversation(row.id);
}

/** HTTP 入口用：先复用空会话，没有再落新段。 */

export function ensureTeamConversation(projectId) {
  return reuseEmptyTeamConversation(projectId) ?? createTeamConversation(projectId);
}

/** 这个项目下的所有团队会话（新的在前）—— 聊天记录抽屉 / 回执找会话用它 */

export function listProjectSessions(projectId) {
  return db
    .prepare("SELECT * FROM conversations WHERE projectId = ? AND kind = 'group' ORDER BY updatedAt DESC")
    .all(projectId);
}

/** 这个项目的团队会话（新的在前，含已解散）里最近一段 */

export function latestProjectSession(projectId) {
  return listProjectSessions(projectId)[0] ?? null;
}

/**
 * 项目删除 / 团队结束：**不抹聊天记录**，只给每一段团队会话打 `dissolvedAt`。
 *
 * 与旧 `dissolveGroup` 同一个原则：解散不等于删档 —— 消息留在消息列表里，只读。
 * 成员名单不在这里清（项目行马上要被删，级联删 project_members 由 deleteProject 做）。
 */

export function dissolveProjectTeam(projectId) {
  const ts = nowIso();
  const sessions = db.prepare("SELECT id FROM conversations WHERE projectId = ? AND kind = 'group'").all(projectId);
  db.exec('BEGIN');
  try {
    for (const s of sessions) {
      db.prepare('DELETE FROM member_sessions WHERE threadId = ?').run(s.id);
      db.prepare(
        `UPDATE conversations
            SET dissolvedAt = COALESCE(dissolvedAt, ?), status = 'pending', updatedAt = ?
          WHERE id = ?`,
      ).run(ts, ts, s.id);
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return sessions.length;
}

/**
 * 清掉一个项目团队的全部历史（「删除并清空聊天记录」）：所有段的消息、运行记录一起抹。
 *
 * 只接受**已解散**的团队（会话 `dissolvedAt` 非空）；有任何一段还在跑就拒绝
 * （父级还在干活就先别拆房子）。
 */

export function purgeTeamHistory(projectId) {
  const sessions = db.prepare("SELECT id, dissolvedAt FROM conversations WHERE projectId = ? AND kind = 'group'").all(projectId);
  if (!sessions.length) return { ok: false, why: 'not-found', runId: null, changes: 0 };
  if (!sessions.every((s) => s.dissolvedAt)) return { ok: false, why: 'not-dissolved', runId: null, changes: 0 };
  for (const s of sessions) {
    const running = activeRun(s.id);
    if (running) return { ok: false, why: 'running', runId: running.id, changes: 0 };
  }
  let changes = 0;
  db.exec('BEGIN');
  try {
    for (const s of sessions) changes += purgeConversation(s.id);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return { ok: true, why: null, runId: null, changes };
}

/* ------------------------------------------------------------- 会话读者 */

/** 一段会话的成员（团队会话读项目成员；单聊不登记，成员就是对面那个人）。 */

export function listConversationMembers(threadId) {
  const conv = db.prepare('SELECT id, kind, projectId, personaId FROM conversations WHERE id = ?').get(threadId) ?? null;
  if (!conv || conv.kind !== 'group') return [];
  if (!conv.projectId) return [];
  return listProjectMembers(conv.projectId);
}

/** 团队会话的协调人（跑协调人时要它的 runtime/沙箱等配置） */

export function getCoordinatorPersona(threadId) {
  const conv = db.prepare('SELECT kind, projectId FROM conversations WHERE id = ?').get(threadId) ?? null;
  if (!conv || conv.kind !== 'group' || !conv.projectId) return null;
  const pid = db.prepare('SELECT coordinatorPersonaId FROM projects WHERE id = ?').get(conv.projectId)?.coordinatorPersonaId;
  return pid ? getPersona(pid) : null;
}

/* --------------------------------------- 每个成员自己的会话状态（member_sessions） */

/**
 * 新成员的背景水位线：不是从 0 开始，让他能读到"最近 backfill 条"作为背景，
 * 但不会把整段历史灌进他的 prompt。
 */

export function seedMemberWatermark(threadId, personaId, { backfill = 20 } = {}) {
  const row = db
    .prepare(
      `SELECT COALESCE(MIN(rowid), 0) AS rid FROM (
         SELECT rowid FROM messages WHERE conversationId = ? ORDER BY rowid DESC LIMIT ?
       )`,
    )
    .get(threadId, backfill);
  setMemberWatermark(threadId, personaId, row?.rid ?? 0);
  return true;
}

/** 某个成员在某个作用域里的 runtime 会话 id */

export function getMemberSession(threadId, personaId, scope = '') {
  return (
    db
      .prepare('SELECT * FROM member_sessions WHERE threadId = ? AND personaId = ? AND scope = ?')
      .get(threadId, personaId, scope) ?? null
  );
}

/**
 * 写回某个成员在某个作用域里的 runtime 会话 id。
 *
 * `family` 记账这个 id 是**哪个运行时族**给的：换族之后这个 id 在对面那个 CLI 里
 * 根本不存在（两家的会话存储互不相通），所以必须记下来（见 runs.mjs 的 resumeId）。
 * 不传 family 时**保留原来的值** —— 别把已有记录降级成"不知道"。
 */

export function setMemberSession(threadId, personaId, sessionId, scope = '', family = '') {
  const has = !!(sessionId && String(sessionId).trim());
  /*
   * 上下文轮换（2026-11-11）：传空 sessionId = 作废这段 CLI 会话。起点一并清掉 ——
   * 下一轮 firstTime 重开会重新记 startedAt，预算从零算。
   */
  if (!has) {
    db.prepare('UPDATE member_sessions SET sessionId = NULL, startedAt = NULL WHERE threadId = ? AND personaId = ? AND scope = ?')
      .run(threadId, personaId, scope);
    return;
  }
  db.prepare(
    `INSERT INTO member_sessions (threadId, personaId, scope, sessionId, lastSeenRowid, family, startedAt) VALUES (?, ?, ?, ?, 0, ?, ?)
     ON CONFLICT(threadId, personaId, scope) DO UPDATE SET
       sessionId = excluded.sessionId,
       family    = COALESCE(NULLIF(excluded.family, ''), member_sessions.family),
       startedAt = COALESCE(member_sessions.startedAt, excluded.startedAt)`,
  ).run(threadId, personaId, scope, sessionId, family ?? '', nowIso());
}

export function setMemberWatermark(threadId, personaId, rowid, scope = '') {
  db.prepare(
    `INSERT INTO member_sessions (threadId, personaId, scope, sessionId, lastSeenRowid) VALUES (?, ?, ?, NULL, ?)
     ON CONFLICT(threadId, personaId, scope) DO UPDATE
       SET lastSeenRowid = MAX(member_sessions.lastSeenRowid, excluded.lastSeenRowid)`,
  ).run(threadId, personaId, scope, rowid);
}
