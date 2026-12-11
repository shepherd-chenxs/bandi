/* flowpages.mjs —— 起流程、流程实例页（流转记录）、节点栏（页面里的第二栏）、流程设计器（纵向）、设计器草稿（防意外关闭）。
 * 2026-10-22 由 app.js（15537 行单文件）拆出，原生 ESM、无打包器；逻辑逐字搬运。 */
// openRoute：手机「直达实例页」返回时按来路画回上一层（见 flowDirectLeave）。
// shell.mjs 也 import 本文件（ROUTES.flowRun）—— 本来就是环，两边都是函数声明，调用时才取。
import { esc, openRoute, personLabel, roleNameOf, savePlace, setRoute, toast } from './shell.mjs';
import { api, createCombo, renderMarkdown } from './ui.mjs';
import { load, setNav } from './state.mjs';
import { headRow } from './connectors.mjs';
import { confirmDo } from './machine.mjs';
import { ICON_FILE, ICON_LINK, showView } from './list-pane.mjs';
import { openWorkflows, renderFlowList } from './workflows.mjs';
import { openTaskCardDialog } from './projects.mjs';
import { convPermCombo, isNarrowPh, streamRun } from './chat.mjs';
import { $, S, statusText } from './core.mjs';
import { registerLayer, registerUp } from './navstack.mjs';



/* ---------------------------------------------------------------- 起流程 */

/** 点工作台里的流程 → 填写想法 → 发起 */
export const flowStart = { titleTouched: false };

 // 原 let fsTitleTouched（流程名称是否被用户动过，跨模块写，2026-10-22 拆分时对象化） // 用户自己动过流程名称没有（动过就不再跟着想法预填） // 用户自己动过流程名称没有（动过就不再跟着想法预填）

export function openFlowStart(flowId) {
  const flow = (S.flowPublished ?? []).find((f) => f.id === flowId);
  if (!flow) return toast('这条流程还没有发布（可能被下架了）');
  S.flowStarting = flow.id;
  flowStart.titleTouched = false;
  $('fsTitle').value = '';
  $('fsIntent').value = '';
  // 项目：默认用上次选的；没有就选内置那个「默认项目」
  const projects = S.projects ?? [];
  const last = projects.some((p) => p.id === S.flowProjectId) ? S.flowProjectId : null;
  if (!last) S.flowProjectId = (projects.find((p) => p.builtIn) ?? projects[0])?.id ?? '';
  // ⚠️ **下拉必须在 showModal 之前插好**：先 show 再插的话，弹窗会先以"少一行"
  // 的样子出现，下一帧长高一下 —— 看着就是"弹窗闪了一下"（用户报的）。
  mountFlowProjectPicker();
  $('flowStartDlg').showModal();
  setTimeout(() => $('fsIntent').focus(), 50);
}



/** 发起对话框里的「项目」下拉：这一步（以及整条流程）在哪个目录里干活。
 *  ⚠️ 它跟工作台那个「项目」是**同一个实体**（projects 表）—— 以前这里叫"工作区"，
 *     于是同一个东西两处两个名字，用户在上面看到"工作区"、去工作台却只能"新建项目"。 */
export function mountFlowProjectPicker() {
  const mount = $('fsProjectMount');
  if (!mount) return;
  const projects = S.projects ?? [];
  mount.innerHTML = '';
  if (!projects.length) {
    mount.innerHTML = '<span class="dim" style="font-size:12.5px">还没有项目，去工作台建一个</span>';
    return;
  }
  if (!projects.some((p) => p.id === S.flowProjectId)) S.flowProjectId = projects[0].id;
  createCombo({
    mount,
    items: projects.map((p) => ({ id: p.id, label: p.name })),
    value: S.flowProjectId,
    search: false,
    onChange: (id) => {
      S.flowProjectId = id;
      const p = projects.find((x) => x.id === id);
      const hint = $('fsProjectPath');
      if (hint && p) hint.textContent = p.root;
    },
  });
  const p = projects.find((x) => x.id === S.flowProjectId);
  const hint = $('fsProjectPath');
  if (hint && p) hint.textContent = p.root;
}



/**
 * 名字跟着想法走：用户没自己动过名字，就拿想法的第一行预填。
 * 预填而不是留空 —— 大多数时候第一行就是最合适的名字，但**用户可以改**。
 */
export function syncFlowTitle() {
  if (flowStart.titleTouched) return;
  const first = ($('fsIntent').value || '').trim().split('\n')[0].trim();
  $('fsTitle').value = first.slice(0, 40);
}



export async function doStartFlow() {
  const flowId = S.flowStarting;
  if (!flowId) return;
  const intent = ($('fsIntent').value || '').trim();
  if (!intent) return toast('先说说要干什么');
  // 名字没填就退回"想法第一行"（服务端也会兜一层）
  const title = ($('fsTitle').value || '').trim();
  // 项目：AI 就在这个目录里干活（整条流程共用）
  const projectId = S.flowProjectId || null;
  try {
    // 没有"在哪儿跑"：流程不建群，派给谁就发到谁那儿
    const r = await api('/api/workflows/runs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ templateId: flowId, title, intent, projectId }),
    });
    $('flowStartDlg').close();
    S.flowStarting = null;
    await load(); // 会话列表可能要跟上
    // **发起后直接落到实例页**：左边发起记录，右边流转节点记录。
    // skipOpen 是为了别让 setNav 又去开"模板编排"页 —— 两边抢渲染谁后回来谁赢
    setNav('workflows', { skipOpen: true });
    await openFlowRun(flowId, r.id);
  } catch (e) {
    toast(e.message, 'error');
  }
}



/**
 * 左栏顶上的标题：`setListTitle('工作台')` 写名字，
 * `setListTitle([{label:'工作台',to:'workbench'}, {label:'工作流'}])` 写面包屑。
 *
 * 为什么做成两个入口而不是让调用处拼 HTML（2026-10-19 用户截图：「改成面包屑」）：
 *   · 左栏 `#listTitle` 原来是个 `<b>`，十几处直接写 `textContent`；
 *   · 面包屑是"你在哪儿"，它该长在**左栏列表顶上**（2026-10-19 用户第二次截图：
 *     「面包屑应该是在左边的列表上，右边的不用」）—— 于是右页头那条面包屑全撤了，
 *     统一挪到这儿；页头只留当前这一项的名字 / 操作。
 *
 * 数组的每一段可以是字符串（= 当前这一层，不可点）或 `{label, to, arg?}`：
 *   · 最后一段**永远不可点**（当前位置）；中间段必须给 `to`（`CRUMB_GO` 的键）；
 *   · 点击走全站那一个 document 事件委托（`data-crumb-to`），页面里不写 onclick ——
 *     左栏标题会随页面重画，逐个绑必漏。`to` 用 key 而不是函数，跟页头面包屑同一套。
 *
 * 传数组时全部用 `textContent` 写（流程名/项目名/员工名都来自用户输入，不能进 innerHTML）。
 */
export function setListTitle(t) {
  const el = $('listTitle');
  if (!el) return;
  if (!Array.isArray(t)) {
    el.innerHTML = `<b title="${esc(t)}">${esc(t)}</b>`;
    return;
  }
  el.innerHTML = '';
  t.forEach((part, i) => {
    const it = typeof part === 'string' ? { label: part } : part;
    if (i) {
      const sep = document.createElement('span');
      sep.className = 'crumb-sep';
      sep.textContent = '›';
      el.append(sep);
    }
    if (i === t.length - 1) {
      const b = document.createElement('b');
      b.textContent = it.label;
      b.title = it.label; // 名字长时会被省略号截掉，悬停能看全
      el.append(b);
      return;
    }
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'crumb-btn';
    btn.textContent = it.label;
    btn.title = `回${it.label}`;
    if (it.to) {
      btn.dataset.crumbTo = it.to;
      if (it.arg != null) btn.dataset.crumbArg = String(it.arg);
    }
    el.append(btn);
  });
}



/* -------------------------------------------------- 流程实例页（流转记录） */

/**
 * 手机「直达实例页」的来路：`{ view, ...params }`，拿不到就是 null。
 *
 * 2026-11-08 用户：「点返回还是能跳转到发起记录」—— 从看板 / 任务卡 / 会话带着具体
 * 实例点进来时，这一页在手机上就是**整页**，返回该回**原来那一页**；不标记的话，
 * mobile.mjs 的 leaveDetail 一收折叠态，人就落到这页左栏那份「发起记录」列表上，
 * 平白多一个中间页。界面态用 `body.flow-direct-open` 让 mobile.mjs 给路，来路也写进
 * 当前这格历史（`flowDirect`），刷新后依旧认得回去。
 */
let flFrom = null;

/**
 * 收「直达实例页」：画回上一层，再收拾折叠态。
 *
 * 两处顺序都有讲究：
 *   · 先画、后摘 `mb-detail-open` —— 先摘的话，等上一层数据回来的那几十毫秒里，
 *     屏幕上会闪一下这页的「发起记录」列表（正是要去掉的那个中间页）。
 *   · 会话页**不摘**：聊天页靠 `mb-detail-open` 才让 main 露出来（见 mobile.css 的
 *     `body:not(.mb-detail-open)... main { display:none }`），摘了就是一张空白页。
 *     其余去处（看板 / 项目 / 任务卡）都是满屏页，留着它顶上反而多一条返回栏。
 */
async function flowDirectLeave() {
  const from = flFrom;
  flFrom = null;
  const dest = from?.view && from.view !== 'flowRun' ? from : { view: 'taskBoard' };
  // 来路不明（刷新直达 / 冷启动）也回看板 —— 别把人丢到中间那个列表上
  const keepOpen = dest.view === 'conversation';
  try {
    await openRoute(dest);
  } catch {
    // 上一层画不出来也不能把人困在实例页：退回工作台宫格
    // （原来写的 'workbench' 不是合法的栏名，靠 setNav 的兜底落到项目页 —— 2026-12-11 改正）
    try { setNav('plugins'); } catch { /* 再不行就停在这儿 */ }
  } finally {
    document.body.classList.remove('flow-direct-open');
    // mb-chat 是来路是会话时留下的（聊天页渲染时打上的），去看板不摘会歪
    if (!keepOpen) document.body.classList.remove('mb-detail-open', 'mb-chat');
  }
}

/*
 * 「‹ 返回」/ Esc：mobile.mjs 看到 `flow-direct-open` 就把收场交给这里（见 leaveDetail 与
 * popstate 的两处让路）。有自己压的那一格就退格 —— popstate 里统一收场，栈里不留幽灵格。
 */
document.addEventListener('flow-direct-leave', () => {
  if (history.state?.flowDirect) { history.back(); return; }
  flowDirectLeave().catch(() => {});
});

/* 返回键的层级（navstack.mjs，2026-11-11）：流程实例整页是详情/会话的下一级（level 40），
   收场动作就是上面那一条事件 —— 同一个出口，不另写一份。 */
registerLayer({
  name: 'flow-direct',
  level: 40,
  cell: 'flowDirect',
  active: () => document.body.classList.contains('flow-direct-open'),
  close: () => document.dispatchEvent(new CustomEvent('flow-direct-leave')),
});

/* 下钻页的上一层（navstack.mjs，2026-11-11）：
   · 发起记录 —— 注释里写死了「上一级只是工作台」（2026-10-19 口径），回宫格；
   · 设计器 —— 上一级是工作流清单。退出不丢东西：草稿一直在本地存着，
     重开时自动恢复并提示"已恢复"（openDesigner 的既定口径）。 */
registerUp('flowRun', () => setNav('plugins'));
registerUp('designer', () => void openWorkflows());

/* 手势返回 / 系统返回键：退掉了实例页那一格 = 回上一层 */
window.addEventListener('popstate', () => {
  if (!document.body.classList.contains('flow-direct-open')) return;
  // 落点的 state 还带 flowDirect —— 是抽屉/选择页收掉自己那格，实例页还开着，放行
  if (history.state?.flowDirect) return;
  // 与任务卡同因：mobile.mjs 的 popstate 先注册，让它先把栈料理完再画
  setTimeout(() => { flowDirectLeave().catch(() => {}); }, 0);
});

/**
 * 一条流程的实例页：**左边是发起记录，右边是流转节点记录**。
 * 要一眼看出三件事：走到哪个节点了、谁在干活、卡在哪了。
 */
