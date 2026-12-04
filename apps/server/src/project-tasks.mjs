/**
 * 任务看板的数据：把「有哪些活、都什么状态」汇成一张平表 + 一套看板列。
 *
 * 为什么要有它：流程的状态只在「实例页」一条条点得开，按项目横向看"哪些活卡住了"没地方看；
 * 而聊天派出去的活连个列表都没有。
 *
 * ── 两张面板，一套机制（2026-10-15） ─────────────────────────────
 *   · **项目看板**（`projectTasks`）：一个项目里的活 —— 项目 → 点一行进去；
 *   · **全局面板**（`allTasks`）：所有项目的活铺在同一张看板上 —— 工作台 → 任务看板。
 * 两张面板**同源、同列、同卡片**：行怎么算、列怎么分、概览怎么数，都走这里的 `board()`；
 * 界面那边也共用 `kbColumn` / `kbCard` / `wireBoard`。全局只是多两件事：
 * 每行标出属于哪个项目，以及**没挂项目的活也收**（`NO_PROJECT`，「未归属」）——
 * 那种活在项目看板里根本看不见，而全局面板说的是"所有的活"。
 *
 * 三个来源，一套行（2026-10-14 用户定：**聊天派活也算任务**）：
 *
 *   · **流程**：`workflow_runs.projectId = 本项目` → 展开它的 `workflow_tasks`，
 *     **每一次办理一行**（驳回打回会产生第 2、3 次，它们各自是一行）。
 *   · **聊天派活**：会话属于本项目（`conversations.projectId`）；没挂项目的会话，
 *     按**执行人的工作目录**归属（员工的工作目录正好落在本项目根下就算）——
 *     平台里聊天没有"选项目"这一步，所以这是唯一的兜底；一旦会话挂了项目，以会话为准。
 *     一行 = 一个会话的**最近一轮聊天**（谁在办、什么状态、最后一句说了什么）。
 *     ⚠️ 流程的活也派进经办人的 1:1 会话里，所以这里必须**把流程轮次剔掉**
 *     （`store.runBelongsToWorkflow`），否则同一件活会被算两遍、还标错来源。
 *     ⚠️ 聊天行**按会话算，不按项目算**（`chatRows` 遍历会话，归属只是它的一个字段）——
 *     所以全局面板里同一场对话永远不会出现两张卡。
 *   · **手工任务**：看板上直接建的卡（`project_tasks`），一行 = 一张卡。
 *
 * 三张表都只读（除了下面那两个建/改手工卡的口子）。排序按「要不要人管」：
 * 已阻塞 → 失败 → 待验收 → 进行中/没开跑 → 已完成 → 已取消 → 想法。
 *
 * ── 历史数据的一处已知不准 ───────────────────────────────────────
 * "这次执行是不是流程的一步"靠五条线索判（见 `store.runBelongsToWorkflow`）。
 * **2026-10-13 之前**的少数轮次，平台当时既没在触发消息上留标记、也没记 agentRunId，
 * 那几个轮次会被算成「聊天派活」。新数据不用愁：派活时就把 workflowTaskId 写在 runs 上了。
 */
import path from 'node:path';
import * as store from './store.mjs';
import { dispatchToThread, dispatchEventToThread } from './dispatch.mjs';
// 「活到底做成没有」的客观证据（PR 合并 / CI 全绿）—— 判据单独一份，别在这里重写一遍
import { evidenceOf, evidenceNote } from './delivery-evidence.mjs';
// 岗位判定（「项目经理 · 职责」第一段才是岗位）与运行钥匙共用同一处口径 —— 别再各写一份
import { can, roleNameOf } from './roles.mjs';
// 「卡由流程执行」那条路要真的起一条实例 —— 跟工作台点流程走的是同一个引擎入口，
// 不另造"从看板起流程"的第二套（引擎的口径只该有一处）
import { startWorkflow, nodesOf } from './workflows.mjs';
// 交付声明（2026-11-09 P4）：跑完 ≠ 完成 —— 卡落「待验收」只认员工首行/末行 `[完成]`，
// 判据唯一实现在 delivery-claim.mjs（流程步骤用它的 `[受阻]` 那一半）。
import { claimOf, blockedReasonOf } from './delivery-claim.mjs';
import { humanSpan } from './runs.mjs';

/** 排序权重：越小越"要人管"（平表用它；看板按列站队，不看这个） */
const FLOW_RANK = { blocked: 0, failed: 1, review: 2, doing: 3, todo: 4, done: 5, cancelled: 6, idea: 7 };

/**
 * 看板上**不要**把「流程的一步」开出来的那张卡再算一行（2026-10-19）。
 *
 * 为什么：流程页那枚「任务」会在第一次点时给这一步建一张 `project_tasks` 的卡
 * （见 `ensureTaskCardForStep`）。那张卡带 `sourceKey = flow:...`。
 * 而看板的流程行本来就是**按 `workflow_tasks` 一行一次办理**算的 ——
 * 两张表都数一遍，同一件事就会在看板上出现两行（实测过：`flow` 一行 + `manual` 一行，
 * 标题一模一样，人看了只会以为"重复建了两张卡"）。
 *
 * 所以：带 `sourceKey` 的卡**不进看板**，它的身份永远由流程那一行代表；
 * 卡本身照常能用（能拖能改、能派活），只是不在看板上再占一格。
 * ⚠️ 只认 `sourceKey`，**不按标题猜** —— 人手建一张正好重名的卡是合法的，不能吞掉。
 */
const notFlowCard = (t) => !t.sourceKey;
const CHAT_RANK = { failed: 1, stopped: 2, running: 3, done: 5 };
const RANK_OTHER = 8;

/**
 * 看板列：**从左到右按生命周期**（用户 2026-10-14 参照同类产品的看板定的形状；
 * 2026-10-24 状态体系重设计，八态定稿）。
 *
 * 两列"等待"的分工（重设计的关键，别再搅回去）：
 *   · **待验收** = 干完了等验收 —— 正向等待，人点个头就完成；
 *   · **已阻塞** = 出问题了等人拍板/给输入 —— 异常等待，不处理就永远停着。
 *   原来分别叫「待人确认」「停下等人」，名字都带"等人"分不开；现在列名 = 状态名，
 *   一列一个词。「已阻塞」那列还收聊天的 `已停止`（人停掉运行 = 这活要人决定下一步，
 *   语义同类），但卡片上显示各自的原话，不把状态名洗掉。
 *
 * 「失败」单独立列（不并进已阻塞）：失败是**技术上跑挂了**（重跑就可能过），
 * 已阻塞是**事本身就办不动**（要人给输入）—— 处置动作不同，混一列会丢信号。
 *
 * 「已取消」（2026-10-24 补的缺口）：决定不做 ≠ 删卡 —— 留着卡片就是留痕，
 * "当初为什么放弃"以后还查得到。它排在「已完成」后面：都是终态，只是收场方式不同。
 *
 * 最左边那列「想法」是**还没成形的念头**（2026-10-15 加）：它排在「待办」之前，
 * 因为生命周期上它更早——想法是"还没决定要不要做"，待办是"决定要做了"。
 * 这一列**只手工建卡**，不会有流程/聊天自动落进来（那两者跑起来时早过了"想法"这个阶段）。
 */
/**
 * 列的**文案**（这一版只留 label / hint —— 列有哪些、顺序如何，一律由 status.mjs 说了算）。
 *
 * 为什么把 key 列表挪走：原来这张表同时承担"有哪些列"和"列叫什么"，而 `COL_OF_FLOW` /
 * `COL_OF_MANUAL` / `STATUS_OF_COL` / `MANUAL_STATUSES` 四张映射又在下面各写一份 ——
 * 加一个状态要改五处，漏一处不报错，只是某张卡在某一列上"不见了"。
 * 现在：`store/status.mjs` 是唯一词表，这里只负责"它长什么样"。
 */
const COL_FACE = {
  idea: { label: store.TASK_LABEL.idea, hint: '还没决定要不要做' },
  todo: { label: store.TASK_LABEL.todo },
  doing: { label: store.TASK_LABEL.doing },
  review: { label: store.TASK_LABEL.review, hint: '干完了，等验收人点头' },
  blocked: { label: store.TASK_LABEL.blocked, hint: '出了问题等人拍板' },
  failed: { label: store.TASK_LABEL.failed },
  done: { label: store.TASK_LABEL.done },
  cancelled: { label: store.TASK_LABEL.cancelled, hint: '决定不做，留个痕' },
};

/** 列顺序取自词表（TASK_COL_ORDER）；「其他」是兜底列，不挂状态，所以只在这里追加 */
const COLUMNS = [
  ...store.TASK_COL_ORDER.map((key) => ({ key, ...COL_FACE[key] })),
  { key: 'other', label: '其他' },
];
const COL_OF_FLOW = store.FLOW_COL_OF;
const COL_OF_CHAT = store.CHAT_COL_OF;
/** 手工任务：状态直接用统一那套词，站列一一对应（「想法」「已取消」只可能手工来） */
const COL_OF_MANUAL = store.MANUAL_COL_OF;

/** 看板列 → 新建任务时的默认状态（点哪一列的「＋」就默认落在哪一列） */
export const STATUS_OF_COL = store.TASK_STATUS_OF_COL;

/** 聊天运行态 → 人看的说法（流程/手工卡那套用统一任务八态，不翻译） */
const CHAT_STATUS_TEXT = store.CHAT_RUN_TEXT;

/** 一行备注的长度上限；行数上限（面板是给人看的，不是导出全量） */
const NOTE_LIMIT = 90;
const TASK_LIMIT = 70;
const MAX_ROWS = 200;

/**
 * 没归到任何项目上的活，在全局面板里挂这个名。
 * 前端卡片上那枚项目标签读的就是它（`apps/web/js/*.mjs` 里同名常量，改一处要一起改）。
 */
export const NO_PROJECT = '（未归属）';

/**
 * 路径比较：统一解析 + 去尾分隔符 + 小写（Windows 大小写不敏感）。
 *
 * ⚠️ 空/缺失**不能**丢给 `path.resolve`：`path.resolve('')` 返回的是**服务进程的 cwd**，
 * 于是"这个员工查不到、没有工作目录"会被蒙成"他的目录就是平台自己的目录"——
 * 平台恰好跟某个项目同根（班底仓库就是这样）时，幽灵卡就全归到那个项目头上了。
 * 空串返回空串，`under()` 里那句 `if (!c || !r) return false` 才会真的生效。
 */
function norm(p) {
  const s = String(p ?? '').trim();
  if (!s) return '';
  return path.resolve(s).replace(/[\\/]+$/, '').toLowerCase();
}
/** child 是否在 root 里（含相等） */
function under(child, root) {
  const c = norm(child);
  const r = norm(root);
  if (!c || !r) return false;
  return c === r || c.startsWith(r + path.sep) || c.startsWith(r + '/');
}
function clip(text, max) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max) + '…' : s;
}
/**
 * 时间戳 → 人看的「YYYY-MM-DD HH:mm」，**按本机时区**。
 *
 * 原来是 `iso.replace('T',' ').slice(0,16)` —— 切的是 ISO 串里的 **UTC 墙钟**，
 * 在 UTC+8 上整整慢 8 小时（2026-11-08 用户实拍：刚建的卡显示成"几小时前"那一档）。
 * 列表按 `at` 的字典序排，补零的本地时间照样单调、照样能排，不受影响。
 */
