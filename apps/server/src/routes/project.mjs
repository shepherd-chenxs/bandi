/* routes/project.mjs —— 2026-10-22 由 server.mjs 按域拆出，handler 逻辑原样搬运。
 * 主分发顺序（先匹配先赢）见 ./chain.mjs 的 CHAIN。 */

import fs from 'node:fs';
import path from 'node:path';
import { sendJson, fail, readBody, readRawBody } from '../http.mjs';
import * as store from '../store.mjs';
import * as auth from '../auth.mjs';
import { dispatchToThread } from '../dispatch.mjs';
import { projectTasks, allTasks, createProjectTask, updateProjectTask, startProjectTask, afterMerged, upsertRepoCard, withTaskUserNames } from '../project-tasks.mjs';
import * as schedules from '../schedules.mjs';
import * as runs from '../runs.mjs';
import * as git from '../git-repos.mjs';
import * as experts from '../experts.mjs';
import { verifyRunCredential } from '../agent-auth.mjs';
// 岗位权限（2026-11-11）：运行钥匙能改哪些卡，除了归属还要看岗位有没有 card.advance
import { can } from '../roles.mjs';
// 中文被 shell 压成问号（2026-11-12 实报）：卡评论区和建卡通道同一套判据
import { looksMangled, mangledMessage } from '../text-guard.mjs';
import { ATT_MAX, safeName, validateAtts, uploadsRoot } from './conversation.mjs';

/**
 * 项目主页的聚合（2026-12-04）：**一次请求**把这个项目"现在有几摊活在跑"画完。
 *
 * 为什么不让前端自己拼三四个接口：项目页一开就同时要任务统计、流程实例、群、定时任务，
 * 四个请求各自鉴权、各自出错，页面就会一块一块地跳。这里合成一份，只读、不写。
 *
 * 口径（与看板同源，别再另算一套）：
 *   · 任务数 / 各列 / 阻塞 / 待验收 —— 全部取自 `projectTasks()` 的 board；
 *   · 流程实例 total = `board.flow_count`（= 这个项目下的实例数，不是看板行数）；
 *   · 实例的进行中 / 待验收 / 卡住 **按实例分、且三档互斥**（见下面 tally）——
 *     2026-12-05 之前 total 按实例、失败按步，页面上就出现了"实例 4 · 卡住 2"的怪组合。
 *   · 只给统计，不带明细：这一页是四张统计卡的入口，明细在各页面里（见 return 处的说明）。
 */
function projectOverview(p) {
  const board = projectTasks(p);
  if (!board) return null;

  const flowRows = (board.rows ?? []).filter((r) => r.source === 'flow');

  /*
   * 实例卡的三档（2026-12-05 修口径）：**按实例、且三档互斥**。
   *
   * 上一版 total 按实例数、failed 按**步**数，于是项目页上出现过"流程实例 4"、
   * 副行写"卡住 2"这种一眼自相矛盾的组合（4 条里怎么还能有 2 处？）。
   * 现在一个实例只落一档，优先级：有步卡住 → 卡住；否则有待验收 → 待验收；
   * 否则实例还在跑 → 进行中。三档加起来 ≤ total，跟卡片上的大数字对得上。
   */
  const byRun = new Map();
  for (const r of flowRows) {
    if (!r.flow_id) continue;
    const list = byRun.get(r.flow_id) ?? [];
    list.push(r);
    byRun.set(r.flow_id, list);
  }
  const tally = { doing: 0, review: 0, stuck: 0 };
  for (const rows of byRun.values()) {
    const hasStep = (s) => rows.some((r) => r.status === s);
    if (hasStep('failed') || hasStep('blocked')) tally.stuck += 1;
    else if (hasStep('review')) tally.review += 1;
    else if (rows.some((r) => r.flow_status === 'doing')) tally.doing += 1;
  }

  // 项目就是团队（2026-12-11）：成员/协调人直接从项目上读
  const team = store.getProjectTeam(p.id);
  const group = team
    ? { id: team.id, title: team.title, memberCount: team.members.length, coordinatorPersonaId: team.assistantPersonaId }
    : null;

  /*
   * 定时任务：归属写在 `config.projectId`（没有独立列）。
   * **未关联项目的不出现在这里**（那是全局的自动化，不属于任何项目）——
   * 所以各项目页加起来可能少于定时任务页的总数，这不是漏。
   */
  const schedulesOf = store
    .listSchedules()
    .map((j) => ({ job: j, cfg: schedules.parseConfig(j) }))
    .filter(({ cfg }) => cfg?.projectId === p.id)
    .map(({ job: j }) => ({
      id: j.id,
      name: j.name,
      enabled: !!j.enabled,
      text: schedules.describeRepeat(j),
      lastStatus: j.lastStatus ?? null,
      lastRunAt: j.lastRunAt ?? null,
      lastSummary: j.lastSummary ?? null,
      lastError: j.lastError ?? null,
    }));

  return {
    project: { id: p.id, name: p.name ?? '', root: p.root ?? '' },
    tasks: {
      total: board.total,
      // 概览只要"每列几张"，**不要把 cards 带出去** —— board 的列里挂着完整行，
      // 一个项目几十张卡，这一份是给主页画数字用的，不是看板数据源。
      columns: (board.columns ?? []).map((c) => ({ key: c.key, label: c.label, count: c.count })),
      blocked_count: board.blocked_count,
      failed_count: board.failed_count,
      waiting_count: board.waiting_count,
      flow_count: board.flow_count,
    },
    /*
     * 只给统计，**不再带最近 N 条明细**（2026-12-05）。
     * 项目页现在只是四张统计卡的入口，明细全在各自的页面里；这里再算"最近 5 张卡 /
     * 5 条实例"就是替没人看的列表付出查询成本（实例视图每条都要点查办理记录，最贵的一段）。
     */
    runs: {
      total: board.flow_count,
      // 三档互斥（见上面 tally 的说明）；`stuck` 是 2026-12-05 从 `failed` 改的名 ——
      // 它数的是**条**卡住的实例，不是"几处失败"，旧名字会让人觉得是步数。
      doing: tally.doing,
      review: tally.review,
      stuck: tally.stuck,
    },
    group,
    schedules: schedulesOf,
  };
}