export async function openFlowRun(templateId, pickRunId) {
  /*
   * 来路，必须在下面 setRoute 之前读 —— 读完 S.route 就被改成 flowRun 了。
   * 已经是 flowRun 的不算来路（页内点左栏「发起记录」那一行、发起完落回实例页）：
   * 那些场景返回本来就该回列表本身。
   */
  const prevRoute = S.route && S.route.view !== 'flowRun' ? { ...S.route } : null;
  S.flowMode = 'run';
  S.flowGlobal = false; // 模板下的发起记录（总览另走 openRunBrowser）
  S.flowProjectId = null;
  S.flowTemplate = templateId ?? null;
  if (pickRunId) S.flowRunId = pickRunId;
  // **先把一级栏和"当前位置"落定** —— 从任务卡（看板的流程行）点进来的，不设的话 S.nav 还是
  // "工作台"/"看板"那条路，一刷新就回不去（踩过）
  setNav('workflows', { skipOpen: true });
  document.body.classList.remove('no-list');
  // 左栏这一栏是「发起记录」：面包屑只到**二级**——工作台 › 流程名。
  // 中间不能插「流程编排」（2026-10-19 用户截图：「这个只是个二级标题，没有流程编排」）：
  // 发起记录不是编排页的子页，两者的上一级都只是工作台。
  // 2026-11-16 起工作台「自动化」区又摆上了已发布流程磁贴，点它直接进这页看发起记录；
  // 从任务卡（流程执行的卡）也能点进来。
  setListTitle([{ label: '工作台', to: 'workbench' }, { label: '发起记录' }]);
  setRoute('flowRun', { template: templateId ?? null, run: pickRunId ?? S.flowRunId ?? null });
  // 左栏顶上的「＋」在这儿是**发起一条**（不是新建模板）
  $('listAction').classList.remove('hidden');
  $('listAction').title = '发起一条';
  // 模板视图底部那两条（全部实例 / 已归档）不属于这一页，进来先收掉
  const footBar = $('listFoot');
  if (footBar) footBar.innerHTML = '';
  $('search').closest('.list-search')?.classList.add('hidden');

  // 实例页的「经办人」也能选整本专家库（还没添加的专家照样认得出名字）
  await ensureExpertsCatalog();

  let data = { runs: [], templates: [] };
  try {
    data = await api('/api/workflows');
  } catch { /* 拿不到就当空的 */ }
  S.flowTemplates = data.templates ?? [];
  const tpl = (data.templates ?? []).find((t) => t.id === templateId) ?? null;
  if (tpl) setListTitle([{ label: '工作台', to: 'workbench' }, { label: tpl.name }]);

  S.flowRuns = (data.runs ?? []).filter((r) => !templateId || r.templateId === templateId);
  /*
   * 点了具体一条就**信它**，不要按列表回落（2026-12-04）。
   * `/api/workflows` 的 runs 有 100 条上限：项目主页点一条老实例时，它可能不在那 100 条里，
   * 原来会静默回落成第一条 —— 人点 A 看到 B（数据一多就必现）。
   */
  if (pickRunId) S.flowRunId = pickRunId;
  else if (!S.flowRuns.some((r) => r.id === S.flowRunId)) S.flowRunId = S.flowRuns[0]?.id ?? null;

  renderRunList();
  if (S.flowRunId) await paintRun(S.flowRunId);
  else renderRunEmpty();
  // 手机直达实例页（2026-11-08 用户：「点击应该直接进度到任务卡，不应该有中间那个」）：
  // 从看板/任务卡带着具体实例跳进来时，窄屏下列表和主区互斥、main 平时是藏的 ——
  // 不处理的话人先看到「发起记录」列表、再点一行才能到实例，凭空多一步。
  // 派 mb-detail 让 mobile.mjs 折叠列表、顶上出返回栏；浏览着进的（没带 pickRunId，
  // 从「发起记录」入口进来）仍按老样子先看列表 —— 那本来就是这页的正面。
  if (pickRunId && S.flowRunId && document.body.classList.contains('mb-narrow')) {
    document.dispatchEvent(
      new CustomEvent('mb-detail', { detail: { title: S.flowRun?.title || tpl?.name || '流程实例' } }),
    );
    /*
     * 再把它标成「手机上的一整页」（2026-11-08 用户：「点返回还是能跳转到发起记录」）：
     * 返回的目标是**点进来的那一页**（看板 / 任务卡 / 会话），不是这页左栏的「发起记录」。
     * 来路优先取这次进来之前的 route；刷新恢复时 prevRoute 是空的，退回上一次存进历史格的来路。
     */
    const from = prevRoute ?? history.state?.flowDirect ?? null;
    if (from) {
      flFrom = from;
      document.body.classList.add('flow-direct-open');
      // mbDetail 照旧留着：别的层（抽屉 / 选择页）收自己那格时，界面态判断还认它
      history.replaceState({ ...(history.state ?? {}), mbDetail: true, flowDirect: from }, '');
    }
  }
}



export function runBadge(r) {
  // **先看流程本身结束了没有**：已终止/已完成的任务可能停在「待验收」，
  // 那不代表在等你 —— 之前顺序反了，终止的流程还写着"等你验收"（误导过）
  //
  // 颜色：完成=绿、阻塞=红、终止=灰（灰就是列表里状态字的默认色，见 .item .line1 span；
  // 这里明写一个 gray 只是让读代码的人知道"这个不是漏了"，CSS 里不必再写一条同色规则）。
  if (r.status === 'terminated') return { text: '已终止', cls: 'gray' };
  if (r.status === 'done') return { text: '已完成', cls: 'ok' };
  // 叫「已阻塞」而不是「卡住」：服务端给的 stuck 理由本来就写着「部署」已阻塞，等人处理，
  // 同一个状态在列表上却叫另一个名字。措辞跟服务端对齐。
  if (r.stuck) return { text: '已阻塞', cls: 'bad' };
  if (r.taskStatus === 'review') return { text: '等你验收', cls: '' };
  return { text: statusText(r.taskStatus ?? r.status), cls: '' };
}



export function renderRunList() {
  // **左栏属于当前的一级栏**：人已经切走了就别再画。
  // 流程页有自己的 5 秒轮询（看谁在办、卡没卡），切到通讯录之后它还会醒一次，
  // 于是左栏在「通讯录」和「发起记录」之间来回跳（用户实报）。
  // 与其逐个堵调用方，不如在这儿立规矩：不是工作流页就不许动左栏。
  if (S.nav !== 'workflows') return;
  /*
   * 两种列（2026-12-04 起，2026-12-05 补「流程名」）：
   *   · 模板下的「发起记录」——面包屑上就写着模板名，副行只写节点 / 经办人 / 卡在哪；
   *   · **混着不同流程的列**（实例总览 S.flowGlobal，或从看板/任务卡直接点进实例、
   *     模板 id 为空的那条路）——副行**先写流程名**。这些行标题是自由填的
   *     （「水煮沉浮」「诸葛逆贼」），除了流程名，没有一个字段能回答"这是哪个流程"；
   *     以前只写了项目 + 节点，用户截着这一列问的就是这件事。
   *
   * 于是混排时是一行标题 + **两行小字**：流程名·节点 / 项目·经办人·卡在哪。
   * 单模板时不加第二行 —— 那一行只会把"模板名"重复一遍。
   */
  const global = !!S.flowGlobal;
  const multiFlow = global || !S.flowTemplate;
  const q = String(S.filter ?? '').trim().toLowerCase();
  const all = S.flowRuns ?? [];
  const runs = global && q
    ? all.filter((r) =>
        [r.title, r.projectName, r.templateName, r.nodeName, r.assigneeName]
          .some((x) => String(x ?? '').toLowerCase().includes(q)))
    : all;
  $('listBody').innerHTML = runs.length
    ? runs
        .map((r) => {
          const b = runBadge(r);
          // 模板被删过的老实例仍要占住这一段，否则副行会悄悄变成"节点 · 人"，看不出少了什么
          const flow = r.templateName ?? (r.templateId ? '流程已删除' : '');
          const sub = multiFlow
            ? [flow, r.nodeName].filter(Boolean).join(' · ')
            : [r.nodeName, r.assigneeName, r.stuck].filter(Boolean).join(' · ');
          // 项目名在**按项目筛过的清单**上是面包屑，在这儿再说一遍是重复；全量时才写
          // 「卡在哪」两档都认：stuck（等人处理/超时）与 waiting（没人办，等你指派）——
          // 只看 stuck 的话，「已阻塞」这一档有半数的行会空掉第三行，行高忽高忽低。
          // 与徽标同一个词的（比如都叫「等你验收」）不重复写第二遍。
          const why = r.stuck || (r.waiting && r.waiting !== b.text ? r.waiting : '');
          const sub2 = multiFlow
            ? [global && !S.flowProjectId ? (r.projectName ?? '未归属') : '', r.assigneeName, why]
                .filter(Boolean).join(' · ')
            : '';
          return `<div class="item ${r.id === S.flowRunId ? 'active' : ''}" data-run="${esc(r.id)}">
            <div class="who">
              <div class="line1"><b>${esc(r.title)}</b><span class="flow-t ${b.cls}">${esc(b.text)}</span></div>
              <div class="line2">${esc(sub || '还没开始')}</div>
              ${sub2 ? `<div class="line3">${esc(sub2)}</div>` : ''}
            </div>
          </div>`;
        })
        .join('')
    : (global
        ? `<div class="empty" style="padding:24px 12px">${
            q ? `没有对得上「${esc(S.filter.trim())}」的实例` : '还没有跑过流程'
          }</div>`
        // 单模板视图：左栏只说状态，**动作留给右页**（那边有一颗「发起一条」大按钮，
        // 这里再写一句"点左栏顶上的 ＋"就是同一句话在两处各说一遍，2026-12-05 用户已经嫌过）。
        : '<div class="empty" style="padding:24px 12px">还没有发起记录</div>');
  $('listBody').querySelectorAll('[data-run]').forEach((el) => {
    el.onclick = () => paintRun(el.dataset.run).catch((e) => toast(e.message, 'error'));
  });
}



export function renderRunEmpty() {
  // 还没发起过：说清楚下一步点哪儿，别给个死页。
  // 没有页头：左栏顶上已经是「工作台 › 模板名」，右页头再写一遍就是重复。
  $('flowView').innerHTML = `
    <div class="detail-body run-wrap">
      <div class="wip">这个流程还没有发起过
        <div style="margin-top:14px"><button class="primary" data-run-new>发起一条</button></div>
      </div>
    </div>`;
  S.view = 'flow';
  showView('flow');
  $('flowView').querySelector('[data-run-new]')?.addEventListener('click', () => openFlowStart(S.flowTemplate));
}



/**
 * **实例总览**（2026-12-04）：跨模板、跨项目的所有实例，左栏一列。
 *
 * 为什么单开这一页：以前实例只能从「某条模板的发起记录」里翻（`/templates/:id/runs`），
 * 「这个项目现在有几条在跑」在界面上答不出来 —— 项目页的「流程实例 N」也就成了死数字。
 *
 * 入口两处，同一份实现：
 *   · 项目主页「流程实例 › 查看全部」→ 带 `projectId`（只这一项）；
 *   · 流程页页头的「实例」页签 → 不带（全部）。
 * 点行仍走 `paintRun` —— 它自带详情请求和整页渲染，不另写一份详情页。
 */
export async function openRunBrowser({ projectId = null, projectName = null, pickRunId = null } = {}) {
  S.flowMode = 'run';
  S.flowGlobal = true;
  S.flowProjectId = projectId;
  if (pickRunId) S.flowRunId = pickRunId;
  setNav('workflows', { skipOpen: true });
  document.body.classList.remove('no-list');
  // 面包屑：带项目就写项目名（"这是哪个项目的实例"），不带就是「流程实例」
  setListTitle([{ label: '工作台', to: 'workbench' }, { label: projectName || '流程实例' }]);
  setRoute('flowRun', { template: null, run: pickRunId ?? null });
  // 总览页不发起新单：发起得先选模板，入口在模板页和看板
  $('listAction').classList.add('hidden');
  /*
   * 左栏底部固定条在模板视图里挂着「全部实例 / 已归档」—— 进到总览必须清掉，
   * 否则那两条还立在这儿，点「已归档」会跳回模板清单（同一个位置说着两件事）。
   */
  const foot = $('listFoot');
  if (foot) foot.innerHTML = '';
  const searchBox = $('search').closest('.list-search');
  searchBox?.classList.remove('hidden');
  if (searchBox) $('search').placeholder = '搜实例';

  const qs = `?limit=200${projectId ? `&projectId=${encodeURIComponent(projectId)}` : ''}`;
  const [tplRes, runRes] = await Promise.allSettled([
    api('/api/workflows/templates'),
    api('/api/workflows/runs' + qs),
  ]);
  S.flowTemplates = tplRes.status === 'fulfilled' ? (tplRes.value.templates ?? []) : [];
  S.flowRuns = runRes.status === 'fulfilled' ? (runRes.value.runs ?? []) : [];

  renderRunList();
  if (pickRunId) await paintRun(pickRunId);
  else renderRunBrowserEmpty(projectName);
}

function renderRunBrowserEmpty(projectName) {
  // 空态只在**右页**说下一步去哪儿（左栏那行只写"还没有跑过流程"）——
  // 两边各写一遍等于同一句话在屏幕上出现两次，而且左栏窄，写长了就折行。
  $('flowView').innerHTML = `
    <div class="detail-body run-wrap">
      <div class="wip">${
        (S.flowRuns ?? []).length
          ? '从左栏挑一条，看它走到哪了'
          : (S.flowProjectId
              ? `「${esc(projectName || '这个项目')}」还没有跑过流程<br /><span class="dim" style="font-size:12px">发起入口在任务看板，或流程模板页的「发起一条」</span>`
              : '还没有跑过流程<br /><span class="dim" style="font-size:12px">发起入口在任务看板，或流程模板页的「发起一条」</span>')
      }</div>
    </div>`;
  S.view = 'flow';
  showView('flow');
}



