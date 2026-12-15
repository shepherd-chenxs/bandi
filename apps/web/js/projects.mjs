/* projects.mjs —— 项目。
 * 2026-10-22 由 app.js（15537 行单文件）拆出，原生 ESM、无打包器；逻辑逐字搬运。 */
import { esc, personLabel, personaCan, roleNameOf, savePlace, setRoute, toast, userLabel } from './shell.mjs';
import { ICON_FOLDER, ICON_WB_BOARD, ICON_WB_CLOCK, ICON_WB_FLOW, api, createCombo, createDatePick, dtMin, handleCopyPaths, openCtxMenu, personaAvatar, post, personaByName, renderMarkdown, smAvatar, wireDialogHead } from './ui.mjs';
import { setNav } from './state.mjs';
import { breadcrumb, headRow } from './connectors.mjs';
import { confirmDo, askText } from './machine.mjs';
import { showView } from './list-pane.mjs';
import { wbCard } from './workflows.mjs';
import { hint, openFlowRun, paintRun, setListTitle } from './flowpages.mjs';
import { attsHtmlOf, firstMeaningfulLine, isMineHuman, isNarrowPh, mbOpenPicker, openConversation, streamRun, timelineOf } from './chat.mjs';
// 模型下拉：跟聊天输入框那颗同一个组件口径（清单走 60s 缓存，readModelList / modelItems）
import { modelItems, readModelList } from './composer-pickers.mjs';
// 权限档的中文名 + 清单（按执行人的运行时取）—— 与对话页输入框那颗共用同一份口径
import { SANDBOX_LABEL, sandboxItems } from './misc.mjs';
// 运行进度卡：对话页那一套（阶段/步数/用时/卡住提醒/停止生成）搬进任务卡讨论区 —— 2026-10-29 用户："对话里的那一套搬过来用"
import { createProgressCard } from './run-progress-card.mjs';
import { createLiveAnswer } from './run-live.mjs';
import { CHANNEL_FAIL_RE, fmtElapsed } from './run-progress.mjs';
import { $, S, statusText } from './core.mjs';
import { registerLayer, registerUp } from './navstack.mjs';
// 项目主页的「群」分区直接开群聊（groups.mjs 不反过来依赖本模块，静态引是安全的）
// gidOf：项目页改版（2026-12-10）按项目归会话时，群会话要拿群 id 去 groups 里查关联项目
import { gidOf, openGroupDetail } from './groups.mjs';
// 点左栏员工该开哪一段会话（2026-12-11 实报「点张坤开出空白」后抽出的纯函数，见模块头注释）
import { pickEmployeeConversation } from './project-employee.mjs';



/* ---------------------------------------------------------------- 项目 */

/**
 * 工作台里的「自动化」—— **定时任务 + 工作流**（2026-10-26 用户拍板）。
 *
 * 为什么单开一组、不塞进「项目」：项目是"在哪儿干活"，定时任务是"到点谁去干活"，
 * 工作流是"活儿按什么顺序走" —— 三件事的共同点是**让活自己动起来**，混进项目宫格里
 * 人会以为是某个项目的附属品（定时任务其实可以不关联项目）。以后再加触发器、监控之类，
 * 也落这一组。
 *
 * 「工作流」这颗磁贴原先单列一组（组名叫「工作流」、卡名叫「流程编排」），用户 2026-10-26
 * 截图拍板：**卡名改「工作流」，并进自动化这一组** —— 少一段标题，多一个同类邻居。
 *
 * `schedulesOnly`（2026-11-06 手机端开放定时任务）：窄屏宫格只画「定时任务」一格 ——
 * 工作流设计器（画布拖节点）在窄屏没法用，仍是 PC 独有。调用方见 experts.mjs 的
 * renderWorkbenchGrid：手机形态的功能子集从"全都不给"放开到"给定时任务"这一格。
 *
 * 已发布的流程**不混进这一组**：自动化放的是**入口**（定时任务 / 流程编排），
 * 一条已发布流程一格的话，发得越多这一组越长，入口反而被挤下去。
 * 它们单独在下面的「工作流」区铺（`workflows.mjs` 的 `workbenchFlowSection`，2026-12-05）：
 * 标题本身就分开了"入口"和"编好的流程"。`S.flowPublished` 还喂着那一区 ——
 * 另外建卡弹窗的「由流程执行」、定时任务的「哪条流程」、任务卡上的流程名也都用它。
 */
export function workbenchAutoSection({ schedulesOnly = false } = {}) {
  return `
    <div class="wb-sec">自动化</div>
    <div class="wb-grid">
      ${wbCard('cron', ICON_WB_CLOCK, '定时任务', '到点自动做一件事：指派人 / 团队协作 / 流程任务', 'data-schedules')}
      ${schedulesOnly ? '' : wbCard('flow', ICON_WB_FLOW, '流程编排', '画流程：节点、指派、发布', 'data-flow-design')}
    </div>`;
}



/**
 * 工作台里的「项目」入口 —— 点进去是项目列表，在那儿增删改查。
 *
 * 为什么要有项目：现在"在哪儿干活"只有 `personas.cwd` 一个字段，
 * 六个员工全指着同一个目录 —— 看着是对的，但一有第二个项目就会**安静地改错地方**。
 * 项目 = 给"在哪儿干活"起个名字、可复用、可写规矩的东西。
 * （以前这里那段话把"工作区"和"项目"当成两个词用 —— 其实是一个东西，现在统一叫项目。）
 *
 * 右边那个「任务看板」（2026-10-15）是**同一张看板，换个范围**：项目里看的是"这个项目的活"，
 * 这里看的是"所有的活"。所以它紧挨着「项目」放 —— 一个是"在哪儿干活"，一个是"都有什么活"。
 */
export function workbenchProjectSection({ withTasks = true, withProjects = true } = {}) {
  /* 分组名后面**不再挂计数**（2026-10-19 去掉）：`.wb-sec` 是一行小标题，
     上面写"项目 2"会被读成"有 2 个项目"，而它其实说的是"这一格有 2 块磁贴" ——
     两个意思撞在一个数字上。宫格里的东西一眼数得清，不需要计数。 */
  /* 「项目」这块磁贴桌面撤了（2026-12-05）：项目已升成 rail 上的一级栏，
     宫格里再放一块就是同一个列表两个入口 —— 跟 12-04「任务」升栏时的处理一模一样。
     ⚠️ **手机必须留着**：手机底部 tab 只有 工作台/通讯录/会话/我的，宫格是唯一入口。
     两块都撤（桌面）时整个分区不画 —— 不能留一行「项目」标题下面空空如也。 */
  if (!withProjects && !withTasks) return '';
  return `
    <div class="wb-sec">项目</div>
    <div class="wb-grid">
      ${withProjects ? wbCard('proj', ICON_FOLDER, '项目', '名字、目录、规矩都在这儿管', 'data-projects') : ''}
      ${/* 桌面**不给**「任务」这块（2026-12-04）：任务看板 12-04 已经升成一级栏，
           宫格里再放一块就是同一个看板两个入口 —— 点哪个都对，那一下犹豫就是多余成本。
         ⚠️ **手机必须留着**：手机底部 tab 只有 工作台/通讯录/会话/我的，没有「任务」，
           这块磁贴是手机上进看板的唯一门。所以按形态分，不是一刀切删掉。
         （磁贴名 2026-12-04 用户："任务看板磁铁名称改成任务" —— "看板"是形态，不是名字。） */ ''}
      ${withTasks ? wbCard('board', ICON_WB_BOARD, '任务', '所有项目的活，铺在同一张看板上', 'data-task-board') : ''}
    </div>`;
}



/**
 * 删除项目（列表三点菜单 / 详情页删除按钮共用）。
 * 内置项目不能删 —— 调用方负责别给它画入口。
 */
async function deleteProject(p) {
  if (!(await confirmDo(`删掉项目「${p.name}」？\n\n绑在它上面的会话会自动解绑（回到「默认项目」），会话本身不删。`))) return;
  try {
    await api('/api/projects/' + encodeURIComponent(p.id), { method: 'DELETE' });
    S.projSel = null;
    await openProjectsPage();
  } catch (e) {
    toast(e.message, 'error');
  }
}

/* ------------------------------------------------------ 项目页（2026-12-10 改版）
 *
 * 用户口径（两张截图 + 原话）：「左边是项目分组，分组下面是会话，右边是聊天框」——
 * 就是现在 agent 类工具的通用形态。改版前这一页是「左栏项目清单 / 右边四张统计卡」的
 * 主从页：项目只是个 CRUD 对象，跟谁聊过什么得回「消息」里翻。
 *
 * 现在：
 *   · 左栏 = **项目分组**（可折叠），每组下面挂这个项目的会话（含群会话、工单会话）；
 *     组头右缘两颗钮：＋ 在这个项目里开一段会话、⋯ 概览 / 任务看板 / 编辑 / 删除；
 *   · 右栏 = **聊天**，复用消息页那一整套（#chatView，一行没改）；
 *   · 统计卡那页（任务 / 流程实例 / 群 / 定时任务）没删，收进组的「⋯ › 项目概览」——
 *     它是"入口页"，本来就该按需进去，而不是占着右栏正中。
 *
 * 会话怎么归到项目：
 *   · 1:1 / 工单会话看 `conversations.projectId`（工单自带；1:1 是这次改版新建时写进去的）；
 *   · 团队会话的 `projectId` **就是它的团队（项目）**（2026-12-11 起群并入项目，不再有第二次跳转）；
 *   · 两边都取不到的老会话语归「未归属」一组 —— 不能因为没挂项目就从界面上消失。
 *
 * 手机端**不动**：那边是「列表 → 详情页」的单列形态（一级页不该同时塞两栏），
 * 这一版只改桌面宽屏，判据同全站（body.mb-narrow）。
 */

/** 展开着的项目 id（本地记住：这是"我想怎么看"，不是"我在哪一页"，所以不进 route） */
const PJ_OPEN_KEY = 'bandi.projectOpen';
let pjOpenSet = null;

function pjSaveOpen() {
  try { localStorage.setItem(PJ_OPEN_KEY, JSON.stringify([...(pjOpenSet ?? [])])); } catch { /* 隐私模式写不了，不影响用 */ }
}

function pjOpen() {
  if (pjOpenSet) return pjOpenSet;
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(PJ_OPEN_KEY) || 'null'); } catch { saved = null; }
  if (Array.isArray(saved)) {
    pjOpenSet = new Set(saved.map(String));
  } else {
    // 第一次进这一版：**有会话的项目默认展开** —— 一进来就能看见"聊过什么"；
    // 空项目保持收起（一排箭头下面全是空行，比不展开更乱）。存一次盘，之后听用户的。
    pjOpenSet = new Set();
    for (const c of S.conversations ?? []) {
      const pid = pjConvProject(c);
      if (pid) pjOpenSet.add(pid);
    }
    pjSaveOpen();
  }
  return pjOpenSet;
}

export function pjExpand(id) {
  if (!id) return;
  const s = pjOpen();
  if (!s.has(id)) { s.add(id); pjSaveOpen(); }
}

function pjToggle(id) {
  const s = pjOpen();
  if (s.has(id)) s.delete(id); else s.add(id);
  pjSaveOpen();
}

/** 这段会话属于哪个项目：会话自己的 projectId 优先，群再回 groups 里问一次 */
function pjConvProject(c) {
  if (!c) return null;
  if (c.projectId) return c.projectId;
  if (c.kind !== 'group') return null;
  const g = (S.teams ?? []).find((x) => x.id === gidOf(c));
  return g?.projectId || null;
}

const pjNewer = (a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? ''));

/* ===== 项目树 = 项目 → 数字员工（2026-12-11 用户口径） =====
 *
 * "左侧的那个我要的是数字员工，不是会话"：项目下面的叶子行是**项目成员**，
 * 一个人一行；会话是点进去以后的事。一个员工在一个项目里可能有好几段直聊，
 * 点他开**这个项目里最新**的那段；没有就新建一段挂在这个项目下。
 * 群聊单独一行（标「群」），它不是员工，是项目团队会话的入口。
 *
 * 2026-12-11 再改（用户：「私聊弹窗选谁，左侧就显示谁；没选就不显示」）：
 * 叶子行**不再无条件列出全部成员**，只列弹窗里点选过的人，默认一个都不显示。
 * 点选结果只是"我想怎么看"（跟展开哪些项目同一档），记在 localStorage；
 * 右键员工行「隐藏」= 把这一行从左侧收走。
 */

const pjTeamCache = new Map(); // projectId -> { members, count }
const pjTeamLoading = new Set();

/* 左侧显示哪些成员：`项目id\u0000员工id` 的集合（可多人；本地记，默认空 = 一个都不显示） */
const PJ_SHOWN_KEY = 'bandi.projectShown';
let pjShownSet = null;

function pjShownKey(projectId, personaId) {
  return `${projectId ?? '__none'}\u0000${personaId}`;
}

function pjShown() {
  if (pjShownSet) return pjShownSet;
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(PJ_SHOWN_KEY) || 'null'); } catch { saved = null; }
  pjShownSet = new Set(Array.isArray(saved) ? saved.map(String) : []);
  return pjShownSet;
}

function pjSaveShown() {
  try { localStorage.setItem(PJ_SHOWN_KEY, JSON.stringify([...(pjShownSet ?? [])])); } catch { /* 隐私模式写不了，不影响用 */ }
}

function pjIsShown(projectId, personaId) {
  return pjShown().has(pjShownKey(projectId, personaId));
}

/** 弹窗里点一位：**追加**到左侧（2026-12-11 用户：点嘉辉后贺韬要同时留着，不替换）。
 *  点完弹窗自己关；已经在左侧的人再点一次没有副作用。 */
function pjSelectShown(projectId, personaId) {
  pjShown().add(pjShownKey(projectId, personaId));
  pjSaveShown();
}

/** 右键「隐藏」：只把这一行从左侧收走，一个人 / 一段会话都不删 */
export function pjHideEmployee(projectId, personaId) {
  pjShown().delete(pjShownKey(projectId, personaId));
  pjSaveShown();
  renderProjectList();
}

function pjTeamOf(p) {
  const id = p?.id ?? '';
  return (S.teams ?? []).find((t) => (t.projectId ?? t.id) === id) ?? null;
}

/** 团队缓存：成员数变了（拉人 / 退人）就重取；没变不重复打接口 */
function pjCachedMembers(p) {
  const want = pjTeamOf(p)?.memberCount ?? 0;
  const hit = pjTeamCache.get(p.id);
  return hit && hit.count === want ? hit.members : null;
}

function pjEnsureMembers(p) {
  const want = pjTeamOf(p)?.memberCount ?? 0;
  if (pjCachedMembers(p)) return;
  if (pjTeamLoading.has(p.id)) return;
  if (!want) {
    pjTeamCache.set(p.id, { members: [], count: 0 });
    return;
  }
  pjTeamLoading.add(p.id);
  api('/api/projects/' + encodeURIComponent(p.id) + '/team')
    .then((d) => pjTeamCache.set(p.id, { members: d?.team?.members ?? [], count: want }))
    .catch(() => pjTeamCache.set(p.id, { members: [], count: want }))
    .finally(() => {
      pjTeamLoading.delete(p.id);
      // 成员到了再画一次；不在项目页时 renderProjectList 自己会 guard
      try { renderProjectList(); } catch { /* ignore */ }
    });
}

/** 从会话反推"没挂项目、聊过的人"（「未归属」那一组用；挂了项目的不走这里） */
function pjPeopleFromConvs(projectId) {
  const map = new Map();
  for (const c of S.conversations ?? []) {
    if (c.kind !== 'direct' || (c.projectId ?? null) !== (projectId ?? null) || c.hiddenAt || !c.personaId || map.has(c.personaId)) continue;
    const persona = pjPersona(c.personaId);
    map.set(c.personaId, { personaId: c.personaId, name: persona?.name ?? c.personaName ?? '未命名' });
  }
  return [...map.values()];
}

/**
 * 「可选的人」= **项目团队成员**，没有就是空。
 * 不再拿"这个项目里聊过的人"反推（2026-12-11 用户：默认项目没有成员，私聊里却列出一堆
 * 数字员工）—— 那些老会话仍能从「聊天记录」/「未归属」里找回，不靠这个弹窗兜底。
 */
function pjPickablePeople(p) {
  const members = pjCachedMembers(p);
  if (!members || !members.length) return [];
  return members.map((m) => ({
    personaId: m.personaId,
    name: m.name ?? pjPersona(m.personaId)?.name ?? '未命名',
  }));
}

/** 左侧列出的员工 = 弹窗里点选过的；没选就不出现（默认全不显示） */
function pjProjectEmployees(p) {
  return pjPickablePeople(p).filter((e) => pjIsShown(p.id, e.personaId));
}

/** 未归属：只按"有直聊的人"列，不列会话 */
function pjLooseEmployees() {
  return pjPeopleFromConvs(null);
}

/** 这个项目的最新团队会话（没有就 null） */
function pjLatestGroup(p) {
  const pid = p?.id ?? null;
  return (S.conversations ?? [])
    .filter((c) => c.kind === 'group' && !c.hiddenAt && (c.projectId ?? null) === pid)
    .sort(pjNewer)[0] ?? null;
}

/** 点员工：开他**在这个项目下**最近一段有内容的直聊（会话跟项目挂钩，不串别的项目）；
 *  本项目下一段都没聊过才复用本项目下的空壳；空壳也没有才新建并挂到点中的项目下。
 *  高亮以"点中的那一行"为准（S.projEmpSel），不跟会话的 projectId 串到别的项目。
 *
 *  2026-12-11 实报（点张坤却开出一段空白）：判定顺序见 `project-employee.mjs` ——
 *  空壳只在"这个人一段都没聊过"时才是复用目标，不能盖过最近那段真会话。
 *  2026-12-12 实报（瑞福吉项目里点嘉辉看到别的项目的记录）：候选会话一律先按项目筛。
 */
async function openProjectEmployee(projectId, personaId) {
  S.projEmpSel = { projectId: projectId || null, personaId };
  const conv = pickEmployeeConversation(S.conversations, { projectId, personaId });
  if (conv) return openProjConversation(conv.id, { fromEmployee: true });
  try {
    const persona = pjPersona(personaId);
    const d = await post('/api/conversations', {
      personaId,
      title: `和 ${persona?.name ?? '数字员工'}`,
      ...(projectId ? { projectId } : {}),
    });
    const { load } = await import('./state.mjs');
    await load();
    await openProjConversation(d.conversation.id, { fromEmployee: true });
  } catch (e) {
    toast(e.message, 'error');
  }
}

/** 点群聊：开这个项目最新的团队会话；没有就让服务端 ensure 一段 */
async function openProjectGroup(projectId) {
  const p = (S.projects ?? []).find((x) => x.id === projectId) ?? null;
  const conv = pjLatestGroup(p);
  if (conv) return openProjConversation(conv.id);
  try {
    const d = await post(`/api/projects/${encodeURIComponent(projectId)}/sessions`);
    const { load } = await import('./state.mjs');
    await load();
    await openProjConversation(d.conversation.id);
  } catch (e) {
    toast(e.message, 'error');
  }
}

/** 群聊一行：项目团队会话入口（`conv` 为空 = 还没有，点了让服务端 ensure 一段） */
function pjGroupChatHtml(p, conv) {
  const on = S.route?.view === 'projConv' && conv && S.conversation?.id === conv.id;
  const ava = personaAvatar(null, 'grp', '群');
  const attrs = conv
    ? `data-conv="${esc(conv.id)}"`
    : `data-grp-proj="${esc(p?.id ?? '')}"`;
  return `<div class="pj-sess${on ? ' active' : ''}" ${attrs} title="项目群聊">
    <span class="pj-sess-ava">${ava}</span><span class="pj-sess-t">群聊</span><i class="pj-sess-tag" title="群聊">群</i>
  </div>`;
}

/** 数字员工一行：高亮以"点中的那一行"为准（S.projEmpSel），不跟会话自己的 projectId 串组 */
function pjEmpHtml(p, emp) {
  const sel = S.projEmpSel;
  const on = sel
    ? (sel.personaId === emp.personaId && (sel.projectId ?? null) === (p?.id ?? null))
    : (S.route?.view === 'projConv'
      && S.conversation?.personaId === emp.personaId
      && (S.conversation?.projectId ?? null) === (p?.id ?? null));
  const persona = pjPersona(emp.personaId);
  const ava = personaAvatar(persona, '', emp.name);
  return `<div class="pj-sess${on ? ' active' : ''}" data-emp="${esc(emp.personaId)}" data-proj="${esc(p?.id ?? '')}" title="${esc(emp.name)}">
    <span class="pj-sess-ava">${ava}</span><span class="pj-sess-t">${esc(emp.name)}</span>
  </div>`;
}

/** 一个项目分组：组头 + 展开后的「群聊入口 + 数字员工」；`p` 为 null = 「未归属」那一组 */
function pjGroupHtml(p, { employees = [], forceOpen = false } = {}) {
  const isLoose = !p;
  const id = isLoose ? '__none' : p.id;
  const open = forceOpen || pjOpen().has(id);
  const groupConv = pjLatestGroup(p);
  const showGroup = p ? ((pjTeamOf(p)?.memberCount ?? 0) > 0 || !!groupConv) : !!groupConv;
  const chev = '<svg class="pj-chev" viewBox="0 0 12 12" aria-hidden="true"><path d="M4.3 2.4 7.9 6l-3.6 3.6"/></svg>';
  const head = isLoose
    ? `<div class="pj-grp-head is-loose" data-pj-grp="${id}">
         ${chev}
         <span class="pj-grp-name">未归属</span>
       </div>`
    : `<div class="pj-grp-head" data-pj-grp="${esc(p.id)}" title="${esc(p.root ?? '')}">
         ${chev}
         <span class="pj-grp-name">${esc(p.name)}</span>
         ${p.builtIn ? '<i class="b-inline">内置</i>' : ''}
         <button type="button" class="pj-grp-btn" data-pj-new="${esc(p.id)}" title="选择左侧显示的成员" aria-label="选择左侧显示的成员">＋</button>
         <button type="button" class="pj-grp-btn" data-pj-more="${esc(p.id)}" title="更多操作" aria-label="更多操作">⋯</button>
       </div>`;
  const rows = open
    ? `<div class="pj-sess-list">
         ${showGroup ? pjGroupChatHtml(p, groupConv) : ''}
         ${employees.map((e) => pjEmpHtml(p, e)).join('')}
       </div>`
    : '';
  return `<div class="pj-grp${open ? ' open' : ''}" data-pj-id="${esc(id)}">${head}${rows}</div>`;
}

/** 左栏接线（每次重画都要重挂：innerHTML 换过，监听不会跟过来） */
function wirePjTree() {
  const body = $('listBody');
  if (!body) return;
  body.querySelectorAll('[data-pj-grp]').forEach((el) => {
    el.onclick = () => {
      const id = el.dataset.pjGrp;
      if (id !== '__none') {
        S.projSel = id;
        // 右栏正停在这一页的空态上 → 跟着换"当前项目"；正在聊天就别打断
        if (S.route?.view === 'projects') showProjHome((S.projects ?? []).find((x) => x.id === id) ?? null);
      }
      pjToggle(id);
      renderProjectList();
    };
  });
  body.querySelectorAll('[data-pj-new]').forEach((btn) => {
    btn.onclick = (e) => {
      e.stopPropagation();   // 别顺手把组收起来
      const p = (S.projects ?? []).find((x) => x.id === btn.dataset.pjNew);
      if (p) pjPickDialog(p);
    };
  });
  body.querySelectorAll('[data-pj-more]').forEach((btn) => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const p = (S.projects ?? []).find((x) => x.id === btn.dataset.pjMore);
      if (!p) return;
      const r = btn.getBoundingClientRect();
      const group = (S.teams ?? []).find((g) => g.projectId === p.id && !g.dissolvedAt);
      openCtxMenu(r.left, r.bottom + 4, [
        ...(group ? [{ label: '项目团队设置', run: () => openGroupDetail(group.id) }] : []),
        { label: '项目概览', run: () => openProjOverview(p) },
        { label: '任务看板', run: () => openProjectDetail(p.id, { fullBoard: true }) },
        { label: '编辑项目', run: () => editProjectDialog(p) },
        ...(p.builtIn ? [] : [{ label: '删除项目', danger: true, run: () => deleteProject(p) }]),
      ]);
    };
  });
  body.querySelectorAll('.pj-sess[data-conv]').forEach((el) => {
    el.onclick = () => openProjConversation(el.dataset.conv).catch((e) => toast(e.message, 'error'));
  });
  body.querySelectorAll('[data-grp-proj]').forEach((el) => {
    el.onclick = () => openProjectGroup(el.dataset.grpProj);
  });
  body.querySelectorAll('[data-emp]').forEach((el) => {
    el.onclick = () => openProjectEmployee(el.dataset.proj || null, el.dataset.emp);
  });
  // 正在看的那一段滚进视野（项目多、会话多时左栏一屏放不下）
  body.querySelector('.pj-sess.active')?.scrollIntoView({ block: 'nearest' });
}

/**
 * 项目列表（左栏那一列）。**只画左栏**，不碰右侧 —— 所以搜索时能只重画它，
 * 输入框不失焦（跟 renderFlowList / renderPluginMaster 一个路数）。
 *
 * 守卫跟别的左栏渲染一样：这一栏此刻不属于项目页就一个字都别画
 * ​（`#search` 的输入事件是**挂在全站共用元素上**的，离开这页不会自动摘）。
 */
export function renderProjectList() {
  if (!(S.nav === 'projects' || S.nav === 'plugins') || !S.projectList) return;
  const raw = String(S.filter ?? '').trim();
  if (document.body.classList.contains('mb-narrow')) return renderProjectListPhone(raw);

  const q = raw.toLowerCase();
  const projects = S.projects ?? [];

  /*
   * 搜索口径（2026-12-11）：**项目名 / 目录**命中 → 整个项目的员工都列；
   * 否则按员工名 / 他在这项目里的会话标题筛。都不命中的项目整组不出现。
   */
  const hitProj = (p) => !q || `${p.name ?? ''} ${p.root ?? ''}`.toLowerCase().includes(q);
  const hitEmp = (p, e) => {
    if (!q) return true;
    if (String(e.name ?? '').toLowerCase().includes(q)) return true;
    const pid = p?.id ?? null;
    return (S.conversations ?? []).some(
      (c) => c.kind === 'direct' && !c.hiddenAt && (c.projectId ?? null) === pid
        && c.personaId === e.personaId && String(c.title ?? '').toLowerCase().includes(q),
    );
  };

  const groups = [];
  for (const p of projects) {
    pjEnsureMembers(p);
    const all = pjProjectEmployees(p);
    const hp = hitProj(p);
    const shown = hp ? all : all.filter((e) => hitEmp(p, e));
    if (!hp && !shown.length) continue;
    groups.push(pjGroupHtml(p, { employees: shown, forceOpen: !!q }));
  }
  const looseShown = pjLooseEmployees().filter((e) => hitEmp(null, e));
  if (looseShown.length) groups.push(pjGroupHtml(null, { employees: looseShown, forceOpen: !!q }));

  const body = $('listBody');
  if (!groups.length) {
    body.innerHTML = projects.length
      ? `<div class="empty" style="padding:36px 12px">没有匹配「${esc(raw)}」的项目或员工</div>`
      : `<div class="empty" style="padding:36px 12px">还没有项目<br />点右上角 ＋ 新建一个</div>`;
    return;
  }
  body.innerHTML = `<div class="pj-tree">${groups.join('')}</div>`;
  wirePjTree();
}

/**
 * 手机端的项目列表。
 *
 * 2026-12-10 第二改：底部 tab 的「消息」撤掉后，手机上不能只剩下项目清单 ——
 * 那样 1:1 会话就没入口了。所以这一版把**项目行 + 它下面的会话行**一起列。
 *
 * 2026-12-13 用户改口（截图："这个数字员工列表和群聊放到项目页"）：手机上这一列**只留项目行**，
 * 群聊与数字员工搬进项目详情页（renderProjDetail 的窄屏分支）—— 项目多了以后，每个项目
 * 底下拖一串会话，一屏看不到两个项目；详情页里再挑人，跟"进项目再干活"的心智一致。
 * 「未归属」没有项目页可放，仍留在列表里。PC 端（renderProjectList）一个像素不动。
 */
function renderProjectListPhone(raw) {
  const q = raw.toLowerCase();
  const projects = S.projects ?? [];
  const hitProj = (p) => !q || `${p.name ?? ''} ${p.root ?? ''}`.toLowerCase().includes(q);
  const hitEmp = (p, e) => {
    if (!q) return true;
    if (String(e.name ?? '').toLowerCase().includes(q)) return true;
    const pid = p?.id ?? null;
    return (S.conversations ?? []).some(
      (c) => c.kind === 'direct' && !c.hiddenAt && (c.projectId ?? null) === pid
        && c.personaId === e.personaId && String(c.title ?? '').toLowerCase().includes(q),
    );
  };
  const parts = [];
  for (const p of projects) {
    pjEnsureMembers(p);
    /* 员工行不画了，但搜索仍要认人：搜到某个成员时，把他所在的项目留下（进去就能找到他）。 */
    const all = pjPickablePeople(p);
    const hp = hitProj(p);
    const shown = hp ? all : all.filter((e) => hitEmp(p, e));
    if (!hp && !shown.length) continue;
    parts.push(`<div class="item pj-row" data-proj-sel="${esc(p.id)}">
              <div class="pj-name">${esc(p.name)}</div>
              ${p.builtIn ? '<i class="pj-tag">内置</i>' : ''}
            </div>`);
  }
  const looseShown = pjLooseEmployees().filter((e) => hitEmp(null, e));
  if (looseShown.length) {
    parts.push('<div class="pj-grp-head is-loose"><span class="pj-grp-name">未归属</span></div>');
    parts.push(`<div class="pj-sess-list">${looseShown.map((e) => pjEmpHtml(null, e)).join('')}</div>`);
  }

  const body = $('listBody');
  body.innerHTML = parts.length
    ? parts.join('')
    : (S.projects ?? []).length
      ? `<div class="empty" style="padding:36px 12px">没有匹配「${esc(raw)}」的项目或员工<br /><span class="dim" style="font-size:12px">也可以试试搜工作目录</span></div>`
      : `<div class="empty" style="padding:36px 12px">还没有项目<br /><span class="dim" style="font-size:12px">在桌面端新建后，这里就能看到</span></div>`;
  body.querySelectorAll('[data-proj-sel]').forEach((el) => {
    el.onclick = () => openProjectsPage(el.dataset.projSel).catch((e) => toast(e.message, 'error'));
  });
  body.querySelectorAll('.pj-sess[data-conv]').forEach((el) => {
    el.onclick = () => openProjConversation(el.dataset.conv).catch((e) => toast(e.message, 'error'));
  });
  body.querySelectorAll('[data-grp-proj]').forEach((el) => {
    el.onclick = () => openProjectGroup(el.dataset.grpProj);
  });
  body.querySelectorAll('[data-emp]').forEach((el) => {
    el.onclick = () => openProjectEmployee(el.dataset.proj || null, el.dataset.emp);
  });
}

/**
 * 项目页。
 *
 * 桌面（2026-12-10 改版）：左栏 = 项目分组 + 会话，右栏 = 聊天。
 *   · 进来默认落在空态（`showProjHome`）—— 没选会话时不该硬塞一张统计卡，
 *     那会让人以为"这一页就是看数字的"；
 *   · 点会话 → `openProjConversation` 打开聊天；点组头 → 展开/收起；
 *   · 项目本身的管理（概览/看板/编辑/删除）在组头的 ⋯ 里。
 *
 * 手机：左栏是「项目行 + 会话行」（点项目进详情、点会话进聊天，见 renderProjectListPhone），
 *       右区仍是项目详情那四张统计卡。
 */
export async function openProjectsPage(selectId, { convId = null } = {}) {
  // 进项目页先摘员工选中：那是上一段会话的高亮，别挂在新页面上
  S.projEmpSel = null;
  /* 2026-12-10：手机底部 tab 也换成「项目」了（原来落「工作台」，是因为手机没有项目 tab），
     两端统一落「项目」，tab 才亮得起来。
     `skipOpen`：本函数自己就是被打开的那一页，别让 setNav 再开一遍默认页抢渲染。 */
  if (S.nav !== 'projects') setNav('projects', { skipOpen: true });
  setRoute('projects');
  S.projects = (await api('/api/projects')).projects ?? [];
  const view = $('pluginView');
  view.classList.remove('kb-page'); // 详情按普通长页面滚，不套看板那套满屏布局
  S.projectList = true;             // 位置记忆：刷新回到项目列表
  S.projectId = null;
  S.boardAll = false;               // 离开全局面板（它跟项目列表/看板是三条路）
  savePlace();
  const onPhone = document.body.classList.contains('mb-narrow');
  const sel = S.projects.find((x) => x.id === (selectId ?? S.projSel)) ?? S.projects[0] ?? null;
  S.projSel = sel?.id ?? null;

  document.body.classList.remove('no-list');
  /* 左栏顶上只写「项目」（2026-12-05 升成一级栏后）：它不再挂在「工作台」下面，
     面包屑里那截「工作台」也就没有意义了。项目名在右栏/组头上，不重复。 */
  setListTitle([{ label: '项目' }]);
  // 「＋ 新建项目」：手机导航栏不放这颗（消息 / 工作台 / 我的这些手机页导航栏都是干净的）；
  // 桌面保留 —— 新建项目的高频入口还在左栏头上。
  $('listAction').classList.toggle('hidden', onPhone);
  $('listAction').title = '新建项目';
  /*
   * 顶部搜索（2026-10-29 加，2026-12-10 扩到会话）：桌面这一个框同时搜项目名 / 目录 / 会话标题。
   * 清词时机用 `S.projSearchFor` 认领：同栏内点行重摆（本函数会被再走一遍）不能吞掉用户正打着的词。
   */
  $('search').closest('.list-search')?.classList.remove('hidden');
  $('search').placeholder = onPhone ? '搜项目名 / 目录' : '搜项目 / 员工';
  if (S.projSearchFor !== 'projects') {
    S.projSearchFor = 'projects';
    if (S.filter) {
      S.filter = '';
      $('search').value = '';
    }
  }
  renderProjectList();
  S.view = 'plugin';

  if (onPhone) {
    /* 手机：右区是选中项目的详情（四张统计卡）。 */
    view.innerHTML = `
      <div class="detail-body" id="projDetail">${
        sel ? '<div class="dim">加载中…</div>' : '<div class="empty" style="padding:36px 12px">左边选一个项目</div>'
      }</div>`;
    showView('plugin');
    if (sel) await renderProjDetail(sel);
    return;
  }

  // 桌面：带了会话就直接开聊天；否则落在空态（不硬塞统计卡，见上面注释）
  if (convId) {
    await openProjConversation(convId, { keepList: true });
    return;
  }
  showProjHome(sel);
}

/** 右栏空态：没选会话时的那一屏（有项目就直接给两颗动作，省一次"去找 ＋"） */
function showProjHome(p) {
  const view = $('pluginView');
  view.classList.remove('kb-page');
  view.innerHTML = `
    <div class="blank pj-home">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M3.6 7.6A2 2 0 0 1 5.6 5.6h3.3l1.9 2.1h7.6a2 2 0 0 1 2 2v8.7a2 2 0 0 1-2 2H5.6a2 2 0 0 1-2-2z"/>
        <path d="M8 12.6h8M8 15.8h5"/>
      </svg>
      <div class="blank-title">左边选一个员工开始聊天，或者先把成员加到左侧</div>
      ${p ? `<div class="blank-sub">当前项目 · <b>${esc(p.name)}</b></div>
        <div class="pj-home-acts">
          <button type="button" class="primary" id="pjHomeNew">选择左侧显示的成员</button>
          <button type="button" class="mini auto" id="pjHomeOv">项目概览</button>
        </div>` : ''}
    </div>`;
  showView('plugin');
  if (!p) return;
  $('pjHomeNew')?.addEventListener('click', () => pjPickDialog(p));
  $('pjHomeOv')?.addEventListener('click', () => openProjOverview(p));
}

/**
 * 项目概览（改版前那一页：四张统计卡，整卡可点跳去各自的页面）。
 * 现在从组头 ⋯ 或右栏空态那一颗按钮进来，右栏单独铺一张长页。
 */
async function openProjOverview(p) {
  if (!p) return;
  const view = $('pluginView');
  view.classList.remove('kb-page');
  view.innerHTML = '<div class="detail-body" id="projDetail"><div class="dim">加载中…</div></div>';
  S.projSel = p.id;
  S.view = 'plugin';
  showView('plugin');
  setRoute('projects');
  await renderProjDetail(p);
}

/**
 * 打开项目下的一段会话 —— 右栏切到聊天，左栏**保持**项目分组（不跳去消息页）。
 *
 * 为什么复用 openConversation：聊天那一整套（气泡、运行进度卡、输入区、实时流、
 * 手机返回……）都在那儿，这里再写一份必然走样。它结尾会调 renderList()，
 * 而 renderList 在 nav='projects' 时正好转给 renderProjectList —— 左栏自动跟上。
 *
 * route 收尾写成 `projConv`（不是 `conversation`）：刷新后要回**项目页**这一段，
 * 而不是被扔回消息列表。
 */
export async function openProjConversation(id, { keepList = false, fromEmployee = false } = {}) {
  // 不是从员工行点进来的（群聊 / 聊天记录 / 卡片跳转）→ 摘掉员工高亮，别串行
  if (!fromEmployee) S.projEmpSel = null;
  // 位置记忆里偶尔会只剩一个空 route（比如会话已删）—— 退回项目页，别拿 undefined 去开聊天
  if (!id) return openProjectsPage();
  // 2026-12-10：手机底部 tab 也有「项目」了，两端统一落「项目」（原来手机落在工作台）
  if (S.nav !== 'projects') setNav('projects', { skipOpen: true });
  // 刷新直达时 S.projects 还是空的（openProjectsPage 没走过）—— 补一次，左栏才有分组可画
  if (!(S.projects ?? []).length) {
    try { S.projects = (await api('/api/projects')).projects ?? []; } catch { /* 取不到就按空列表画，会话本身照聊 */ }
  }
  S.projectList = true;
  if (!keepList) document.body.classList.remove('no-list');
  // 左栏还是项目树（不是消息列表）：搜索框得跟着这一页的语义走
  $('search').closest('.list-search')?.classList.remove('hidden');
  $('search').placeholder = '搜项目 / 员工';
  showView('chat');
  await openConversation(id);
  // 会话挂在哪个项目下，就把那个组展开 —— 从消息页/看板卡跳进来时也看得见自己在哪。
  // 优先用 openConversation 刚拿回来的那段（S.conversation 一定是最新的；S.conversations
  // 可能还没刷到它，比如刚新建完），拿不到再回列表里找。
  const c = (S.conversations ?? []).find((x) => x.id === id);
  pjExpand(S.conversation?.projectId || pjConvProject(c));
  setRoute('projConv', { id });
  renderProjectList();
}

/**
 * 「私聊」选人弹窗（2026-12-11 第七版）：**点人 = 加入左侧 + 打开并选中、自动关窗**。
 *
 * 用户口径：范围只限项目成员；点过的人都在左栏（再点别人是**追加**，不替换）；
 * 点李俊 → 左侧出现李俊并直接选中（右栏开他最新一段，没有就新建）。
 * 不要勾选圈、不要「完成」按钮；取消显示走左栏右键「隐藏」。
 * 团队名单打开时现拉一次；拉不到才用缓存。
 */
async function pjPickDialog(p) {
  let members = null;
  try {
    members = (await api('/api/projects/' + encodeURIComponent(p.id) + '/team'))?.team?.members ?? null;
  } catch { members = null; }
  const people = members && members.length
    ? members.map((m) => ({ personaId: m.personaId, name: m.name ?? pjPersona(m.personaId)?.name ?? '未命名' }))
    : pjPickablePeople(p);
  const dlg = document.createElement('dialog');
  dlg.id = 'pjPickDlg';
  // 2026-12-10 用户口径：名字前加圆形头像、名字后加岗位、部门右对齐
  const rows = people.map((e) => {
    const x = pjPersona(e.personaId);
    return `
    <button type="button" class="pj-pick-row" data-pick="${esc(e.personaId)}">
      <i class="pj-pick-ava">${personaAvatar(x, '', e.name)}</i>
      <b>${esc(e.name)}</b>
      ${x && roleNameOf(x) ? `<em class="pj-pick-role">${esc(roleNameOf(x))}</em>` : ''}
      <i class="pj-pick-dept">${esc(x?.department ?? '')}</i>
    </button>`;
  }).join('');
  dlg.innerHTML = `
    <form method="dialog">
      <b>私聊</b>
      <div class="pj-pick-list">${rows || '<div class="empty" style="padding:18px 6px">这个项目还没有成员 —— 先到项目团队里拉人</div>'}</div>
    </form>`;
  document.body.append(dlg);
  wireDialogHead(dlg.querySelector('form'));
  dlg.addEventListener('close', () => dlg.remove());
  // 点人 = 加入左侧（追加，不替换）+ 直接打开他（高亮选中）并关窗
  // —— 没有勾选圈和「完成」按钮（2026-12-11 用户）
  dlg.querySelectorAll('[data-pick]').forEach((btn) => {
    btn.onclick = () => {
      pjSelectShown(p.id, btn.dataset.pick);
      pjExpand(p.id);
      dlg.close();
      renderProjectList();
      // 左栏先出现这一行，再开他最新的一段（没有就新建）—— 高亮由 openProjectEmployee 的
      // S.projEmpSel 负责，点完就是"在左侧显示且被选中"的状态
      openProjectEmployee(p.id, btn.dataset.pick);
    };
  });
  dlg.showModal();
}



/* ------------------------------------------------------------ 项目档案 */
/**
 * **项目档案**（2026-10-23，用户：「要展示这项目是干什么的、什么时候开始结束」）。
 * 2026-12-05 用户要求去掉「项目简介」和「开始 / 结束」两行（字段仍原样回传存量，
 * 只是界面上不再渲染）；成员与负责人也早下线（2026-11-19）。
 */
function pjPersona(id) {
  return (S.personas ?? []).find((x) => x.id === id) ?? null;
}




/**
 * 右侧详情：
 * 顶部一行 = **固定导航条**（2026-10-27 用户："这个顶部改成同样导航风格"）——
 * 换成 `.detail-head.fixed-head`（同代码托管 / 远程连接的吸顶头：50px 定高 + --side 底 +
 * 底部分隔线），名字 + 内置 pill + 目录 pill 在左、删除在右。
 * 下面是四张统计卡（任务 / 流程实例 / 群 / 定时任务），整卡可点跳转。
 * 名称 / 目录的编辑收进左栏三点菜单的「编辑」弹窗（2026-12-05），本页不再有就地输入区。
 */
export async function renderProjDetail(p) {
  const box = $('projDetail');
  if (!box) return;
  /*
   * 一次拿全：任务统计 + 最近 5 张卡 + 流程实例 + 群 + 定时任务（`/overview`）。
   * 2026-12-04 之前只取 `/tasks`，于是「流程实例 3」只是个数字、点不进去，
   * 项目下的群和定时任务在这页根本看不见 —— 关系在数据里通、在界面上断。
   */
  let ov = null;
  let err = '';
  try {
    ov = await api(`/api/projects/${encodeURIComponent(p.id)}/overview`);
  } catch (e) {
    err = e.message;
  }
  const t = ov?.tasks ?? {};
  const runs = ov?.runs ?? {};
  const pjGroup = ov?.group ?? null;
  const pjSchedules = ov?.schedules ?? [];

  /*
   * 四张统计卡的副行（2026-12-05 重设计）。
   * 这一页的正事只有一句：**这个项目有几摊活在跑**。所以明细一律不铺，
   * 副行只放"要人管的那几档"，全 0 就明说没有 ——
   * 第一版把八列状态原样抄成一行（截图里那样），扫一眼什么也记不住，还把整页撑得很长。
   */
  const colCount = (k) => (t.columns ?? []).find((c) => c.key === k)?.count ?? 0;
  const taskParts = [];
  if (t.blocked_count) taskParts.push(`阻塞 ${t.blocked_count}`); // 要人管的排最前
  for (const [k, label] of [['todo', '待办'], ['doing', '进行中'], ['review', '待验收']]) {
    const n = colCount(k);
    if (n) taskParts.push(`${label} ${n}`);
  }
  const taskHint = !t.total
    ? '还没有任务'
    : taskParts.slice(0, 3).join(' · ') || `全部收工 · 共 ${t.total} 张`;

  // 三档由服务端按**实例**互斥给出（见 routes/project.mjs 的 tally）：
  // 有步卡住的实例、只有待验收的实例、其余还在跑的实例 —— 加起来不会超过总数。
  const runParts = [];
  if (runs.stuck) runParts.push(`卡住 ${runs.stuck}`);
  if (runs.doing) runParts.push(`进行中 ${runs.doing}`);
  if (runs.review) runParts.push(`待验收 ${runs.review}`);
  const runHint = !runs.total
    ? '还没有跑过流程'
    : runParts.slice(0, 3).join(' · ') || '都跑完了';

  const groupHint = pjGroup ? pjGroup.title : '一项目一群，还没建';
  const schedOn = pjSchedules.filter((j) => j.enabled).length;
  const schedHint = pjSchedules.length
    ? `启用 ${schedOn} · 停用 ${pjSchedules.length - schedOn}`
    : '到点自动干活，还没设';
  // 手机端不输出页头行（2026-11-08 用户：「这一行去掉」）：名称/目录顶部导航栏已经有了，
  // 删除是低频操作留给电脑。
  const onPhone = document.body.classList.contains('mb-narrow');
  /*
   * 手机详情页的「群聊 + 数字员工」（2026-12-13 用户："这个数字员工列表和群聊放到项目页"）：
   * 从项目列表搬到这儿，成员清单可能还没缓存过（没在列表页里画过）—— 现拉一次，
   * 否则这一区会空着，看着像"项目里没有人"。
   */
  if (onPhone && !pjCachedMembers(p)) {
    try {
      const d = await api(`/api/projects/${encodeURIComponent(p.id)}/team`);
      pjTeamCache.set(p.id, {
        members: d?.team?.members ?? [],
        count: pjTeamOf(p)?.memberCount ?? (d?.team?.members?.length ?? 0),
      });
    } catch { /* 拉不到就按空画，不影响统计卡 */ }
  }
  const phonePeople = onPhone ? pjPickablePeople(p) : [];
  const showGroupRow = (pjTeamOf(p)?.memberCount ?? 0) > 0 || !!pjLatestGroup(p);
  box.innerHTML = `
    ${onPhone ? '' : `
    <!-- 手机端不输出页头行：名称/目录顶部导航栏（‹ 项目名）已经有了，删除留给电脑。 -->
    <div class="detail-head head-row fixed-head">
      <div class="head-title">
        <b>${esc(p.name)}${p.builtIn ? '<span class="pill role pj-pill">内置</span>' : ''}</b>
        <!-- 目录 pill 整颗可点：点一下复制路径（设计稿 v1.0.1）。
             data-label 记着原始路径 —— 回执把字换成「已复制」之后，2 秒还得能换回来。 -->
        <button type="button" class="pill copy-pill" data-path="${esc(p.root ?? '')}"
                data-label="${esc(p.root ?? '')}" title="点击复制路径">${esc(p.root ?? '')}</button>
      </div>
      <div class="head-actions">
        <!-- 2026-12-05：名称/目录改走三点菜单的「编辑」弹窗，页头不再有自动保存回执。
             删除是低频且不可逆的操作，仍留在页头（内置项目不画）。 -->
        ${p.builtIn ? '' : '<button class="mini auto" id="pjDel">删除</button>'}
      </div>
    </div>`}

    <!-- 项目主页的四张**统计卡**（2026-12-05 重设计）。
         上一版是"四分区 + 每区 5 行明细"，一屏四堵墙；用户原话：「它不应该作为一些列表的
         展示，而是应该作为一个统计的入口，点击跳转到相应的对面去页面去」。
         所以：明细一行不留，只留"总数 + 一句要人管的那几档"，**整卡可点**去各自的页面
         （任务 → 项目看板 / 流程实例 → 实例列表 / 群 → 群聊 / 定时任务 → 定时任务页带本项目筛选）。
         四张卡右上角统一个「›」—— 定时任务那张原来挂的是「＋ 新建」，2026-12-05 用户
         「改成箭头」：四张卡长得一样，人才不用先分辨"这一个是建东西还是跳页面"。
         卡片用 <div role="button"> 而不是 <button>：卡里是多行块级内容 + 绝对定位的 ›，
         键盘回车 / 空格由下面的 box.onkeydown 补。 -->
    ${err
      ? `<div class="dim" style="margin-top:14px">项目数据取不到：${esc(err)}</div>`
      : `<div class="pj-stats">
          <div class="pj-card" role="button" tabindex="0" data-pj-all="tasks">
            <span class="pj-card-ico" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4.4" width="16" height="15.6" rx="2.4"/><path d="M8.2 9.6l1.5 1.5 2.8-2.8"/><path d="M8.2 15.4l1.5 1.5 2.8-2.8"/></svg></span>
            <span class="pj-card-k">任务</span>
            <span class="pj-card-n${t.total ? '' : ' is-zero'}">${t.total ?? 0}</span>
            <span class="pj-card-s">${taskHint}</span>
            <span class="pj-card-go" aria-hidden="true">›</span>
          </div>

          <div class="pj-card" role="button" tabindex="0" data-pj-all="runs">
            <span class="pj-card-ico" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.2"/><path d="M10 8.4l5.2 3.6-5.2 3.6z"/></svg></span>
            <span class="pj-card-k">流程实例</span>
            <span class="pj-card-n${runs.total ? '' : ' is-zero'}">${runs.total ?? 0}</span>
            <span class="pj-card-s">${runHint}</span>
            <span class="pj-card-go" aria-hidden="true">›</span>
          </div>

          <!-- 团队：没有团队（项目刚建/异常）就没有去处，这张卡不可点（不画 ›、hover 也不亮） -->
          <div class="pj-card${pjGroup ? '' : ' is-dead'}" role="button" tabindex="0"${pjGroup ? ' data-pj-all="group"' : ''}>
            <span class="pj-card-ico" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="8" r="3"/><path d="M3.5 19c.6-3 2.8-4.6 5.5-4.6s4.9 1.6 5.5 4.6"/><path d="M15.4 5.7a3 3 0 0 1 0 5.5"/><path d="M17.2 14.5c1.9.6 3 2 3.3 4.5"/></svg></span>
            <span class="pj-card-k">团队</span>
            <span class="pj-card-n${pjGroup ? '' : ' is-zero'}">${pjGroup ? pjGroup.memberCount : 0}<i class="pj-card-u">人</i></span>
            <span class="pj-card-s">${esc(groupHint)}</span>
            ${pjGroup ? '<span class="pj-card-go" aria-hidden="true">›</span>' : ''}
          </div>

          <div class="pj-card" role="button" tabindex="0" data-pj-all="schedules">
            <span class="pj-card-ico" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.2"/><path d="M12 7.5V12l3 2.2"/></svg></span>
            <span class="pj-card-k">定时任务</span>
            <span class="pj-card-n${pjSchedules.length ? '' : ' is-zero'}">${pjSchedules.length}</span>
            <span class="pj-card-s">${schedHint}</span>
            <span class="pj-card-go" aria-hidden="true">›</span>
          </div>
        </div>`}
    ${onPhone
      ? `<div class="pj-grp-head is-loose pj-detail-sec"><span class="pj-grp-name">群聊与数字员工</span></div>
        <div class="pj-sess-list">
          ${showGroupRow ? pjGroupChatHtml(p, pjLatestGroup(p)) : ''}
          ${phonePeople.map((e) => pjEmpHtml(p, e)).join('')}
          ${!phonePeople.length ? '<div class="pj-sess-empty">还没有数字员工</div>' : ''}
        </div>`
      : ''}
  `;
  handleCopyPaths(box); // 目录 pill 可点复制（整颗按钮，见 ui.mjs 的 handleCopyPaths）

  // 手机端页头不输出（见上面模板），删除入口不存在 —— 必须可选链，否则 null.addEventListener 直接抛
  $('pjDel')?.addEventListener('click', () => deleteProject(p));

  /* ---------------- 统计卡的去处（2026-12-04 建，2026-12-05 改成整卡跳转） ----------------
   * 原则：**摆在页面上的每一个数字，都必须点得动** —— 这一页只当"入口"，
   * 明细都在各自的页面里（看板 / 实例列表 / 群聊 / 定时任务）。
   *
   * 用 onclick 赋值而不是 addEventListener：这个 box 是常驻节点，
   * `innerHTML` 每次重画都会换内容，监听器挂在 box 上会**越积越多**。
   *
   * `closest` 从 target 往上找第一个匹配：四张卡各自带 `data-pj-all`，
   * 卡里不再嵌小按钮（那颗「＋」2026-12-05 改成了箭头），所以点哪儿都是整卡的动作。
   */
  box.onclick = async (e) => {
    /* 手机上「群聊 + 数字员工」区的行（2026-12-13 从项目列表搬进来）：
       群聊行 / 员工行分别开对应会话，跟列表页那套是同一批动作。 */
    const sess = e.target.closest('.pj-sess');
    if (sess) {
      try {
        if (sess.dataset.conv) await openProjConversation(sess.dataset.conv);
        else if (sess.dataset.grpProj) await openProjectGroup(sess.dataset.grpProj);
        else if (sess.dataset.emp) await openProjectEmployee(sess.dataset.proj || null, sess.dataset.emp);
      } catch (err) {
        toast(err.message, 'error');
      }
      return;
    }
    const all = e.target.closest('[data-pj-all]');
    if (!all) return;
    try {
      if (all.dataset.pjAll === 'tasks') {
        // 进项目看板 = 看这个项目的全量（卡片上的张数就是全量，见 openProjectDetail 注释）
        await openProjectDetail(p.id, { fullBoard: true });
      } else if (all.dataset.pjAll === 'runs') {
        const { openRunBrowser } = await import('./flowpages.mjs');
        await openRunBrowser({ projectId: p.id, projectName: p.name });
      } else if (all.dataset.pjAll === 'group') {
        if (pjGroup) await openGroupDetail(pjGroup.id);
      } else if (all.dataset.pjAll === 'schedules') {
        // skills.mjs 静态 import 了本模块（打开建卡弹窗要用），这里静态引会成环期炸
        const { openSchedules } = await import('./skills.mjs');
        // 带上项目 = 只列这个项目的（未挂项目的任务不会混进来）。
        // 那张卡上的「＋」已撤（2026-12-05 用户改成箭头）：新建改在定时任务页点，
        // 那一页带着本项目的筛选，新建时会把项目一起预填（见 skills.mjs 的 schNew）。
        await openSchedules({ projectId: p.id, projectName: p.name });
      }
    } catch (err) {
      toast(err.message, 'error');
    }
  };

  /* 整卡是 <div role="button">（卡里是多行块级内容 + 绝对定位的 ›，用真 <button> 得压一堆
   * 默认样式）：键盘也得能走 —— 焦点在卡片上时回车 / 空格等于点一下。
   * 只在**焦点就是卡片本身**时触发，卡里的文字节点冒上来的按键不重复点。 */
  box.onkeydown = (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const card = e.target.closest('.pj-card');
    if (!card || e.target !== card) return;
    e.preventDefault();
    card.click();
  };
}



/**
 * 项目详情：**平台的一等功能**（项目 → 任务），不是插件。
 *
 * 只负责路由 + 位置记忆 + "项目不在了就回列表"；看板的渲染与接线在
 * `openBoardPage` 里 —— 跟全局任务看板共用同一份（2026-10-19 重构）。
 *
 * `fullBoard`（2026-12-05 用户定）：从**项目页**点「任务」统计卡进来时置 true ——
 * 进来看全量。项目页上那颗「任务 12」数的是**这个项目的全部**，而看板默认的
 * 「只看我的」只留我派/我验收的卡 —— 数字说 12、进来一片空，看着像数据丢了。
 *
 * 只在"进入"时置；`reload` / `refresh`（删卡、拖卡、建卡后的重画）**不传** ——
 * 否则用户在看板里刚切回「只看我的」，一删卡又被弹成全量。
 * 切「只看我的」那颗按钮本来就把选择记进位置记忆（savePlace），刷新照旧保留。
 */
export async function openProjectDetail(id, { fullBoard = false } = {}) {
  /* 项目看板同样属于「项目」这一栏（手机底部 tab 2026-12-10 起也有「项目」）：
     从任务列表 / 通知 / 流程里点进某个项目时，rail 的亮格得跟着落到「项目」，
     否则人看着像"哪儿都没选中"。skipOpen：本函数自己就是被打开的那一页。 */
  if (S.nav !== 'projects') setNav('projects', { skipOpen: true });
  setRoute('project', { id });
  const view = $('pluginView');
  view.classList.add('kb-page'); // 这一页要满屏（见 style.css 的 #pluginView.kb-page）
  // 看板是满屏页，左栏收掉 —— 可能是从项目列表（左栏正放着项目清单）进来的
  document.body.classList.add('no-list');
  // 置在 savePlace 之前：位置记忆记的是 kbMine，写晚了会记成旧的
  if (fullBoard) S.kbMine = false;
  S.projectId = id;              // 位置记忆：刷新回到这个项目的看板
  S.projectList = false;
  S.boardAll = false;            // 这一页是"一个项目"的看板，不是全局面板
  S.plugin = null;               // 项目看板不是插件，别让插件那条路抢走位置
  savePlace();
  const p = (S.projects ?? []).find((x) => x.id === id) ?? null;
  if (!p) {
    // 项目列表可能是旧的（别处删了这个项目）—— 回列表，不在这儿瞎猜
    await openProjectsPage();
    return;
  }

  await openBoardPage({ project: p });
}



/**
 * **看板页的共用壳**（2026-10-19 重构）：
 *
 * 项目看板与全局看板本来是两份几乎一样的代码（页头、列、卡片、拖拽、筛选、接线全同），
 * 只差四件事，现在收敛成一个 `project` 参数：
 *   · 数据源：全局 `/api/tasks`（还顺带取项目清单，建卡弹窗要按它列项目）；项目 `/api/projects/:id/tasks`
 *   · 面包屑：全局「工作台 › 任务看板」；项目「项目 › 项目名」
 *   · 刷新回调：各自回自己那一页
 *   · 建卡要不要选项目：`wire.taskProject` 返回当前项目（全局返回 null = 弹窗里选）
 *
 * 两个入口（`openProjectDetail` / `openTaskBoard`）只负责"路由 + 状态标记 + 取到项目行"，
 * 剩下的全在这儿 —— 以后改看板只改一处，不会再出现"改了项目看板忘了全局"。
 */
/*
 * 任务页的两种看法（2026-12-04 用户："看板一条条看不方便，先做一个列表形态"）。
 *
 * **同一份数据、同一套跳转** —— 列表只是把这块板的列摊平成行（列序就是行序）。
 * 筛选归看板（那两颗按钮在列表页不画，列表就是全量清单，见 taskListHtml 的说明）。
 * 以后加日历视图也是这个位置多一个档，数据源不许另起一份。
 *
 * 选择记在 localStorage：这是"我喜欢怎么看"，不是"我在哪一页"，所以不进 route。
 */
const KB_VIEW_KEY = 'bandi.taskView';

function kbViewMode() {
  try {
    return localStorage.getItem(KB_VIEW_KEY) === 'list' ? 'list' : 'board';
  } catch {
    return 'board';
  }
}

function setKbView(v) {
  try { localStorage.setItem(KB_VIEW_KEY, v === 'list' ? 'list' : 'board'); } catch { /* 隐私模式写不了，不影响用 */ }
}



export async function openBoardPage({ project = null } = {}) {
  const view = $('pluginView');
  const isAll = !project;

  let data = null;
  let err = '';
  if (isAll) {
    // 项目清单与看板数据一起取：少一趟来回，也让"刷新后回到看板"更不容易跟宫格渲染抢
    const [projRes, boardRes] = await Promise.allSettled([api('/api/projects'), api('/api/tasks')]);
    if (projRes.status === 'fulfilled') S.projects = projRes.value.projects ?? [];
    if (boardRes.status === 'fulfilled') data = boardRes.value;
    else err = boardRes.reason?.message ?? String(boardRes.reason);
  } else {
    try {
      data = await api(`/api/projects/${encodeURIComponent(project.id)}/tasks`);
    } catch (e) {
      err = e.message;
    }
  }

  /*
   * 窄屏分支（2026-11 用户定案）：手机上看不了任务看板 —— 多列横排 + 拖拽在窄屏没法用。
   * 窄屏（body.mb-narrow，js/mobile.mjs 维护）直接渲染成「状态 tab + 列表」，
   * **不做 web 端形态切换**；桌面（>900px）一行不动。fetch 在上面已经共用完，
   * 这里只分渲染 —— 与员工详情 renderDetailMobile 同一模式。
   *
   * ⚠️ 判据里**没有** `&& !err`（2026-11-05 二版修掉）：带上它，取数失败就掉进桌面分支，
   * 手机上一屏桌面看板 —— 错误态也得是窄屏的模样（顶栏还在 + 一条「重试」）。
   */
  if (document.body.classList.contains('mb-narrow')) {
    renderBoardMobile(view, data, { project, isAll, err });
    return;
  }

  /*
   * 横向滚动位置要跨重画留住（2026-11-10 用户报告"删一张卡就弹回最左边"）：
   * 删卡 / 拖卡 / 建卡 / 刷新按钮都走 refresh() → 这里整页重画，view.innerHTML 重建后
   * #kbCols 的 scrollLeft 归零 —— 列一多（已完成/已取消在最右），人正看着最右那列，
   * 删一张卡整个看板弹回最左。重画前若摆着的是**同一块**看板（同 isAll / 同 project），
   * 把 scrollLeft 带回来；从别的页进来或跨看板跳转不带（那本来就该从头看）。
   */
  const sameBoard = S.kbLast != null
    && (isAll ? S.kbLast.project == null : S.kbLast.project?.id === project.id);
  const kbScrollLeft = sameBoard ? ($('kbCols')?.scrollLeft ?? 0) : 0;
  const viewMode = kbViewMode();
  const reload = () => (isAll ? openTaskBoard() : openProjectDetail(project.id));
  /*
   * `kb-page` 是"看板满屏"那套布局（flex 列 + 面板钉右）。列表不是看板 ——
   * 它按普通长页面滚（一行行往下读），留着这个类会把 .tl 当成 flex 项按内容宽收缩
   * （实测只占 660px，右边一大片空）。两个入口（看板/项目）都从这儿过，在这一处切就够。
   */
  view.classList.toggle('kb-page', viewMode === 'board');

  view.innerHTML = `
    ${headRow(isAll
      /* 全局面板是**一级栏**了（2026-12-04 用户："把任务做到侧边栏。因为这个功能高频使用"）：
         页头不再挂「工作台 › 任务」面包屑 —— 那样读起来仍像工作台的下级，而 rail 上它自己
         就是一格。照专家库那套写：`.detail-head.head-row` + `<b>任务</b>`（headRow 会包好）。 */
      ? '<b>任务</b>'
      : breadcrumb([
          // 2026-12-05：项目升成一级栏 —— 面包屑第一段从「工作台」换成「项目」
          { label: '项目', to: 'projects' },
          { label: project.name, to: 'projects', arg: project.id },
          { label: '任务' },
        ]),
      `${
      /*
       * 筛选（含「只看我的」）与「列设置」是**看板**的按钮（2026-12-04 用户：
       * "这是看板模式的按钮，列表模式不要显示"）：列表没有列、也没有筛选层，
       * 一排挤在「看板/列表」前面的控件只会让人误以为它管的是列表。
       * 条件收敛在这一处 —— 底下的 taskListHtml 也据此改成了"不吃筛选"，两处必须同时成立，
       * 否则就成了"按钮藏了、筛选还在偷偷生效"（列表莫名少任务且无处可清）。
       */
      err ? '' : viewMode === 'board' ? kbFilterBar(data) + kbColsSettingHtml(data) : ''
    }<div class="tl-seg" role="group" aria-label="视图">
        <button type="button" data-kb-view="board" class="${viewMode === 'board' ? 'on' : ''}" title="看板视图">看板</button>
        <button type="button" data-kb-view="list" class="${viewMode === 'list' ? 'on' : ''}" title="列表视图">列表</button>
      </div><button type="button" data-kb-refresh title="刷新" aria-label="刷新">${KB_ICON_REFRESH}</button>`)}
    <div class="detail-body run-wrap">
      ${
        err
          ? `<div class="empty" style="padding:24px 4px">任务取不到：${esc(err)}</div>`
          : viewMode === 'list'
            ? taskListHtml(data, project)
            : `<div class="kb-wrap">
              <div class="kb" id="kbCols">
                ${kbColsHtml(data)}
              </div>
              ${kbStatsPanelHtml(data, project)}
            </div>`
      }
    </div>`;

  S.view = 'plugin';
  showView('plugin');
  // 视图切换：只换看法，不换数据源 —— 切完重画同一页（筛选/只看我的这些界面状态原样保留）
  view.querySelectorAll('[data-kb-view]').forEach((el) => {
    el.onclick = () => {
      if (el.dataset.kbView === viewMode) return;
      setKbView(el.dataset.kbView);
      reload().catch((e) => toast(e.message, 'error'));
    };
  });
  // 新建任务（两种视图共用这一颗）：项目看板直接落这个项目，全局面板在弹窗里选项目
  view.querySelector('[data-kb-new-task]')?.addEventListener('click', () => taskDialog(project ?? null, 'todo'));
  // 页头不放开返回按钮（统一去掉）：回到别处靠左栏点那一行
  // 刷新（2026-11-08）：重抓数据重画整页 —— AI/别的设备改的任务不会实时推过来，这是唯一入口。
  // 点下去给个旋转反馈，别让人以为按钮是死的（数据没变时画面一动不动，最像"没用"）。
  view.querySelector('[data-kb-refresh]')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.classList.add('spinning');
    reload().catch((err) => toast(err.message, 'error'));
  });
  // 看板那套接线（卡片点进去、手工卡拖动/删除、列头「＋」建卡）两个入口共用
  S.kbLast = {
    data,
    // 统计面板重画时要重写范围标题（全部项目 / 某项目），把 project 也记着
    project,
    wire: {
      refresh: () => (isAll ? openTaskBoard() : openProjectDetail(project.id)),
      // 项目的看板：建卡不用选项目；全局：null = 弹窗里选
      taskProject: () => project,
    },
  };
  wireBoard(view, S.kbLast.wire);
  // 列表视图：行跳转照样走 wireBoard（data-kb-open / data-kb-flow / data-kb-conv 是同一套属性），
  // 这里只补列表自己的两颗行内动作（查看 / 删除）与表头上方那排查询条件
  if (viewMode === 'list') wireTaskList(view, { refresh: S.kbLast.wire.refresh, data, project });
  // 重画完把横向滚动位置还回去（见上面 sameBoard 的说明）；取数失败没有 #kbCols，跳过
  if (kbScrollLeft) $('kbCols') && ($('kbCols').scrollLeft = kbScrollLeft);
  wireKbFilter();
  wireKbColsSetting();
  wireKbStats(); // 统计面板行可点：定位到对应列
}



/* ---------------------------------------------------------------- 任务 · 列表视图 */

/**
 * 列表视图（2026-12-04 用户："看板一条条看不方便，先做列表形态"）。
 *
 * **数据不另取**：摊平的就是这块板自己的列（`data.columns`），列序 = 行序
 * （想法 → 待办 → …），一列里混两个状态词时也不拆（跟看板"列 = 类"的口径一致）。
 *
 * ⚠️ **不吃看板的筛选、也不吃列设置**（2026-12-04 用户："筛选是看板模式的按钮，列表模式不要显示"）：
 * 那两颗按钮在列表页不画（见 openBoardPage 的 headRow），`S.kbFilter` / `S.kbMine` /
 * `S.kbHiddenCols` 若还偷偷生效，人看到的就是"莫名少一批任务、而且无处可清" —— 宁可全量。
 * 筛选值本身不动，切回看板原样还在。这跟窄屏看板同一条口径（宁可全量，别让看不见的筛选替人做主）。
 * 列表**自己的**查询条件另起一份（`S.tlQuery`，画在表头上方那排，见下面的 tlQuery* 一节）。
 *
 * 每一行的跳转属性与 `kbCard` 一模一样，`wireBoard` 原样认 —— 不另写一份开卡逻辑。
 * 行内动作只给**手工卡**：流程/聊天的行是派生出来的，改完会被流程覆盖（见文件头三来源注释）。
 */
/* 查询条的那枚放大镜（24 视窗 / stroke 1.9 / round cap —— 跟行首锚点、页头三颗是同一笔语汇）。
   2026-12-05 定时任务页也用它（几乎同款查询条）—— 图标只留一份，别让两页各描一笔。 */
export const TL_ICON_SEARCH =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><circle cx="10.8" cy="10.8" r="6.3"/><path d="m15.6 15.6 4.1 4.1"/></svg>';

function taskListRows(data) {
  return (data?.columns ?? []).flatMap((c) =>
    (c.cards ?? []).map((r) => ({ ...r, col: r.col || c.key })));
}

function taskListHtml(data, project = null) {
  const rows = taskListRows(data);
  if (!rows.length) {
    /* 2026-12-07 用户："没有任务的时候，按钮放到下面区域，修改一下文案" ——
       空表不再在页头挂一颗，改成正文里「一句说明 + 一颗 CTA」，视线不用跑回右上角。 */
    return `<div class="tl-empty">
      <div class="tl-empty-title">还没有任务</div>
      <p class="tl-empty-sub">建一张任务卡，派给员工开始干活</p>
      <button type="button" class="primary kb-new-btn" data-kb-new-task>建第一张任务卡</button>
    </div>`;
  }
  /* 查询条（2026-12-04 用户："在列表上加查询条件"）：表头上方一行 ——
     关键词 / 状态 / 项目 / 执行人 / 创建时间 / 清除。选项与命中口径在 tlQuery* 那几条里。
     一行都没有时整条不画（见上面早退）：空表上摆一排筛选项，点开每个都是空的。 */
  const opts = tlQueryOptions(rows, project);
  tlQuerySanitize(opts); // 记着的值若在这批行里不存在（换了范围/数据变了），先当没设
  const shown = tlQueryRows(rows, opts);
  return `<div class="tl-q" data-tl-q>
      <div class="tl-q-kw">${TL_ICON_SEARCH}
        <input type="search" data-tl-q-kw autocomplete="off" spellcheck="false"
               aria-label="搜索任务" placeholder="搜索任务、项目、执行人…"
               value="${esc(tlQueryState().q)}" />
      </div>
      <div class="tl-q-sel" data-tl-q-sel="status"></div>
      ${opts.showProject ? '<div class="tl-q-sel" data-tl-q-sel="project"></div>' : ''}
      <div class="tl-q-sel" data-tl-q-sel="who"></div>
      <div class="tl-q-sel" data-tl-q-sel="date"></div>
      <button type="button" class="tl-q-clear" data-tl-q-clear${tlQueryActive() ? '' : ' hidden'}>清除</button>
      ${/* 「＋ 新建任务」：列表模式下从页头搬到这一排的最右端（2026-12-04 用户："放在查询行右边，右对齐"）。
           它跟查询条件同一条基线，扫完条件顺手就能建卡；页头那颗在同一模式下不再画（见 openBoardPage）。 */ ''}
      <button type="button" class="primary kb-new-btn" data-kb-new-task>＋ 新建任务</button>
    </div>
    <div class="tl">
      <div class="tl-head" role="row">
        <span class="tl-h-src"></span>
        <span class="tl-h-title">任务</span>
        <span class="tl-h-proj">项目</span>
        <span class="tl-h-how">执行方式</span>
        <span class="tl-h-who">执行</span>
        <span class="tl-h-state">状态</span>
        <span class="tl-h-by">创建人</span>
        <span class="tl-h-time">创建时间</span>
        <span class="tl-h-act">操作</span>
      </div>
      <div class="tl-body" id="tlBody">${tlRowsHtml(shown, project)}</div>
      <div class="tl-foot" id="tlFoot">${tlFootHtml(rows.length, shown.length)}</div>
    </div>`;
}

/* ---------------------------------------------------------------- 列表 · 查询条件 */

/*
 * 列表的查询条件（2026-12-04 用户："在列表上加查询条件"）。
 *
 * 跟看板的「筛选」是**两套**，别合并：看板筛的是"这块板哪几列摆哪些卡"
 * （`S.kbFilter`，四维多选，画在筛选弹层里）；这张表查的是"这几十行里看哪几行"
 * —— 一行五个条件（关键词 / 状态 / 项目 / 执行人 / 创建时间），单值、随打随变。
 * 共用一个状态会互相污染：看板勾了三个人，切到列表莫名只剩三行。
 *
 * 选项**从当前这批行现取**（跟看板筛选同一条纪律）：两套状态词、人和项目随数据长，
 * 写死表迟早漏。值不进 localStorage —— "我在看哪几行"是一次性的，刷新重来更合直觉。
 */

/** 查询条件的状态（懒建：老会话里的 S 对象没有这一格） */
function tlQueryState() {
  if (!S.tlQuery) S.tlQuery = { q: '', status: '', project: '', who: '', date: '' };
  return S.tlQuery;
}

/** 有没有在查（清除按钮的显隐就按它） */
function tlQueryActive() {
  const q = tlQueryState();
  return !!(String(q.q ?? '').trim() || q.status || q.project || q.who || q.date);
}

/*
 * 「创建时间」那格的档位（2026-12-05 用户："加日期筛选"）。
 *
 * 行上的 `created` 是服务端格式化好的**本地**时间「YYYY-MM-DD HH:mm」（见 taskListRow），
 * 所以这里只比日期段字符串 —— 不 new Date() 反解再算一遍：那等于在浏览器时区上再叠一层，
 * 跨时区 / 夏令时的时候"今天"会莫名其妙差一天。
 *
 * 2026-12-05 起：日期那颗不再是相对档下拉，而是「日期弹窗」——里面既有这三档快捷区间，
 * 也能在日历上点某一天（值存成具体日期 `YYYY-MM-DD`）。两种值在 tlQueryRows 里各走各的。
 */
const TL_DATE_TIERS = [
  { id: 'today', label: '今天', back: 0 },
  { id: '7d', label: '最近 7 天', back: 6 },
  { id: '1m', label: '最近 1 个月', back: 29 },
];
/** 行属于哪一天（取 `created` 的日期段；没有时间的行返回 ''，不进任何档） */
const tlDayOf = (r) => String(r.created || r.at || '').trim().slice(0, 10);
/** 某个档位的起始日（含今天：近 7 天 = 今天往前数 7 个日历日） */
function tlSinceDay(tierId, now = new Date()) {
  const tier = TL_DATE_TIERS.find((t) => t.id === tierId);
  if (!tier) return '';
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  d.setDate(d.getDate() - tier.back);
  const p2 = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
}

/**
 * 查询条的选项：状态跟着**列序**（跟看板从左到右一致），项目 / 执行人按名字排，
 * 「未归属 / 未分配」永远排最后（先按张数排会让顺序随数据飘）。
 *
 * 项目那一格在项目看板上不画（整块板就是一个项目，再按项目查一遍是废话）——
 * 跟看板筛选同一条口径，用 `showProject` 交给调用方决定。
 */
function tlQueryOptions(rows, project = null) {
  const st = new Map();
  for (const r of rows) if (r.status) st.set(r.status, (st.get(r.status) ?? 0) + 1);
  const projs = new Map(); // id -> { name, count }
  const whos = new Map();
  const bump = (m, id, name) => {
    const cur = m.get(id);
    if (cur) { cur.count += 1; return; }
    m.set(id, { name, count: 1 });
  };
  for (const r of rows) {
    const pid = String(r.project_id ?? '');
    bump(projs, pid, String(r.project_name ?? '').trim() || (pid ? '（未命名项目）' : NO_PROJECT_LABEL));
    const wid = String(r.assignee_id ?? '');
    // 名字读不到（人删了）别露 id 原文：一枚「（已不在）」比一串 p-xxxx 更像话
    bump(whos, wid, String(r.assignee ?? '').trim() || (wid ? '（已不在）' : '未分配'));
  }
  // 「未归属 / 未分配」永远排最后（按张数排会让顺序随数据飘），其余按名字排
  const byName = (m) => [...m]
    .map(([id, o]) => ({ id, name: o.name, count: o.count }))
    .sort((a, b) => {
      if (!a.id !== !b.id) return a.id ? -1 : 1;
      return a.name.localeCompare(b.name, 'zh');
    });
  return {
    statuses: [...st].map(([status, count]) => ({ id: status, name: statusText(status), count })),
    projects: byName(projs),
    whos: byName(whos),
    // 日期档的张数按"这个档位还剩几行"现算（档位之间会重叠，各算各的 —— 别指望它们相加等于总数）
    dates: TL_DATE_TIERS.map((t) => {
      const since = tlSinceDay(t.id);
      return {
        id: t.id,
        name: t.label,
        count: rows.filter((r) => { const d = tlDayOf(r); return !!d && d >= since; }).length,
      };
    }),
    showProject: project == null,
  };
}

/** 记着的值若已不在选项里（切了范围 / 那条数据没了）就当没设 —— 否则会画出一个不存在的勾 */
function tlQuerySanitize(opts) {
  const q = tlQueryState();
  if (q.status && !opts.statuses.some((o) => o.id === q.status)) q.status = '';
  if (q.project && !opts.projects.some((o) => o.id === q.project)) q.project = '';
  if (q.who && !opts.whos.some((o) => o.id === q.who)) q.who = '';
  // 具体某一天（YYYY-MM-DD）不在预设档里，但也是合法值 —— 只清既不是日期、又不认识的档
  if (q.date && !/^\d{4}-\d{2}-\d{2}$/.test(q.date) && !opts.dates.some((o) => o.id === q.date)) q.date = '';
}

/**
 * 按查询条件过一遍行：**不同条件之间是"且"**（关键词再叠状态 / 项目 / 人）。
 * 关键词认任务名、项目名、执行人、创建人四样 —— 表格上看得见的都该搜得到，
 * 搜描述会搜出"行里根本没写的东西"，反而让人对着结果猜。
 */
function tlQueryRows(rows, opts) {
  const q = tlQueryState();
  const kw = String(q.q ?? '').trim().toLowerCase();
  const status = opts.statuses.some((o) => o.id === q.status) ? q.status : '';
  const project = opts.projects.some((o) => o.id === q.project) ? q.project : '';
  const who = opts.whos.some((o) => o.id === q.who) ? q.who : '';
  const date = (/^\d{4}-\d{2}-\d{2}$/.test(q.date) || opts.dates.some((o) => o.id === q.date)) ? q.date : '';
  // 具体某天 → 只留那一天；相对档（today/7d/1m）→ 留起始日及之后
  const exact = /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : '';
  const since = exact ? '' : (date ? tlSinceDay(date) : '');
  return rows.filter((r) => {
    if (status && r.status !== status) return false;
    if (project && String(r.project_id ?? '') !== project) return false;
    if (who && String(r.assignee_id ?? '') !== who) return false;
    // 「创建时间」档：没有时间戳的行（理论上不该有）不进任何一档，而不是被当成"更早"混进来
    if (exact) { if (tlDayOf(r) !== exact) return false; }
    else if (since) { const d = tlDayOf(r); if (!d || d < since) return false; }
    if (kw) {
      const hay = [r.task, r.project_name, r.assignee, r.creator]
        .map((x) => String(x ?? ''))
        .join('\n')
        .toLowerCase();
      if (!hay.includes(kw)) return false;
    }
    return true;
  });
}

/** 表体那一段：查空了要说"没匹配"，不能留一张空表让人以为数据没了 */
function tlRowsHtml(rows, project = null) {
  if (!rows.length) return `<div class="tl-none">没有符合条件的任务</div>`;
  return rows.map((r) => taskListRow(r, project)).join('');
}

/** 脚注：没查时就是"共 N 条"；查了要两头都报，不然人会以为任务丢了 */
function tlFootHtml(total, shown) {
  return shown === total ? `共 ${total} 条` : `显示 ${shown} / 共 ${total} 条`;
}

function taskListRow(r, project = null) {
  // 跟 kbCard 同一档"本地卡"：手建的、仓库值班写进来的、回填的 —— 能开详情；只有手建的能改能删
  const local = r.source === 'manual' || r.source === 'repo' || r.source === 'backfill';
  const editable = r.source === 'manual' && !!r.manual_id;
  /* 「查看」的去处（2026-12-04 用户："操作里加一个查看按钮。原来是点击整行跳转到卡片页，
     改成点查看按钮"）：本地卡 → 卡片详情页；流程卡 → 流程实例；会话卡 → 那段对话。
     顺序按"能不能开详情"排 —— 手建卡即便带着 conversationId 也优先开卡片页（跟原来
     行属性里 data-kb-open 覆盖 data-kb-conv 的次序一致）。 */
  const viewAttr = local && r.manual_id
    ? `data-tl-view="${esc(r.manual_id)}"`
    : r.source === 'flow'
      ? `data-tl-view-flow="${esc(r.flow_id)}" data-tl-view-tpl="${esc(r.template_id || '')}"`
      : r.conversation_id
        ? `data-tl-view-conv="${esc(r.conversation_id)}"`
        : '';
  const srcKey = KB_SRC_ANCHOR[r.source] ? r.source : '_';
  const colKey = String(r.col || r.status || 'other').replace(/[^\w-]/g, '') || 'other';
  const at = String(r.created || r.at || '').trim();
  const rawWho = String(r.assignee ?? '').trim();
  const who = !rawWho || /^(?:[（(]|未分配)/.test(rawWho) ? '未分配' : rawWho;
  /* 「执行方式」列（2026-12-04 用户："加一列执行方式"）：用词跟卡片详情那格**一模一样**
     （派给人 / 团队协作 / 由流程执行），否则同一个概念两处两种说法。
     判据全在行数据里，不用再查一次：流程卡 → 由流程执行；群（`g:` 前缀或 group id）→ 团队协作；
     点了人（员工 `p-` / 真人 `u:`）→ 派给人；谁都没有 → 破折号（执行列那边已经写「未分配」）。 */
  const howText = r.source === 'flow' || r.flow_template_id
    ? '由流程执行'
    : r.assignee_group_id || String(r.assignee_id ?? '').startsWith('g:')
      ? '团队协作'
      : r.assignee_id
        ? '派给人'
        : '—';
  /* 「项目」列（2026-12-04 用户："再加一列；项目"）：原来项目名是挂在标题副行的一个小 chip，
     只在全局面板才有、且一长就挤掉来源文字与本行的 note。独立成列后两处都清净：
     全局面板取行里的 `project_name`；项目自己的看板里行上没这个字段（服务端摘掉了），
     就用当前项目对象的 name —— 此时整列同值，但"这一行属于哪个项目"仍然答得出来。 */
  const projName = String(r.project_name || project?.name || '').trim();
  /* 「创建人」列（2026-12-04 用户："在创建时间前面加一列创建人"）：名字由服务端在
     manualRows 里现读好（`creator`）—— 卡上只存 id（真人 `createdByUserId` / 员工 `createdBy`），
     前端要自己拼就得再拿两份名册。派生行（流程行）本来就没有"谁建的"这件事，写 —，不编一个。 */
  /* 「定时」来路标（2026-12-04 用户："定时起的卡在列表里认不出来"）：
     目前只有「团队协作」那种定时任务会建卡（每次触发一张），它建出来的卡 `source` 仍是
     `manual`（卡本身是张正经卡，能拖能改），于是跟人亲手建的一模一样。服务端记了
     `schedule_id`（哪条闹钟）与 `schedule_name`（名字现读），这里只做**显示**：
     标题后跟一枚小标，左端图标的悬浮也从"手动"换成"定时 · 任务名"。
     名字读不到（任务已删）时标还在，悬浮说"定时任务已删"—— 事实留着，别假装没这回事。 */
  const schedName = r.schedule_id ? String(r.schedule_name || '').trim() : '';
  const schedLabel = r.schedule_id ? (schedName || '定时任务') : '';
  const schedTip = r.schedule_id ? `定时任务「${schedLabel}」到点创建` : '';
  const srcTip = schedTip || r.source_text || '';
  /* 标题下面的副行**整条去掉**（2026-12-04 用户："把任务描述去掉"）：它原本装着
     来源文字（手动 / 仓库值班 / 流程）+ `note`（描述摘要、流程为什么没动、团队协作说明）。
     一条长描述就把行撑成两行、后面几列全被顶得发飘，而"扫一眼"的列表最怕这个 ——
     想看全文点「查看」进卡片详情，那里描述是完整的。
     来源不再用文字重复：左端那颗图标本来就带类型色 + title（手工 accent / 流程紫 / 仓库 warn），
     真实来源文案仍在行的 aria-label 里，读屏和悬浮都拿得到。 */
  return `<div class="tl-row${local ? ' manual' : ''}"
      role="row" style="--st-c: var(--st-${colKey})"
      aria-label="${esc(`${r.task}${projName ? `，${projName}` : ''}，${statusText(r.status)}，${who}${srcTip ? `，${srcTip}` : ''}${at ? `，${at}` : ''}`)}">
    <span class="tl-src ${srcKey === '_' ? '' : esc(srcKey)}" title="${esc(srcTip)}" aria-hidden="true">${KB_SRC_ANCHOR[srcKey]}</span>
    <div class="tl-mid">
      <span class="tl-title">${esc(r.task)}</span>
      ${schedLabel ? `<span class="tl-sched" title="${esc(schedTip)}">定时</span>` : ''}
    </div>
    <span class="tl-proj" title="${esc(projName)}">${esc(projName || '—')}</span>
    <span class="tl-how" title="${esc(howText)}">${esc(howText)}</span>
    <span class="tl-who" title="${esc(who)}">${esc(who)}</span>
    <span class="tl-state">${esc(statusText(r.status))}</span>
    <span class="tl-by" title="${esc(r.creator || '')}">${esc(r.creator || '—')}</span>
    <span class="tl-time">${esc(at)}</span>
    <span class="tl-acts">${
      /* 「查看」是**唯一**的进卡入口（2026-12-04：行本身不再可点，免得想选中文字/误触就跳走）。
         每一行都有它（流程卡、会话卡也能从这里进各自的详情）；「删除」只给手建卡。
         编辑不收在这里 —— 点「查看」进卡片详情就能改。 */
      (viewAttr ? `<button type="button" class="tl-view" ${viewAttr} title="打开详情">查看</button>` : '')
      + (editable
        ? `<button type="button" class="danger" data-tl-del="${esc(r.manual_id)}" title="删除这张卡">删除</button>`
        : '')
    }</span>
  </div>`;
}

function wireTaskList(view, { refresh, data = null, project = null }) {
  wireTaskListRows(view, { refresh });
  wireTaskListQuery(view, { refresh, data, project });
}

function wireTaskListRows(view, { refresh }) {
  /* 「查看」= 列表唯一的进卡入口（2026-12-04 用户："原来是点整行跳转，改成点查看按钮"）。
     三类去处跟看板卡片同一套动作，但**不挂在行上**：行上不挂任何 onclick ——
     表格里想选中一段文字、想拖选复制，都不会再被"啪一下跳走"打断。
     不给按钮补 onkeydown：<button> 原生的 Enter/Space 已经会 click，补了会开两次。 */
  view.querySelectorAll('[data-tl-view], [data-tl-view-flow], [data-tl-view-conv]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const { tlView, tlViewFlow, tlViewTpl, tlViewConv } = btn.dataset;
      if (tlView) { openTaskCardPage(tlView); return; }
      if (tlViewFlow) {
        openFlowRun(tlViewTpl || null, tlViewFlow).catch((err) => toast(err.message, 'error'));
        return;
      }
      if (tlViewConv) {
        // 消息一级入口收掉后，任务卡里的会话也统一从项目树进（未归属会话会落在「未归属」组）。
        openProjConversation(tlViewConv).catch((err) => toast(err.message, 'error'));
      }
    });
  });
  // 「删除」自己截住冒泡（行上没有监听，留着也无害，但别再往上传）
  view.querySelectorAll('[data-tl-del]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const id = btn.dataset.tlDel;
      if (!(await confirmDo('这张任务卡会被删掉，讨论和附件一并没了 —— 确定？', { title: '删除任务', ok: '删除' }))) return;
      try {
        await api(`/api/projects/tasks/${encodeURIComponent(id)}`, { method: 'DELETE' });
        await refresh();
        toast('任务已删除');
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  });
}

/* （已删）列表里的「编辑」入口：2026-12-04 用户拍板去掉 —— 卡片点进去就能改，
   行内再摆一颗只是把同一件事做两个入口。原来的 taskEditDialog 只是「取详情 → 交给
   taskDialog」，编辑本身就这一条路：taskDialog(project, status, { task })。
   新建仍走 taskDialog：这是同一个弹窗的两种用法，直接调它，不必再包一层。 */

/**
 * 查询条的接线（2026-12-04 用户："在列表上加查询条件"）。
 *
 * 打字 / 换下拉**只重画表体与脚注**，查询条自己不重画 —— 它是被操作的那一根：
 * 整条 innerHTML 重写会把输入框的焦点、光标、下拉的展开态一起炸掉（打完一个字就失焦）。
 * 所以 `#tlBody` / `#tlFoot` 才是重画目标，表体重画后再把行内两颗按钮挂回去。
 *
 * 下拉走全站那套 `createCombo`（原生 <select> 的浮层高度不可控、也塞不进搜索框）；
 * 每颗的第一项是「全部…」，那是**清掉这一维**的入口 —— 不留这一项，选完之后
 * 就只能靠「清除」把四个条件一起抹掉。
 */
function wireTaskListQuery(view, { refresh, data = null, project = null }) {
  const bar = view.querySelector('[data-tl-q]');
  if (!bar || !data) return; // 一行都没有时查询条不画（见 taskListHtml 的早退）
  const input = bar.querySelector('[data-tl-q-kw]');
  const clearBtn = bar.querySelector('[data-tl-q-clear]');
  const combos = [];

  const paint = () => {
    const rows = taskListRows(data);
    const shown = tlQueryRows(rows, tlQueryOptions(rows, project));
    const body = view.querySelector('#tlBody');
    const foot = view.querySelector('#tlFoot');
    if (body) body.innerHTML = tlRowsHtml(shown, project);
    if (foot) foot.textContent = tlFootHtml(rows.length, shown.length);
    if (clearBtn) clearBtn.hidden = !tlQueryActive();
    wireTaskListRows(view, { refresh }); // 表体换了，行内「查看 / 删除」要重挂
  };

  input?.addEventListener('input', () => {
    tlQueryState().q = input.value;
    paint();
  });

  const opts = tlQueryOptions(taskListRows(data), project);
  const defs = [
    { key: 'status', field: 'status', all: '全部状态', items: opts.statuses, search: false },
    { key: 'project', field: 'project', all: '全部项目', items: opts.projects, search: true },
    { key: 'who', field: 'who', all: '全部执行人', items: opts.whos, search: true },
  ];
  for (const d of defs) {
    const host = bar.querySelector(`[data-tl-q-sel="${d.key}"]`);
    if (!host) continue;
    combos.push(
      createCombo({
        mount: host,
        // 标签前带张数：查之前就知道这一选会剩几行（能直接看出「未分配」那一堆有多厚）
        items: [
          { id: '', label: d.all },
          ...d.items.map((o) => ({ id: o.id, label: o.name, hint: o.count ? String(o.count) : '' })),
        ],
        value: tlQueryState()[d.field] ?? '',
        search: d.search,
        placeholder: d.search ? `搜索${d.all.replace(/^全部/, '')}…` : '搜…',
        // 查询条在 `#pluginView.kb-page`（overflow:hidden）里，普通 absolute 浮层会被裁 ——
        // 走 portal 挂 body 顶层，跟日期弹窗同一套（2026-12-05）。
        portal: true,
        onChange: (id) => {
          tlQueryState()[d.field] = id || '';
          paint();
        },
      }),
    );
  }

  // 日期那颗单独挂：不是「选一项」的下拉，而是**日期弹窗**（日历点某天 / 快捷档选区间）。
  // 值可能是快捷档 id，也可能是具体日期 YYYY-MM-DD —— 过滤口径见 tlQueryRows。
  const dateHost = bar.querySelector('[data-tl-q-sel="date"]');
  if (dateHost) {
    combos.push(
      createDatePick({
        mount: dateHost,
        tiers: TL_DATE_TIERS.map((t) => ({ id: t.id, label: t.label })),
        value: tlQueryState().date ?? '',
        blank: '全部时间',
        onChange: (v) => { tlQueryState().date = v || ''; paint(); },
      }),
    );
  }

  clearBtn?.addEventListener('click', () => {
    const q = tlQueryState();
    q.q = '';
    q.status = '';
    q.project = '';
    q.who = '';
    q.date = '';
    if (input) input.value = '';
    combos.forEach((c) => c.setValue('')); // 下拉按钮跟着回到「全部…」
    paint();
    input?.focus();
  });
}





/* ---------------------------------------------------------------- 看板 · 窄屏列表形态 */

/*
 * 页头上的三颗图标（返回 / ＋ / 刷新）走内联 SVG：与 .mb-backbar、#mbPicker 同一笔语汇
 * （22×22、stroke 2、round cap）。字符「‹ ＋ ↻」的粗细/基线随字体漂，同一个页头上
 * 三颗钮会看起来不是一套。
 */
/* 2026-11-06 起 export：定时任务列表的窄屏导航栏也用这两颗（同一笔语汇，不许各画一份） */
export const KB_ICON_BACK =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>';
export const KB_ICON_PLUS =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
const KB_ICON_REFRESH =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.5 12a8.5 8.5 0 1 1-2.6-6.1"/><path d="M20.5 4.5V11h-6.5"/></svg>';
/* 讨论气泡（2026-11-05 建，2026-11-06 撤、同日用户要回，恢复）：跟底部 tab 的
   「会话」同一族轮廓，只是不封口、留一条尾巴（评论区那个符号）。 */
const KB_ICON_CHAT =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.5 11.6c0 3.9-3.8 7.1-8.5 7.1a9.7 9.7 0 0 1-2.7-.4L4.5 20l1.1-3.4a6.7 6.7 0 0 1-2.1-4.9C3.5 7.7 7.3 4.5 12 4.5s8.5 3.2 8.5 7.1z"/></svg>';
/* 讨论抽屉的「放大 / 还原」（2026-11-05）：双箭头。图标说的是"点下去会怎样"——
   还没铺满时朝上（铺满整屏），已经铺满时朝下（回到默认的 78%）。 */
const TC_ICON_CHEVRONS_UP =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 11.5l5-5 5 5"/><path d="M7 18l5-5 5 5"/></svg>';
const TC_ICON_CHEVRONS_DOWN =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 5.5l5 5 5-5"/><path d="M7 12.5l5 5 5-5"/></svg>';
/* 卡页 PR 区标题右边的两颗入口（2026-11-16 用户："在标题右边放两个图标，一个新建一个关联，
   点开弹窗，界面更简洁"）：＋ = 就地建 PR，链环 = 关联已有 PR。常驻标题旁（已关联也能换）。 */
const TC_ICON_PLUS =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
const TC_ICON_LINK =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>';

/*
 * 行首「类型锚点」（2026-11-17 用户："头像位用任务卡类型"）：借短信列表的头像位，
 * 短信在那里回答"谁"，这里用图标+色回答"这活谁推的"——手动/流程/仓库值班各一枚。
 * 色与桌面 .kb-tag.manual(accent)/.kb-tag.repo(warn) 同源，flow 取 --st-idea 的紫
 * （--st-* 本来就是按"压在 12% 淡底上 ≥4.5"校准过的，锚点淡底正好同一场景）。
 * 三枚同笔语汇（24 视窗 / stroke 1.9 / round cap），与页头三颗图标是一套。
 * manual 用**清单卡**（clipboard-check，2026-11-17 三改：铅笔像"编辑"、手掌太抽象，
 * 用户点名"换成普通的任务卡图标"）——带夹子的卡片上压一个勾，直接读出"一张任务卡"。
 * 未知来源回落一枚中性方框 —— 锚点缺位整列左边缘就不齐了。
 */
const KB_SRC_ANCHOR = {
  manual:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="8" y="2.5" width="8" height="4" rx="1"/><path d="M16 4.5h2a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2h2"/><path d="m9.2 13.5 2 2 3.8-4"/></svg>',
  flow:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="5.5" cy="6" r="2.2"/><circle cx="18.5" cy="18" r="2.2"/><path d="M8 6h5.2a2.7 2.7 0 0 1 0 5.4h-2.9a2.7 2.7 0 0 0 0 5.4H16"/></svg>',
  repo:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 8.3L12 4.5l7.5 3.8v7.4L12 19.5l-7.5-3.8z"/><path d="M4.5 8.3L12 12.1l7.5-3.8"/><path d="M12 12.1v7.4"/></svg>',
  _: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="5" width="14" height="14" rx="3.5"/><path d="M9 12h6"/></svg>',
};

/**
 * 看板的**窄屏形态**（2026-11 二版，视觉规格 v2）：手机上看不了多列横排 + 拖拽 ——
 * 窄屏（body.mb-narrow）直接渲染成「导航栏 + 状态胶囊条 + 一张分组卡的连续行」，
 * 桌面看板一行不动。数据抓取在 openBoardPage 已共用，这里只管渲染。
 *
 * 三处与一版的差别（都来自定稿规格，不是随手改）：
 *   · 导航栏三槽（‹ / 居中标题 / ＋）：进 App 不进网页 —— 面包屑去掉，
 *     ＋ 与刷新分家（刷新归列表数据，贴着筛选条右端，不占导航栏的对称位）；
 *   · 整个列表是**一张** inset grouped 卡（行间 hairline 内缩 16），不按状态分节 ——
 *     tab 与分节是同一维度，同时上就是两套导航并排；
 *   · 状态用行内 6px 圆点 + 状态词（色弱也读得到），不上色、无 pill、无左色条。
 *
 * 窄屏**不画**：拖拽、列头「＋」、列宽设置、筛选弹层（现有筛选层没为窄屏适配过）。
 * 所以这里也**不应用 S.kbFilter**：筛选层画不出来，还悄悄生效的话，列表会
 * "莫名少任务"且无处可清 —— 宁可全量，也别让看不见的筛选替人做主。
 *
 * `err` 有值时**也走这一支**（2026-11 修）：原来写成 `mb-narrow && !err`，
 * 取数失败就掉进桌面分支，手机上画出一屏桌面看板 —— 错误态也得是窄屏的模样。
 */
function renderBoardMobile(view, data, { project = null, isAll = false, err = '' } = {}) {
  S.view = 'plugin';
  showView('plugin');

  const pageTitle = isAll ? '任务看板' : (project?.name || '任务看板');
  view.innerHTML = `
    <div class="detail-head kb-l-head">
      <button type="button" class="kb-l-navbtn back" data-kb-back aria-label="${
        isAll ? '返回工作台' : '返回项目清单'}">${KB_ICON_BACK}</button>
      <h1 class="kb-l-navtitle">${esc(pageTitle)}</h1>
      <button type="button" class="kb-l-navbtn add" data-kb-new aria-label="新建任务">${KB_ICON_PLUS}</button>
    </div>
    <div class="detail-body">
      ${
        err
          ? ''
          : `<div class="kb-l-filter">
        <nav class="kb-l-tabs" id="kbTabs" aria-label="任务状态"></nav>
        <button type="button" class="kb-l-refresh" data-kb-refresh aria-label="刷新">${KB_ICON_REFRESH}</button>
      </div>`
      }
      <div class="kb-l-list" id="kbList">${
        err ? kbMobileEmpty({ text: '任务没取到', sub: err, cta: '重试', act: 'retry' }) : ''
      }</div>
    </div>`;

  // 与桌面同一个 S.kbLast：卡片详情、建卡回调的口径一点不变
  S.kbLast = {
    data,
    wire: {
      refresh: () => (isAll ? openTaskBoard() : openProjectDetail(project.id)),
      // 项目的看板：建卡不用选项目；全局：null = 创建页里选
      taskProject: () => project,
    },
  };

  // 返回只有一层含义（交互规格 §0.2）：全局看板 → 工作台；项目看板 → 项目清单。
  // 项目那一支**不带 id** —— 带了会在手机上把那个项目的详情又画一遍，等于没退。
  view.querySelector('[data-kb-back]')?.addEventListener('click', () => {
    if (isAll) setNav('plugins');
    else openProjectsPage();
  });

  // 刷新：图标转圈 + 期间禁用（连点只发一次请求）+ 完成后回顶；失败 toast 并复位图标
  let refreshing = false;
  const refresh = async () => {
    if (refreshing) return;      // 连点只发一次请求
    refreshing = true;
    const btn = view.querySelector('[data-kb-refresh]');
    // 转圈只给 svg 加 transform（圆的是图标，不是按钮）—— 动 padding/尺寸会让筛选条抖 1px
    btn?.classList.add('spinning');
    btn?.setAttribute('aria-busy', 'true');
    try {
      // 重画的还是这一页：S.kbMobileTab 是内存态，所以 tab 不会被重置
      await S.kbLast.wire.refresh();
      // 刷新后回顶，不加 smooth —— "跳"一下比滑过去更清楚"列表换了一批"
      $('kbList')?.scrollTo({ top: 0 });
    } catch (e) {
      toast(e.message, 'error');
      // 失败就停在这一页、按钮还是同一颗，得自己复位（成功那条路页面重画，节点已经换了）
      btn?.classList.remove('spinning');
      btn?.removeAttribute('aria-busy');
    } finally {
      refreshing = false;
    }
  };
  view.querySelector('[data-kb-refresh]')?.addEventListener('click', refresh);
  // 空/错三态里那颗按钮：新建 / 看全部 / 重试。用委托而不是逐次绑定 ——
  // 那三块是 paint() 重画的，逐次绑定要跟着重画走一遍
  $('kbList')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-kb-empty-act]');
    if (!btn) return;
    const act = btn.dataset.kbEmptyAct;
    if (act === 'new') openKbNewPage({ project, isAll });
    else if (act === 'all') { curTab = 'all'; S.kbMobileTab = 'all'; paint(); }
    else if (act === 'retry') refresh();
  });

  /*
   * ＋ 新建任务（导航栏右上）：一版直接调 taskDialog，手机上那个弹窗是"桌面弹窗压成全屏"
   * 打补丁打出来的（mobile.css 那三段注释就是补丁史），二版走自己的创建页。
   * 桌面那条路一个字没动 —— taskDialog 还在，只是手机不再调它。
   */
  view.querySelector('[data-kb-new]')?.addEventListener('click', () => openKbNewPage({ project, isAll }));

  if (err) return;

  const cols = data?.columns ?? [];
  const total = kbRows(data).length;

  // 状态 tab：当前值记内存态（S.kbMobileTab），不进路由、不压历史 —— 筛选是视图状态
  // 不是位置，压了历史"返回"就变成"撤筛选"（交互规格 §3）
  let curTab = S.kbMobileTab || 'all';
  const order = Object.keys(COL_STATUS);
  const orderIdx = (k) => (order.indexOf(k) < 0 ? order.length : order.indexOf(k));
  if (curTab !== 'all' && !COL_STATUS[curTab] && !cols.some((c) => c.key === curTab)) curTab = 'all';
  /*
   * tab 集合：'all' + 有卡的列（顺序 = data.columns 的列序，与桌面从左到右一致）。
   * **例外**：正在看的那一列哪怕已经 0 张也留着 —— 唯一一张卡被移走后 tab 凭空消失，
   * 读起来像"筛选被重置了"；留着 0 计数 +「这个状态没有任务」才解释得清。
   */
  const tabs = [{ key: 'all', label: '全部', count: total }];
  for (const c of cols) {
    const count = (c.cards ?? []).length;
    if (count > 0 || c.key === curTab) tabs.push({ key: c.key, label: c.label, count });
  }
  // 当前 tab 是合法列 key、但这一版数据里没有这一列（换了板）：按列序插回去，别让它静默消失
  if (curTab !== 'all' && !tabs.some((t) => t.key === curTab)) {
    const at = tabs.findIndex((t) => t.key !== 'all' && orderIdx(t.key) > orderIdx(curTab));
    tabs.splice(at < 0 ? tabs.length : at, 0, { key: curTab, label: statusText(curTab), count: 0 });
  }

  /*
   * 筛选条的"右边还有"提示（2026-11-08 评审）：6 个 tab 在 390px 下放不下，
   * 一屏只露出 4 个 —— 用户盯着「全部 6」却只数得出 3 个状态，会以为已完成/已取消
   * 没有入口（那两张卡就在列表里）。原来这一排的右端正好被刷新按钮"封口"，
   * 看不出还能横滑。这里在**真的还有内容**时给右缘一层渐隐（到尽头就撤掉，
   * 不留一条永久毛边），左边滚过头了同理给左缘一层。
   */
  const syncTabsFade = () => {
    const el = $('kbTabs');
    if (!el) return;
    el.classList.toggle('can-more', el.scrollWidth - el.clientWidth - el.scrollLeft > 2);
    el.classList.toggle('can-prev', el.scrollLeft > 2);
  };
  $('kbTabs')?.addEventListener('scroll', syncTabsFade, { passive: true });
  window.addEventListener('resize', syncTabsFade);

  const paint = () => {
    const tabsEl = $('kbTabs');
    const listEl = $('kbList');
    if (!tabsEl || !listEl) return;
    tabsEl.innerHTML = tabs
      .map((t) => `<button type="button" class="kb-l-tab${curTab === t.key ? ' on' : ''}"
        data-kb-m-tab="${esc(t.key)}" aria-pressed="${curTab === t.key}"
        aria-label="${esc(`${t.label} ${t.count} 个`)}">${esc(t.label)}<span class="kb-l-n">${t.count}</span></button>`)
      .join('');
    // 按**列**过滤而不是按状态词：一列可能混两个状态词（「已阻塞」列收已阻塞·已停止、
    // 「待办」列收流程的「待办」）—— 跟桌面"列 = 类"的口径一致；「全部」不过滤。
    const rows = curTab === 'all' ? kbRows(data) : (cols.find((c) => c.key === curTab)?.cards ?? []);
    if (rows.length) {
      listEl.innerHTML = `<div class="kb-l-group">${rows.map((r) => kbMobileRow(r, isAll)).join('')}</div>`;
    } else {
      listEl.innerHTML = total === 0
        ? kbMobileEmpty({ text: '还没有任务', sub: '建一张，手机上也能派活', cta: '新建任务', act: 'new' })
        : kbMobileEmpty({ text: '这个状态没有任务', cta: '看全部', act: 'all' });
    }
    // 刚建出来的那张卡：1.6s 高亮，让人一眼看到"建在哪儿了"（只在建卡后第一遍画时有）
    if (kbFlashId) {
      listEl.querySelector(`[data-kb-open="${CSS.escape(kbFlashId)}"]`)?.classList.add('flash');
      kbFlashId = '';
    }
    tabsEl.querySelectorAll('[data-kb-m-tab]').forEach((b) => {
      b.onclick = () => {
        curTab = b.dataset.kbMTab;
        S.kbMobileTab = curTab;
        paint();
        // 当前项滚进可视区只在**换 tab**时做，不在每次重画时抢滚动
        b.scrollIntoView({ inline: 'center', block: 'nearest' });
        syncTabsFade();       // scrollIntoView 不触发 scroll 事件，渐隐得手动刷一次
      };
    });
    // 点卡片 = 桌面看板**同一条路**：行上带与 kbCard 相同的跳转属性
    // （data-kb-open / data-kb-conv / data-kb-flow），wireBoard 原样认 —— 不另写一份开卡逻辑
    wireBoard(listEl, S.kbLast.wire);
    syncTabsFade();
  };
  paint();

  /*
   * 外接键盘 / 读屏：wireBoard 只给 `data-kb-open` 挂了 Enter/Space，流程卡与会话卡没有 ——
   * 这里补一条委托，覆盖那两类。`e.target === row` 守一道：行内按钮（验收/撤销）自己处理。
   */
  $('kbList')?.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const row = e.target.closest('[data-kb-flow], [data-kb-conv]');
    if (!row || e.target !== row) return;
    e.preventDefault();
    row.click();
  });
}

/**
 * 窄屏的空态 / 错误态：一种版式两个文案（视觉规格 §4）。
 * 按钮是**软底**而不是实心主蓝 —— 空态里的蓝不该和导航栏那颗「＋」抢。
 */
function kbMobileEmpty({ text = '', sub = '', cta = '', act = '' } = {}) {
  return `<div class="kb-l-empty">
    <p>${esc(text)}</p>${sub ? `<p class="kb-l-reason">${esc(sub)}</p>` : ''}
    ${cta ? `<button type="button" class="kb-l-cta" data-kb-empty-act="${esc(act)}">${esc(cta)}</button>` : ''}
  </div>`;
}

/**
 * 窄屏列表的一行（2026-11-17 二改：短信节奏三栏）：
 *   [类型锚点] [标题 / 元信息] ……… [时分 / 状态胶囊]
 * 借短信列表的三栏扫读格 —— 眼睛只做纵向运动，不横向折返：
 *   · 左锚点占住短信头像位，回答"这活谁推的"（manual/flow/repo 图标+色，见 KB_SRC_ANCHOR）；
 *   · 中间两行：标题单行截断 + 元信息（项目 pill / 执行人 / 月日）；
 *   · 右栏上下两行：时分在上、状态胶囊在下，右边缘齐平。
 *
 * 状态胶囊从标题右侧挪到右下（与时间同列）：原来它跟标题抢第一行，现在时间和状态
 * 上下对齐成一列 —— 扫读时右边缘一条线。色不变：底取 `--st-*` 12%、字取原值。
 *
 * **类型签撤了**（kb-l-src，2026-11-08 用户要的"显示卡片类型标签"）：类型信息整个
 * 挪进锚点 —— 图标管"扫"，行 aria-label 里的 source_text 管"读"（读屏/搜索都在），
 * 一个信息不再画两遍。PR / 设备标签照旧不画。
 *
 * 时间拆两段（"2026-11-16 21:57" → 月日 + 时分）：月日沉进元信息行、时分占右上，
 * 年份同一屏内省略 —— 腾出的宽度给标题，少截两个字。拆不开（老数据只有一段）
 * 就整串留在元信息行，右上空着也比错着强。
 *
 * 跳转属性与 kbCard 完全同款 —— 「本地卡」（手工/仓库值班/协作）带 data-kb-open 进整页详情，
 * 流程卡带 data-kb-flow、聊天卡带 data-kb-conv，wireBoard 的开卡逻辑原样复用，不复制粘贴。
 * **不画 chevron**：三路跳转里两种是弹窗，箭头会骗人（以为是"推进一层页面"）。
 * **不带**拖拽属性与删除按钮：那两个手势是桌面看板的，窄屏的删改在卡片详情页里做。
 */
export function kbMobileRow(r, isAll) {
  const jump = r.source === 'flow'
    ? `data-kb-flow="${esc(r.flow_id)}" data-kb-tpl="${esc(r.template_id || '')}"`
    : r.conversation_id
      ? `data-kb-conv="${esc(r.conversation_id)}"`
      : '';
  const open = (r.source === 'manual' || r.source === 'repo') && r.manual_id
    ? `data-kb-open="${esc(r.manual_id)}" tabindex="0"`
    : '';
  /*
   * 状态色：行上挂 `--st-c`，胶囊取它的原值（不混明度 —— --st-* 已按"压在淡底上 ≥4.5"
   * 双主题校准过，再乘个 60~70% 会让浅色档糊在灰底上）。列 key 优先用行自带的 `col`
   * （桌面 kbCard 也用它），老数据没有就按状态词反查 COL_STATUS。
   * 类型色 `--src-c` 同一模式：行上挂、锚点取（KB_SRC_ANCHOR 注释里有三档色的出处）。
   */
  const colKey = r.col || r.status || 'other';
  const srcKey = KB_SRC_ANCHOR[r.source] ? r.source : '_';
  // 全局面板的行才带 project_name（项目看板的行服务端已经摘掉了）
  const proj = isAll && r.project_name
    ? `<span class="kb-l-pill">${esc(r.project_name)}</span>`
    : '';
  /*
   * 执行人（2026-11-08 二次修订）：**纯文字**，不带头像 —— 用户实拍：项目名一长，
   * 来源签 / 项目 pill / 头像 / 名字挤在一行就乱，头像那 18px 是最先被牺牲的。
   * 未指派：服务端给的是 `未分配`（以及 `（流程没起跑）`/`（还没发起）` 这类括号话）
   * 换成虚线「未分配」——括号文本当空状态太含蓄，
   * 而虚线框一眼就是"这里空着，等人填"。名字仍是可访问名的一部分。
   */
  const rawWho = String(r.assignee ?? '').trim();
  const unassigned = !rawWho || /^(?:[（(]|未分配)/.test(rawWho);
  const whoHtml = unassigned
    ? '<span class="kb-l-who"><span class="kb-l-none">未分配</span></span>'
    : `<span class="kb-l-who">${esc(rawWho)}</span>`;
  const who = unassigned ? '未分配' : rawWho;
  /*
   * 时间是**创建时间**的绝对写法（2026-11-08 用户：不要"几小时前"，直接给创建时间）。
   * 值取服务端的 `created`（卡/实例/会话的建档时间），老服务端没有这个字段就回落 `at`
   * （最后动静时间）。服务端 `stamp()` 已按本机时区出串，前端不再自己算差。
   * 2026-11-17 用户："日期放到右上角和时间一起" —— 月日 + 时分合成一段
   * 「MM-DD HH:MM」进右栏上行，元信息行不再放日期。
   * 拆段只认 `YYYY-MM-DD HH:MM` 整齐格式 —— 不整齐就整串进右栏。
   */
  const atRaw = String(r.created || r.at || '').trim();
  const atSeg = atRaw.split(/\s+/);
  const isDay = /^\d{4}-\d{2}-\d{2}$/.test(atSeg[0] || '');
  const dayPart = atSeg.length > 1 && isDay ? atSeg[0].slice(5) : '';
  const timePart = atSeg.length > 1 && isDay ? (atSeg[1] || '') : '';
  const stamp = dayPart ? `${dayPart} ${timePart}` : atRaw;
  // `title`（原来放 note）在触屏上永远看不到 —— 换 aria-label，读屏才拿得到同样的信息
  return `<article class="kb-l-row" style="--st-c: var(--st-${esc(colKey)}); --src-c: var(--src-${srcKey === '_' ? 'other' : esc(srcKey)})" ${jump} ${open}
      aria-label="${esc(`${r.task}，${statusText(r.status)}，${who}${r.source_text ? `，${r.source_text}` : ''}${atRaw ? `，${atRaw}` : ''}`)}">
    <span class="kb-l-anchor${srcKey === '_' ? '' : ` ${esc(srcKey)}`}" aria-hidden="true">${KB_SRC_ANCHOR[srcKey]}</span>
    <div class="kb-l-mid">
      <div class="kb-l-meta">${proj}${whoHtml}</div>
      <div class="kb-l-title">${esc(r.task)}</div>
    </div>
    <div class="kb-l-end">${stamp ? `<span class="kb-l-time">${esc(stamp)}</span>` : ''}<span class="kb-l-state">${esc(statusText(r.status))}</span></div>
  </article>`;
}



/* ---------------------------------------------------------------- 新建任务（手机全屏页） */

/*
 * 为什么是**覆盖层**而不是在同一页里换 innerHTML（交互规格 §5 的原案，本次裁决否掉）：
 * 返回时若重画 #pluginView，就得重跑 openBoardPage —— 重新 fetch、滚回顶部、丢 tab 态；
 * 覆盖层只要摘掉。历史与守卫口径也和 #mbPicker 完全一致（压一格、退一格），
 * 少一套"这一格是谁的、要不要重画"的判定。视觉规格 §6 / `#mbPicker` 同款推入。
 *
 * 历史铁律（与 mbClosePicker 一字不差）：**先 history.back()，画面等 popstate 收**。
 * 反过来先摘画面再 back()，那条 popstate 到时 class 已经没了，mobile.mjs 会把它当
 * "退到根页"再压一格回去 —— 用户要按两次返回才出得去看板。
 */
let kbNewEl = null;
let kbNewState = null;      // 这一次创建页的状态；null = 关着
let kbNewClosing = false;   // 已经在退格（防连点：第二下不能再退一格）
let kbNewAbandon = false;   // 用户已确认放弃 → 下一次 popstate 直接收画面，不再问
let kbFlashId = '';         // 刚建出来的那张卡：下一次画列表时给它 1.6s 高亮

const KB_NEW_IDEA = 'idea'; // 码（2026-11-12 起状态只有码）

/** 首次开页才建 DOM（懒到真用的时候；桌面永远走不到这里） */
function kbEnsureNew() {
  if (kbNewEl) return kbNewEl;
  const el = document.createElement('div');
  el.className = 'kb-new';
  el.id = 'kbNew';
  el.hidden = true;
  el.innerHTML = `
    <div class="detail-head kb-new-bar">
      <button type="button" class="kb-l-navbtn back" data-kb-new-back aria-label="返回看板">${KB_ICON_BACK}</button>
      <h1 class="kb-new-bartitle">新建任务</h1>
    </div>
    <div class="kb-new-body">
      <!-- ① 无框输入区：靠字号/字重与下面的分组卡分层，不给输入框画框（iOS 新建提醒同款） -->
      <div class="kb-new-draft">
        <input class="kb-new-inputtitle" id="kbNewTitle" placeholder="任务要做什么"
               autocomplete="off" enterkeyhint="done" aria-label="任务标题" />
        <textarea class="kb-new-desc" id="kbNewDesc" rows="1" placeholder="补充说明（可选）"
                  aria-label="补充说明"></textarea>
      </div>
      <div class="kb-new-group" id="kbNewGroup"></div>
    </div>
    <div class="kb-new-foot">
      <button type="button" class="kb-new-submit" id="kbNewOk" aria-disabled="true">创建任务</button>
    </div>`;
  document.body.appendChild(el);
  el.querySelector('[data-kb-new-back]').addEventListener('click', () => { kbTryClose(); });

  /*
   * 行是 paintKbNew() 整段重画的（条件显示会变），所以监听挂在容器上、用委托：
   * 逐行 addEventListener 的话，每选一次值都得重新绑一遍，漏一处那行就"点不动了"。
   */
  el.querySelector('#kbNewGroup').addEventListener('click', (e) => {
    // 行是整段重画的，委托到这里：选择行（执行方式/执行对象/状态/项目）→ kbNewPick
    const row = e.target.closest('[data-kb-pick]');
    if (row) { kbNewPick(row.dataset.kbPick); return; }
    const pub = e.target.closest('[data-kb-gopub]');
    if (pub) { e.preventDefault(); kbNewGoPublish(); }
  });
  el.querySelector('#kbNewGroup').addEventListener('change', (e) => {
    const r = e.target;
    if (!kbNewState) return;
    // 「立即开始」勾选框（收在「更多设置」里）：只记用户的意愿；能不能勾、
    // 锁在勾上还是取消，全部由 kbNewSyncStart / paintKbNew 算
    if (r?.id === 'kbNewStart') { kbNewState.startNow = r.checked; paintKbNew(); }
  });

  const titleEl = el.querySelector('#kbNewTitle');
  titleEl.addEventListener('input', () => {
    const ok = el.querySelector('#kbNewOk');
    /*
     * 用 aria-disabled 而不是原生 disabled（2026-11-05 定稿）：原生 disabled 点下去
     * **完全没反应**，比"点了告诉你缺什么"更糟。样式照旧是灰底灰字，点仍然进 kbNewSubmit，
     * 由那里 toast + 把焦点打到标题框。
     */
    ok?.setAttribute('aria-disabled', String(!titleEl.value.trim()));
  });
  // 描述自动长高（min 44 由 CSS 给，>8 行改内部滚动）
  el.querySelector('#kbNewDesc').addEventListener('input', (e) => {
    const t = e.target;
    t.style.height = 'auto';
    t.style.height = `${t.scrollHeight}px`;
  });
  el.querySelector('#kbNewOk').addEventListener('click', () => { kbNewSubmit(); });

  kbNewEl = el;
  return el;
}

/**
 * 开页。`project` 有值 = 从项目看板进来的（项目已定）；`isAll` = 全局面板（要自己选项目）。
 *
 * 状态默认值照交互规格 §5.3：只有「想法」「待办」两个 tab 会预填（与桌面"只有这两列给 ＋"
 * 同一口径），其余一律「待办」—— 进行中及之后是**流转的产物**，直接建进去没有语义。
 */
function openKbNewPage({ project = null, isAll = false } = {}) {
  const el = kbEnsureNew();
  const startCol = S.kbMobileTab === 'idea' ? 'idea' : 'todo';
  kbNewState = {
    project: project ?? null,
    isAll: !!isAll,
    colKey: startCol,
    mode: 'person',
    who: '',                                        // '' = 不派活（与 taskDialog 同口径）
    groupId: '',                                    // 团队协作：选中的群（`g:` 前缀，'' = 没选）
    projId: '',                                     // 手机看不见左栏，**不预选**第一个项目
    flowId: (S.flowPublished ?? [])[0]?.id ?? '',
    startNow: false,                                // 「立即开始」的用户意愿（勾选框常显）
    submitting: false,
    onDone: () => S.kbLast?.wire?.refresh?.(),
  };
  // 每次开页都是一张白纸：草稿只存在内存里，关掉即弃（建一张卡是 30 秒内的事，
  // 为它加 storage + 恢复提示不划算 —— 写在这儿免得后面当 bug 修）
  $('kbNewTitle').value = '';
  $('kbNewDesc').value = '';
  $('kbNewDesc').style.height = '';
  // 标题为空 = 主按钮显示禁用态（灰底灰字），但**仍然可点** —— 点了会 toast 说缺什么
  const okBtn = $('kbNewOk');
  okBtn.disabled = false;            // 上一轮提交失败/成功可能把它留成原生禁用
  okBtn.setAttribute('aria-disabled', 'true');
  okBtn.textContent = '创建任务';
  kbNewAbandon = false;
  kbNewClosing = false;
  paintKbNew();

  document.body.classList.add('kb-new-open');
  el.hidden = false;
  // 滑入分两帧：display:none → 可见那一帧浏览器会跳过 transition（与 #mbPicker 同因）
  el.classList.remove('kb-new-in');
  requestAnimationFrame(() => {
    if (el.hidden) return;   // 这一帧里又被收起来了（连点两下返回）—— 别把它滑回来
    el.classList.add('kb-new-in');
  });
  if (!history.state?.kbNew) history.pushState({ kbNew: true }, '');
  // 自动聚焦标题：进页第一件事就是写字。⚠️ 不能直接 focus —— 滑入那 160ms 里聚焦，
  // iOS 会把焦点框滚进视野、把还在屏外的层拽一下，看着像"页面先抖一下再出来"
  setTimeout(() => { if (!el.hidden) $('kbNewTitle')?.focus(); }, 80);
}

/**
 * 团队协作可选的群（2026-11-09 规则，2026-11-11 改判据）：**群助手要有「承接团队卡」权限**
 * （现在只有项目经理岗有）。拆卡人如果自己也是执行者，容易"自己等自己"把任务卡死。
 * 判据走岗位权限（S.roles 下发的 roleKey），不再按 role 文本认"是不是项目经理"；
 * 后端建卡/派发还会再校验一次。
 */
function teamGroupItems() {
  return (S.teams ?? [])
    .map((g) => ({ g, a: (S.personas ?? []).find((p) => p.id === (g.coordinatorPersonaId ?? g.assistantPersonaId)) }))
    .filter(({ a }) => a && personaCan(a, 'team.coordinate'))
    .map(({ g, a }) => ({ id: `g:${g.id}`, label: `团队协作 · ${g.title}（协调人 ${a.name}）` }));
}

/** 团队协作的群名回显（清单 id 已带 `g:` 前缀） */
const kbNewGroupLabel = (id) => kbNewItemLabel(teamGroupItems(), id);

/** 执行人清单：与 taskDialog 同口径（`u:` 前缀 = 真人），分组标题让 30+ 个人不至于排成一坨。
 *  团队协作的群**不在这份清单里**（2026-11-09 用户：「群聊混在指派人里」）—— 它有自己的
 *  执行方式卡（mode = 'group'），派给群和派给人是两条路，塞一个清单里人选完才知道选错了。 */
function kbNewWhoItems() {
  return [
    { id: '', label: '未分配' },
    { header: '真人' },
    ...(S.users ?? []).map((u) => ({ id: `u:${u.id}`, label: userLabel(u) })),
    { header: '数字员工' },
    ...(S.personas ?? []).map((p) => ({ id: p.id, label: personLabel(p) })),
  ];
}

const kbNewProjItems = () => (S.projects ?? []).map((p) => ({ id: p.id, label: p.name }));
const kbNewFlowItems = () => (S.flowPublished ?? []).map((f) => ({ id: f.id, label: f.name }));
const kbNewItemLabel = (items, id) => items.find((it) => !it.header && it.id === String(id ?? ''))?.label ?? '';

/** 执行方式的三个选项（行值 + 选择页副行一句"怎么走"，副行文案从三张大卡时代原样搬来） */
const KB_NEW_MODE_LABEL = { person: '派给他', group: '团队协作', flow: '由流程执行' };

/** 一个 value cell（label 左 · 值右 ›）。`empty` = 还没选（值走 --mb-text-3 灰）。
 *  aria-label 拼当前值（交互规格 §4：读屏不用翻右边的值也能知道这行是什么、现在选了啥） */
function kbNewRowHtml(key, label, value, empty = false) {
  return `<button type="button" class="kb-new-row" data-kb-pick="${esc(key)}" aria-label="${esc(`${label}，当前 ${value}`)}">
    <span class="kb-new-lab">${esc(label)}</span>
    <span class="kb-new-val${empty ? ' is-empty' : ''}"><span>${esc(value)}</span><i class="kb-new-chev"></i></span>
  </button>`;
}

/**
 * 「立即开始」的可用性 —— 纯计算，不做任何 DOM/状态改动（画 HTML 的 kbNewGroupHtml
 * 和摸 DOM 的 kbNewSyncStart 都要用它，一份口径两处消费）。规则与桌面 `syncStart()`
 * **行为完全一致**，只把长解释压成一行。三种"锁死"的来源各自不同：
 *   · 真人执行：卡挂在他名下，没有"开始工作"这件事 → 锁在取消；
 *   · 「想法」：还没决定要不要做，派活/发起都谈不上 → 锁在取消；
 *   · 流程模式选定了流程且不是想法：建卡就**一定**发起 → 锁在勾上（它不是给人改的，
 *     只用来表示"会发生什么"）。
 * 未派活（chips 上的「不派活」是显式选择）的文案不再说"先选执行人"——那是指路到
 * 已被 chips 取代的清单位置；改说这件事现在的实际后果。
 */
function kbStartState(st) {
  const idea = (st.colKey ?? 'todo') === KB_NEW_IDEA;
  const isUser = String(st.who).startsWith('u:');
  if (st.mode === 'flow') {
    const picked = !!st.flowId;
    return {
      can: false,
      lockOn: picked && !idea,
      why: !picked ? '先选一条流程 —— 还没有已发布的流程就先去发布'
        : idea ? '「想法」先不发起，拖到「进行中」才发'
          : '选了流程就立即发起；想先挂着就把状态改成「想法」',
    };
  }
  // 团队协作（2026-11-09）：派进群，由群助手（当前 PM 岗）拆子卡、盯回执 —— 选了群才谈得上派
  if (st.mode === 'group') {
    const picked = !!st.groupId;
    return {
      can: picked && !idea,
      lockOn: false,
      why: !picked ? '先选一个项目团队 —— 协调人是项目经理的团队才能接团队协作的活'
        : idea ? '「想法」先不派活，想做的时候拖到「进行中」'
          : '建好就派进团队，由协调人（项目经理）承接、拆子卡',
    };
  }
  if (isUser) return { can: false, lockOn: false, why: '真人执行：卡挂在他名下，不开会话、不派活' };
  if (!st.who) return { can: false, lockOn: false, why: '未派活：卡先挂着，谁也不会被叫醒' };
  if (idea) return { can: false, lockOn: false, why: '「想法」先不派活，想做的时候拖到「进行中」' };
  return { can: true, lockOn: false, why: '建好就派到他的会话，工作目录是这个项目' };
}

/**
 * 画创建页主体（2026-11-06 再设计，方案 A「卡片预览式重排」）。
 *
 * 信息分层照建卡的思考顺序：**怎么干**（2026-11-17 用户改口径：三张大卡收成
 * 「执行方式 / 执行对象」两行 —— 方式三选一在选择页里挑，对象的清单跟着方式换）
 * → **更多设置**（状态/项目/立即开始，直接铺开 —— 2026-11-06 三改：折叠摘要撤掉，
 * 页面本来就短，收起来反而多一跳）。
 * 行皮复用 kbNewRowHtml（与状态/项目同一套 value cell 语汇），选择页走 §20.5 mbPicker。
 */
function kbNewGroupHtml(st, ss) {
  const published = S.flowPublished ?? [];
  const sec = (t) => `<div class="kb-new-sec">${esc(t)}</div>`;
  const card = (inner, cls = '', attrs = '') => `<div class="kb-new-card${cls ? ` ${cls}` : ''}"${attrs ? ` ${attrs}` : ''}>${inner}</div>`;

  /* 执行对象回显：跟当前方式走（人 / 群 / 流程各管各的值，切换不互清 —— 与桌面 syncMode 同口径） */
  let target = '未分配';
  let targetEmpty = true;
  if (st.mode === 'group') {
    target = st.groupId ? (kbNewGroupLabel(st.groupId) || '未选择') : '未选择';
    targetEmpty = !st.groupId;
  } else if (st.mode === 'flow') {
    target = st.flowId ? (kbNewItemLabel(kbNewFlowItems(), st.flowId) || '未选择') : '未选择';
    targetEmpty = !st.flowId;
  } else {
    target = st.who ? (kbNewItemLabel(kbNewWhoItems(), st.who) || '未分配') : '未分配';
    targetEmpty = !st.who;
  }

  const parts = [];

  /* ── 怎么干：执行方式（三选一）+ 执行对象（清单随方式走），2026-11-17 用户定的模式 ── */
  parts.push(sec('怎么干'));
  parts.push(card(
    kbNewRowHtml('mode', '执行方式', KB_NEW_MODE_LABEL[st.mode] ?? '派给他') +
    kbNewRowHtml('target', '执行对象', target, targetEmpty),
  ));
  // 无已发布流程：选进去只会看到一张空清单 —— 对象行在选择页里给 note 指路，这里给一条去发布的路
  if (!published.length) {
    parts.push('<div class="kb-new-pub"><button type="button" class="kb-new-link" data-kb-gopub aria-label="去发布流程">去发布 ›</button></div>');
  }

  /* ── 建好之后：状态 / 项目 / 立即开始 直接铺开（2026-11-06 三改：不再折叠；D1 改名）── */
  const more = [
    // 状态选项带 6px --st-* 圆点：颜色是"是哪一类活"的编码
    kbNewRowHtml('status', '状态', statusText(st.colKey ?? 'todo')),
  ];
  // 项目行只在全局面板出现（项目看板的项目已经定死了）
  if (st.isAll) {
    const projects = kbNewProjItems();
    more.push(kbNewRowHtml(
      'proj', '项目',
      projects.length ? (kbNewItemLabel(projects, st.projId) || '未选择') : '还没有项目',
      !st.projId || !projects.length,
    ));
  }
  /*
   * 「立即开始」换开关皮（2026-11-06 视觉规格 §5.5）：同一个 `<input type=checkbox>`
   * id/接线不动，视觉交给 .kb-new-sw（46×28 轨道 + 旋钮）；label 吃 flex:1 把开关顶到行尾。
   * aria-describedby → #kbNewHint：说明是"为什么不让勾"的唯一入口（交互规格 §4）。
   */
  more.push(`<label class="kb-new-check" id="kbNewStartWrap" aria-describedby="kbNewHint">
    <input type="checkbox" id="kbNewStart" />
    <span class="kb-new-lab">创建后立即开始</span>
    <span class="kb-new-sw" aria-hidden="true"></span>
  </label>`);
  more.push(`<p class="kb-new-hint" id="kbNewHint" aria-live="polite">${esc(ss.why)}</p>`);
  parts.push(sec('建好之后'));
  parts.push(card(more.join('')));

  return parts.join('');
}

/**
 * 主按钮文案（交互规格 §1.3 D2）：文案随 kbStartState 的结论走，把"点下去会发生什么"
 * 放到按下点上 —— 只表达"会不会立刻叫醒人"这一件事，其余后果仍在「建好之后」说明里。
 *   · 流程模式且锁勾（必然发起）→「创建并发起流程」；
 *   · 派给数字员工且勾了立即开始（可派）→「创建并派活」；
 *   · 其余 →「创建任务」（空表不预支承诺）。
 */
function kbNewBtnLabel(st, ss) {
  if (st.mode === 'flow') return ss.lockOn ? '创建并发起流程' : '创建任务';
  return (ss.can && st.startNow) ? '创建并派活' : '创建任务';
}

/** 重画创建页主体 + 重算「立即开始」+ 刷新主按钮文案。 */
function paintKbNew() {
  const st = kbNewState;
  const group = $('kbNewGroup');
  if (!st || !group) return;
  const ss = kbStartState(st);
  if (!ss.can && !ss.lockOn) st.startNow = false;   // 条件不再满足 → 意愿作废（勾上会真的派活，自动勾 = 自动产生副作用）
  group.innerHTML = kbNewGroupHtml(st, ss);
  kbNewSyncStart(ss);
  // 主按钮文案跟着模式/锁定结论走（提交中不碰 —— 那时是「创建中…」）
  if (!st.submitting) {
    const btn = $('kbNewOk');
    if (btn) btn.textContent = kbNewBtnLabel(st, ss);
  }
}

/**
 * 把 kbStartState 的结论落到 DOM（勾选框收在「更多设置」里，收起时那三个节点不存在，
 * 意愿的清与留已由 paintKbNew 在画之前算完 —— 这里只管"在 DOM 里就把 DOM 摆对"）。
 * 禁用时**只降复选框的透明度**，说明文字一个像素都不降 —— 那句话是用户唯一能看懂
 * "为什么不让勾"的入口，降了就等于不说。
 */
function kbNewSyncStart(ss = null) {
  const st = kbNewState;
  const wrap = $('kbNewStartWrap');
  const box = $('kbNewStart');
  const hint = $('kbNewHint');
  if (!st || !wrap || !box) return;
  const state = ss ?? kbStartState(st);
  box.disabled = !state.can;
  // 锁在勾上时不算"禁用"：它是**确定的陈述**，不是"你不能改的那个空框"
  if (state.lockOn) box.checked = true;
  else box.checked = !!st.startNow;
  wrap.classList.toggle('on', box.checked);
  wrap.setAttribute('aria-disabled', String(!state.can && !state.lockOn));
  if (hint) hint.textContent = state.why;
}

/** 四个选择项一律走全屏选择页（§20.5 mbPicker），不新建组件 */
function kbNewPick(which) {
  const st = kbNewState;
  if (!st) return;
  // 执行对象：清单跟着当前执行方式走（人 / 群 / 流程），落到下面各自的分支
  if (which === 'target') which = st.mode === 'group' ? 'group' : st.mode === 'flow' ? 'flow' : 'who';
  // 执行方式：三项选择页（副行一句话说清"怎么走"，文案从三张大卡时代原样搬来；
  // 没合规群/没已发布流程也**不禁用** —— 选过去对象行会给 note 指路，页面下方还有「去发布 ›」）
  if (which === 'mode') {
    const groups = teamGroupItems();
    const published = S.flowPublished ?? [];
    mbOpenPicker({
      title: '执行方式',
      items: [
        { id: 'person', label: KB_NEW_MODE_LABEL.person, sub: '发到他的会话里去做，进展在那条会话里看' },
        { id: 'group', label: KB_NEW_MODE_LABEL.group, sub: groups.length ? '派进项目团队里执行，协调人（PM）拆子卡盯进度' : '还没有协调人是项目经理的项目团队' },
        { id: 'flow', label: KB_NEW_MODE_LABEL.flow, sub: published.length ? '卡跟着流程走，按步骤办' : '还没有已发布的流程' },
      ],
      value: st.mode,
      onPick: (v) => { st.mode = v; paintKbNew(); },
    });
    return;
  }
  if (which === 'status') {
    // 只有 8 项 → 不给搜索；行首带状态色圆点
    mbOpenPicker({
      title: '状态',
      items: Object.keys(COL_STATUS).map((k) => ({ id: k, label: statusText(k), dot: `var(--st-${k})` })),
      value: st.colKey,
      onPick: (v) => { st.colKey = v; paintKbNew(); },
    });
    return;
  }
  if (which === 'who') {
    mbOpenPicker({
      title: '执行人',
      items: kbNewWhoItems(),
      value: st.who,
      search: true,
      searchPlaceholder: '搜名字或岗位…',
      onPick: (v) => { st.who = v; paintKbNew(); },
    });
    return;
  }
  if (which === 'proj') {
    mbOpenPicker({
      title: '项目',
      items: kbNewProjItems(),
      value: st.projId,
      search: true,
      searchPlaceholder: '搜项目名…',
      note: kbNewProjItems().length ? '' : '还没有项目 —— 任务得有地方挂，先去工作台 → 项目 建一个',
      onPick: (v) => { st.projId = v; paintKbNew(); },
    });
    return;
  }
  if (which === 'group') {
    // 团队协作（2026-11-09）：只列群助手是项目经理的群（teamGroupItems 已滤）；
    // 没合规群时清单是空的，靠 note 指路
    mbOpenPicker({
      title: '团队协作 · 选群',
      items: teamGroupItems(),
      value: st.groupId,
      search: true,
      searchPlaceholder: '搜群名…',
      note: teamGroupItems().length ? '' : '还没有协调人是项目经理的项目团队',
      onPick: (v) => { st.groupId = v; paintKbNew(); },
    });
    return;
  }
  if (which === 'flow') {
    mbOpenPicker({
      title: '流程',
      items: kbNewFlowItems(),
      value: st.flowId,
      search: true,
      searchPlaceholder: '搜流程名…',
      onPick: (v) => { st.flowId = v; paintKbNew(); },
    });
  }
}

/** 「还没有已发布的流程」时那条文字链：先按"放弃创建"的规矩退出，再去流程清单 */
function kbNewGoPublish() {
  const go = () => {
    kbNewAbandon = true;
    kbCloseNew();
    setNav('workflows');
  };
  if (!kbHasDraft()) return go();
  confirmDo('写下的标题和描述不会保留。', { title: '放弃这次创建？', ok: '放弃' }).then((ok) => { if (ok) go(); });
}

const kbHasDraft = () => !!(String($('kbNewTitle')?.value ?? '').trim() || String($('kbNewDesc')?.value ?? '').trim());

/**
 * 提交（字段口径照 taskDialog，**不复制**那份弹窗代码）：只发标题/描述/状态，
 * 执行方式三选一（2026-11-09 加团队协作；流程不带执行人 —— 服务端把"两个都给"当 400 挡），
 * `startNow` 照抄桌面算法 `flow ? 状态 !== 'idea' : group ? 选了群 && 非「想法」 && 勾选 : (!isUser && !!执行人 && 勾选)`，
 * 不在手机端另算一套。
 */
async function kbNewSubmit() {
  const st = kbNewState;
  if (!st || st.submitting) return;    // 闸：弱网连点会建两张
  const titleEl = $('kbNewTitle');
  const title = String(titleEl?.value ?? '').trim();
  // 标题为空：主按钮只是"看起来禁用"，点得动 —— 点了就说缺什么，并把焦点送过去
  if (!title) {
    toast('任务得有标题');
    titleEl?.focus();
    return;
  }
  const proj = st.project ?? (S.projects ?? []).find((p) => p.id === st.projId);
  // D3（交互规格 §3.4）：被挡要说缺什么，**焦点也要落到缺的那格** —— 读屏与视线同时到位
  if (!proj) {
    toast('先选一个项目，任务才有地方挂');
    kbNewEl?.querySelector('[data-kb-pick="proj"]')?.focus();
    return;
  }
  const flow = st.mode === 'flow';
  if (flow && !st.flowId) {
    toast('先选一条流程 —— 还没有已发布的流程就去「工作台 › 流程编排」里发布一条');
    // 焦点落到「执行对象」行（交互规格 §3.4 D3：说缺什么就把视线送过去）
    kbNewEl?.querySelector('[data-kb-pick="target"]')?.focus();
    return;
  }
  const groupMode = st.mode === 'group';
  if (groupMode && !st.groupId) {
    toast('先选一个项目团队 —— 协调人是项目经理的团队才能接团队协作的活');
    kbNewEl?.querySelector('[data-kb-pick="target"]')?.focus();
    return;
  }

  const statusWord = statusText(st.colKey ?? 'todo');
  const whoVal = String(st.who);
  const isUser = whoVal.startsWith('u:');
  const startChecked = !!st.startNow;   // 意愿记在状态里（勾选框收起时不在 DOM，不能从 DOM 读）
  const btn = $('kbNewOk');
  const backBtn = kbNewEl?.querySelector('[data-kb-new-back]');
  const onDone = st.onDone;
  const colKey = st.colKey;

  st.submitting = true;
  if (btn) { btn.disabled = true; btn.textContent = '创建中…'; }
  // 提交期间整页禁止返回（弱网下手快按返回会把请求留在半路）
  if (backBtn) backBtn.disabled = true;

  try {
    const res = await api(`/api/projects/${encodeURIComponent(proj.id)}/tasks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title,
        description: String($('kbNewDesc')?.value ?? '').trim(),
        status: statusWord,
        // 执行方式三选一（2026-11-09 加团队协作）：流程不带执行人（服务端把"两个都给"当 400 挡）
        ...(flow
          ? { flowTemplateId: st.flowId }
          : groupMode
            ? { assigneeProjectId: String(st.groupId).slice(2) }
            : isUser
              ? { assigneeUserId: whoVal.slice(2) }
              : { personaId: whoVal || null }),
        startNow: flow
          ? statusWord !== KB_NEW_IDEA
          : groupMode
            ? (!!st.groupId && statusWord !== KB_NEW_IDEA && startChecked)
            : (!isUser && !!whoVal && startChecked),
      }),
    });
    /*
     * ⚠️ 顺序不能反：**先**把 tab 切到新卡所在列、**再**刷新看板。
     * renderBoardMobile 只保留"数据里还在"的 tab，先刷新的话 tab 会回落成「全部」，
     * 新建的卡就不在眼前那一屏了（交互规格 §5.5 第一条）。
     */
    S.kbMobileTab = colKey;
    kbFlashId = res?.task?.id ? String(res.task.id) : '';
    // 草稿此刻已经变成卡了 —— 先清空再关层，否则返回守卫会把这张**已建成**的卡
    // 当成"没保存的草稿"，紧接着弹「放弃这次创建？」
    $('kbNewTitle').value = '';
    $('kbNewDesc').value = '';
    kbCloseNew();
    // 成功反馈带结果对象（交互规格 §3.3 D4）：只说"这一次建出来的东西走到了哪"
    if (res?.task?.flowRunId) toast('流程已经起来了 —— 到流程实例里看每一步');
    // 团队协作的回显要用群名（st.who 是执行人清单的值，团队协作模式下它跟这张卡无关）
    else if (groupMode && !!st.groupId && startChecked) {
      toast(`已创建，${kbNewGroupLabel(st.groupId)}这就开始`, 'ok');
    } else if (!flow && !groupMode && !isUser && !!whoVal && startChecked) {
      toast(`已创建，${kbNewItemLabel(kbNewWhoItems(), whoVal)}这就开始`, 'ok');
    } else toast('已创建', 'ok');
    await onDone?.();
    const listEl = $('kbList');
    if (listEl) listEl.scrollTop = 0;   // 只在**提交成功**时滚到顶（返回不动滚动位置）
  } catch (err) {
    // 失败留在创建页，草稿一个不丢：重填一遍标题是最让人放弃的操作
    toast(err.message, 'error');
    st.submitting = false;
    if (btn) {
      btn.disabled = false;
      // 文案按 §1.3 规则**重算**（不是死写回「创建任务」—— 草稿还在，结论可能还是"会派活"）
      btn.textContent = kbNewBtnLabel(st, kbStartState(st));
      // 草稿还在（标题非空），按钮回到"可用"的外观 —— aria-disabled 得跟着回来
      btn.setAttribute('aria-disabled', 'false');
      // D3：刚才按的就是它，失败后从这继续（读屏与视线都落回主按钮）
      btn.focus();
    }
    if (backBtn) backBtn.disabled = false;
  }
}

/** ‹ / 硬件返回 / Esc 的公共出口：有草稿才问，空的一律直接退 */
async function kbTryClose() {
  const st = kbNewState;
  if (!st || st.submitting) return;
  if (!kbHasDraft()) { kbCloseNew(); return; }
  const ok = await confirmDo('写下的标题和描述不会保留。', { title: '放弃这次创建？', ok: '放弃' });
  if (!ok) return;            // 「继续编辑」/ 点蒙层：留在原页，已填内容一个不丢
  kbNewAbandon = true;
  kbCloseNew();
}

/**
 * 收层。`alreadyPopped` = 这格历史已经被浏览器退掉了（popstate 进来的），只收画面不再退格。
 * ⚠️ 顺序与 mbClosePicker 同一条铁律：**先 back()，画面留到 popstate 再收**。
 */
function kbCloseNew(alreadyPopped = false) {
  const el = kbNewEl;
  if (!el || el.hidden) return;
  if (!alreadyPopped && history.state?.kbNew) {
    if (kbNewClosing) return;
    kbNewClosing = true;
    history.back();
    return;
  }
  kbNewClosing = false;
  kbNewAbandon = false;
  kbNewState = null;
  document.body.classList.remove('kb-new-open');
  el.classList.remove('kb-new-in');
  el.hidden = true;
}

/*
 * 返回手势 / 返回键：这一格是创建页自己压的。
 *   ① 收画面推到下一拍 —— 本文件与 mobile.mjs 的 popstate 谁先注册不确定，
 *      当场摘 class 会让它把这次返回当成"退到根页"再压一格回去（与 mbClosePicker 同因）；
 *   ② 有草稿：浏览器已经把画面退走了 —— 先**补一格**把画面钉住，再问要不要放弃，
 *      否则确认框会盖在看板上（交互规格 §5.4）。
 *   ③ 选择页盖在上面时这一格是**它**的（chat.mjs 自己收），这里一律放行。
 */
window.addEventListener('popstate', () => {
  if (document.body.classList.contains('mb-picker-open')) return;
  if (!document.body.classList.contains('kb-new-open')) return;
  setTimeout(() => {
    if (!document.body.classList.contains('kb-new-open')) return;
    if (kbNewAbandon || !kbHasDraft()) { kbCloseNew(true); return; }
    if (!history.state?.kbNew) history.pushState({ kbNew: true }, '');
    kbNewClosing = false;
    kbTryClose();
  }, 0);
});

/*
 * 返回键的层级（navstack.mjs，2026-11-11）：新建任务页 / 任务卡 / 讨论抽屉三层各自登记，
 * 各模块只报自己的状态、只调自己的收场函数 —— 壳那边不再猜 WebView 的历史。
 */
registerLayer({
  name: 'kb-new',
  level: 70,
  cell: 'kbNew',
  active: () => document.body.classList.contains('kb-new-open'),
  close: () => kbCloseNew(true),
});

/* 下钻页的上一层（navstack.mjs，2026-11-11）：与各页页内 ‹ / 面包屑同一个去处。
   项目清单页现在是手机首页 tab（2026-12-13 撤工作台后），按返回就该退后台，
   不再回「工作台」——那条老映射会把手机带到一个没有 tab 高亮的页面上。 */
registerUp('project', () => void openProjectsPage());
registerUp('taskBoard', () => (S.boardAll ? setNav('plugins') : void openProjectsPage()));

/*
 * 项目详情里点进去的整页子页：任务看板（route 'project'）、项目维度的定时任务
 * （route 'schedules'）、项目团队页（route 'projGroup'）、项目私聊（route 'projConv'）、
 * 项目维度的流程实例总览（route 'flowRun' + S.flowGlobal）。返回先回项目详情，
 * 不是一步退出到项目列表（2026-12-13 用户实报："点任务进入到任务列表页，点击系统的
 * 返回按钮，直接返回到项目列表页了。期望回到项目详情页"，流程实例列表页、团队页、
 * 私聊页同一条毛病）。
 *
 * 为什么需要单独一层：详情态本身登记了 detail 层（level 10），它排在 ups 前面，
 * 一按返回就把整个主从折叠收掉。这一层 level 20 先接住，按"页内 ‹ 同款动作"
 * 重画项目详情；定时任务作为底部 tab 打开时详情态没开，这层不生效，仍走一级栏回家。
 * 团队页 / 私聊页在手机上也只有「项目详情」这一个入口（2026-12-13 起项目列表不再挂
 * 群行、员工行），不会误伤从列表点进来的路径。带具体实例的流程页（pickRunId）由
 * flowpages 的 flow-direct 层（level 40）先接，不走这里。
 */
registerLayer({
  name: 'project-subpage',
  level: 20,
  active: () => document.body.classList.contains('mb-narrow')
    && document.body.classList.contains('mb-detail-open')
    && !!S.projSel
    && (S.route?.view === 'project'
      || S.route?.view === 'schedules'
      || S.route?.view === 'projGroup'
      || S.route?.view === 'projConv'
      || (S.route?.view === 'flowRun' && S.flowGlobal)),
  close: () => {
    // 私聊页带着 mb-chat（聊天头自己那一行），回详情前先摘掉，否则返回栏还藏着
    document.body.classList.remove('mb-chat');
    openProjectsPage(S.projSel).catch((err) => toast(err.message, 'error'));
  },
});

/*
 * 手机整页的任务卡（openTaskCardPage 压的 {tcCard:true} 那格）退回来了 = 离开这张卡。
 * 两个早退与上面几条监听同一套：
 *   · 落点的 state 还带 tcCard —— 是选择页/别的层收掉自己那格，卡还开着，放行；
 *   · 没开着（tcPageOpen=false）—— 与这张卡无关的一次 popstate，放行。
 * 收画面的 setTimeout 与 kb-new 同因：mobile.mjs 的 popstate 先注册，它会先把
 * "根页井"补上；我们让它先把栈料理完，再画回上一级（看板 / 项目 / 流程）。
 */
window.addEventListener('popstate', () => {
  if (!tcPageOpen) return;
  if (history.state?.tcCard) return;
  tcPageOpen = false;
  setTimeout(() => { try { tcCardLeave?.(); } catch { /* 上一级画不出来就算了 */ } }, 0);
});

/*
 * 任务卡的「讨论抽屉」自己那一格（2026-11-05）：退回来了 = 收抽屉。
 * 与 mb-picker / kb-new 同一套时序 —— 收画面推到下一拍：mobile.mjs 的 popstate 先注册，
 * 当场摘掉 tc-sheet-open 会让它把这次返回当成"该收卡页"，用户按一次返回就掉回看板。
 * 上面那条 tcCard 的监听先跑：此刻 state 已经是 {tcCard:true}，它直接放行。
 */
window.addEventListener('popstate', () => {
  if (!document.body.classList.contains('tc-sheet-open')) return;
  setTimeout(() => { tcSheetClose?.(true); }, 0);
});

// Esc：与 #mbPicker 同一套规矩 —— 选择页/弹窗开着时让它们自己吃
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (!document.body.classList.contains('kb-new-open')) return;
  if (document.body.classList.contains('mb-picker-open')) return;
  if (document.querySelector('dialog[open]')) return;
  e.preventDefault();
  kbTryClose();
});

// Esc：讨论抽屉是卡页的下一级 —— 先收它（外接键盘 / 桌面浏览器缩窗口时才有这一路）
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (!document.body.classList.contains('tc-sheet-open')) return;
  if (document.querySelector('dialog[open]')) return;
  e.preventDefault();
  tcSheetClose?.();
});



/** 看板列 → 新建任务时的默认状态（点哪一列的「＋」就默认落在哪一列；拖列也用它换算） */
/*
 * 看板列 key → 状态**码**（2026-11-12：列 key 就是码，映射恒等）。
 * 中文名一律用 `statusText()` 查服务端字典 —— 这里**不再存第二份中文状态表**。
 */
export const COL_STATUS = Object.freeze({ idea: 'idea', todo: 'todo', doing: 'doing', review: 'review', blocked: 'blocked', failed: 'failed', done: 'done', cancelled: 'cancelled' });



/** 全局面板里那张「未归属」的名（服务端 `project-tasks.mjs` 里的 NO_PROJECT，两处同文） */
export const NO_PROJECT_LABEL = '（未归属）';



/* kb-filter:pure:start */
/**
 * 看板的**筛选**（2026-10-15 起是"状态"一维，形状参照同类产品的看板筛选：头上一枚「筛选」+ 弹出的多选层；
 * 2026-10-18 加了"负责人"和"项目"两维，参照同类产品 —— 看板一旦有过几十张卡，
 * "只看某人的"和"只看某个项目的"就是最常用的两个动作，比按状态筛还常用）。
 *
 * 下面这一段**不碰 DOM**（只读 `S.kbFilter`、只把传进来的数据算一遍，外加拼一段字符串），
 * 所以能单独抠出来在 node 里跑一遍 —— 见 `tmp/kb-filter-check.mjs`。
 *
 * 选项**从当前这批行现取**，不写死表：平台有两套状态词（流程六态 / 聊天四态），
 * 人和项目更是随数据长，写死了迟早漏。状态的顺序跟着看板从左到右的列走。
 *
 * 各个维度的语义（跟同类产品一致，别自创）：
 *   · **同一维里选多个 = 任选其一**（"张三 或 李四"）；
 *   · **不同维之间 = 同时满足**（"张三的 + 这个项目的"）；
 *   · 某一维一个都不勾 = 这一维不设限（不是"什么都不匹配"）。
 */
export function kbStatusOptions(data) {
  const seen = new Map();
  for (const c of data?.columns ?? []) {
    for (const card of c.cards) if (card.status) seen.set(card.status, (seen.get(card.status) ?? 0) + 1);
  }
  return [...seen].map(([status, count]) => ({ status, count }));
}



/** 看板的全部行（平的）。老数据没 `rows` 时退回从列里摊平 —— 两处口径必须一样 */
export function kbRows(data) {
  return data?.rows ?? (data?.columns ?? []).flatMap((c) => c.cards ?? []);
}



/**
 * 「负责人」的选项：**从行里现数**，一人一行（`id` 是员工 id，不是名字 —— 改名不跑、撞名不串）。
 * 空 id 合并成一行「未分配」：没人认领的活恰恰是最该被筛出来的那一堆。
 */
export function kbAssigneeOptions(data) {
  const seen = new Map(); // id -> { id, name, count }
  for (const r of kbRows(data)) {
    const id = r.assignee_id ?? '';
    const cur = seen.get(id) ?? { id, name: id ? String(r.assignee ?? '') : '未分配', count: 0 };
    cur.count += 1;
    if (id && r.assignee) cur.name = String(r.assignee); // 同一个 id 名字总一样，取到就用
    seen.set(id, cur);
  }
  return withGhosts(seen, S.kbFilter?.assignees, (id) => (id ? '（已不在本板）' : '未分配'));
}



/** 「项目」的选项：同上，空 id 合并成「（未归属）」—— 没挂项目、也没落在任何项目目录下的那些活 */
export function kbProjectOptions(data) {
  const seen = new Map();
  for (const r of kbRows(data)) {
    const id = r.project_id ?? '';
    const cur = seen.get(id) ?? { id, name: id ? String(r.project_name ?? '') : NO_PROJECT_LABEL, count: 0 };
    cur.count += 1;
    if (id && r.project_name) cur.name = String(r.project_name);
    seen.set(id, cur);
  }
  return withGhosts(seen, S.kbFilter?.projects, () => '（已不在本板）');
}



/**
 * 「来源」的选项（2026-10-28）：卡是手动建的、仓库值班写的、流程派生的还是聊天派活的，
 * 名字就是卡上那枚 pill（`source_text`，服务端给的口径，别在前端另写一份）。
 * 来源就那四个固定值，**不带搜索**（跟状态同理）。
 */
export function kbSourceOptions(data) {
  const seen = new Map();
  for (const r of kbRows(data)) {
    const id = r.source ?? '';
    const cur = seen.get(id) ?? { id, name: String(r.source_text ?? '') || '手动', count: 0 };
    cur.count += 1;
    seen.set(id, cur);
  }
  return withGhosts(seen, S.kbFilter?.sources, () => '（已不在本板）');
}



/**
 * 补上"记着、但这批行里没有"的那些（张数 0）。
 *
 * 少了这一截就会出现：角标写着 1、弹层里一个勾都没有、脚注还说"不勾 = 看全部" ——
 * 看着像筛选坏了，而且找不到地方去掉它（只能靠「清除」）。换看板就会这样：
 * 全局面板勾了某个人，点进一个他没有活的项目看板；人或项目被删了也一样。
 * 补一行让它**看得见、点得掉**，比什么都重要。
 */
export function withGhosts(seen, remembered, nameOf, byName = true) {
  for (const id of remembered ?? []) {
    if (!seen.has(id)) seen.set(id, { id, name: nameOf(id), count: 0 });
  }
  if (!byName) return [...seen.values()]; // 不排：状态那一维要跟着看板从左到右走（调用方插好的顺序就是列序）
  // 「未指派 / 未归属」永远排最后，其余按名字排（按张数排会让顺序随卡片状态飘）
  return [...seen.values()].sort((a, b) => {
    if (!a.id !== !b.id) return a.id ? -1 : 1;
    return a.name.localeCompare(b.name, 'zh');
  });
}



/** 四个维度各自勾了几个（角标上的数字；项目那一维只在全局面板算数） */
export function kbFilterCount(scope) {
  const f = S.kbFilter ?? {};
  const statuses = f.statuses?.length ?? 0;
  const assignees = f.assignees?.length ?? 0;
  const projects = scope === 'all' ? (f.projects?.length ?? 0) : 0;
  const sources = f.sources?.length ?? 0;
  return statuses + assignees + projects + sources;
}



/** 现在有没有在筛（某一维一个都不勾 = 那一维不设限；三维全空 = 看全部） */
export function kbFilterActive(scope) {
  // 「只看我的」也算一种收窄：列该跟着裁空，不然满屏空列
  return S.kbMine !== false || kbFilterCount(scope) > 0;
}



/**
 * 这张卡会被**哪一维**挡在筛外（没挡返回空串）。`kbMatch` 就是它的反面。
 *
 * 单开一条是为了界面上能说**人话**：建卡前的提醒要说清"是状态不对还是人不在这筛里"，
 * 只说"当前筛选看不到它"等于让人自己去猜。
 *
 * `scope`：项目看板整块板就是一个项目，行上也不都带 `project_id`（流程行/手工卡本来就没有）——
 * 所以那一维**只在全局面板生效**。不这么写的话，在全局面板按项目筛完再点进项目看板，
 * 会一张卡都不剩（行没有 project_id，跟"选了某个项目"永远不匹配）。
 */
export function kbWhyHidden(card, scope) {
  const f = S.kbFilter ?? {};
  /*
   * 「只看我的」（2026-11-11 用户定）：验收人 = 派活人。我派的卡才进我的默认视图；
   * 贺韬派的卡/子卡归他验收，留在「全量」里看。没登录人（拿不到 me）时不筛，宁可全看。
   */
  if (S.kbMine !== false) {
    const me = S.me?.id ?? null;
    if (me && !(card?.created_by_user_id === me || card?.assignee_user_id === me)) return 'mine';
  }
  if (f.statuses?.length && !f.statuses.includes(card?.status)) return 'status';
  if (f.assignees?.length && !f.assignees.includes(card?.assignee_id ?? '')) return 'who';
  if (scope === 'all' && f.projects?.length && !f.projects.includes(card?.project_id ?? '')) return 'proj';
  if (f.sources?.length && !f.sources.includes(card?.source ?? '')) return 'src';
  return '';
}



/**
 * 这张卡过不过筛。**同一维里是"或"、不同维之间是"且"**（规则见上面那段总说明）。
 */
export function kbMatch(card, scope) {
  return !kbWhyHidden(card, scope);
}



/** 弹层要列的状态：本板有的，加上"记着但本板没有"的那些（张数 0）。顺序跟着列走，**不按名字排** */
export function kbFilterOptions(data) {
  const opts = kbStatusOptions(data).map((o) => ({ id: o.status, name: statusText(o.status), count: o.count }));
  return withGhosts(new Map(opts.map((o) => [o.id, o])), S.kbFilter?.statuses, () => '（本板没有）', false);
}



/**
 * 按筛选把看板列过一遍：列内卡片只剩匹配的，列头张数跟着卡片走（不然列头写 5、里面只站 2 张）。
 * **整列都不匹配就不显示那一列**（留着 6、7 个空列只是噪声）——
 * 但只在"这一筛真筛掉了东西"时才裁：全勾跟不勾是一回事（都是看全部），
 * 那时候再裁空列，6 列会塌成 1 列 —— 同一个意思两种形状（用户 2026-10-15 的审查提的）。
 */
export function kbFilterCols(data) {
  const scope = data?.scope;
  // 「列设置」整列藏掉的先摘掉（跟筛选无关，勾没勾筛都藏）；
  // 存的是列 key，服务端哪天加了新列，默认显示，不会被旧名单悄悄吞掉
  const hidden = new Set(S.kbHiddenCols ?? []);
  const cols = (data?.columns ?? [])
    .filter((c) => !hidden.has(c.key))
    .map((c) => {
      const cards = c.cards.filter((x) => kbMatch(x, scope));
      return { ...c, cards, count: cards.length };
    });
  // "真筛掉了东西"：有卡没通过 = 要裁空列。拿**卡**判而不是拿选项判 ——
  // 加了负责人/项目之后，选项里可能全是张数 0 的幽灵，按选项判会误以为筛掉了
  const narrows = kbFilterActive(scope) && kbRows(data).some((x) => !kbMatch(x, scope));
  return narrows ? cols.filter((c) => c.count) : cols;
}



/**
 * 四个维度 = 一级菜单的四行。顺序就是弹层里的顺序（状态最常用，排头）。
 * `field` 是它在 `S.kbFilter` 里对应的那个数组 —— 两处别各写各的。
 */
export const KB_DIMS = [
  { key: 'status', field: 'statuses', label: '状态' },
  { key: 'who', field: 'assignees', label: '负责人', search: true },
  { key: 'proj', field: 'projects', label: '项目', search: true },
  { key: 'src', field: 'sources', label: '来源' },
];



/** 某一维的选项（二级菜单要铺的那些） */
export function kbDimOptions(data, key) {
  if (key === 'status') return kbFilterOptions(data);
  if (key === 'who') return kbAssigneeOptions(data);
  if (key === 'src') return kbSourceOptions(data);
  return kbProjectOptions(data);
}



/**
 * 二级里按关键词过滤选项（只认名字，不区分大小写；空词 = 不过滤）。
 *
 * 只有负责人和项目带搜索（`KB_DIMS[].search`）：这两维的选项跟着人/项目长，
 * 名单一长滚着找很难受；状态就那几个词，加个搜索框反而要多点一下。
 */
export function kbDimFilter(opts, q) {
  const k = String(q ?? '').trim().toLowerCase();
  if (!k) return opts;
  return opts.filter((o) => String(o.name ?? '').toLowerCase().includes(k));
}



/**
 * 二级选项那一堆行（`kbFilterBar` 与「搜索时只重画列表」共用）。
 * 已勾但被搜索滤掉的行**不画，但选择还在** —— 摘要和角标照旧算它，不会因为搜了一下就悄悄取消。
 */
export function kbDimRowsHtml(data, dim) {
  const all = kbDimOptions(data, dim.key);
  const list = kbDimFilter(all, S.kbSearch);
  if (!list.length) {
    return `<div class="kbf-row dim">${
      all.length ? `没有匹配「${esc(String(S.kbSearch ?? '').trim())}」的${esc(dim.label)}` : '这一组没有可选项'
    }</div>`;
  }
  const has = (id) => (S.kbFilter?.[dim.field] ?? []).includes(id);
  return list
    .map(
      (o) => `<label class="kbf-row${o.count ? '' : ' zero'}${o.id ? '' : ' muted'}">
        <input type="checkbox" data-kbf-key="${esc(dim.key)}:${esc(o.id)}"${has(o.id) ? ' checked' : ''} />
        <span class="kbf-name">${esc(o.name)}</span>
        <span class="kbf-num">${o.count}</span>
      </label>`,
    )
    .join('');
}



/**
 * 一级菜单的数据：可筛的维度各一行，带「勾了几项」和已选名字的摘要。
 *
 * 为什么收成两级（用户 2026-10-18 提的，之前的做法是把三组平铺在一层里）：
 * 人和项目一多，单层弹层要滚很久才够得到「项目」那组；而且"我到底按什么在筛"
 * 得自己一行行找勾。分两级之后每行自己就把答案写在脸上（几项 + 选了谁），
 * 点进去才铺选项 —— 层高稳定，多加几维也不挤。
 *
 * 2026-12-05：只留「负责人 / 来源」两维。状态在上面就是看板的列（状态统计能定位，
 * 再筛一遍是废话），项目在上面那颗「全部项目」下拉就能换 —— 用户："这两个去掉，上面有了"。
 */
export function kbDimList(data) {
  return KB_DIMS.filter((d) => d.key === 'who' || d.key === 'src').map((d) => {
    const opts = kbDimOptions(data, d.key);
    const chosen = S.kbFilter?.[d.field] ?? [];
    const names = chosen.map((id) => opts.find((o) => o.id === id)?.name ?? id);
    return {
      ...d,
      count: chosen.length,
      total: opts.length,
      // 名字最多摆两个，再多就「+N」：一行摆不下会折成两行，各维度就不齐了
      summary: names.length > 2 ? `${names.slice(0, 2).join('、')} +${names.length - 2}` : names.join('、'),
    };
  });
}



/**
 * 看板「筛选」的维度 / 选项内容（不含工具栏按钮）。两块看板共用。
 * 里面只有字符串拼接（不碰 DOM），所以也圈进这一段：能跟上面几条一起在 node 里验。
 *
 * 一级 = 维度（状态 / 负责人 / 项目 / 来源），二级 = 那一维的选项多选。
 * 停在哪一级存在 `S.kbPane`（空串 = 一级），**不进 localStorage** ——
 * 下次筛，人想的是"换一维看看"，不是回到上次那一维。
 *
 * 2026-12-05：从页头的**浮动弹层**搬进右侧固定栏（用户："把筛选条件做到右侧的固定栏里"）——
 * 不再有开合，永远摊在统计面板下面；两级导航原样保留，只是从"弹层里换页"变成"栏里换页"。
 *
 * 项目那一维**只在全局面板出现**：项目看板整块板就是一个项目，再按项目筛一遍是废话。
 */
export function kbSideFilter(data) {
  const scope = data?.scope;
  const n = kbFilterCount(scope);
  const dims = kbDimList(data);
  const open = dims.find((d) => d.key === S.kbPane) ?? null; // 找不到就是记的那一维在这儿不存在（比如项目看板上的「项目」）

  const head = open
    ? `<div class="kbf-head">
        <button type="button" class="kbf-back" id="kbFilterBack" title="返回上一级（Esc）">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14.5 6.5 9 12l5.5 5.5" /></svg>
        </button>
        <b>${esc(open.label)}</b>
        ${open.count ? '<button type="button" class="kbf-clear" id="kbFilterClearDim">清除本组</button>' : ''}
      </div>`
    : `<div class="kbf-head"><b>筛选</b>${n ? '<button type="button" class="kbf-clear" id="kbFilterClear">清除</button>' : ''}</div>`;

  // ── 二级：这一维的选项（多选，勾着不换页）。负责人 / 项目上面多一个搜索框 ──
  const search = open?.search
    ? `<div class="kbf-search">
        <input type="search" class="kbf-q" id="kbFilterSearch" autocomplete="off" spellcheck="false"
               placeholder="搜索${esc(open.label)}…" value="${esc(S.kbSearch ?? '')}" />
      </div>`
    : '';

  // ── 一级：维度清单（带勾选数与摘要，点一行进二级） ──
  const dimRows = dims.map(
    (d) => `<button type="button" class="kbf-dim${d.count ? ' on' : ''}" data-kbf-dim="${esc(d.key)}"${d.total ? '' : ' disabled'}>
      <span class="kbf-name">${esc(d.label)}</span>
      ${d.count ? `<span class="kbf-tag">${d.count}</span>` : ''}
      ${d.summary ? `<span class="kbf-dim-sum" title="${esc(d.summary)}">${esc(d.summary)}</span>` : ''}
      <svg class="kbf-arrow" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M9.5 6l6 6-6 6" /></svg>
    </button>`,
  );

  const body = open
    ? `${search}<div class="kbf-rows" id="kbFilterRows">${kbDimRowsHtml(data, open)}</div>
       <div class="kbf-foot">同一组里选多个 = 任选其一；不勾 = 这一组不设限</div>`
    : `${dims.every((d) => !d.total) ? '<div class="kbf-row dim">这个看板上还没有任务</div>' : dimRows.join('')}
       <div class="kbf-foot">点一行进去选；不同组之间 = 同时满足</div>`;

  return `<div class="kbf-inline" id="kbSideFilter">${head}${body}</div>`;
}


/**
 * 看板页头的筛选工具条：显示数 + 「只看我的 / 全量」。
 *
 * 2026-12-05 起「状态 / 负责人 / 项目 / 来源」那套筛选抽屉搬进了右侧固定栏
 * （见 {@link kbSideFilter}），这里只剩两个跟"取数范围"有关的开关。
 */
export function kbFilterBar(data) {
  const n = kbFilterCount(data?.scope);
  return `<div class="kbf" id="kbFilter">
    <span class="kbf-info">${n || S.kbMine !== false ? `显示 ${kbFilterCols(data).reduce((a, c) => a + c.count, 0)} / 共 ${data?.total ?? 0}` : ''}</span>
    <button type="button" class="kbf-btn${S.kbMine !== false ? ' on' : ''}" id="kbMineBtn"
            title="${S.kbMine !== false ? '现在只看我派的卡（我验收的）；点一下看全量' : '现在看全量；点一下只看我派的卡（我验收的）'}"
            aria-label="只看我的 / 全量">${S.kbMine !== false ? '只看我的' : '全量'}</button>
  </div>`;
}


/**
 * 「列设置」（2026-10-28）：挑看板上显示哪几列。两块看板共用。
 *
 * 跟「筛选」是两件事：筛选是"这批卡里看哪些"（随点随变），这里是
 * "这块板本来就有哪几列"（用不到的状态整列藏掉，存下来一直生效）。
 * 选项就是服务端给的固定列（`data.columns`），里面只有字符串拼接，跟筛选一块圈进纯段验。
 */
export function kbColsSettingHtml(data) {
  const hidden = new Set(S.kbHiddenCols ?? []);
  return `<div class="kbf">
    <button type="button" class="kbf-btn" id="kbColsSetBtn" title="挑看板上显示哪几列" aria-label="列设置">
      <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round">
        <path d="M4 6.5h9.5M17.5 6.5H20M4 12h2.5M10.5 12H20M4 17.5h11M19 17.5h1" />
        <circle cx="15.5" cy="6.5" r="2" /><circle cx="8.5" cy="12" r="2" /><circle cx="17" cy="17.5" r="2" />
      </svg>
    </button>
    <div class="kbf-pop" id="kbColsSetPop" hidden>
      ${(data?.columns ?? [])
        .map(
          (c) => `<label class="kbf-row">
        <input type="checkbox" data-kb-col-key="${esc(c.key)}"${hidden.has(c.key) ? '' : ' checked'} />
        <span class="kbf-name">${esc(c.label)}</span>
      </label>`,
        )
        .join('')}
    </div>
  </div>`;
}

/* kb-filter:pure:end */

/**
 * 看板列那一段（含"筛完什么都不剩"的兜底文案）。
 * 首屏渲染（两块看板）与 `kbRepaint()` 三条路**共用这一份** ——
 * 原来只有 kbRepaint 有兜底，筛到空时首屏会整块空白，同页点一下勾选框却是空的另一种样子。
 */
export function kbColsHtml(data) {
  const cols = kbFilterCols(data);
  if (cols.length) return cols.map(kbColumn).join('');
  // 「还没任务」「筛没了」「列被藏光了」是三件事：说错了人会以为看板坏了
  const allCols = data?.columns ?? [];
  const allHidden = allCols.length > 0 && allCols.every((c) => (S.kbHiddenCols ?? []).includes(c.key));
  return `<div class="kb-none">${
    allHidden ? '状态列都藏起来了 —— 「列设置」里可以再打开' : kbFilterActive(data?.scope) ? '没有符合筛选的任务' : '还没有任务'
  }</div>`;
}



/**
 * 看板右侧的**固定统计面板**（2026-11-08 用户：「右边加一块固定面板。用来展示各种状态的数量，
 * 当前是全部项目还是某个项目」）。两块看板（全局 / 项目）共用，挂进 `.kb-wrap` 里 ——
 * `.kb` 自己横向滚，面板钉在右边不动。
 *
 * 数字拿的是 `data.columns` 上的**原始张数**（筛选前的真实分布）—— 列头上的数字是
 * 筛后的（kbFilterCols 里算的），面板要是也跟着筛变，就只是把列头抄一遍；
 * 面板的价值正是"不管筛什么，这批任务长什么样"。
 *
 * 范围标题（2026-11-08 用户：「项目要能选」）：标题本身是一颗**下拉** —— 全局看板写
 * 「全部项目」，项目看板写项目名；点开能换项目（含「全部项目」），选中即跳对应看板。
 * 下拉的接线在 wireKbStats()（kbRepaint 重画面板后也要重新接）。
 *
 * 每一行都**能点**（2026-11-08 用户：「要能点击定位到对应面板」）：点一下看板横向滚到
 * 那一列并闪一下底色，接线在 wireKbStats()。
 */
export function kbStatsPanelHtml(data, project = null) {
  const cols = data?.columns ?? [];
  const total = data?.total ?? cols.reduce((a, c) => a + (c.count ?? 0), 0);
  return `<aside class="kb-side kbs" id="kbStatsPanel" aria-label="任务统计与筛选">
    <h3><span id="kbsScopeMount"></span></h3>
    <div class="kbs-scope">${project ? '当前项目的任务' : '汇总所有项目的任务'}</div>
    <div class="kbs-rows">
      ${cols
        .map(
          (c) => `<div class="kbs-row ${esc(c.key)}" data-kbs-col="${esc(c.key)}" role="button" tabindex="0" title="${esc(c.label)} —— 点击定位到该列">
        <span class="kb-dot"></span>
        <span class="kbs-label">${esc(c.label)}</span>
        <b>${c.count ?? 0}</b>
      </div>`,
        )
        .join('')}
    </div>
    <div class="kbs-total">共 <b>${total}</b> 项任务</div>
    ${kbSideFilter(data)}
  </aside>`;
}

/**
 * 统计面板行的接线：点一行状态 → 看板横向滚到那一列，再闪一下底色（.kb-col.locate，
 * CSS 里用该列自己的 --kb-c 调色）告诉人"就是这块"。
 *
 * 两个调用时机缺一不可：
 *   · openBoardPage 首屏画完接一遍；
 *   · kbRepaint() 每遍重画后面板是 outerHTML 整块换掉的（数字要对上筛选/拖卡后的变化），
 *     换完的行是新的，不重接就是"点了没反应"。
 *
 * 列被「列设置」藏起来时列不在 DOM 里 —— 面板数字还在（它数的是筛选前的真实分布），
 * 滚不到就明说，别装死。
 */
export function wireKbStats(root = document) {
  root.querySelectorAll('#kbStatsPanel .kbs-row[data-kbs-col]').forEach((row) => {
    const go = () => {
      const key = row.dataset.kbsCol ?? '';
      const col = $('kbCols')?.querySelector(`[data-kb-col="${CSS.escape(key)}"]`);
      if (!col) {
        toast('该状态列在「列设置」里被隐藏了，打开列设置可以重新显示', 'info');
        return;
      }
      col.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'start' });
      col.classList.remove('locate'); // 连点同一行也要从头闪
      void col.offsetWidth;           // 强制 reflow，重启动画
      col.classList.add('locate');
    };
    row.onclick = go;
    row.onkeydown = (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); }
    };
  });

  /*
   * 范围切换（2026-11-08 用户：「项目要能选」）：面板标题那颗下拉 ——
   * 「全部项目」+ 各项目，选中即跳对应看板（'' → openTaskBoard，项目 → openProjectDetail）。
   * 接在这里而不是 openBoardPage：kbRepaint() 每次把面板 outerHTML 整块换掉，
   * 换完的 mount 是空的，得跟上面的行一样重新接。
   * 当前项目不在 S.projects 里（项目页没刷新清单）也要补一项，不然按钮会显示裸 id。
   */
  const scopeMount = root.querySelector('#kbsScopeMount');
  if (scopeMount) {
    const cur = S.kbLast?.project ?? null;
    const items = [
      { id: '', label: '全部项目' },
      ...(S.projects ?? []).map((p) => ({ id: p.id, label: p.name })),
    ];
    if (cur && !items.some((it) => it.id === cur.id)) items.push({ id: cur.id, label: cur.name });
    createCombo({
      mount: scopeMount,
      items,
      value: cur?.id ?? '',
      search: true,
      placeholder: '搜项目…',
      empty: '没有匹配的项目',
      onChange: (id) => (id ? openProjectDetail(id) : openTaskBoard()),
    });
  }
}

/**
 * 二级里那些勾选框的接线（整块重画和「搜索时只换列表」两条路共用）。
 * `data-kbf-key` 形如 `status:待办` / `who:p-xxx` / `proj:prj-xxx`。
 */
export function wireKbChecks(root) {
  root.querySelectorAll('input[data-kbf-key]').forEach((box) => {
    box.onchange = () => {
      const key = box.dataset.kbfKey ?? '';
      const at = key.indexOf(':');
      const dim = at < 0 ? key : key.slice(0, at);
      const id = at < 0 ? '' : key.slice(at + 1);
      const field = dim === 'status' ? 'statuses' : dim === 'who' ? 'assignees' : dim === 'src' ? 'sources' : 'projects';
      const set = new Set(S.kbFilter[field] ?? []);
      box.checked ? set.add(id) : set.delete(id);
      S.kbFilter[field] = [...set];
      kbRepaint();
    };
  });
}



/**
 * 只换二级的选项列表（搜索时用）。
 *
 * 为什么不能走 `kbRepaint()`：那条路把整块工具栏重建，**输入框本身也被换掉** ——
 * 打一个字焦点和光标就没了，第二个字打不进去。所以搜索只重画 `#kbFilterRows`，
 * 输入框原地不动，焦点、光标、输入法都还在。
 */
export function kbRepaintRows() {
  const el = $('kbFilterRows');
  const data = S.kbLast?.data;
  const dim = KB_DIMS.find((d) => d.key === S.kbPane);
  if (!el || !data || !dim) return;
  el.innerHTML = kbDimRowsHtml(data, dim);
  wireKbChecks(el);
}



/**
 * 筛选工具条 + 右侧栏内联筛选的接线。
 * 变化后走 `kbRepaint()`：**原地重画列，不重抓数据** ——
 * 勾一个就整页重来一遍的话，多选根本没法连着点。
 *
 * 两级导航也走同一条重画：一级点维度 → 二级，二级点返回 → 一级。
 * 状态放在 `S.kbPane` 里，所以重画之后还停在原来那一级。
 *
 * 2026-12-05：筛选从页头弹层搬进右侧固定栏后，这里不再有开合逻辑 ——
 * 维度行 / 选项 / 搜索 / 清除全在 `#kbSideFilter` 里，随统计面板一起重画。
 */
export function wireKbFilter() {
  // 「只看我的 / 全量」（2026-11-11）：切换即重画（列、计数、提示都跟着变），并记进位置
  const mineBtn = $('kbMineBtn');
  if (mineBtn) {
    mineBtn.onclick = (e) => {
      e.stopPropagation();
      S.kbMine = S.kbMine === false; // 切换：当前是全量 → 只看我的；当前只看我的 → 全量
      savePlace();
      kbRepaint();
    };
  }
  const host = $('kbSideFilter');
  if (!host) return;
  // 一级 → 二级
  host.querySelectorAll('[data-kbf-dim]').forEach((el) => {
    el.onclick = (e) => {
      e.stopPropagation();
      S.kbPane = el.dataset.kbfDim ?? '';
      S.kbSearch = ''; // 换一维就是一份新名单，上一个词的过滤不该跟着过来
      kbRepaint();
      // 能搜的那两维直接把光标放进搜索框（进来就是为了找人/找项目）；
      // 状态没搜索框，焦点落「返回」上，键盘用户不会掉回页面顶上
      ($('kbFilterSearch') ?? $('kbFilterBack'))?.focus();
    };
  });
  // 二级 → 一级（回来时焦点落回刚离开的那一行）
  const back = $('kbFilterBack');
  if (back) {
    back.onclick = (e) => {
      e.stopPropagation();
      const from = S.kbPane;
      S.kbPane = '';
      S.kbSearch = '';
      kbRepaint();
      $('kbSideFilter')?.querySelector(`[data-kbf-dim="${CSS.escape(from)}"]`)?.focus();
    };
  }
  wireKbChecks(host);
  // 搜索框：只重画列表，不动自己（见 kbRepaintRows）
  const q = $('kbFilterSearch');
  if (q) {
    q.oninput = () => {
      S.kbSearch = q.value;
      kbRepaintRows();
    };
    q.onkeydown = (e) => {
      // Esc 在搜索框里先清词，再按一下才退一级 —— 跟"清除"的直觉一致
      if (e.key === 'Escape' && S.kbSearch) {
        e.stopPropagation();
        q.value = '';
        S.kbSearch = '';
        kbRepaintRows();
      }
    };
  }
  // 「清除」= 各个维度一起清（分成四个清除按钮只会让人多点三下）
  $('kbFilterClear')?.addEventListener('click', (e) => {
    e.stopPropagation();
    S.kbFilter.statuses = [];
    S.kbFilter.assignees = [];
    S.kbFilter.projects = [];
    S.kbFilter.sources = [];
    kbRepaint();
  });
  // 「清除本组」= 只清二级这一维（在二级里清完留在二级，方便接着改）
  $('kbFilterClearDim')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const field = KB_DIMS.find((d) => d.key === S.kbPane)?.field;
    if (field) S.kbFilter[field] = [];
    kbRepaint();
  });
}

/**
 * 「列设置」的接线：按钮开合 + 勾选框落 `S.kbHiddenCols`（勾上 = 显示）。
 *
 * 勾一下走 `kbRepaint()`：列原地重画（藏掉的列当场消失/回来），右侧筛选跟着对一遍数；
 * 这个弹层不在 `#kbCols` 里，重画碰不到它 —— 勾选框还在原地，
 * 可以连着勾（跟右侧筛选"勾着不换页"同一个道理）。
 */
export function wireKbColsSetting() {
  const btn = $('kbColsSetBtn');
  const pop = $('kbColsSetPop');
  if (!btn || !pop) return;
  btn.onclick = (e) => {
    e.stopPropagation(); // 别让"点别处收起"的全局监听当场把它关掉
    pop.hidden = !pop.hidden;
  };
  pop.querySelectorAll('input[data-kb-col-key]').forEach((box) => {
    box.onchange = () => {
      const key = box.dataset.kbColKey ?? '';
      const set = new Set(S.kbHiddenCols ?? []);
      box.checked ? set.delete(key) : set.add(key);
      S.kbHiddenCols = [...set];
      savePlace(); // 跟筛选同一本账：刷新回来还是这套列
      kbRepaint();
    };
  });
}



/**
 * 筛选变了之后重画：换「列」那一段（`#kbCols`）、页头工具条和右侧统计/筛选面板。
 * 卡片是新画的，接线得重新绑一遍（`wireBoard` 只认交到它手上的那棵树）。
 * 键盘勾选时焦点也得还给同一个勾选框（整块是重建的，不还的话空格只能勾一下）。
 */
export function kbRepaint() {
  const st = S.kbLast;
  const colsEl = $('kbCols');
  if (!st?.data || !colsEl) return;
  // 焦点有四处落点：二级的勾选框、一级的维度行、二级的「返回」、二级的搜索框。
  // 整块重建之后要还回去，否则键盘勾一个就掉到页面上，空格只能勾一下（这条是 2026-10-15 就踩过的坑）
  const act = document.activeElement;
  const focusKey = act?.dataset?.kbfKey ?? null;
  const focusDim = act?.dataset?.kbfDim ?? null;
  const focusBack = act?.id === 'kbFilterBack';
  const focusQ = act?.id === 'kbFilterSearch';
  colsEl.innerHTML = kbColsHtml(st.data); // 首屏那两处用的是同一个兜底
  wireBoard(colsEl, st.wire);
  // 右侧统计 + 筛选面板跟着重画：拖卡改状态、建卡删卡之后数字要立即对上（project 记在 S.kbLast 里）
  const panel = $('kbStatsPanel');
  if (panel) panel.outerHTML = kbStatsPanelHtml(st.data, st.project ?? null);
  const bar = $('kbFilter');
  if (bar) bar.outerHTML = kbFilterBar(st.data); // 显示数 / 只看我的，整块重画最省事
  wireKbFilter();
  wireKbStats(); // 面板是 outerHTML 换的，行是新的，得重新接（不然点一下就没反应）
  if (focusKey) $('kbSideFilter')?.querySelector(`input[data-kbf-key="${CSS.escape(focusKey)}"]`)?.focus();
  else if (focusDim) $('kbSideFilter')?.querySelector(`[data-kbf-dim="${CSS.escape(focusDim)}"]`)?.focus();
  else if (focusBack) $('kbFilterBack')?.focus();
  else if (focusQ) {
    // 光标还回到末尾：搜索框重新建过，不设的话选区别扭（下一次输入把整个词顶掉）
    const q = $('kbFilterSearch');
    if (q) {
      q.focus();
      q.setSelectionRange?.(q.value.length, q.value.length);
    }
  }
  savePlace(); // 筛选也记进"上次停在哪"：F5 回来还是筛着的（见 savePlace 里的 kbStatuses）
}



/**
 * 看板页的接线 —— **项目看板与全局任务看板共用这一份**（2026-10-15）。
 *
 * 两页只有两处不同，都在参数里：
 *   · `refresh()`：干完一件事重画哪一页（项目看板重画这个项目，全局面板重画全局）；
 *   · `taskProject(colKey)`：列头「＋」建的卡挂在哪个项目 —— 项目看板直接给那个项目，
 *     全局面板没有"当前项目"，返回 null，弹窗里让人选一个。
 *
 * 接线内容：卡片点得进去（流程卡 → 实例；聊天/手工卡 → 会话）、手工卡拖到别的列 = 改状态、
 * × = 删卡、列头「＋」= 在那一列建卡。
 */
export function wireBoard(view, { refresh, taskProject = () => null }) {
  view.querySelectorAll('[data-kb-flow]').forEach((el) => {
    el.onclick = () => {
      const tpl = el.dataset.kbTpl || null;
      openFlowRun(tpl, el.dataset.kbFlow).catch((e) => toast(e.message, 'error'));
    };
  });
  view.querySelectorAll('[data-kb-conv]').forEach((el) => {
    el.onclick = () => {
      // 走项目页的聊天入口：它会切到 #chatView，并把左栏保持成项目树。
      openProjConversation(el.dataset.kbConv).catch((e) => toast(e.message, 'error'));
    };
  });
  // 列头「＋」：在那一列新建任务（只有「想法」「待办」两列有这个入口，见 kbColumn 的注释）
  view.querySelectorAll('[data-kb-add]').forEach((el) => {
    el.onclick = (e) => {
      e.stopPropagation();
      taskDialog(taskProject(el.dataset.kbAdd), el.dataset.kbAdd);
    };
  });
  // 手工卡：拖到别的列 = 改状态；× = 删掉
  view.querySelectorAll('[data-kb-manual]').forEach((el) => {
    el.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData('text/plain', el.dataset.kbManual);
      e.dataTransfer.effectAllowed = 'move';
      el.classList.add('dragging');
    });
    el.addEventListener('dragend', () => el.classList.remove('dragging'));
  });
  view.querySelectorAll('[data-kb-col]').forEach((colEl) => {
    colEl.addEventListener('dragover', (e) => {
      // 只让手工卡进来：流程/聊天的卡状态归平台管，拖它们没意义
      if (![...(e.dataTransfer?.types ?? [])].includes('text/plain')) return;
      e.preventDefault();
      colEl.classList.add('drop-hot');
    });
    colEl.addEventListener('dragleave', () => colEl.classList.remove('drop-hot'));
    colEl.addEventListener('drop', async (e) => {
      e.preventDefault();
      colEl.classList.remove('drop-hot');
      const taskId = e.dataTransfer.getData('text/plain');
      const card = view.querySelector(`[data-kb-manual="${CSS.escape(taskId)}"]`);
      if (!taskId || !card) return; // 拖的不是手工卡
      const toStatus = colEl.dataset.kbCol; // 列 key 就是状态码
      if (!toStatus || card.dataset.col === colEl.dataset.kbCol) return;
      /*
       * 代验收确认（2026-11-11 用户定：验收人 = 派活人）：这张卡不是我派的（贺韬派的/子卡），
       * 我拖到「已完成」= 替他点头。给一句确认，别让管理兜底权悄悄越权。
       */
      const mine = !!S.me?.id && card.dataset.createdByUser === S.me.id;
      if (toStatus === 'done' && !mine) {
        if (!(await confirmDo('这张卡不是你派的（由派活人验收）—— 确定代他点「已完成」？', { title: '代验收？', ok: '代他完成' }))) return;
      }
      try {
        const res = await api(`/api/projects/tasks/${encodeURIComponent(taskId)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: toStatus }),
        });
        // 拖进「进行中」＝开工（跟同类产品一样：状态到位 + 有执行人就派活）。
        // 派没派出去要说一声：两种结果在看板上一模一样（卡都在「进行中」列），
        // 不吭声的话人会以为已经在跑了。
        const started = !!res?.started;
        // 拖完这张卡可能就不在当前筛选里了：看板一列混两个状态词
        //（「已阻塞」列收已阻塞 · 已停止；「待办」列收流程的「待办」），拖进去落的是**这一列的默认状态**。
        // 不吭声的话卡片会"当场消失"，看着像拖丢了 —— 所以直说一句。
        // 只看**状态**那一维：这张卡原来是看得见的，说明负责人/项目两维它本来就过，
        // 而拖拽只改状态，别把别的维度也算一遍（算错了会误报）。
        const hidden = (S.kbFilter?.statuses?.length ?? 0) > 0 && !S.kbFilter.statuses.includes(toStatus);
        await refresh();
        // 由流程执行的卡（2026-10-26）：拖进「进行中」不是派人，是**发起那条流程实例**——
        // 响应里 `started` 照样是 true，但派给谁由流程当前节点决定，说"派给执行人"会指错地方。
        if (started && res.task?.flowRunId) {
          hint('流程已经起来了 —— 到流程实例里看每一步');
        } else if (started) {
          const who = (S.personas ?? []).find((p) => p.id === res.task?.assigneePersonaId)?.name;
          hint(`已经派给${who ? `「${who}」` : '执行人'}开跑了 —— 进展在他那条会话里看`);
        } else if (toStatus === 'doing') {
          // 真人执行的卡（2026-10-31）：有执行人、但不起会话 —— 别说成"没有执行人"
          // （2026-11-21 独立操作平台：名册只有自己，判断改用服务端字段，不查 S.users）
          hint(res.task?.assigneeUserId != null
            ? '卡移到「进行中」了；这张卡派给了真人，不起会话也不自动开跑'
            : '卡移到「进行中」了；这张卡没有执行人，所以不会自动开跑');
        }
        if (hidden) toast(`卡已经改成「${toStatus}」了，但当前筛选看不到它 —— 点右上角「清除」就能看见。`);
      } catch (err) {
        // 派不出去时服务端会原样说原因（"没开工：他还在跑上一条…"），状态不会被改掉
        toast(err.message, 'error');
        await refresh();
      }
    });
  });
  view.querySelectorAll('[data-kb-del]').forEach((el) => {
    el.onclick = async (e) => {
      e.stopPropagation();
      if (!(await confirmDo('删掉这张任务卡？'))) return;
      try {
        await api(`/api/projects/tasks/${encodeURIComponent(el.dataset.kbDel)}`, { method: 'DELETE' });
        await refresh();
      } catch (err) {
        toast(err.message, 'error');
      }
    };
  });
  /*
   * 本地卡（手工 / 仓库值班）：**点开卡片详情** —— 看全文、改标题描述、**改执行人**、自动开工、删掉。
   * 看板行是**截断过**的（标题 70 字、描述 90 字），仓库值班写进来的证据与命令根本看不全；
   * 而且建卡之后原来没有改执行人的入口（2026-10-17 用户问"怎么给这个任务指定人物"）。
   */
  view.querySelectorAll('[data-kb-open]').forEach((el) => {
    el.onclick = (e) => {
      if (e.target.closest('[data-kb-del]')) return; // × 自己处理，别把弹窗也带出来
      openTaskCardPage(el.dataset.kbOpen);
    };
    el.onkeydown = (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openTaskCardPage(el.dataset.kbOpen);
      }
    };
  });
}



/**
 * **任务卡详情页**（2026-10-17）：看板点开一张本地卡（手工 / 仓库值班）进这里。
 *
 * 为什么做成"页"而不是弹窗：
 *   · 卡上写的是"这件事的来龙去脉"（仓库值班把结论、证据、链接全写进描述），弹窗那点地方不够；
 *   · 看完往往要**接着办** —— 办的过程就是跟执行人说句话，所以这一页要有**往来**。
 *
 * 聊天完全复用既有那套（不另造）：
 *   取消息 `GET /api/conversations/:id`（messages + runs）→ `bubble()` 画；
 *   发消息 `POST /api/conversations/:id/messages` → 拿 runId → `streamRun()` 接实时流；
 *   实时输出跟主聊天页一个写法：**一个气泡里追加分块**，收尾后从库里重画（别留半截）。
 * 「待办 + 已指定执行人」自动开工，跟建卡时那个「立即开始」同一条服务端链路（`startProjectTask`）。
 */
/**
 * 这张任务卡是从**哪个入口**点进来的（决定面包屑和「返回」去哪）：
 *   'all'     = 全局任务看板（工作台 → 任务看板）
 *   'project' = 某个项目的看板
 * 打开时从 S.boardAll 取一次就定下来 —— 之后 S.boardAll 会被清掉，不能再看它。
 */
export let taskCardFromAll = false;



/**
 * 这张卡是**从流程的某一步**点进来的吗（2026-10-19）：`{ runId, taskId, runTitle, nodeName }`，否则 null。
 *
 * 跟上面那个 `taskCardFromAll` 不是一回事，两个都留着：
 *   · `taskCardFromAll` 决定**离开时回哪**（看板 / 项目 / 流程）；
 *   · 这个只决定**页头写不写那行来路**。
 * 合在一起会逼着做二选一 —— 从流程进来的卡，回程本来就该是流程，不冲突。
 */
export let taskCardFromFlow = null;



/*
 * 手机整页开着的一张卡（2026-11-05 任务卡手机版重做）：
 *   · `tcPageOpen` —— 此刻屏幕上是手机整页的卡（弹窗那条路不算，桌面也不算）；
 *   · `tcCardLeave` —— 画回上一级的函数（渲染时赋值 = backTo：看板 / 项目 / 流程）。
 * 手机开卡时压一格 `{tcCard:true}` 历史（openTaskCardPage），返回手势/返回键退掉
 * 这一格 → 下面的 popstate 监听把画面画回上一级 —— 与「新建任务」页同一条路。
 */
let tcPageOpen = false;
let tcCardLeave = null;
/*
 * 手机任务卡上的「讨论抽屉」（2026-11-05）：该由谁来收画面。
 * 渲染时赋值（非手机/弹窗那条路赋 null），模块级的两条监听（popstate / Esc）只认这一个钩子 ——
 * 页面每次重画都挂一遍监听的话，同一屏上会叠出好几份，一次返回关几层。
 */
let tcSheetClose = null;
/* 返回键的层级（navstack.mjs）：讨论抽屉在卡页之上（level 80 > kb-new 70）。
   钩子是渲染时赋的，没渲染（桌面 / 弹窗那条路）就是 null —— active 也不会成立。 */
registerLayer({
  name: 'tc-sheet',
  level: 80,
  cell: 'tcSheet',
  active: () => document.body.classList.contains('tc-sheet-open'),
  close: () => tcSheetClose?.(true),
});
/*
 * 讨论抽屉是不是铺满整屏了（2026-11-05 用户要的「最大化」）。
 * 存模块级而不是只挂 class：页面重画（换卡 / 跨断点）会整块重建 DOM，
 * 面板得按上次的选择长出来；关掉抽屉再点开也还是上次那个高度 —— 别把人的选择忘掉。
 */
let tcSheetMax = false;

/*
 * 任务卡页面的**代次号**（2026-11-09 用户实报「回复被击穿了」）：
 * paintTaskCardPage 是异步的（取任务 → 取会话 → 才 innerHTML），而且画完之后还有一串
 * **长命的异步回调**（实时流 onDone → finishUp → refreshThread / refreshHeader）。
 * 用户在 run 收尾那一瞬点开另一张卡时序就炸了：旧实例的 refreshThread 晚一步回来，
 * `$('tcThreads')` 全局查找拿到的是**新卡页面**的节点 —— 旧卡的回话和收工状态条
 * 整块写进新卡的讨论区（真事：数据管理卡的回答出现在「用户的昵称生效范围」卡上，
 * 连「更新时间」都被旧卡刷成了它自己的）。
 * 所以每次 paint 领一个代次号；所有会迟到回来写 DOM 的回调（本页面的和别的页面的都算）
 * 先对号 —— 不是现役页面就闭嘴。整页换卡 / 弹窗开关 / 同卡重画都会推进代次，一视同仁。
 */
let tcPaintEpoch = 0;

/*
 * 跨过 900px 断点时重画当前这张卡（2026-11-05 讨论抽屉带来的一条收尾）：
 * mbTC（手机整页形态）在**画的时候**定死 —— 讨论流/输入条在手机版进抽屉、桌面版留在页面上。
 * 窗口从窄拖宽（或反向）不重画的话，宽屏上输入条会跟着抽屉一起"消失"。
 * 桌面没有系统返回键这回事，重画也不动历史格；S.route 里就记着当前卡的 id。
 */
window.matchMedia('(max-width: 900px)').addEventListener('change', () => {
  if (!tcPageOpen || S.route?.view !== 'taskCard' || !S.route?.id) return;
  document.body.classList.remove('tc-sheet-open');
  paintTaskCardPage(S.route.id).catch(() => { /* 画不回来就算了，下次进页自愈 */ });
});



export async function openTaskCardPage(taskId, opts = {}) {
  // 来源定死：恢复位置时从 route 里带回来（刷新也还记得），否则看当前的 S.boardAll
  taskCardFromAll = opts.fromAll ?? !!S.boardAll; // 必须在 S.boardAll = false 之前读
  /*
   * ⚠️ 这张卡**只从列表（看板）进整页**（2026-10-26 定）：从会话的卡票、从流程的某一步
   *    点开走的是弹窗（`openTaskCardDialog`）—— 那两种都是"人本来在别处，就手看一眼"。
   *    所以这里没有"从哪场会话来"这种来路了，回程只有看板 / 项目两条。
   */
  /*
   * 从流程那一步点进来的（2026-10-19）：记下"这条卡是哪条流程、哪个节点"。
   * 只为了在页头写一行来路 —— 人刚在流程页看着「写代码」这一步，点进来要还认得出是它。
   * 传 null 就是"不是从流程来的"（从看板点进来的），页头不写那行。
   * ⚠️ 路由里必须带上它：不带的话刷新一下页头那行就没了，看着像"进错页面"。
   */
  taskCardFromFlow = opts.fromFlow ?? null;
  setRoute('taskCard', { id: taskId, fromAll: taskCardFromAll, fromFlow: taskCardFromFlow });
  /*
   * 手机：这一页压一格历史 —— 系统返回键/手势 = 回上一级（与「新建任务」页同一条路，
   * popstate 里画回上一级，不再另外压格）。桌面不压：桌面没有系统返回键这回事，
   * 想回看板点面包屑/左栏。已有这格（刷新恢复）就复用，不重复压。
   */
  tcPageOpen = document.body.classList.contains('mb-narrow');
  if (tcPageOpen && !history.state?.tcCard) history.pushState({ tcCard: true }, '');
  const view = $('pluginView');
  view.classList.add('kb-page'); // 这一页要满屏（见 style.css 的 #pluginView.kb-page）
  S.view = 'plugin';
  showView('plugin'); // 看板点进来时它已经 shown；刷新恢复/直达时它还 hide 着 —— 这里统一打开
  S.plugin = null;               // 任务卡不是插件，别让插件那条路抢走位置
  S.projectList = false;
  S.boardAll = false;
  savePlace();
  await paintTaskCardPage(taskId);
}



/** 弹窗里那张卡接着的实时流（关弹窗时要掐掉 —— 见 openTaskCardDialog） */
export let tcDlgStream = null;



/** 关掉任务卡弹窗（同一时刻只该有一个；开新的之前先收掉旧的） */
export function closeTaskCardDialog() {
  const old = document.getElementById('tcDlg');
  old?.close?.();
  /*
   * close 事件是**排队异步**的：上面这行此刻只"请求关闭"，旧壳还挂在文档上。
   * 而紧接着 openTaskCardDialog 会建一个**同 id** 的新弹窗 —— paint 里 `$('tcDlgBody')`
   * 按 id 查到的是旧壳，内容画进一段等死的子树；等 close 事件跑了 remove()，
   * 新弹窗留一张白纸，`$('tcTitleText')` 一类按 id 的接线全部 null 炸
   * （2026-11-16 实测：开着卡 A 的弹窗直接开卡 B，B 是空的）。
   * 所以就地摘掉旧壳 —— close 事件稍后照常派发（监听在元素上，脱离文档也触发），
   * 里面的清场逻辑一条不少，只是 remove() 变成空操作。
   */
  old?.remove();
}



/**
 * 在**弹窗**里打开一张任务卡（2026-10-19）。
 *
 * 为什么不是整页跳转：人在流程时间轴上看着「写代码」这一步，点「任务」是想看/改这一步的
 * 细节 —— 整页换掉等于把他从那条流程里拽走，改完还得自己找回去（用户原话："操作体验不好"）。
 * 弹窗盖在时间轴上，关掉就还在刚才那一步，顺手把这一页重新拉一遍
 * （这一步刚建出来的卡要认上、经办人/会话跟着刷新）。
 *
 * 形态照定时任务那个两栏大弹窗（`.sch-dlg`）：定高、里面自己滚、右上角有全屏。
 * ⚠️ 不用 `<form>`：任务卡里那些按钮（关联 PR / 刷新 / 取消关联）没标 type，
 *    进 form 就成了提交按钮，一点就把弹窗关了（隐式提交这个坑在别处踩过一次）。
 */
export async function openTaskCardDialog(taskId, opts = {}) {
  closeTaskCardDialog(); // 只留一个
  const dlg = document.createElement('dialog');
  dlg.id = 'tcDlg';
  dlg.className = 'tc-dlg';
  dlg.setAttribute('data-max', ''); // 讨论区一长，占满屏舒服（wireDialogHead 认这个属性）
  /*
   * 弹窗头里**没有「删除」**（2026-10-26 用户截图要求删掉这颗）。
   * 理由是这颗按钮放错了地方：弹窗是"人在别处、就手看一眼、补一句话"的轻界面，
   * 删卡是不可逆动作，只留在整页详情页的页头 —— 那里才是专门处理这张卡的地方。
   */
  dlg.innerHTML = `
    <div class="tc-dlg-wrap">
      <b>任务卡</b>
      <div id="tcDlgBody"></div>
    </div>`;
  document.body.append(dlg);
  wireDialogHead(dlg.querySelector('.tc-dlg-wrap'));
  const head = dlg.querySelector('.dlg-head');
  // 标题带上节点名：不写的话，一张「测试2 · 写代码」摆在弹窗里，得自己回想是哪一步
  const titleEl = head?.querySelector('b');
  if (titleEl && opts.fromFlow?.nodeName) titleEl.textContent = `任务卡 · ${opts.fromFlow.nodeName}`;

  const cleanups = [];
  dlg.addEventListener('close', () => {
    for (const fn of cleanups) { try { fn(); } catch { /* 摘不掉也不影响 */ } }
    tcDlgStream?.close?.();
    tcDlgStream = null;
    dlg.remove();
    /*
     * 刷回流程时间轴（2026-10-19）。
     *
     * 为什么要刷、为什么"看起来没变化"是正常的：
     *   时间轴那一行显示的是 `workflow_tasks` 自己的状态（已阻塞 / 已完成…），
     *   而卡上那个「状态」是 `project_tasks` 的 —— **两份数据，同一个词的两种含义**
     *   （早先定过：流程那一套状态在 workflow_tasks，卡上不改它，两处各记各的）。
     *   所以改卡的状态不会让那一行变字；这里刷的是**别的**：这一步现在有没有卡
     *   （`projectTaskId` 是刚建出来的话要认上）、经办人、以及刚聊出来的会话。
     *   ⚠️ 别为了"看着有变化"去把卡状态反写进 workflow_tasks —— 那会让流程状态机
     *      跟着人改卡而乱走（卡上点「已完成」＝悄悄把流程那一步也办了）。
     *
     * 只在这条流程还开着的时候刷 —— 人已经切走就别抢他的页面。
     */
    const runId = opts.fromFlow?.runId;
    if (runId && S.view === 'flow' && S.flowRunId === runId) paintRun(runId).catch(() => {});
  });

  taskCardFromFlow = opts.fromFlow ?? null; // 删完卡之后 backTo 用得上
  dlg.showModal();
  await paintTaskCardPage(taskId, { dlg, cleanups });
  return dlg;
}



/**
 * 画一张任务卡。**画在哪**由 `opts.dlg` 决定（2026-10-19）：
 *   · 不传 —— 画进 `#pluginView`（整页，看板 / 项目点进来那条路）；
 *   · 传了 dialog —— 画进弹窗里（**流程的某一步**点进来那条路）。
 *
 * 为什么分两条路而不是统一成一种：从**列表**点进详情，换页是自然的（列表就在左栏，
 * 换页只是把主区占满）；从**流程时间轴**点「任务」是"看一眼这一步的细节"，
 * 整页换掉等于把他从那条流程里拽走 —— 那种该弹窗（见 openTaskCardDialog）。
 *
 * 两条路共用这一份内容与这一套接线（全部按 id 取元素，id 在同一时刻只存在于一处），
 * 差别只有：页头那行（弹窗用自己的头部）、「来自流程」那行（弹窗不写）、离开时去哪。
 */
export async function paintTaskCardPage(taskId, opts = {}) {
  const dlg = opts.dlg ?? null;
  const host = dlg ? $('tcDlgBody') : $('pluginView');
  // 领代次号（见 tcPaintEpoch 的说明）：这一笔之后，前面任何一次 paint 的迟到回调都成了"过期的"
  const myEpoch = ++tcPaintEpoch;
  const stale = () => myEpoch !== tcPaintEpoch;
  /*
   * 挂在 document 上的那两个"点别处收起"：
   *   · 整页走 `window.__pageCleanups`（换页时统一摘，见 setRoute）；
   *   · 弹窗没有换页这一说，走弹窗自己那一份 —— 关的时候摘。
   *     不分开的话，每开一次弹窗就往 document 上多叠一层监听。
   */
  const cleanups = opts.cleanups ?? (window.__pageCleanups ??= []);
  let task;
  try {
    task = (await api(`/api/projects/tasks/${encodeURIComponent(taskId)}`)).task;
  } catch (e) {
    if (stale()) return; // 等响应的这会儿人已经去别的卡了：别把"任务取不到"写进新卡的页面
    // 整页那条路还带页头（左栏点别的就走了）；弹窗里就一句话 + 右上角的 ×
    host.innerHTML = `${dlg ? '' : headRow(
      S.nav === 'tasks'
        ? breadcrumb([{ label: '任务', to: 'tasks' }, { label: '任务卡' }])
        : taskCardFromAll || !proj
          ? breadcrumb([{ label: '工作台', to: 'workbench' }, { label: '任务看板', to: 'board' }, { label: '任务卡' }])
          : breadcrumb([{ label: '项目', to: 'projects' }, { label: proj?.name ?? '项目', to: 'projects', arg: proj?.id }, { label: '任务卡' }])
    )}
      <div class="empty" style="padding:24px 4px">任务取不到：${esc(e.message)}</div>`;
    return;
  }
  if (stale()) return; // 任务在途中人换页了：这张卡一个字都别再画
  /*
   * **这张卡由流程执行**（2026-10-26）：卡已经绑上一条流程实例（flowRunId 有值），
   * 详情就是那条实例页 —— 卡的状态/执行人现在都从流程"当前那一步"派生（看板行也一样），
   * 再画一份改不动的旧卡页只会让人以为"这儿能改"，服务端那边也会直接 400 挡回来。
   * 往来同理：发起之后是跟流程当前步骤的经办人进行，卡页这套评论区在这张卡上是空的。
   * 所以先把它带到实例页，后面那套卡页一个字都不画。
   */
  if (task.flowRunId) {
    // 弹窗那条路只从流程时间轴进来，正常情况下不会有"由流程执行"的卡；真撞上先把弹窗收起，
    // 别让实例页被压在一个空弹窗底下（右上角 × 看着像没反应）。
    if (dlg) dlg.close('done');
    try {
      await openFlowRun(task.flowTemplateId ?? null, task.flowRunId);
    } catch (e) {
      // 实例页取不到（网络 / 服务端）也要说一声：不然人点开这张卡只会看到"什么也没发生"
      toast(`这张卡由流程执行，但流程实例没打开：${e.message}`, 'error');
    }
    return;
  }
  /*
   * 还没发起的流程卡（建卡时选了流程、但状态是「想法」→ 先挂着不发起）：
   * 执行人这一格归流程，人不能选；页面上要把"改成进行中就发起"说清楚，
   * 否则这张卡看起来跟普通手工卡一模一样，人不知道它其实绑着一条流程。
   */
  const flowOnly = !!task.flowTemplateId;
  // 模板名从已发布清单里找；找不到（模板后来被删/下架）就退回写 id，总比什么都不写强
  const flowName = flowOnly
    ? ((S.flowPublished ?? []).find((f) => f.id === task.flowTemplateId)?.name ?? task.flowTemplateId)
    : '';
  const proj = (S.projects ?? []).find((p) => p.id === task.projectId) ?? null;
  const isRepo = task.source === 'repo';
  // 流程派生的卡（sourceKey = flow:<runId>:<nodeId>:<visit>，2026-10-19）：身份由流程那一行代表，
  // 删了没意义——看板流程行照旧、下次点流程那步的「任务」还会再建一张。删除键不给它。
  const isFlowCard = !!task.sourceKey;
  const assignee = S.personas.find((p) => p.id === task.assigneePersonaId) ?? null;

  /*
   * 上一屏的讨论抽屉不能带进这一屏（2026-11-05）：下面是整块 innerHTML 重画，抽屉节点一起作废，
   * 但 body 上的 tc-sheet-open 是个全局状态 —— 留着它，遮罩其实已经没了、Esc/返回键的判断
   * 却还当抽屉开着，一次返回就无声吞掉一格。重画前先收干净，历史格也顺手退回卡页那一格。
   */
  if (document.body.classList.contains('tc-sheet-open')) {
    document.body.classList.remove('tc-sheet-open');
    if (history.state?.tcSheet) history.replaceState({ ...(history.state ?? {}), tcSheet: false }, '');
  }

  // 往来：派过活才有会话
  let conv = null;
  if (task.conversationId) {
    try { conv = await api(`/api/conversations/${encodeURIComponent(task.conversationId)}`); } catch { conv = null; }
  }
  if (stale()) return; // 会话在途中人换页了：往下整页 innerHTML 会把旧卡的内容盖到新卡上
  const runningRun = (conv?.runs ?? []).find((r) => r.status === 'running') ?? null;
  // 跑挂了的运行 id 集合：这些轮次的回话/占位行带「重跑一次」按钮（2026-10-30 用户："失败了可以再让它重新跑一次"）。
  // **只认最后一轮**（2026-11-20 用户："点击重跑之后，他已经重跑了，这个按钮还显示"）：
  // 重跑一旦起跑，旧失败轮的按钮就必须消失，否则人会以为没点上、反复点。
  const failedRunIdsOf = (runs) => {
    let latest = null;
    for (const r of runs ?? []) {
      if (!latest || String(r.startedAt ?? '') > String(latest.startedAt ?? '')) latest = r;
    }
    return latest?.status === 'failed' ? new Set([latest.id]) : new Set();
  };
  let failedRunIds = failedRunIdsOf(conv?.runs ?? []);
  /* 执行人显示名：派给**别的真人**的卡，名册里查不到（2026-11-21 独立操作平台，名册只
     下发自己）—— 兜底接服务端 detail 拼好的 assigneeUserName（昵称优先，手机号打码）。 */
  let whoName = conv?.conversation?.personaName ?? assignee?.name
    ?? task.assigneeUserName
    ?? (task.assigneeProjectId ? `团队协作 · ${(S.teams ?? []).find((g) => g.id === task.assigneeProjectId)?.title ?? '团队'}` : '执行人');

  /**
   * 评论区（2026-10-18）：**一条顶层评论 = 一个议题**，回复挂在它下面。
   *
   * 归属规则（为什么这么定）：
   *   · 我发的、没有 parentId → 新开一个议题；
   *   · 我发的、带 parentId → 挂回那个议题（这样"过几天回到第一个议题补一句"不会跑到最新那条下面）；
   *   · 他的回话 → 服务端按触发消息补了 parentId（见 runs.mjs；顶层评论的回复挂到评论本身），
   *     直接挂；老数据没这个字段时退化成"挂当前议题"，会话本身是时序的，紧跟着的就是它。
   */
  /* 评论时间只显示「月-日 时:分」（同年内够用）：先 `dtMin` 换本机时区再截，
     不能直接切 ISO 串 —— 消息的 createdAt 是 UTC（`nowIso()`），切出来会慢 8 小时。 */
  const cmtTime = (s) => {
    const t = dtMin(s);
    return t ? t.slice(5, 16) : '';
  };
  // 开工时那条派活说明（带着项目契约与任务正文）：不是人写的评论，收成一行可展开
  const isStartNote = (m) => m.role === 'user' && String(m.text ?? '').includes('【任务 · ');

  // 真人署名（2026-10-31 用户概念落地）：消息带 senderUserName 且**不是自己** → 返回名字。
  // 卡评论区谁留的言各归各；没署名（员工/回执）或就是自己 → null，一切照旧。
  // 「是不是自己」认 senderUserId（2026-11-21，isMineHuman）—— 名字比对在"署名由服务端
  // 拼好（昵称优先/打码）"之后会把自己的消息判成别人。显示名走 senderUserNick（服务端拼好）。
  const humanOf = (m) => {
    if (!(m.role === 'user' && m.senderUserName && !isMineHuman(m))) return null;
    return m.senderUserNick || m.senderUserName;
  };

  // 我自己的评论不再重复写名字 —— 头像上那个「我」就是名字，写两遍是噪声（他的回话仍然带名字）
  // 时间放回复下面（2026-10-29 用户："时间放回复下面"）；自己的评论头一行**整行不画** ——
  // 空着的 meta 行就是正文上面那条留白（用户实测指出）。
  // `replyTopicId`：议题里**最后一条**回复带「回复」按钮（2026-10-29 用户："最后一句加一个回复按钮"），
  // 点了挂回同一条议题 —— 输入框就地停靠在那条下面，接着聊。
  const cmtItem = (m, isNew = false, replyTopicId = null) => {
    const human = humanOf(m);
    const mine = m.role === 'user' && !human;
    const who = mine ? '我' : human ?? (m.run?.personaName || whoName);
    let main;
    if (m.pseudo === 'stop' || m.pseudo === 'fail') {
      // 没跑成的那几轮（见 timelineOf）：库里没有 assistant 消息 —— 不补这条，屏幕上就只剩
      // "我说了一句然后就没了"（2026-10-29 用户："意外终断或者被打断，整条消息都不显示了，这个不对"）
      const r = m.run ?? {};
      const began = Date.parse(String(r.startedAt ?? ''));
      const ended = Date.parse(String(r.endedAt ?? ''));
      const ran = Number.isFinite(began) && Number.isFinite(ended) && ended >= began ? ended - began : null;
      // 几秒就停的别写"跑了 00:00"—— 那不是信息，是噪音；上了 5 秒才值得说
      const dur = ran == null || ran < 5000 ? '' : ` · 跑了 ${fmtElapsed(ran)}`;
      main = m.pseudo === 'stop'
        ? '<div class="step stop">已停止生成' + esc(dur) + '（这一轮没有回话）</div>'
        : `<div class="step bad">没跑成：${esc(firstMeaningfulLine(r.error) || '运行失败（这次没留下原因）')}</div>`;
    } else {
      // 2026-11-10 用户口径：证据留后台（运行记录/事件流），界面不体现 —— 任务卡讨论区的「证据」入口已移除。
      main = `<div class="tc-cmt-text">${renderMarkdown(m.text)}${attsHtmlOf(m.atts)}</div>`;
    }
    // 「重跑一次」：失败轮的回话（或没落回话的失败占位）脚上带一颗 —— multica 同款（2026-10-30）
    const failedRid = m.pseudo === 'fail'
      ? (failedRunIds.has(m.run?.id) ? m.run.id : null)
      : (m.runId && failedRunIds.has(m.runId) ? m.runId : null);
    const rerunBtn = failedRid
      ? `<button type="button" class="tc-rerun" data-rerun="${esc(failedRid)}"
             title="让它带着同样的说明再跑一轮（续同一个会话，不用重发）">↻ 重跑一次</button>`
      : '';
    // data-mid：进度卡落点反查用 —— 拿消息 id 找它所在的议题（attach 的 host 解析链）
    return `<div class="tc-cmt${mine ? ' mine' : ''}${isNew ? ' is-new' : ''}" data-mid="${esc(m.id)}">
      ${mine ? smAvatar('我', 'me') : smAvatar(who, '', personaByName(who))}
      <div class="tc-cmt-main">
        ${mine ? '' : `<div class="tc-cmt-meta"><b>${esc(who)}</b></div>`}
        ${main}
        <div class="tc-topic-foot">
          <time class="tc-cmt-at">${esc(cmtTime(m.createdAt))}</time>
          ${replyTopicId ? `<button type="button" class="tc-reply" data-reply="${esc(replyTopicId)}">回复</button>` : ''}
          ${rerunBtn}
        </div>
      </div>
    </div>`;
  };

  /**
   * 议题分组：吃的是**时间线**（timelineOf 合成：消息 + 没跑成的那几轮运行）。
   * 意外中断 / 被打断的那几轮在库里**没有 assistant 消息**（服务端一个字没流出来就不落），
   * 只画消息的话屏幕上就是"我说了一句然后就没了" —— 把这些轮次补成一条安静的占位
   * （pseudo 消息），跟着时间排进它所在的议题（2026-10-29 用户："整条消息都不显示了，这个不对"）。
   */
  /**
   * 议题分组（2026-10-30 二定稿）：
   *   · 开工说明是**任务全局**的 —— 摘掉，不显示、不占分组；
   *   · 执行人第一条回话当主评论，他后续没带 parentId 的回话按时间挂进这条工作线程；
   *   · **我的评论**：点了「回复」发的（parentId 指向线程里某句话）→ 挂进那条议题；
   *     自己直接发的（无 parentId）→ **新议题、当主评论**（2026-10-30 用户："有的是新发的issue，就是主评论"）。
   * parentId 解析放宽到「议题里任何一条消息」—— 回复按钮带的是消息 id，不是议题头 id。
   */
  const topicsOf = (items) => {
    const topics = [];
    const byId = new Map();    // 议题头 id → 议题
    const inTopic = new Map(); // 线程里**任何**一条消息 id → 它所属的议题（parentId 解析用）
    const anchor = new Map();  // 被摘掉的开工说明 id → 它的回话所在的议题
    const skipped = new Set(); // 被摘掉的开工说明 id（回复它们 = 回到工作线程，见下）
    let cur = null;
    const put = (m, t) => { t.items.push(m); inTopic.set(m.id, t); };
    for (const it of items) {
      const m = it.kind === 'msg'
        ? it.m
        : {
            role: 'assistant',
            pseudo: it.kind,            // 'stop' | 'fail'
            run: it.r,
            id: 'run-' + it.r.id,
            createdAt: it.r.endedAt ?? it.r.startedAt,
            text: it.kind === 'stop' ? '已停止生成（这一轮没有回话）' : '没跑成',
          };
      if (isStartNote(m)) { skipped.add(m.id); continue; } // 全局上下文：不显示、不占分组
      // 明确挂载：回复按钮带的是消息 id，可能是议题头、线程中间某句话，
      // 也可能是**被摘掉的开工说明**（服务端把回复拍平到开工说明名下 —— 它才是底层会话的顶层；
      // 点嘉辉某句回话的「回复」，服务端存的是 hit.parentId = 开工说明 id）。锚点表负责把这层还原。
      const host = m.parentId ? (byId.get(m.parentId) ?? inTopic.get(m.parentId) ?? anchor.get(m.parentId)) : null;
      if (host) {
        cur = host;
        put(m, host);
      } else if (m.role === 'user') {
        // 我直接发的 = 新议题、当主评论
        cur = { id: m.id, head: m, items: [] };
        topics.push(cur);
        byId.set(m.id, cur);
        inTopic.set(m.id, cur);
      } else if (cur) {
        // 他没带 parentId 的回话（含中断占位）＝ 干活还在继续，挂进当前工作线程
        put(m, cur);
      } else {
        // 开头就是他的回话（开工说明被摘掉后通常就是这种）：当主评论
        cur = { id: m.id, head: m, items: [] };
        topics.push(cur);
        byId.set(m.id, cur);
        inTopic.set(m.id, cur);
      }
      // 他的回话挂在被摘掉的开工说明下 → 把那条开工说明记到这个议题名下：
      // 之后"回复开工说明"的消息（服务端拍平的产物）都回这条工作线程
      if (cur && m.parentId && skipped.has(m.parentId) && !anchor.has(m.parentId)) {
        anchor.set(m.parentId, cur);
      }
    }
    return topics;
  };

  // 折叠状态（2026-10-24 重做可见性）：折叠为了整齐，但不能把他的回话藏起来。
  //   · openTopics / collapsedTopics —— 用户手动展开/收起过的议题 id，重画（refreshThread
  //     整块重建 innerHTML）后要还原；手动操作优先于一切自动行为；
  //   · seenReplies —— 画过一遍的回复 id。重画时不在里面的就是**这轮新到的**：
  //     所在议题自动展开、回复本身高亮（Reddit 新评论那套）。首屏全部记"见过"，不乱弹。
  const openTopics = new Set();
  const collapsedTopics = new Set();
  const seenReplies = new Set();

  /**
   * 收工状态条（2026-10-30 用户："用户感知不到活什么时候干完"）：
   * 讨论区顶上一条横幅，一眼回答"他到底干完没有"——
   *   · 待验收  → 绿：干完了，等你验收；
   *   · 失败    → 红：这轮没跑成，消息脚上有重跑钮；
   *   · 已阻塞  → 黄：他停在这等你拿主意；
   *   · 进行中但没在跑的轮次 → 灰：两轮之间/排队（这种"看着停了其实没完"最容易误会）。
   * 他正在跑时不画 —— 那时候进度卡本身就是信号。
   */
  const stateBanner = (d) => {
    const st = task.status;
    const runs = d?.runs ?? [];
    const live = runs.some((r) => r.status === 'running');
    if (live) return '';
    const last = runs.filter((r) => r.endedAt).sort((a, b) => String(b.endedAt).localeCompare(String(a.endedAt)))[0];
    const when = last?.endedAt ? `（${esc(cmtTime(last.endedAt))} 收工）` : '';
    if (st === 'review')
      return `<div class="tc-statebar ok"><b>活干完了</b> —— 等验收人验收${when}。上面他最后一句话就是结论。</div>`;
    if (st === 'failed')
      return `<div class="tc-statebar bad"><b>这轮没跑成</b> —— 没干完。他消息脚上有「↻ 重跑一次」，点一下接着来。</div>`;
    if (st === 'blocked')
      return `<div class="tc-statebar warn"><b>他停在这等你拿主意</b> —— 卡点就是上面最后一条，回他一句或改状态。</div>`;
    if (st === 'doing')
      return `<div class="tc-statebar idle"><b>还没干完</b> —— 他在这两轮之间（上一轮刚收尾，下一轮还没起）。说句话或等他自己继续${when}。</div>`;
    return '';
  };

  const threadsHtml = (d) => {
    const msgs = d?.messages ?? [];
    if (!msgs.length) {
      return `<div class="nc-empty">还没有评论。</div>`;
    }
    const banner = stateBanner(d);
    // 时间线 = 消息 + 没跑成的那几轮运行（中断/停止的占位也按时间排进去，见 topicsOf）
    failedRunIds = failedRunIdsOf(d?.runs ?? []);
    const topics = topicsOf(timelineOf(msgs, d?.runs ?? []));
    // 首屏先把库里已有的都记"见过"：高亮只给**这一页打开之后**新到的回话，
    // 不然每次进卡满屏蓝，跟没折一样。
    if (seenReplies.size === 0) {
      for (const t of topics) for (const m of t.items) seenReplies.add(m.id);
    }
    const html = topics
      .map((t) => {
        // 开工说明在 topicsOf 里就被摘掉了（任务全局上下文，不进讨论区），这里的 head 一定是真评论
        const head = t.head
          ? `<div class="tc-topic-title">${renderMarkdown(t.head.text)}${attsHtmlOf(t.head.atts)}</div>`
          : '';
        // 「只留言」的便签给一枚小标记：不然它和普通评论长得一模一样，看不出这条没叫醒他
        const noteTag = t.head?.note
          ? '<span class="tc-tag" title="便签：只给你看，没叫醒他">便签</span>'
          : '';
        // 时间放回复下面（2026-10-29 用户："时间放回复下面"）；上面不留空行 ——
        // 自己的评论头一行什么都不写，名字/时间/回复全收进正文底下那一行（他的回话头一行仍是名字）。
        // 别的真人开的话题同理：头一行写他，别让他的话顶着"我"的名字（2026-10-31）。
        const headHuman = t.head ? humanOf(t.head) : null;
        const meta = t.head && t.head.role !== 'user'
          ? `<div class="tc-topic-meta"><b>${esc(whoName)}</b>${noteTag}</div>`
          : headHuman
            ? `<div class="tc-topic-meta"><b>${esc(headHuman)}</b>${noteTag}</div>`
            : '';
        // 议题头也会是「失败那一轮的回话」：讨论区只有一条回话时它直接当主评论，
        // 而重跑钮原来只画在回复脚上（cmtItem）—— 于是横幅说"消息脚上有重跑"，
        // 人却哪儿都找不到（2026-11-20 用户实报："哪有重跑按钮"）。主评论这里补同一颗。
        const headRid = t.head
          ? (t.head.pseudo === 'fail'
              ? (failedRunIds.has(t.head.run?.id) ? t.head.run.id : null)
              : (t.head.runId && failedRunIds.has(t.head.runId) ? t.head.runId : null))
          : null;
        const headRerun = headRid
          ? `<button type="button" class="tc-rerun" data-rerun="${esc(headRid)}"
               title="让它带着同样的说明再跑一轮（续同一个会话，不用重发）">↻ 重跑一次</button>`
          : '';
        const foot = t.head
          ? `<div class="tc-topic-foot">
               ${/* 自己的评论没有作者行（名字/时间都在落款），便签标记就落到落款这一行 ——
                   否则"便签"和普通评论在界面上完全分不出来（2026-11-05 手机自测发现） */ ''}
               ${meta ? '' : noteTag}
               <time class="tc-cmt-at">${esc(cmtTime(t.head.createdAt))}</time>
               <button type="button" class="tc-reply" data-reply="${esc(t.head.id)}">回复</button>
               ${headRerun}
             </div>`
          : '';
        // 折叠照旧（全铺开确实杂），但他的回话不再被藏住：
        //   1. 折叠条露最新一条回复的作者+摘要，收着也能扫到他说了什么；
        //   2. 这轮新到的回复让议题自动展开、回复本身高亮 ——
        //      除非用户手动收起过这条（collapsedTopics），手动操作优先。
        // 折叠照旧（全铺开确实杂），但他的回话不再被藏住：这轮新到的回复让议题
        // 自动展开、回复本身高亮 —— 除非用户手动收起过这条（collapsedTopics），
        // 手动操作优先。折叠条本身照主流评论区（2026-11-06 用户发截图拍板）：只报条数。
        const hasNew = t.items.some((m) => !seenReplies.has(m.id));
        const isOpen = openTopics.has(t.id) || (hasNew && !collapsedTopics.has(t.id));
        let replies = `<div class="tc-replies" data-replies="${esc(t.id)}"></div>`;
        if (t.items.length) {
          const items = t.items.map((m, i) =>
            cmtItem(m, !seenReplies.has(m.id), i === t.items.length - 1 ? t.id : null),
          ).join('');
          // 折叠条两态文案照主流评论区（2026-11-06 用户发截图拍板）：左一条短灰线，
          // 折叠「展开N条回复 ⌄」/ 展开「收起N条回复 ⌃」—— 不再露最新回复预览
          // （2026-10-24 那版"作者：摘要"撤了；藏话的问题仍由 hasNew 自动展开兜着）。
          replies = `<details class="tc-replies" data-replies="${esc(t.id)}"${isOpen ? ' open' : ''}>
               <summary class="tc-replies-toggle">
                 <span class="tc-replies-fold">展开${t.items.length}条回复</span>
                 <span class="tc-replies-unfold">收起${t.items.length}条回复</span>
                 <svg class="tc-replies-caret" viewBox="0 0 12 12" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 4.5 6 8l3.5-3.5"/></svg>
               </summary>
               <div class="tc-replies-body">${items}</div>
             </details>`;
        }
        // 作者行在**正文上面**（跟普通评论一致）：头像旁边第一行是"我"，再往下才是内容 ——
        // 反过来会让人以为下面又开了一条评论（2026-10-18 用户指出）。时间/回复在正文底下的落款行。
        return `<article class="tc-topic" data-topic="${esc(t.id)}">
          ${t.head ? (t.head.role === 'user'
            ? (headHuman ? smAvatar(headHuman, '', personaByName(headHuman)) : smAvatar('我', 'me'))
            : smAvatar(whoName, '', personaByName(whoName))) : ''}
          <div class="tc-topic-body">
            ${meta}${head}
            ${foot}
            ${replies}
          </div>
        </article>`;
      })
      .join('');
    // 画完统一记"见过"：下次重画时不在 seenReplies 里的才是新到的
    for (const t of topics) for (const m of t.items) seenReplies.add(m.id);
    return banner + html;
  };

  /**
   * 「重跑一次」（2026-10-30 用户："失败了可以再让它重新跑一次，像 multica 那样"）：
   * 失败/阻塞的卡重新派活 —— 走「开始工作」同一条链路（startProjectTask），
   * 开工说明会对着**同一个会话**再发一次，他接着上次的上下文继续干，不用重发现场。
   * 跑着的卡不许重（startProjectTask 自己也会拦，这里先拦是为了给句人话）。
   * ⚠️ 它的点击委托**不能在这里挂** —— 下面 host.innerHTML 才整页重建（#tcThreads 是新的），
   *    提前挂 = 挂在旧节点/null 上，点击永远哑火（2026-10-30 实测：点了没反应）。委托在后面 wireReplyButtons 旁。
   */
  const rerunTask = async (topicId = null) => {
    if (liveRunId) { toast('他正在跑，等这轮结束再说。', 'error'); return; }
    // ⚠️ 必须 PATCH：startNow（保存并开始工作）长在 PATCH 分支里，PUT /tasks/:id 没人接 ——
    // 上一版写成 PUT，点了重跑就是一发哑弹（2026-10-30 用户："点击重跑没有反应"）
    const res = await api(`/api/projects/tasks/${encodeURIComponent(taskId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ startNow: true }),
    });
    if (stale()) return; // 等回包的这会儿人换卡了：进度卡/页头别再往新卡上写
    if (res?.task) { task = res.task; refreshHeader(); }
    // 已经交出去了：旧失败轮的按钮立刻收掉，不等下一次整块重画
    // （2026-11-20 用户："点击重跑之后，他已经重跑了，这个按钮还显示"）
    for (const b of $('tcThreads')?.querySelectorAll('[data-rerun]') ?? []) b.remove();
    /*
     * 顶上那条收工横幅也得跟着收（2026-11-20 用户："点击重跑之后，这个是不是应该不显示了"）。
     *
     * 它是照**上一轮**的结果写的话（「这轮没跑成 —— 没干完…」），而新一轮已经起来了，
     * 留着就是当着他的面说反话。不用重新算：stateBanner 里本来就写着"他正在跑时不画"，
     * 整块重画时这条自然消失 —— 这里只是提前把同一个结论落到 DOM 上。
     * 没拿到 runId（在排队 → 走下面的 refreshThread）也无所谓：重画会把对的横幅补回来。
     */
    $('tcThreads')?.querySelector('.tc-statebar')?.remove();
    toast(`已重新交给 ${whoName}`);
    // 进度卡落在**点重跑的那条议题**里（不是"最后一个议题"—— 中间插了新评论就会挂错位置）
    if (res?.task?.runId) attach(res.task.runId, topicId); // 直接接上新一轮的实时进度
    else refreshThread(); // 没拿到 runId（比如在排队）就整块重画，跑起来后进度卡会自己出现
  };

  /**
   * 页面形态参照同类产品的任务详情（2026-10-18 用户要求"简洁一些"）：
   *   · 主区从上到下就是这件事本身：大标题 → 描述 → 讨论，别的一概不摆；
   *   · 属性全收进右栏三段：属性（状态/执行人/项目/来源）、Pull Request、详情（创建/更新时间）；
   *   · 页头只有「任务卡 + 删除」（原来的三级面包屑 `工作台 › 任务看板 › 任务卡`
   *     统一去掉返回后一并撤了；回看板靠左栏点那一行 —— 左栏本来就是看板那一列）。
   */
  /*
   * 页头：**从流程进来的，标题下面补一行来路**（2026-10-19）。
   * 人刚才在流程时间轴上看着「写代码」这一步，点进来要还认得出是它 ——
   * 不然一张「测试2-不指定 · 写代码」的卡摆在眼前，得自己回想"这是哪条流程第几步"。
   * 那行**可以点**：直接回那条流程（跟删完卡之后回的是同一个地方）。
   * 从看板进来的没有这一行 —— 来源本来就在左栏上写着，再写一遍是噪音。
   */
  /*
   * 弹窗里**不写**那行来路：流程时间轴就在弹窗背后露着，弹窗自己的标题也已经写了
   * 「任务卡 · 节点名」——再把"你从哪来"写一遍是噪音。整页那条路照旧要写（那边没有上下文）。
   */
  const fromFlowBar = !dlg && taskCardFromFlow?.runId
    ? `<button type="button" class="tc-from" id="tcFromFlow"
         title="回到这条流程的时间轴">
         <span class="tc-from-k">来自流程</span>
         <b>${esc(taskCardFromFlow.runTitle ?? '')}</b>
         ${taskCardFromFlow.nodeName ? `<span class="tc-from-sep">›</span> <span>${esc(taskCardFromFlow.nodeName)}</span>` : ''}
       </button>`
    : '';
  /* 页头右侧那颗「删除」：流程派生的卡不摆（身份由流程行代表，删了没意义 —— 2026-10-23 用户拍板）。
     ⚠️ 先算成常量再插值：这里是**外层模板里再嵌一层模板**，直接写 `${isFlowCard ? '' : '…'}`
        会被外层先吃掉，整段 `headRow(...)` 的调用就被切断了（多行再嵌引号尤其容易踩）。 */
  const delBtn = isFlowCard ? '' : '<button class="tc-del" id="tcDel" title="删掉这张卡（＝忽略它）">删除</button>';
  /* PR 状态词（手机行 / 桌面右栏两处用） */
  const prStateText = (state) => (state === 'merged' ? '已合并' : state === 'closed' ? '已关闭' : state === 'open' ? '开着' : '状态未知');
  /*
   * PR 上**自动检查**的结论（2026-11-21）。
   * 为什么要摆出来：以前卡上只说"PR 开着/合了"，人看不出门禁绿没绿 —— 而"CI 全绿"正是
   * 平台据以把「已阻塞」的卡推回「待验收」的硬证据（见 delivery-evidence.mjs）。
   * 证据是平台下的判断，界面就得把依据摊在同一行，别让人再去 GitHub 翻一遍。
   * 取不到（没查过/查不到）返回空串 —— 这一行宁可不显示，也不许显示"未知"来冒充结论。
   */
  const prCiText = (state) => (state === 'success' ? 'CI 全绿' : state === 'failure' ? 'CI 红' : state === 'pending' ? 'CI 还在跑' : state === 'none' ? '没配检查' : '');
  const prCiTitle = (task) =>
    task.prCiState === 'failure'
      ? `自动检查没通过：${task.prCiFailed || '（详情去 GitHub 看）'}`
      : task.prCiState === 'success'
        ? '自动检查全过'
        : '';
  /*
   * **手机整页形态**（2026-11-05 任务卡手机版）：窄屏不再是"桌面页压小"——
   * 原来标题、描述、讨论、右栏属性表按桌面 grid 压成一列，属性表沉在讨论区底下，
   * 要滚到底才看得到执行人，页头还是三级面包屑。手机版按看板 v2 / 员工详情的同一套语汇：
   *   · 导航栏三槽（‹ / 任务卡）—— 面包屑撤掉，返回键/手势回上一级（见 openTaskCardPage）；
   *   · 状态做成标题上方的一颗**色点胶囊**（点它改状态 → 全屏选择页）；
   *   · 属性收成一张 inset grouped 卡：执行人（点开选择页）/ 项目 / 来源 / PR / 删除；
   *   · 创建/更新时间收成卡下一行脚注；
   *   · **没有 PR 的关联/建 PR**（主理人 2026-11-05 口径：手机端不建 PR，
   *     真要在手机上开 PR 就在对话里说一声让员工办）—— 已关联的只留一行可点进 GitHub。
   * 弹窗那条路（流程步骤 / 会话卡票）不算手机整页：弹窗有自己的头，结构不动。
   */
  const mbTC = !dlg && document.body.classList.contains('mb-narrow');
  const stKey = task.status ?? 'other';
  // 团队协作（2026-11-09）：群**单独一行**，不再混进「执行人」（2026-11-09 用户：「群聊混在指派人里」）
  const groupAssignee = task.assigneeProjectId ? (S.teams ?? []).find((g) => g.id === task.assigneeProjectId) : null;
  /* 执行人回显（2026-11-21 独立操作平台）：名册只下发自己，派给**别的真人**的卡在前端
     查不到名字 —— 服务端在 detail 里补好了 assigneeUserName（昵称优先，手机号打码），
     这里兜底接住。 */
  const whoLabel = flowOnly
    ? '（由流程执行）'
    : assignee?.name
      ?? userLabel((S.users ?? []).find((u) => u.id === task.assigneeUserId))
      ?? task.assigneeUserName
      ?? '未分配';
  const groupLabel = groupAssignee ? `团队协作 · ${groupAssignee.title}` : '未选择';
  // 执行方式 / 执行对象两格（2026-11-09 用户定名）：方式 = 派给人 | 团队协作；对象跟着方式换清单
  const howLabel = groupAssignee ? '团队协作' : '派给人';
  const targetLabel = groupAssignee ? groupLabel : whoLabel;

  /*
   * 讨论条数（2026-11-05）：导航栏那颗气泡上的角标、抽屉标题上的数字。
   * 数的是**议题**（顶层评论）不是消息 —— 一条议题下面挂十句回复，人看到的还是"一件事"。
   * 开工说明在 topicsOf 里就被摘掉了，跟讨论区里画出来的一致。
   */
  const cmtCount = topicsOf(timelineOf(conv?.messages ?? [], conv?.runs ?? [])).length;
  const cmtN = cmtCount > 99 ? '99+' : String(cmtCount);

  /* 讨论流本体：整页（桌面）/ 抽屉（手机）两处共用同一份内容，谁在 DOM 里谁就是 #tcThreads */
  const threadsInner = threadsHtml(conv);

  /*
   * 输入条（附件 / 档位 / 发送 / 停靠横幅）。位置只有两种：
   *   · 桌面 —— 摆在 .tc-main 末尾（点「回复」时整条搬进那条议题下面，见 dockComposer）；
   *   · 手机 —— 常驻讨论抽屉底部（抽屉不开时它也就不在屏幕上）。
   */
  const composerBlock = `
        <div class="tc-composer" id="tcComposer">
          <!-- 回复横幅：输入框停靠到某条议题下面时亮出来，一句话说清"在回哪条"，✕ 取消（2026-10-24 重做） -->
          <div class="tc-reply-banner" id="tcReplyBanner" hidden>
            <span class="tc-reply-banner-text" id="tcReplyBannerText"></span>
            <button type="button" class="tc-reply-undock" id="tcReplyUndock" title="取消回复，回到新议题">✕</button>
          </div>
          <div class="tc-input-box">
            <textarea id="tcInput" rows="3" placeholder="留下评论…（回车发送，Shift+回车换行）"></textarea>
            <div class="att-strip is-hidden" id="tcAttStrip"></div>
            <div class="tc-sendbar"><!-- 工具栏走文档流（2026-10-23）：原来绝对定位浮在 textarea 上，文字一滚动就从按钮后面穿过去 -->
              <button type="button" class="att-add" id="tcAttach" title="上传文件（也可直接粘贴图片）">＋</button>
              <input type="file" id="tcFilePick" multiple hidden />
              <!-- 档位（便签/讨论/执行）已按 2026-12-04 用户要求整体去掉：一条评论只有一种
                   处理方式 —— 叫醒执行人干活。原来那个「讨论」下拉给的是 plan 只读档，
                   在无人审批下命令必然被拒（员工要绕三四轮才发现），留着只会制造故障。 -->
              <!-- 权限（2026-12-04 用户："加上权限控制，就像聊天输入框里的一样"）：与对话页同一口径 ——
                   会话级覆盖，选「跟随员工默认」= 收回；清单按**执行人运行时**那边给的方言。
                   只有能派活的卡才填得进东西（见 buildTcPerm）。 -->
              <span id="tcPermMount"></span>
              <!-- 模型（2026-12-04 用户："像是聊天输入框里那样，可以选模型"）：跟对话页那颗同一个口径 ——
                   会话级覆盖，选「跟随默认」= 收回。只有能派活的卡才填得进东西（见 buildTcModel）。 -->
              <span id="tcModelMount"></span>
              <!-- 两个按钮 = 两个动作，不是两个模式（2026-12-04 用户指着宝螺的「沟通/执行」：
                   "这个沟通、执行按钮模式挺好，可以放到任务卡输入框里来"）。
                   抄的是宝螺那条口径：**沟通是默认**（只聊，不动手）、**执行只针对这一条消息**；
                   按完不留状态，所以不存在"我以为在聊、其实一按就开跑"这种事。
                   语义落到服务端：沟通 = mode:'discuss'（派活但强制 plan 只读，左边那个权限档管不到它）、
                   执行 = mode:'execute'（按左边选的权限档跑）。跑着时只剩一颗「停止生成」。 -->
              <span class="tc-mode-btns" id="tcModeBtns">
                <button class="primary tc-mode-btn chat" id="tcSendChat" type="button"
                        title="沟通：就这么聊，不动手（只读档，他能看能答，但改不了文件、跑不了命令）｜回车也是这一下">沟通</button>
                <button class="tc-mode-btn run" id="tcSendRun" type="button"
                        title="执行：让他动手 —— 按左边那个权限档跑">执行</button>
              </span>
            </div>
          </div>
          <div class="tc-composer-foot">
            <!-- 「停止生成」并进发送键了（跑着时发送键原地变身）—— 单摆那颗撤掉（2026-10-29） -->
            <div class="counter left" id="tcHint2"></div>
          </div>
        </div>`;

  host.innerHTML = `
    ${
      mbTC
        ? `<div class="detail-head tc-m-head">
             <button type="button" class="kb-l-navbtn back" data-tc-back aria-label="返回上一级">${KB_ICON_BACK}</button>
             <h1 class="kb-l-navtitle">任务卡</h1>
             <!-- 讨论入口（2026-11-06 定稿）：只留导航栏右上角这颗💬气泡，角标 = 议题数，
                  0 条时不摆。卡页底部那条常驻评论条（.tc-m-cmtbar）是过渡产物，已删。 -->
             <button type="button" class="kb-l-navbtn cmt" id="tcCmtBtn"
                     aria-label="讨论${cmtCount ? `（${cmtCount} 条）` : ''}">${KB_ICON_CHAT}<span class="tc-cmt-n" id="tcCmtN"${cmtCount ? '' : ' hidden'}>${cmtN}</span></button>
           </div>`
        : dlg
          ? ''
          : headRow(
              // 三段来源：rail「任务」/ 工作台磁贴 / 项目看板（2026-12-05 任务升成一级栏后，
              // rail「任务」进来看板本身就是一级页，面包屑只需两段；工作台磁贴进来看板是
              // 工作台子页，要三段）
              S.nav === 'tasks'
                ? breadcrumb([{ label: '任务', to: 'tasks' }, { label: '任务卡' }])
                : taskCardFromAll || !proj
                  ? breadcrumb([{ label: '工作台', to: 'workbench' }, { label: '任务看板', to: 'board' }, { label: '任务卡' }])
                  : breadcrumb([
                      // 2026-12-05：项目升成一级栏，第一段不再是「工作台」
                      { label: '项目', to: 'projects' },
                      { label: proj.name, to: 'projects', arg: proj.id },
                      { label: '任务卡' },
                    ]),
              delBtn,
            )
    }
    <div class="detail-body tc-page${dlg ? ' in-dlg' : ''}${mbTC ? ' tc-m' : ''}">
      <div class="tc-main">
        <div class="tc-main-scroll"${mbTC ? ' id="tcScroll"' : ''}>
          ${
            mbTC
              ? `<div class="tc-m-hero">
                   ${fromFlowBar}
                   <button type="button" class="tc-m-st" id="tcStatusChip" style="--st-c:var(--st-${esc(stKey)})" title="改状态">
                     <i aria-hidden="true"></i><span id="tcStatusText">${esc(statusText(task.status))}</span>
                   </button>
                   <!-- 手机标题/描述只读：手机任务卡页是**审批视图**（2026-11-07 device 身份
                        退场后这已是产品口径，不再是服务端闸）。要改内容去桌面，或在对话里让员工改。 -->
                   <h1 class="tc-title" id="tcTitleText">${esc(task.title)}</h1>
                   ${flowOnly
                     ? `<div class="tc-m-flownote">由流程「${esc(flowName)}」执行 —— 把状态改成「进行中」就发起；发起后往来在流程实例里看。</div>`
                     : ''}
                   <div class="tc-desc${task.description ? '' : ' empty'}" id="tcDescView">${task.description ? renderMarkdown(task.description) : '<span class="dim">添加描述…</span>'}</div>
                 </div>
                 <div class="tc-m-card">
                   ${
                     /* 执行人行（2026-11-08 用户：「要能选人」）：普通卡点开**全屏选择页**选人
                        （与状态胶囊同一套 mbOpenPicker），选中立刻落库 —— 「待办」+人 = 自动开工。
                        还没发起的流程卡保持只读：执行人由流程当前节点决定，服务端也拒绝改派。 */
                     flowOnly
                       ? `<div class="tc-m-row"><span class="tc-m-k">执行方式</span><span class="tc-m-v is-dim">${esc(whoLabel)}</span></div>`
                       : `<button type="button" class="tc-m-row" id="tcHowRow" aria-label="改执行方式，当前${esc(howLabel)}">
                            <span class="tc-m-k">执行方式</span><span class="tc-m-v" id="tcHowText">${esc(howLabel)}</span><i class="tc-m-chev" aria-hidden="true"></i>
                          </button>
                          <!-- 执行对象跟着执行方式换清单（2026-11-09）：派给人 → 人，团队协作 → 群 -->
                          <button type="button" class="tc-m-row" id="tcTargetRow" aria-label="改执行对象，当前${esc(targetLabel)}">
                            <span class="tc-m-k">执行对象</span><span class="tc-m-v" id="tcTargetText">${esc(targetLabel)}</span><i class="tc-m-chev" aria-hidden="true"></i>
                          </button>`
                   }
                   <div class="tc-m-row"><span class="tc-m-k">项目</span><span class="tc-m-v">${esc(proj?.name ?? '（项目已不在）')}</span></div>
                   <div class="tc-m-row"><span class="tc-m-k">来源</span><span class="tc-m-v">${isFlowCard ? '流程' : isRepo ? '仓库值班' : '手动建卡'}</span></div>
                   ${
                     /* 手机只留「已关联的 PR」一行可点进 GitHub：关联/建 PR/合并都不上手机
                        —— 主理人 2026-11-05 口径：手机端不建 PR，要开就在对话里让员工办。 */
                     task.prRepo && task.prNumber
                       ? `<a class="tc-m-row" href="https://github.com/${esc(task.prRepo)}/pull/${task.prNumber}" target="_blank" rel="noreferrer">
                            <span class="tc-m-k">Pull Request</span>
                            <span class="tc-m-v">#${task.prNumber} · ${esc(prStateText(task.prState))}${prCiText(task.prCiState) ? ` · ${esc(prCiText(task.prCiState))}` : ''}</span><i class="tc-m-chev" aria-hidden="true"></i>
                          </a>`
                       : ''
                   }
                   ${
                     /* 删除行不摆：card.delete 没给 device 放行（route-policy），点了只会吃 403。
                        手机上废弃一张卡 = 在对话里说一声，或在桌面看板删。 */
                     ''
                   }
                 </div>
                 <p class="tc-m-foot">创建 ${esc(dtMin(task.createdAt) || '—')} · 更新 <span id="tcAt">${esc(dtMin(task.updatedAt) || '—')}</span></p>`
              : `<div class="tc-headblock">
                   ${fromFlowBar}
                   <h1 class="tc-title" id="tcTitleText" contenteditable="plaintext-only" spellcheck="false">${esc(task.title)}</h1>
                   ${flowOnly
                     ? `<div style="display:flex;align-items:center;gap:12px;margin:-6px 0 12px">
                          <span class="dim" style="font-size:12.5px">由流程「${esc(flowName)}」执行 —— 发起后往来在流程实例里看。</span>
                          <!-- 发起台（2026-11-08 用户选了「发起台形态」）：还没发起的流程卡点开就这一件事 ——
                               发起。等价于把状态改成「进行中」（看板拖过去也一样），走同一条保存管道。 -->
                          <button type="button" class="primary" id="tcFlowStart" style="flex-shrink:0">发起流程</button>
                        </div>`
                     : ''}
                   <div class="tc-desc${task.description ? '' : ' empty'}" id="tcDescView">${task.description ? renderMarkdown(task.description) : '<span class="dim">添加描述…</span>'}</div>
                 </div>`
          }

          ${
            /* 手机不摆讨论（2026-11-05）：它整体收进下面那张抽屉 —— 卡页只留"这件事本身" */
            /* 发起前的流程卡不摆讨论（2026-11-08「发起台形态」）：还没有经办人，讨论没对象；
               发起后卡页会带去实例页，往来都在那儿。 */
            (mbTC || flowOnly)
              ? ''
              : `<section class="group tc-comments">
            <div class="group-title">讨论</div>
            <div class="tc-threads" id="tcThreads">${threadsInner}</div>
          </section>`
          }
        </div>

        ${(mbTC || flowOnly) ? '' : composerBlock}
        <!-- 输入框停靠到议题下面期间，底部这颗幽灵按钮就是"开新话题"的回路（2026-10-24） -->
        ${(mbTC || flowOnly) ? '' : `
        <button type="button" class="tc-new-topic" id="tcNewTopic" hidden
                title="不回复谁，开一条新议题（输入框回到底部）">＋ 新议题</button>`}
      </div>

      ${
        mbTC
          ? `<aside class="tc-side tc-m-side" aria-hidden="true">
               <!-- 手机：两个 combo 只当"值与联动"的仓库（上面 .tc-m-card 的行才是界面），
                    整个 aside 不显示。删了它 createCombo 就没地方挂了。 -->
               <div id="tcStatusMount"></div>
               <div id="tcWhoMount"></div>
               <div id="tcGroupMount"></div>
             </aside>`
          : `<aside class="tc-side">
        <h3>属性</h3>
        <div class="tc-prop"><span class="tc-prop-k">状态</span><div id="tcStatusMount"></div></div>
        <!-- 执行方式 / 执行对象两格（2026-11-09 用户定名）：方式选"派给人 | 团队协作"，
             对象跟着方式换清单（人 / 群）。还没发起的流程卡不上控件（2026-11-08）——
             执行人由流程当前节点决定，服务端也拒绝改派。 -->
        ${flowOnly
          ? '<div class="tc-prop"><span class="tc-prop-k">执行方式</span><span class="tc-prop-v">由流程执行<span class="dim"> · 发起后由流程当前节点决定</span></span></div>'
          : `<div class="tc-prop"><span class="tc-prop-k">执行方式</span><div id="tcHowMount"></div></div>
        <div class="tc-prop"><span class="tc-prop-k">执行对象</span><div id="tcWhoMount"></div><div id="tcGroupMount"></div></div>`}
        ${flowOnly
          ? `<div class="tc-prop"><span class="tc-prop-k">流程</span><span class="tc-prop-v">${esc(flowName)} <span class="dim">· 还没发起</span></span></div>`
          : ''}
        <div class="tc-prop"><span class="tc-prop-k">项目</span><span class="tc-prop-v">${esc(proj?.name ?? '（项目已不在）')}</span></div>
        <!-- 「总公司」那一支 2026-11-07 随协作子系统整体退场时删了变量、漏了这一处引用 ——
             整页渲染在 isCollab is not defined 上抛错，表现是「看板卡片点了没反应」（2026-11-08 修）。 -->
        <div class="tc-prop"><span class="tc-prop-k">来源</span><span class="tc-prop-v">${isFlowCard ? '流程' : isRepo ? '仓库值班' : '手动建卡'}</span></div>

        ${flowOnly ? '' : `
        <!-- PR 区入口收进标题右边两颗图标（2026-11-16 用户："一个新建一个关联，点开弹窗，界面更简洁"）：
             常驻两颗（已关联也能换链 / 再建），按钮不再摊在右栏里。 -->
        <div class="tc-pr-head">
          <h3>Pull Request</h3>
          <span class="tc-pr-acts">
            <button type="button" class="tc-pr-ic" id="tcPrCreateOpen"
                    title="新建 PR：把项目目录里的改动提交成新分支并开 PR（前提：这个目录是已接入仓库的克隆）"
                    aria-label="新建 PR">${TC_ICON_PLUS}</button>
            <button type="button" class="tc-pr-ic" id="tcPrLinkOpen"
                    title="关联已有 PR：贴 PR 链接，或 owner/name#123"
                    aria-label="关联已有 PR">${TC_ICON_LINK}</button>
          </span>
        </div>
        ${
          task.prRepo && task.prNumber
            ? `<div class="tc-prop-pr"><div class="tc-prop-v">
                 <a href="https://github.com/${esc(task.prRepo)}/pull/${task.prNumber}" target="_blank" rel="noreferrer"
                    style="color:var(--accent)">${esc(task.prRepo)}#${task.prNumber}</a>
                 <span class="pill">${
                   task.prState === 'merged' ? '已合并' : task.prState === 'closed' ? '已关闭' : task.prState === 'open' ? '开着' : '状态未知'
                 }</span>
                 ${prCiText(task.prCiState) ? `<span class="pill${task.prCiState === 'failure' ? ' ci-red' : ''}" title="${esc(prCiTitle(task) || prCiText(task.prCiState))}">${esc(prCiText(task.prCiState))}</span>` : ''}
                 ${task.prTitle ? `<div class="dim" style="font-size:12px;margin-top:4px">${esc(task.prTitle)}</div>` : ''}
                 ${task.prCiState === 'failure' && task.prCiFailed ? `<div class="dim" style="font-size:11.5px;margin-top:2px">红在：${esc(task.prCiFailed)}</div>` : ''}
                 ${task.prCheckedAt ? `<div class="dim" style="font-size:11.5px;margin-top:2px">上次查：${esc(dtMin(task.prCheckedAt))}</div>` : ''}
               </div></div>
               <div class="dlg-actions">
                 <button id="tcPrRefresh">刷新状态</button>
                 ${task.prState === 'open' ? '<button id="tcPrMerge">合并</button>' : ''}
                 <button id="tcPrUnlink">取消关联</button>
               </div>`
            : '' /* 2026-11-21 用户："去掉这个说明"：未关联 PR 时这块不再写引导文案，
                    新建 / 关联入口就在标题旁，标题下面直接接「详情」段。 */
        }`}

        <h3>详情</h3>
        ${task.createdBy ? `<div class="tc-prop"><span class="tc-prop-k">创建人</span><span class="tc-prop-v">${esc(pjPersona(task.createdBy)?.name ?? '那个人已经不在了')}（员工建卡）</span></div>` : ''}
        <div class="tc-prop"><span class="tc-prop-k">创建时间</span><span class="tc-prop-v">${esc(dtMin(task.createdAt) || '—')}</span></div>
        <div class="tc-prop"><span class="tc-prop-k">更新时间</span><span class="tc-prop-v" id="tcAt">${esc(dtMin(task.updatedAt) || '—')}</span></div>
        ${
          /* 状态改动归因（2026-11-03）：谁最后一次由人改的状态、什么时候。
             只在**人**改过状态后才有（系统收状态不冒充人）；老卡两列是 NULL 就不显示这行。
             改卡人是别人时名册里查不到（2026-11-21 独立操作平台）—— 兜底接服务端拼好的
             statusByUserName（昵称优先，手机号打码）。 */
          task.statusByUserId
            ? `<div class="tc-prop"><span class="tc-prop-k">状态改动</span><span class="tc-prop-v">${esc(userLabel((S.users ?? []).find((u) => u.id === task.statusByUserId)) ?? task.statusByUserName ?? '那个人已经不在了')}<span class="dim"> · ${esc(dtMin(task.statusAt))}</span></span></div>`
            : ''
        }
      </aside>`
      }

      ${
        /* 讨论抽屉（2026-11-05 用户口径）：讨论不摊在卡页上，收进一张抽屉 ——
           入口是导航栏右上角那颗💬气泡（#tcCmtBtn，2026-11-06 定稿：卡页底部那条
           常驻评论条是过渡产物，已删；入口只留一处）。
           点开是主流评论区那套：底部升起一张面板，上面遮罩压住整页，里面只有"讨论流 + 输入条"。
           它挂在 .tc-page 里面（position:fixed，不参与 flex 布局），为的是继续吃到
           `.tc-page.tc-m .tc-composer` 那一套玻璃输入条样式；页面重画时跟着一起换新。
           历史栈与「手机全屏选择页」同一套：开抽屉压一格，返回手势/返回键只收这一格。
           ⚠️ 抽屉里必须有 #tcThreads / #tcComposer 这两个 id —— 下面所有接线都按 id 找节点。 */
        mbTC
          ? `
      <div class="tc-sheet${tcSheetMax ? ' max' : ''}" id="tcSheet" role="dialog" aria-modal="true" aria-label="讨论">
        <div class="tc-sheet-mask" data-tc-sheet-close></div>
        <div class="tc-sheet-panel">
          <div class="tc-sheet-grip" aria-hidden="true"></div>
          <div class="tc-sheet-head">
            <b>讨论<span class="tc-sheet-n" id="tcSheetN">${cmtN}</span></b>
            <!-- 最大化（2026-11-05）：78% 的默认高度看不全长讨论，给一颗就地铺满整屏的键，
                 再点一下还原。图标画的是"点下去会怎样"：朝上＝展开，朝下＝收起。 -->
            <button type="button" class="tc-sheet-ic tc-sheet-max" id="tcSheetMax"
                    aria-label="${tcSheetMax ? '还原讨论面板' : '放大讨论面板'}"
                    aria-pressed="${tcSheetMax ? 'true' : 'false'}"
                    title="${tcSheetMax ? '还原' : '铺满整屏'}">${tcSheetMax ? TC_ICON_CHEVRONS_DOWN : TC_ICON_CHEVRONS_UP}</button>
            <button type="button" class="tc-sheet-ic tc-sheet-x" data-tc-sheet-close aria-label="收起讨论">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>
            </button>
          </div>
          <div class="tc-sheet-body" id="tcSheetBody">
            <div class="tc-threads" id="tcThreads">${threadsInner}</div>
          </div>
          ${composerBlock}
        </div>
      </div>`
          : ''
      }
    </div>`;

  /*
   * 从哪来回哪去：**从流程那一步进来的就回那条流程**（2026-10-19）。
   * 这是这轮改造的重点之一 —— 人是在流程时间轴上点「任务」过来的，
   * 删完卡 / 干完事却落回看板，等于把他从上下文里拽走了，还得自己找回去。
   * 其余照旧：全局看板 → 全局看板，项目看板 → 那个项目。
   * （从会话卡票进来的那条已经改走弹窗了，弹窗这一路的 backTo 就是 close —— 见 2026-10-26。）
   */
  const backTo = dlg
    ? () => { dlg.close('done'); } // 弹窗这条路：**关掉就是回去**（底下的页面一直在，没走过）
    : taskCardFromFlow?.runId
      ? () => openFlowRun(taskCardFromFlow.templateId ?? null, taskCardFromFlow.runId)
      : taskCardFromAll
        ? () => openTaskBoard()
        : proj ? () => openProjectDetail(proj.id) : () => openProjectsPage();
  /*
   * 离开这张卡（手机整页）：有自己压的那格历史就走 history.back() —— popstate 监听里
   * 会画回上一级，返回键/手势/‹ 按钮走的是同一条路，栈不会攒出幽灵格。
   * 没有那格（桌面、或状态被别的层换掉了）就直接画回上一级。
   * 离开就把位置记忆的"开着"标记放下：否则下一次刷新又会被拽回这张卡。
   */
  const leaveTo = async () => {
    // 手机整页：**先退格再收场** —— popstate 监听里画回上一级（tcPageOpen 在那儿才置 false）。
    // 反过来先摘标记再 back()，popstate 进来一看"没开着"就什么都不画，屏幕会停在卡上（实测踩过）。
    if (mbTC && history.state?.tcCard) { history.back(); return; }
    tcPageOpen = false;
    await backTo();
  };
  // popstate 监听要用"画回上一级"：渲染时记下来（手机整页才会被用到）
  tcCardLeave = backTo;
  // 手机导航栏那颗 ‹：与系统返回键同一条路（有自己压的那格就退格，popstate 统一画回上一级）
  host.querySelector('[data-tc-back]')?.addEventListener('click', () => { leaveTo().catch((e) => toast(e.message, 'error')); });
  /* 系统返回键也走这一颗 ‹ 的同一个动作（navstack.mjs，2026-11-11）：
     有 tcCard 那格就退格；清过历史没格了（换机器）就直接画回上一级 —— 不会再退 App。 */
  registerUp('taskCard', () => { leaveTo().catch((e) => toast(e.message, 'error')); });

  // 「来自流程」那行：点一下回那条流程的时间轴（跟删完卡之后回的是同一个地方）
  $('tcFromFlow')?.addEventListener('click', () => { leaveTo().catch((e) => toast(e.message, 'error')); });

  /* ---------------- 讨论抽屉（手机，2026-11-05 用户口径） ----------------
   *
   * 「讨论别摊在卡页上，收进一颗气泡按钮，点开像主流评论区」——
   * 卡页因此只剩：状态 → 标题 → 描述 → 属性卡 → 脚注；讨论流和输入条整体搬进抽屉。
   *
   * 历史栈与「手机全屏选择页」（chat.mjs 的 mbPicker）/「新建任务」页同一套：
   *   开抽屉压一格 {tcSheet:true}；返回手势/返回键退掉这格 → 本文件尾的 popstate 收画面；
   *   「✕」/点遮罩 → **先 history.back()、画面留到 popstate 再收**。
   *   顺序反了会怎样：popstate 到时 class 已经被摘掉，mobile.mjs 会把这次返回当成
   *   "该收卡页了" —— 用户按一次返回，从抽屉直接掉回看板（mbClosePicker 踩过同一个坑）。
   *   mobile.mjs 的 popstate / Esc 各有一行 `tc-sheet-open` 守卫，给这里让路。
   */
  const sheet = mbTC ? $('tcSheet') : null;
  let sheetClosing = false;

  const sheetIsOpen = () => !!sheet && document.body.classList.contains('tc-sheet-open');
  const sheetMaxBtn = $('tcSheetMax');

  /*
   * 铺满整屏 / 还原（2026-11-05）：只切 .max 一枚 class，高度、圆角、顶部安全区全交给 CSS。
   * 高度不用 transform 做（面板得缩起 22% 才轮到输入条露出来，只能动 height）—— 见 mobile.css。
   * 滚动位置**不**强行拉到底：浏览器布局后会自己把越界的 scrollTop 夹回去，
   * 原本在翻历史中间的人也不会被一巴掌打回最新一条。
   */
  const paintSheetMax = () => {
    if (!sheet) return;
    sheet.classList.toggle('max', tcSheetMax);
    if (!sheetMaxBtn) return;
    sheetMaxBtn.innerHTML = tcSheetMax ? TC_ICON_CHEVRONS_DOWN : TC_ICON_CHEVRONS_UP;
    sheetMaxBtn.setAttribute('aria-label', tcSheetMax ? '还原讨论面板' : '放大讨论面板');
    sheetMaxBtn.setAttribute('aria-pressed', tcSheetMax ? 'true' : 'false');
    sheetMaxBtn.title = tcSheetMax ? '还原' : '铺满整屏';
  };
  const scrollSheetBottom = () => {
    const b = $('tcSheetBody');
    if (b) b.scrollTop = b.scrollHeight;
  };

  /*
   * 输入条两态（2026-11-06 用户发截图拍板）：抽屉底部平时是**一条单行评论条**
   * （工具栏整条藏掉、textarea 压成药丸、placeholder 换成评论区那句占位语）—— 键盘没起来
   * 就该长这样；点它（或点某条评论的「回复」）才展开成完整输入区，键盘跟着起来；
   * 输入框失焦（键盘收了）120ms 后收回单行 —— 延迟是给「点发送」让路的：
   * mousedown 先 blur，click 还没落，立刻收会把发送键藏没了。
   * 状态只挂在 .tc-sheet 的 .expanded 一枚 class 上，样式全在 mobile.css §22b。
   * 注意手机 placeholder 平时是空串（2026-11-04 口径），单行态在这里单独填那句。
   */
  const MB_COMPACT_PH = '留下你的友善评论吧';
  /*
   * 抽屉顶边钉住（2026-11-06 用户口径：键盘唤起后抽屉**别往上走**）。
   * 面板高度是 78%，而 .tc-sheet 的高度 = 可见视口 —— 键盘一起来视口变矮，
   * 78% 跟着变矮，面板顶边就自己往上跳一格（约 0.22 × 键盘高）。主流评论区那种手感
   * 是"抽屉待在原地、键盘从下面吃掉一截"。所以展开态把顶边钉成固定 px
   * （mobile.css 的 .tc-sheet.expanded .tc-sheet-panel 用 --tc-panel-top + bottom:0
   * 定高），这里负责在键盘还没起来时把这个位置记下来。
   * 只在非 expanded 时量 —— 已经缩过的视口量出来就偏了。
   */
  const pinSheetTop = () => {
    if (!sheet) return;
    if (sheet.classList.contains('expanded')) return;
    const h = sheet.getBoundingClientRect().height;
    const top = sheet.classList.contains('max') ? 0 : Math.round(h * 0.22);
    sheet.style.setProperty('--tc-panel-top', `${top}px`);
  };
  const tcCompact = () => {
    sheet.classList.remove('expanded');
    const input = $('tcInput');
    if (input) input.placeholder = MB_COMPACT_PH;
  };
  const tcExpand = () => {
    sheet.classList.add('expanded');
  };

  function openSheet() {
    if (!sheet || sheetIsOpen()) return;
    document.body.classList.add('tc-sheet-open');
    sheet.classList.add('in');
    tcCompact();   // 每次拉开都从单行态起步（草稿文字还在，展开即见）
    pinSheetTop(); // 键盘还没起来：记下此刻面板顶边，展开时钉住它（别让抽屉往上跳）
    // 进来先落到最新一条（评论区都这样：最新的在最下面）
    requestAnimationFrame(scrollSheetBottom);
    if (history.state?.tcSheet) return;   // 重画后重开：这格已经压过了
    /*
     * 卡页那格没打 tcCard 标记的（宽屏开卡 → 缩窄这种）：先给**当前这格**补上标记再压抽屉格。
     * 补不上就会出"关抽屉把卡页一起退掉"—— 关抽屉的 back() 退到的那格若不是卡页，
     * 本文件尾的 tcCard popstate 就会把画面画回上一级。
     */
    if (!history.state?.tcCard) history.replaceState({ ...(history.state ?? {}), tcCard: true }, '');
    history.pushState({ tcCard: true, tcSheet: true }, '');
  }

  /** @param {boolean} alreadyPopped 这格历史已被浏览器退掉（popstate 进来）—— 只收画面、不再退格 */
  function closeSheet(alreadyPopped = false) {
    if (!sheet || !sheetIsOpen()) return;
    if (!alreadyPopped && history.state?.tcSheet) {
      if (sheetClosing) return;   // 连点「✕」：第二下不能再退一格
      sheetClosing = true;
      history.back();
      return;
    }
    sheetClosing = false;
    // 收键盘：输入框还挂着焦点的话，抽屉收起来了键盘还杵在屏幕上
    if (sheet.contains(document.activeElement)) document.activeElement.blur();
    document.body.classList.remove('tc-sheet-open');
    sheet.classList.remove('in');
    tcCompact();   // 下次拉开从单行态起步（与 openSheet 的口径一致）
  }
  // 模块级 popstate / Esc 用它收画面（本文件头那段监听只认这一个钩子，不在每次渲染时叠监听）
  tcSheetClose = mbTC ? closeSheet : null;

  if (sheet) {
    $('tcCmtBtn')?.addEventListener('click', openSheet);
    /* 两态切换：聚焦/点输入条 → 展开；失焦（且焦点不在抽屉里）→ 收回单行 */
    const tcInput = $('tcInput');
    tcInput?.addEventListener('focus', tcExpand);
    tcInput?.addEventListener('blur', () => {
      setTimeout(() => {
        if (!sheet.classList.contains('expanded')) return;
        const act = document.activeElement;
        if (act && sheet.contains(act) && act !== document.body) return; // 焦点还在抽屉里（发送/＋/档位）
        tcCompact();
      }, 120);
    });
    sheet.addEventListener('click', (e) => {
      if (sheet.classList.contains('expanded')) return;
      if (!e.target.closest('.tc-composer')) return;
      tcExpand();
      tcInput?.focus();   // 点单行条就是想打字：键盘跟着起来（主流评论区同款）
    });
    sheetMaxBtn?.addEventListener('click', () => {
      tcSheetMax = !tcSheetMax;
      paintSheetMax();
      pinSheetTop();   // 顶边基准跟着放大/还原重记（展开态里这条会自己跳过）
    });
    sheet.querySelectorAll('[data-tc-sheet-close]').forEach((el) => {
      el.addEventListener('click', () => closeSheet());
    });
  }

  /** 讨论条数刷新（发完 / 他回完 / 重跑完都会走到）：导航气泡角标 + 抽屉标题数字 */
  const paintCmtBadge = (d) => {
    const n = topicsOf(timelineOf(d?.messages ?? [], d?.runs ?? [])).length;
    const badge = $('tcCmtN');
    if (badge) {
      badge.textContent = n > 99 ? '99+' : String(n);
      badge.hidden = !n;
    }
    const btn = $('tcCmtBtn');
    if (btn) btn.setAttribute('aria-label', n ? `讨论（${n} 条）` : '讨论');
    const label = $('tcSheetN');
    if (label) label.textContent = String(n);
  };

  /* ---------------- 标题 / 描述：就地编辑（2026-10-18 用户要求：没有编辑按钮，点了就改，改完自动存）
     做法跟同类产品一致：标题、描述平时就是"读"的样子，点上去原地变成输入框；
     敲字防抖自动存，失焦立刻存；Enter 提交，Escape 放弃本次改动。 ---------------- */
  let titleVal = task.title;
  let descVal = task.description || '';

  /* 标题：h1 本身就可写（contenteditable）。**不换元素、不加边框** ——
     换 input 会改字号/行高/盒模型，页面会抖一下（2026-10-18 用户实报）。 */
  const titleEl = $('tcTitleText');
  // 手机整页（mbTC）标题只读：审批视图，改内容去桌面（界面本来就没给可写态）。
  if (mbTC) {
    titleEl.removeAttribute('contenteditable');
  }
  titleEl.addEventListener('input', () => { titleVal = titleEl.textContent; scheduleSave(700); });
  titleEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); titleEl.blur(); } // 单行标题：回车＝改完
    if (e.key === 'Escape') { titleVal = task.title; titleEl.textContent = task.title; titleEl.blur(); }
  });
  titleEl.addEventListener('blur', () => {
    titleVal = (titleEl.textContent || '').trim();
    if (!titleVal) titleVal = task.title;   // 空标题不收，退回原值
    titleEl.textContent = titleVal;
    scheduleSave(0);                        // 失焦立刻存
  });

  /* 描述：平时是渲染好的 Markdown；点上去就地变成**原文编辑器**（同一块地方、无边框），
     失焦存回原文并重新渲染。这样链接/加粗照旧能看，也不会把 Markdown 弄丢。 */
  const descHost = $('tcDescView');
  const renderDesc = () => {
    descHost.classList.remove('editing');
    descHost.removeAttribute('contenteditable');
    descHost.classList.toggle('empty', !descVal);
    descHost.innerHTML = descVal ? renderMarkdown(descVal) : '<span class="dim">添加描述…</span>';
  };
  const startDescEdit = () => {
    if (mbTC) return; // 手机端只做审批（改状态），描述不在手机上改
    if (descHost.classList.contains('editing')) return;
    descHost.classList.add('editing');
    descHost.setAttribute('contenteditable', 'plaintext-only'); // 不给边框，只给可写
    descHost.textContent = descVal; // 编辑时给的是 Markdown 原文
    descHost.focus();
    const sel = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(descHost);
    range.collapse(false);           // 光标落末尾：接着往下写
    sel.removeAllRanges();
    sel.addRange(range);
  };
  descHost.addEventListener('click', (e) => {
    if (e.target.closest('a') || descHost.classList.contains('editing')) return; // 点链接照旧跳
    startDescEdit();
  });
  descHost.addEventListener('input', () => { descVal = descHost.innerText; scheduleSave(800); });
  descHost.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { descVal = task.description || ''; descHost.blur(); }
  });
  descHost.addEventListener('blur', () => {
    descVal = (descHost.innerText || '').replace(/\u00a0/g, ' ').trim();
    renderDesc();
    scheduleSave(0);
  });

  /* ---------------- 自动保存（2026-10-18 用户要求：没有「保存」「开始工作」） ---------------- */
  const saveStateEl = $('tcSaveState');
  const setSaveState = (text, kind = '') => {
    if (!saveStateEl) return;
    saveStateEl.textContent = text;
    saveStateEl.className = 'save-state' + (kind ? ' ' + kind : '');
  };
  let saveTimer = null;
  let saveNow = null;      // combos 建好后赋值（它要读状态 / 执行人）
  let saveQueued = false;
  const scheduleSave = (ms = 700) => {
    setSaveState('未保存…', 'wait');
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { saveTimer = null; saveNow?.(); }, ms);
  };

  /**
   * 评论输入区的状态。**输入框始终可写**（原来没指定执行人就 disabled，人以为是页面坏了），
   * 只在发送时要求先选人 —— 选完立刻就能发，不用先点「保存」。
   */
  const syncComposer = () => {
    const hint2 = $('tcHint2');
    if (!hint2) return;
    // 选完人就把常驻提示撤掉（那句"发送＝叫醒他讨论…"是废话，2026-10-19 用户要去掉）；
    // 只有还没选执行人时才留一句必要的引导。
    // 还没发起的流程卡没有"选人"这回事（执行人由流程当前步骤定），提示得换说法，
    // 不然右边明明写着「由流程执行」、底下却叫着"快选执行人"，两句话打架。
    // whoCombo 在流程卡上是 null（2026-11-08 起不再摆假下拉），必须可选链。
    // 团队协作的卡（群那行有值）也不再催"选执行人" —— 它有自己的承接方式。
    hint2.textContent = ((whoCombo?.value() ?? '') || (groupCombo?.value() ?? ''))
      ? ''
      : flowOnly
        ? `这张卡由流程「${flowName}」执行 —— 发起后在流程实例里跟当前经办人往来。`
        : isNarrowPh()
          ? '先指定执行对象，再发送。'
          : '先在右边指定执行对象，再发送。';
  };

  /* 手机行上的状态展示（#tcStatusChip/#tcStatusText；桌面没有这两个节点，函数空转） */
  const syncMobileStatus = (st = task.status) => {
    const el = $('tcStatusText');
    if (!el) return;
    el.textContent = statusText(st);
    $('tcStatusChip')?.style.setProperty('--st-c', `var(--st-${st ?? 'other'})`);
  };

  const statusCombo = createCombo({
    mount: $('tcStatusMount'),
    items: Object.keys(COL_STATUS).map((k) => ({ id: k, label: statusText(k) })),
    value: task.status,
    /*
     * 代验收确认（2026-11-11 用户定：验收人 = 派活人）：不是我派的卡（贺韬派的/子卡），
     * 我点「已完成」= 替他点头，先问一句；取消就把下拉拨回原状态。
     */
    onChange: (st) => {
      if (st === 'done' && (task.createdByUserId ?? null) !== (S.me?.id ?? null)) {
        confirmDo('这张卡不是你派的（由派活人验收）—— 确定代他点「已完成」？', { title: '代验收？', ok: '代他完成' }).then((ok) => {
          if (ok) { syncMobileStatus(st); scheduleSave(0); }
          else { statusCombo.setValue(task.status); syncMobileStatus(task.status); }
        });
        return;
      }
      syncMobileStatus(st); scheduleSave(0); // 改状态立刻存：待办+人 = 开工（服务端负责）
    },
  });
  /*
   * 执行人那一格：还没发起的流程卡**不上控件**（2026-11-08「发起台形态」）。
   * 执行人由流程当前节点决定，服务端也明确拒绝改派（见 project-tasks.mjs 的 400）；
   * 原来摆一颗只有一个选项的假下拉，人以为能选。右栏那行改成了纯文本（见上面模板）。
   */
  /*
   * 选人的共用回调：combo（桌面）与手机的全屏选择页走同一个。
   * 选人**立刻**反映到评论区与行上（原来要点了「保存」重画才生效，看着就像"输入框点不动"）。
   */
  const onWhoChange = (id) => {
    const isUser = String(id).startsWith('u:');
    const isGroup = String(id).startsWith('g:');
    const p = isUser || isGroup ? null : (S.personas ?? []).find((x) => x.id === id) ?? null;
    const u = isUser ? (S.users ?? []).find((x) => x.id === id.slice(2)) : null;
    const g = isGroup ? (S.teams ?? []).find((x) => x.id === id.slice(2)) : null;
    if (p || u || g) whoName = p?.name ?? userLabel(u) ?? `团队协作 · ${g.title}`;
    targetText();
    syncComposer();
    scheduleSave(0); // 指定人立刻存：卡在「待办」时这一下就会自动开工（真人执行不开工，见服务端）
  };
  // 换群 / 清群（服务端会把人那维清掉，回包后 refreshHeader 再对齐）
  const onGroupChange = (id) => {
    const g = String(id).startsWith('g:') ? (S.teams ?? []).find((x) => x.id === String(id).slice(2)) : null;
    if (g) whoName = `团队协作 · ${g.title}`;
    targetText();
    scheduleSave(0); // 「待办」+群同样自动开工（派进群，服务端同一套）
  };
  /* 执行对象那格的行上回显（手机 tcTargetText；桌面没有这个节点，空转）。
     桌面回显由 combo 自己画，这里只伺候手机那一行。 */
  const targetText = () => {
    const el = $('tcTargetText');
    if (!el) return;
    if ((howCombo?.value() ?? 'person') === 'group') {
      const g = String(groupCombo?.value() ?? '').startsWith('g:')
        ? (S.teams ?? []).find((x) => x.id === String(groupCombo.value()).slice(2)) : null;
      el.textContent = g ? `团队协作 · ${g.title}` : '未选择';
      return;
    }
    const wv = String(whoCombo?.value() ?? '');
    const p = wv && !wv.startsWith('u:') ? (S.personas ?? []).find((x) => x.id === wv) ?? null : null;
    const u = wv.startsWith('u:') ? (S.users ?? []).find((x) => x.id === wv.slice(2)) : null;
    el.textContent = p?.name ?? userLabel(u) ?? task.assigneeUserName ?? '未分配';
  };
  /* 执行方式切档：执行对象那格换挂载（桌面）+ 手机行回显。切方式本身**不落库** ——
     只有对象真的换了（assigneePatch 对照服务端现值）才会 PATCH。 */
  const syncHowTarget = () => {
    const group = (howCombo?.value() ?? 'person') === 'group';
    const show = (el, on) => { if (el) el.style.display = on ? '' : 'none'; };
    show($('tcWhoMount'), !group);
    show($('tcGroupMount'), group);
    targetText();
  };
  const whoCombo = flowOnly
    ? null
    : createCombo({
        mount: $('tcWhoMount'),
        /*
         * 执行人一格二选一（2026-10-31 用户概念落地）：数字员工（会派活起会话）或
         * **真人**（挂名负责，不起会话）——真人的选项 id 带 `u:` 前缀，提交时换成
         * assigneeUserId（员工的 id 都是 `p-` 系，前缀撞不了车）。
         * 团队协作的群**不在这份清单里**（2026-11-09 用户：「群聊混在指派人里」）——
         * 它在「团队协作」方式下的同一格（groupCombo）。
         */
        items: [
          { id: '', label: '未分配' },
          ...(S.users ?? []).map((u) => ({ id: `u:${u.id}`, label: userLabel(u) })),
          ...(S.personas ?? []).map((p) => ({ id: p.id, label: personLabel(p) })),
        ],
        value: task.assigneePersonaId || (task.assigneeUserId ? `u:${task.assigneeUserId}` : ''),
        search: true,
        placeholder: '搜名字或岗位…',
        empty: '没有匹配的人',
        onChange: onWhoChange,
      });
  /*
   * 团队协作的群清单（2026-11-09）：只列群助手是项目经理的群（teamGroupItems 已滤），
   * `g:` 前缀提交时换成 assigneeProjectId。服务端把"人/群同时给"当 400 挡，
   * 所以提交只发**变了的**那一维（见 snapshot 的 assigneePatch）。
   */
  const groupCombo = flowOnly
    ? null
    : createCombo({
        mount: $('tcGroupMount'),
        // 「不派群」= 清掉团队协作那维（服务端只清群、不动人）—— 群卡想退回未分配走这里
        items: [{ id: '', label: '不派群' }, ...teamGroupItems()],
        value: task.assigneeProjectId ? `g:${task.assigneeProjectId}` : '',
        search: true,
        placeholder: '搜群名…',
        blank: '未选择',
        empty: '没有匹配的群',
        onChange: onGroupChange,
      });
  /*
   * 执行方式（2026-11-09 用户定名，与新建弹窗的执行方式同口径）：派给人 / 团队协作。
   * 档位从卡现值读（派了群 = 团队协作）。切档只换"执行对象"那格的清单，本身不落库。
   */
  const howCombo = flowOnly
    ? null
    : createCombo({
        mount: $('tcHowMount'),
        items: [{ id: 'person', label: '派给人' }, { id: 'group', label: '团队协作' }],
        value: task.assigneeProjectId ? 'group' : 'person',
        onChange: () => syncHowTarget(),
      });
  syncHowTarget();
  syncComposer();

  /*
   * 手机：状态、执行人都点开**全屏选择页**（mbOpenPicker，与员工详情的运行时/模型、
   * 新建任务的状态同一套 —— 开页压一格历史、返回收画面、防连点都 inside）。
   * 值的落地复用两个隐藏 combo：setValue 存值，保存走 scheduleSave（snapshot 见下面）。
   * 执行人的选项与桌面 combo 同一份口径（2026-11-08 用户：「要能选人」—— 手机不再只读）。
   */
  if (mbTC) {
    $('tcStatusChip')?.addEventListener('click', () => {
      mbOpenPicker({
        title: '状态',
        items: Object.keys(COL_STATUS).map((k) => ({ id: k, label: statusText(k), dot: `var(--st-${k})` })),
        value: statusCombo.value() ?? '',
        onPick: (k) => {
          statusCombo.setValue(k);
          syncMobileStatus(k);
          scheduleSave(0);
        },
      });
    });
    $('tcHowRow')?.addEventListener('click', () => {
      mbOpenPicker({
        title: '执行方式',
        items: [{ id: 'person', label: '派给人' }, { id: 'group', label: '团队协作' }],
        value: howCombo?.value() ?? 'person',
        onPick: (v) => {
          howCombo?.setValue(v);
          syncHowTarget(); // 换"执行对象"那行的清单与回显；切方式本身不落库（对象换了才存）
        },
      });
    });
    $('tcTargetRow')?.addEventListener('click', () => {
      const group = (howCombo?.value() ?? 'person') === 'group';
      if (group) {
        mbOpenPicker({
          title: '团队协作 · 选群',
          search: true,
          searchPlaceholder: '搜群名…',
          items: [{ id: '', label: '不派群' }, ...teamGroupItems()],
          value: groupCombo?.value() ?? '',
          onPick: (id) => {
            groupCombo?.setValue(id);
            onGroupChange(id); // 行上群名立刻刷 + 立刻存（待办+群 = 派进群，同桌面）
          },
        });
        return;
      }
      mbOpenPicker({
        title: '执行对象 · 选人',
        search: true,
        searchPlaceholder: '搜名字或岗位…',
        // 团队协作的群不在这里（执行方式切到「团队协作」才是群清单）
        items: [
          { id: '', label: '未分配' },
          ...(S.users ?? []).map((u) => ({ id: `u:${u.id}`, label: userLabel(u) })),
          ...(S.personas ?? []).map((p) => ({ id: p.id, label: personLabel(p) })),
        ],
        value: whoCombo?.value() ?? '',
        onPick: (id) => {
          whoCombo?.setValue(id);
          onWhoChange(id); // 行上名字立刻刷 + 立刻存（待办+人 = 自动开工，同桌面）
        },
      });
    });
  }

  /*
   * 执行人 / 团队协作**两行分开**（2026-11-09）：提交只发**变了的**那一维 ——
   * 服务端把"同时给人和群"当 400 挡（updateProjectTask 的互斥校验），而没变的那一维
   * 发上去既无意义又正好撞枪口。`task` 随每次保存回包刷新，这里比较的就是服务端现值。
   */
  const assigneePatch = () => {
    if (flowOnly) return {};
    const wv = String(whoCombo?.value() ?? '');
    const gv = String(groupCombo?.value() ?? '');
    const wantGroup = gv ? gv.slice(2) : null;
    if (wantGroup !== (task.assigneeProjectId ?? null)) return { assigneeProjectId: wantGroup };
    const wantUser = wv.startsWith('u:') ? wv.slice(2) : null;
    if (wantUser !== (task.assigneeUserId ?? null)) return { assigneeUserId: wantUser };
    const wantPersona = wv && !wv.startsWith('u:') ? wv : null;
    if (wantPersona !== (task.assigneePersonaId ?? null)) return { personaId: wantPersona };
    return {};
  };
  const snapshot = () => ({
    // 手机整页（2026-11-08 起）：存状态 + 执行人（「要能选人」）—— 标题/描述仍在手机上只读。
    // 桌面照旧：改了什么就存什么。
    ...(mbTC
      ? {
          status: statusCombo.value(),
          // 还没发起的流程卡不能带执行人：服务端看到"流程卡改执行人"会把整个 PATCH 400 掉。
          ...assigneePatch(),
        }
      : {
          title: titleVal,
          description: descVal,
          status: statusCombo.value(),
          // 还没发起的流程卡**不能带执行人**：服务端看到"流程卡改执行人"会把整个 PATCH 400 掉
          // （连改标题/描述都一起被挡），而这张卡本来就没有人选。
          ...assigneePatch(),
        }),
  });
  let lastSaved = JSON.stringify(snapshot());
  let saving = false;

  /** 存完只更新页头/描述，不重画整页（免得丢正在写的评论）。
   *  状态/执行人的实时展示在右栏 combo 上（页头不再摆 pill，参照同类产品收进属性栏）。 */
  const refreshHeader = () => {
    if (stale()) return; // 人已经换到别的卡：标题/属性/更新时间是全局 id，写下去就是替别的卡"改资料"
    if (document.activeElement !== titleEl) {
      titleVal = task.title;
      titleEl.textContent = task.title;
    }
    const p = (S.personas ?? []).find((x) => x.id === task.assigneePersonaId) ?? null;
    if (p) whoName = p.name;
    statusCombo?.setValue(task.status);
    syncMobileStatus(task.status);
    const wv = task.assigneePersonaId || (task.assigneeUserId ? `u:${task.assigneeUserId}` : '');
    whoCombo?.setValue(wv);
    // 执行方式 / 执行对象跟着服务端现值对齐（改派给群/改回给人的回包都会走到这）
    groupCombo?.setValue(task.assigneeProjectId ? `g:${task.assigneeProjectId}` : '');
    howCombo?.setValue(task.assigneeProjectId ? 'group' : 'person');
    syncHowTarget();
    // 手机行上的回显跟着刷（combo.setValue 不走 onChange，行不会自己动）
    if (mbTC) {
      const ht = $('tcHowText');
      if (ht) ht.textContent = task.assigneeProjectId ? '团队协作' : '派给人';
    }
    if (document.activeElement !== descHost) {
      descVal = task.description || '';
      renderDesc();
    }
    const at = $('tcAt');
    if (at && task.updatedAt) at.textContent = dtMin(task.updatedAt) || '—';
  };

  /**
   * 自动开工之后要重画：状态变「进行中」、往来区这时才有会话。
   * 重画会把正在写的评论清掉，所以先把草稿和"回复哪个议题"记下来，画完放回去。
   */
  const repaintKeepingDraft = async () => {
    const draft = $('tcInput')?.value ?? '';
    const topicId = replyTo;
    await paintTaskCardPage(taskId, opts);
    if (draft) {
      const el = $('tcInput');
      if (el) el.value = draft;
    }
    if (topicId) $('tcThreads')?.querySelector(`[data-reply="${CSS.escape(topicId)}"]`)?.click();
  };

  saveNow = async ({ keepalive = false } = {}) => {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    const payload = snapshot();
    // 手机端只发 `{status}`（服务端给设备的白名单就这一个键），没有 title 可校验 —— 别在这里炸。
    if (!mbTC && !String(payload.title ?? '').trim()) { setSaveState('标题不能空 · 未保存', 'bad'); return false; }
    const json = JSON.stringify(payload);
    if (json === lastSaved) { setSaveState('已保存', 'ok'); return true; }
    if (saving) { saveQueued = true; return false; }
    saving = true;
    setSaveState('保存中…', 'wait');
    try {
      const res = await api(`/api/projects/tasks/${encodeURIComponent(taskId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: json,
        ...(keepalive ? { keepalive: true } : {}),
      });
      lastSaved = json;
      if (res.task) { task = res.task; refreshHeader(); }
      setSaveState('已保存', 'ok');
      // 真的派活了（待办+人 / 状态改成进行中）→ 重画，把「进行中」和往来区摆出来
      if (res.started) {
        // 由流程执行的卡：这一下"开工"其实是**把流程发起起来**（服务端建完实例把 flowRunId 写回卡），
        // 派给谁由流程当前节点决定，所以不能说"派给他跑去了"。重画时页面会直接带去实例页。
        if (res.task?.flowRunId) {
          toast('流程已经起来了 —— 到流程实例里看每一步');
        } else {
          toast('已自动开工：派给他跑这一条去了');
        }
        await repaintKeepingDraft();
      }
      return true;
    } catch (err) {
      // `err.message` 自带「码：原因」（4xx 是服务端原文，5xx 是「服务异常」）。
      // 不能再用 `err.detail || err.message` —— 那会在 5xx 时把内部原文顶到界面上。
      const why = String(err?.message || '服务异常').split('\n')[0];
      setSaveState('没开工：' + why, 'bad');
      // 状态可能已经改成「待办」但没派出去（忙/运行时不可用）：重取一次，让界面说实话
      try {
        const d = await api(`/api/projects/tasks/${encodeURIComponent(taskId)}`);
        if (d.task) { task = d.task; refreshHeader(); }
      } catch { /* 取不到就算了 */ }
      toast(`没存上/没开工：${why}`);
      return false;
    } finally {
      saving = false;
      if (saveQueued) { saveQueued = false; saveNow?.(); }
    }
  };

  /*
   * 关弹窗 / 换页之前，**先把没落库的改动存掉**（2026-10-19）。
   * 原来的排版是"敲完字马上失焦（弹窗里就关掉）"，靠 blur 触发存；现在改完状态可能
   * 直接按 Esc —— 不补这一下，那一下改动就没了，人还以为存上了。
   * 放在这里（PR 那几块上面）：下面所有交互都可能在存完之前关窗。
   */
  cleanups.push(() => {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    if (JSON.stringify(snapshot()) !== lastSaved) saveNow?.({ keepalive: true });
  });

  // 弹窗这条路**不摆「删除」**（2026-10-26 用户截图要求）：轻界面不承载不可逆动作；
  // 整页那条路在页头；流程派生的卡也不摆（身份由流程行代表，删了没意义 —— 2026-10-23 用户拍板）
  const delEl = dlg ? null : $('tcDel');
  if (delEl && isFlowCard) delEl.remove();
  if (delEl) {
    delEl.onclick = async () => {
      if (!(await confirmDo('删掉这张任务卡？（＝忽略它，以后不再提）'))) return;
      try {
        await api(`/api/projects/tasks/${encodeURIComponent(taskId)}`, { method: 'DELETE' });
        await leaveTo();
      } catch (e) { toast(e.message, 'error'); }
    };
  }

  // 「发起流程」（2026-11-08 用户选了「发起台形态」）：还没发起的流程卡的显式发起动作 ——
  // 等价于把状态改成「进行中」（看板拖过去也一样），走同一条保存管道：存下去 → res.started →
  // 重画时 paintTaskCardPage 看到 flowRunId 有值，直接带去流程实例页。
  $('tcFlowStart')?.addEventListener('click', async () => {
    if (!(await confirmDo(`发起流程「${flowName}」？发起后按流程当前节点派给经办人。`))) return;
    statusCombo.setValue('doing');
    scheduleSave(0);
  });

  /* ---------------- PR 联动（卡片 ↔ GitHub PR） ---------------- */
  // （prStateText 在上面画模板之前就定义了 —— 手机行/桌面右栏两处都用它）

  /* 「关联」图标（2026-11-16）：入口从常驻输入行收进标题旁的链环图标 —— 点开弹窗贴链接，
     确认后走原管道。空着提交不算错（人可能点错了），直接回去。 */
  $('tcPrLinkOpen')?.addEventListener('click', async (e) => {
    e.preventDefault();
    const url = await askText({
      title: '关联已有 PR',
      body: '贴这张卡对应的 PR 链接，或 owner/name#123 —— 关联后卡会跟着这个 PR 的状态走（合并即转「待验收」）。',
      placeholder: 'PR 链接 或 owner/name#123',
      ok: '关联',
    });
    if (url === null) return;
    if (!url.trim()) return toast('先贴 PR 链接（或 owner/name#123）');
    const btn = $('tcPrLinkOpen');
    btn.disabled = true;
    try {
      const r = await api(`/api/projects/tasks/${encodeURIComponent(taskId)}/pr`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: url.trim() }),
      });
      await paintTaskCardPage(taskId, opts);
      toast(`已关联：${r.pr.repo}#${r.pr.number} —— ${prStateText(r.pr.state)}`);
    } catch (err) {
      btn.disabled = false;
      toast(err.message, 'error');
    }
  });
  $('tcPrRefresh')?.addEventListener('click', async (e) => {
    e.preventDefault();
    const btn = $('tcPrRefresh');
    btn.disabled = true;
    btn.textContent = '查询中…';
    try {
      const r = await api(`/api/projects/tasks/${encodeURIComponent(taskId)}/pr/refresh`, { method: 'POST' });
      await paintTaskCardPage(taskId, opts);
      toast(`PR 现在：${prStateText(r.pr.state)}${r.task?.status === 'review' ? '（卡已转到「待验收」）' : ''}`);
    } catch (err) {
      btn.disabled = false;
      btn.textContent = '刷新状态';
      toast(err.message, 'error');
    }
  });
  $('tcPrUnlink')?.addEventListener('click', async (e) => {
    e.preventDefault();
    if (!(await confirmDo('取消这张卡和 PR 的关联？（不会动 GitHub 上的 PR）'))) return;
    try {
      await api(`/api/projects/tasks/${encodeURIComponent(taskId)}/pr`, { method: 'DELETE' });
      await paintTaskCardPage(taskId, opts);
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  /*
   * 卡上「建 PR」（2026-10-25）：只问一句标题，剩下的交给服务端 ——
   * 项目目录 → 已接入仓库 → 提交、推分支、开 PR、挂回这张卡，一条链在服务端跑完
   * （`routes/git.mjs` 的 `/pr/create`，冒烟 ⑦ 钉的就是这条路）。
   *
   * ⚠️ 这里**故意不做**"看到改动再提交"那一屏：卡上没有仓库上下文，摆一半功能
   * 比不摆更容易让人以为已经看过了。要看改动、挑文件、处理凭据那类拦截，
   * 用「工作台 → 研发 → 代码托管」里那颗「建 PR」（完整弹窗）。撞到凭据拦截时下面会把这条指出来。
   */
  $('tcPrCreateOpen')?.addEventListener('click', async (e) => {
    e.preventDefault();
    const title = await askText({
      title: `给这张卡建一个 PR`,
      body: `项目目录里的改动会被收成一个提交、推到一条新分支，并开成 PR。base 用仓库的默认分支。\n\n（要挑文件、看改动、处理"看着像凭据的文件"，去「工作台 → 研发 → 代码托管」那一行的「建 PR」。）`,
      value: task.title,
      placeholder: 'PR 标题：一句话说清这个 PR 干了什么',
      ok: '提交并建 PR',
    });
    if (title === null) return;
    if (!title.trim()) return toast('标题不能是空的');
    const btn = $('tcPrCreateOpen');
    btn.disabled = true;
    btn.textContent = '提交中…';
    try {
      const r = await api(`/api/projects/tasks/${encodeURIComponent(taskId)}/pr/create`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: title.trim(), body: `来自班底任务卡：${task.title}\n\n${task.description ?? ''}`.trim() }),
      });
      await paintTaskCardPage(taskId, opts);
      toast(r.created ? `PR #${r.pr.number} 已建好（分支 ${r.branch}）` : `这个分支已经有 open PR：#${r.pr.number}，已挂回这张卡`);
    } catch (err) {
      // 按钮是图标（svg），不能像旧文字钮那样 textContent 回填 —— 解禁即可，重画也会换新
      btn.disabled = false;
      const m = String(err.message ?? err);
      toast(/凭据|就是要提交/.test(m) ? `${m}\n\n要强行提交这些文件：去「工作台 → 研发 → 代码托管」那一行的「建 PR」，那里有勾选。` : m, 'error');
    }
  });

  /*
   * 卡上「合并」（2026-10-25）：人在这儿点一下就是授权合这个 PR。
   * 与流程里那颗的差别只在**谁放行**：这条是人在场、当场点的，所以不锁 SHA
   * （锁了会把人锁死：失败→重试→拿的还是那次审阅的旧 sha→永远 409）。
   * 合完服务端会把「进行中」转成「待验收」——合并 ≠ 验收通过，这条规矩没变。
   */
  $('tcPrMerge')?.addEventListener('click', async (e) => {
    e.preventDefault();
    if (!(await confirmDo(`合并 ${task.prRepo}#${task.prNumber}？\n\n这一步会在 GitHub 上真的合进去，合完不能撤销。`))) return;
    const btn = $('tcPrMerge');
    btn.disabled = true;
    btn.textContent = '合并中…';
    try {
      const r = await api(`/api/projects/tasks/${encodeURIComponent(taskId)}/pr/merge`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      await paintTaskCardPage(taskId, opts);
      toast(r.merged ? `PR #${task.prNumber} 已合并${r.note ? `\n${r.note}` : ''}` : r.note ?? '没合');
    } catch (err) {
      btn.disabled = false;
      btn.textContent = '合并';
      toast(err.message, 'error');
    }
  });

  /* ---------------- 评论区：发评论 / 回复 / 实时流 ---------------- */

  let convId = task.conversationId ?? null;
  let stream = null;
  let liveRunId = null;   // 正在跑的那一轮（有它 → 发送键变成「停止生成」，跟对话页一个做法）
  let liveTick = null;    // 进度卡的每秒重画；掐掉运行 / 收尾时都要停表，别留着空转
  let liveEl = null;      // 进度卡气泡的 DOM —— 讨论区重画会把它冲掉，要用它挂回去（不然他明明在跑、界面"停了"）
  let replyTo = null; // 正在回复哪个议题（null = 新开一条）
  let pendingAtts = []; // 还没发出的附件 { file, name, size, mime, localUrl }
  let attSending = false;

  const paintTcAtts = () => {
    const strip = $('tcAttStrip');
    if (!strip) return;
    strip.classList.toggle('is-hidden', !pendingAtts.length);
    strip.innerHTML = pendingAtts
      .map((a, i) => {
        const kb = a.size >= 1048576 ? `${(a.size / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(a.size / 1024))} KB`;
        const img = (a.mime || '').startsWith('image/')
          ? `<img class="att-thumb" src="${esc(a.localUrl)}" alt="">`
          : '';
        return `<span class="att-chip" title="${esc(a.name)}">${img}<span class="att-name">${esc(a.name)}</span><span class="att-size">${kb}</span><button type="button" class="att-x" data-tc-att-x="${i}" title="移除">×</button></span>`;
      })
      .join('');
    strip.querySelectorAll('[data-tc-att-x]').forEach((b) => {
      b.onclick = () => {
        const [gone] = pendingAtts.splice(Number(b.dataset.tcAttX), 1);
        try { URL.revokeObjectURL(gone?.localUrl); } catch { /* 已失效 */ }
        paintTcAtts();
      };
    });
  };

  const addTcAtts = (fileList) => {
    const files = [...(fileList ?? [])];
    if (!files.length) return;
    for (const f of files) {
      if (pendingAtts.length >= 8) { toast('一次最多带 8 个附件', 'error'); break; }
      pendingAtts.push({ file: f, name: f.name || '图片.png', size: f.size, mime: f.type || '', localUrl: URL.createObjectURL(f) });
    }
    paintTcAtts();
  };

  const clearTcAtts = () => {
    for (const a of pendingAtts) { try { URL.revokeObjectURL(a.localUrl); } catch { /* 已失效 */ } }
    pendingAtts = [];
    paintTcAtts();
  };

  $('tcAttach')?.addEventListener('click', () => $('tcFilePick').click());
  $('tcFilePick')?.addEventListener('change', () => { addTcAtts($('tcFilePick').files); $('tcFilePick').value = ''; });
  $('tcInput')?.addEventListener('paste', (e) => {
    const files = [...(e.clipboardData?.files ?? [])];
    if (files.length) {
      e.preventDefault();
      addTcAtts(files);
    }
  });

  /**
   * 提示语。**历史**：这里原来管着「便签 / 讨论 / 执行」三档下拉（2026-12-04 上午整体删掉：
   * 一个输入框配一个下拉、要人先想"我用哪种方式说话"，而「讨论」档服务端会盖成 plan 只读，
   * 无人审批下命令必然被拒 —— 员工要绕三四轮才反应过来，"报错像超时"）。
   * 晚上又按用户要求换回两个**动作键**（沟通 / 执行，抄宝螺）：动作不留在状态里，按哪个算哪个，
   * 所以这里只剩提示语，不再管档位。服务端仍认 note（老便签、老客户端），前端不再产生。
   */
  const paintMode = () => {
    const input = $('tcInput');
    if (!input) return;
    // 他在跑的时候提示语让位给"要打断就点停止生成"（跟对话页 setBusy 一个道理）；
    // 手机上不显示提示语（屏幕小，跟主聊天框同一把尺子）。
    // 键位一行明写（2026-12-04 起 Enter＝发沟通、Shift+Enter 换行）—— 回车换了含义就得说出来。
    input.placeholder = isNarrowPh() ? ''
      : liveRunId ? '他还在说…（要打断就点「停止生成」）'
      : replyTo ? '回复这个议题…（回车发送，Shift+回车换行）'
      : '跟他说点什么…（回车发送，Shift+回车换行）';
  };
  paintMode();

  /* ---------------- 权限（跟对话页输入框那颗同一套语义） ----------------
   * 2026-12-04 用户："加上权限控制，就像聊天输入框里的一样"。
   *
   * 与模型那颗同一个模式：**会话级覆盖**（conversations.sandbox），不动员工本身的默认；
   * 选回「跟随员工默认」= 收回，覆盖时下拉变色（`.elevated`）。
   * 差别只有清单来源：走 **执行人运行时** 那边的方言（claude 的 plan/acceptEdits/
   * bypassPermissions、codex 的 read-only/workspace-write/danger-full-access），
   * 就是员工详情页和对话页共用的那份 `sandboxItems` —— 别自己另编一套档名。
   *
   * 会话仍然是**懒建**的，落库时机与模型完全一样：有会话立刻 PUT；还没有就记在 `tcPerm`，
   * 随下一条评论交（服务端在建会话之后、派活之前写，见 routes/project.mjs 的 taskComments）。
   *
   * 只给"能派活的卡"：有执行人（数字员工）、不是派给群、不是流程卡 —— 与模型那颗同一条判据。
   */
  let tcPerm = String(conv?.conversation?.sandbox ?? '');
  let tcPermTouched = false; // 没动过 = 不往接口里塞 sandbox（免得把聊天面板设的覆盖冲掉）
  const buildTcPerm = () => {
    const mount = $('tcPermMount');
    if (!mount) return;
    mount.innerHTML = '';
    const persona = (S.personas ?? []).find((p) => p.id === task.assigneePersonaId);
    if (!persona || task.assigneeProjectId || task.flowTemplateId || task.flowRunId) return;
    const rt = (S.runtimes ?? []).find((x) => x.id === persona.runtime) ?? null;
    let items = [{ id: '', label: '跟随员工默认' }, ...sandboxItems(rt)];
    // 员工默认那档的**中文名**（运行时清单里没有它时退回全站动词表，别再吐裸 id）
    const labelOf = (id) =>
      (items.find((it) => it.id === id) ?? {}).label ?? SANDBOX_LABEL[id] ?? String(id ?? '');
    // 按钮上直接写员工默认的**实际档名**（对话页同一条规矩：是什么就展示什么）；
    // 「跟随员工默认」只留在清单里，当收回提权的入口。
    const realLabel = () => (persona.sandbox ? labelOf(persona.sandbox) : '未设置');
    // 覆盖值是别处设的、不在这个运行时清单里时也要留着 —— 不然按钮上是一片空白
    if (tcPerm && !items.some((it) => it.id === tcPerm)) {
      items = [...items, { id: tcPerm, label: labelOf(tcPerm) }];
    }
    const combo = createCombo({
      mount,
      items,
      value: tcPerm,
      search: false,
      buttonText: (id) => (id ? labelOf(id) : realLabel()),
      onChange: async (id) => {
        tcPerm = String(id ?? '');
        tcPermTouched = true;
        paint(combo.value());
        if (!convId) return; // 会话还没建：下一条评论带过去
        try {
          await api(`/api/conversations/${encodeURIComponent(convId)}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ sandbox: id || null }),
          });
        } catch (err) {
          toast(err.message, 'error');
        }
      },
    });
    /* 提权最大的风险是**忘了收回**（对话页那张注释写得很清楚）：覆盖时整颗变蓝 + 标题写明怎么收。 */
    const paint = (id) => {
      combo.el.classList.toggle('elevated', !!id);
      combo.el.title = id
        ? `这张卡的讨论单独设成了「${labelOf(id)}」—— 用完点这里选回「跟随员工默认」收回`
        : `员工默认（${realLabel()}）—— 想单独设就点开选`;
    };
    paint(combo.value());
    combo.el.classList.add('up'); // 往上弹（在输入区底部，往下弹会被切掉）
  };
  buildTcPerm();

  /* ---------------- 模型（跟对话页输入框那颗同一套语义） ----------------
   * 2026-12-04 用户："像是聊天输入框里那样，可以选模型"。
   *
   * 语义照抄对话页：**会话级覆盖**，选「跟随默认」= 收回，覆盖时下拉变色（`.elevated`）。
   * 差别只在会话是**懒建**的 —— 第一次发评论 / 传附件才 ensureExecConversation：
   *   · 已有会话（convId 有）：选完立刻 PUT，跟聊天面板一字不差，离开页面也留着；
   *   · 还没有：记在 `tcModel` 里，随下一条评论一起交（服务端在建会话之后、派活之前落库，
   *     见 routes/project.mjs 的 taskComments）—— 不这么做，第一条评论永远跑默认模型。
   *
   * 只给"能派活的卡"：有执行人（数字员工）、不是派给群、不是流程卡。
   * 便签不发给人、流程卡的状态归引擎，这两种情况挂个模型下拉只会让人以为它有用。
   * 表单加载时没有执行人 → 这根挂载点留空（发送时本来也会提示"先选执行人"）。
   */
  let tcModel = String(conv?.conversation?.model ?? '');
  let tcModelTouched = false; // 没动过 = 不往接口里塞 model（免得把聊天面板设的覆盖冲掉）
  const buildTcModel = async () => {
    const mount = $('tcModelMount');
    if (!mount) return;
    mount.innerHTML = '';
    const persona = (S.personas ?? []).find((p) => p.id === task.assigneePersonaId);
    if (!persona || task.assigneeProjectId || task.flowTemplateId || task.flowRunId) return;
    const FOLLOW = '跟随默认';
    let items = [{ id: '', label: FOLLOW }];
    let cliDefault = null;
    const labelOf = (id) => (items.find((it) => it.id === id) ?? {}).label ?? String(id ?? '');
    const combo = createCombo({
      mount,
      items,
      value: tcModel,
      search: true,
      placeholder: '搜模型…（id 或显示名）',
      empty: '没有匹配的模型',
      onChange: async (id) => {
        tcModel = String(id ?? '');
        tcModelTouched = true;
        paint(combo.value());
        if (!convId) return; // 会话还没建：下一条评论带过去
        try {
          await api(`/api/conversations/${encodeURIComponent(convId)}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model: id || null }),
          });
        } catch (err) {
          toast(err.message, 'error');
        }
      },
    });
    /* 按钮上直接写"实际会用哪个模型"（对话页同一条规矩：不悬停也要看得见）：
       覆盖 → 那个模型；没覆盖 → 员工的模型，员工也没绑 → 读回来的 CLI 默认。 */
    const paint = (id) => {
      const eff = id || String(persona.model ?? '').trim() || cliDefault || '';
      const followLabel = eff ? `${FOLLOW}：${eff}` : FOLLOW;
      if (items[0]?.id === '' && items[0].label !== followLabel) {
        items = [{ id: '', label: followLabel }, ...items.slice(1)];
        combo.setItems(items, true); // 保住当前值，别把选着的冲掉
      }
      combo.el.classList.toggle('elevated', !!id);
      combo.el.title = id
        ? `这张卡的讨论单独用「${id}」—— 可以换，或选回「${FOLLOW}」收回`
        : `${FOLLOW}${eff ? `（跑的是 ${eff}）` : '（CLI 自己的默认模型）'}`;
    };
    paint(combo.value());
    combo.el.classList.add('up', 'right'); // 贴着输入区底部 / 右缘，别往窗口右边探出去
    try {
      const d = await readModelList(persona.runtime);
      const list = d.models ?? [];
      const cur = combo.value();
      const next = [{ id: '', label: FOLLOW }];
      // 当前值不在清单里也留着（清单可能只是一时读不到）——跟对话页同一处理
      if (cur && !list.some((m) => m.id === cur)) next.push({ id: cur, label: `（清单里没有）${cur}` });
      next.push(...modelItems(list));
      items = next;
      cliDefault = d.defaultModel ?? null;
      combo.setItems(items);
      paint(combo.value());
    } catch (err) {
      combo.el.title = `取不到模型清单（${err.message}）`;
    }
  };
  void buildTcModel();

  /**
   * 回复 = **输入框原地停靠**（2026-10-24 重做，照 GitHub 会话 / YouTube / Discord 的规矩）：
   * 点哪条议题的「回复」，整个输入框（附件、档位、发送一起）就搬进那条议题下面 ——
   * 在哪回复就在哪输入，"在回哪条"这件事靠位置本身表达。
   * 原来的「回复到」下拉整个废了：议题一多，条目全是"时间 + 截断的一行字"，认不出哪条是哪条（用户实测）。
   * 停靠期间底部留一颗「＋ 新议题」幽灵按钮当回路；横幅上的 ✕ 或 Esc 取消回复，输入框回到底部。
   */
  const topicTitleOf = (id) => {
    const m = (conv?.messages ?? []).find((x) => x.id === id);
    return String(m?.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
  };

  // 输入框回到底部（"新议题"位）：搬回 .tc-main 末尾（幽灵按钮之前），摘掉停靠样式与高亮
  const homeComposer = () => {
    const composer = $('tcComposer');
    const ghost = $('tcNewTopic');
    if (!composer) return;
    const main = composer.closest('.tc-main');
    if (main && ghost && composer.parentElement !== main) main.insertBefore(composer, ghost);
    composer.classList.remove('inline');
    if (ghost) ghost.hidden = true;
    const banner = $('tcReplyBanner');
    if (banner) banner.hidden = true;
    $('tcThreads')?.querySelectorAll('.tc-topic.is-replying').forEach((el) => el.classList.remove('is-replying'));
  };

  // 输入框停靠到正在回复的议题下面：回复区先展开、搬家、亮横幅、把目标滚进视野
  const dockComposer = () => {
    const composer = $('tcComposer');
    if (!composer) return;
    const threads = $('tcThreads');
    const topicEl = replyTo ? threads?.querySelector(`[data-topic="${CSS.escape(replyTo)}"]`) : null;
    if (!replyTo || !topicEl) { homeComposer(); return; }
    // 点了「回复」就是想接着聊这条：手动收起过的也弹开，并记住展开态（重画后还原靠 openTopics）
    openTopics.add(replyTo);
    collapsedTopics.delete(replyTo);
    const det = topicEl.querySelector('details.tc-replies');
    if (det) det.open = true;
    if (mbTC) {
      /*
       * 手机**不搬家**：输入框吸在底部（拇指够得着），搬进议题里的话键盘一弹、
       * 那条议题顶到屏幕外，输入框也被顶得看不见。"在回哪条"交给横幅 + 议题高亮。
       */
      const banner = $('tcReplyBanner');
      if (banner) {
        banner.hidden = false;
        const t = $('tcReplyBannerText');
        if (t) t.textContent = `回复：${topicTitleOf(replyTo) || '这个议题'}`;
      }
    } else {
      const body = topicEl.querySelector('.tc-topic-body');
      if (body && composer.parentElement !== body) body.appendChild(composer);
      composer.classList.add('inline');
      const ghost = $('tcNewTopic');
      if (ghost) ghost.hidden = false;
      const banner = $('tcReplyBanner');
      if (banner) {
        banner.hidden = false;
        const t = $('tcReplyBannerText');
        if (t) t.textContent = `回复：${topicTitleOf(replyTo) || '这个议题'}`;
      }
    }
    threads?.querySelectorAll('.tc-topic.is-replying').forEach((el) => el.classList.remove('is-replying'));
    topicEl.classList.add('is-replying');
    topicEl.scrollIntoView({ block: 'nearest' }); // 已在视野内就不动
  };
  const syncReplyDock = () => { replyTo ? dockComposer() : homeComposer(); };

  const scrollThreads = () => {
    // 手机：讨论流在抽屉里，要滚的是抽屉的滚动区（#tcThreads 自己不滚，scrollTop 设了也不动）；
    // 桌面：讨论区就在页面流里，滚它自己。
    const box = (mbTC ? $('tcSheetBody') : null) ?? $('tcThreads');
    if (box) box.scrollTop = box.scrollHeight;
  };

  // 点「回复」/ 取消回复时刷新提示语 —— 直接复用 paintMode（2026-12-04 修：这里原来调
  // `placeholderText()`，那是三档下拉时代的旧函数，删档位时一起没了 → 一点「回复」就
  // ReferenceError，回复停靠也白搭。`placeholderText` 在当时是"按档位拼提示语"的角色，
  // 现在提示语只跟「在不在跑 / 是不是在回复」有关，paintMode 就是它的唯一入口）。
  const setReplyPlaceholder = () => paintMode();

  const wireReplyButtons = () => {
    $('tcThreads')?.querySelectorAll('[data-reply]').forEach((btn) => {
      btn.onclick = () => {
        replyTo = btn.dataset.reply;
        syncReplyDock();
        setReplyPlaceholder();
        $('tcInput')?.focus();
      };
    });
  };

  const clearReply = () => {
    replyTo = null;
    syncReplyDock();
    setReplyPlaceholder();
  };
  $('tcReplyUndock')?.addEventListener('click', () => {
    clearReply();
    $('tcInput')?.focus();
  });
  // Esc 取消回复（Discord 那套）：草稿留着，只是不再挂在哪条议题下
  /* Enter ＝ 发「沟通」（宝螺口径，2026-12-04 用户要求）：回车只走最轻的那个动作 ——
     张嘴说话、不动手；真要他动手得自己去点「执行」（那一下才按左边的权限档真跑）。
     于是 Shift+Enter 才是换行（跟主聊天输入框同一条规矩，人的手不用重新学）。 */
  $('tcInput')?.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && replyTo) { e.stopPropagation(); clearReply(); return; }
    if (e.key !== 'Enter' || e.shiftKey) return;
    // 中文输入法选词/上屏的那个回车不能当发送（Chrome 给 isComposing，旧内核给 229）
    if (e.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    // 跑着的时候没有"发沟通"这回事（沟通键都收起来了）—— 说清楚，别让人以为发出去了
    if (liveRunId) { toast('他还在跑 —— 等他回完，或者点「停止生成」'); return; }
    void sendText(false);
  });
  $('tcNewTopic')?.addEventListener('click', () => {
    clearReply();
    $('tcInput')?.focus();
  });
  syncReplyDock();
  wireReplyButtons(); // 首屏那批「回复」按钮也要接上 —— 漏了这行，点了没反应（2026-10-18 实测踩过）

  /* ↓↓↓ 这些委托**必须挂在 host.innerHTML 之后**（上面才把新 #tcThreads 放进文档）。
     提前挂 = 挂在旧节点/null 上，页面怎么点都没反应 —— 2026-10-30 重跑哑弹的根因。 */
  // 折叠开关：点击 summary 后 details.open 已被浏览器切换，这里同步记下"用户展开/收起过哪些议题"，
  // 供下一次重画还原（收起过的不再被自动展开抢回去）。用 click 委托（details 的 toggle 事件不冒泡，得靠 click）。
  $('tcThreads')?.addEventListener('click', (e) => {
    const d = e.target.closest?.('details.tc-replies');
    if (!d) return;
    const id = d.dataset.replies;
    if (d.open) { openTopics.add(id); collapsedTopics.delete(id); }
    else { openTopics.delete(id); collapsedTopics.add(id); }
  });
  // 重跑按钮是画在讨论区行里的，页面随时重画 —— 委托到容器上，别逐个绑
  $('tcThreads')?.addEventListener('click', (e) => {
    const btn = e.target.closest?.('[data-rerun]');
    if (!btn) return;
    e.preventDefault();
    const topicId = btn.closest('.tc-topic')?.dataset.topic ?? null;
    rerunTask(topicId).catch((err) => toast(err.message, 'error'));
  });

  const refreshThread = async () => {
    if (!convId) return;
    if (stale()) return; // 换卡/重画后这就是上一张页面的迟到回调：讨论区是全局 id，写下去就是击穿
    try {
      const d = await api(`/api/conversations/${encodeURIComponent(convId)}`);
      if (stale()) return; // 拉数据的这会儿换了页：到手的内容作废，别往新卡脸上糊
      conv = d;
      paintCmtBadge(d);   // 新到的议论要反映到导航栏角标上（抽屉可能正好收着）
      const box = $('tcThreads');
      if (!box) return;
      // 输入框若停靠在议题里，先搬回底部 —— 不然下面的 innerHTML 重建会把它连草稿一起销毁
      homeComposer();
      box.innerHTML = threadsHtml(d);
      wireReplyButtons();
      syncReplyDock(); // 再停靠回去（回复横幅、议题高亮一起补上）
      // 他还在跑 → 把进度卡挂回去（2026-10-30 用户："他停下来了" —— 其实是重画把它冲掉了，
      // stream 还活着、一直在往那块（已脱文档的）DOM 里写，挂回去内容一条不少）
      if (liveRunId && liveEl && !liveEl.isConnected) {
        const topics = box.querySelectorAll('.tc-topic');
        const host = topics.length
          ? topics[topics.length - 1].querySelector('[data-replies]') ?? box
          : box;
        host.appendChild(liveEl);
        const det = liveEl.closest?.('details.tc-replies');
        if (det) det.open = true;
      }
    } catch { /* 拉不到就保持原样，别把页面弄炸 */ }
  };

  /**
   * 两颗动作键 ↔ 一颗「停止生成」（2026-10-29 用户："在生成时，发送变成停止生成"；
   * 2026-12-04 换成沟通/执行两颗后这条规矩不变）。
   *
   * 跑着的时候**只留一颗键**：沟通收掉（服务端本来也会 409 忙），执行原地变成「停止生成」。
   * 一眼只有一个能点的键 —— 这正是当初把「停止生成」并进发送键的理由，别在换按钮时又拆回去。
   */
  const syncStop = () => {
    const chat = $('tcSendChat');
    const run = $('tcSendRun');
    if (chat) chat.classList.toggle('is-hidden', !!liveRunId);
    if (run) {
      run.classList.toggle('stopping', !!liveRunId);
      run.textContent = liveRunId ? '停止生成' : '执行';
      run.title = liveRunId ? '掐掉这一轮（他已经说出来的话会留着）' : '执行：让他动手 —— 按左边那个权限档跑';
    }
    const input = $('tcInput');
    if (input && input !== document.activeElement) {
      // 不抢正在打字的焦点框：只在没在打字时换提示语（打字中的草稿不受影响）
      paintMode();
    }
    const hint = $('tcHint2');
    // 输入框下的「一次只跑一条」说明整体撤掉（2026-12-10 用户要求）。
    if (hint) hint.textContent = '';
  };

  /** 正在发（上传附件 / 等接口回包）时两颗都按不动 —— 别让人连点两下发出两条 */
  const setSendBusy = (busy) => {
    for (const id of ['tcSendChat', 'tcSendRun']) {
      const b = $(id);
      if (b) b.disabled = busy;
    }
  };

  /**
   * 这一轮运行（停止按钮要用它的 id —— 光知道"忙不忙"是停不掉的，跟主聊天页的 chatRunningId 一个道理）。
   *
   * ⚠️ 是"停止"，不是"暂停"：底层 runtime 都是一次性子进程，没有暂停/续跑这回事。
   *    停掉的是**这一轮**，不是这个人 —— 会话、上下文、卡片都还在，再说一句就能接着办。
   */
  const abortRun = async () => {
    const rid = liveRunId;
    if (!rid) return;
    // 先让界面立刻停下（点完就见效，不等后端回调）—— 跟主聊天页 stopChatRun 一个做法
    liveRunId = null;
    syncStop();
    if (!stale()) $('tcHint2') && ($('tcHint2').textContent = '已停下（他说过的话留着）。');
    stream?.close?.();
    stream = null;
    if (liveTick) { clearInterval(liveTick); liveTick = null; }
    try {
      await api(`/api/runs/${encodeURIComponent(rid)}/abort`, { method: 'POST' });
    } catch (e) {
      toast(e.message, 'error');
    }
    await refreshThread(); // 里面自带 stale 守卫：人已经换卡就不写
    // 收尾后卡片状态会落到「已阻塞」那一档 —— 右栏和页头跟着刷一次
    api(`/api/projects/tasks/${encodeURIComponent(taskId)}`)
      .then((d) => { if (d?.task) { task = d.task; refreshHeader(); } })
      .catch(() => { /* 取不到就等下次刷新 */ });
  };

  /**
   * 接实时流：**一个气泡里追加分块**（跟主聊天页 `attachStream` 一个写法），
   * 收尾后从库里重画 —— 流式气泡是临时的，库里那份才是完整的。
   * 落点：正在回复的那个议题的回复区里；不知道是哪个议题（比如改状态开的工、或刷新后接上）就落在
   * **最后一条议题**下面 —— 绝不能落到列表末尾，那样看着像他另开了一条新评论（2026-10-18 用户指出）。
   *
   * 2026-10-29 用户："这里只看到嘉辉在跑，看不到是不是卡了。对话里的那一套搬过来用" ——
   * 原来讨论区只有一个三个点的 typing 气泡；现在换成和对话页**同一块运行进度卡**
   * （run-progress-card.mjs）：阶段 + 第几步 + 总用时、最近动作、卡住了把「停止生成」摆到眼前。
   */
  const attach = (runId, topicId = replyTo, startedAt = null, lastEventAt = null) => {
    if (!runId || stream || stale()) return; // 过期页面的实时气泡不许往现役页面的讨论区里塞
    liveRunId = runId; // 有这一轮在跑 → 露出「停止生成」
    syncStop();
    const id = 'tcLive-' + runId;
    // 落点三查（2026-10-30 用户："回复挂载在另外一个位置"）：
    //   ① topicId 正好是议题头 → [data-replies] 直接命中；
    //   ② topicId 是议题里某条消息（或被服务端拍平前的原话）→ 按 data-mid 反查所在议题；
    //   ③ 都查不到（开工说明这种被摘掉的锚）→ 兜底最后一个议题。
    let host = null;
    if (topicId) {
      const threads = $('tcThreads');
      host = threads?.querySelector(`[data-replies="${CSS.escape(topicId)}"]`) ?? null;
      if (!host) {
        const mid = threads?.querySelector(`[data-mid="${CSS.escape(topicId)}"]`);
        host = mid?.closest('.tc-topic')?.querySelector('[data-replies]') ?? null;
      }
    }
    if (!host) {
      const topics = $('tcThreads')?.querySelectorAll('.tc-topic');
      host = topics?.length ? topics[topics.length - 1].querySelector('[data-replies]') : null;
    }
    // 回复区是折叠的 details 时，先展开 —— 不然 live 气泡塞进折叠区里看不见
    if (host?.matches?.('details.tc-replies') && !host.open) {
      host.open = true;
      if (topicId) openTopics.add(topicId);
    }
    host = host || $('tcThreads');
    host?.insertAdjacentHTML(
      'beforeend',
      `<div class="tc-cmt live" id="${id}">
        ${smAvatar(whoName, '', personaByName(whoName))}
        <div class="tc-cmt-main"><div class="tc-cmt-meta"><b>${esc(whoName)}</b><span class="dim">工作中…</span></div>
        <div class="tc-cmt-text"></div></div></div>`,
    );
    liveEl = document.getElementById(id); // 记住这块气泡：讨论区每次重画都要靠它挂回去
    scrollThreads();
    const body = document.querySelector('#' + id + ' .tc-cmt-text');
    /*
     * 原生画法（2026-12-11）：跟聊天页同一个开关（S.replyMode）—— 不建进度卡、
     * 不挂每秒计时；工具 $ 行与正文即时落进这块，见 run-live.mjs。
     */
    const nativeUi = S.replyMode === 'native';
    // 进度卡和对话页同一套；打断统一走「执行」键（跑着时原地变「停止生成」，见 abortRun）
    // lastEventAt：打开时正好在跑的那条路（见下面 attach 的调用方），空闲时长按服务端记的算
    const card = nativeUi ? null : createProgressCard({ startedAt, lastEventAt });
    if (card) body?.appendChild(card.el);
    /*
     * 直播回话状态机跟聊天页**共用一份**（run-live.mjs，2026-11-09 英文运行实报收口）：
     * 讨论区以前把每个 text 事件当正文一段段 add 进来 —— 英文 agent 每调一次工具"解说"一句，
     * 进度胶囊下面堆出十几段中间话（用户实拍："单气泡刷进行时的设计不管用了"）。
     * 现在跑着的时候只留那一行日志，中间话在"又来了工具"时作废，收尾时才把真正的回复
     * 顶掉日志行落进来 —— 跟主聊天页一个行为。
     */
    const live = createLiveAnswer({
      card,
      host: body,
      render: renderMarkdown,
      native: nativeUi,
      onScroll: scrollThreads,
    });
    scrollThreads();
    const add = (cls, text, asHtml = false) => {
      const d = document.createElement('div');
      d.className = 'step ' + cls;
      if (asHtml) d.innerHTML = text; else d.textContent = text;
      body?.appendChild(d);
      scrollThreads();
    };
    const finishUp = () => {
      // 自家资源先清干净（定时器/流），**再**对代次 —— 人已经换卡的话，下面的 DOM 写入
      // （refreshThread / refreshHeader）全是往新卡页面上糊旧卡内容（2026-11-09 击穿事故的根因）
      if (liveTick) { clearInterval(liveTick); liveTick = null; }
      stream?.close?.();
      stream = null;
      liveRunId = null; // 这一轮结束了 → 收起「停止生成」
      liveEl = null;    // 气泡跟着这一轮作废（下一轮 attach 会造新的）
      syncStop();
      if (stale()) return;
      refreshThread();
      // 跑完卡片状态会收成「待验收」—— 页头那颗 pill 跟着刷一下（不重画整页，评论草稿不丢）
      api(`/api/projects/tasks/${encodeURIComponent(taskId)}`)
        .then((d) => { if (d?.task) { task = d.task; refreshHeader(); } })
        .catch(() => { /* 取不到就等下次刷新 */ });
    };
    if (card) liveTick = setInterval(() => card.paint(), 1000);
    stream = streamRun(runId, {
      // 每个原始事件喂给进度卡：走到哪一步、多久没动静、是不是卡住了，全靠它
      onEvent: (evt) => { live.applyEvent(evt); card?.applyEvent(evt); },
      onText: (chunk) => live.pushText(chunk),
      // 通道类（重连中）不落成回话里的红字 —— live 里那条会随恢复自己消失（见 chat.mjs 同处注释）
      onRunError: (msg) => {
        if (CHANNEL_FAIL_RE.test(String(msg ?? ''))) return;
        live.enterAnswer(); add('bad', '· ' + firstMeaningfulLine(msg)); card?.paint();
      },
      onDone: (evt) => {
        // 真正的回复先落进这一块（顶掉日志行），随后 refreshThread 从库里重画
        live.flushPending();
        // 先把"完成/停止/失败 + 总用时"定格一帧，再由 refreshThread 从库里重画
        card?.finish(evt.status);
        finishUp();
      },
      onReconnect: () => refreshThread(),
    });
    // 弹窗那条路：记到模块级，openTaskCardDialog 关弹窗时掐掉
    // （不掐的话它还在后台收消息，往一个已经从文档里摘掉的 DOM 里写）
    if (dlg) tcDlgStream = stream;
  };
  if (runningRun) attach(runningRun.id, null, runningRun.startedAt, runningRun.lastEventAt); // 打开时正好在跑 → 接上，不等刷新

  /**
   * 发一条评论。`asRun` 决定**这一条**是哪个动作（不是模式，发完不留状态）：
   *   · false（默认，点「沟通」）= 只聊：服务端盖 `plan` 只读，他能看能答，但改不了文件、
   *     跑不了命令 —— 左边的权限档对这条不管用（程序化约束优先，见 routes/project.mjs）；
   *   · true（点「执行」）= 动手：按左边的权限档真的去干。
   * 原来这里是写死的 'execute'（三档下拉删掉之后只剩一种语义），现在多回一个动作。
   */
  const sendText = async (asRun = false) => {
    const text = $('tcInput').value.trim();
    if (!text && !pendingAtts.length) return;
    if (attSending) return;
    // 团队协作的卡（群那行有值）也不再拦"先选执行人"—— 点发送会吃到服务端那句
    // 「往来在群里跟群助手说」的 400，比前端替服务端撒谎强。
    if (!whoCombo.value() && !groupCombo?.value()) {
      // 还没发起的流程卡没有执行人可讨论（右边只有「（由流程执行）」一项）——
      // 照着老文案叫他"选执行人"等于指路指到死胡同。
      toast(flowOnly
        ? `这张卡由流程「${flowName}」执行 —— 等它发起后，去流程实例里跟当前经办人往来`
        : isNarrowPh()
          ? '先指定一个执行人 —— 评论区是跟他讨论的'
          : '先在右边选一个执行人 —— 评论区是跟他讨论的');
      return;
    }
    const mode = asRun ? 'execute' : 'discuss';
    const parentId = replyTo;
    // 真人执行的卡（2026-10-31）：没有员工会话，评论区这条链路走不通 —— 直说，别让服务端的报错来代言
    const whoVal = String(whoCombo.value());
    if (whoVal.startsWith('u:')) {
      toast('这张卡派给了真人 —— 评论区是跟数字员工讨论的；要让员工接手，把执行人改成他');
      return;
    }
    // 团队协作的卡（2026-11-09 两行分开展示后 whoCombo 上不再有群）：评论区走不通，
    // 直说别让服务端代言 —— 也别把空 personaId 落库（那会把群那维一并清掉）。
    if (!whoVal && groupCombo?.value()) {
      toast('这张卡是团队协作（派给项目团队）—— 往来在团队会话里跟协调人说；卡评论区只留给指定了执行人的卡');
      return;
    }
    let sent = false;   // 真发出去了没有：决定收尾是"收键盘"还是"留着改"
    $('tcInput').disabled = true;
    setSendBusy(true);
    try {
      // 刚在右边选的人可能还没点「保存」：先落库，否则服务端会说"先指定执行人"。
      if (task.assigneePersonaId !== whoVal) {
        const saved = await api(`/api/projects/tasks/${encodeURIComponent(taskId)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ personaId: whoVal }),
        });
        task.assigneePersonaId = saved?.task?.assigneePersonaId ?? whoVal;
      }
      // 附件先逐个上传：第一次会懒建工单会话，返回的 conversationId 之后直接复用
      let atts = null;
      const pending = pendingAtts;
      if (pending.length) {
        attSending = true;
        try {
          atts = [];
          for (const a of pending) {
            const d = await api(`/api/projects/tasks/${encodeURIComponent(taskId)}/files?name=${encodeURIComponent(a.name)}`, {
              method: 'POST',
              headers: { 'Content-Type': a.mime || 'application/octet-stream' },
              body: a.file,
            });
            convId = d.conversationId ?? convId;
            atts.push({ name: d.file.name, stored: d.file.stored, size: d.file.size, mime: d.file.mime });
          }
        } catch (err) {
          toast(`附件没传上去：${err.message}`, 'error');
          return;
        } finally {
          attSending = false;
        }
      }
      const r = await api(`/api/projects/tasks/${encodeURIComponent(taskId)}/comments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text, parentId, mode, atts,
          // 模型 / 权限：只在人动过这几颗下拉时才带 —— 没动过就一个字节都不发，
          // 免得把聊天面板里给这段会话设的覆盖冲回默认（服务端是"给了就写"）
          ...(tcModelTouched ? { model: tcModel || null } : {}),
          ...(tcPermTouched ? { sandbox: tcPerm || null } : {}),
        }),
      });
      if (stale()) return; // 等回包的这会儿人换卡了：评论已发出（不丢），但界面别再动新卡的输入框/讨论区
      convId = r.conversationId ?? convId;
      $('tcInput').value = '';
      clearTcAtts();
      // 发完就退出回复态、回到底部（2026-10-24 用户拍板：发完还挂着"回复：xxx"看着像出了问题；
      // X / YouTube / Reddit / Discord 发完回复也都回到默认态）。想接着聊就再点那条的「回复」——
      // 折叠条带着最新回复预览、点开自动展开，回去的成本很低。
      clearReply();
      await refreshThread();
      // 新开的议题：他这次的回复要落进**我刚发的那条**下面（服务端也是这么挂 parentId 的）。
      // 落点优先用新评论自己的 id —— 分组可能把它归进已有线程（回复被服务端拍平到开工说明时），
      // attach 会按 data-mid 反查它实际落在哪个议题，进度卡就跟到哪（2026-10-30 用户："回复挂载在另外一个位置"）
      if (r.runId) attach(r.runId, r.message?.id ?? parentId ?? null);
      sent = true;
    } catch (e) {
      // 400/409 的原因要原样说出来（比如"他还在跑上一条"）
      toast(`没发出去：${e.message}`);
    } finally {
      // 过期页面别碰输入框 —— $() 拿到的是新卡页面的节点，focus() 会抢新页的焦点
      if (!stale()) {
        $('tcInput').disabled = false;
        setSendBusy(false);
        if (sent) {
          /* 发完就收键盘、回单行态（2026-11-06 用户口径）：评论发出后画面该是评论区本体，
             不该还支着键盘跟一张展开的输入卡。先 blur 收键盘，再显式回单行（blur 那条
             120ms 的兜底看到 !expanded 会自己跳过，不会打架）。 */
          $('tcInput').blur();
          tcCompact();
          // 收起后抽屉变回 78% 高、列表换了尺寸 —— 滚到最新一条，刚发的那句就在眼前
          requestAnimationFrame(scrollSheetBottom);
        } else {
          // 没发出去（校验没过 / 接口报错）：焦点留在输入框，改完能直接再发
          $('tcInput').focus();
        }
      }
    }
  };
  // 两颗动作键（2026-12-04）：沟通 = 只聊（discuss / 只读），执行 = 动手（execute / 按右边权限档跑）。
  // 跑着时沟通收掉、执行原地变成「停止生成」—— 判 stopping 而不是判 liveRunId，跟以前那条一致。
  // 还没发起的流程卡没有输入条（发起台形态，2026-11-08），这两颗键不存在 —— 必须守一下。
  const tcChatBtn = $('tcSendChat');
  const tcRunBtn = $('tcSendRun');
  if (tcChatBtn) tcChatBtn.onclick = () => sendText(false);
  if (tcRunBtn) tcRunBtn.onclick = () => (tcRunBtn.classList.contains('stopping') ? abortRun() : sendText(true));

  // 页面要被换掉 / 弹窗要关时，这里原来挂过"点别处收起档位菜单"的监听（档位已去掉，见上）
}



/**
 * **全局任务看板**：所有项目的活铺在同一张看板上。
 *
 * 入口两个（2026-12-04 起）：rail 的「任务」（一级栏 nav = 'tasks'，主入口，高频）与
 * 工作台宫格里那块「任务」磁贴（手机上 rail 是隐藏的，宫格是唯一入口）。
 *
 * 它跟项目看板是**同一张看板**（共用 `openBoardPage`），只是 `project = null`：
 * 数据取 `/api/tasks`、卡片上多一枚「哪个项目」的标签、列头「＋」建卡时要选项目。
 * 服务端那边 `allTasks()` 与 `projectTasks()` 也共用 `board()` —— 同一套行、同一套列。
 */
export async function openTaskBoard() {
  setRoute('taskBoard');
  const view = $('pluginView');
  view.classList.add('kb-page'); // 跟项目看板一样满屏（同一套 CSS）
  document.body.classList.add('no-list'); // 看板是满屏页，左栏收掉（直接调进来时 setNav 不一定跑过）
  S.boardAll = true;             // 位置记忆：刷新回到全局面板
  S.projectId = null;
  S.projectList = false;
  S.plugin = null;               // 它不是插件，别让插件那条路抢走位置
  savePlace();

  await openBoardPage({ project: null });
}



/** 看板的一列：列头（名字 + 张数 + ＋）+ 卡片；空列也画出来，写「无任务」 */
export function kbColumn(col) {
  /*
   * 只有「想法」「待办」两列的列头给「＋」建卡（2026-10-27 用户："每个面板都能创建任务，
   * 是不是改成只有想法能创建任务更好一些" → 定成想法 + 待办）：
   *   · 想法 = 收集箱（默认落点，不派活）；
   *   · 待办 = 决定做了的排队区（指派人就开跑，所以要人明确选这一列）；
   *   · 进行中及之后的列（进行中 / 待验收 / 已阻塞 / 失败 / 已完成 / 已取消）里的卡都是
   *     **状态流转的产物**，直接在那儿建卡没有语义，还容易建出"已完成"的新卡。
   * 流程卡、仓库值班卡、员工建的卡不走这个入口，照常生成。
   */
  const canAdd = col.key === 'idea' || col.key === 'todo';
  return `<section class="kb-col ${esc(col.key)}" data-kb-col="${esc(col.key)}">
    <header class="kb-col-head">
      <span class="kb-dot"></span><b>${esc(col.label)}</b>
      <span class="kb-count">${col.count}</span>
      ${col.hint ? `<span class="kb-hint">${esc(col.hint)}</span>` : ''}
      ${canAdd ? `<button class="kb-add" type="button" data-kb-add="${esc(col.key)}" title="在这一列新建任务">＋</button>` : ''}
    </header>
    <div class="kb-cards">
      ${col.cards.length ? col.cards.map(kbCard).join('') : '<div class="kb-empty">无任务</div>'}
    </div>
  </section>`;
}



/**
 * 一张任务卡：来源标出来、执行人写清楚。
 *   · 流程卡 → 那条实例；聊天卡 → 那个会话；手工卡 → 那个会话（没派活就没地方可去）
 *   · **手工卡可以拖到别的列**（改状态）—— 看板上最自然的手势，跟同类产品一致
 */
/** PR 联动（2026-10-17）：卡片上那枚「PR #n 开着/已合并」小标签；没关联 PR 就什么都不画 */
export function prPillOf(r) {
  if (!r?.pr) return '';
  const text = r.pr.state === 'merged' ? '已合并' : r.pr.state === 'closed' ? '已关闭' : '开着';
  return `<span class="kb-tag pr" title="关联的 Pull Request">PR #${r.pr.number} ${text}</span>`;
}



export function kbCard(r) {
  /*
   * 「本地卡」= 存在 project_tasks 里的那些：手工建的（`manual`）与**仓库值班写进来的**（`repo`）。
   * 同一族：都能拖（**拖到哪一列就是人给的指令**）、都能删（＝忽略）。
   * 流程卡与聊天卡的状态归平台管，拖不动。
   */
  const local = r.source === 'manual' || r.source === 'repo' || r.source === 'backfill';
  const jump = r.source === 'flow'
    ? `data-kb-flow="${esc(r.flow_id)}" data-kb-tpl="${esc(r.template_id || '')}"`
    : r.conversation_id
      ? `data-kb-conv="${esc(r.conversation_id)}"`
      : '';
  const drag = local
    ? `draggable="true" data-kb-manual="${esc(r.manual_id)}"`
    : '';
  // 本地卡多一颗删除（拖错了、建错了、不想管了要能撤）
  const del = local ? `<button class="kb-del" type="button" data-kb-del="${esc(r.manual_id)}" title="删掉这张卡">×</button>` : '';
  // 全局面板的行才带 project_name（项目看板的行服务端已经摘掉了）——
  // 站在全局看，第一眼要知道的就是"这是哪个项目的活"
  const proj = r.project_name
    ? `<span class="kb-tag proj" title="属于哪个项目">${esc(r.project_name)}</span>`
    : '';
  const srcCls = r.source === 'chat' ? ' chat' : r.source === 'repo' ? ' repo' : local ? ' manual' : '';
  return `<article class="kb-card ${local ? 'manual' : ''}" ${jump} ${drag}${local ? ` data-kb-open="${esc(r.manual_id)}" tabindex="0"` : ''} data-col="${esc(r.col)}"${r.created_by_user_id ? ` data-created-by-user="${esc(r.created_by_user_id)}"` : ''} title="${esc(r.note || '')}">
    <div class="kb-card-top">
      ${proj}<span class="kb-tag${srcCls}">${esc(r.source_text)}</span>${prPillOf(r)}
      <span class="kb-state">${esc(statusText(r.status))}</span>
      ${del}
    </div>
    <div class="kb-card-title">${esc(r.task)}</div>
    <div class="kb-card-foot"><span class="kb-who">${esc(r.assignee)}</span><span>${esc(r.at)}</span></div>
  </article>`;
}



/**
 * 新建手工任务的弹窗（参照同类产品 的「＋」那个框）。
 *
 * 只有标题是必填。执行方式三选一（2026-10-26 两选一，2026-11-09 加团队协作）：
 *   · 派给人：选了执行人就能勾「创建后立即开始工作」——那会**真的派活**
 *     （发到他的 1:1 会话，工作目录是这个项目），所以框里明写出来，别让人意外；
 *   · 团队协作：选一个群（群助手是项目经理的群），卡派进群聊里执行 ——
 *     群助手承接、拆子卡；勾了「立即开始」且不是「想法」就建卡即派进群；
 *   · 由流程执行：选一条**已发布**的流程，卡建完立刻发起一条实例、卡绑住它（flowRunId）。
 *     这种情况下状态不是「想法」就一定会发起，所以那个勾是锁死的（见 syncStart 的注释）。
 *
 * `project` 为 null = **从全局面板点的「＋」**：那一页没有"当前项目"，
 * 手工卡又必须挂在某个项目下（服务端 `createProjectTask` 要 project），
 * 所以弹窗里多一个项目下拉，让人先挑一个。
 */
export function taskDialog(project, colKey, opts = {}) {
  /*
   * 新建与编辑**共用这一个弹窗**（2026-12-04 用户："新建和编辑咋还不一致呢"）。
   *
   * 传 `opts.task` = 编辑已有卡：两栏骨架、状态 / 执行方式 / 执行对象三格、页脚位置
   * 全部一模一样，只换三处 ——
   *   ① 抬头写「编辑任务」；
   *   ② 「关联项目」建好就换不了（PATCH 没有换项目这回事），照原位置摆一行只读；
   *   ③ 提交走 PATCH，并回调 onSaved 让列表重画。
   * 不另写一份窄弹窗：两份表单各写一遍，字段迟早对不上 —— 这次就是。
   */
  const task = opts.task ?? null;
  const editing = !!task;
  const onSaved = opts.onSaved ?? null;
  const dlg = document.createElement('dialog');
  dlg.id = 'taskDlg';
  // 老库里有中文状态存量的卡（迁移前建的）：反查成码，别让下拉停在第一项上骗人
  const curStatus = editing
    ? (Object.keys(COL_STATUS).find((k) => k === task.status || statusText(k) === statusText(task.status)) ?? 'todo')
    : null;
  const status = curStatus ?? COL_STATUS[colKey] ?? '待办';
  const projects = S.projects ?? [];
  /*
   * 流程卡（已发起 / 已定为流程执行 / 流程某一步的档案卡）：状态和执行方式归流程引擎，
   * 服务端 updateProjectTask 直接拒。编辑时这三格锁成只读 —— 摆一个点了必报错的下拉，
   * 比不摆更糟。标题、描述照常能改（服务端也放）。
   */
  const flowLocked = editing
    && (!!task.flowRunId || !!task.flowTemplateId || String(task.sourceKey ?? '').startsWith('flow:'));
  /*
   * 项目 / 执行人**都换成可搜索的下拉**（全站公共组件 createCombo）——
   * 项目一多、数字员工一多，原生 select 只能一格一格翻，搜不了。
   * 状态那格只有 6 个固定值，继续用原生 select。
   */
  /*
   * 两栏风（2026-11-11 用户：照「新建定时任务」弹窗改成左右两栏）：
   * 左 = 要**写**的（任务标题 + 描述，描述撑满高度）；右 = 要**选**的（状态 / 执行方式 /
   * 执行对象 / 关联项目），竖着排、每格带字段名。骨架直接复用 .sch-cols 那套
   * （定时任务弹窗的注释见 style.css dialog.sch-dlg 一节），字段接线（各 *Mount id）不变。
   */
  const pick = editing
    // 编辑：项目在卡上是定死的 —— 照新建的位置摆一行只读（空着反而让人找"是不是漏了"）
    ? `<label>关联项目</label><span class="tk-static">${esc(project?.name ?? NO_PROJECT_LABEL)}</span>`
    : !project
      ? '<label>关联项目</label><span id="tkProjMount"></span>'
      : '';
  dlg.innerHTML = `
    <form method="dialog">
      <b class="tk-crumb">${project ? `${esc(project.name)} › ` : ''}${editing ? '编辑任务' : '手动创建'}</b>
      <div class="sch-cols">
        <div class="sch-left">
          <label>任务标题</label>
          <input id="tkTitle" placeholder="任务标题" value="${editing ? esc(task.title ?? '') : ''}" />
          <textarea id="tkDesc" placeholder="添加描述...">${editing ? esc(task.description ?? '') : ''}</textarea>
        </div>
        <div class="sch-right">
          <!-- 执行人 / 群 / 流程**按执行方式三选一显示**（服务端也是互斥的，见 routes/project.mjs 的 400）：
               两个都摆出来会让人以为"人再挂条流程"也能行。 -->
          <label>状态</label>
          <span id="tkStatusMount"></span>
          <label>执行方式</label>
          <span id="tkModeMount"></span>
          <label>执行对象</label>
          <span id="tkWhoMount"></span>
          <span id="tkGroupMount" hidden></span>
          <span id="tkFlowMount" hidden></span>
          <div class="dim" id="tkFlowEmpty" style="font-size:12px" hidden>还没有已发布的流程 —— 先去「工作台 › 流程编排」里发布一条</div>
          <div class="dim" id="tkGroupEmpty" style="font-size:12px" hidden>还没有协调人是项目经理的项目团队 —— 团队协作的活得由协调人（PM）承接</div>
          ${pick}
          <div class="dim" id="tkLockHint" style="font-size:12px" hidden>这张卡由流程执行 —— 状态和执行方式跟着流程走（去流程实例里推进 / 终止）；标题和描述可以改。</div>
          <div class="dim" id="tkFilterHint" style="font-size:12px" hidden></div>
        </div>
      </div>
      <div class="tk-foot">
        ${
          editing
            ? `<div class="dim" id="tkEditHint" style="font-size:12px;flex:1 1 auto;min-width:0">${
                flowLocked
                  ? '流程卡：只改标题和描述；状态、执行方式要动就去流程实例里推进。'
                  : '改执行人后：待办的卡会自动派活，进行中的卡只换名头、不重派。'
              }</div>
               <div class="tk-foot-actions">
                 <button class="primary" id="tkOk" value="ok">保存修改 <kbd>Ctrl ↵</kbd></button>
               </div>`
            : `<label class="kb-check"><input type="checkbox" id="tkStart" checked /> <span id="tkStartText">创建后立即开始工作</span></label>
               <div class="tk-foot-actions">
                 <!-- 继续创建：建完不关弹窗，清空标题描述接着建下一张（看板在后台刷新） -->
                 <label class="kb-check"><input type="checkbox" id="tkAgain" /> <span>继续创建</span></label>
                 <button class="primary" id="tkOk" value="ok">创建任务 <kbd>Ctrl ↵</kbd></button>
               </div>`
        }
      </div>
    </form>`;
  document.body.append(dlg);
  // 轻快风截图右上角有「放大成抽屉」的角 —— data-max 让 wireDialogHead 顺手补上那颗按钮
  dlg.setAttribute('data-max', '');
  // 动态建的对话框**得自己包一次头部** —— 页面加载时那一遍它还不存在（见 wireDialogHead）
  wireDialogHead(dlg.querySelector('form'));
  dlg.addEventListener('close', () => dlg.remove());

  // 状态那格：只有 6 个固定值，**不传 search**（组件的约定是选项多的才给搜索）
  const statusCombo = createCombo({
    mount: $('tkStatusMount'),
    items: Object.keys(COL_STATUS).map((k) => ({ id: k, label: statusText(k) })),
    value: status,
    // 这两件事都定义在下面 —— 点选时才跑，那时它们早就绪了（顺序是有意的）
    onChange: () => {
      syncStart();
      syncFilterHint();
    },
  });
  // 项目下拉：不固定项目时才有（点某一列的「＋」时，项目已经定了）
  const projCombo = project
    ? null
    : createCombo({
        mount: $('tkProjMount'),
        items: projects.map((p) => ({ id: p.id, label: `${p.name} · ${p.root}` })),
        value: projects[0]?.id ?? '',
        search: true,
        placeholder: '搜项目名或目录…',
        empty: '没有匹配的项目',
        // 胶囊上只放项目名（`名字 · 路径` 太长会把胶囊撑爆）；清单里照旧带路径
        buttonText: (id) => projects.find((x) => x.id === id)?.name ?? '选项目',
        blank: '选项目',
        // 换项目 = 可能换成"筛选之外的项目"，那句提醒要跟着重算
        onChange: () => syncFilterHint(),
      });
  const whoCombo = createCombo({
    mount: $('tkWhoMount'),
    /*
     * 执行人一格二选一（2026-10-31 用户概念落地）：数字员工（会派活）或**真人**（挂名负责，
     * 不起会话不派活）——真人选项 id 带 `u:` 前缀，提交时换成 assigneeUserId。
     */
    items: [
      { id: '', label: '未分配' },
      ...(S.users ?? []).map((u) => ({ id: `u:${u.id}`, label: userLabel(u) })),
      ...(S.personas ?? []).map((p) => ({ id: p.id, label: personLabel(p) })),
      // 团队协作的群**不在这份清单里**（2026-11-09 用户：「群聊混在指派人里」）——
      // 它是执行方式的第三档（mode = 'group'），派给群和派给人是两条路
    ],
    value: editing
      ? String(task.assigneePersonaId ?? '') || (task.assigneeUserId ? `u:${task.assigneeUserId}` : '')
      : '',
    search: true,
    placeholder: '搜名字或岗位…',
    empty: '没有匹配的人',
    // 这个箭头只在**点选时**才跑，那时下面的 syncStart / syncFilterHint 早就定义好了 —— 顺序是有意的
    onChange: () => {
      syncStart();
      syncFilterHint(); // 选了个人 → 可能这个人不在当前筛选里，提醒要跟着变
    },
  });

  /*
   * 执行方式：**派给人 / 团队协作 / 由流程执行**（2026-10-26 两选一，2026-11-09 用户加了第三档）。
   * 为什么做成显式的多选一、而不是"执行人下拉里多一项"：
   * 这几条路后面发生的事完全不同（派活到会话 / 派进群由群助手拆卡 / 发起一整条流程），
   * 塞进同一个下拉里，人选完才知道"哦这不是一个人"。
   * 团队协作那格只列合规的群（群助手是项目经理，teamGroupItems 已滤）。
   * 选项只有三个 → 不传 search（组件的约定：选项多的才给搜索）。
   */
  /*
   * 编辑已有卡时执行方式只有两档：派给人 / 团队协作。
   * 「由流程执行」在建卡那一刻定死（服务端 updateProjectTask 不认 flowTemplateId，
   * 只有"已选了流程"的卡会撞 400）—— 已经是的把现状列出来，但不给改回去；
   * 普通卡想改成流程，只能删掉重建。
   */
  const curFlow = editing && (!!task.flowTemplateId || String(task.sourceKey ?? '').startsWith('flow:'));
  const modeItems = editing
    ? [
        { id: 'person', label: '派给人' },
        { id: 'group', label: '团队协作' },
        ...(curFlow ? [{ id: 'flow', label: '由流程执行' }] : []),
      ]
    : [
        { id: 'person', label: '派给人' },
        { id: 'group', label: '团队协作' },
        { id: 'flow', label: '由流程执行' },
      ];
  const modeCombo = createCombo({
    mount: $('tkModeMount'),
    items: modeItems,
    value: curFlow ? 'flow' : editing && task.assigneeProjectId ? 'group' : 'person',
    onChange: () => syncMode(),
  });
  const flowMode = () => modeCombo.value() === 'flow';
  const groupMode = () => modeCombo.value() === 'group';
  /*
   * 流程那格只列**已发布**的（`S.flowPublished`，项目启动时 load() 就取回来了）：
   * 草稿态的流程发不起来，列出来只会让人选了再吃一个 400（服务端 `assertRunnableFlow` 也这么挡）。
   */
  const published = S.flowPublished ?? [];
  const flowCombo = createCombo({
    mount: $('tkFlowMount'),
    items: published.map((f) => ({ id: f.id, label: f.name })),
    value: editing ? String(task.flowTemplateId ?? '') : (published[0]?.id ?? ''),
    blank: '选流程',
    empty: '还没有已发布的流程 —— 先去「工作台 › 流程编排」里发布一条',
    onChange: () => {
      syncStart();
      syncFilterHint();
    },
  });
  /*
   * 团队协作那格（mode = 'group'）：清单就是 teamGroupItems（id 自带 `g:` 前缀，
   * 提交时去掉前缀换 assigneeProjectId）。跟执行人下拉一样给搜索 —— 团队一多翻不动。
   */
  const groupItems = teamGroupItems();
  const curGroupVal = editing && task.assigneeProjectId && groupItems.some((it) => it.id === `g:${task.assigneeProjectId}`)
    ? `g:${task.assigneeProjectId}`
    : ''; // 群已经散了（不在合规清单里）：别让按钮上裸奔一个 g-xxx 的 id
  const groupCombo = createCombo({
    mount: $('tkGroupMount'),
    items: groupItems,
    value: curGroupVal,
    search: true,
    placeholder: '搜项目团队…',
    empty: '没有匹配的项目团队',
    onChange: () => {
      syncStart();
      syncFilterHint();
    },
  });

  // 「执行设备」下拉（2026-11-01「派到分公司」）2026-11-07 随协作子系统整体退场 ——
  // 任务只在本机建、本机跑。老看板里的协作存量卡照常显示，只是不会再有新的。

  /*
   * 「立即开始」什么时候不该给勾 / 什么时候不给改：
   *   · 派给人：没选执行人 = 勾了也没人可派；状态是「想法」= 还没决定要不要做，谈不上开始。
   *   · 团队协作：没选群 = 没地方派；「想法」同上。
   *   · 由流程执行：选了流程、状态又不是「想法」，建卡就**一定**发起（见下面 POST 的 startNow）——
   *     所以这个勾在流程模式下是**锁死的**：它不是给人改的，只用来表示"会发生什么"。
   *     想先挂着就放到「想法」列（那一列不发起，之后拖进「进行中」再发起）。
   * 不可用时灰掉、把原因写在文案和 title 上 —— 让人**别以为勾了个空**。
   */
  const syncStart = () => {
    // 编辑弹窗里没有「立即开始」这一格（改派后要不要开跑由服务端的行为口径定）——
    // 各档 onChange 是共用的，这里必须能空跑
    const box = $('tkStart');
    if (!box) return;
    const wrap = box.closest('.kb-check');
    const text = $('tkStartText');
    const idea = statusCombo.value() === 'idea';
    if (flowMode()) {
      const picked = !!flowCombo.value();
      const on = picked && !idea; // 定了流程且不是「想法」→ 锁在勾上；否则锁在取消
      box.disabled = !on;
      box.checked = on;
      wrap.style.opacity = on ? '1' : '.5';
      text.textContent = !picked
        ? '创建后立即发起流程（先选一条流程）'
        : idea
          ? '先不发起 —— 状态是「想法」；拖到「进行中」才发起流程'
          : '创建后立即发起流程 —— 选了流程就立即发起；想先挂着就放到「想法」';
      wrap.title = !picked
        ? '先选一条流程'
        : idea
          ? '「想法」列先挂着，等拖到「进行中」再发起流程'
          : '选了流程就立即发起；想先挂着就放到「想法」';
      return;
    }
    // 团队协作（2026-11-09）：没选群 / 状态是「想法」都不派，口径与"派给人"一致
    if (groupMode()) {
      const picked = !!groupCombo.value();
      const on = picked && !idea;
      box.disabled = !on;
      if (!on) box.checked = false;
      wrap.style.opacity = on ? '1' : '.5';
      text.textContent = !picked
        ? '创建后立即派进团队（先选一个项目团队）'
        : idea
          ? '先不派 —— 状态是「想法」；拖到「进行中」才派进群'
          : '创建后立即派进团队（由协调人承接、拆子卡）';
      wrap.title = !picked ? '先选一个群' : idea ? '「想法」是还没决定要不要做，先不派活' : '';
      return;
    }
    // 派给人：真人执行（2026-10-31）挂名负责，没有"开始工作"这件事 —— 勾锁死在取消上。
    // 这档判断要放在流程 / 团队协作**之后**：各档选好的值都留着（来回切不重选），
    // who 里留着的真人不能窜到别的档的文案上（2026-11-09 前它排在最前面，是颗雷）。
    if (String(whoCombo.value()).startsWith('u:')) {
      box.disabled = true;
      box.checked = false;
      wrap.style.opacity = '.5';
      text.textContent = '真人执行 —— 卡挂在他名下，不起会话也不派活';
      wrap.title = '真人执行的卡不会自动开跑；要让员工干，执行人选数字员工';
      return;
    }
    const has = !!whoCombo.value();
    const on = has && !idea;
    box.disabled = !on;
    if (!on) box.checked = false;
    wrap.style.opacity = on ? '1' : '.5';
    text.textContent = '创建后立即开始工作（派到他的会话，工作目录就是这个项目）';
    wrap.title = idea ? '「想法」是还没决定要不要做，先不派活' : has ? '' : '先选一个执行人';
  };
  /*
   * 看板上有筛选时，先说清楚"这张卡建完会不会被挡住"：
   * 挡在筛外的东西不止状态了（还有负责人、项目），所以要把**是哪一维**说出来 ——
   * 只说"看不到它"，人就得自己去猜是哪一条筛掉的。
   * 这比事后让人怀疑"我是不是没建成"强。
   */
  const syncFilterHint = () => {
    // 编辑改的是已经在看板上的一张卡：「建完会不会被筛选挡住」这件事跟它无关
    if (editing) return;
    const el = $('tkFilterHint');
    if (!el) return;
    /*
     * **列表模式不判**（2026-12-04）：列表不吃看板筛选（见 taskListHtml 那节），
     * 卡建完一定出现在眼前 —— 还念"会留在看板外面"是拿另一个视图的规矩吓人。
     * 建卡按钮搬进查询行之后，这条提示更容易撞见，所以在这里就截住。
     */
    if (kbViewMode() === 'list') {
      el.hidden = true;
      el.textContent = '';
      return;
    }
    const st = statusCombo.value();
    /*
     * 流程模式只判**状态**那一维（这是任务上定下的口径）：这张卡派给谁，是流程发起后
     * "当前那一步的经办人"定的，建卡这一刻根本不知道（流程模式也没有选人这一步）——
     * 拿 who 去判必然是误报，而状态是建卡时人自己就能定、也最容易被筛掉的那一维。
     */
    const why = flowMode()
      ? ((S.kbFilter?.statuses?.length ?? 0) > 0 && !S.kbFilter.statuses.includes(st) ? 'status' : '')
      // 派给人 / 团队协作：拿一张"将要建出来的卡"去试 —— 状态是选的那个，
      // 负责人是选的那个人（团队协作是 `g:` 前缀的群 id，与看板行的 assignee_id 同口径），
      // 项目是这一页定的那个；来历就是"手动建卡"（这个弹窗只能建出这种卡）。
      // `created_by_user_id` 必须写上：不写的话「只看我的」那一维会把这张"还没出生的卡"
      // 判成别人的（mine 被当成项目那维误报成"只看别的项目"）。
      : kbWhyHidden(
          {
            status: st,
            assignee_id: (groupMode() ? groupCombo.value() : whoCombo.value()) || '',
            project_id: project?.id ?? projCombo?.value() ?? '',
            source: 'manual',
            created_by_user_id: S.me?.id ?? null,
          },
          S.boardAll ? 'all' : undefined,
        );
    el.hidden = !why;
    el.textContent = !why
      ? ''
      : why === 'status'
        ? `注意：当前筛选不含「${st}」，建完这张卡会留在看板外面（点「清除」能看到）。`
        : why === 'who'
          ? '注意：当前筛选只看别人 —— 这张卡派给他之后会留在看板外面（点「清除」能看到）。'
          : why === 'src'
            ? '注意：当前筛选不含手动建的卡 —— 这张卡建完会留在看板外面（点「清除」能看到）。'
            : '注意：当前筛选只看别的项目 —— 这张卡建完会留在看板外面（点「清除」能看到）。';
  };
  /*
   * 切执行方式只换**显示**：各档已经选好的值（人 / 群 / 流程）都留着 ——
   * 来回切多半是"看看有没有能用的流程/群"，切回来还得重选一遍就很烦。
   */
  const syncMode = () => {
    const flow = flowMode();
    const group = groupMode();
    // 两栏风：执行对象 / 群 / 流程三个挂载点在右栏「执行对象」一格下面切显隐
    // （各档选好的值都留着 —— 来回切不用重选）
    $('tkWhoMount').hidden = flow || group;
    $('tkGroupMount').hidden = !group;
    $('tkFlowMount').hidden = !flow;
    $('tkFlowEmpty').hidden = !flow || published.length > 0;
    $('tkGroupEmpty').hidden = !group || teamGroupItems().length > 0;
    syncStart();
    syncFilterHint();
  };

  // 状态 / 执行方式 / 流程变了，这几件事都要跟着算 —— 挂在各自 combo 的 onChange 上（见上面创建处）
  syncMode();
  /*
   * 流程卡：三格锁成"能看不能点"（`.combo` 的按钮 disabled，跟新建那边的禁用口径一致）。
   * 用 combo.el 而不是 mount —— 挂载点上还可能挂着别的东西，只锁这一颗。
   */
  if (flowLocked) {
    for (const c of [statusCombo, modeCombo, whoCombo, groupCombo]) {
      const btn = c?.el?.querySelector('.combo-btn');
      if (btn) {
        btn.disabled = true;
        btn.title = '这张卡由流程执行 —— 状态和执行方式跟着流程走';
      }
    }
    $('tkLockHint').hidden = false;
  }
  $('tkOk').onclick = async (e) => {
    e.preventDefault();
    const title = $('tkTitle').value.trim();
    if (!title) return toast('任务得有标题');
    const desc = $('tkDesc').value.trim();
    /* ------------------------------------------------ 编辑：PATCH 同一张卡 */
    if (editing) {
      const body = { title, description: desc };
      if (!flowLocked) {
        body.status = statusCombo.value();
        // 执行方式：跟新建同一份口径（`u:` = 真人；群 = 团队协作；否则员工）；流程档锁着不给改
        if (groupMode()) {
          const gid = String(groupCombo.value()).slice(2);
          if (!gid) return toast('先选一个项目团队 —— 协调人是项目经理的团队才能接团队协作的活');
          body.assigneeProjectId = gid;
        } else {
          const whoVal = String(whoCombo.value());
          if (whoVal.startsWith('u:')) body.assigneeUserId = whoVal.slice(2);
          else {
            body.personaId = whoVal || null;
            body.assigneeUserId = null; // 真人 → 员工/未分配：把另一格显式清掉（服务端也是互斥的）
          }
        }
      }
      try {
        await api(`/api/projects/tasks/${encodeURIComponent(task.id)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        dlg.close();
        await onSaved?.();
        toast('改好了');
      } catch (err) {
        toast(err.message, 'error');
      }
      return;
    }
    /* ------------------------------------------------ 新建：POST 一张新卡 */
    const chosen = project ?? projects.find((x) => x.id === projCombo?.value());
    if (!chosen) return toast('先建一个项目，任务才有地方挂');
    const flow = flowMode();
    const flowId = flow ? flowCombo.value() : '';
    if (flow && !flowId) {
      return toast('先选一条流程 —— 还没有已发布的流程就去「工作台 › 流程编排」里发布一条');
    }
    const groupVal = String(groupCombo.value());
    if (groupMode() && !groupVal) {
      return toast('先选一个项目团队 —— 协调人是项目经理的团队才能接团队协作的活');
    }
    const st = statusCombo.value();
    // 提交形态跟执行方式走：`u:` 前缀 = 真人（assigneeUserId，绝不 startNow），否则 = 员工
    const whoVal = String(whoCombo.value());
    const isUser = whoVal.startsWith('u:');
    try {
      const res = await api(`/api/projects/${encodeURIComponent(chosen.id)}/tasks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title,
          description: desc,
          status: st,
          // 执行方式三选一：流程模式**不带执行人**（服务端把"两个都给"当 400 挡，见 routes/project.mjs）
          ...(flow
            ? { flowTemplateId: flowId }
            : groupMode()
              // 团队协作（2026-11-09）：派给群 → 执行时现读群助手（PM）承接
              ? { assigneeProjectId: groupVal.slice(2) }
              : isUser
                ? { assigneeUserId: whoVal.slice(2) }
                : { personaId: whoVal || null }),
          // 流程模式：状态不是「想法」就发起；团队协作：选了群、不是想法、勾了才派进群
          // （跟 syncStart 的口径是同一份）
          startNow: flow
            ? st !== 'idea'
            : groupMode()
              ? (!!groupVal && st !== 'idea' && $('tkStart').checked)
              : (!isUser && !!whoVal && $('tkStart').checked),
        }),
      });
      const again = $('tkAgain').checked;
      if (!again) dlg.close();
      else {
        // 继续创建：弹窗留着、清掉标题描述接着建；其余选择（状态/执行人/项目）原样保留
        $('tkTitle').value = '';
        $('tkDesc').value = '';
        $('tkTitle').focus();
      }
      // 建完就有实例了 → 明说一句：不然人看着建卡弹窗关掉、看板上一张卡，会以为"流程还没开始"
      if (res?.task?.flowRunId) toast('流程已经起来了 —— 到流程实例里看每一步');
      else if (again) toast('建好了，接着建下一张');
      // 在哪儿建的就在哪儿重画：全局面板回全局面板（刚建的卡会带项目标签出现在那一列）
      await (S.boardAll ? openTaskBoard() : openProjectDetail(chosen.id));
    } catch (err) {
      toast(err.message, 'error');
    }
  };
  // Ctrl（⌘）+ Enter 直接创建 —— 轻快风截图右下角那个 Ctrl↵ 角标就是这个
  dlg.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      $('tkOk').click();
    }
  });
  dlg.showModal();
  setTimeout(() => $('tkTitle')?.focus(), 50);
}



/**
 * 页内浏览目录（浏览器那条路的兜底）：走**服务端**列子目录。
 *
 * 浏览器出于安全不给绝对路径（`webkitdirectory` 只给假路径），
 * 所以只能这样点着往下走；路径也可以直接粘进来（2026-10-22 加，深目录不用一路点）。
 * 返回选中的绝对路径；取消返回 null。
 */
export function browseDirectory(startPath) {
  return new Promise((resolve) => {
    const dlg = document.createElement('dialog');
    dlg.id = 'dirDlg';
    dlg.innerHTML = `
      <form method="dialog">
        <b>选目录</b>
        <div class="row-inline">
          <input id="dirPath" spellcheck="false" placeholder="路径（可以直接粘贴，回车前往）" />
          <button type="button" id="dirGo">前往</button>
        </div>
        <div class="dir-list" id="dirList"></div>
        <div class="dlg-actions">
          <button type="button" value="cancel">取消</button>
          <button class="primary" id="dirOk" value="ok">就选这个目录</button>
        </div>
      </form>`;
    document.body.append(dlg);
    // 动态建的对话框**得自己包一次头部** —— 页面加载时那一遍它还不存在（见 wireDialogHead）
    wireDialogHead(dlg.querySelector('form'));
    let cur = startPath || '';
    let settled = false;
    const settle = (v) => {
      if (settled) return;
      settled = true;
      resolve(v);
      dlg.close();
    };
    dlg.addEventListener('close', () => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
      dlg.remove();
    });

    const paint = async () => {
      try {
        const d = await api('/api/fs/dirs' + (cur ? '?path=' + encodeURIComponent(cur) : ''));
        cur = d.path;
        $('dirPath').value = d.path;
        $('dirList').innerHTML =
          (d.parent ? `<div class="dir-row up" data-go="${esc(d.parent)}">↰ 上一层</div>` : '') +
          (d.dirs.length
            ? d.dirs.map((x) => `<div class="dir-row" data-go="${esc(x.path)}">${esc(x.name)}</div>`).join('')
            : '<div class="dir-row none">（没有子目录）</div>');
        $('dirList').querySelectorAll('[data-go]').forEach((el) => {
          el.onclick = () => {
            cur = el.dataset.go;
            paint();
          };
        });
      } catch (e) {
        $('dirList').innerHTML = `<div class="dir-row none">${esc(e.message)}</div>`;
      }
    };
    const go = () => {
      const v = $('dirPath').value.trim();
      if (!v) return;
      cur = v;
      paint();
    };

    $('dirGo').onclick = (e) => {
      e.preventDefault();
      go();
    };
    $('dirPath').addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      go();
    });
    $('dirOk').onclick = (e) => {
      e.preventDefault();
      if (!cur) return;
      settle(cur);
    };
    dlg.showModal();
    paint();
  });
}



/**
 * 选**本机**目录的统一入口（项目「工作目录」、仓库本地目录等处共用）。
 *
 * 桌面壳里优先走**壳的原生目录框**：`pick_directory` 命令用 `IFileOpenDialog`，
 * 带主窗口当 owner —— 对话框一定压在这个窗口上、系统标准样式、能一路点到任意盘。
 * 浏览器（`start.cmd` 那条）没有原生框，退回页内浏览（服务端列目录）。
 *
 * ⚠️ 2026-10-22 用户实报「点选择没反应」的根因就是原来那条「服务端弹原生框」：
 * 服务端是没有窗口的后台进程，它 spawn 的 PowerShell 弹的框没有属主，
 * 实测窗口 `IsWindowVisible=false` —— 被最大化的壳窗口整个盖住，按钮一直转「…」。
 * 原生框归壳管，服务端那条已经删掉（见 apps/server/src/server.mjs 的说明）。
 *
 * 返回选中的绝对路径；取消返回 null（不会抛，最差也是页内浏览）。
 */
export async function pickLocalDir({ title = '选择本机目录', startPath = '' } = {}) {
  const invoke = window.__TAURI_INTERNALS__?.invoke || window.__TAURI__?.core?.invoke;
  if (typeof invoke === 'function') {
    try {
      const picked = await invoke('pick_directory', { title, defaultPath: startPath || null });
      return picked || null;
    } catch (e) {
      // 壳里命令不在 / 权限没给 / 系统不支持 —— 退回页内浏览，别让人卡在按钮上
      console.warn('[选目录] 原生目录框不可用，退回页内浏览：', e);
    }
  }
  return browseDirectory(startPath);
}



/**
 * 「选择」目录按钮的公共逻辑（新建弹窗和详情就地编辑共用）。
 */
export async function pickProjectDir(btnId, inputId) {
  // ⚠️ id 必须成对传入：详情表单和新建弹窗**同时在线**，两边若用同名 id，
  // `$('pjName')` 会取到文档里前一个 —— 踩过：新建弹窗实际创建出了
  // "当前选中项目的复制品"（2026-10-18 实测）。
  const btn = $(btnId);
  const el = $(inputId);
  /* 填值必须补发一次 `input`（2026-10-22 修"选择没生效"）：详情页的自动保存只认
     input/blur 事件，代码直接赋 value 什么都不触发 —— 目录看着填上了，其实从没存过。 */
  const apply = (v) => {
    el.value = v;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  // 目录框开着时按钮只禁用、**不改字**（2026-10-24 用户：选择按钮不要变成"…"）——
  // 原生框本来就把主窗口压在后面，闪省略号只会让人以为按钮坏了
  btn.disabled = true;
  try {
    const picked = await pickLocalDir({
      title: '选择项目目录（AI 会在这里干活）',
      startPath: el.value.trim(),
    });
    if (picked) apply(picked);
  } catch (e) {
    toast(e.message, 'error');
  } finally {
    btn.disabled = false; // 字没动过，不用恢复
  }
}



/**
 * 新建项目的小弹窗（2026-10-18 用户定的分工）：**弹窗只问名字和路径**。
 * 只管新建 —— 编辑走左栏三点菜单的「编辑」弹窗（editProjectDialog）。
 */
export function projectDialog() {
  const dlg = document.createElement('dialog');
  dlg.id = 'projDlg';
  // ⚠️ 这里的 id 全部带 np 前缀（new project）：弹窗打开时详情表单就在背后，
  // 两边同 id 的话 $() 会取到详情那份 —— 实测创建出了"当前项目的复制品"。
  dlg.innerHTML = `
    <form method="dialog">
      <b>新建项目</b>
      <label>名字</label><input id="npName" />
      <label>项目目录</label>
      <div class="input-icon">
        <input id="npRoot" />
        <button type="button" class="input-icon-btn" id="npPick" title="选一个本机目录（AI 会在这里干活）" aria-label="选择目录">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7.5A1.5 1.5 0 0 1 5.5 6h4l2 2h7A1.5 1.5 0 0 1 20 9.5v8A1.5 1.5 0 0 1 18.5 19h-13A1.5 1.5 0 0 1 4 17.5z"/></svg>
        </button>
      </div>
      <div class="dlg-actions">
        <button type="button" value="cancel">取消</button>
        <button class="primary" id="npOk" value="ok">创建</button>
      </div>
    </form>`;
  document.body.append(dlg);
  // 动态建的对话框**得自己包一次头部** —— 页面加载时那一遍它还不存在（见 wireDialogHead）
  wireDialogHead(dlg.querySelector('form'));
  dlg.addEventListener('close', () => dlg.remove());
  $('npPick').onclick = () => pickProjectDir('npPick', 'npRoot');
  $('npOk').onclick = async (e) => {
    e.preventDefault();
    const name = $('npName').value.trim();
    const root = $('npRoot').value.trim();
    if (!name) return toast('给项目起个名字');
    if (!root) return toast('项目目录不能空 —— AI 要在这儿干活');
    try {
      const saved = await api('/api/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, root, extraRoots: [] }),
      });
      dlg.close();
      // 一个项目就是一个群：建完直接进它自动生成的那段群会话。
      // 先刷 state（项目 / 群 / 会话三样都要进左栏的数据源），再走项目页的聊天入口。
      const { load } = await import('./state.mjs');
      await load();
      if (saved?.conversation?.id) await openProjConversation(saved.conversation.id);
      else await openProjectsPage(saved?.project?.id);
    } catch (err) {
      toast(err.message, 'error');
    }
  };
  dlg.showModal();
  setTimeout(() => $('npName').focus(), 50);
}

/**
 * 编辑项目的弹窗（2026-12-05）：名称 + 目录，与新建弹窗同结构。
 * 右侧详情页不再保留就地编辑表单 —— 改名字/目录统一走这里。
 * 存完只更新内存 + 头部标题/目录 pill + 左栏那行的字，不重画整页（避免丢焦点/状态）。
 */
export function editProjectDialog(p) {
  const dlg = document.createElement('dialog');
  dlg.id = 'projEditDlg';
  // id 用 ep 前缀（edit project），避免与新建弹窗的 np* 冲突
  dlg.innerHTML = `
    <form method="dialog">
      <b>编辑项目</b>
      <label>名字</label><input id="epName" value="${esc(p.name ?? '')}" />
      <label>项目目录</label>
      <div class="input-icon">
        <input id="epRoot" value="${esc(p.root ?? '')}" />
        <button type="button" class="input-icon-btn" id="epPick" title="选一个本机目录（AI 会在这里干活）" aria-label="选择目录">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7.5A1.5 1.5 0 0 1 5.5 6h4l2 2h7A1.5 1.5 0 0 1 20 9.5v8A1.5 1.5 0 0 1 18.5 19h-13A1.5 1.5 0 0 1 4 17.5z"/></svg>
        </button>
      </div>
      <div class="dlg-actions">
        <button type="button" value="cancel">取消</button>
        <button class="primary" id="epOk" value="ok">保存</button>
      </div>
    </form>`;
  document.body.append(dlg);
  wireDialogHead(dlg.querySelector('form'));
  dlg.addEventListener('close', () => dlg.remove());
  $('epPick').onclick = () => pickProjectDir('epPick', 'epRoot');
  $('epOk').onclick = async (e) => {
    e.preventDefault();
    const name = $('epName').value.trim();
    const root = $('epRoot').value.trim();
    if (!name) return toast('给项目起个名字');
    if (!root) return toast('项目目录不能空 —— AI 要在这儿干活');
    try {
      const d = await api('/api/projects/' + encodeURIComponent(p.id), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, root }),
      });
      // 写回内存
      const saved = d?.project;
      if (saved) {
        const i = (S.projects ?? []).findIndex((x) => x.id === saved.id);
        if (i >= 0) S.projects[i] = { ...S.projects[i], ...saved };
        p.name = saved.name ?? name;
        p.root = saved.root ?? root;
      } else {
        p.name = name;
        p.root = root;
      }
      // 同步详情头部（标题 + 目录 pill）
      const box = $('projDetail');
      if (box) {
        const b = box.querySelector('.fixed-head .head-title > b');
        if (b) {
          b.firstChild && b.firstChild.nodeType === 3
            ? (b.firstChild.nodeValue = p.name)
            : b.insertBefore(document.createTextNode(p.name), b.firstChild);
        }
        const rootPill = box.querySelector('.fixed-head .copy-pill');
        if (rootPill) {
          rootPill.textContent = p.root;
          rootPill.dataset.path = p.root;
          rootPill.dataset.label = p.root;
        }
      }
      // 同步左栏那一行的名字：桌面是项目分组组头（.pj-grp-name），手机是列表行的 .line1 b
      const treeName = $('listBody')?.querySelector(`[data-pj-grp="${p.id}"] .pj-grp-name`);
      if (treeName) treeName.textContent = p.name;
      const items = $('listBody')?.querySelectorAll('[data-proj-sel]') ?? [];
      items.forEach((el) => {
        if (el.dataset.projSel !== p.id) return;
        const b = el.querySelector('.line1 b');
        if (b) b.firstChild && b.firstChild.nodeType === 3
          ? (b.firstChild.nodeValue = p.name)
          : b.insertBefore(document.createTextNode(p.name), b.firstChild);
      });
      dlg.close();
    } catch (err) {
      toast(err.message, 'error');
    }
  };
  dlg.showModal();
  setTimeout(() => $('epName').focus(), 50);
}
