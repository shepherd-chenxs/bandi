/* store/conversations.mjs —— 2026-10-22 由 store.mjs 按域拆出。SQL 只在 store/ 目录内。 */

import { db, newId, nowIso } from './db.mjs';
import { activeRun } from './runs.mjs';
import { getPersona, purgePersonaHistory } from './personas.mjs';
import { listConversationMembers, purgeTeamHistory } from './projectTeam.mjs';
import { addMessage } from './messages.mjs';
import { createWorkflowRun } from './workflows.mjs';
import { detachConversationFromTasks } from './projectTasks.mjs';
import { emitConv } from '../events.mjs';

export function setConversationSandbox(id, sandbox) {
  const prev = getConversation(id)?.sandbox ?? null;
  const next = sandbox || null;
  db.prepare('UPDATE conversations SET sandbox = ? WHERE id = ?').run(next, id);
  /*
   * 覆盖真的变了 → 作废这条会话的**全部成员会话**（2026-11-13，与员工权限档同理）：
   * 覆盖每轮 spawn 都按新值传（CLI 侧立刻生效），但旧 CLI 会话的记忆里堆着旧档下的
   * 失败结论（"命令被拒"、"连不上"）—— 不清的话模型 --resume 续上来，把旧账当现状
   * 复述，权限升了也"还是连不上"。
   */
  if (prev !== next) db.prepare('DELETE FROM member_sessions WHERE threadId = ?').run(id);
  return getConversation(id);
}

/**
 * 会话级模型覆盖 —— 和上面的 sandbox 是同一个模式。
 *
 * 场景：这个会话想临时换个模型试试，不想动员工的默认绑定（也不想改完忘了改回来）。
 * 有值 = 只在这个会话里生效，null = 跟随员工默认（或 CLI 自己的默认模型）。
 *
 * 为什么不用"员工详情页那一个绑定"解决：绑定是**长期**的，改它等于把这个人的默认改了。
 * 而"这一轮换个模型看看"是个**临时**决定，绑定表达不了。
 * 派活时取 `会话 ?? 员工`（每次派活重新读，所以改完下一轮就生效）。
 */

export function ensureExecConversation({ personaId, scope, title, projectId = null }) {
  const persona = getPersona(personaId);
  if (!persona) return null;
  const existing =
    db
      .prepare("SELECT * FROM conversations WHERE kind = 'exec' AND personaId = ? AND execScope = ?")
      .get(personaId, scope) ?? null;
  if (existing) {
    const t = title || existing.title;
    if (t !== existing.title || (projectId && projectId !== existing.projectId)) {
      db.prepare('UPDATE conversations SET title = ?, projectId = ?, updatedAt = ? WHERE id = ?')
        .run(t, projectId ?? existing.projectId, nowIso(), existing.id);
    }
    return getConversation(existing.id);
  }
  const ts = nowIso();
  const row = {
    id: newId('c'),
    title: title || '（工单）',
    personaId,
    projectId,
    execScope: scope,
  };
  db.prepare(
    `INSERT INTO conversations (id, title, personaId, sessionId, status, kind, projectId, execScope, createdAt, updatedAt)
     VALUES (?, ?, ?, NULL, 'pending', 'exec', ?, ?, ?, ?)`,
  ).run(row.id, row.title, row.personaId, row.projectId, row.execScope, ts, ts);
  return getConversation(row.id);
}

/**
 * 一个 execScope（如 `task:pt-xxx`）下的**全部**工单会话（2026-11-22，事实账按卡归集）。
 *
 * `ensureExecConversation` 是"这个人 × 这个 scope"的一条 —— 卡改派给另一个人就会再开一条，
 * 于是同一张卡的轮次散在多条会话里。按卡归集要的是**不管执行人是谁**的全部：按 scope 反查。
 */
export function listConversationsByExecScope(scope) {
  return db
    .prepare("SELECT * FROM conversations WHERE kind = 'exec' AND execScope = ? ORDER BY updatedAt DESC")
    .all(scope);
}