export async function paintRun(id) {
  // **重画整页会连对话栏一起冲掉**：runHTML 里那栏是 is-hidden 的，
  // 于是"发一条消息"或"5 秒轮询"都会把它变成收起状态（回车后自动关闭，踩过）。
  // 所以先把开合状态和草稿记下来，画完再还原。
  const draft = $('ncInput')?.value ?? '';
  const chatOpen = !!ncCtx && !$('ncCol')?.classList.contains('is-hidden');

  // 实例页只拉实例数据 —— 额度功能 2026-11-16 退场，曾经这里还要顺带拉今日用量。
  const v = await api('/api/workflows/runs/' + encodeURIComponent(id));
  S.flowRunId = id;
  S.flowRun = v;
  S.flowTemplate = v.templateId ?? S.flowTemplate;
  // 左栏面包屑第二段是**模板名**（这一栏就是模板下的发起记录）；换 run 时也刷一遍，
  // 万一这条 run 属于别的模板（理论上不会，但数据是老的时候可能），标题别停在上一份。
  // 只到二级：工作台 › 模板名（中间没有「流程编排」，见 openFlowRun 的注释）。
  const tplNow = (S.flowTemplates ?? []).find((t) => t.id === S.flowTemplate);
  if (S.flowGlobal) {
    // 总览里第二段写**项目名**：写模板名会让人以为自己还在那条模板的发起记录里
    const pid = v.projectId ?? S.flowProjectId;
    const pname = v.projectName ?? (S.projects ?? []).find((x) => x.id === pid)?.name ?? null;
    setListTitle([{ label: '工作台', to: 'workbench' }, { label: pname || '流程实例' }]);
  } else {
    setListTitle([{ label: '工作台', to: 'workbench' }, { label: tplNow?.name ?? '发起记录' }]);
  }
  /*
   * **左栏那一行也要跟着换成这份新的。**
   *
   * `S.flowRuns` 是**进这一页时**拉的快照，而 `renderRunList` 画的就是它。
   * 详情这份 `v` 是刚拉回来的、新的 —— 只重画列表而不把快照里那一行换掉，
   * 列表就会一直显示旧状态。用户实报："列表里记录的状态和详情里顶部的状态不一致"
   *（列表「已阻塞」、详情「已终止」，服务端数据是「已终止」）。
   *
   * 换掉对应那一行就够：一份数据、两处显示，不该各拉各的。
   * （注意只能换这一行 —— 别人的状态这次没拉，不能顺手刷成同一个值。）
   */
  const at = (S.flowRuns ?? []).findIndex((r) => r.id === v.id);
  if (at >= 0) S.flowRuns[at] = v;
  else S.flowRuns = [v, ...(S.flowRuns ?? [])];
  renderRunList();
  /*
   * **滚动位置跟着内容一起保留**（2026-11-14 用户实报：点「重跑这一步」页面跳回最顶上，
   * 时间轴长的流程得重新滚下来找那一步）。滚的容器是 `.run-wrap`，整块 innerHTML 重建时
   * 它一起被换新、scrollTop 归零 —— 换之前抄下来、换完还回去（新内容更矮时浏览器会自己
   * 收敛到合法值）。重跑 / 通过 / 驳回 / 实时刷新都走 paintRun，一处修复全覆盖。
   */
  const keepScroll = $('flowView').querySelector('.run-wrap')?.scrollTop ?? 0;
  $('flowView').innerHTML = runHTML(v);
  const scroller = $('flowView').querySelector('.run-wrap');
  if (scroller && keepScroll) scroller.scrollTop = keepScroll;
  S.view = 'flow';
  showView('flow');
  wireRun(v);
  if (chatOpen) {
    $('ncCol')?.classList.remove('is-hidden');
    const inp = $('ncInput');
    if (inp && draft) inp.value = draft;
    await refreshNodeChat();
  }
  savePlace(); // 记下"在看哪条流程"，刷新回到这儿
  watchRunStep(id, v);
}



/**
 * 盯住**当前这一步在跑的那次运行**，跑完再重画一次。
 *
 * 取代了原来的 5 秒轮询。为什么要换：
 *   · 轮询是"缺推送"的替代品 —— 而推送机制（streamRun）早就有了，流程页只是没用
 *   · 每 5 秒整块 `innerHTML` 重建，会透过遮罩看见 → 弹窗"有频率地闪"（用户报的）
 *   · 顺带把"他正在办 → 办完了"从"最多晚 5 秒"变成**实时**
 *
 * 没有在跑的（等审批、卡住、终态）就什么都不订 —— 那种情况本来就不会自己变。
 */
export function watchRunStep(id, v) {
  const cur = (v.tasks ?? [])[v.tasks?.length - 1];
  const runningId = cur?.runningRunId ?? null;
  if (!runningId) {
    // 这一步没在跑 → 收掉连接，别白占着
    if (runStream && runStream.forRun === id) {
      runStream.close();
      runStream = null;
    }
    return;
  }
  if (runStream && runStream.forRun === id && runStream.agentRunId === runningId) return; // 已经订着这条
  runStream?.close();
  runStream = { forRun: id, agentRunId: runningId, close: null };
  const handle = streamRun(runningId, {
    onDone: () => {
      runStream = null;
      // 落库比 __done 稍晚一点：等一小会儿再取，免得拿到半截（跟消息模块一个处理）
      setTimeout(() => {
        if (S.view === 'flow' && S.flowMode === 'run' && S.flowRunId === id) {
          paintRun(id).catch(() => {});
        }
      }, 300);
    },
    // 断线让 EventSource 自己重连；重连后服务端会把这次运行的事件重放一遍（含 __done）
    onReconnect: () => {},
  });
  runStream.close = handle.close;
}


export let runStream = null;



/** 收掉实例页那条实时流（离开工作流页时调） */
export function closeRunStream() {
  runStream?.close?.();
  runStream = null;
}



export function durText(ms) {
  if (!ms) return '';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} 秒`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m} 分 ${s % 60} 秒` : `${Math.floor(m / 60)} 小时 ${m % 60} 分`;
}



/**
 * 这一步**该怎么标**：状态 + 要不要再单独说结局。
 *
 * 为什么要这个函数：`decision` 和 `status` 会互相重复 ——
 * 一条办完的步骤是 `已完成 + 通过`，而「通过」就是「已完成」的默认出路，
 * 两个标签并排等于同一句话说两遍（用户指出"重复了"）。
 *
 * 规则：**默认结局不再重复，例外的才露出来**。
 *   · 已完成 + 通过          → 只留「已完成」
 *   · 已完成 + 驳回 / 终止    → 留（办完了，但结局不是正常那个 —— 不矛盾，能并排）
 *   · **没办完 + 终止**       → **合成一句话**，不并排
 *
 * ⚠️ 最后那条是用户实报改的。终止流程时，那一步如果还没开跑，数据就是
 * `status=待办, decision=终止`（见 workflows.decide：终止不受任务状态限制，
 * 原来是"进行中"才降级成已完成，其余原样保留）。界面上并排出现「待办」「终止」，
 * 读起来像**两个互相打架的状态**（用户问："为什么有两个状态"）。
 * 可它其实是同一件事：**这一步还没办完，流程就被终止了**。
 * 所以合成一句 `「待办」时被终止` —— 措辞统一，不维护一张 status→说法 的映射表。
 */
export function stepOutcome(t) {
  const decision = t.decision ?? null;
  if (decision === '终止' && t.status !== 'done') {
    return { status: `${statusText(t.status)}时被终止`, decision: null, terminal: true };
  }
  const implied = t.status === 'done' && decision === '通过';
  return { status: t.status, decision: implied ? null : decision, terminal: false };
}



/**
 * 执行结果里的一颗**产物**：改动的文件 或 一条链接。
 *
 * 文件点一下复制路径 —— 平台没有"打开这个文件"的通道（产物可能在经办人的机器上），
 * 复制是最小可用的动作；链接点一下直接开。
 * 文案里只放文件名/标题，完整路径进悬停 —— 一屏要能扫完，而不是读一串目录。
 */
export function artChipHtml(a) {
  const isLink = a.kind === 'link';
  const label = a.label || a.target;
  return `<button class="run-art ${isLink ? 'link' : 'file'}" type="button"
    ${isLink ? `data-art-open="${esc(a.target)}"` : `data-art-copy="${esc(a.target)}"`}
    title="${esc(isLink ? a.target : `${a.target}（点击复制路径）`)}">
    ${isLink ? ICON_LINK : ICON_FILE}<span>${esc(label)}</span></button>`;
}