export async function handleProject(req, res, url) {
  const detail = /^\/api\/projects\/([^/]+)$/.exec(url.pathname);
  const overviewOf = /^\/api\/projects\/([^/]+)\/overview$/.exec(url.pathname);
  const tasksOf = /^\/api\/projects\/([^/]+)\/tasks$/.exec(url.pathname);
  // 团队三件套（2026-12-11，原 /api/groups/* 并入）
  const teamOf = /^\/api\/projects\/([^/]+)\/team$/.exec(url.pathname);
  const membersOf = /^\/api\/projects\/([^/]+)\/members$/.exec(url.pathname);
  const memberOne = /^\/api\/projects\/([^/]+)\/members\/([^/]+)$/.exec(url.pathname);
  const sessionsOf = /^\/api\/projects\/([^/]+)\/sessions$/.exec(url.pathname);

  if (req.method === 'GET' && url.pathname === '/api/projects') {
    return sendJson(res, 200, { projects: store.listProjects() });
  }

  /*
   * **全局任务看板**：所有项目的活铺在同一张看板上（界面入口：工作台 → 任务看板）。
   * 跟下面那个项目看板是**同一个机制** —— 行怎么算、列怎么分都共用 `project-tasks.mjs` 的
   * `board()`，这里只是换个范围取行。全局多两件事：每行带 `project_id` / `project_name`，
   * 以及**没挂项目的活也收**（`project_name` = 「未归属」）。
   * 前端 `openTaskBoard()` 消费它；项目详情页消费下面那个。
   */
  if (req.method === 'GET' && url.pathname === '/api/tasks') {
    return sendJson(res, 200, allTasks());
  }

  /*
   * **项目主页的聚合数据**（2026-12-04）：任务统计 + 最近 5 张卡 + 流程实例 + 群 + 定时任务。
   * 界面是 `renderProjDetail`（右侧详情）。老接口 `/tasks` 一个字节没动 —— 看板还在吃它。
   */
  if (req.method === 'GET' && overviewOf) {
    const p = store.getProject(decodeURIComponent(overviewOf[1]));
    if (!p) return fail(res, 404, 'E2023', '项目不存在');
    return sendJson(res, 200, projectOverview(p));
  }

  /*
   * 一个项目的**任务看板**：流程的每一次办理 + 手工建的任务，各一张卡（聊天会话不进任务行）。
   * 这是**平台的一等功能**（项目 → 任务），不是某个插件的私有接口 ——
   * 界面在「项目」详情页里（[项目] → 点一行进去），插件只是另一个消费者。
   */
  if (req.method === 'GET' && tasksOf) {
    const p = store.getProject(decodeURIComponent(tasksOf[1]));
    if (!p) return fail(res, 404, 'E2023', '项目不存在');
    return sendJson(res, 200, projectTasks(p));
  }

  // 在某一列点「＋」建一张手工卡（可选：建完立刻派给某个数字员工）
  if (req.method === 'POST' && tasksOf) {
    const p = store.getProject(decodeURIComponent(tasksOf[1]));
    if (!p) return fail(res, 404, 'E2024', '项目不存在');
    const body = await readBody(req);
    /*
     * 数字员工经**通用接口**建卡时也把身份记下来（2026-10-24）：有的员工不走"工作证"专用口
     * （routes/agent-cards.mjs），直接调这个口 —— 带了运行钥匙（进程环境变量 BANDI_RUN_TOKEN）
     * 就认下他是谁、记下他建卡时所在的会话，卡片回执（notifyCardOwner）才有"该通知谁"的依据。
     * 人从浏览器建卡没有钥匙 → 两列留空，行为与从前一字不差。
     */
    /* 中文被 shell 压成问号（2026-11-12 实报）：走这条口的员工也会中招（同一个 PowerShell 坑），
     * 所以这里同样挡 —— 不然乱码卡只是换了个入口照旧建出来。 */
    if (looksMangled(body?.title)) return fail(res, 400, 'E2075', mangledMessage('标题', '建卡'));
    if (looksMangled(body?.description)) return fail(res, 400, 'E2075', mangledMessage('描述', '建卡'));
    /*
     * **状态只收码**（2026-11-12）：以前 `createProjectTask` 对不认识的状态**静默落回 `todo`**
     * —— 现在状态只有码，中文名写进来会被悄悄吞成「待办」（把一张「已完成」建成待办，比 400 更坏）。
     * 所以在这一层就挡：认不出 → 400，并告诉他该写哪个码。
     */
    if (body?.status != null && body.status !== '' && !store.isTaskStatus(body.status)) {
      const hit = Object.entries(store.TASK_LABEL).find(([, label]) => label === String(body.status).trim());
      return fail(
        res,
        400,
        'E2058',
        `状态只收码（idea / todo / doing / review / blocked / failed / done / cancelled），收到「${body.status}」${
          hit ? ` —— 「${body.status}」是显示名，请写 "${hit[0]}"` : ''
        }`,
      );
    }
    const cred = verifyRunCredential(req.headers['x-bandi-run-token']);
    const originRun = cred ? store.getRunRow(cred.runId) : null;
    try {
      const task = createProjectTask(p, {
        title: body.title,
        description: body.description,
        status: body.status,
        personaId: body.personaId ?? null,
        /*
         * 执行方式二选一（2026-10-26）：要么派给一个人，要么由一条流程执行。
         * `flowTemplateId` 由界面在选择「由流程执行」时带上；服务端在 createProjectTask 里
         * 校验"模板存在 + 已发布 + 没同时给人"，不靠前端自觉（接口谁都能直接调）。
         */
        flowTemplateId: body.flowTemplateId ?? null,
        // 派给真人（2026-10-31 用户概念落地）：与 personaId 同一条"执行人"格子的另一档。
        // 真人执行 = 卡挂在他名下（看板署名、筛选都认），**不起会话不派活**。
        assigneeUserId: body.assigneeUserId ?? null,
        /*
         * 团队协作（2026-11-09）：派给一个**群**办 —— 执行时现读群助手（必须是 PM 岗）承接。
         * 与上面三档互斥；群不存在 / 群助手不是 PM 会在 createProjectTask 里被 400 挡掉。
         */
        assigneeProjectId: body.assigneeProjectId ?? null,
        startNow: body.startNow === true,
        // 人手建卡也记是谁建的（2026-10-31）：登录用户是他自己，回环操作员是第一个用户
        createdByUserId: auth.actorUser(req)?.id ?? null,
        createdBy: cred?.personaId ?? null,
        creatorConvId: originRun?.conversationId ?? null,
      });
      return sendJson(res, 201, { task });
    } catch (e) {
      // 派活失败时卡已经建好了 —— 把 id 带回去，界面才能说清"卡在、但没跑起来"
      return fail(res, 400, 'E1043', String(e.message ?? e), { taskId: e.taskId ?? null });
    }
  }

  // 单张本地卡：拿**全文**（看板行里的标题/描述是截断过的 —— 卡片详情要看完整描述）。
  // 真人署名（2026-11-21 独立操作平台）：名册只下发自己，派给**别的真人**的卡在前端
  // 查不到名字 —— 执行人 / 状态改动归因由服务端补好（withTaskUserNames）。
  const taskOne = /^\/api\/projects\/tasks\/([^/]+)$/.exec(url.pathname);
  if (req.method === 'GET' && taskOne) {
    const t = store.getProjectTask(decodeURIComponent(taskOne[1]));
    return t ? sendJson(res, 200, { task: withTaskUserNames(t) }) : fail(res, 404, 'E2039', '任务不存在');
  }

  // 改一张本地卡（拖到别的列 = 改状态；也能改标题 / 描述 / **执行人**）。
  // 带 `startNow: true` ＝ 「保存并开始工作」：存完立刻派活 —— 跟建卡时那个「立即开始」同一条链路。
  //
  // **拖进「进行中」＝开工**（2026-10-17，对齐同类产品）：有执行人的卡一进「进行中」就派活，
  // 不用再点按钮。所以带 startNow 的时候要关掉那条自动路径（`autoStart: false`），
  // 否则一次保存会派两遍 —— 第二遍还会撞上"他还在跑上一条"。
  if (req.method === 'PATCH' && taskOne) {
    const id = decodeURIComponent(taskOne[1]);
    const body = await readBody(req);
    // 同一类坑（2026-11-12）：改卡也会把中文换成问号 —— 别让一张好卡被"改成看不懂"
    if (looksMangled(body?.title)) return fail(res, 400, 'E2075', mangledMessage('标题', '改卡'));
    if (looksMangled(body?.description)) return fail(res, 400, 'E2075', mangledMessage('描述', '改卡'));
    /*
     * **运行钥匙改卡**（2026-11-09 全员群实报）：项目经理在群里干活时只能"建卡 + 读台账"，
     * 想退待办/重跑/改派/取消却没有通道 —— 回话里就只剩一句 "Next: …" 然后停住，活半途而废。
     * 现在按**卡归属 + 岗位权限**放行：只改"他建的卡"或"他当群助手那张团队卡"，且岗位要有
     * 「改卡」权限（现在只有项目经理），只放行下面四样；
     * 范围、验收标准、流程归属仍归人（面板上改）。
     */
    const who = req.bandiAuth;
    if (who?.kind === 'run') {
      const runPersona = store.getPersona(who.personaId);
      const card = store.getProjectTask(id);
      if (card) {
        const team = card.assigneeProjectId ? store.getProjectTeam(card.assigneeProjectId) : null;
        const mine =
          !!runPersona &&
          can(runPersona, 'card.advance') &&
          (card.createdBy === runPersona.id || team?.assistantPersonaId === runPersona.id);
        if (!mine) {
          /*
           * **执行人「报状态」的窄门**（2026-11-21）。
           *
           * 病根：人派给员工的卡 `createdBy` 是空的（人或面板建的），`mine` 永远不成立 ——
           * 员工干完活**没有任何通道**动这张卡，只能靠回话里那行 `[完成]`。漏写一次，卡就白落
           * 「已阻塞」（实报 pt-4b6bf1ec：活干完了、代码推了、冒烟 80 项全过，就漏了那三个字）。
           * 文本约定当唯一判据，本身就是个不可靠的判据。
           *
           * 这里只开**最窄**的一扇门，三件事同时成立才放行：
           *   · 他确实是卡上的执行人（`assigneePersonaId` = 他自己）；
           *   · 请求体**只有** `status` 一个字段；
           *   · 值只能是 `review`（待验收）。
           * 于是"报状态"变成一次结构化动作，而**验收权仍在派活的人**：`done` 谁都替不了他点，
           * 描述 / 执行人 / 重跑也一个不放（那都是改卡，不是报状态）。
           */
          const onlyReport =
            !!runPersona &&
            card.assigneePersonaId === runPersona.id &&
            Object.keys(body ?? {}).length === 1 &&
            String(body?.status ?? '') === 'review';
          if (onlyReport) {
            // 放行：落到下面同一套写库路径（状态码校验 / 归因 / 状态变没变都在那儿）
          } else if (runPersona && card.assigneePersonaId === runPersona.id) {
            return fail(res, 403, 'E4034',
              '这张卡是人派给你的：你只能把它**上报成「待验收」**（PATCH {"status":"review"}，只放这一个字段）—— 改成「已完成」、改描述 / 执行人 / 重跑都归派活的人');
          } else {
            return fail(res, 403, 'E4034', '运行钥匙只能改你建的卡，或你当群助手那张团队卡的卡；别的卡请让雇主在面板上改');
          }
        }
        const allowed = new Set(['status', 'description', 'assigneePersonaId', 'startNow', 'note']);
        const bad = Object.keys(body ?? {}).filter((k) => !allowed.has(k));
        if (bad.length) {
          return fail(res, 403, 'E4034', `运行钥匙改卡只开放 状态 / 描述 / 执行人 / 重跑 / 说明（收到：${bad.join('、')}）；范围、验收、流程归属请让雇主在面板上改`);
        }
        /*
         * **验收人 = 派活人**（2026-11-11 用户定）：
         *   · 你（项目经理）派的活（卡上 createdBy = 你）→ 你验收，可以写「已完成」；
         *   · 雇主派给你的主卡（团队协作）→ 你只能提交「待验收」，**不能替雇主点完成**。
         * 补记接口里建的卡 createdBy 一定是你，所以补记可以写「已完成」——这是同一条规则。
         */
        if (String(body?.status ?? '') === 'done' && card.createdBy !== runPersona.id) {
          return fail(res, 403, 'E4034', '这张卡是雇主派的（主卡）—— 你只能提交「待验收」等雇主验收，不能替他点「已完成」');
        }
      }
    }
    try {
      const before = store.getProjectTask(id);
      /*
       * **退回也要能带理由**（2026-11-21 实报 pt-b82d3193）。
       *
       * 验收人退回卡时发的是 `{status:'todo', startNow:true, note:'证据不全…'}` —— 意图完全正确，
       * 但运行钥匙的字段白名单里没有 `note`，整条请求被 403 挡在门外。结果：他只能在群里口头说
       * "未验收通过"，卡上一个字都没留下；而执行人下一轮要重新猜"为什么被退"。
       * （实报原文：「[受阻] 运行钥匙 403，无权调用 PATCH 接口退回卡」—— 他其实有权，是字段被挡。）
       *
       * 统一在这里把 `note` 折进描述尾部：**追加，不覆盖**（显式给 description 时以 description 为准）。
       * 人和员工同一条口径 —— 手机审批传 note 以前也是被**静默丢掉**的。
       */
      if (body?.note && body.description === undefined) {
        const curDesc = String(before?.description ?? '').trim();
        const tag = ['todo', 'doing', 'blocked'].includes(String(body.status)) ? '退回' : '说明';
        body.description = `${curDesc}${curDesc ? '\n\n' : ''}---\n[${tag}] ${String(body.note).trim()}`;
      }
      // actorUser（2026-11-03 设备绑人后对设备返回归属人）→ 改状态就署到这个人头上，
      // 卡详情的「状态改动」行和"手机上批的卡是谁批的"都靠它
      const task = updateProjectTask(id, body, { autoStart: body.startNow !== true, actorUserId: auth.actorUser(req)?.id ?? null });
      if (body.startNow === true) {
        try {
          return sendJson(res, 200, { task: startProjectTask(id), started: true });
        } catch (e) {
          // 卡改好了、但没派出去：把原因说清楚，别让人以为存都没存
          return fail(res, 400, 'E1048', `存了，但没派出去：${e.message}`, { taskId: id, task });
        }
      }
      // runId 变了 = 这一下真的派出去了（不是"改了个状态"），界面据此提示"已开跑"；
      // 流程执行的卡同理：flowRunId 从无到有 = 这一下把流程发起起来了（2026-10-26）
      const started = !!(before && (
        (task.runId && task.runId !== before.runId) ||
        (task.flowRunId && task.flowRunId !== before.flowRunId)
      ));
      return sendJson(res, 200, { task, started });
    } catch (e) {
      const missing = /不存在/.test(String(e.message));
      if (e?.taskId) {
        // 拖进「进行中」但没派出去：字段存了、状态没动（见 project-tasks 里的说明）
        return fail(res, 400, 'E1049', String(e.message), { taskId: e.taskId, statusUnchanged: true });
      }
      // 带错误码的（协作卡的 E4046 那几条）：码 + 中文，UI 只显示这两样
      if (e?.code) return fail(res, 400, e.code, String(e.message ?? e));
      return sendJson(res, missing ? 404 : 400, { error: String(e.message ?? e) });
    }
  }
  if (req.method === 'DELETE' && taskOne) {
    const id = decodeURIComponent(taskOne[1]);
    const ok = store.deleteProjectTask(id);
    return ok ? sendJson(res, 200, { ok: true }) : fail(res, 404, 'E2038', '任务不存在');
  }

  /*
   * **卡片评论**（2026-10-18 建，2026-10-19 改成三档）。
   *
   * 跟 `/api/conversations/:id/messages` 的差别：
   *   ① 会话**按需建**：第一次评论才把这张卡的工单会话建出来（原来只有「开始工作」才建），
   *      所以"还没开工也能先聊"；
   *   ② 评论分**三档**（`body.mode`），档位决定"叫不叫醒他、叫醒后能不能动手"：
   *        · `note`    便签 —— 只留一句话在卡上，**不叫醒**。给自己（和将来的人）看，
   *          agent 不读、也不补投。这是同类产品 `/note` 的本意；
   *        · `discuss` 讨论 —— 叫醒他聊、看代码、给方案，但**只读不动手**（沙箱盖成 `plan`）；
   *        · `execute` 执行 —— 叫醒他真正干活，用员工自己的沙箱（默认可写）。
   *      三档都是"说话"，不因档位而改卡的状态或登记 runId —— 开工是另一条指令
   *      （状态改「进行中」/「开始工作」→ startProjectTask）。
   *   ③ `parentId` = 这条回复挂在哪个**顶层议题**下（只一层）。
   */
  const taskComments = /^\/api\/projects\/tasks\/([^/]+)\/comments$/.exec(url.pathname);
  const taskFiles = /^\/api\/projects\/tasks\/([^/]+)\/files$/.exec(url.pathname);

  /*
   * 任务卡附件上传（2026-10-23 用户要求「像聊天面板那样带文件/贴图」）。
   * 与 /api/conversations/:id/files 同一套落盘规则：懒建工单会话，再存二进制。
   */
  if (req.method === 'POST' && taskFiles) {
    const id = decodeURIComponent(taskFiles[1]);
    const task = store.getProjectTask(id);
    if (!task) return fail(res, 404, 'E2039', '任务不存在');
    if (task.assigneeProjectId) return fail(res, 400, 'E1061', '这张卡是团队协作（派给项目团队）—— 往来在团队会话里跟协调人说；卡评论区只留给指定了执行人的卡');
    if (!task.assigneePersonaId) return fail(res, 400, 'E1061', '先指定执行人 —— 评论区是跟他讨论的');
    const persona = store.getPersona(task.assigneePersonaId);
    if (!persona) return fail(res, 400, 'E1062', '指定的执行人不在了');
    const conv = store.ensureExecConversation({
      personaId: persona.id,
      scope: `task:${task.id}`,
      title: `任务 · ${task.title}`,
      projectId: task.projectId ?? null,
    });
    if (!conv) return fail(res, 400, 'E1063', '这个执行人已经不在了');
    if (task.conversationId !== conv.id) store.updateProjectTask(task.id, { conversationId: conv.id });

    const name = safeName(url.searchParams.get('name'));
    const dir = path.join(uploadsRoot, conv.id);
    fs.mkdirSync(dir, { recursive: true });
    const stored = `${Date.now()}-${name}`;
    const buf = await readRawBody(req, ATT_MAX, '文件太大（上限 50MB）—— 大文件请放到工作目录里再让员工去读');
    if (!buf.length) return fail(res, 400, 'E1048', '文件是空的');
    fs.writeFileSync(path.join(dir, stored), buf);
    return sendJson(res, 201, {
      conversationId: conv.id,
      file: {
        name,
        stored,
        size: buf.length,
        mime: String(req.headers['content-type'] ?? ''),
        path: path.join(dir, stored),
        url: `/api/files/${encodeURIComponent(conv.id)}/${encodeURIComponent(stored)}`,
      },
    });
  }

  if (req.method === 'POST' && taskComments) {
    const id = decodeURIComponent(taskComments[1]);
    const task = store.getProjectTask(id);
    if (!task) return fail(res, 404, 'E2039', '任务不存在');
    const body = await readBody(req);
    /*
     * 手机设备令牌曾经只许留**便签**（2026-11 手机端增量，设计 §3.3：讨论/执行会真的派活，
     * 当时收在桌面）。2026-11-05 用户放开：讨论/执行也上手机 —— 配对手机本来就给
     * 「发消息」（conv.create）和「停跑」（run.abort）放了行，在对话里说一句"干活"
     * 和在这张卡上说一句"干活"是同一信任级别，没有理由卡评论区这一处。
     * 档位归一在下面照常做：mode 三档全认，老客户端的 note:true 也照旧认。
     */
    const text = String(body.text ?? '').trim();
    /*
     * 同一类坑（2026-11-12 建卡实报）：调用方把中文塞进命令行、按 ASCII 编 body，中文全变「?」。
     * 评论区也会中招（员工用 PowerShell 给卡回话），一段看不懂的问号投给执行人比拒掉更糟 ——
     * 这里和建卡通道用同一个判据、同一个错误码（E2075），改法写在错误话里。
     */
    if (looksMangled(text)) return fail(res, 400, 'E2075', mangledMessage('评论', '发言'));
    if (task.assigneeProjectId) return fail(res, 400, 'E1061', '这张卡是团队协作（派给项目团队）—— 往来在团队会话里跟协调人说；卡评论区只留给指定了执行人的卡');
    if (!task.assigneePersonaId) return fail(res, 400, 'E1061', '先指定执行人 —— 评论区是跟他讨论的');
    const persona = store.getPersona(task.assigneePersonaId);
    if (!persona) return fail(res, 400, 'E1062', '指定的执行人不在了');

    const conv = store.ensureExecConversation({
      personaId: persona.id,
      scope: `task:${task.id}`,
      title: `任务 · ${task.title}`,
      projectId: task.projectId ?? null,
    });
    if (!conv) return fail(res, 400, 'E1063', '这个执行人已经不在了');
    if (task.conversationId !== conv.id) store.updateProjectTask(task.id, { conversationId: conv.id });

    /*
     * 模型（2026-12-04：任务卡讨论区也能选模型，跟聊天输入框那颗同一个口径）。
     *
     * 这段会话是**懒建**的：第一次发言才走到这里，那时前端那颗下拉可能早就选好了 ——
     * 所以覆盖必须落在 `dispatchToThread` **之前**，否则这一轮照样按员工默认跑，
     * 人选了模型要等下一句才生效（用起来就是"选了没用"）。`null` / '' = 收回覆盖，
     * 与 PUT /api/conversations/:id 完全同义。
     */
    if ('model' in body) store.setConversationModel(conv.id, body.model ? String(body.model) : null);

    /*
     * 权限（2026-12-04：任务卡讨论区也能选权限，和对话页输入框那颗同一口径）。
     * 与模型同理：会话懒建，覆盖必须落在 `dispatchToThread` **之前** —— 否则人选了
     * "完全权限"这一句照样按员工默认跑，得等下一句才生效（用起来就是"选了没用"）。
     * `null` / '' = 收回覆盖，与 PUT /api/conversations/:id 完全同义。
     * 程序化约束（讨论档的 plan）优先级更高 —— 见下面 dispatchToThread 的 sandbox。
     */
    if ('sandbox' in body) store.setConversationSandbox(conv.id, body.sandbox ? String(body.sandbox) : null);

    let atts = null;
    try {
      atts = validateAtts(conv.id, body.atts);
    } catch (e) {
      return fail(res, 400, e.code ?? 'E1046', e.message);
    }
    if (!text && !atts) return fail(res, 400, 'E1010', '说点什么');
    // 只认这条会话里的**顶层**消息当议题：传了个回复的 id 或者别的会话的 id，就当没传（挂回顶层）
    let parentId = String(body.parentId ?? '').trim() || null;
    if (parentId) {
      const hit = store.listMessages(conv.id).find((m) => m.id === parentId);
      if (!hit) parentId = null;
      else if (hit.parentId) parentId = hit.parentId;
    }

    // 档位归一：新接口用 mode，老客户端发 note:true 也认（等价于 note）
    const mode = body.mode === 'note' || body.note === true ? 'note'
      : body.mode === 'discuss' ? 'discuss'
      : 'execute';

    if (mode === 'note') {
      // 便签：只落一条消息、不派活、不叫醒。**它是给人看的**，不补投给 agent。
      const message = store.addMessage({ conversationId: conv.id, role: 'user', text, parentId, note: true, atts, senderUserId: auth.actorUser(req)?.id ?? null });
      return sendJson(res, 201, { note: true, mode, message, conversationId: conv.id });
    }
    try {
      // 讨论 = 只读（plan）；执行 = 员工默认沙箱。不传 sandbox 就用默认。
      // card（2026-10-23）：卡评论区的派活必须锚定"你在办哪张卡"——
      // 否则"问进度"员工只能去仓库里猜，翻到别的任务的文档就答偏（真实事故）。
      const project = task.projectId ? store.getProject(task.projectId) : null;
      const { run } = dispatchToThread(conv.id, text, {
        projectId: task.projectId ?? null,
        parentId,
        sandbox: mode === 'discuss' ? 'plan' : undefined,
        atts,
        senderUserId: auth.actorUser(req)?.id ?? null,
        card: {
          title: task.title,
          description: task.description,
          status: task.status,
          projectName: project?.name ?? null,
        },
      });
      return sendJson(res, 202, { runId: run.id, mode, conversationId: conv.id });
    } catch (e) {
      return sendJson(res, e.code === 'busy' ? 409 : 400, { error: e.message });
    }
  }

  /*
   * **仓库值班写卡**（2026-10-17）：巡检（本机脚本；以后也可以是 Actions）把"要人管的事"
   * 写进看板。为什么单开一条、不直接复用上面那个建卡接口：
   *
   *   ① **去重** —— 同一个 PR 巡检十次只该有一张卡（按 `projectId + externalKey` 找）；
   *   ② **保护人的指令** —— 重复巡检只更新标题与描述，**状态一律不动**。卡的状态是人给的指令：
   *      拖到「已完成」＝ 批准，删掉 ＝ 忽略。重跑一次把它弹回「待办」，是最招人烦的那种 bug。
   *
   * body：{ key, title, body, pr? }（key 必填，如 `pr:3` / `issue:2` / `note:branch-protection`）
   *
   * `pr` 是 2026-10-17 补的：**PR 卡也要带上 PR 字段**（`git.prFieldsOf` 归一）。
   * 不带的话巡检扫进来的卡既没有看板上那枚「PR #n 开着」标签，也进不了「刷新 PR」的批量清单 ——
   * 同一个 PR，手动贴链接的卡能看见状态、机器扫进来的看不见，说不过去。
   * `pr` 归状态走同一套 `afterMerged`：巡检报上来是 merged、卡在「进行中」，就收成「待验收」。
   * 状态仍然只在这一个条件下动，别的列（人拖到「已完成」的）一律不碰。
   */
  const repoCards = /^\/api\/projects\/([^/]+)\/repo-cards$/.exec(url.pathname);
  if (req.method === 'POST' && repoCards) {
    const p = store.getProject(decodeURIComponent(repoCards[1]));
    if (!p) return fail(res, 404, 'E2042', '项目不存在');
    const body = await readBody(req);
    const title = String(body.title ?? '').trim();
    if (!title) return fail(res, 400, 'E1046', '卡要有标题');
    const key = String(body.key ?? '').trim();
    if (!key) {
      return fail(res, 400, 'E1047', '卡要有去重键（如 pr:3 / issue:2 / note:xxx）—— 没有它每次巡检都会重复建卡');
    }
    const description = String(body.body ?? '').trim();
    // 写卡那套规矩（去重 / 不覆盖人的状态 / PR 字段只在真变了才写）在 project-tasks 里，
    // 平台内「PR 巡检」定时动作走的是**同一个函数** —— 两处各写一遍迟早跑偏
    const out = upsertRepoCard({ projectId: p.id, key, title, description, pr: git.prFieldsOf(body.pr) });
    return sendJson(res, out.created ? 201 : 200, out);
  }

  if (req.method === 'POST' && url.pathname === '/api/projects') {
    const body = await readBody(req);
    const name = String(body.name ?? '').trim();
    const root = String(body.root ?? '').trim();
    if (!name) return fail(res, 400, 'E1025', '给项目起个名字');
    if (!root) return fail(res, 400, 'E1026', '项目目录不能空 —— AI 要在这儿干活');

    /*
     * 2026-12-10：一个项目就是一个团队。建项目时一起把成员、协调人和第一段团队会话落库，
     * 不再要求用户另走一次「建群 → 关联项目」。
     *
     * 协调人的默认顺序：请求里显式指定的 `coordinatorPersonaId` → 第一位 PM 员工 → 第一位员工。
     * 新建弹窗仍然只问名字和目录（用户 2026-10-18 定的分工），不把内部实现漏到 UI；
     * 但一个团队不能没有协调人（否则没人接没 @ 的话），所以真的一位员工都没有时要当场说清。
     */
    const personas = store.listPersonas();
    const coordinatorFromBody = String(body.coordinatorPersonaId ?? body.assistantPersonaId ?? '').trim();
    const coordinatorPersonaId =
      (coordinatorFromBody && store.getPersona(coordinatorFromBody) ? coordinatorFromBody : '') ||
      (personas.find((p) => p.roleKey === 'pm')?.id ?? '') ||
      (personas[0]?.id ?? '');
    if (!coordinatorPersonaId) {
      return fail(res, 400, 'E1009', '还没有数字员工 —— 先添加一位员工，再创建项目');
    }
    const rawMembers = Array.isArray(body.memberPersonaIds) ? body.memberPersonaIds.map(String) : [];
    const memberIds = rawMembers.filter((id) => id && store.getPersona(id));

    const created = store.createProjectWithTeam({
      name, root, extraRoots: body.extraRoots ?? [],
      coordinatorPersonaId, memberIds,
    });
    return sendJson(res, 201, created);
  }

  /*
   * 改项目。**简介 / 起止跟名字、目录走同一张单**（界面上是一起自动存的）：
   * 校验摆在这里而不是 store —— store 只管落库，能不能落是接口的事。
   *
   * 2026-12-11：项目档案里的「项目经理 / 成员」两列已删（项目就是群，协调人是群助手、
   * 成员是群名单）—— 这里的 E1080 / E1081 两道校验随列一起撤掉，改人请走群设置。
   */
  if (req.method === 'PUT' && detail) {
    const id = decodeURIComponent(detail[1]);
    const body = await readBody(req);
    for (const key of ['startedAt', 'endedAt']) {
      const v = String(body[key] ?? '').trim();
      // 空 = 清掉，允许；非空就必须是 YYYY-MM-DD。
      // ⚠️ 只看正则不够：`Date.parse('2026-02-30')` 会**滚到 3 月 2 日**（不报错），
      //    所以还要回读一遍日期，跟写的那串逐字对上才算数。
      const okDate = /^\d{4}-\d{2}-\d{2}$/.test(v)
        && (() => {
          const d = new Date(`${v}T00:00:00Z`);
          return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
        })();
      if (v && !okDate) {
        return fail(res, 400, 'E1082', `${key === 'startedAt' ? '开始' : '结束'}时间写成 YYYY-MM-DD，例如 2026-10-23`);
      }
    }
    const p = store.updateProject(id, {
      name: body.name === undefined ? undefined : String(body.name).trim(),
      root: body.root === undefined ? undefined : String(body.root).trim(),
      extraRoots: body.extraRoots,
      summary: body.summary,
      startedAt: body.startedAt,
      endedAt: body.endedAt,
    });
    if (!p) return fail(res, 404, 'E2025', '项目不存在');
    /*
     * 协调人（2026-12-11）：项目就是团队，协调人是项目的一等属性 —— 跟名字/目录走同一张单。
     * 传空串 = 明确清掉（与 summary 等档案字段同一口径）；换人必须先是项目成员。
     */
    if (Object.prototype.hasOwnProperty.call(body, 'coordinatorPersonaId')) {
      const next = String(body.coordinatorPersonaId ?? '').trim();
      if (next) {
        if (!store.getPersona(next)) return fail(res, 400, 'E1012', '这个数字员工不存在');
        const team0 = store.getProjectTeam(id);
        if (!team0?.members.some((m) => m.personaId === next)) {
          return fail(res, 400, 'E1013', '协调人得先是项目成员');
        }
      }
      store.setProjectCoordinator(id, next || null);
    }
    // 改名时项目名与团队会话标题一起改（store.updateProject 里同步）
    return sendJson(res, 200, { project: store.getProject(id), team: store.getProjectTeam(id) });
  }

  // 删项目：项目就是团队，删项目 = 团队结束（团队会话标记只读，聊天记录不抹）
  if (req.method === 'DELETE' && detail) {
    const id = decodeURIComponent(detail[1]);
    const p = store.getProject(id);
    if (!p) return fail(res, 404, 'E2026', '项目不存在');
    // 内置的删了就没有兜底的地方了 —— 要换地方就改它的目录
    if (p.builtIn) return fail(res, 400, 'E1027', '「默认项目」是内置的，不能删（可以改它的目录）');
    // 先把还在跑的团队会话掐掉，别让一个已经结束的团队还在后台说话
    for (const s of store.listProjectSessions(id)) {
      const running = store.activeRun(s.id);
      if (running) runs.requestStop(running.id);
    }
    store.deleteProject(id);
    return sendJson(res, 200, { deleted: true });
  }

  /*
   * **项目团队**（2026-12-11）：成员 / 协调人 / 团队会话都在项目上 ——
   * 原来 `/api/groups/*` 那一组接口并入这里，路径参数就是项目 id，不再有第二套「群 id」。
   */
  if (req.method === 'GET' && teamOf) {
    const team = store.getProjectTeam(decodeURIComponent(teamOf[1]));
    if (!team) return fail(res, 404, 'E2011', '项目不存在');
    return sendJson(res, 200, { team });
  }

  // 开一段新团队会话（项目页「发消息」）：已有空会话就直接复用
  if (req.method === 'POST' && sessionsOf) {
    const id = decodeURIComponent(sessionsOf[1]);
    if (!store.getProject(id)) return fail(res, 404, 'E2048', '项目不存在');
    const conv = store.ensureTeamConversation(id);
    if (!conv) return fail(res, 404, 'E2048', '项目不存在');
    return sendJson(res, 201, { conversation: conv, conversations: store.listConversations() });
  }

  // 项目加人（专家库里没雇佣的会先惰性实例化成员工）
  if (req.method === 'POST' && membersOf) {
    const id = decodeURIComponent(membersOf[1]);
    const team = store.getProjectTeam(id);
    if (!team) return fail(res, 404, 'E2013', '项目不存在');
    const body = await readBody(req);
    const wanted = Array.isArray(body.personaIds) ? body.personaIds.map(String) : [];
    if (!wanted.length) return fail(res, 400, 'E1014', '没说要拉谁进来');
    const already = new Set(team.members.map((m) => m.personaId));
    const added = [];
    const skipped = [];
    for (const pid of wanted) {
      if (!experts.materializePersona(pid)) { skipped.push(pid); continue; }
      if (already.has(pid)) { skipped.push(pid); continue; }
      added.push(pid);
    }
    if (added.length) store.addProjectMembers(id, added);
    return sendJson(res, 200, { added, skipped, team: store.getProjectTeam(id) });
  }

  if (req.method === 'DELETE' && memberOne) {
    const id = decodeURIComponent(memberOne[1]);
    const personaId = decodeURIComponent(memberOne[2]);
    const team = store.getProjectTeam(id);
    if (!team) return fail(res, 404, 'E2014', '项目不存在');
    // 协调人不能被移出：移了「没 @ 就找协调人」这条规则就断了
    if (personaId === team.assistantPersonaId) {
      return fail(res, 400, 'E1015', '协调人不能被移出项目。先把协调人换成别人，再移出他。');
    }
    if (!team.members.some((m) => m.personaId === personaId)) {
      return fail(res, 404, 'E2015', '他不在这个项目里');
    }
    store.removeProjectMember(id, personaId);
    return sendJson(res, 200, { removed: personaId, team: store.getProjectTeam(id) });
  }

  return false;
}

/**
 * 项目进度详情（只读）：一个项目的版本清单与卡片清单。
 *
 * **没有写接口，也不打算有**：这一版刻意不搬旧面板的「一键部署 / 登记部署目标」——
 * 那两件事要往目标项目里写文件、要跑脚本，属于数字员工的活（会话里干，事件流留证）。
 * 面板看记录，执行交给员工，权限白名单里就只有 GET。
 */