/** 这个员工手上正在跑几件（每人并发上限靠它） */

export function setConversationModel(id, model) {
  db.prepare('UPDATE conversations SET model = ? WHERE id = ?').run(model || null, id);
  return getConversation(id);
}


/**
 * 项目：**"在哪儿干活"的载体**。
 *
 * 原来只有 `personas.cwd` 一个字段 —— 六个员工全指着同一个目录，看着是对的，
 * 但一有第二个项目就会**安静地改错地方**。项目把"在哪儿干活"变成一个可命名、
 * 可复用、可写约定的实体：会话和流程都挂在项目上，派活时用项目的目录。
 *
 * extraRoots: JSON 数组，额外可读/可写的根目录（配合沙箱的 writable_roots）。
 * note: 这个项目的规矩（构建命令、不许动什么…），以后作为约定注入指令。
 */

export function ensureConversationForPersona(personaId) {
  const persona = getPersona(personaId);
  if (!persona) return null;

  const existing =
    db
      .prepare("SELECT * FROM conversations WHERE personaId = ? AND kind = 'direct' ORDER BY updatedAt DESC LIMIT 1")
      .get(personaId) ?? null;
  if (existing) return existing;

  return createConversation({ title: `和 ${persona.name}`, personaId });
}


export function listConversations() {
  return db
    .prepare(
      `SELECT c.*, p.name AS personaName, p.runtime AS runtime,
              CASE WHEN c.kind = 'group'
                   THEN (SELECT COUNT(*) FROM project_members pm WHERE pm.projectId = c.projectId)
                   ELSE 0 END AS memberCount,
              (SELECT COUNT(*) FROM messages m WHERE m.conversationId = c.id) AS messageCount,
              (SELECT m.text FROM messages m WHERE m.conversationId = c.id
                ORDER BY m.createdAt DESC, m.rowid DESC LIMIT 1) AS lastMessage
         FROM conversations c LEFT JOIN personas p ON p.id = c.personaId
        WHERE c.hiddenAt IS NULL
        ORDER BY c.updatedAt DESC`,
    )
    .all();
}


export function getConversation(id) {
  const row =
    db
      .prepare(
        `SELECT c.*, p.name AS personaName, p.instructions AS personaInstructions,
                p.runtime AS runtime, p.sandbox AS personaSandbox, p.cwd AS personaCwd,
                p.model AS personaModel, p.rootDirs AS personaRootDirs,
                CASE WHEN c.kind = 'group'
                     THEN (SELECT pj.coordinatorPersonaId FROM projects pj WHERE pj.id = c.projectId)
                     ELSE NULL END AS coordinatorPersonaId
           FROM conversations c LEFT JOIN personas p ON p.id = c.personaId
          WHERE c.id = ?`,
      )
      .get(id) ?? null;
  if (!row) return null;
  // 团队会话的成员**实时读项目成员**（不再有会话级快照）；1:1 的"成员"就是对面那个人
  row.members = row.kind === 'group' ? listConversationMembers(id) : [];
  return row;
}

/* ------------------------------------------------------------------ 群聊 */

/** 当前用户（还没有账号体系，先当成一个固定的人） */

export const LOCAL_USER = { id: 'local-user', name: '我' };

/**
 * 建群。
 * - ownerUserId：创建人（人）。解散群、改名这类事将来归他。
 * - assistantPersonaId：群助手（agent）。没人被 @ 时由他接话。
 * - personaId 写空串：**群不该带 personaId**。以前写成群助手，导致
 *   「点员工开对话」把群查了出来（已修，见 ensureConversationForPersona）。
 */