export function runHTML(v) {
  const b = runBadge(v);
  const curNode = (v.nodes ?? []).find((n) => n.id === v.currentNodeId) ?? null;
  // **没执行人 = 停在这儿**，这是要一眼看出来的阻塞
  //
  // ⚠️ 判据必须是**当前任务实际的经办人**（`v.assigneePersonaId`，派活时落到任务上的那个），
  //    不能看模板节点有没有人名（`curNode.assigneeName`）—— 2026-11-13 实报：
  //    按岗位自动指派的节点（`roleKey`）模板里**本来就不写人名**，`assigneeFor()` 当场查岗位，
  //    于是 `curNode.assigneeName` 恒为 null ⇒ blocked 恒为 true ⇒ 行内动作（含「重跑这一步」
  //    和通过/驳回）全被吞掉，而界面上明明写着经办人是张坤。模板点没点名是"谁该来"，
  //    任务上的人才是"现在谁在办"。
  const blocked = v.status === 'doing' && !v.assigneePersonaId;

  const acts = [];
  if (v.status === 'doing') {
    // （顶部只放"对整条流程"的操作 —— 步骤级的动作都在下面时间轴那一步的行里，
    //   混在一起会点错。用户要求去掉顶部这个。）
    //
    // 措辞带上"流程"：步骤行上也有个结局标签写着「终止」（那是**这一步的结局**，不是按钮）。
    // 两颗东西同名同形，用户实报看混过 —— 所以这颗必须说清它管的是**整条流程**。
    acts.push('<button class="danger" data-run-decide="终止">终止流程</button>');
  }
  // 删除放在最后，任何状态都能删（流程自己的记录而已，不碰别人的会话）
  acts.push('<button class="danger" data-run-del title="删掉这条流程记录（不动各经办人的对话）">删除</button>');

  /*
   * 当前这一步的动作**按频率分两处**。以前是整排摆在流程底部那条 `.run-now` 里，
   * 那条的问题不是审美：时间轴最后一行**本来就是"当前这一步"**，底部再摆一遍
   * 等于同一个东西两个家；而且按钮离它作用的那个节点很远。
   *
   *   · 快乐路径（通过 / 驳回 / 失败后的重跑）→ 直接长在**当前那一步的行内**，还是 1 次点击
   *   · 收拾类（改指派）→ **也长在"当前这一步"那一行里**：点「经办人」弹人选人。
   *     以前这些在右侧栏的「任务卡」标签里，任务卡**已经撤掉** —— 为了改个状态要先开个面板，
   *     而这块信息本来就属于那一步。历史步骤那几行是纯文本（服务端只认当前任务）。
   *   · 改状态**没有入口**（2026-11-13 用户拍板）：状态字只显示，归流程引擎管 ——
   *     失败点「重跑」、待验收走「通过/驳回」，手改状态只会造两本账。
   */
  const inlineActs = [];
  if (v.status === 'doing' && !blocked) {
    // 「派活，开始这一步」这颗按钮去掉了（2026-10-17 对齐同类产品：待办即执行）——
    // 停在待办的步骤会被调度节拍自动派出（他正忙就 30 秒后再试），人没什么可点的。
    // 留一行说明代替按钮：不解释的话，"这步怎么不动"又得靠猜。
    if (v.taskStatus === 'todo') inlineActs.push('<span class="dim">待办 —— 马上自动派活，不用点任何东西（他正忙就 30 秒内再试）</span>');
    /*
     * 「重跑这一步」（2026-11-13 **加回来**）。
     *
     * 2026-10-18 曾删掉这颗、让"改状态成待办"代替（同一件事不留两个入口）。实测下来那条路
     * 不成立：入口藏在「状态」那颗字里，而失败时下拉里连 `failed` 都不出现（选项只有
     * 待办/已阻塞/已完成）—— 人看到的是一排"改哪个都不对"的选项（用户 2026-11-13 实报）。
     * 「失败后再办一次」是高频快乐路径，就得有一颗明说的按钮。
     *
     * 接口仍是同一个 `/retry`（= setStepStatus 'todo'，改回待办并立刻派活），不是新实现。
     * ⚠️ 状态下拉**原样不动**：那套状态牵扯"想法拖进待办就自动开工"等多处，要统一规划。
     */
    if (v.taskStatus === 'failed' || v.taskStatus === 'blocked') {
      const why = v.taskStatus === 'failed' ? '这一步上次失败了' : '这一步被标成已阻塞';
      inlineActs.push(
        `<button class="primary" data-run-retry title="${why} —— 会重新派给经办人再办一次">重跑这一步</button>`,
      );
    }
    if (v.taskStatus === 'review') {
      if (v.outlets?.approve) {
        inlineActs.push(`<button class="primary" data-run-decide="通过">确认这一步完成 → ${esc(v.outlets.approveTo ?? '')}</button>`);
      }
      if (v.outlets?.reject) inlineActs.push(`<button data-run-decide="驳回">驳回 → ${esc(v.outlets.rejectTo ?? '')}</button>`);
    }
  }

  const lastTaskId = (v.tasks ?? [])[v.tasks.length - 1]?.id;
  // 哪些节点勾了「需要人工确认完成」——实例页也要在节点上标出来（用户要求），
  // 不然"这一步干完会不会停下来等人"只能靠记。设计器的节点卡上是同一个标签。
  const manualNodes = new Set((v.nodes ?? []).filter((n) => n.manual).map((n) => n.id));
  /*
   * 提示按"它说的东西属于谁"分三层，不都堆在页面顶上：
   *   ① 状态（进行中/已完成/已终止）        → 顶栏那颗胶囊（已有）
   *   ② 现在怎么样（正在跑/等你确认/已阻塞…）→ **那一步的执行结果里第一行**（见下面 state）
   *   ③ 结束了怎么办                       → **时间轴末尾**（见 endedHint）
   *
   * 这么分的原因：② 原来也挂在页面顶部，而这些文案**自带节点名**
   *（「部署」已阻塞，等人处理）—— 它正下方那一行就写着「部署」，
   * 同一个名字上下挨着说两遍。层级放错了，不是位置偏了几像素。
   *
   * ⚠️ 原来还留了一条顶部横幅：「这一步停住了：流程里找不到当前节点」（数据异常）。
   *    用户要求**也收进执行结果**，所以就挂在时间轴最后那一步上 ——
   *    没有当前节点时，最后那一步就是"当前这一步"。
   */
  /*
   * 数据异常：流程在跑、却**找不到当前节点** —— 典型是模板改过（这一步被删了／重排了），
   * 实例的 currentNodeId 就悬空了。
   *
   * 这条必须排在"等你指派"前面：**指派也没用**，那一步在模板里连出口都没有，
   * 派了人也点不到「通过」。原来它被 v.waiting 盖住，页面只说"没人办，等你指派"，
   * 人就会一直卡在那儿点（用户 2026-10-14 那条「部署」就是这么停住的）。
   */
  const curNodeName = v.tasks?.find((t) => t.id === lastTaskId)?.nodeName ?? '当前这一步';
  const orphan =
    v.status === 'doing' && !curNode
      ? `「${curNodeName}」这一步在流程模板里已经没有了 —— 指派也没用。` +
        '把状态改成「已完成」可以直接收尾（流程完成）；要接着往下走，就去「工作流」把它补回模板。'
      : '';
  // 终态：它是"到此结束"的结论，属于时间轴尾部，不属于开篇。
  const endedHint =
    v.status === 'doing'
      ? ''
      : `<div class="run-end">这条流程已经「${esc(v.status)}」，不能再流转了。
           要再跑一遍，用左栏顶部的「＋」发起一条新的。</div>`;
  /*
   * 「结束」也是时间轴上的一个节点 —— 和流程图对得上。
   *
   * 用户 2026-10-14：最后一步（部署）的出口就是「结束」，可时间轴走到最后一步就没了，
   * 看着像"流程断在这儿"。所以尾部和「开始」对称地画一个终点：
   *   · **到了**（流程已完成）→ 绿点 + 结果，结果用服务端那句 note（形如「通过「部署」」）；
   *   · **没到** → 灰点 + 写清是**哪几步通过之后**会走到这里（出口声明里 approve === 'end' 的那些）。
   * 「已终止」是"没走到终点就散了"：这时不把它画成已到达，灰着就好（上面 endedHint 会说明原因）。
   */
  const endFrom = (v.nodes ?? []).filter((n) => n.approve === 'end').map((n) => n.name);
  const reachedEnd = v.status === 'done';
  const endStep = `<div class="run-step end ${reachedEnd ? 'done' : 'ahead'}">
        <span class="run-dot"></span>
        <div class="run-step-head"><b>结束</b>${reachedEnd ? '<span class="run-st">已完成</span>' : ''}</div>
        <div class="run-who"><span><i>${reachedEnd ? '结果' : '怎么走到'}</i>${
          reachedEnd
            ? esc(v.note || '流程已完成')
            : orphan
              ? `当前这一步（「${esc(curNodeName)}」）在模板里已经没有了 —— 把它改「已完成」就直接收尾到这儿`
              : endFrom.length
                ? `${esc(endFrom.join('、'))} 通过后走到这里，流程结束`
                : '<span class="dim">模板里没有节点指向结束</span>'
        }</span></div>
      </div>`;
  const history = (v.tasks ?? [])
    .map((t) => {
      const oc = stepOutcome(t);
      // **没办完就被终止**的那一步单独一档颜色：它不是"在跑"（原来的蓝），也不是失败。
      // 蓝点会让它看着像"还在进行中"，而这条流程早就停了。
      const cls = oc.terminal
        ? 'gone'
        : t.status === 'done' ? 'done'
        : (t.status === 'failed' || t.status === 'blocked') ? 'fail'
        : t.status === 'review' ? 'wait'
        : 'run';
      const meta = [t.assigneeName ?? '没人', t.visit > 1 ? `第 ${t.visit} 次` : '', durText(t.elapsedMs)]
        .filter(Boolean)
        .join(' · ');
      const canTalk = !!t.conversationId && t.status !== 'todo';
      // 能不能通到任务卡：服务端给了「已有卡」或「能现开」之一就行（见 viewTask 的说明）
      const canOpenCard = !!t.projectTaskId || t.canOpenTaskCard === true;
      // 这一步的记录（状态 / 经办人 / 第几次 / 时间 / 耗时）现在全在这一行的属性行里，
      // 不用再开一个面板 —— 任务卡就是为此撤掉的。
      const isCur = t.id === lastTaskId;
      // 改指派就是上面那行本身（点经办人），这里不再摆第二套；状态只显示、不可改（2026-11-13 拍板）。
      /*
       * **任务卡入口 = 节点名后面的「查看」图标**（2026-11-14 用户拍板，第三次改）：
       * 「已往来 N 条」那个数数的是流程对话里的系统消息（派活 / 完成通知），
       * 卡上的评论一条不数 —— 数字和卡对不上，不如不写。现在只剩一颗安静的卡片图标
       * （开的就是「任务卡」，图形即语义；眼睛撞了密码显隐的形，气泡又回到老的错位），
       * 点开任务卡；流程没挂项目（开不了卡）时退回对话栏
       * （三条路的接线共用，见下方 data-run-card）。通不到任何地方就不画按钮。
       */
      const talkable = canOpenCard || canTalk;
      const cardView = talkable
        ? `<button type="button" class="run-card-view" data-run-card data-task="${esc(t.id)}" title="${canOpenCard
            ? (t.projectTaskId ? '打开这一步的任务卡' : '打开任务卡（第一次点会建一张）')
            : '打开对话'}" aria-label="查看这一步的任务卡"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="5" width="16" height="14" rx="2.5"></rect><path d="M8.5 10h7M8.5 13.5h4.5"></path></svg></button>`
        : '';
      // 行内放**当前这一步的动作**：通过的快乐路径 + 失败/受阻后的「重跑这一步」；
      // 改指派仍是上一行的入口（点「经办人」）；状态没有编辑入口（2026-11-13 拍板）。
      // 「没人可派」那种不在这儿再摆一颗"指派给谁" —— 上一行「经办人」本身就是入口，
      // 摆两颗是同一个动作两个按钮。
      const inline = isCur && inlineActs.length ? `<div class="run-acts">${inlineActs.join('')}</div>` : '';
      /*
       * 「现在怎么样」**写在这一步上**，不往页面顶上喊（见上面分层的说明）。
       * 文案里不含节点名 —— 服务端已经从理由里去掉了，这一行的标题就是那个节点名。
       *   bad   要你动手：已阻塞 / 失败 / 超时 / 找不到当前节点
       *   quiet 只是告知：正在跑 / 等你确认 / 还没派活 / 没人办
       * 服务端对同一个 run 只会给 stuck 或 waiting 之一，不会两个都有。
       */
      const now = isCur ? orphan || v.stuck || v.waiting || '' : '';
      /*
       * 「现在怎么样」（等人处理 / 正在跑 / 等你确认…）原来单开一个框挂在执行结果**上面**。
       * 现在并进执行结果里 —— 它跟"这一步干出来什么"本来是同一件事的两面
       * （干完了什么 + 现在卡在哪），上下两个框并列看着像两条互不相干的提示（用户要求去掉）。
       */
      /*
       * 这一步"谁办的 / 什么时候办的 / 办了多久"。
       *
       * 原来这三样挤在标题行右侧一小串（`.run-meta`：`波哥 · 第 2 次 · 17 秒`），
       * 而「经办时间」**压根没露出来** —— 要看全得点开任务卡。用户要求摊在每步下面，
       * 现在不用开卡就能读全。
       *
       * 缺的字段用「—」而不是整条藏掉：一眼看得出"这三样本来就该有"，
       * 而不是"这一步少了点什么"。
       */
      // **当前这一步能改指派，历史步骤不能**（服务端只认"当前任务"，见 assignCurrentStep）。
      // 经办人做成选择器（点一下弹选项）；不能改的退回纯文本 ——
      // 不做成禁用态：既占地方，又让人以为是坏了。
      const alive = v.status === 'doing';
      const canAssign = isCur && alive && ((S.personas ?? []).length > 0 || (S.experts ?? []).length > 0);
      // 经办人后面**不再摆按钮**（2026-10-21）：那颗气泡 2026-10-19 起开的是任务卡，
      // 气泡图标语义错位 —— 入口是节点名后面的「查看」眼睛（见 cardView）。
      const who = `<div class="run-who">
          <span><i>经办人</i>${
            canAssign ? '<span class="run-pick" id="runAssigneeMount"></span>' : esc(t.assigneeName ?? '没人')
          }${t.visit > 1 ? ` · 第 ${t.visit} 次` : ''}</span>
          <span><i>经办时间</i>${
            t.startedAt ? esc(new Date(t.startedAt).toLocaleString('zh-CN')) : '—'
          }</span>
          <span><i>耗时</i>${esc(durText(t.elapsedMs) || '—')}</span>
        </div>`;
      /*
       * 「执行结果」—— 标题就用**任务卡里那个字段名**（用户当时定的），
       * 别在这一处改口叫"经办信息"：同一个东西两个名字，是前面刚统一过的毛病。
       *
       * 内容**三选一**（2026-10-18 用户要求：简洁明了）：
       *   ① 有产物 → 只列产物（文件 / 链接）；
       *   ② 没产物 → 一句话"做了什么"；
       *   ③ 失败   → 报错原文。
       * 不再整段贴模型的自述 —— 那段开头多是"我先看了一下…"的铺垫，
       * 真正要看的（改了哪个文件 / 报了什么错）在后面，而 note 早就被截断了；
       * 所以拆分在服务端拿**全文**做完，存进 result（见 resultOf）。
       */
      const r = t.result ?? null;
      const arts = (r?.artifacts ?? []).filter((a) => a?.target);
      // error = 执行失败原文；blocked = 员工自报受阻（2026-10-23）—— 原因必显，
      // 哪怕同时列了产物（"能干的部分干了，卡在 XX" 是两句话都要看的）
      const err = r?.state === 'error'
        ? r.error || '执行失败'
        : r?.state === 'blocked'
          ? `受阻：${r.summary || '经办人报告干不下去，原因没写清'}`
          : '';
      // 有产物就不再补一句话：用户要"有产物展示产物"，两样并排等于又说一遍
      const line = !err && !arts.length ? (r?.summary ?? '') : '';
      /*
       * 「执行结果」跟上面三行属性（经办人 / 经办时间 / 耗时）**同一套排版**：
       * 标签定宽在左、值占右边其余 —— 结果框不再整行另起（用户要求跟其他属性统一）。
       * 框里装什么（现状 / 报错 / 产物 / 一句话）不变，只是挪进了"值"的位置。
       */
      const result =
        now || err || arts.length || line
          ? `<div class="run-note-row"><div class="run-note-label">执行结果</div><div class="run-note">${
              now
                ? `<div class="run-state ${v.stuck || orphan ? 'bad' : 'quiet'}">${
                    v.stuck || orphan ? '⚠️ ' : ''
                  }${esc(now)}</div>`
                : ''
            }${err ? `<div class="run-err">${esc(err)}</div>` : ''}${
              arts.length ? `<div class="run-arts">${arts.map(artChipHtml).join('')}</div>` : ''
            }${line ? `<div class="run-sum">${esc(line)}</div>` : ''}</div></div>`
          : '';
      return `<div class="run-step ${cls}${isCur ? ' cur' : ''}">
        <span class="run-dot"></span>
        <div class="run-step-head">
          <b>${esc(t.nodeName)}</b>
          ${cardView}
          ${/* 勾了「需要人工确认完成」的节点在这儿挂个标签：一眼看出"这步跑完会停下来等人"。
                跟设计器里节点卡上那个是同一个标签、同一套 .tag-inline 药丸。 */ ''}
          ${manualNodes.has(t.nodeId) ? '<em class="tag-inline" title="办完停住，等你确认才往下走">需人工确认</em>' : ''}
          ${
            /* 状态**只显示、不改**（2026-11-13 用户拍板）：状态跟着流程引擎走 ——
               失败了点「重跑这一步」、干完了走「通过/驳回」，人手改状态只会造成
               "卡一个状态、实例另一个状态"的两本账（当天上午刚修过一回）。
               服务端 /status 接口和 statusChoices 原样保留，等状态那套统一规划。 */
            `<span class="run-st">${esc(statusText(oc.status))}</span>`
          }
          ${oc.decision ? `<span class="run-dec">${esc(oc.decision)}</span>` : ''}
        </div>
        ${who}
        ${result}
        ${inline}
      </div>`;
    })
    .join('');

  // 还没走到的节点：灰着列出来，好知道后面还有几步
  const done = new Set((v.tasks ?? []).map((t) => t.nodeId));
  const ahead = (v.nodes ?? [])
    .filter((n) => !done.has(n.id))
    .map(
      (n) => `<div class="run-step ahead">
        <span class="run-dot"></span>
        <div class="run-step-head"><b>${esc(n.name)}</b>${
          n.manual ? '<em class="tag-inline" title="办完停住，等你确认才往下走">需人工确认</em>' : ''
        }</div>
        ${/* 还没走到：只有"指定了谁"这一条有内容，时间和耗时留空不写破折号 ——
              这一步还没跑，摆两行「—」是噪音。 */ ''}
        <div class="run-who"><span><i>经办人</i>${esc(n.assigneeName ?? '没人可派')}</span></div>
      </div>`,
    )
    .join('');

  return `
    <div class="run-page">
      <div class="run-left">
        <!-- 顶栏：只属于左边这一栏（右边对话栏自带一条头，两栏等高，见 .run-head 那条规则）。
             左边是推拉列表面板的按钮 + 标题 + 状态徽标，右边是动作。
             返回按钮统一去掉了：回工作台 / 换一条记录都点左栏那一行。 -->
        <div class="detail-head run-head">
          <!-- ⚠️ 顶栏最左边原来有一枚「«」推拉按钮（收起/放出最左侧的列表面板）。
               2026-10-19 用户要求去掉这一页的收缩展开：这一页的左栏是**发起记录**，
               换一条记录全靠点它 —— 收起来等于把自己唯一的路收掉，而省下的那点宽度
               换不来什么（右边还有一整栏对话）。整页统一：**左栏常驻，不推拉**。
               所以这里不再有前置按钮，页头最左边就是标题（跟其它子页一个规矩）。
               面包屑（工作台 › 模板名）在左栏顶上，这里只写**这一条 run 的标题**。 -->
          <div class="head-title"><b>${esc(v.title)}</b>
            <span class="flow-badge ${b.cls}">${esc(b.text)}</span></div>
          <div class="head-actions">${acts.join('')}</div>
        </div>
        <div class="detail-body run-wrap">

      ${/* 「这条流程是什么」：哪个流程 / 归属项目 / 创建时间 / 想法。
             这四条原来散着、或者根本看不见：
               · 流程：**原来压根没有**（2026-12-05 用户：截图圈着实例列问「显示是哪个流程」）——
                 标题是发起时自己填的（「水煮沉浮」），看完全页也答不出这是哪条流程的单子；
               · 项目：顶栏挂了个小胶囊 —— 就在这块正上方，同一屏里说两遍 → 收到这儿
               · 想法：原来是时间轴「开始」节点里的那段 —— 那块就在这一块正下方，
                 同一句话上下挨着显示两遍 → 也收到这儿
               · 创建时间：以前压根没露出来（viewRun 只给当前任务的 startedAt）
             现在集中成一处；时间轴从「开始」往下就是纯粹的流转记录了。 */ ''}
      <div class="run-facts">
        <div class="rf-row">
          <span class="rf-k">所属流程</span>
          <span class="rf-v">${
            v.templateName
              ? esc(v.templateName)
              : '<span class="dim">流程已删除（只留了这条实例的记录）</span>'
          }</span>
        </div>
        <div class="rf-row">
          <span class="rf-k">归属项目</span>
          <span class="rf-v">${
            v.projectName
              ? esc(v.projectName)
              : '<span class="dim">没选项目 —— 每一步统一在「默认项目」目录里跑</span>'
          }</span>
        </div>
        <div class="rf-row">
          <span class="rf-k">创建时间</span>
          <span class="rf-v">${v.createdAt ? esc(new Date(v.createdAt).toLocaleString('zh-CN')) : '—'}</span>
        </div>
        <div class="rf-row">
          <span class="rf-k">想法</span>
          <span class="rf-v">${v.intent ? esc(v.intent) : '<span class="dim">（发起时没填）</span>'}</span>
        </div>
      </div>

      <div class="run-steps">
        ${/* 「开始」也是时间轴上的一个节点 —— 和流程图对得上。
              它的内容是"发起时填的想法"，但那段话现在在上面的 .run-facts 里了
              （两块紧挨着，同一句显示两遍是纯重复）—— 所以这里只留节点标记。 */ ''}
        <div class="run-step start">
          <span class="run-dot"></span>
          <div class="run-step-head"><b>开始</b></div>
          ${/* 发起人也走同一套"标签 + 值"，跟下面每一步的「经办人」对齐 */ ''}
          <div class="run-who"><span><i>发起人</i>我</span></div>
        </div>
        ${history || '<div class="wip">还没有流转记录</div>'}
        ${ahead}
        ${endStep}
      </div>
      ${/* 终态提示挂在<b>时间轴末尾</b>：它是"到此结束"的结论，不属于开篇。
             原来在页面最顶上压着流程信息，一眼看去很违和（用户报的）。 */ ''}
      ${endedHint}

      </div>
      </div>
      <!-- 第二栏：点节点上的「对话」才出现（不是浮层，各占各的宽） -->
      <div class="nc-col is-hidden" id="ncCol">
        <div class="nc-head">
          <b id="ncTitle">对话</b>
          ${/* 这里原来是「对话 / 任务卡」两个标签。任务卡撤了（内容全搬进了时间轴各步），
                只剩对话，标签行也就没必要了 —— 留一根一行两个标签的横条只会让人去找另一个。 */ ''}
          <!-- 是"收起这一栏"，不是"关掉弹窗" —— 所以用折叠面板的图标，不用 ✕ -->
          <button class="icon-btn" type="button" data-nc-close title="收起这一栏" aria-label="收起这一栏">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor"
                 stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <rect x="3" y="4" width="18" height="16" rx="2.5" />
              <path d="M15 4v16" />
            </svg>
          </button>
        </div>
        <div class="nc-msgs" id="ncMsgs"></div>
        <div class="nc-say">
          <!-- <b>复用主聊天框那套</b>（.input-wrap + .input-tools）：
               边框、焦点环、textarea 的 padding/字号/resize 全在那儿了。
               自己再写一套 .nc-say-box 的结果是"看着像个裸 textarea"——踩过。 -->
          <div class="input-wrap">
            <textarea id="ncInput" rows="5" placeholder="${isNarrowPh() ? '' : '说点什么…（回车换行）'}"></textarea>
            <div class="input-tools">
              <div id="ncPermMount"></div>
              <!-- 发送：小圆圈 + 向上箭头 -->
              <button class="primary nc-send" type="button" id="ncSend" title="发送" aria-label="发送">
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor"
                     stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M12 19V6" /><path d="M6 12l6-6 6 6" />
                </svg>
              </button>
            </div>
          </div>
        </div>
        <!-- 任务卡（#ncTask）原来在这儿：当前这一步的状态/经办人/重跑。
             状态和经办人现在全在时间轴那一步的行里（状态只显示 2026-11-13 拍板；
             重跑 2026-11-13 也加回了行内），所以这一块连同标签一起撤了。 -->
      </div>
    </div>`;
}