function stamp(iso) {
  const d = new Date(iso ?? '');
  if (Number.isNaN(d.getTime())) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/* ------------------------------------------------------------ 三个来源的行 */

/**
 * 流程：**一条实例的每一次办理 = 一行**（驳回打回会产生第 2、3 次，它们各自是一行）。
 * 项目与全局共用：调用方拿 run 来（全局那边按 run 自己的 `projectId` 贴标签）。
 */
function flowRows(run) {
  return store.listWorkflowTasks(run.id).map((t) => {
    const persona = t.assigneePersonaId ? store.getPersona(t.assigneePersonaId) : null;
    return {
      source: 'flow',
      source_text: '流程',
      task_id: t.id, // 这行的身份：同一次办理不许在别处再算一遍
      task: clip(`${run.title} · ${t.nodeName}${t.visit > 1 ? `（第 ${t.visit} 次办理）` : ''}`, TASK_LIMIT),
      status: String(t.status || ''),
      col: COL_OF_FLOW[t.status] ?? 'other',
      rank: FLOW_RANK[t.status] ?? RANK_OTHER,
      assignee: persona?.name ?? '未分配',
      // 执行人的 **id**，不只是名字：员工详情要按人筛（改名不跑、撞名不串，见 personaTasks）
      assignee_id: t.assigneePersonaId ?? null,
      at: stamp(t.endedAt ?? t.startedAt ?? run.updatedAt),
      // 这行"什么时候有的"：流程实例的建单时间（`at` 是最后动静，两回事 ——
      // 列表上写"创建时间"就得给创建时间，2026-11-08 用户要绝对时间时定的口径）
      created: stamp(run.createdAt ?? t.startedAt),
      note: t.note ? clip(t.note, NOTE_LIMIT) : `流程${store.runLabel(run.status)}`,
      flow_id: run.id,
      flow_title: run.title,
      template_id: run.templateId,
      flow_status: run.status,
      node_id: t.nodeId,
      visit: t.visit,
    };
  });
}

/**
 * **卡由流程执行**（用户 2026-10-26）：建卡时执行方式可以选一条流程，而不是只点名一个人。
 *
 * 跟上面 `flowRows` 是**同一件事的两个方向**，别混：
 *   · `flowRows`：先在流程页起了实例 → 每一步办理在看板上各占一行（流程是主语）；
 *   · 这里：先在看板上建了卡 → 卡发起一条实例，**卡是主语**，实例是它的执行过程。
 *     所以这一种**不再把分步行摊到看板上**（那样一件事会出现 N+1 行），
 *     整条流程只在看板上占这张卡一个格子，状态/经办人从当前办理派生。
 */

/** 这条实例**现在**停在哪个办理上（口径跟 workflows.currentTask 一致：当前节点 + 最近一次访问） */
function currentFlowTask(run) {
  if (!run?.currentNodeId) return null;
  const tasks = store.listWorkflowTasks(run.id);
  const hit = tasks.filter((t) => t.nodeId === run.currentNodeId);
  return hit[hit.length - 1] ?? tasks[tasks.length - 1] ?? null;
}

/**
 * 卡上的状态从流程派生 —— **唯一一处映射**，看板、员工详情共用。
 *
 *   · 实例走完 → 「已完成」（流程的终态就是这件事的结论）；
 *   · 实例终止 → 「已取消」（人决定不做了、留个痕；它不是跑挂，别写成失败）；
 *   · 还在跑   → **当前这一步的状态**（待办 / 进行中 / 待验收 / 已阻塞 / 失败）。
 *
 * 只读派生、**不往卡上写**：卡的 `status` 列只在发起那一刻落个初值。
 * 两边都写会互相覆盖（流程说"待验收"、人转头又改卡），跟 `sourceKey` 那张卡
 * 定过的规矩一致：两个账本，各记各的；但"这件事现在什么状态"只有一个答案。
 */
function flowCardStatus(run, task) {
  if (!run) return 'todo';
  if (run.status === 'done') return 'done';
  if (run.status === 'terminated') return 'cancelled';
  return task?.status ?? 'todo';
}

/** 卡上那行备注：这条流程走到第几步、当前节点叫什么（模板被删了就只说实例名） */
function flowCardNote(run, task) {
  const tpl = store.getWorkflowTemplate(run.templateId);
  const nodes = tpl ? nodesOf(tpl) : [];
  const idx = task ? nodes.findIndex((n) => n.id === task.nodeId) : -1;
  const at = idx >= 0 ? `第 ${idx + 1}/${nodes.length} 步 · ${task.nodeName}` : (task?.nodeName ?? '');
  return [tpl?.name ? `流程「${tpl.name}」` : '流程', at].filter(Boolean).join(' · ');
}

/**
 * 流程执行的卡 → 看板一行。
 * 长得像流程行（`source/flow_id` 一样，点进去都是实例页），但**身份是卡**：
 * 标题用卡自己的、状态和经办人从当前那一步派生 —— 一件活只占一个格子。
 */
function flowCardRow(run, card) {
  const task = currentFlowTask(run);
  const status = flowCardStatus(run, task);
  const persona = task?.assigneePersonaId ? store.getPersona(task.assigneePersonaId) : null;
  const note = flowCardNote(run, task);
  return {
    source: 'flow',
    source_text: '流程',
    // 看板行与任务卡是两个东西（流程行没有卡），这枚 id 让以后的入口能认回卡
    card_id: card.id,
    task: clip(card.title, TASK_LIMIT),
    status,
    col: COL_OF_MANUAL[status] ?? 'other',
    rank: FLOW_RANK[status] ?? RANK_OTHER,
    // 「未分配」是流程自己的事实（节点故意留空等人指派），别写成"没人干"
    assignee: persona?.name ?? (task ? '未分配' : '（流程没起跑）'),
    assignee_id: task?.assigneePersonaId ?? null,
    at: stamp(run.updatedAt ?? card.updatedAt),
    // 卡的建档时间（`at` 是流程实例的动静时间）
    created: stamp(card.createdAt ?? run.createdAt),
    note: task?.note ? clip(`${note} · ${task.note}`, NOTE_LIMIT) : clip(note, NOTE_LIMIT),
    flow_id: run.id,
    flow_title: run.title,
    template_id: run.templateId,
    flow_status: run.status,
    node_id: task?.nodeId ?? null,
    node_name: task?.nodeName ?? null,
    visit: task?.visit ?? null,
    // 卡自己的更新时间（流程行的 at 是实例的动静时间，两者不是一回事）
    card_at: stamp(card.updatedAt),
  };
}

/**
 * 本地卡（存在 `project_tasks` 里的）：人在列头「＋」建的手工卡，与**仓库值班**写进来的卡。
 * 同一族、同一张表 —— 都能拖（**卡的状态就是人给它的指令**）、都能删。
 */
const SOURCE_TEXT = { manual: '手动', repo: '仓库值班', backfill: '补记' };

function manualRows(t) {
  const persona = t.assigneePersonaId ? store.getPersona(t.assigneePersonaId) : null;
  /*
   * 真人执行人（2026-10-31）：卡派给了 users 表里的人 —— 挂名负责，不起会话。
   * `assignee_id` 给执行人筛选用，真人带 `u:` 前缀（员工的 id 都是 `p-` 系，撞不了车）；
   * 删了的真人名字留空，回落「未分配」—— 留的是"当时是谁"，删号不追改历史卡。
   */
  const user = t.assigneeUserId ? store.getUser(t.assigneeUserId) : null;
  /*
   * 团队协作（2026-11-09）：卡派给一个**群**办，协调人 = 群上的群助手（现读，不落卡）。
   * 看板行的执行人格写「团队协作 · 群名」，筛选值带 `g:` 前缀（人 `u:` / 员工 `p-` 系都不撞）。
   */
  const group = t.assigneeGroupId ? store.getGroup(t.assigneeGroupId) : null;
  const assistant = group?.assistantPersonaId ? store.getPersona(group.assistantPersonaId) : null;
  // 协作子卡：挂在哪张主卡下（只一层；子卡不会再拆）
  const parent = t.parentTaskId ? store.getProjectTask(t.parentTaskId) : null;
  /*
   * 创建人（2026-12-04 用户："在创建时间前面加一列创建人"）：卡上只存 id ——
   * 人在看板/评论区建卡记 `createdByUserId`，员工（PM 拆子卡、群助手）自建记 `createdBy`（persona）。
   * 两者同时有（员工会话里由真人点的那一下）按**人优先**：把人点到的那一下算作者，
   * 员工只是代写。名字现读，删号后回落 null（前端写 —），不追改历史卡 —— 跟执行人同一口径。
   */
  const creatorUser = t.createdByUserId ? store.getUser(t.createdByUserId) : null;
  const creatorPersona = t.createdBy ? store.getPersona(t.createdBy) : null;
  const source = t.source ?? 'manual';
  /*
   * 「选了流程、还没发起」的卡（「想法」列建的那种）与"实例已经不在了"的孤儿卡，
   * 都在这一行里说清楚 —— 人得知道它下一步会发生什么、或者它为什么看着没动。
   */
  const flowWhy = t.flowRunId
    ? '流程实例已经不在了（这条流程被删了）'
    : t.flowTemplateId
      ? `将按流程「${store.getWorkflowTemplate(t.flowTemplateId)?.name ?? t.flowTemplateId}」执行 —— 拖到「进行中」就发起`
      : '';
  return {
    source,
    source_text: SOURCE_TEXT[source] ?? '手动',
    task: clip(t.title, TASK_LIMIT),
    status: t.status,
    col: COL_OF_MANUAL[t.status] ?? 'other',
    rank: FLOW_RANK[t.status] ?? RANK_OTHER,
    assignee: persona?.name
      ?? (user ? store.displayNameOf(user) : null)
      ?? (group ? `团队协作 · ${group.title}` : (t.flowTemplateId && !t.flowRunId ? '（还没发起）' : '未分配')),
    assignee_id: t.assigneePersonaId ?? (t.assigneeUserId ? `u:${t.assigneeUserId}` : null) ?? (group ? `g:${group.id}` : null),
    assignee_user_id: t.assigneeUserId ?? null,
    // 团队协作：执行群与当前群助手（现读；群助手换人后看板行也跟着变）—— 卡上不存协调人
    assignee_group_id: group?.id ?? null,
    assignee_group_title: group?.title ?? null,
    assignee_group_assistant: assistant?.name ?? null,
    // 协作子卡：父卡 id / 标题（点进详情能认出它是谁拆出来的）
    parent_id: parent?.id ?? null,
    parent_title: parent?.title ?? null,
    /*
     * 派活人（2026-11-11 验收人 = 派活人）：看板的「只看我的」靠这两个字段筛
     * —— 前端拿 S.me.id 比 created_by_user_id；员工（PM）建的卡 created_by 是 persona id。
     */
    created_by: t.createdBy ?? null,
    created_by_user_id: t.createdByUserId ?? null,
    // 「创建人」列要显示的名字（人优先，见上面 creatorUser/creatorPersona 的注释）；
    // creator_id 留给以后按创建人筛，口径跟 assignee_id 一致（真人带 `u:` 前缀）
    creator: store.displayNameOf(creatorUser) || creatorPersona?.name || null,
    creator_id: t.createdByUserId ? `u:${t.createdByUserId}` : (t.createdBy ?? null),
    at: stamp(t.updatedAt),
    created: stamp(t.createdAt),
    note: clip(
      [
        t.description ? clip(t.description, NOTE_LIMIT) : '手工建的任务',
        group ? `团队协作 · 群「${group.title}」${assistant ? `（群助手 ${assistant.name} 承接）` : ''}` : '',
        parent ? `协作子卡 · 主卡「${parent.title}」` : '',
        flowWhy,
      ]
        .filter(Boolean)
        .join(' · '),
      NOTE_LIMIT,
    ),
    // 行 id：拖拽 / 改状态 / 删卡都走它（手工卡与仓库值班卡共用这一套）
    manual_id: t.id,
    // 选了流程的卡：前端据此把"拖到进行中=发起流程"这件事说清楚（看板弹窗之外的地方也用得上）
    flow_template_id: t.flowTemplateId ?? null,
    flow_run_id: t.flowRunId ?? null,
    external_key: t.externalKey ?? null,
    // PR 联动（2026-10-17）：看板卡片上一眼看到"这个 PR 开着还是合了"
    pr: t.prRepo && t.prNumber ? { repo: t.prRepo, number: t.prNumber, state: t.prState ?? null, title: t.prTitle ?? null } : null,
    conversation_id: t.conversationId,
    run_id: t.runId,
    // 定时来源（2026-12-04）：目前只有「团队协作」那种定时任务会建卡（每次触发一张）。
    // 名字**现读**，任务被删了就回落 null —— 列表上那枚「定时」标仍留着（`schedule_id` 在），
    // 只把悬停里的名字说成"定时任务已删"，不假装它还在。
    schedule_id: t.scheduleId ?? null,
    schedule_name: t.scheduleId ? (store.getSchedule(t.scheduleId)?.name ?? null) : null,
  };
}

/**
 * 任务卡详情的**真人署名**（2026-11-21 独立操作平台）：GET /api/projects/tasks/:id
 * 返回的是库里的原始行，前端名册（/api/state.users）如今只含自己，派给**别的真人**
 * 的卡在前端查不到名字 —— 执行人、状态改动归因这两个署名位由服务端在这里拼好。
 * 名字口径与看板卡脚同源（displayNameOf：昵称优先，手机号打码）。
 */
export function withTaskUserNames(t) {
  if (!t) return t;
  const nameOf = (id) => store.displayNameOf(store.getUser(id));
  return {
    ...t,
    assigneeUserName: t.assigneeUserId ? nameOf(t.assigneeUserId) : null,
    statusByUserName: t.statusByUserId ? nameOf(t.statusByUserId) : null,
  };
}

/**
 * 一个会话归谁 —— **两张面板共用这一处判据**。
 *
 *   · 会话挂了项目：以项目为准，直接认（最权威）；
 *   · 没挂项目：按**执行人的工作目录**兜底 —— 多个项目都包含它时**选最具体的那个**
 *     （项目目录允许嵌套：在「班底」下面再建一个子项目时，两边的根都包含它）；
 *   · **执行人查不到（员工被删、这条执行没记人）或他没有工作目录 → 不归属**
 *     （进全局面板的「未归属」）。绝不拿服务进程的 cwd 去蒙 —— 那是平台的目录，不是他的。
 *
 * 返回 { project, specificity }，specificity 只用来在嵌套时比"谁更具体"。
 */
function chatOwnership(conv, chatRun, projects) {
  if (conv.projectId) {
    const p = projects.find((x) => x.id === conv.projectId);
    return p ? { project: p, specificity: Number.MAX_SAFE_INTEGER } : null;
  }
  const persona = chatRun.personaId ? store.getPersona(chatRun.personaId) : null;
  if (!persona?.cwd) return null; // 没有归属依据 = 谁都不认领（别拿进程 cwd 顶上，见 norm 的注释）
  let best = null;
  for (const p of projects) {
    for (const root of store.projectRoots(p) ?? []) {
      if (!under(persona?.cwd, root)) continue;
      const specificity = norm(root).length;
      if (!best || specificity > best.specificity) best = { project: p, specificity };
    }
  }
  return best;
}

/**
 * 聊天：一个会话的**最近一轮聊天 = 一行**；全被流程占用的会话不算。
 *
 * `scope` = 只看某个项目的 id（项目看板）或 null（全局面板：所有会话都收）。
 * 行上**总是**带 `project_id` / `project_name`（没人认领就是 `NO_PROJECT`）。
 *
 * **聊天行只进员工详情，不进看板**（2026-10-24 用户定的，先做过会话级「上板」开关后否掉）：
 * 看板收的是正式的活 —— 流程、手工卡、仓库值班、PM 建的卡。所以看板那些调用方
 * （projectTasks / allTasks）根本不调这里，只有 personaTasks（"他手上有什么"）要它
 * —— 那页按人筛过，不算噪音。2026-11-16 聊天立卡功能撤了，这条口径不变。
 */
function chatRows(projects, scope) {
  const rows = [];
  // 存量库里**历史上立过卡**的会话仍不再投影：卡进员工详情代表这件事，再投一张
  // 「聊天派活」是重复。立卡功能 2026-11-16 撤了，但老库里那些卡还在，去重得留着。
  const withCards = store.conversationIdsWithCards();
  for (const conv of store.listConversations()) {
    // 任务卡的工单会话（kind='exec'）**不算「聊天派活」**：它自己就是那张任务卡，
    // 评论派活 / 开工都归在卡下，再投影一张「聊天派活」卡就是同一件事重复出现（2026-10-19）。
    if (conv.kind === 'exec') continue;
    if (withCards.has(conv.id)) continue;
    const runs = store.listRuns(conv.id); // 已按开始时间倒序
    if (!runs.length) continue; // 建了会话没派过活，不算任务
    const chatRun = runs.find((r) => !store.runBelongsToWorkflow(r));
    if (!chatRun) continue; // 这个会话里的活全是流程派进来的

    const own = chatOwnership(conv, chatRun, projects);
    const owner = own?.project ?? null;
    if (scope && owner?.id !== scope) continue; // 项目看板：只要本项目的

    const persona = chatRun.personaId ? store.getPersona(chatRun.personaId) : null;
    const lastUser = store.lastUserMessage(conv.id);
    const statusText = CHAT_STATUS_TEXT[chatRun.status] ?? String(chatRun.status || '');
    const how = conv.projectId ? '' : owner ? ' · 按工作目录归属' : ' · 没挂项目，也没落在任何项目目录下';
    rows.push({
      source: 'chat',
      source_text: '聊天派活',
      task: clip(lastUser || conv.title || '（没说做什么）', TASK_LIMIT),
      status: statusText,
      col: COL_OF_CHAT[statusText] ?? 'other',
      rank: CHAT_RANK[chatRun.status] ?? RANK_OTHER,
      assignee: persona?.name ?? conv.personaName ?? '（不知道是谁）',
      // 聊天行的"执行人"是**真正跑这一轮的人**（群里 @ 谁就是谁），不是会话归属人
      assignee_id: chatRun.personaId ?? null,
      at: stamp(chatRun.endedAt ?? chatRun.startedAt ?? conv.updatedAt),
      created: stamp(conv.createdAt),
      note: `会话：${conv.title}${conv.kind === 'group' ? '（群）' : ''}${how}`,
      conversation_id: conv.id,
      conversation_title: conv.title,
      run_id: chatRun.id,
      project_id: owner?.id ?? null,
      project_name: owner?.name ?? NO_PROJECT,
    });
  }
  return rows;
}

/* --------------------------------------------------------- 平表 → 看板 */

/**
 * 平表 → 看板（概览数字 + 看板列 + 行）。**两张面板共用这一处**：
 * 项目看板传这个项目的行，全局面板传所有项目的行 —— 列怎么分、卡怎么排、数字怎么数都一样。
 *
 * `extra` 是各面板自己的字段（项目信息 / 全局的按项目概览），原样带上。
 */
function board(rows, extra = {}) {
  const sorted = rows
    .slice()
    // 先按"要不要人管"，同档按时间新→旧
    .sort((a, b) => (a.rank - b.rank) || String(b.at).localeCompare(String(a.at)))
    .slice(0, MAX_ROWS);

  const count = (fn) => sorted.filter(fn).length;
  const byCol = new Map(COLUMNS.map((c) => [c.key, []]));
  for (const r of sorted) (byCol.get(r.col) ?? byCol.get('other')).push(r);
  const columns = COLUMNS.map((c) => {
    const cards = (byCol.get(c.key) ?? []).slice().sort((a, b) => String(b.at).localeCompare(String(a.at)));
    return { key: c.key, label: c.label, hint: c.hint ?? '', count: cards.length, cards };
  }).filter((c) => c.key !== 'other' || c.count); // 「其他」列只在真有东西时才出现

  return {
    ...extra,
    total: sorted.length,
    chat_count: count((r) => r.source === 'chat'),
    manual_count: count((r) => r.source === 'manual'),
    repo_count: count((r) => r.source === 'repo'),
    // 跟看板「已阻塞」那一列**同一个口径**：那一列收流程的「已阻塞」和聊天的「已停止」
    // （平台语义上它们同类，见上面 COLUMNS 的注释）。口径不一致的话，
    // 概览写 1、列里站着 1 张却是"已停止"，人就会怀疑哪边错了
    blocked_count: count((r) => r.status === 'blocked' || r.status === 'stopped'),
    failed_count: count((r) => r.status === 'failed'),
    waiting_count: count((r) => r.status === 'review'),
    columns,
    rows: sorted,
  };
}

/**
 * **项目看板**的数据形状（项目详情页直接拿它当数据）。
 * 项目不存在时返回 null，路由据此 404。
 */
export function projectTasks(project) {
  if (!project?.id) return null;
  const runs = store.listWorkflowRuns({ limit: 500 }).filter((r) => r.projectId === project.id);
  const cards = store.listProjectTasks(project.id);
  /*
   * 卡 ↔ 实例：一条实例只会被一张卡认领（`flowRunId` 是发起那一刻写的，之后不再改）。
   * 认领了的实例**由卡那一行代表**，分步行不再摊开 —— 否则一件事在看板上 N+1 行。
   * 反过来，这张卡也不再按手工卡画第二遍（下面那个 filter）。
   */
  const cardByRun = new Map(cards.filter((c) => c.flowRunId).map((c) => [c.flowRunId, c]));
  const rows = [
    ...runs.flatMap((r) => (cardByRun.has(r.id) ? [flowCardRow(r, cardByRun.get(r.id))] : flowRows(r))),
    // 聊天派活不进看板（2026-10-24 用户定的）—— 项目看板只收流程、手工卡、仓库值班
    ...cards.filter(notFlowCard).filter((c) => !cardByRun.has(c.flowRunId)).map(manualRows),
  ];

  return {
    project_id: project.id,
    project_name: project.name ?? '',
    root: project.root ?? '',
    // 概览里的"流程实例"数的是**实例**（rows 里是每一次办理，可能好几行）
    flow_count: runs.length,
    ...board(rows),
  };
}

/**
 * 所有项目的行：三源合流，每行带 `project_id` / `project_name`。
 *
 * 「全部」面板（`allTasks`）与「某个人的任务」（`personaTasks`）**共用这一处** ——
 * 两页说的是同一批事，只是筛的范围不同；各写一遍的话，一边多收一类活、另一页看不见，
 * 就成了"看板上 3 件、他详情里 2 件"这种没人说得清的分歧。
 * 唯一的分歧是**聊天行**：看板不收（2026-10-24，见 chatRows 的注释），员工详情收 ——
 * `opts.withChat` 就是这道岔口，默认不收。
 *
 * `runs` 由调用方传：两个调用方都要拿它数 `flow_count`，别为了这点事再查一遍库。
 */
function allRows(projects, byId, runs, { withChat = false } = {}) {
  const tag = (r, p) => ({ ...r, project_id: p?.id ?? null, project_name: p?.name ?? NO_PROJECT });
  // 每个项目的卡取一次（下面既要按实例认领判重，也要摊出真正的手工卡）
  const cardsByProject = new Map(projects.map((p) => [p.id, store.listProjectTasks(p.id)]));
  const runIds = new Set(runs.map((r) => r.id));
  const cardByRun = new Map();
  for (const cards of cardsByProject.values()) {
    for (const c of cards) if (c.flowRunId && runIds.has(c.flowRunId)) cardByRun.set(c.flowRunId, c);
  }
  return [
    ...runs.flatMap((run) => {
      const card = cardByRun.get(run.id);
      return (card ? [flowCardRow(run, card)] : flowRows(run)).map((r) => tag(r, byId.get(run.projectId)));
    }),
    ...(withChat ? chatRows(projects, null) : []), // 自己就带好了 project_id / project_name
    ...projects.flatMap((p) =>
      cardsByProject
        .get(p.id)
        .filter(notFlowCard)
        // 已经由流程行认领的卡不再画一遍（同一件事两行，用户看着就是"建重了"）
        .filter((c) => !cardByRun.has(c.flowRunId))
        .map((t) => tag(manualRows(t), p)),
    ),
  ];
}

/**
 * **全局任务看板**（工作台 → 任务看板）：所有项目的活铺在同一张看板上。
 *
 * 跟项目看板同源、同列、同卡片，只多两件事：
 *   · 每行标出它属于哪个项目（`project_id` / `project_name`）；
 *   · **没挂项目、也没落在任何项目目录下的活也收**（`project_name = NO_PROJECT`）——
 *     项目看板看不见它们，而这里是"所有的活"；漏掉反而怪。
 *     流程实例没挂项目的那几个同理（项目删了以后 `projectId` 会被置空）。
 *
 * 每行只算一次：流程行按实例算，手工卡按卡算 ——
 * 所以全局的 total 不会因为"归属算了两遍"而虚高。
 *
 * **聊天派活不进看板**（2026-10-24 用户定的）：看板收正式的活。
 * 员工详情（personaTasks）才收聊天行 —— 那页按人筛过。
 */
export function allTasks() {
  const projects = store.listProjects();
  const byId = new Map(projects.map((p) => [p.id, p]));
  const runs = store.listWorkflowRuns({ limit: 500 });

  // 看板视图：不收聊天行（2026-10-24，见 chatRows 的注释）
  const rows = [...allRows(projects, byId, runs)];
  const boarded = board(rows, {
    scope: 'all',
    project_count: projects.length,
    // 全局的"流程实例"= **所有**实例（项目看板那边只数本项目；这里没挂项目的实例也收，
    // 跟下面行里的「未归属」流程行对得上）
    flow_count: runs.length,
  });

  // 右侧那栏「按项目」：一行一个项目，一眼看出哪个项目堆着活、哪个卡住了。
  // ⚠️ 按**看板上真正画出来的行**分堆（`board()` 会截断到 MAX_ROWS）——
  // 拿没截断的行去数的话，超过上限时"共 N 件"跟各行之和会互相矛盾
  const mineOf = (id) => boarded.rows.filter((r) => (r.project_id ?? null) === id);
  const brief = (id, name) => {
    const mine = mineOf(id);
    return {
      project_id: id,
      project_name: name,
      total: mine.length,
      // 跟概览的 blocked_count / 看板「已阻塞」那一列同一个口径
      blocked: mine.filter((r) => r.status === 'blocked' || r.status === 'stopped').length,
      waiting: mine.filter((r) => r.status === 'review').length,
      failed: mine.filter((r) => r.status === 'failed').length,
    };
  };
  const byProject = [
    ...projects.map((p) => brief(p.id, p.name ?? '')),
    // 没认领的那些也占一行，不然"按项目"加起来对不上总数
    ...(mineOf(null).length ? [brief(null, NO_PROJECT)] : []),
  ].filter((x) => x.total);

  return { ...boarded, by_project: byProject };
}

/**
 * **一个人的任务**（员工详情 → 任务）：跟全局面板**同一批行**，按执行人筛一遍。
 *
 * 为什么按 `assignee_id` 而不是名字：员工改名后旧卡还在他名下，两个人撞名也不会串。
 * 三种行这版都补了 `assignee_id`（流程行的经办人、手工卡的执行人、聊天行的实际执行人）。
 *
 * ⚠️ 一行 = **一件事的当前状态**，不是"他干过的所有事"：
 *   · 聊天行按会话只留最近一轮（见 `chatRows`）—— 所以他聊过 20 段会话，最多 20 行；
 *   · 流程行是**每次办理**一行（驳回打回会有第 2 次）。
 * 这跟看板的口径一致是有意的：两处数字对不上，人就不知道该信哪个。
 */
export function personaTasks(persona) {
  if (!persona?.id) return null;
  const projects = store.listProjects();
  const byId = new Map(projects.map((p) => [p.id, p]));
  const runs = store.listWorkflowRuns({ limit: 500 });
  // 员工详情是聊天行唯一的宿主（看板不收，见 chatRows 的注释）—— "他手上有什么"要连聊天接的活一起看见
  const rows = allRows(projects, byId, runs, { withChat: true }).filter((r) => r.assignee_id === persona.id);

  return board(rows, {
    scope: 'persona',
    persona_id: persona.id,
    persona_name: persona.name,
    // 他的活横跨几个项目（概览那行用它说"分布在 N 个项目"）；没认领的不算
    project_count: new Set(rows.map((r) => r.project_id).filter(Boolean)).size,
    // 流程实例数按**他真办过的那几步**数，不按全局实例数
    flow_count: new Set(rows.filter((r) => r.source === 'flow').map((r) => r.flow_id)).size,
  });
}

/* ------------------------------------------------------------ 建一张手工卡 */

/**
 * 手工卡允许的状态 —— 就是统一那套任务八态（2026-10-24 起「失败」「已取消」也在内）：
 *   · 「失败」补进来对齐落点规则：手工卡跑挂了以前被归「已阻塞」，流程跑挂却是「失败」——
 *     同类事件两种落点。现在统一：跑挂（技术上失败）→ 失败；出问题等人（受阻/被停）→ 已阻塞。
 *   · 「想法」「已取消」只可能手工来（流程/聊天跑起来时早过了"想法"阶段，
 *     而机器不会替人决定"这事不做了"）。
 */
const MANUAL_STATUSES = new Set(store.MANUAL_STATUS);

/* ---------------------------------------------------------------- 步骤档案卡与节点同状态（2026-11-13） */

/*
 * 流程某一步的档案卡（`ensureTaskCardForStep` 建，`sourceKey = flow:<runId>:<nodeId>:<visit>`）
 * 是"这一笔办理的档案"，状态**跟着节点走** —— 以前只在建卡那一刻拍张照，之后节点跑了/
 * 挂了/被人重跑，卡不知道，就出现"卡上「进行中」、实例页 failed"这种两本账打架
 * （2026-11-13 用户实报）。两半一起修：
 *
 *   · **节点 → 卡**：`store.updateWorkflowTask` 是节点状态的唯一收口，状态真变了发事件，
 *     这里注册监听把卡同步过去（store 层不能反向 import 业务层，所以走注册口）。
 *     卡还没建（人没在流程页点过「任务」）就什么都不做 —— 卡保持"点开才建"的原设计；
 *     同步走 store 直写：这是系统动作，不算"人改状态"，也别触发开工那套。
 *   · **卡 → 节点 禁止**：人手改档案卡的状态等于对引擎撒谎（写「已完成」流程也不会推进），
 *     人改卡的唯一入口 `updateProjectTask` 里挡掉（见函数里那条闸），口径与
 *     "由流程执行的卡"（flowRunId 卡）一致 —— 那条的注释写全了为什么不能给两本账。
 *
 * 监听器注册在模块加载时（谁 import 本模块谁就有同步）；没人 import 就是没有，
 * 纯 store 的冒烟不受影响。
 */
store.onWorkflowTaskStatusChanged((next, prev) => {
  if (!next?.runId || !next?.nodeId || !next?.status) return;
  if (next.status === prev?.status) return;
  // 节点六态（todo/doing/blocked/failed/done/review）是任务八态的子集，恒等映射；
  // 这里仍认一遍码表，万一将来节点冒出新码，宁可不同步也别往卡上写垃圾
  if (!Object.values(store.TASK_STATUS).includes(next.status)) return;
  const card = store.getProjectTaskBySourceKey(`flow:${next.runId}:${next.nodeId}:${next.visit ?? 1}`);
  if (card && card.status !== next.status) store.updateProjectTask(card.id, { status: next.status });
});

/**
 * 建卡时选的那条流程得**真能起**：存在、已发布、有节点。
 * 界面只列已发布的，但接口谁都能直接调 —— 判据在服务端也要写一遍（跟「想法不派活」同一个道理）。
 */
function assertRunnableFlow(flowTemplateId) {
  const tpl = store.getWorkflowTemplate(String(flowTemplateId));
  if (!tpl) throw new Error('选的这条流程不在了');
  if (!tpl.publishedAt) throw new Error(`流程「${tpl.name}」还没发布 —— 发布之后才能在任务里用`);
  if (!nodesOf(tpl).length) throw new Error(`流程「${tpl.name}」还没有节点，起不了`);
  return tpl;
}

/**
 * 让这张卡**发起一条流程实例**（2026-10-26，用户定的新执行方式）。
 *
 * 跟派给人那条的区别只有"执行者"：一个是被点名的人，一条是按节点点名的流水线。
 * 所以这里不复制派活逻辑，直接调引擎的 `startWorkflow` —— 起实例、起第一步、
 * 忙了由 30 秒节拍补派，都是引擎自己的事（连"第一步没点名 = 已阻塞等人"也是它定的）。
 *
 * 卡上只记 `flowRunId`（身份）+ 发起那一刻的状态/经办人初值；之后看板按实例**当前那一步**
 * 实时派生（见 `flowCardRow`），不往卡上同步状态 —— 两个账本互相写，迟早一个盖掉另一个。
 */
function startCardFlow(cardId) {
  const row = store.getProjectTask(cardId);
  if (!row) throw new Error('任务不存在');
  if (row.flowRunId) throw new Error('这张卡已经有一条流程在跑了');
  const project = store.getProject(row.projectId);
  if (!project) throw new Error('这张卡挂的项目已经不在了');
  const tpl = assertRunnableFlow(row.flowTemplateId);
  /*
   * 「想法」= 卡的标题 + 描述。流程页发起时人填的那句"要干什么"就是它 ——
   * 从卡起流程不用再让人重填一遍：卡的正文本来就是这件事的来龙去脉。
   */
  const intent = [row.title, String(row.description ?? '').trim()].filter(Boolean).join('\n\n');
  const started = startWorkflow({ templateId: tpl.id, title: row.title, intent, projectId: project.id });
  const run = store.getWorkflowRun(started.id);
  const task = currentFlowTask(run);
  return store.updateProjectTask(row.id, {
    flowRunId: run.id,
    status: flowCardStatus(run, task),
    // 只是"发起时这一步是谁在办"的初值；之后谁在办从实例那一步派生
    assigneePersonaId: task?.assigneePersonaId ?? null,
    queuedAt: null,
  });
}

/**
 * 在项目看板上**手工建一个任务**（用户 2026-10-14，参照同类产品的「＋」）。
 *
 *   · 只填标题 = 一张挂在看板上的卡（不起进程、不派活）；
 *   · 选了执行人 + `startNow` → **立刻派活**（跟同类产品"创建后 X 会立即开始工作"的说法一致）：
 *     发到那个人的 1:1 会话里，工作目录就是这个项目，状态转「进行中」；
 *   · 选了流程 + `startNow`（2026-10-26）→ **立刻发起一条流程实例**，卡绑住它（见 startCardFlow）。
 *     执行方式二选一：人 或 流程，不能同时给。
 *
 * 派活走的是和聊天完全相同的那条链路（dispatchToThread）/ 起流程走的是工作台那条引擎入口，
 * 不另造执行方式；失败不吞：卡照建，但状态留在原地并把原因抛出去，让人知道没跑起来。
 *
 * ⚠️ 手工卡**必须挂在某个项目下**（表里 projectId 非空、没有它看板也不认）——
 * 全局面板里点某一列的「＋」时，弹窗会让人先选一个项目，就是为这个。
 */

/**
 * **团队协作的建卡预检**（2026-11-09 用户定）：群在、群助手在、群助手是**项目经理岗**、群助手在群里。
 *
 * 建卡 / 改派 / 派发三处共用这一份判据（别各写一份）。执行时 `startCardInGroup` 还会再读一次 ——
 * 群助手可能被换人/退群，那时要在执行那一刻拒绝，而不是拿建卡时的结论硬跑。
 * 卡上**不记协调人**：协调人就是"此刻这个群的群助手"，现读现用。
 */
export function assertTeamGroup(groupId) {
  const group = store.getGroup(String(groupId));
  if (!group || group.dissolvedAt) throw new Error('选的那个群已经不在了');
  const assistant = group.assistantPersonaId ? store.getPersona(group.assistantPersonaId) : null;
  if (!assistant) throw new Error('这个群没有群助手 —— 团队协作要有群助手承接；先去群设置里指定一个');
  if (!can(assistant, 'team.coordinate')) {
    throw new Error(`这个群的群助手岗位是「${roleNameOf(assistant.roleKey) ?? '未设岗位'}」，不能承接团队协作卡 —— 团队协作要有「承接团队卡」权限的人当群助手，先去群设置里换一个`);
  }
  if (!group.members.some((m) => m.personaId === assistant.id)) throw new Error('这个群的群助手已经不在群成员里了');
  return group;
}

export function createProjectTask(project, {
  title,
  description = '',
  status = 'todo',
  personaId = null,
  flowTemplateId = null,
  // 派给真人（2026-10-31）：与 personaId / flowTemplateId 互斥；真人执行 = 挂名，不起会话
  assigneeUserId = null,
  startNow = false,
  createdBy = null,
  createdByUserId = null,
  creatorConvId = null,
  /*
   * 外部来源的稳定键（2026-11-09 起也是**幂等键**的落点）：同一项目下同一 externalKey
   * = 同一张卡。数字员工经"工作证"建卡时用它做去重（重试不会再建一张重复卡）——
   * 需要方先自己查过（store.getProjectTaskByExternalKey），这里只负责写进去。
   */
  externalKey = null,
  /*
   * 卡来源（2026-11-11）：正常人手卡 = null（store 默认 'manual'）；
   * 员工经建卡通道**补记**已发生的活 = 'backfill'（看板上标「补记」，且永不自动派活）。
   */
  source = null,
  /*
   * **团队协作模式**（2026-11-09 用户定）：派给一个**群**办，协调人是群上的群助手
   * （`groups.assistantPersonaId`，必须是项目经理岗），**卡上不记协调人** ——
   * 派发 / 子卡授权 / 回执每次都现读群助手，换人自动跟随。
   * 与 personaId / assigneeUserId / flowTemplateId 互斥（执行方式只能选一个）。
   */
  assigneeGroupId = null,
  // 协作子卡：挂在哪张主卡下（必须是一张团队协作的主卡；只允许一层，子卡不能再拆）
  parentTaskId = null,
} = {}) {
  const name = String(title ?? '').trim();
  if (!name) throw new Error('任务得有标题');
  const st = MANUAL_STATUSES.has(status) ? status : 'todo';
  if (assigneeGroupId && (personaId || flowTemplateId || assigneeUserId)) {
    throw new Error('执行方式只能选一个：派给数字员工、派给真人、由流程执行，或者派给一个群（团队协作）');
  }
  if (personaId && flowTemplateId) throw new Error('执行方式只能选一个：派给人，或者由流程执行');
  if (personaId && assigneeUserId) throw new Error('执行人只能选一个：数字员工或真人');
  if (flowTemplateId && assigneeUserId) throw new Error('执行方式只能选一个：派给真人，或者由流程执行');
  const persona = personaId ? store.getPersona(personaId) : null;
  if (personaId && !persona) throw new Error('选的这个人不在了');
  const theUser = assigneeUserId ? store.getUser(assigneeUserId) : null;
  if (assigneeUserId && !theUser) throw new Error('选的这个真人不在了');
  const flowTpl = flowTemplateId ? assertRunnableFlow(flowTemplateId) : null;
  /*
   * 团队协作的**建卡时预检**（2026-11-09）：群在、群助手在、群助手是项目经理、群助手在群里。
   * 执行时还会**再读一次**（群助手可能被换）—— 这里先挡掉"建出来注定派不出去"的卡。
   */
  let group = null;
  if (assigneeGroupId) group = assertTeamGroup(assigneeGroupId);
  /*
   * 协作子卡（2026-11-09）：数据层不变式 —— 挂团队协作主卡、同项目、同群、只一层、必须派人。
   * "是不是本群**当前**群助手"这条权限校验在 agent-cards 那条口（它才知道请求人是谁）。
   */
  let parent = null;
  if (parentTaskId) {
    parent = store.getProjectTask(String(parentTaskId));
    if (!parent) throw new Error('要挂的主卡不在了');
    if (parent.projectId !== project.id) throw new Error('协作子卡必须和主卡在同一个项目');
    if (!parent.assigneeGroupId) throw new Error('这张主卡不是团队协作模式（没派给群），不能拆子卡');
    if (parent.parentTaskId) throw new Error('子卡不能再拆子卡（只允许一层）');
    if (assigneeGroupId) throw new Error('协作子卡派给具体的人，不再派给群');
    if (!personaId) throw new Error('协作子卡要指定执行人（派给群里的人）');
    const pg = store.getGroup(parent.assigneeGroupId);
    if (!pg?.members?.some((m) => m.personaId === personaId)) throw new Error('子卡的执行人不在主卡那个群里');
  }

  const row = store.createProjectTask({
    projectId: project.id,
    title: name,
    description: String(description ?? '').trim(),
    status: st,
    assigneePersonaId: persona?.id ?? null,
    assigneeUserId: theUser?.id ?? null,
    // 选了流程：先把模板记在卡上；发起成功再写 flowRunId（见 startCardFlow）
    flowTemplateId: flowTpl?.id ?? null,
    // 项目经理经"工作证"接口建卡时带的身份（人手建是 null）
    createdBy,
    createdByUserId,
    // 建卡那次运行所在的会话（PM 在哪个群里建的卡，回执就送回哪儿；人手建是 null）
    creatorConvId,
    // 幂等键 / 外部来源键（2026-11-09）：数字员工建卡去重靠它
    externalKey,
    // 来源（2026-11-11）：补记卡标 backfill；不传走 store 默认 'manual'
    ...(source ? { source } : {}),
    // 团队协作 / 协作子卡（2026-11-09）
    assigneeGroupId: group?.id ?? null,
    parentTaskId: parent?.id ?? null,
  });

  // 「想法」不该被立刻派活/起流程 —— 它是"还没决定要不要做"，谈不上开始；
  // 真派了的话卡刚建完就被转成「进行中」，那一列等于白建。
  // 前端也会把那个勾选框灰掉，但**判据放服务端**才作数（接口谁都能直接调）。
  // 团队协作（群）也算"有执行方式"：待办 + 立即开始 → 派进群、由群助手承接。
  if ((!persona && !flowTpl && !group) || !startNow || st === 'idea') return store.getProjectTask(row.id);

  try {
    return startProjectTask(row.id);
  } catch (e) {
    // 没派出去也要说清楚：卡建了、状态没动（流程那条同样适用：实例没起就还是原来的状态）
    throw Object.assign(
      new Error(`任务建好了，但${flowTpl ? '流程没起来' : '没派出去'}：${e.message}`),
      { taskId: row.id },
    );
  }
}

/**
 * 把一张**已经在看板上的**卡派出去（2026-10-17 从 `createProjectTask` 里抽出来的）。
 *
 * 为什么抽：建卡时那个「立即开始」、卡片详情里点「保存并开始工作」、以及**把卡拖进「进行中」**
 * 必须是**同一条链路** —— 各写一份迟早走样（跟流程引擎复用 `dispatchToThread` 同一个道理）。
 * 派到执行人的 1:1 会话，工作目录就是这个卡挂的项目。
 * 执行方式选的是流程时（2026-10-26），这里换乘 `startCardFlow` —— 对外仍是"把这张卡开起来"
 * 同一个动作，调用方（建卡 / 拖进进行中 / 保存并开始）不用知道底下是哪种执行者。
 *
 * `allowIdea`：建卡时「想法」不该被 startNow 带去开工（那列刚建完就被转走，等于白建）；
 * 但人**亲手把卡从「想法」拖进「进行中」**是明确的指令，那时要放行（2026-10-17）。
 */

/*
 * 干活的节奏（2026-10-30）。
 *
 * 为什么挂在**每轮派活的文本**上、而不写进卡描述：卡描述是给雇主看的现场（建卡那一刻的快照），
 * 节奏是给执行的人看的规矩；写进描述里的话，改一次节奏得去改一堆存量卡。
 *
 * 为什么需要它：复盘"派人修 gate 往往很久"时看到的不是活难，是**把时间花在重新认识现场和反复试探上**
 * （实测：全量门禁 3 分半、单条用例几十秒；那张卡 8 分钟走了 33 步还在翻 HEAD 的旧文件）。
 * 这一段只讲节奏，不讲这个仓库的细节 —— 仓库细节在 skills/bandi-repo/SKILL.md。
 */
const PACE_BLOCK = [
  '【干活的节奏】',
  '· 动手前先一句话说清计划；别从"通读整个仓库"开始。',
  '· 跑检查先只跑红的那条（几十秒），全量（3 分半）只在交付前跑一次。',
  '· 每 15 步给自己一句进展，别闷头走；同一件事第二次还没成，就停下来先问。',
  '· 要并行也只并行一件：派了子调查员，就别自己再通读一遍。',
  '· 交不了就直说：做到哪、缺什么、要谁定 —— 比拖到最后说"做不完"强。',
].join('\n');
/**
 * **团队协作的派发**（2026-11-09 用户定）：把卡派进它挂的那个群，由**群助手**承接。
 *
 * 三条口径：
 *   · **卡上不记协调人** —— 每次派发/授权/回执都现读 `groups.assistantPersonaId`，
 *     群助手换人自动跟随（用户："执行时根据群动态取群助手，这样更准确"）；
 *   · **群助手必须是项目经理岗** —— 用户定的规则：拆卡人如果自己也是执行者，
 *     很容易"自己等自己"把任务卡死。岗位这道闸同时把"谁负责"钉死；
 *   · 派发落地 = 群里一条**可见派活票**（带卡号，可点开）+ 一条**不可见唤醒**给群助手
 *     （跟卡片回执同一口径：票给人看、silent 指令给 agent）。
 *
 * 群助手正忙/会话被占用时不硬塞：卡退回「待办」+ 排队标记，30 秒节拍重试（同直接派活）。
 */
function startCardInGroup(row, project) {
  const group = store.getGroup(row.assigneeGroupId);
  if (!group || group.dissolvedAt) throw new Error('这张卡挂的群已经不在了');
  const assistant = group.assistantPersonaId ? store.getPersona(group.assistantPersonaId) : null;
  if (!assistant) throw new Error('这个群没有群助手 —— 团队协作要群助手承接；先去群设置里指定一个');
  if (!can(assistant, 'team.coordinate')) {
    throw new Error(`这个群现在的群助手岗位是「${roleNameOf(assistant.roleKey) ?? '未设岗位'}」，不能承接团队协作卡 —— 去群设置里换一个有「承接团队卡」权限的人当群助手`);
  }
  if (!group.members?.some((m) => m.personaId === assistant.id)) throw new Error('这个群的群助手已经不在群里了');
  // 落到这个群**最新的一段会话**（一段没有就开一段）：派活票与唤醒都进群聊，雇主看得见
  const session = store.listGroupSessions(group.id)[0] ?? store.createGroupSession(group.id);
  if (!session) throw new Error('这个群的会话开不出来');
  const text = [
    `【任务 · ${project.name || project.id}】${row.title}（${row.id}）`,
    row.description ? `\n${row.description}` : '',
    '\n这是「团队协作」模式的卡：你是本群的群助手（项目经理），负责把活拆给群成员（子卡）、盯回执、把进度汇总回这张卡。',
    '拆子卡走建卡通道，带上 parentTaskId；子卡只能派给本群成员，别派给自己。',
    '\n' + PACE_BLOCK,
    '交付形态按【本轮任务合同】判断；收尾按【本轮契约】的交付声明写 [完成] / [受阻]，平台据此收卡。',
  ]
    .filter(Boolean)
    .join('\n');
  // 可见派活票：群里人看得到"这张卡派进本群了、谁承接"，点开直达卡详情
  store.addMessage({
    conversationId: session.id,
    role: 'assistant',
    personaId: assistant.id,
    text: `【任务卡】「${row.title}」—— 派到本群（团队协作），由群助手 ${assistant.name} 协调。`,
    meta: { type: 'card', cardId: row.id, title: row.title, status: row.status, assignee: null, mode: 'group' },
  });
  const res = dispatchEventToThread(session.id, `@${assistant.name} ${text}`, {
    personaId: assistant.id,
    projectId: project.id,
    // 卡带进合同（P5）：交付形态/验收按这张卡来；source:'group' 让 dispatch 不加"评论区"锚点块
    card: {
      title: row.title,
      description: row.description,
      status: row.status,
      projectName: project.name,
      source: 'group',
    },
    // silent：派活票给人看，这条唤醒是指令 —— 界面上不重复画（同卡片回执）
    meta: { silent: true },
  });
  if (!res) throw new Error('派不进这个群（会话或成员状态异常）');
  if (!res.run) {
    // 群助手正忙 / 会话被占：同直接派活 —— 退待办 + 排队标记，节拍重试
    store.updateProjectTask(row.id, { status: 'todo', runId: null, queuedAt: store.nowIso() });
    throw Object.assign(new Error('群助手正忙，排上队了（会自动再试，不用管）'), { code: 'busy' });
  }
  return store.updateProjectTask(row.id, {
    status: 'doing',
    conversationId: session.id,
    runId: res.run.id,
    queuedAt: null,
    notifiedFor: null, // 重新开跑 = 会有新产出：上一轮回执标记清掉
  });
}

/**
 * 「这张卡还在跑吗」—— **判据是那条运行还活着，不是"卡上挂着 runId"**（2026-11-20 修）。
 *
 * 实报（pt-4b6bf1ec / 用户："在跑吗？"+ E1048「存了，但没派出去：这张卡已经在跑了」）：
 * 卡是「进行中」、runId 指向 r-a6da3259，而那条运行 22:09 就被"服务重启"判死了 ——
 * 旧判据只看 `status==='doing' && row.runId`，于是**永远**判定在跑：重跑被拦、界面没有出口，
 * 只有把卡手动改回「待办」才能绕开。
 * 归因分两层，缺一条都不够：
 *   · **状态层**：重启判死的运行必须顺手把卡收掉（server.mjs 启动处调 onTaskRunFinished）；
 *   · **判据层**：闸门这边再兜一层 —— 只要那条运行不是 `running`，就不算在跑。
 *     这样任何路径留下的死 runId（崩溃、旧版本写下的残留、手工改库）都不会把卡焊死。
 * 代价是一次按主键的 `SELECT status`（走 idx），比"卡死一张卡"便宜得多。
 */
function cardStillRunning(row) {
  if (row.status !== 'doing' || !row.runId) return false;
  return store.getRunStatus(row.runId)?.status === 'running';
}

export function startProjectTask(id, { allowIdea = false } = {}) {
  const row = store.getProjectTask(id);
  if (!row) throw new Error('任务不存在');
  const project = store.getProject(row.projectId);
  if (!project) throw new Error('这张卡挂的项目已经不在了');
  /*
   * **执行方式是「流程」的卡**（2026-10-26）：不派人，起一条实例。
   * · 已经绑了实例的：推进/终止都归流程引擎，这里不许再"派"一次；
   * · 还没发起的（「想法」列建的那种）：拖着挪出「想法」= 明确要做了，放行。
   */
  if (row.flowRunId) throw new Error('这张卡由流程执行 —— 推进/终止去流程实例里，这里不用再派');
  if (row.flowTemplateId) {
    if (!allowIdea && row.status === 'idea') throw new Error('「想法」还没决定要不要做，先挪到「待办」再发起');
    return startCardFlow(row.id);
  }
  /*
   * **团队协作（派给群）**（2026-11-09）：不落执行人 1:1 工单会话，派进群、由群助手承接。
   * 群助手**现读**（执行时动态取，见 startCardInGroup 的注释），所以这里先判状态闸。
   */
  if (row.assigneeGroupId) {
    if (!allowIdea && row.status === 'idea') throw new Error('「想法」还没决定要不要做，先挪到「待办」再开始');
    if (cardStillRunning(row)) throw new Error('这张卡已经在跑了');
    return startCardInGroup(row, project);
  }
  if (!row.assigneePersonaId) throw new Error('先指定执行人，再开始');
  const persona = store.getPersona(row.assigneePersonaId);
  if (!persona) throw new Error('指定的执行人不在了');
  if (!allowIdea && row.status === 'idea') throw new Error('「想法」还没决定要不要做，先挪到「待办」再开始');
  if (cardStillRunning(row)) throw new Error('这张卡已经在跑了');

  /*
   * **这张卡自己的工单会话**（2026-10-18）：一条卡一条，返工续它。
   * 原来派进执行人的 1:1 —— 卡越干越多，聊天上下文被撑爆，而且一个员工同一时刻
   * 只能干一件活。现在卡的往来只落在这条会话里，不进消息列表（从工作台 / 任务进去）。
   */
  const conv = store.ensureExecConversation({
    personaId: persona.id,
    scope: `task:${row.id}`,
    title: `任务 · ${row.title}`,
    projectId: project.id,
  })?.id;
  if (!conv) throw new Error('这个执行人已经不在了');
  const text = [
    `【任务 · ${project.name || project.id}】${row.title}`,
    row.description ? `\n${row.description}` : '',
    `\n工作目录就是这个项目的目录：${project.root}`,
    `\n${PACE_BLOCK}`,
  ]
    .filter(Boolean)
    .join('\n');
  try {
    /*
     * 卡带进合同（2026-11-09 P5）：目标/交付形态/验收按这张卡来，别只剩一句"上面这条消息要办的事"。
     * `source:'board'` = 看板派活 —— dispatch 据此不加"来自评论区"的锚点块（那是评论场景专用）。
     */
    const { run } = dispatchToThread(conv, text, {
      projectId: project.id,
      card: {
        title: row.title,
        description: row.description,
        status: row.status,
        projectName: project.name,
        source: 'board',
      },
    });
    return store.updateProjectTask(row.id, {
      status: 'doing',
      conversationId: conv,
      runId: run.id,
      queuedAt: null,
      notifiedFor: null, // 重新开跑 = 会有新产出：上一轮的回执标记清掉，跑完要重新报
    });
  } catch (e) {
    /*
     * 「忙」不是失败（2026-10-18）：人满了 / 项目里正有别的一件在跑 ——
     * 卡退回「待办」并落一个排队标记，30 秒节拍会再试（schedules.retryQueuedTasks）。
     * 别的错（运行时不可用之类）才是真失败，交给上层报出去。
     */
    if (e?.code === 'busy') {
      store.updateProjectTask(row.id, { status: 'todo', runId: null, queuedAt: store.nowIso() });
      throw Object.assign(new Error(`排上队了：${e.message}（会自动再试，不用管）`), { code: 'busy' });
    }
    throw e;
  }
}

/* ------------------------------------------------ 跑完 ≠ 完成（2026-11-09 P4） */

/**
 * 这一轮员工最终说了什么 —— **交付声明只从这里读**（收尾钩子 `onTaskRunFinished` 用）。
 *
 * 内存里的 `finalText` 可能是空串（finalText 只来自 final 事件，被停/异常时没有），
 * 那就按"空回话"算 —— 不要拿 streamedText 替它开脱：屏幕上的过程话不是交付。
 *
 * P5（2026-11-09）：落库的回话会剥掉首行 `[完成]`（那是机器信号、不给雇主看，见
 * runs.persistReply），所以读库的路径要优先读 **run_events 的 `__done.finalText` 原文**；
 * 别拿剥过的消息当判据（否则 [完成] 永远判不出来）。2026-11-16 聊天立卡撤掉后，
 * 这里只剩收尾钩子一条路，读库兜底仍留着（重启后补记会用到）。
 */
function finalReplyTextOf(run) {
  if (run?.finalText != null) return String(run.finalText);
  if (!run?.id) return '';
  const done = store
    .listRunEvents(run.id)
    .map((e) => {
      try {
        return JSON.parse(e.evt);
      } catch {
        return null;
      }
    })
    .filter((j) => j?.type === '__done')
    .at(-1);
  if (done && typeof done.finalText === 'string') return done.finalText;
  if (!run.conversationId) return '';
  const reply = store
    .listMessages(run.conversationId)
    .filter((m) => m.role === 'assistant' && m.runId === run.id)
    .at(-1);
  return reply?.text ?? '';
}

/**
 * 运行状态 + 交付声明 → 卡面状态（收尾钩子用；状态只在这一个地方折，别另写三元）。
 *
 * `null` = 这次收尾**不改卡**（状态不认识，例如还没跑）；「中断」「待跑」也不在这里——
 * 中断是服务重启后的补记，不经过收尾钩子。
 */
function cardStatusAfterRun(runStatus, claim) {
  if (runStatus === 'done') return claim === 'done' ? 'review' : 'blocked';
  if (runStatus === 'stopped') return 'blocked';
  if (runStatus === 'failed') return 'failed';
  return null;
}

/**
 * 收尾说明（写进卡描述最后那段「[运行结束] …」）：只说这一轮**实际发生了什么**。
 * 员工声明了完成才写"回报完成"；没声明就如实写"没交回结论"——不替员工宣布干完了。
 * 受阻时把原因带进描述（首行/末行 `[受阻]` 后面那句话）：看板上一眼知道卡在哪，
 * 别逼人去会话里翻（原因截 120 字，长文留在会话）。
 */
function endNoteOf(run, claim) {
  if (run.status === 'stopped') return '被人停掉了，等你处理';
  if (run.status === 'failed') {
    const first = String(run.error ?? '').split('\n')[0].slice(0, 200);
    return `跑挂了${first ? `：${first}` : ''}`;
  }
  if (claim === 'done') return '跑完了，员工回报完成（[完成]），等你验收';
  if (claim === 'blocked') {
    // 原因取 `[受阻]` 后面那句话（首行/末行都认，P5 问答题常放末行）；去掉句尾标点再拼，免得「。，等你拍板」
    const reason = blockedReasonOf(finalReplyTextOf(run)).slice(0, 120).replace(/[。；;，,、\s]+$/, '');
    return `跑完了，员工自报受阻（[受阻]）${reason ? `：${reason}` : ''}，等你拍板`;
  }
  if (claim === 'silent') return '跑完了，但这一轮没有回话 —— 没有交回可验收的结论（没有 [完成] 声明），卡停在「已阻塞」';
  /*
   * 被**挂死检测**收的（2026-11-19 七改）：它**不是**"没交回结论"，也不是"活太长被砍"，
   * 是**进程没动静了**。措辞必须点明这一点，否则人会把"卡死"读成"平台嫌我任务大"
   * （实报 r-065508b4 / pt-a0d785d8）。
   */
  let limit = null;
  try {
    // 运行时把 usage 对象挂在 run.usageRecord 上（runs.mjs 的 finish）；库里那行是 JSON 串
    const u = run.usageRecord ?? JSON.parse(run.usage ?? '{}');
    // 老行只有 toolBudgetHit（次数尺子那阵的）或 limitHit:'time'（墙钟那阵的）
    if (u?.limitHit || u?.toolBudgetHit) limit = u;
  } catch {}
  if (limit) {
    const how = limit.idleMs
      ? `有 ${humanSpan(limit.idleMs)}没有任何进展`
      : limit.limitMs
        ? `跑到 ${humanSpan(limit.limitMs)}`
        : '到点上';
    return `跑完了，但这一轮${how}就收了 —— 卡停在「已阻塞」；再派一次（或回一句「继续」）它接着原来的会话往下做，不用重来`;
  }
  return '跑完了，但没有交回可验收的结论（没写 [完成]，也没写 [受阻]）—— 卡停在「已阻塞」';
}

/**
 * 排队中的卡：30 秒节拍试着重派（撞忙时登记的 queuedAt，见 startProjectTask）。
 *
 * 为什么必须有：并发闸（每人的 maxParallel + 项目安全网）拦下来的派活会撞'忙'。
 * 撞上就退回「待办」等人点，等于把人变成了重试按钮；这条让它自己等一会儿再来。
 * 顺序先进先出；还忙就跳过等下一拍，真失败（运行时不可用…）才清掉标记。
 */
export function retryQueuedTasks() {
  const started = [];
  for (const t of store.listQueuedProjectTasks()) {
    // 真人执行（2026-10-31）：挂名、不起会话，谈不上重派 —— 摘掉标记，别让它挂着排队。
    // （群卡 / 流程卡也排得上队：startProjectTask 自己会按执行方式分流 —— 群卡走
    // startCardInGroup，正是 2026-11-09 那条"群助手正忙 → 排队 → 节拍重试"的承诺。）
    if (t.assigneeUserId) {
      store.updateProjectTask(t.id, { queuedAt: null });
      continue;
    }
    try {
      startProjectTask(t.id);
      started.push(t.title);
    } catch (e) {
      if (e?.code === 'busy') continue; // 还忙，等下一拍
      store.updateProjectTask(t.id, { queuedAt: null }); // 真失败：别再无限重试
    }
  }
  return started;
}

/**
 * 卡停留超时的**升级提醒**（2026-11-14 用户口径：程序管过程，不等大模型自觉）。
 *
 * 起因：pt-41cda6ce 停在「待验收」一下午没人管 —— 验收人忘了、平台不吭声，
 * 雇主肉眼对账才发现。这类"停住没人推"的账，程序必须自己盯：
 *   · 「待验收」停过 reviewHours（默认 4h）→ 信箱催验收人：看证据点通过 / 退回；
 *   · 「已阻塞」停过 blockedHours（默认 24h）→ 信箱升级雇主：给输入或改派。
 *
 * 同一轮停留只提醒一次（内存 Set 记 key，key 带卡 updatedAt —— 卡被再动过 =
 * 新一轮停留重新计时）；重启后仍停着的卡会再催一次，算合理的重新可见。
 * 节流 10 分钟扫一次（外层节拍 30 秒，别每拍都全表扫）。
 */
let lastStaleSweepAt = 0;
const escalatedKeys = new Set();

export function escalateStaleCards({ reviewHours = 4, blockedHours = 24, nowMs = Date.now() } = {}) {
  // 节流与停留时长都按调用方给的 nowMs 算 —— 冒烟能拨时钟测"跨节流窗口的去重"
  if (nowMs - lastStaleSweepAt < 10 * 60 * 1000) return [];
  lastStaleSweepAt = nowMs;
  const out = [];
  for (const project of store.listProjects()) {
    for (const t of store.listProjectTasks(project.id)) {
      if (t.status !== 'review' && t.status !== 'blocked') continue;
      const hours = (nowMs - Date.parse(t.updatedAt)) / 3600_000;
      const limit = t.status === 'review' ? reviewHours : blockedHours;
      if (!Number.isFinite(hours) || hours < limit) continue;
      const key = `${t.status}:${t.id}:${t.updatedAt}`;
      // 同一轮停留只催一次：内存 Set 挡同进程的重扫；**信箱里这条升级已存在也跳过** ——
      // 应用重启会清空内存集合，没有信箱层这一道，重启后的第一次清扫就把同一轮
      // 停留再发一条（2026-11-15 实报：一张卡夜里发了 4 条）。卡被再动过（updatedAt
      // 变了）= 新一轮停留，重新计时再催。
      if (escalatedKeys.has(key)) continue;
      if (store.findNoticeByDedupeKey(`escalate:${key}`)) continue;
      escalatedKeys.add(key);
      const label = t.status === 'review' ? '待验收' : '已阻塞';
      const who = t.assigneePersonaId
        ? (store.getPersona(t.assigneePersonaId)?.name ?? '执行人')
        : '未指派';
      const notice = store.addNotice({
        kind: 'escalate',
        severity: 'warn',
        title: `卡「${String(t.title ?? '').slice(0, 40)}」停在「${label}」已 ${hours.toFixed(1)} 小时`,
        detail: `卡号 ${t.id} · 执行人 ${who} · 最后动静 ${t.updatedAt}。${
          t.status === 'review' ? '该验收了：看证据，通过就标完成，不通过就退回。' : '该拍板了：给输入，或改派。'
        }`,
        projectId: t.projectId ?? null,
        personaId: t.assigneePersonaId ?? null,
        conversationId: t.conversationId ?? null,
        // ⚠️ dedupeKey 必须带：内存 Set 一重启就清空 —— 没有它，重启后的第一次清扫
        // 会把同一轮停留再发一条（2026-11-15 实报：一张卡夜里发了 4 条）。
        // key 带卡 updatedAt：卡被再动过 = 新一轮停留，重新计时再催。
        dedupeKey: `escalate:${key}`,
      });
      out.push(notice);
    }
  }
  return out;
}

/**
 * 同题去重查询（2026-11-15，借鉴 Cumora COORDINATION.md 5e recently-created dedup）：
 * 15 分钟内**别人**建的同题卡 —— 第二个人再建就是重复产出（实报：嘉辉建了元仓设计稿、
 * 贺韬不知道又建了一份）。人自己建的、补记卡不算（有意为之）；已取消的卡不算。
 * 返回命中的那张卡（调用方指路），没有返回 null。
 */
export function findRecentSameTitle({ projectId, title, exceptPersonaId, withinMin = 15 } = {}) {
  const norm = (s) => String(s ?? '').replace(/[\s\u3000]+/g, '').toLowerCase();
  for (const t of store.listProjectTasks(projectId)) {
    if (t.status === 'cancelled') continue;
    if (!t.createdBy || t.createdBy === exceptPersonaId) continue;
    if (Date.now() - Date.parse(t.createdAt) > withinMin * 60 * 1000) continue;
    if (norm(t.title) && norm(t.title) === norm(title)) return t;
  }
  return null;
}

/**
 * 运行跑完时把**卡片**的状态收一下（2026-10-17 建；2026-11-09 P4 改口径）。
 *
 * 为什么必须有这一步：卡片派活后状态会停在「进行中」—— 人把运行停掉了/跑完了，看板得
 * 反映"这轮结束了、现在等谁"，否则一张卡永远挂着"进行中"。
 *
 * 落点（2026-11-09 P4：**跑完 ≠ 完成**。判据唯一实现在 delivery-claim.mjs）：
 *   · 完成 + 首行/末行 `[完成]`（员工声明交付）    → **待验收**：等人点头；
 *   · 完成 + 首行/末行 `[受阻]`（员工声明没干成）  → **已阻塞**：等人拍板；
 *   · 完成 + 没声明 / 空回话                    → **已阻塞**：没交回可验收结论。平台**不**
 *     替员工宣布"干完了"——真实事故 pt-a6841a5b/r-551f01e3：进程正常退出但回话是空的，
 *     卡却被自动推进「待验收」，用户判"这是在糊弄用户"；
 *   · 人停的（`已停止`）                        → **已阻塞**：等人决定下一步；
 *   · 跑挂了（`失败`）                          → **失败**：技术上跑挂，可重跑；
 *   · **绝不回「待办」** —— 有些待办会被自动重新派活，失败一次再派一次 → 死循环
 *     （「失败」「已阻塞」都不会被自动重派：重派只认「待办」+ queuedAt）。
 *
 * 只动"当前还是进行中"的卡：人已经手动改过状态（比如直接拖到已完成）就不覆盖 —— **卡的状态是人的指令**。
 *
 * `notify:false`（2026-11-20 加）：只收卡、不发回执。给**启动清账**用（reapStaleRuns 出来的
 * 那些运行）—— 它们是"上次开机时被打断"的旧事，不是刚发生的新结果：启动那一刻服务器还没
 * 开始接请求，却要挨个去唤醒建卡人的会话（每个都是一次真派活），一波重启就是一片莫名其妙的
 * 运行。卡照样落到「失败」、描述里照样补那行「跑挂了：服务重启…」，人打开看板就看得到。
 */
export function onTaskRunFinished(run, { notify = true } = {}) {
  if (!run?.id) return;
  const task = store.getProjectTaskByRunId(run.id);
  if (!task) return;
  /*
   * 卡不在「进行中」→ 人已经动过（拖到别的列 / 点了验收），**不覆盖**：卡的状态是人的指令。
   *
   * 唯一例外（2026-11-21）：**执行人自己用接口把卡上报成「待验收」**（routes/project.mjs 那扇窄门）。
   * 那不是"人改的"，是这一轮的交付动作 —— 必须补上 `[运行结束]` 那行、给派活人发回执，
   * 否则卡上永远缺一句"这轮干了什么"，人也收不到「请验收」。
   * 判据：状态是 review 且 `statusAt` 不早于本轮开始 —— 早就在待验收的卡不算（那是上一轮的事）。
   *
   * ⚠️ **起点从哪拿**（2026-11-21 实报 pt-b82d3193，这条判据第一版是死的）：
   * 第一版直接读 `run.startedAt`，可 `finishHooks` 拿到的是 runs.mjs 里的**内存 run 对象**，
   * 那个对象当时没有 `startedAt` 字段（只有 DB 行有）→ `!!run.startedAt` 恒为 false →
   * 判据never成立 → 员工用接口报的「待验收」既不补 `[运行结束]`、也不发回执，全程无声。
   * 现在两头都堵：runs.mjs 的内存 run 补了这个字段（正本），这里再回 DB 兜一次底（防回归）——
   * 回执这种东西**静默失效**最贵，宁可多一次行读取。
   */
  const runStartedAt = run.startedAt ?? store.getRunRow(run.id)?.startedAt ?? null;
  const reportedByThisRun =
    task.status === 'review' &&
    !!runStartedAt &&
    !!task.statusAt &&
    Date.parse(task.statusAt) >= Date.parse(runStartedAt);
  if (task.status !== 'doing' && !reportedByThisRun) return;
  // 完成态还要看**交付声明**：进程退出码 0 只说明这一轮结束了，不说明活干成了
  const claim = claimOf(finalReplyTextOf(run));
  const next = task.status === 'doing' ? cardStatusAfterRun(run.status, claim) : null;
  if (task.status === 'doing' && !next) return;
  // 已经上报过的不再按文本标记重判（标记漏写也不该把它写回"没交回结论"）
  const why = next ? endNoteOf(run, claim) : '跑完了，执行人已把卡上报「待验收」，等你验收';
  const descr = `${task.description ?? ''}`.trim();
  const updated = store.updateProjectTask(task.id, {
    ...(next ? { status: next } : {}),
    description: `${descr}${descr ? '\n\n' : ''}---\n[运行结束] ${why}`,
  });
  if (notify) notifyCardOwner(updated, why);
}

/**
 * 开机扫一遍**僵尸卡**：「卡说在跑，运行其实早就没了」（2026-11-20）。
 *
 * 为什么要单独扫、不能只靠 reapStaleRuns 带：reap 只处理"这一次开机时还在 running"的运行。
 * 上一次开机就用旧代码判死过的那批（运行已是 failed，卡还挂在「进行中」）不会被它碰到 ——
 * 实报的 pt-4b6bf1ec 正是这种存量：只修 reap 那条路，重启一次也不会好。
 *
 * 判据（三样同时成立才算僵尸，任缺一条都不动）：
 *   · 卡是「进行中」；
 *   · 卡上挂着 runId（人手动拖进「进行中」的卡没有 runId，那是**合法**状态，别当僵尸）；
 *   · 那条运行不是 `running`（含"库里根本没有这条"）。
 *
 * 收尾口径复用 `onTaskRunFinished`（唯一一份），但 `notify:false` —— 这是旧账，
 * 不该在启动时挨个去唤醒建卡人的会话。运行行都查不到的那种（手工改库/旧版本残留）
 * 没法臆测它跑成没跑成：只把 runId 摘掉，让人自己看。
 */
export function recoverInterruptedCards() {
  const fixed = [];
  const dropped = [];
  for (const p of store.listProjects()) {
    for (const t of store.listProjectTasks(p.id)) {
      if (t.status !== 'doing' || !t.runId) continue;
      const run = store.getRunRow(t.runId);
      if (run?.status === 'running') continue; // 真在跑，一个像素都不动
      if (!run) {
        store.updateProjectTask(t.id, { runId: null });
        dropped.push(t.id);
        continue;
      }
      onTaskRunFinished(run, { notify: false });
      fixed.push(t.id);
    }
  }
  return { fixed, dropped };
}

/**
 * PR 合并后把卡收一下（2026-10-17）：**只把「进行中」改成「待验收」**。
 *
 * 为什么不直接「已完成」：卡的状态是**人给的指令**（合并 ≠ 验收通过）。
 * 其他状态一律不动 —— 人已经拖到「已完成」的，别覆盖。
 */
export function afterMerged(task) {
  if (!task) return task;
  if (task.prState === 'merged' && task.status === 'doing') {
    const updated = store.updateProjectTask(task.id, { status: 'review' });
    notifyCardOwner(updated, 'PR 合并了，产出在卡上等你验收');
    return updated;
  }
  return task;
}

/**
 * 卡卡在「已阻塞」、但**客观证据**说明活其实做完了 → 推到「待验收」（2026-11-21）。
 *
 * 这一条专治实报 pt-4b6bf1ec：活干完了、PR 合并了、80 项冒烟全过，只因回话里漏写
 * `[完成]`，卡在「已阻塞」躺了一天，还得人来问"这是完成了吗"。以前只有 `afterMerged`
 * 管「进行中」→「待验收」，**阻塞的卡没人管**：PR 后来合了它也不会动。
 *
 * 四道闸，缺一不动（宁可不动，也不能替人翻案）：
 *   ① 只能是「已阻塞」—— 「进行中」归 afterMerged，「失败」要让人看见跑挂了（不能因为
 *      PR 合了就把"这轮崩了"这个信息抹掉），「待验收/已完成」更不该被系统改回去；
 *   ② 证据必须是 strong（见 delivery-evidence.mjs）：PR 合并 / CI 全绿且新鲜；
 *   ③ 人手动改成«已阻塞»的卡不动（`statusByUserId` 非空 = 人压着这事）；
 *   ④ 员工自己说"做不成/要拍板"（`[受阻]`）的不动 —— 证据强不代表他的顾虑消失。
 *
 * 推进的终点**只有「待验收」**：证据再硬也不越过验收人。这是 11-09「平台替员工宣布完成」
 * 那条实报划下来的线，至今不变。
 */
export function advanceByEvidence(task) {
  if (!task || task.status !== 'blocked') return task;
  // ③ 人压着的账，不替人翻
  if (task.statusByUserId) return task;
  // ④ 员工自报受阻的不翻案（只看尾部：最近一次 [运行结束] 一定在最后）
  const tail = String(task.description ?? '').slice(-400);
  if (tail.includes('员工自报受阻')) return task;

  const ev = evidenceOf(task);
  if (ev.verdict !== 'strong') return task;

  const descr = String(task.description ?? '').trim();
  const updated = store.updateProjectTask(task.id, {
    status: 'review',
    description: `${descr}${descr ? '\n\n' : ''}---\n[证据推进] ${evidenceNote(ev)}`,
  });
  notifyCardOwner(updated, `${ev.why} —— 已按证据转到「待验收」，等你点头`);
  return updated;
}

/**
 * 卡片回执（2026-10-24）：卡到了"要人拍板"的状态（待验收 / 已阻塞 / 失败），告诉**该知道的人**。
 *
 * 通知对象两级：**建卡人**优先（PM 建卡时记了身份，他答应雇主"有产出我再回你"，
 * 不推一把这句承诺就是空话）；建卡时没带身份的卡（有的员工不走"工作证"专用口，
 * 直接调通用接口），退**项目档案里绑的项目经理** —— 分派、验收、把关本来就是他的本分，
 * 项目档案里绑了谁，谁就是这里该被叫醒的人。
 *
 * 落两条消息（2026-10-24 用户定口径：**回执是执行者的汇报，不是"我"说的话**）：
 *   ① **执行人汇报**（可见）：assistant 名义、执行人的身份，带卡票 —— 人看到的是
 *      "嘉辉说这活到「待验收」了"，而不是右边冒出一条"我"发的系统话；
 *   ② **唤醒触发**（不可见）：`meta.silent` 的 user 触发给建卡人，让他跟进 ——
 *      这条是给 agent 看的指令（"按你对雇主的承诺跟进"），不是给人看的对话，
 *      界面上不画（chat.mjs 的 drawMessages 按 silent 过滤）。
 *
 * 会话定位三级：建卡会话（`creatorConvId`，他当时说话的地方）→ 他在的**群**（雇主看得到
 * 他的汇报）→ 他的 1:1。都找不到就放弃 —— 回执是尽力而为，卡的状态本身已经落库。
 *
 * 护栏：通知对象 = 执行人自己跳过（自己的活自己知道）；`notifiedFor` 按状态去重
 * （同一张卡收成同一状态只报一次；重新开跑会清掉，见 startProjectTask）。
 *
 * **唤醒给正常执行档（2026-11-12 修）**：以前扣 `sandbox: 'plan'`（只读），本意"只调度别动手"；
 * 但只读沙箱连命令通道都挡 —— 卡阻塞后 PM 连 GET 台账 / PATCH 卡都调不通，只能来问雇主
 * （实报：贺韬说"沙箱把命令全挡了，要么你本地查、要么你判迁移成没成"）。现在正常档：
 * 他能查台账、建卡、改卡、验收；"不许自己改仓库/部署"由身份卡与每轮合同约束。
 */
/*
 * ============================ 回执的「轮次戳」（2026-11-19） ============================
 *
 * 实报（pt-a0d785d8 / 用户截图 16:28）：卡第二次到「已阻塞」，回执的 `why` 与上一次
 * **逐字相同** —— 唤醒 PM 的那条 silent 消息也就逐字相同。同一个会话里连着两段一模一样的话，
 * 模型（合理但错误地）判定"平台把上一条又发了一遍"，于是回一句"我上次已经处理完了"就收工：
 * 卡明摆着还挂「已阻塞」，PM 却对雇主说"已重新开跑，在等他补交证据"（09:25 那轮更糟，
 * 它自认"属于 A 类进度查询、自己查台账"却一次接口都没调，直接复述了 08:28 的旧话）。
 *
 * 判据层的教训：**"发件人视角的重复" 和 "事件真的又发生了一次" 在文本上必须可分**，
 * 靠模型"读懂了没有"兜不住。所以每条回执都带这一次才有的东西：本轮起跑/收尾时刻、
 * 跑了多久、runId；这张卡如果是**一卡一会话**（exec 会话，execScope=`task:<卡id>`），
 * 再带「第 N 轮」。字面不同了，"重发"这个假设就不成立。
 *
 * 不额外加列：运行行本身就是事实来源（`store.listRuns` 按 startedAt 倒序）。
 * 群卡（派进群、一个会话跑很多张卡）**不数轮次** —— 那会把别人的轮次算进来，
 * 宁可不给这个数字，也不能给个错的。
 */
function hhmm(iso) {
  const ms = Date.parse(iso ?? '');
  if (!Number.isFinite(ms)) return '—';
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function receiptRoundOf(task) {
  if (!task?.runId) return null;
  const row = store.getRunRow(task.runId);
  if (!row) return null;
  const startMs = Date.parse(row.startedAt ?? '');
  const endMs = Date.parse(row.endedAt ?? '');
  let n = null;
  const conv = task.conversationId ? store.getConversation(task.conversationId) : null;
  if (conv?.execScope === `task:${task.id}`) {
    const runs = store.listRuns(task.conversationId); // 新 → 旧
    const idx = runs.findIndex((r) => r.id === task.runId);
    if (idx >= 0) n = runs.length - idx;
  }
  return {
    n,
    runId: row.id,
    clock: `${hhmm(row.startedAt)} → ${hhmm(row.endedAt)}`,
    span: Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs ? humanSpan(endMs - startMs) : '',
  };
}

/**
 * 卡片回执的唤醒文案（**单点**，notifyCardOwner 只负责发）。
 * 抽成导出是为了让 smoke 能断言"两轮的回执不一样"——文案本身是这次的修法。
 */
export function cardReceiptText({ task, personaName, why }) {
  const round = receiptRoundOf(task);
  const head = round?.n ? `【卡片回执 · 第 ${round.n} 轮】` : '【卡片回执】';
  const stamp = round
    ? `（这一轮 ${round.clock}${round.span ? `，跑了 ${round.span}` : ''}，runId=${round.runId}）`
    : '';
  // 只在本卡确实跑过不止一轮时说"不是重发" —— 第一轮说这句反而添乱
  // 措辞按状态分：待验收是"交回结果"，阻塞/失败才是"又停在这里"（2026-11-19 实跑发现：报「待验收」时
  // 写"又停在这里"，读起来像又出事了）
  const antiDup =
    round?.n > 1
      ? `⚠️ 这是**新一轮**${task.status === 'review' ? '交回的结果' : '又停在这里'}，不是上一条回执的重发：同一张卡每跑一轮都会再报一次，字面很像，但不是同一件事 —— ` +
        '上一轮你已经处理过，这一轮是退回去重跑之后的结果。回答雇主"现在什么情况"之前，先 GET 一次台账核卡，别凭上一句复述。'
      : '';
  return (
    `@${personaName} ${head}你建的卡「${task.title}」（${task.id}）到「${store.taskLabel(task.status)}」了 —— ${why}${stamp}。` +
    antiDup +
    '请按你对雇主的承诺跟进：**你是这张卡的验收人** —— 看执行人交回的结论/证据；' +
    '没交结论就把卡退回执行人补（PATCH status=待办 + startNow:true），或看证据直接判；' +
    '需要补跑就派回去。**不要自己改仓库/部署/改配置**。'
  );
}

function conversationOfPersona(personaId) {
  // 群优先：他在哪个群里说话，回执就落哪个群（雇主看得到）；没有群退他的 1:1
  const groups = store.listConversations().filter((c) => c.kind === 'group');
  for (const g of groups) {
    const thread = store.getConversation(g.id);
    if ((thread?.members ?? []).some((m) => m.personaId === personaId)) return thread.id;
  }
  const direct = store.listConversations().find((c) => c.kind !== 'group' && c.personaId === personaId);
  return direct?.id ?? null;
}

/**
 * **协作子卡的回执**（2026-11-09）：子卡到「待验收/阻塞/失败」时，叫醒的是**主卡执行群的
 * 当前群助手**（不是建卡人）—— 它负责把结果汇总回主卡。
 *
 * 与 notifyCardOwner 同一套"票给人看、silent 指令给 agent"的口径：群里落一条可见的子卡回执，
 * 再 silently 唤醒群助手。群助手拿不到（退群/换人成非 PM）就放弃 —— 回执是尽力而为，
 * 卡状态本身已经落库；子卡的状态变化该由群助手在群里处理。
 */
function notifyParentCoordinator(task, why) {
  if (task.notifiedFor === task.status) return;
  const parent = store.getProjectTask(task.parentTaskId);
  if (!parent?.assigneeGroupId) return;
  const group = store.getGroup(parent.assigneeGroupId);
  const assistant = group?.assistantPersonaId ? store.getPersona(group.assistantPersonaId) : null;
  if (!assistant) return;
  const session = store.listGroupSessions(group.id)[0] ?? null;
  if (!session) return;
  const assignee = task.assigneePersonaId ? store.getPersona(task.assigneePersonaId) : null;
  store.addMessage({
    conversationId: session.id,
    role: 'assistant',
    personaId: assignee?.id ?? null,
    text: `【子卡回执】「${task.title}」（${task.id}）到「${store.taskLabel(task.status)}」了 —— ${why}`,
    meta: {
      type: 'card',
      cardId: task.id,
      title: task.title,
      status: task.status,
      assignee: assignee?.name ?? null,
      parentId: parent.id,
    },
  });
  const round = receiptRoundOf(task);
  const stamp = round
    ? `（这一轮 ${round.clock}${round.span ? `，跑了 ${round.span}` : ''}，runId=${round.runId}）`
    : '';
  const res = dispatchEventToThread(
    session.id,
    `@${assistant.name} 【子卡回执】你拆的子卡「${task.title}」（${task.id}）到「${store.taskLabel(task.status)}」了 —— ${why}${stamp}。` +
      `请汇总到主卡「${parent.title}」（${parent.id}），并推进下一步。`,
    { personaId: assistant.id, projectId: parent.projectId, meta: { silent: true } },
  );
  if (res) {
    store.updateProjectTask(task.id, { notifiedFor: task.status });
    console.log(`[子卡回执] ${task.id} 「${task.status}」已通知群助手 ${assistant.name}`);
  }
}

function notifyCardOwner(task, why) {
  // 协作子卡走"群助手"那条（2026-11-09，见上）；普通卡照旧回建卡人
  if (task.parentTaskId) return notifyParentCoordinator(task, why);
  if (task.notifiedFor === task.status) return; // 这个状态已经报过
  if (task.createdBy === task.assigneePersonaId) return; // 自己派的活自己干，不用自己通知自己
  const project = store.getProject(task.projectId);
  const targetId = task.createdBy || project?.pmPersonaId || null;
  if (!targetId || targetId === task.assigneePersonaId) return;
  const persona = store.getPersona(targetId);
  if (!persona) return;
  const convId = task.creatorConvId || conversationOfPersona(targetId);
  if (!convId) {
    console.warn(`[卡片回执] ${task.id} 找不到「${persona.name}」的会话，没报成`);
    return;
  }
  // ① 执行人汇报（可见）：他干的活，由他说"到什么状态了"。带卡票，点进去验收。
  //    执行人查不到（被删了）也照样发 —— personaId 落 null，界面用默认头像名，话还是那句。
  /*
   * 卡票形态对齐派活卡（2026-11-16 用户定）：**@建卡人 + 一句请验收 + 卡票在后** ——
   * 卡到待验收就是叫建卡人来拍板，一句就够；原先那串
   * 「【卡片回执】「标题」（id）到「…」了 —— 跑完了…等你验收」太长，票上已有标题/状态/
   * 执行人，不必复述。mentionFirst 让气泡把这句画在卡票上面（chat.mjs 认这个标记）。
   * 状态不是待验收（阻塞/失败）时说"请跟进"，别对着坏消息说验收。
   */
  const assignee = task.assigneePersonaId ? store.getPersona(task.assigneePersonaId) : null;
  const ask = task.status === 'review' ? '请验收' : '请跟进';
  store.addMessage({
    conversationId: convId,
    role: 'assistant',
    personaId: assignee?.id ?? null,
    text: `@${persona.name} ${ask}`,
    meta: {
      type: 'card',
      cardId: task.id,
      title: task.title,
      status: task.status,
      assignee: assignee?.name ?? null,
      mentionFirst: true,
    },
  });

  // ② 唤醒建卡人（不可见触发）：上面那条是给人的，这条是给他的指令。
  //    文案跟他的职责对齐（2026-10-24 定口径：PM 的本分是调度；2026-11-12 改成"建卡人=验收人"）。
  //    ⚠️ 2026-11-12 修：这里以前扣 `sandbox: 'plan'`（只读），本意是"只调度别动手"——但只读沙箱
  //    连命令通道都挡，他连 GET 台账 / PATCH 卡都调不通（实报：卡阻塞后 PM 只能干看着，让雇主来点）。
  //    现在给正常档：他能查、能建卡、能改卡；"不许自己改仓库/部署"由身份卡与每轮合同约束。
  //   文案见 cardReceiptText（单点）：带**本轮指纹**（起跑/收尾时刻、时长、runId、第几轮），
  //   让"卡又停了一次"和"上一条回执被重发"在字面上分得开 —— 2026-11-19 实报就是分不开。
  const text = cardReceiptText({ task, personaName: persona.name, why });
  const res = dispatchEventToThread(convId, text, {
    personaId: persona.id,
    projectId: task.projectId,
    // silent：这条是平台给 agent 的唤醒指令，不是人说的话 —— 界面上不画（见上面的注释）
    meta: { silent: true },
  });
  if (res?.run || res?.queuedLater) {
    store.updateProjectTask(task.id, { notifiedFor: task.status });
    console.log(`[卡片回执] ${task.id} 「${task.status}」已通知 ${persona.name}${res.queuedLater ? '（他正忙，进了队列）' : ''}`);
  }
}

/**
 * **仓库值班写卡**（2026-10-17）：巡检（本机脚本，或平台里的定时任务）把"要人管的事"写进看板。
 *
 * 两条规矩，缺一不可：
 *   · **去重** —— 按 `projectId + externalKey` 找同一张卡（`pr:5` / `issue:2` / `note:x`）；
 *   · **保护人的指令** —— 重复巡检只更新标题与描述，**状态一律不动**（拖到「已完成」＝ 批准，删掉 ＝ 忽略）。
 *
 * `pr` 由 `git-repos.prFieldsOf()` 归一；只有真变了才写 —— 每次巡检都报"更新"，
 * 那个 ↻ 符号就没人信了。报上来是 merged 且卡在「进行中」，照样收成「待验收」（`afterMerged`）。
 *
 * 抽成函数是因为**两个调用方**：HTTP 的 `/api/projects/:id/repo-cards`（本机脚本用）
 * 与平台内的「PR 巡检」定时动作（直接调）。两处各写一遍迟早会跑偏。
 */
export function upsertRepoCard({ projectId, key, title, description = '', pr = null }) {
  // `pr` 必须是 `git-repos.prFieldsOf()` 归一过的五个字段；少一个就当没带（宁可不写，也别写半截）
  const patchPr = pr?.prRepo && pr?.prNumber ? pr : null;
  const existing = store.getProjectTaskByExternalKey(projectId, key);
  if (existing) {
    const patch = {};
    if (existing.title !== title) patch.title = title;
    if (existing.description !== description) patch.description = description;
    if (
      patchPr &&
      (existing.prRepo !== patchPr.prRepo ||
        existing.prNumber !== patchPr.prNumber ||
        existing.prState !== patchPr.prState ||
        existing.prTitle !== patchPr.prTitle)
    ) {
      Object.assign(patch, patchPr);
    }
    const changed = Object.keys(patch).length > 0;
    const next = changed ? store.updateProjectTask(existing.id, patch) : existing;
    return { task: changed ? afterMerged(next) : next, created: false, changed };
  }
  const task = store.createProjectTask({ projectId, title, description, status: 'todo', source: 'repo', externalKey: key });
  const withPr = patchPr ? store.updateProjectTask(task.id, patchPr) : task;
  return { task: patchPr ? afterMerged(withPr) : withPr, created: true, changed: true };
}

/**
 * 改一张手工卡（状态 / 执行人 / 标题描述）。只动手工卡，流程与聊天的卡改不了这里。
 *
 * ── **拖到「进行中」＝开工**（2026-10-17 用户要求对齐同类产品）──────────────
 * 同类产品的口径是：状态本身不是触发器，**「已指派 + 状态到位」**才是 ——
 * backlog 是停车场（分配了也不跑），移到 todo 那一刻已指派的 agent 立即开工。
 *
 * 我们的列与它一一对应：想法 ↔ backlog、待办 ↔ todo、进行中 ↔ in_progress。
 * 所以这里的规则是：**卡从别的列被拖进「进行中」/ 状态改成「进行中」，而它已经有执行人
 * → 走和「开始工作」按钮完全相同的那条链路派活**（`startProjectTask`），不是另造一套。
 *
 * 两个刻意的选择：
 *   · **没执行人的卡拖进来只改状态，不报错** —— 同类产品也是这样（人的活不需要 agent）。
 *     硬拦的话，"我自己干"这种用法就没了。
 *   · **派不出去就退回原状态**：卡要是留在「进行中」却没跑，看板上就成了一句假话。
 *     所以我们**先不写状态**，让 `startProjectTask` 一起写「进行中 + runId」；
 *     它抛错就什么都不动，把原因原样带出去（"没开工：他还在跑上一条…"）。
 */
export function updateProjectTask(id, fields = {}, { autoStart = true, actorUserId = null } = {}) {
  const cur = store.getProjectTask(id);
  if (!cur) throw new Error('任务不存在');
  const patch = {};
  if (fields.title !== undefined) {
    const t = String(fields.title).trim();
    if (!t) throw new Error('任务得有标题');
    patch.title = t;
  }
  if (fields.description !== undefined) patch.description = String(fields.description).trim();
  if (fields.status !== undefined) {
    if (!MANUAL_STATUSES.has(fields.status)) {
      // 状态只收码（2026-11-12）：写中文名 / 别的写法一律拒，并告诉他该写哪个码（别猜、别静默吞）
      const hit = Object.entries(store.TASK_LABEL).find(([, label]) => label === String(fields.status).trim());
      throw Object.assign(
        new Error(
          `状态只收码（${Object.keys(store.TASK_LABEL).join(' / ')}），收到「${fields.status}」${
            hit ? ` —— 「${fields.status}」是显示名，请写 "${hit[0]}"` : ''
          }`,
        ),
        { code: 'E2058' },
      );
    }
    patch.status = fields.status;
    /*
     * 「状态改动」归因（2026-11-03，补设备绑人的另一半）：谁改的状态记谁。
     * 本函数是**人改卡的唯一入口**（PATCH /api/projects/tasks/:id），actor 一定是个"人"——
     * 设备令牌来的也是归属人（auth.actorUser 对设备返回绑定的用户）。系统动作
     * （跑完收状态、协作卡同步）走 store 直写，不经过这里，不会冒充人。
     * 状态没真变（提交的和原来一样）就不记，免得详情页出现"张三改成待办"其实啥也没发生。
     */
    if (patch.status !== cur.status) {
      patch.statusByUserId = actorUserId ?? null;
      patch.statusAt = store.nowIso();
    }
  }
  if (fields.personaId !== undefined) {
    if (fields.personaId && !store.getPersona(fields.personaId)) throw new Error('选的这个人不在了');
    patch.assigneePersonaId = fields.personaId || null;
    // 执行人一格二选一（2026-10-31）：选了员工就清掉真人，别让一张卡挂着两个执行人；
    // 2026-11-09 起还可能是"从团队协作改回派人" —— 群那格也一并清掉（清成未分配同理）
    if (patch.assigneePersonaId) patch.assigneeUserId = null;
    patch.assigneeGroupId = null;
  }
  if (fields.assigneeUserId !== undefined) {
    // 派给真人 = 只挂名（不起会话、不派活）；与员工执行人互斥
    if (fields.assigneeUserId && !store.getUser(fields.assigneeUserId)) throw new Error('选的这个真人不在了');
    patch.assigneeUserId = fields.assigneeUserId || null;
    if (patch.assigneeUserId) patch.assigneePersonaId = null;
    patch.assigneeGroupId = null;
  }
  /*
   * 团队协作（2026-11-09）：改派给群 / 改回给人。执行方式一格三选一，别同时给两种
   * （不然一张卡既有人又有群，派发时会两套逻辑各跑一遍）。
   */
  if (fields.assigneeGroupId !== undefined) {
    if (fields.personaId !== undefined || fields.assigneeUserId !== undefined) {
      throw new Error('执行方式只能选一个：派给人，或者派给群（团队协作），别同时给');
    }
    const gid = fields.assigneeGroupId ? String(fields.assigneeGroupId) : null;
    if (gid) assertTeamGroup(gid);
    patch.assigneeGroupId = gid;
    if (gid) {
      patch.assigneePersonaId = null;
      patch.assigneeUserId = null;
    }
  }

  /*
   * **由流程执行的卡**（2026-10-26）：状态/执行人是流程引擎的，不是人能改的字段。
   * 推进去实例页点通过/驳回/终止；看板上这张卡也不给拖 —— 两本账各写一份就会互相覆盖。
   * 卡本身还是"这件事的说明"：标题、描述照常能改。
   */
  if (cur.flowRunId && (patch.status !== undefined || fields.personaId !== undefined || fields.assigneeUserId !== undefined || fields.assigneeGroupId !== undefined)) {
    throw new Error('这张卡由流程执行 —— 状态/执行人跟着流程走，去流程实例里推进或终止');
  }
  /*
   * **流程某一步的档案卡**（sourceKey = flow:…，见 ensureTaskCardForStep）同一条规矩：
   * 状态/执行人是引擎的，卡上改了也不会推进流程，只会造出"卡进行中、实例页 failed"
   * 的两本账（2026-11-13 用户实报）。正向的同步（节点变 → 卡跟着变）在文件头
   * 「步骤档案卡与节点同状态」那段；这里堵的是人手上半截。标题、描述照常能改。
   */
  if (
    String(cur.sourceKey ?? '').startsWith('flow:') &&
    (patch.status !== undefined || fields.personaId !== undefined || fields.assigneeUserId !== undefined || fields.assigneeGroupId !== undefined)
  ) {
    throw new Error('这张卡是流程某一步的档案 —— 状态/执行人跟着流程走，去流程实例里推进或重跑');
  }
  // 已经选了流程、还没发起的卡也不能改派给人（员工或真人一样）：执行方式在建卡时就定了，要换就删了重建
  if (cur.flowTemplateId && !cur.flowRunId && (fields.personaId !== undefined || fields.assigneeUserId !== undefined || fields.assigneeGroupId !== undefined)) {
    throw new Error('这张卡已经选了由流程执行 —— 要改回派人，删掉这张卡重新建');
  }

  /*
   * **还没发起的流程卡：状态改成「进行中」＝ 发起那条流程**（2026-10-26）。
   * 跟"待办 + 人 = 自动开工"同一个手感：状态就是指令。
   * 发起失败就不写状态（catch 里抛）—— 卡要是留在「进行中」却没起流程，看板上就是一句假话。
   */
  if (cur.flowTemplateId && !cur.flowRunId && patch.status === 'doing' && autoStart) {
    delete patch.status; // 状态交给 startCardFlow 落初值
    // 归因也撤掉（上面记的是"人改状态"，但这一下真正发生的动作是**发起流程**，
    // 状态由引擎写 —— 别让详情页显示"张三 改状态"，他点的是"发起"）
    delete patch.statusByUserId;
    delete patch.statusAt;
    const saved = store.updateProjectTask(id, patch);
    try {
      return startProjectTask(saved.id, { allowIdea: true });
    } catch (e) {
      throw Object.assign(new Error(`没发起：${e.message}`), { taskId: id, statusUnchanged: true });
    }
  }

  // 「拖进进行中」这一下要不要顺便开工 —— 看**改完之后**有没有执行人（本次改的优先）
  const toDoing = autoStart && patch.status === 'doing' && cur.status !== 'doing';
  const whoId = patch.assigneePersonaId !== undefined ? patch.assigneePersonaId : cur.assigneePersonaId;
  // 团队协作的卡没有 assigneePersonaId —— "拖进进行中 = 开工"这条同样适用（派进群）
  const groupId = patch.assigneeGroupId !== undefined ? patch.assigneeGroupId : cur.assigneeGroupId;
  if (toDoing && (whoId || groupId)) {
    delete patch.status; // 状态交给 startProjectTask 一起落（进行中 + runId）
    // 归因同上撤掉：这一下是"开工"，状态由 startProjectTask 写，不算人改状态
    delete patch.statusByUserId;
    delete patch.statusAt;
    const saved = store.updateProjectTask(id, patch);
    try {
      return startProjectTask(saved.id, { allowIdea: true });
    } catch (e) {
      // 状态还是原来那个（我们压根没写），字段改动留着 —— 别让人重填一遍
      throw Object.assign(new Error(`没开工：${e.message}`), { taskId: id, statusUnchanged: true });
    }
  }

  /*
   * **「待办」+ 已指定执行人 = 自动开工**（2026-10-18 用户定的口径）：
   * 想法阶段在评论区聊熟 → 状态改成「待办」→ 指定了人 → 自动流转下去，不用再点「开始工作」。
   *
   * 只在这两种变化上触发（顺手改个描述不该开跑）：
   *   · 状态从别的列改成「待办」。**「进行中」除外** —— 从跑着拖回「待办」是"停"，
   *     反手再派一次等于停不下来；
   *   · 卡本来就在「待办」，这次新指定/换了执行人（先改待办、后点人，顺序反过来也认）。
   * 「想法」阶段不跑（还没决定要不要做）；没指定人也不跑（那只是停车场）。
   */
  const nextStatus = patch.status !== undefined ? patch.status : cur.status;
  const becameTodo = autoStart && nextStatus === 'todo' && (!!whoId || !!groupId) && (
    (patch.status === 'todo' && cur.status !== 'todo' && cur.status !== 'doing') ||
    (cur.status === 'todo' && (
      (patch.assigneePersonaId !== undefined && !!patch.assigneePersonaId && patch.assigneePersonaId !== cur.assigneePersonaId) ||
      (patch.assigneeGroupId !== undefined && !!patch.assigneeGroupId && patch.assigneeGroupId !== cur.assigneeGroupId)
    ))
  );
  if (becameTodo) {
    const saved = store.updateProjectTask(id, patch); // 先落「待办」：startProjectTask 会把它推进「进行中」
    try {
      return startProjectTask(saved.id);
    } catch (e) {
      // 忙 → startProjectTask 已经把它留在「待办」+ 落了排队标记（节拍会自己再试）；别的错也停在待办
      throw Object.assign(new Error(`已改成「待办」，但没派出去：${e.message}`), { taskId: id, autoStartFailed: true });
    }
  }
  return store.updateProjectTask(id, patch);
}

/* ------------------------------------------ 流程的一步 → 一张任务卡（2026-10-19） */

/**
 * 这一步**对应的那张卡**：有就返回它，没有就**现开一张**并把它认下来。
 *
 * 为什么要这个口子：
 *   流程页那枚「对话」原来只弹一条窄栏，人想看的却是"这一步的活干成什么样、能不能改状态"。
 *   那正好是任务卡的形状 —— 但两边**在库里是两张表**：
 *     · 流程步骤 `workflow_tasks`（`wt2-xxx`，一笔办理一条）
 *     · 任务卡 `project_tasks`（`pt-xxx`，能拖能改能派活）
 *   拿 `wt2-` 去查任务卡直接 404。所以这里是那座桥：拿"某条流程的某一步"换一张卡。
 *
 * 怎么避免重复开卡（返回的时候进来两次就会开两张）——两道:
 *   ① `sourceKey = 'flow:<runId>:<nodeId>:<visit>'`，跟着卡一起存；
 *      **靠它找回已有的那张**（老卡没有这个字段，也能按标题兜一次，见 ②）；
 *   ② 老卡兜底：项目里已有一张「标题 = `<流程名> · <节点名>`」的卡就是它 ——
 *      那正是看板上流程行的写法（见 flowRows），人看着就是同一件事，不该再开一张。
 *
 * 卡上记 `sourceKey` / `sourceRunId`：**只用来认身份，不改它的脾气** ——
 * 它照样能拖、能改状态、能派活（跟手建的卡一样）。流程自己那套状态（`workflow_tasks`）
 * 不受这张卡影响：一个说"流程走到哪一步了"，一个说"这件事我知道不知道、
 * 要不要人盯着" —— 两件事，两个地方记，不强行同步（同步了反而会互相覆盖）。
 */
export function ensureTaskCardForStep(run, task) {
  if (!run || !task) throw new Error('找不到这一步');
  if (!run.projectId) throw new Error('这条流程没挂项目 —— 卡必须有地方放');
  const project = store.getProject(run.projectId);
  if (!project) throw new Error('这条流程挂的项目已经不在了');

  const sourceKey = `flow:${run.id}:${task.nodeId}:${task.visit ?? 1}`;
  const existing = store.listProjectTasks(project.id).find((t) => t.sourceKey === sourceKey)
    // 老卡（这一步之前被当成手工卡建过）：标题对得上就算 —— 只在没有 sourceKey 的记录里找
    ?? store.listProjectTasks(project.id).find(
      (t) => !t.sourceKey && String(t.title ?? '') === stepCardTitle(run, task),
    );
  if (existing) {
    // 认下来，下次就走 ① 那条快路
    if (!existing.sourceKey || !existing.sourceRunId) {
      return store.updateProjectTask(existing.id, { sourceKey, sourceRunId: run.id });
    }
    return existing;
  }

  /**
   * 状态**照这一步当下的状态**起（看板上就落在原来那列），不一律写成「待办」——
   * 写「待办」会让一张"其实已经办完了"的卡在看板上跑到最前面去，还平白多一件待办。
   * 「待办」+ 已指派人会自动开工（见 updateProjectTask 的口径），所以这里**不走那条路**：
   * 用 `createProjectTask` 建完直接补字段，不触发派活 —— 卡是"这一笔办理的档案"，
   * 不是新派出去的活。
   */
  return store.createProjectTask({
    projectId: project.id,
    title: stepCardTitle(run, task),
    description: stepCardDescription(run, task),
    status: MANUAL_STATUSES.has(task.status) ? task.status : 'todo',
    assigneePersonaId: task.assigneePersonaId ?? null,
    // ⚠️ sourceKey 必须**跟建卡同一条 INSERT**，不能建完再 update：
    //    中间崩一下就会留一张没有身份的卡，下次点进来又建一张（node:sqlite 没有
    //    better-sqlite3 的 db.transaction() 助手，两句话不在一个事务里）
    sourceKey,
    sourceRunId: run.id,
  });
}

/** 卡标题：跟看板流程行同一个写法（`流程名 · 节点名`），带第几次办理 */
function stepCardTitle(run, task) {
  const visit = task.visit > 1 ? `（第 ${task.visit} 次办理）` : '';
  return clip(`${run.title} · ${task.nodeName}${visit}`, TASK_LIMIT);
}

/** 卡描述：把这一步的起因写清楚 —— 打开卡的人（哪怕是几天后的自己）得知道它在哪条流程上 */
function stepCardDescription(run, task) {
  return [
    `流程：${run.title}（${store.workflowLabel(run.status)}）`,
    `这一步：${task.nodeName}${task.visit > 1 ? `（第 ${task.visit} 次办理）` : ''}`,
    run.intent ? `\n起因：${run.intent}` : '',
  ].join('\n').trim();
}