export function createConversation({ title, personaId, projectId = null }) {
  const ts = nowIso();
  /*
   * projectId（2026-12-10）：这段会话是在**哪个项目**里聊的。
   * 以前只有工单会话（exec）带 projectId，普通 1:1 会话没有 —— 于是「项目」页
   * 没法按项目把对话列出来。现在建会话时可以把项目一起写上：
   *   · 派活时 `withGroupProject` 兜底取它 → 员工就在项目目录里干活（见 dispatch.mjs）；
   *   · 项目页的左栏按它把会话挂到项目分组下面（见 projects.mjs 的 renderProjectList）。
   *
   * 没给项目 → 落到内置默认项目（2026-12-12 用户口径）。12-10 加项目维度时，
   * 「新会话」「专家详情 › 发消息」这些入口建 1:1 时没传 projectId，左栏就多出
   * 一组「未归属」的空壳。现在**任何入口**漏传都兜到默认项目，正常操作不再产生
   * 无归属会话。这里直接查库、不 import projects.mjs：那边反过来 import 本文件的
   * getConversation，会成环。
   */
  const pid =
    projectId ??
    db.prepare('SELECT id FROM projects WHERE builtIn = 1 LIMIT 1').get()?.id ??
    null;
  const row = { id: newId('c'), title, personaId, projectId: pid, sessionId: null, status: 'pending', createdAt: ts, updatedAt: ts };
  db.prepare(
    `INSERT INTO conversations (id, title, personaId, projectId, sessionId, status, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(row.id, row.title, row.personaId, row.projectId, row.sessionId, row.status, row.createdAt, row.updatedAt);
  return row;
}


export function setConversationSession(id, sessionId) {
  db.prepare('UPDATE conversations SET sessionId = ?, updatedAt = ? WHERE id = ?').run(sessionId, nowIso(), id);
}


export function setConversationStatus(id, status) {
  db.prepare('UPDATE conversations SET status = ?, updatedAt = ? WHERE id = ?').run(status, nowIso(), id);
  emitConv(id); // 起跑/收尾的状态变化也要推 —— 前端凭它把后台起的 run 接上实时流
}


export function renameConversation(id, title) {
  db.prepare('UPDATE conversations SET title = ?, updatedAt = ? WHERE id = ?').run(title, nowIso(), id);
  emitConv(id); // 改名只动左栏，但走同一条事件省一个口径
}

/* --------------------------------------------------------------- messages */

/**
 * 按 rowid 找一条消息。
 *
 * 用在哪：运行结束时写他的回话，要把回话挂到**触发他的那条评论所在的议题**下。
 * 运行记录里存的就是触发消息的 rowid（`run.watermark`），所以按它反查最省事 ——
 * 不用给 runs 表加列，也不用猜"上一条 user 消息是哪条"。
 */

export function hideConversation(id) {
  const conv = db.prepare('SELECT id, kind, projectId FROM conversations WHERE id = ?').get(id) ?? null;
  if (!conv) return false;
  /*
   * 团队会话「不显示」= **把这个团队的所有会话一起收起来**。
   *
   * 只写这一段的话，消息列表（一个团队一行、取最新那段）会立刻把上一段顶上来 ——
   * 用户看到的是"点了不显示，它还在列表里"，像是没生效。
   * 而团队会话的语义本来就是"这个团队先别占我的列表位置"，不是"藏掉某一次对话"。
   *
   * 之后团队里再来新消息 → addMessage 清掉那一段的 hiddenAt → 整行自己回来。
   */
  const ts = nowIso();
  if (conv.kind === 'group') {
    if (!conv.projectId) return db.prepare('UPDATE conversations SET hiddenAt = ? WHERE id = ?').run(ts, id).changes > 0;
    return db.prepare("UPDATE conversations SET hiddenAt = ? WHERE projectId = ? AND kind = 'group'").run(ts, conv.projectId)
      .changes > 0;
  }
  return db.prepare('UPDATE conversations SET hiddenAt = ? WHERE id = ?').run(ts, id).changes > 0;
}

/**
 * 物理抹掉**一段**会话（连同消息、成员快照、运行记录、外部引用）。
 *
 * **不管事务** —— 调用方负责 BEGIN/COMMIT：删群要在一个事务里抹掉好几段，
 * 每次进来各开一个事务的话，中间失败就会留下"删了一半"的群。
 *
 * 为什么先摘引用再删：`workflow_steps` / `workflow_tasks` / `workflow_runs` / `project_tasks`
 * 引了这段会话，但**那些行必须留着**（流程办理的结论、看板上的卡都还要看），
 * 只是不该再指向一段已经不存在的会话。硬删它们就是"删别人的东西"。
 *
 * ⚠️ 顺序陷阱：`run_events` 只能靠 `runId IN (SELECT … FROM runs …)` 定位，
 *    所以**必须排在删 `runs` 之前**。写反了 `run_events` 一行都删不掉，而且**不报错** ——
 *    这是整套 SQL 里最容易漏测的一条。
 */

export function purgeConversation(id) {
  // ① 先摘外部引用：这些行要留着，只是别再指向一段不存在的会话
  db.prepare('UPDATE workflow_steps SET conversationId = NULL WHERE conversationId = ?').run(id);
  db.prepare('UPDATE workflow_tasks SET conversationId = NULL WHERE conversationId = ?').run(id);
  // 实测恒为 NULL（createWorkflowRun 从不传 threadId），仍然写一条防御
  db.prepare('UPDATE workflow_runs SET threadId = NULL WHERE threadId = ?').run(id);
  // 卡上的会话引用：走 project_tasks 自己的写入口（见 detachConversationFromTasks）
  detachConversationFromTasks(id);

  // ② 运行侧：run_events 靠 runId 子查询，**必须在删 runs 之前**
  db.prepare('DELETE FROM run_events WHERE runId IN (SELECT id FROM runs WHERE conversationId = ?)').run(id);
  db.prepare('DELETE FROM runs WHERE conversationId = ?').run(id);

  // ③ 会话自己的从属行
  db.prepare('DELETE FROM messages WHERE conversationId = ?').run(id);
  db.prepare('DELETE FROM member_sessions WHERE threadId = ?').run(id);

  // ④ 最后删会话本身
  return db.prepare('DELETE FROM conversations WHERE id = ?').run(id).changes;
}

/**
 * 删一段会话（「删除并清空聊天记录」也走这里）。
 *
 * 三种分派：
 *   · **已解散的团队会话** → 删的是"这个团队的全部历史"（`purgeTeamHistory`，一段段删没有意义）；
 *   · **员工已删的单聊** → 删的是"这个人的全部历史"（`purgePersonaHistory`）；
 *   · 其余 → 删这一段；团队会话删完把同项目其它段一起「不显示」（入口消失，记录还在抽屉里）。
 *
 * 还在跑的、工单会话（`exec`）一律拒绝 —— 前者比让用户多点一步更糟，后者删了会断掉追溯。
 */
export function deleteConversation(id) {
  // ⚠️ dissolvedAt / personaId 必须一起取：它们决定"删这一段"还是"整档清空"（2026-10-20 真踩过：
  //    SELECT 里漏了 dissolvedAt → 分派分支永远不生效，"群行还在"的锅查了好一阵）
  const conv = db.prepare('SELECT id, kind, projectId, personaId, dissolvedAt FROM conversations WHERE id = ?').get(id) ?? null;
  if (!conv) return { ok: false, why: 'not-found', runId: null, changes: 0 };
  /*
   * 2026-10-20 用户要求：**群聊也能删**（和单聊同一套右键菜单）。
   * 仍然拒绝工单会话（`exec`）：那是流程 / 任务卡自动建的记录，
   * 从"消息"里删掉会让流程那头的追溯断线 —— 要清理请去流程/任务卡里删任务。
   */
  if (conv.kind !== 'direct' && conv.kind !== 'group') {
    return { ok: false, why: 'not-deletable', runId: null, changes: 0 };
  }
  // 已解散的团队：删的是"这个团队的全部历史"（见 purgeTeamHistory 的注释）
  if (conv.kind === 'group' && conv.dissolvedAt) {
    if (conv.projectId) return purgeTeamHistory(conv.projectId);
    // 极老数据：解散时还没迁出项目 id，认不出同团队的其它段 —— 清这一段自己
    const running = activeRun(id);
    if (running) return { ok: false, why: 'running', runId: running.id, changes: 0 };
    db.exec('BEGIN');
    try {
      const changes = purgeConversation(id);
      db.exec('COMMIT');
      return { ok: true, why: null, runId: null, changes };
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
  // 员工已删的单聊：删的是"这个人的全部历史"（见 purgePersonaHistory 的注释）
  if (conv.kind === 'direct' && conv.personaId && !db.prepare('SELECT id FROM personas WHERE id = ?').get(conv.personaId)) {
    return purgePersonaHistory(conv.personaId);
  }

  // 还在跑的不能删：静默终止一个正在干活的 agent 比让用户多点一步更糟（PRD 规则 7）
  const running = activeRun(id);
  if (running) return { ok: false, why: 'running', runId: running.id, changes: 0 };

  // `node:sqlite` 的 DatabaseSync **没有** db.transaction()，所以手写 BEGIN/COMMIT
  let changes = 0;
  db.exec('BEGIN');
  try {
    changes = purgeConversation(id);
    /*
     * 活群删一段后，**把这个群其余段一起收起来**（2026-10-23 用户拍板）。
     *
     * 群是「一次任务一段」：删掉当前段后群里往往还有更早的段，消息列表（一个群一行、
     * 取最新段）会把上一段顶上来 —— 用户看到的是"点了删除，行还在"，得一段段删完
     * 入口才消失，跟直觉拧着。删除的语义就该是"这个群从我列表里走"，跟「不显示」
     * 同一个口径：其余段打 hiddenAt（物理删除的只有当前这一段），聊天记录抽屉仍能
     * 找回；群里再来新消息（新段 hiddenAt 为空）入口自己回来 —— 和 hideConversation
     * 的"新消息顶回来"是同一条路。
     */
    if (conv.kind === 'group' && conv.projectId) {
      db.prepare("UPDATE conversations SET hiddenAt = ? WHERE projectId = ? AND kind = 'group' AND id != ?")
        .run(nowIso(), conv.projectId, id);
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return { ok: true, why: null, runId: null, changes };
}

/**
 * 「不显示」的会话（聊天记录抽屉用）。
 *
 * 团队会话的「不显示」是**整个团队一起藏**（见 hideConversation），所以这里按会话列出时
 * 一个团队只会看到最新那段；这是有意为之 —— 与消息列表"一个团队一行"保持同一口径。
 */

export function listHiddenConversations() {
  return db
    .prepare(
      // 跟 listConversations 一样带上最后一句：聊天记录抽屉要靠它做预览，
      // 少了它隐藏会话在抽屉里就只剩"标题 / 还没聊过"，跟列表里的样子对不上
      `SELECT c.*, p.name AS personaName,
              (SELECT COUNT(*) FROM messages m WHERE m.conversationId = c.id) AS messageCount,
              CASE WHEN c.kind = 'group'
                   THEN (SELECT COUNT(*) FROM project_members pm WHERE pm.projectId = c.projectId)
                   ELSE 0 END AS memberCount,
              (SELECT m.text FROM messages m WHERE m.conversationId = c.id
                ORDER BY m.createdAt DESC, m.rowid DESC LIMIT 1) AS lastMessage
         FROM conversations c LEFT JOIN personas p ON p.id = c.personaId
        WHERE c.hiddenAt IS NOT NULL
        ORDER BY c.updatedAt DESC`,
    )
    .all()
    .map((c) => ({ ...c, hidden: true }));
}

/* ------------------------------------------------- 每个成员自己的会话状态 */