export function wireRun(v) {
  const view = $('flowView');
  // ⚠️ 发送必须在这儿接 —— 从弹窗搬进页面时漏过一次，
  //    结果按钮点了毫无反应（连提示都没有），排查了半天。
  // **回车不发送**：这里写的是长文本（需求、意见），回车应该是换行 ——
  // 想发就点那个圆圈按钮。
  //
  // ⚠️ 一律用 `onclick =` 而不是 addEventListener：**这个函数会被重复调用**
  //    （增量更新之后要重新接按钮），addEventListener 会叠加成"点一次发两条"。
  const send = view.querySelector('#ncSend');
  // 他在办的时候，这颗按钮不是"发送"，是"停止生成"
  //（运行中那颗按钮的文案就是 input.stop = 停止生成，图标是方块）
  // ⚠️ 按**按钮自己的状态**判断走哪条路，别依赖 ncCtx（那是右侧对话栏的东西，
  //    没开栏时它是 null，点击会掉进 sendNodeChat —— 空输入，看着像"点了没反应"）
  if (send) send.onclick = () => (send.classList.contains('stopping') ? stopNodeRun() : sendNodeChat());
  /*
   * 节点上「已往来 N 条」那行字 → **这一步的任务卡**（2026-10-21 起；再往前是经办人后面的
   * 对话气泡图标，气泡语义错位被挪走了）；没有卡、也不能开卡时退回对话栏。
   *
   * 三条路，顺序不能反：
   *   ① 服务端说"已经有卡" → 直接开弹窗（不写库）；
   *   ② 说"能开" → 让服务端现开一张再开（`POST .../card` 是幂等的，点两次不会两张）；
   *   ③ 都没有（流程没挂项目）→ 退回原来的对话栏 —— 那条路还在，只是不再是首选。
   * 一次点击只该发生一件事，所以用 if/else 串起来而不是各挂各的。
   *
   * ⚠️ ①②落在**弹窗**里（`openTaskCardDialog`），不换页（2026-10-19）：
   *    换页会把人从这条流程里带走，改完还得自己找回来 —— 换来的只是一个"整页"的壳。
   */
  view.querySelectorAll('[data-run-card]').forEach((el) => {
    el.onclick = async () => {
      const taskId = el.dataset.task;
      const step = (v.tasks ?? []).find((x) => x.id === taskId) ?? null;
      if (!step) return;
      // 来路：让弹窗标题写得出「任务卡 · 节点名」，关掉之后也知道该刷哪条流程
      const fromFlow = { runId: v.id, templateId: v.templateId ?? null, runTitle: v.title, nodeName: step.nodeName };
      if (step.projectTaskId) {
        return openTaskCardDialog(step.projectTaskId, { fromFlow }).catch((e) => toast(e.message, 'error'));
      }
      if (step.canOpenTaskCard) {
        el.disabled = true;
        try {
          const d = await api(
            `/api/workflows/runs/${encodeURIComponent(v.id)}/tasks/${encodeURIComponent(taskId)}/card`,
            { method: 'POST' },
          );
          if (d?.task?.id) return await openTaskCardDialog(d.task.id, { fromFlow });
          throw new Error('没拿到卡');
        } catch (e) {
          toast(`开不了卡：${e.message}`, 'error');
        } finally {
          el.disabled = false;
        }
        return;
      }
      openNodeChat(v.id, taskId).catch((e) => toast(e.message, 'error'));
    };
  });
  /*
   * 产物：文件 → 复制路径（贴进编辑器或终端就是"打开"）；链接 → 新窗口。
   * 同样用 onclick 覆盖式接线（这个函数会被增量更新重复调用，见上面那条注释）。
   */
  view.querySelectorAll('[data-art-copy]').forEach((el) => {
    el.onclick = async () => {
      try {
        await navigator.clipboard.writeText(el.dataset.artCopy);
        hint('路径已复制');
      } catch {
        hint(`复制不了，手动选中：${el.dataset.artCopy}`);
      }
    };
  });
  view.querySelectorAll('[data-art-open]').forEach((el) => {
    el.onclick = () => window.open(el.dataset.artOpen, '_blank', 'noopener');
  });
  /*
   * 当前这一步的**状态**和**经办人**：两行本身就是入口（点一下弹选项）。
   * 这原来在右侧栏的任务卡里，任务卡撤了之后接线搬到这儿 —— 逻辑没变，变的是位置。
   *
   * 「经办人」选人即执行：服务端的 assign 是"改完直接派活"，所以有人时等于把这一步
   * 打回「待办」重派 —— 二次确认必须说清楚这件事。
   * 取消确认时要把下拉上的文字**拨回去**（createCombo 在回调前就改了按钮文字），
   * 不然界面上会留着一个"看起来改了、其实没改"的值。
   */
  const cur = (v.tasks ?? [])[v.tasks.length - 1] ?? null;
  const alive = v.status === 'doing';
  const assignMount = view.querySelector('#runAssigneeMount');
  if (assignMount && cur) {
    let assignCombo = null;
    const backTo = cur.assigneePersonaId ?? '';
    assignCombo = createCombo({
      mount: assignMount,
      // 整本专家库（未添加的也能选；服务端在指派那一刻才把他落地成员工）。
      // 这里不摆「未分配」—— 改派必须落到一个具体的人。
      items: assigneeComboItems().filter((it) => it.header !== undefined || it.id !== ''),
      value: backTo,
      blank: '没人',
      // 人多了就得能搜 —— 用词跟流程设计里那个人选下拉（mountAssigneePicker）保持一致
      search: true,
      placeholder: '搜名字…',
      empty: '没有匹配的人',
      onChange: async (id) => {
        if (!id || id === backTo) return; // 点回原来那个人：什么都没变，别白派一次
        const who = (S.personas ?? []).find((p) => p.id === id)?.name
          ?? (S.experts ?? []).find((x) => x.id === id)?.name
          ?? '这个人';
        const ask = cur.assigneeName
          ? `把「${cur.nodeName}」从「${cur.assigneeName}」改派给「${who}」？\n\n这一步会回到「待办」并马上派活（他正忙就 30 秒内自动再试）。`
          : `把「${cur.nodeName}」指派给「${who}」？\n\n会立刻派活。`;
        if (!(await confirmDo(ask))) return assignCombo.setValue(backTo);
        try {
          await api(`/api/workflows/runs/${encodeURIComponent(v.id)}/assign`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ personaId: id }),
          });
          await paintRun(v.id);
        } catch (e) {
          toast(e.message, 'error');
          assignCombo.setValue(backTo);
        }
      },
    });
  }
  /*
   * 「状态」**不再可改**（2026-11-13 用户拍板）：这一行的状态字退回纯显示。
   * 原来的选择器（点状态弹 待办/已阻塞/已完成，选完 POST /status）整段撤了 ——
   * 它跟「重跑这一步」「通过/驳回」干的是同一件事，而且人手把状态改成「已完成」
   * 会造成"这里显示完成了、引擎里那一步还挂着"的两本账。状态归流程引擎管，
   * 人的动作只有三个：重跑（失败/受阻）、通过/驳回（待验收）、改经办人。
   * 服务端 `/status` 接口与 `statusChoices` 原样保留 —— 状态那套要统一规划（用户原话），
   * 这儿只是不再摆入口。
   */
  // 收起这一栏
  const ncClose = view.querySelector('[data-nc-close]');
  if (ncClose) ncClose.onclick = closeNodeChat;
  // （原来这里还有一颗 [data-run-again]「按同一个流程重新发起」—— 已删，
  //   理由见 runHTML 里 endedHint 那段注释：它跟左栏的「＋」是同一个调用。）
  // 删除这条流程记录（**只删流程，不动各经办人的会话**）
  const del = view.querySelector('[data-run-del]');
  if (del) del.onclick = async () => {
    if (!(await confirmDo(`删掉「${v.title}」这条流程记录？\n\n各经办人的对话不会被删。`))) return;
    try {
      await api('/api/workflows/runs/' + encodeURIComponent(v.id), { method: 'DELETE' });
      S.flowRuns = (S.flowRuns ?? []).filter((r) => r.id !== v.id);
      if (S.flowRunId === v.id) S.flowRunId = null;
      if (S.flowRun?.id === v.id) S.flowRun = null;
      closeNodeChat();
      openFlowRun(v.templateId).catch((e) => toast(e.message, 'error')); // 回到发起记录页
    } catch (e) {
      toast(e.message, 'error');
    }
  };
  /*
   * 「重跑这一步」：失败/受阻之后再办一次。
   *
   * 走 `/retry`（服务端 `retryCurrentStep` = `setStepStatus 'todo'` + 立刻派活）——
   * 跟「把状态改成待办」**完全同一条路**，这里只是把入口显式化（2026-11-13 用户定）。
   * 点了先禁用：重跑会真派活（action 节点会真去建 PR），连点两下没有意义；
   * 成功与否都以 paintRun 重新拉到的实例为准，失败就把按钮放开让人能再试。
   */
  const retryBtn = view.querySelector('[data-run-retry]');
  if (retryBtn) {
    retryBtn.onclick = async () => {
      retryBtn.disabled = true;
      try {
        await api(`/api/workflows/runs/${encodeURIComponent(v.id)}/retry`, { method: 'POST' });
        await paintRun(v.id);
      } catch (e) {
        toast(e.message, 'error');
        retryBtn.disabled = false;
      }
    };
  }
  // （那枚推拉列表面板的按钮 2026-10-19 撤了 —— 接线跟着删，见 runHTML 里的说明）
  // 「指派」长在时间轴"当前这一步"那一行里 —— 任务卡已撤；
  // 「重跑这一步」2026-11-13 加回来了（理由见 runHTML 里那颗按钮的注释）。
  // 「改状态」的接线 2026-11-13 撤了（入口没了，见 runStatusMount 原位置那段说明）。
  view.querySelectorAll('[data-run-decide]').forEach((el) => {
    el.onclick = async () => {
      const decision = el.dataset.runDecide;
      if (decision === '驳回' && !(await confirmDo(`驳回「${v.nodeName}」？\n\n会回到「${v.outlets?.rejectTo ?? '—'}」，那一步要重做。`))) return;
      if (decision === '终止' && !(await confirmDo(`终止「${v.title}」这条流程？\n\n已经办完的步骤保留，后面的不再推进。`))) return;
      el.disabled = true;
      try {
        await api(`/api/workflows/runs/${encodeURIComponent(v.id)}/decide`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ decision }),
        });
        await paintRun(v.id);
      } catch (e) {
        toast(e.message, 'error');
        el.disabled = false;
      }
    };
  });
}



/* ------------------------------------------------- 节点栏（页面里的第二栏） */

/**
 * 点那一步的对话图标 → 右边**多出一栏**（不是浮层）。
 *
 * 为什么是"栏"不是"弹窗/抽屉"：
 *   · 浮层要么盖住时间轴，要么把左边挤窄还空一大块 —— 两栏各占各的才对
 *   · 左边看走到哪了，右边谈事，宽度各得其所
 *   · 范围锚定在这个节点（发起人 ↔ 这一步的经办人）
 *
 * 这一栏**只有对话**了：原来还有个「任务卡」标签（这一步的记录 + 收拾类操作），
 * 那些内容全搬进了时间轴上那一步的行里 —— 状态/经办人点一下就改、时间与耗时在属性行。
 * 为读一份记录专门开个面板，不值当。
 */
export let ncTimer = null;


export let ncCtx = null;

 // { runId, taskId }
// 这一步正在跑的那次运行（停止按钮要用）。跟 ncCtx 无关 —— 没开对话栏时也要能停。
export let ncRunningId = null;


export let ncStream = null;

 // 这一步正在跑的那次运行的实时流（app.js 里共用的 streamRun）

/** 亮/灭「正在输入中」：做成左边一个气泡（三个点依次跳），
 *  不是顶栏上的一行字。列表每次重画就被冲掉，所以这里每次重新插。 */
export function setTyping(on) {
  // 他在办 → 发送键变成「停止生成」（方块）
  const send = $('ncSend');
  if (send) {
    send.innerHTML = on
      ? '<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2" /></svg>'
      : '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V6" /><path d="M6 12l6-6 6 6" /></svg>';
    send.title = on ? '停止生成' : '发送';
    send.setAttribute('aria-label', on ? '停止生成' : '发送');
    send.classList.toggle('stopping', !!on);
  }
  const box = $('ncMsgs');
  if (!box) return;
  box.querySelector('.nc-typing-row')?.remove();
  if (!on) return;
  box.insertAdjacentHTML(
    'beforeend',
    '<div class="nc-msg them nc-typing-row"><div class="nc-text"><i></i><i></i><i></i></div></div>',
  );
  box.scrollTop = box.scrollHeight;
}



/** 停止生成：掐掉这一步正在跑的那次运行 */
export async function stopNodeRun() {
  const id = ncRunningId;
  if (!id) return;
  // **先让界面立刻停下来**（点完就见效，不等后端回调）
  setTyping(false);
  ncRunningId = null;
  try {
    await api(`/api/runs/${encodeURIComponent(id)}/abort`, { method: 'POST' });
  } catch (e) {
    toast(e.message, 'error');
  }
  // 再按真实状态刷新一次（跑完的钩子会把这一步收尾）
  if (ncCtx) await refreshNodeChat().catch(() => {});
}



/** 收流：把流式气泡换成库里那份（落库的是完整消息，避免留半截） */
export function closeNodeStream() {
  ncStream?.close();
  ncStream = null;
  setTyping(false);
  if (ncCtx) refreshNodeChat().catch(() => {});
}



/**
 * 订阅这一步的实时输出 —— **复用 app.js 里的 streamRun**，
 * 跟消息模块是同一套（同一个端点、同一份收尾逻辑）。
 *
 * 为什么不能靠轮询：李俊回复时流程里的任务状态还是「待验收」（状态只在推进时变），
 * 按任务状态决定要不要轮询的话根本不会轮询，于是"要刷新页面才看到回复"（踩过）。
 */
export function openNodeStream(runId) {
  if (ncStream || !runId) return;
  setTyping(true);
  ncStream = streamRun(runId, {
    onText: (chunk) => {
      const box = $('ncMsgs');
      if (!box) return;
      // 事件是分块推的：每块追加一个气泡（跟消息模块一样），不自己攒
      const el = document.createElement('div');
      el.className = 'nc-msg them';
      el.innerHTML = `<span class="nc-who">…</span><div class="nc-text">${renderMarkdown(chunk)}</div>`;
      box.append(el);
      box.scrollTop = box.scrollHeight;
    },
    onRunError: (msg) => {
      const box = $('ncMsgs');
      if (box) box.insertAdjacentHTML('beforeend', `<div class="nc-msg them"><div class="nc-text">· ${esc(msg)}</div></div>`);
    },
    onDone: () => closeNodeStream(),
    onReconnect: () => {
      if (ncCtx) refreshNodeChat().catch(() => {});
    },
  });
}



export async function openNodeChat(runId, taskId) {
  ncCtx = { runId, taskId };
  const col = $('ncCol');
  if (col) col.classList.remove('is-hidden');
  await refreshNodeChat();
}




export function closeNodeChat() {
  ncCtx = null;
  clearTimeout(ncTimer);
  $('ncCol')?.classList.add('is-hidden');
  // 关掉之后左边恢复全宽
  if (S.flowRunId) paintRun(S.flowRunId).catch(() => {});
}



export async function refreshNodeChat() {
  if (!ncCtx) return;
  const v = await api('/api/workflows/runs/' + encodeURIComponent(ncCtx.runId));
  const last = (v.tasks ?? []).at(-1) ?? null;
  const t = (v.tasks ?? []).find((x) => x.id === ncCtx.taskId) ?? last;
  if (!t) return;
  ncCtx.taskId = t.id;
  const title = $('ncTitle');
  if (title) title.textContent = `${t.nodeName} · ${t.assigneeName ?? '没人'}`;
  const input = $('ncInput');
  // 手机上占位提示不显示（2026-11-04 用户要求，同主聊天框口径）；窄屏模板里已置空，这里别再写回
  if (input && !isNarrowPh()) input.placeholder = t.runningRunId ? '他正在办…也可以再补一句' : '说点什么…';
  // 打开时他正好在跑（比如你刚发完就切走了）→ 接上那条实时流，别等刷新
  if (t.runningRunId) openNodeStream(t.runningRunId);

  const box = $('ncMsgs');
  if (box) {
    const msgs = t.messages ?? [];
    box.innerHTML = msgs.length
      ? msgs
          .map(
            (m) => `<div class="nc-msg ${m.role === 'user' ? 'me' : 'them'}">
              <span class="nc-who">${esc(m.who)}</span>
              <div class="nc-text">${renderMarkdown(m.text)}</div>
            </div>`,
          )
          .join('')
      : '<div class="nc-empty">还没聊过。说一句，他就开始办</div>';
    box.scrollTop = box.scrollHeight; // 新消息在下面
  }
  // **必须放在列表重画之后**（重画会把它冲掉）——「正在输入中」看的是
  // 这次会话有没有在跑，不是任务状态
  setTyping(!!t.runningRunId);
  // ⚠️ 记下"在跑的那次运行"：停止按钮要用它。
  //    以前这里判断的是 ncCtx?.runningRunId，而 ncCtx 是右侧对话栏打开时才建的 ——
  //    按钮在没开对话栏时就点不动（掉进 sendNodeChat，输入框空，什么都不发生）。
  ncRunningId = t.runningRunId ?? null;
  renderNcPerm(t);
  // 收尾靠 SSE 的 __done（见 closeNodeStream），不再按任务状态定时轮询 ——
  // 那样的条件在"他正回复"时是假的，等于不刷新（踩过）
}



export function renderNcPerm(t) {
  const mount = $('ncPermMount');
  if (!mount) return;
  mount.innerHTML = '';
  if (!t.conversationId) return; // 还没派活，没有会话可设
  const p = S.personas.find((x) => x.id === t.assigneePersonaId);
  const rt = S.runtimes.find((x) => x.id === (p?.runtime ?? t.runtime)) ?? null;
  convPermCombo({
    mount,
    conversationId: t.conversationId,
    runtime: rt,
    value: t.conversationSandbox, // 会话上的覆盖值（null = 跟随员工）
    personaSandbox: p?.sandbox ?? t.runtime,
    onDone: () => refreshNodeChat(),
  });
}



export async function sendNodeChat() {
  // **每一步失败都要说出来** —— 之前几处是静默 return，
  // 点了没反应又没有任何提示，只能靠猜（排查了很久）
  if (!ncCtx) return hint('对话栏没打开？关掉重开一次');
  const input = $('ncInput');
  if (!input) return hint('找不到输入框，刷新一下');
  const text = input.value.trim();
  if (!text) return hint('先写点什么');

  const v = await api('/api/workflows/runs/' + encodeURIComponent(ncCtx.runId));
  const t = (v.tasks ?? []).find((x) => x.id === ncCtx.taskId) ?? (v.tasks ?? []).at(-1);
  if (!t?.conversationId) return hint(`「${t?.nodeName ?? '这一步'}」还没有会话，先派活`);

  input.disabled = true;
  try {
    // 走的是发消息那条路：runId 带上，平台就知道这轮属于哪条流程的哪一步（一步多轮）
    const res = await api('/api/conversations/' + encodeURIComponent(t.conversationId) + '/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, runId: ncCtx.runId, taskId: ncCtx.taskId }),
    });
    input.value = '';
    // **马上接上实时流**（跟消息模块一样），不等轮询 —— 他边说你边看
    openNodeStream(res?.runId);
    await refreshNodeChat();
    if (S.flowRunId) paintRun(S.flowRunId).catch(() => {}); // 左边时间轴跟着变
  } catch (e) {
    // 400/409 的原因要原样说出来（比如"他还在跑上一条"）
    hint(`没发出去：${e.message}`);
  } finally {
    input.disabled = false;
    input.focus();
  }
}



/** 一句话提示，几秒后自己消失（沿用现有那条 hint） */
export function hint(text) {
  const el = $('hint');
  if (!el) return;
  el.textContent = text;
  el.classList.remove('is-hidden');
  setTimeout(() => {
    if (el.textContent === text) {
      el.textContent = '';
      el.classList.add('is-hidden');
    }
  }, 4000);
}


/* ---------------------------------------------------------- 流程设计器（纵向） */

/**
 * 纵向顺序设计器：**结构就是顺序**，不用拖节点、不用拉线。
 *
 * 上一版做的是自由画布（拖位置 + 从端口拉线），难用：端口小、落点要准、
 * 还得自己想清楚谁连谁。而 OA 审批流的真相是：
 *   · 「通过 → 下一步」**本来就是顺序**，不需要连
 *   · 只有「驳回去哪」是**真正要配**的东西（回某节点 / 结束 / 不驳回）
 *
 * 所以：节点按数组顺序从上到下排，中间一个「＋」插入，每张卡上配驳回目标。
 * 保存时**把顺序翻译成连线**（approve = 下一个节点），引擎那边完全不用改。
 */

export async function openDesigner(templateId = null) {
  setRoute('designer', { template: templateId ?? null });
  const id = templateId || S.designerId || S.flowTemplates[0]?.id;
  if (!id) return toast('还没有流程模板');
  let tpl;
  try {
    tpl = await api('/api/workflows/templates/' + encodeURIComponent(id));
  } catch (e) {
    return toast(e.message, 'error');
  }
  S.designerId = id;
  S.designerOpen = id;
  S.designerName = tpl.name;
  S.designerPublished = !!tpl.publishedAt; // 发布状态：按钮上要显示"发布"还是"下架"
  /* 「历史记录 N」那颗按钮 2026-12-05 撤了（跟「发起记录」页重复），这个数暂时没有显示处；
     留着是因为它来自详情接口、将来要在页头显示「跑过 N 次」时还得用。 */
  S.designerRunCount = tpl.runCount ?? 0;
  S.designerDraft = tpl.nodes.map((n) => ({ ...n }));
  S.designerSel = S.designerDraft[0]?.id ?? null;
  S.designerRestored = false;
  // 面板收起状态记在本地：收起来专心排流程，下次进来还是收着的
  try { S.dzPanelCollapsed = localStorage.getItem(PANEL_KEY) === '1'; } catch { S.dzPanelCollapsed = false; }

  // 上次没保存的草稿：画到一半手滑关了页面，不该白干。
  // **但只有真和模板不一样才算"没保存的改动"** —— 每次重画都会存草稿，
  // 只打开看一眼就退出的话，草稿和模板一模一样，再提示"已恢复"就是假报警。
  const draft = readDraft();
  if (draft && draft.templateId === id && !sameNodes(draft.nodes, tpl.nodes)) {
    S.designerDraft = draft.nodes;
    S.designerName = draft.name ?? S.designerName;
    S.designerSel = S.designerDraft[0]?.id ?? null;
    S.designerRestored = true;
    S.designerDraftAt = draft.savedAt ?? null;
  } else if (draft) {
    clearDraft(); // 和模板一样 → 留着没意义，还会下次误报
  }

  // 选人面向整个专家库：先把目录拉一次，画「谁来办」时才认得出预置/未添加的专家
  await ensureExpertsCatalog();
  // 左栏顶上：工作台 › 流程编排（当前流程名在页头那个输入框里，不再往面包屑里塞第三段）
  setListTitle([{ label: '工作台', to: 'workbench' }, { label: '流程编排' }]);
  renderFlowList();
  paintDesigner();
}



/* ------------------------------------------- 设计器草稿（防意外关闭） */

export const DRAFT_KEY = 'bandi.designerDraft';


export const PANEL_KEY = 'bandi.dzPanelCollapsed';

 // 属性面板收起状态
export function readDraft() {
  try {
    const d = JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null');
    return d && Array.isArray(d.nodes) && d.nodes.length ? d : null;
  } catch {
    return null;
  }
}


export function clearDraft() {
  try { localStorage.removeItem(DRAFT_KEY); } catch { /* 写不了就算了 */ }
}


/** 两份节点是不是一回事（顺序也算在内 —— 挪位置就是改动） */
export function sameNodes(a, b) {
  const norm = (x) => JSON.stringify((x ?? []).map((n) => ({ ...n })));
  return norm(a) === norm(b);
}



/** 「3 分钟前」这种说法，比一串 ISO 时间好读 */
export function whenText(iso) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 60) return '刚刚';
  if (s < 3600) return `${Math.floor(s / 60)} 分钟前`;
  if (s < 86400) return `${Math.floor(s / 3600)} 小时前`;
  return `${Math.floor(s / 86400)} 天前`;
}


export let draftTimer = null;


export function scheduleDraftSave() {
  clearTimeout(draftTimer);
  draftTimer = setTimeout(() => {
    if (!S.designerId) return;
    try {
      localStorage.setItem(
        DRAFT_KEY,
        JSON.stringify({ templateId: S.designerId, name: S.designerName, nodes: S.designerDraft, savedAt: new Date().toISOString() }),
      );
    } catch { /* 隐私模式下写不了就算了 */ }
  }, 400);
}



/**
 * 把「顺序」翻译成连线：每个节点 approve = 下一个；最后一个 approve = 结束。
 * **驳回不动** —— 那是人配的。
 *
 * 这么做是为了引擎不用改：它照旧按边跳转，只是边的来源从"手工拉"变成"顺序推导"。
 */
export function rewire() {
  const nodes = S.designerDraft ?? [];
  nodes.forEach((n, i) => {
    n.approve = i + 1 < nodes.length ? nodes[i + 1].id : 'end';
  });
}


export function nodeOf(id) {
  return (S.designerDraft ?? []).find((n) => n.id === id) ?? null;
}



/**
 * 专家库目录（与专家库页共用 S.experts）：选人、显示预置员工都要它。
 * 拉不到保持 null —— 下拉退化成只列通讯录里的人，功能不崩，也不把目录画成"空的"。
 */
export async function ensureExpertsCatalog() {
  if (Array.isArray(S.experts)) return;
  try {
    S.experts = (await api('/api/experts')).experts ?? [];
  } catch {
    S.experts = null;
  }
}

/** 专家对象（还没添加进通讯录的那一版）按固定 id 找 */
function expertById(id) {
  return (Array.isArray(S.experts) ? S.experts : []).find((x) => x.id === id) ?? null;
}

/**
 * 这一步实际落到谁：点名的人优先；没有就看岗位 —— 通讯录里该岗位的人，
 * 其次专家库里该岗位的出厂专家。返回的是**员工 id**（专家库里的也是固定 id `p-expert-<key>`）。
 */
export function assigneeIdOf(n) {
  if (!n) return '';
  if (n.personaId) return n.personaId;
  if (n.roleKey) {
    const hired = (S.personas ?? []).find((p) => p.roleKey === n.roleKey);
    if (hired) return hired.id;
    const x = (S.experts ?? []).find((e) => e.roleKey === n.roleKey);
    if (x) return x.id;
  }
  return '';
}

/**
 * 「谁来办」显示成什么：
 *   · 点名了人 → 人名（还没添加进通讯录的专家也从目录里认出名字 —— 外包，不要求先雇）
 *   · 点了岗位 → 该岗位的人名（通讯录里没有就显示目录里的出厂专家）
 *   · 都没有 → `未分配`（这一步到站就阻塞，等人指派）
 *
 * 节点上不再有"技能"这一维：技能是员工身上的能力，不是流程的路由键。
 * 而且不是每个节点都有对应技能 —— 所以这里连提示都不显示。
 */
export function assigneeLabel(n, bare = false) {
  if (!n) return '';
  const id = assigneeIdOf(n);
  if (id) {
    const p = (S.personas ?? []).find((x) => x.id === id);
    if (p) return p.name;
    const x = expertById(id);
    if (x) return x.name;
    return bare ? '' : '（点名的人不在了）';
  }
  return bare ? '' : '未分配';
}

/**
 * 「谁来办」下拉的清单（**整本专家库**，2026-12-09）：
 * 员工和还没落地成员工的专家合成一份名单（按 id 去重），选中**只指派、不落地** ——
 * 流程真走到这一步才创建对应的数字员工。2026-12-11 起不再区分「已添加 / 未添加」。
 * 用现成的 `createCombo`（带搜索、键盘上下键、✓ 标记、点外面收起）。
 */
function assigneeComboItems() {
  const items = [{ id: '', label: '未分配' }];
  const seen = new Set(['']);
  for (const p of S.personas ?? []) {
    if (seen.has(p.id)) continue;
    seen.add(p.id);
    items.push({ id: p.id, label: personLabel(p) });
  }
  for (const x of Array.isArray(S.experts) ? S.experts : []) {
    if (!x?.id || seen.has(x.id)) continue;
    seen.add(x.id);
    items.push({ id: x.id, label: `${x.name}（${x.role || roleNameOf(x)}）` });
  }
  return items;
}

/**
 * 「谁来办」用**现成的 createCombo**（带搜索、键盘上下键、✓ 标记、点外面收起）。
 * 我第一版自己手写了个 input+list —— app 里本来就有这个组件，重复造一个既费代码
 * 又少掉键盘操作。
 *
 * **只选人，不按技能顶人**（用户 2026-10-14 定）：值就是 `personaId`，
 * 既不拿"技能解析出来的人"预填，也不从技能反推候选。
 * 没选 = 这一步故意留空，到站即「已阻塞」，等人来指派。
 * 2026-12-09：候选扩到整个专家库；选中只记 id，真走到这一步才创建数字员工。
 */
export function mountAssigneePicker(view, sel) {
  const mount = view.querySelector('[data-vd-pick-mount]');
  if (!mount) return;
  createCombo({
    mount,
    search: true,
    placeholder: '搜名字…',
    empty: '没有匹配的人',
    value: assigneeIdOf(sel),
    items: assigneeComboItems(),
    onChange: (id) => {
      const n = nodeOf(S.designerSel);
      if (!n) return;
      if (!id) {
        // 「未分配」= 连出厂预置的岗位一起撤掉，否则按钮写着没人、流程里还按岗位派人
        n.personaId = '';
        delete n.roleKey;
      } else {
        n.personaId = id;
      }
      paintDesigner();
    },
  });
}



export function paintDesigner() {
  const nodes = S.designerDraft ?? [];
  const sel = nodeOf(S.designerSel);

  const rejectOpts = (v) =>
    ['<option value="">（不驳回）</option>', `<option value="end"${v === 'end' ? ' selected' : ''}>结束流程</option>`]
      .concat(
        nodes
          .filter((n) => n.id !== sel?.id)
          .map(
            (n) =>
              `<option value="${esc(n.id)}"${v === n.id ? ' selected' : ''}>回到「${esc(n.name || n.id)}」</option>`,
          ),
      )
      .join('');

  // 节点之间那段：**一条竖线 ＋ 骑在线上的「＋」**
  // 原来是"＋ 和线放在节点之前"，结果最后一个节点和「结束」之间是断的。
  const seg = (idx, hint) =>
    `<div class="vd-seg"><button class="vd-plus" data-vd-add="${idx}" title="${hint}">＋</button></div>`;

  const card = (n, i) => {
    const back = n.reject === 'end' ? '驳回到结束' : n.reject ? `驳回 →「${nodeOf(n.reject)?.name ?? n.reject}」` : '不可驳回';
    const bad = n.reject && n.reject !== 'end' && !nodeOf(n.reject);
    return `
      <div class="vd-node${n.id === S.designerSel ? ' sel' : ''}" data-vd-node="${esc(n.id)}">
        <div class="vd-head">
          <span class="vd-n">${i + 1}</span>
          <b>${esc(n.name || '(未命名)')}</b>
          ${/* 勾了「需要人工确认完成」的节点在这里挂个标签 ——
                一眼看出"这一跑完会停下来等人"，不用逐个点开属性面板去看。
                样式用现成的 .tag-inline（跟「已挂载」「群助手」同一套药丸）。 */ ''}
          ${n.manual ? '<em class="tag-inline" title="办完停住，等你确认才往下走">需人工确认</em>' : ''}
          ${bad ? '<span class="vd-bad" title="驳回目标不存在">!</span>' : ''}
          <button class="mini" data-vd-del="${esc(n.id)}" title="删掉这个节点">×</button>
        </div>
        <div class="vd-sub">${esc(n.action ? '平台执行' : assigneeLabel(n))} · ${esc(back)}</div>
      </div>`;
  };

  // 开始 ─⊕─ 节点1 ─⊕─ 节点2 … ─⊕─ 结束：每两个东西之间都有一段
  const chain = [seg(0, '在最前面插一个节点')]
    .concat(nodes.map((n, i) => card(n, i) + seg(i + 1, `插到「${esc(n.name || n.id)}」后面`)))
    .join('');

  $('flowView').innerHTML = `
    ${headRow(
      // 面包屑「工作台 › 流程编排」在**左栏顶上**（2026-10-19 用户要求挪过去），页头这边
      // 只留当前这一项：流程名。**看上去是标题、点上去能改**（不要输入框的样子，见 #dzName 的样式），
      // 再写一遍名字等于同一个东西三处各写一次。
      `<input id="dzName" value="${esc(S.designerName ?? '')}" placeholder="流程名字" spellcheck="false" title="点一下改流程名" />`,
      `${/* 「发起记录」只在已发布时出现（2026-12-05）：宫格里那排"已发布流程"磁贴撤掉了，
            发完想跑一条得有近路 —— 从模板页一键到这条流程的发起记录页。
          草稿不给：草稿是还在画的东西，跟"跑起来"是两件事。

          **名字叫「发起记录」不叫「发起一条」**（2026-12-05 用户指出）：跳过去的是**那个页面**
          （跑过的记录都在左栏，左栏顶上才是「＋ 发起一条」），叫"发起一条"会让人以为
          点一下当场就起一单。同一份数据原来还有个「历史记录」弹窗 —— 跟这页完全重复，
          用户要求去掉，已删（草稿模板的记录仍能从流程页底部的「全部实例」看）。 */ ''}
       ${S.designerPublished ? '<button data-vd-start title="这条流程的发起记录：跑过的都在左栏，也能发起一条">发起记录</button>' : ''}
       ${/* 按钮说的是**这颗按钮能干的事**（2026-12-05 用户：已下架改成 发布/已发布）。
            旧文案草稿态写「已下架」，读起来像"已经下架了"的状态播报，可它其实是要你点下去发布；
            宫格里的已发布磁贴撤掉之后，"发布到工作台"这个去处也不存在了，所以就叫「发布」。 */ ''}
       <button data-vd-publish title="${S.designerPublished ? '点击取消发布（建卡和定时任务里就选不到它了）' : '点击发布（发布后才能发起、挂定时任务）'}">${S.designerPublished ? '已发布' : '发布'}</button>
       <button class="primary" data-vd-save>保存</button>`,
    )}
    <div class="detail-body dz-wrap">
      ${
        S.designerRestored
          ? `<div class="flow-alert warn">
               <b>上次改到一半没保存</b>，已恢复到当时的样子${
                 S.designerDraftAt ? `（${esc(whenText(S.designerDraftAt))}）` : ''
               }—— 看一眼对不对，不对就丢弃
               <button class="btn-sm" style="margin-left:auto" data-dz-drop>丢弃，用模板里的</button>
             </div>`
          : ''
      }
      <div class="dz-body${S.dzPanelCollapsed ? ' collapsed' : ''}" id="dzBody">
        <div class="vd-canvas">
          <div class="vd-start">开始</div>
          ${nodes.length ? chain : `${seg(0, '加第一个节点')}<div class="wip" style="padding:8px 0">还没有节点，点上面的「＋」加一个</div>`}
          <div class="vd-end">结束</div>
        </div>
        <button class="dz-toggle" data-vd-toggle
                title="${S.dzPanelCollapsed ? '展开属性面板' : '收起属性面板'}">${S.dzPanelCollapsed ? '«' : '»'}</button>
        <div class="dz-panel">
          ${
            sel
              ? `<div class="dz-panel-head">节点 ${nodes.findIndex((n) => n.id === sel.id) + 1}</div>
                 <label>名字</label><input data-vd-f="name" value="${esc(sel.name ?? '')}" />
                 <label>谁来办</label>
                 <div data-vd-pick-mount></div>
                 <label>这一步要干什么</label>
                 ${/* 高度 80 → 150（2026-10-19 用户截图要求）：这段是**干活的要求**，
                       正常要写五六行（目标/边界/验收/产出），80px 只露三行，写的时候一大半在框外面，
                       得一边写一边滚。150 约八行，一个节点写清楚不用滚。
                       仍然可拖（resize 是 textarea 默认行为，没关掉）。 */ ''}
                 <textarea data-vd-f="detail" style="height:150px">${esc(sel.detail ?? '')}</textarea>
                 <label>不通过时去哪</label>
                 <select data-vd-f="reject">${rejectOpts(sel.reject)}</select>
                 <!-- 流转开关：默认"做完自动往下走"；打开则停在这儿等人表态 -->
                 <label class="vd-switch">
                   <input type="checkbox" id="vdManual" ${sel.manual ? 'checked' : ''} />
                   <span>需要人工确认完成</span>
                 </label>
                 ${/* 描述就一句（用户给的原文）。不再补"当前：…"—— 开关勾没勾本身就说明了状态。 */ ''}
                 <div class="vd-switch-hint">多用于人机多轮交互，由人工控制是否完成该节点任务。</div>
                 <div class="dz-panel-acts">
                   <button class="danger" data-vd-del="${esc(sel.id)}">删掉这个节点</button>
                 </div>`
              : '<div class="wip">点左边一个节点开始改</div>'
          }
        </div>
      </div>
      <div class="hint" style="margin-top:10px">改动只影响以后新起的流程；在跑的实例用的是起跑那一刻拷下来的节点。</div>
    </div>`;
  S.view = 'flow';
  showView('flow');
  wireDesigner();
  scheduleDraftSave();
}



export function wireDesigner() {
  const view = $('flowView');

  /* 流程名：**看上去是标题、点上去就能改**（输入框的边框/底色在 #dzName 里抹掉了）。
     宽度跟着字数走 —— 它是个标题，不该有一块固定宽的透明点击区伸到右边空白里。
     汉字约 1em 宽：最短 6em（够放 placeholder），最长 26em（再长就省略/滚动，别把页头顶爆）。 */
  const dz = view.querySelector('#dzName');
  if (dz) {
    const fitDz = () => {
      const n = Math.min(26, Math.max(6, [...(dz.value || dz.placeholder)].length + 1));
      dz.style.width = n + 'em';
    };
    dz.addEventListener('input', () => {
      fitDz();
      S.designerName = dz.value;
      scheduleDraftSave();
    });
    fitDz();
  }

  view.querySelectorAll('[data-vd-add]').forEach((el) => {
    el.onclick = () => {
      collectDesigner();
      addNodeAt(Number(el.dataset.vdAdd));
    };
  });
  view.querySelectorAll('[data-vd-node]').forEach((el) => {
    el.onclick = (e) => {
      if (e.target.closest('[data-vd-del]')) return;
      if (S.designerSel === el.dataset.vdNode) return;
      collectDesigner();
      S.designerSel = el.dataset.vdNode;
      paintDesigner();
    };
  });
  view.querySelectorAll('[data-vd-del]').forEach((el) => {
    el.onclick = async (e) => {
      e.stopPropagation();
      collectDesigner();
      await removeNode(el.dataset.vdDel);
    };
  });
  view.querySelectorAll('[data-vd-f]').forEach((el) => {
    el.addEventListener('input', () => {
      const n = nodeOf(S.designerSel);
      if (!n) return;
      n[el.dataset.vdF] = el.value;
      if (el.dataset.vdF === 'name') {
        const b = view.querySelector(`[data-vd-node="${n.id}"] b`);
        if (b) b.textContent = el.value || '(未命名)';
      }
      scheduleDraftSave();
    });
    el.addEventListener('change', () => {
      if (el.dataset.vdF === 'reject') paintDesigner(); // 卡片上的说明要跟着变
    });
  });
  // 流转开关：默认"做完自动往下走"，打开则停在这儿等人确认
  const manual = view.querySelector('#vdManual');
  if (manual) {
    manual.onchange = () => {
      const n = nodeOf(S.designerSel);
      if (!n) return;
      n.manual = manual.checked;
      scheduleDraftSave();
      paintDesigner(); // 下面那行说明要跟着变
    };
  }
  view.querySelector('[data-vd-toggle]')?.addEventListener('click', togglePanel);
  if (nodeOf(S.designerSel)) mountAssigneePicker(view, nodeOf(S.designerSel));
  view.querySelector('[data-dz-drop]')?.addEventListener('click', () => {
    clearDraft();
    S.designerRestored = false;
    openDesigner(S.designerId);
  });
  // 「发起记录」：进这条流程的发起记录页（左栏是跑过的记录，顶上 ＋ 才是发起新的）。
  // **不顺手保存草稿** —— 发起的实例跑的是**已发布的那个版本**（服务端按库里存的模板起），
  // 这里悄悄存一次只会让人以为"我刚改的也生效了"，两本账。
  view.querySelector('[data-vd-start]')?.addEventListener('click', () => {
    openFlowRun(S.designerId).catch((e) => toast(e.message, 'error'));
  });
  view.querySelector('[data-vd-publish]')?.addEventListener('click', async () => {
    collectDesigner();
    rewire();
    S.designerName = $('dzName')?.value ?? S.designerName;
    const on = !S.designerPublished;
    try {
      // 先存再发布 —— 否则发出去的是上一次的内容，最容易骗人
      await api('/api/workflows/templates/' + encodeURIComponent(S.designerId), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: S.designerName, nodes: S.designerDraft, start: S.designerDraft[0]?.id ?? null }),
      });
      const pub = await api('/api/workflows/templates/' + encodeURIComponent(S.designerId) + '/publish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ on }),
      });
      // 左栏那条的「已发布」标记要**跟着这次点击变**（2026-12-05）：renderFlowList 吃的是
      // S.flowTemplates 这份快照，而 load() 只刷 S.flowPublished、不动它 —— 不补这一行，
      // 点完发布左栏还是旧状态，得刷新页面才更新（发布接口把 publishedAt 回给我们了，用它）。
      S.flowTemplates = (S.flowTemplates ?? []).map((t) =>
        t.id === S.designerId ? { ...t, publishedAt: pub?.publishedAt ?? null } : t,
      );
      clearDraft();
      S.designerRestored = false;
      await load(); // 已发布清单要跟着变（建卡弹窗的「由流程执行」、定时任务的流程下拉都吃它）
      await openDesigner(S.designerId);
      // 文案（2026-12-05）：发完要跑就在**这一页的页头**点「发起记录」，工作台「工作流」区
      // 也会立刻多出这条流程的磁贴（`load()` 刷 S.flowPublished），或者去任务看板建卡。
      hint(on ? '已发布 —— 页头多了「发起记录」，工作台的工作流区也能直接点开' : '已取消发布 —— 建卡和定时任务里都选不到它了');
    } catch (e) {
      toast(e.message, 'error');
    }
  });
  view.querySelector('[data-vd-save]')?.addEventListener('click', async () => {
    collectDesigner();
    rewire(); // 顺序 → 连线，存之前翻译一次
    S.designerName = $('dzName')?.value ?? S.designerName;
    try {
      await api('/api/workflows/templates/' + encodeURIComponent(S.designerId), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: S.designerName,
          nodes: S.designerDraft,
          start: S.designerDraft[0]?.id ?? null, // 起步点就是第一个，纵向顺序里它是自明的
        }),
      });
      clearDraft();
      S.designerRestored = false;
      S.designerOpen = null;
      await openWorkflows();
      toast('存好了。以后新起的流程用这份。');
    } catch (e) {
      toast(e.message, 'error'); // 存失败<b>不清草稿</b> —— 改动还在本地
    }
  });
}



/** 收起 / 展开右边的属性面板。不整块重画 —— 只切一个类，输入到一半也不会被打断 */
export function togglePanel() {
  S.dzPanelCollapsed = !S.dzPanelCollapsed;
  try { localStorage.setItem(PANEL_KEY, S.dzPanelCollapsed ? '1' : '0'); } catch { /* 写不了就算了 */ }
  $('dzBody')?.classList.toggle('collapsed', S.dzPanelCollapsed);
  const btn = $('flowView').querySelector('[data-vd-toggle]');
  if (btn) {
    btn.textContent = S.dzPanelCollapsed ? '«' : '»';
    btn.title = S.dzPanelCollapsed ? '展开属性面板' : '收起属性面板';
  }
}



/** 把面板里输入的值收回草稿（切换节点/插入/保存之前都要先收） */
export function collectDesigner() {
  const view = $('flowView');
  if (!view) return;
  const n = nodeOf(S.designerSel);
  if (n) {
    // 流转开关不是 data-vd-f：复选框要读 checked，读 value 只会拿到 "on"
    const m = view.querySelector('#vdManual');
    if (m) n.manual = m.checked;
    view.querySelectorAll('[data-vd-f]').forEach((el) => {
      n[el.dataset.vdF] = el.value;
    });
  }  const named = view.querySelector('#dzName');
  if (named) S.designerName = named.value;
}



/** 在第 index 个位置**插入**一个节点（0 = 插到最前面） */
export function addNodeAt(index) {
  const used = new Set((S.designerDraft ?? []).map((n) => n.id));
  let i = S.designerDraft.length + 1;
  while (used.has('n' + i)) i++;
  const node = { id: 'n' + i, name: '新节点 ' + i, detail: '', reject: '' };
  S.designerDraft.splice(Math.max(0, Math.min(index, S.designerDraft.length)), 0, node);
  rewire();
  S.designerSel = node.id;
  paintDesigner();
}



// async：确认框走应用内的 `confirmDo`（原生 confirm 是浏览器弹窗，用户要求不用）
export async function removeNode(id) {
  const n = nodeOf(id);
  if (!n) return;
  if (!(await confirmDo(`删掉「${n.name || id}」？`))) return;
  S.designerDraft = S.designerDraft.filter((x) => x.id !== id);
  // 别人驳回指向它的要清掉，否则存的时候报"指向不存在的节点"
  for (const x of S.designerDraft) if (x.reject === id) x.reject = '';
  rewire();
  S.designerSel = S.designerDraft[0]?.id ?? null;
  paintDesigner();
}
