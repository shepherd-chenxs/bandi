/* groups.mjs —— 群成员宫格、群设置抽屉、聊天记录抽屉、群详情页、群加人。
 * 2026-10-22 由 app.js（15537 行单文件）拆出，原生 ESM、无打包器；逻辑逐字搬运。 */
import { esc, personaCan, roleNameOf, setRoute, toast, userLabel } from './shell.mjs';
import { api, cut, hhmm, initial, plain, post, AVATAR_FILE } from './ui.mjs';
import { load, setNav } from './state.mjs';
import { confirmDo } from './machine.mjs';
import { openConversationSafe, resetChatPane, toastConvErr, wipeScopeOf } from './listmenu.mjs';
import { renderList, showView } from './list-pane.mjs';
import { setListTitle } from './flowpages.mjs';
import { closeDrawer, kickMember, refreshGroup } from './experts.mjs';
import { $, S } from './core.mjs';
import { openAssistantDialog } from './misc.mjs';



/* ---------------------------------------------------------- 群成员宫格 */

export function memberGridHTML(thread) {
  const q = S.memberQuery.trim().toLowerCase();
  const list = q ? thread.members.filter((m) => m.name.toLowerCase().includes(q)) : thread.members;

  const overflow = list.length > MEMBER_TILE_LIMIT;
  // 有溢出且没展开时，留两个位置给「添加 / 移除」磁贴
  const shown = overflow && !S.membersExpanded ? list.slice(0, MEMBER_TILE_LIMIT - 2) : list;

  /*
   * 成员头像（2026-10-23 用户实报「群里面还没有头像」）：按 personaId 从 S.personas
   * 查头像文件，有图就把图铺在字母上面（personaAvatar 同一套哲学：图盖字母、
   * 加载失败 onerror 自删露字母，永远不破相）。找不到人/没配头像走纯字母。
   */
  const pById = new Map((S.personas ?? []).map((p) => [p.id, p]));
  const tiles = shown
    .map((m) => {
      const isAssistant = m.personaId === (thread.coordinatorPersonaId ?? thread.assistantPersonaId);
      const removable = S.removeMode && !isAssistant;
      const p = pById.get(m.personaId);
      const img =
        p?.avatar && AVATAR_FILE.test(String(p.avatar))
          ? `<img class="av-img" src="/avatars/${encodeURIComponent(String(p.avatar))}" alt="" loading="lazy" decoding="async" onerror="this.remove()">`
          : '';
      return `<div class="mtile${removable ? ' removable' : ''}"
                   title="${esc(m.name)}${roleNameOf(p) ? ` · ${esc(roleNameOf(p))}` : ''}"
                   ${removable ? `data-kick="${esc(m.personaId)}" data-name="${esc(m.name)}"` : ''}>
        <div class="mavatar">
          ${esc(initial(m.name))}
          ${img}
          ${isAssistant ? '<span class="mbadge">协调人</span>' : ''}
          ${removable ? '<span class="mx">×</span>' : ''}
        </div>
        <div class="mname">${esc(m.name)}</div>
      </div>`;
    })
    .join('');

  const tiles2 = `
    <div class="mtile action" id="drawerAdd"><div class="mavatar">＋</div><div class="mname">添加</div></div>
    <div class="mtile action${S.removeMode ? ' on' : ''}" id="drawerRemove">
      <div class="mavatar">−</div><div class="mname">${S.removeMode ? '完成' : '移除'}</div>
    </div>`;

  const noHit = q && !list.length ? '<div class="mgrid-empty">没找到这个人</div>' : '';
  // 「没找到」和宫格包进同一个壳再整体输出（wireGroupSettings 的搜索只换这个壳）——
  // 裸拼接的话 noHit 插在 #mgrid 前面，搜索时只换 #mgrid，旧的那条留在原地，
  // 每敲一笔就多堆一条「没找到这个人」（2026-11-15 用户实报）。
  return `<div id="mgridWrap">${noHit}<div class="mgrid" id="mgrid">${tiles}${tiles2}</div></div>`;
}



/** root：在哪个容器里找成员宫格（抽屉 或 群详情页）；repaint：改完重画哪一块 */
export function wireMemberGrid(thread, repaint = paintDrawer, root = null) {
  // 这份 HTML 抽屉/详情页各一份，id 全文档重复 —— 一律在 root 里找（见 wireGroupSettings 注释）
  const scope = root ?? document;
  const add = scope.querySelector('#drawerAdd');
  if (add) add.onclick = () => openMemberDialog(thread).catch((e) => toast(e.message, 'error'));
  const rm = scope.querySelector('#drawerRemove');
  if (rm) rm.onclick = () => { S.removeMode = !S.removeMode; repaint(); };
  (root ?? document).querySelectorAll('[data-kick]').forEach((el) => {
    el.onclick = () => kickMember(thread, el.dataset.kick, el.dataset.name);
  });
}



/* ---------------------------------------------------------- 群设置抽屉 */

export const MEMBER_TILE_LIMIT = 12;



/**
 * 团队的身份（2026-12-11：团队 = 项目）。
 *
 * 团队不再是独立实体：一段团队会话的 `projectId` 就是它的团队（项目）id，
 * 团队视图对象（`/api/projects/:id/team`）的 `id` 也是项目 id。
 * 所以这里统一返回项目 id —— 服务端 `/api/projects/:id/...` 一组接口都吃它。
 */
export const gidOf = (t) => t?.projectId || t?.id;



/* ------------------------------------------------------- 群的项目（工作区） */



/**
 * 开「群设置」抽屉。
 *
 * 入参可以是**群对象**（通讯录群详情）、也可以是**一段群会话**（聊天头部那个齿轮）——
 * 两者形状不同：会话上没有群级真源，只有建会话那一刻的成员快照。
 * 这里统一换成 `groupId` 作为抽屉的身份（`S.drawerThreadId`），再用群级接口取一次真源：
 * 设置改的是**群**，不是某一段会话，身份必须是群 id，否则"改完只影响这一段"。
 *
 * 先用手上有的数据画一版（避免空抽屉闪一下），拉到群详情再重画一次。
 */
export function openGroupDrawer(thread) {
  const groupId = gidOf(thread);
  S.drawerKind = 'group';   // 同一个 #drawer 两种内容，靠它分流（见 paintDrawer 首行）
  S.drawerOpen = true;
  S.drawerThreadId = groupId;
  S.drawerThread = {
    id: groupId,
    title: thread.title,
    // 团队视图对象上叫 assistantPersonaId（沿用旧形状），会话上是 coordinatorPersonaId
    assistantPersonaId: thread.coordinatorPersonaId ?? thread.assistantPersonaId,
    members: thread.members ?? [],
  };
  S.removeMode = false;
  S.membersExpanded = false;
  S.memberQuery = '';
  paintDrawer();
  $('drawer').classList.add('open');
  $('scrim').classList.add('open');
  // 团队真源（成员名单可能在别处改过：项目设置加的、另一个窗口踢的）
  api('/api/projects/' + encodeURIComponent(groupId) + '/team')
    .then((d) => {
      if (S.drawerKind !== 'group' || S.drawerThreadId !== groupId) return; // 已经关了/换了
      S.drawerThread = d.team;
      paintDrawer();
    })
    .catch(toastConvErr);
}



/**
 * 项目团队的正文（成员宫格 + 信息行）。
 * **抽屉和团队页共用这一份** —— 写两份迟早走样：改了抽屉忘了页面，两边行为就不一致了。
 *
 * 2026-12-11：团队 = 项目，没有「解散团队」这个独立动作 —— 结束一次团队协作就是删项目。
 */
export function groupSettingsHTML(thread) {
  const assistant = thread.members.find(
    (m) => m.personaId === (thread.coordinatorPersonaId ?? thread.assistantPersonaId),
  );
  /*
   * 群助手能不能承接团队协作卡（2026-11-11 Phase 2）：**只提示、不拦**（用户拍板选 A）——
   * 接话与承接团队卡是两件事：谁都能接话，团队卡要有「承接团队卡」权限（目前是项目经理岗）。
   * 判据从 S.personas 的 roleKey 来（thread.members 可能没带 roleKey）。
   */
  const assistantPersona = assistant ? (S.personas ?? []).find((p) => p.id === assistant.personaId) : null;
  const assistantCanTeam = personaCan(assistantPersona, 'team.coordinate');
  // 群主显示名（2026-11-10 用户实报「没改成昵称」）：S.me 是 /api/state 的 {id, name}，
  // name 是**账号名**（手机号）；全端显示名走 userLabel（昵称优先，见 shell.mjs），
  // 去 S.users 名册里找回自己的昵称，找不到（LOCAL_USER 占位）再退账号名。
  const meLabel = userLabel((S.users ?? []).find((u) => u.id === S.me?.id)) ?? S.me?.name ?? '我';
  const q = S.memberQuery.trim().toLowerCase();
  const visible = q ? thread.members.filter((m) => m.name.toLowerCase().includes(q)) : thread.members;
  const overflow = visible.length > MEMBER_TILE_LIMIT;

  return `
    <div class="dcard">
      <h4>项目成员 <span class="count">${thread.members.length}</span></h4>
      <input id="drawerSearch" class="dcard-search" placeholder="搜索项目成员" value="${esc(S.memberQuery)}" />
      ${S.removeMode ? '<div class="rm-hint">点成员头像上的 × 把他移出项目</div>' : ''}
      ${memberGridHTML(thread)}
      ${overflow && !S.membersExpanded
        ? `<div class="more-row" id="drawerMore"><span>查看全部成员（${visible.length}）</span><span>›</span></div>`
        : ''}
      ${overflow && S.membersExpanded
        ? '<div class="more-row" id="drawerLess"><span>收起</span><span>‹</span></div>'
        : ''}
      <div class="hint-line">新成员进团队可查看最近 20 条聊天记录</div>
    </div>

    <div class="dcard">
      <!-- 「群名称」行 2026-12-10 撤掉（用户：「这个也去掉，因为不需要改群名」「群和项目是同一个」）：
           团队名跟随项目名，改名走项目那边，这里不再提供改名字入口。 -->
      <div class="info-row clickable" id="rowAssistant">
        <span>协调人</span><b>${esc(assistant?.name ?? '还没选')}</b><span class="chev">›</span>
      </div>
      ${assistant && !assistantCanTeam ? '<div class="hint-line warn-line">这个协调人不能承接团队协作卡 —— 派给这个团队的卡会被拒；换一个有「承接团队卡」权限的人（目前是项目经理岗）。</div>' : ''}
      <div class="info-row"><span>创建人</span><b>${esc(meLabel)}</b></div>
    </div>`;
}



/**
 * 抽屉和群详情页共用的接线。repaint 决定"改完之后重画哪一块"。
 *
 * ⚠️ `root` 必传：这段 HTML **抽屉和群详情页各画一份**，id（rowRename / drawerAdd / …）在
 * 文档里是重复的 —— 用全局 `$('id')` 永远绑到 DOM 顺序靠前的那份（`<main>` 里的群详情页
 * 排在 `#drawer` 前面）。2026-10-20 用户实报：开过一次群详情后，群设置**抽屉**里点
 * 「群名称」没反应 —— 行的 onclick 绑在隐藏的详情页那份上了。所以一切查找都限定在
 * 自己的容器里（id 在各自容器内仍然唯一）。
 */
export function wireGroupSettings(thread, repaint, root) {
  const q = (sel) => root.querySelector(sel);
  const ra = q('#rowAssistant');
  if (ra) ra.onclick = () => (isPhoneGroup() ? openAssistantPickerPhone(thread) : openAssistantDialog(thread));
  wireMemberGrid(thread, repaint, root);

  // 搜索只重画宫格 —— 整块重画会把光标从搜索框里踢出去。
  // 换的是 #mgridWrap（「没找到」+ 宫格的壳）：noHit 在 #mgrid **前面**，
  // 只换 #mgrid 的话旧提示永远摘不掉，越搜堆得越多。
  const search = q('#drawerSearch');
  if (search) {
    search.oninput = (e) => {
      S.memberQuery = e.target.value;
      const wrap = q('#mgridWrap');
      if (wrap) wrap.outerHTML = memberGridHTML(thread);
      wireMemberGrid(thread, repaint, root);
    };
  }

  const more = q('#drawerMore');
  if (more) more.onclick = () => { S.membersExpanded = true; repaint(); };
  const less = q('#drawerLess');
  if (less) less.onclick = () => { S.membersExpanded = false; repaint(); };
}



/*
 * 「关联项目」整块已撤（2026-12-11）：团队就是项目，没有"把群挂到某个项目上"这个动作了。
 * 原来这里是 openProjectLinkDialog（桌面弹窗）与 openProjectPickerPhone（手机选择页）。
 */




/* ---------------------------------------------------------- 手机端选择页 */

/*
 * 「关联项目」「群助手」在手机上的形态（2026-11-17 用户："管理项目、群助手点击跳转到
 * 页面进行操作"）：桌面的两个 <dialog>（#projLinkDlg / #assistantDlg）在手机上是一块
 * 居中浮卡、选完还要点「就它了」二次确认；窄屏改成**全屏选择页** —— 复用 chat.mjs 的
 * mbOpenPicker（「新建任务」四个选择项、通讯录搜索页都是这一张页）：顶上是标题 + 搜索，
 * 下面一列行，点行即生效并退回群详情页，没有二次确认。
 *
 * ⚠️ chat.mjs 静态导入了本文件（openGroupDrawer 等），这里只能动态 import：
 * 反过来静态引会成 ESM 环 —— 函数声明虽能活，但依赖方向从此双向，谁都不敢动。
 */
const isPhoneGroup = () => window.matchMedia('(max-width: 900px)').matches;

/** 手机端「协调人」选择页（候选 = 项目成员，口径同 openAssistantDialog） */
async function openAssistantPickerPhone(thread) {
  const { mbOpenPicker } = await import('./chat.mjs');
  const gid = gidOf(thread);
  const cur = thread.coordinatorPersonaId ?? thread.assistantPersonaId ?? '';
  const items = thread.members.map((m) => ({
    id: m.personaId,
    label: m.name,
    sub: roleNameOf(m) || '',
  }));
  mbOpenPicker({
    title: '协调人',
    note: '从项目成员里选一位接话的人',
    items,
    value: cur,
    search: true,
    searchPlaceholder: '搜名字或岗位…',
    onPick: async (pid) => {
      if (!pid || pid === cur) return; // 没选 / 选的就是现任：不动
      try {
        await api('/api/projects/' + encodeURIComponent(gid), {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ coordinatorPersonaId: pid }),
        });
        await refreshGroup(gid); // load + 重画团队页，协调人行跟着变
        toast('已更换协调人');
      } catch (err) {
        toast(err.message, 'error');
      }
    },
  });
}



export function paintDrawer() {
  // 「聊天记录」和「群设置」共用这一个抽屉容器 —— 分流只在这一行。
  // 群那套（membersExpanded / memberQuery / removeMode）一个字都没动，
  // 所以从群设置里进来的路径跟以前完全一样。
  if (S.drawerKind === 'log') return paintChatLogDrawer();
  const thread = S.drawerThread;
  if (!thread) return;

  $('drawer').innerHTML = `
    <div class="drawer-head">
      <b>群设置</b>
      <button class="mini" id="drawerClose" title="关闭">×</button>
    </div>
    <div class="drawer-body">
      <!-- 顶部那张「群头像 + 群名」卡 2026-12-10 撤掉（用户：「顶部这个去掉」）：
           抽屉标题已经写明「群设置」，群名在项目那边，纯重复。 -->
      ${groupSettingsHTML(thread)}
    </div>`;

  $('drawerClose').onclick = closeDrawer;
  wireGroupSettings(thread, paintDrawer, $('drawer'));
}



/* ---------------------------------------------------------- 聊天记录抽屉 */

/**
 * 一条会话落在哪个日期桶（今天 / 昨天 / 更早）。
 *
 * 按**本地日期**算，不是按时差算：昨天 23:50 和今天 00:10 只差 20 分钟，
 * 但它们是两天的事，硬按 24 小时分桶会把"昨天"的东西说成今天。
 */
export function dayBucket(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const startOf = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((startOf(now) - startOf(d)) / 86400000);
  if (diff <= 0) return '今天';
  if (diff === 1) return '昨天';
  return '更早';
}



/** 今天的会话显示 `hh:mm`（跟左栏一个口径），更早的显示 `MM-DD` */
export function logTime(iso) {
  if (dayBucket(iso) === '今天') return hhmm(iso);
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}



/**
 * 打开「聊天记录」抽屉：这个人的**全部未隐藏 1:1 会话**（含当前这条），新的在前。
 *
 * 入口在聊天头部（右侧），打开**不打断当前对话**；
 * 而 `#drawer` + `#scrim` 已经把动画、Esc、点遮罩关闭都做好了，白拿。
 *
 * 数据**不新增接口**（PRD v1.1）：直接过滤 `/api/state` 的 `S.conversations` +
 * `S.hiddenConversations` —— 后者是被「不显示」收走的（2026-10-20 去掉归档后，
 * 「不显示」只是不在列表占行，聊天记录里必须还看得到）。
 * （`listConversations` 是热路径兼工作台数据源，不为一处展示改它的契约）。
 * 但打开前**先 `load()` 一次** —— 否则看到的是轮询间隔内的旧快照，用户刚在别的窗口
 * 删掉的会话还会挂在这儿。也不缓存列表副本（缓存就是"看到旧数据"的病根）。
 *
 * @param {{id: string, kind?: string, personaId?: string, personaName?: string}} conv 当前正在看的会话
 */
export async function openChatLogDrawer(conv) {
  /*
   * 群也能开这个抽屉（2026-10-20 用户要求：「群聊天记录」）—— 群与单聊的差别只在**取数口径**：
   *   · 单聊 → 这个人的全部 direct 会话（含被「不显示」的）
   *   · 群   → 这个群自己的全部会话（一个群可以有多段，新的在前；含被「不显示」的那几段）
   * 群的这条链路顺便补上"藏起来之后还能找回来"：抽屉里点它就能重新打开。
   *
   * ⚠️ 群 id ≠ 会话 id（2026-10-20 拆表之后）。传进来的可能是**某一段群会话**，
   * 所以要拿 `groupId` 去筛；老群（迁移时把会话 id 复用成了群 id）两者相同，也照样成立。
   */
  const isGroup = conv?.kind === 'group';
  if (!conv?.id || (!isGroup && !conv.personaId)) return;
  S.drawerKind = 'log';       // 先分流，再画 —— paintDrawer 首行就看它
  S.drawerOpen = true;
  S.drawerThreadId = conv.id; // 沿用"换会话就关抽屉"的判断，同时用来标「当前」
  S.logPersonaId = isGroup ? null : conv.personaId;
  S.logGroupId = isGroup ? (conv.projectId || conv.id) : null;
  S.logGroupTitle = isGroup ? conv.title ?? null : null;
  S.logLoading = true;
  paintDrawer();              // 先画「正在拉…」
  $('drawer').classList.add('open');
  $('scrim').classList.add('open');
  try {
    await load();             // 只刷 /api/state（含 conversations），成本远低于一条新接口
    S.logLoading = false;
    // 拉的过程里用户可能已经关了抽屉 / 换成群设置 —— 只在这条路上重画
    if (S.drawerKind === 'log') paintDrawer();
  } catch (err) {
    S.logLoading = false;
    // 严格说这不是「会话域」错误（是 /api/state 失败）：映射表里查不到 → 原样回落
    toastConvErr(err);
    closeDrawer();
  }
}



/**
 * 这段会话里**有没有过一条消息**。
 *
 * 用途：只点开、一个字没发的会话**不进聊天记录**（2026-10-20 用户要求）——
 * 「发消息」建出来的空壳、点错又退出的空壳，都不该占历史列表的位置。
 *
 * 判据优先级：`messageCount`（服务端现算，准确）→ 回落到 `lastMessage`
 * （老版本服务端没有这个字段时不能让抽屉整片空掉）。`0` 与缺失要区分开：
 * `0` 是"确实没有消息"，不能用 `?? lastMessage` 那套把 0 当缺失。
 */
export function hasAnyMessage(c) {
  if (typeof c?.messageCount === 'number') return c.messageCount > 0;
  return !!c?.lastMessage;
}



/**
 * 聊天记录抽屉的正文。分流由 `paintDrawer()` 首行负责，这里只管画。
 *
 * 行数据**每次现算**（`S.conversations` 过滤），不缓存副本；**不排序** ——
 * `listConversations` 已经 `ORDER BY updatedAt DESC`。**不显示条数**（PRD v1.1 砍掉了）。
 */
/**
 * 聊天记录抽屉要列的行（单聊 / 群两种口径，见下面 paintChatLogDrawer 的注释）。
 * 现算，不缓存副本；`listConversations` 已经按 updatedAt 倒序。
 */
function logTargetRows() {
  const isGroupTarget = !!S.logGroupId;
  return [...(S.conversations ?? []), ...(S.hiddenConversations ?? [])]
    .filter((c) =>
      (isGroupTarget
        ? (c.projectId || c.id) === S.logGroupId && c.kind === 'group'
        : c.kind === 'direct' && c.personaId === S.logPersonaId) && hasAnyMessage(c),
    )
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
}

/**
 * 聊天记录抽屉的正文。分流由 `paintDrawer()` 首行负责，这里只管画。
 *
 * 行数据**每次现算**（`logTargetRows`），不缓存副本；**不显示条数**（PRD v1.1 砍掉了）。
 * 标题只写「聊天记录」：后面的「和 X」（2026-12-11 用户：去掉）已撤，名字在聊天头 /
 * 左栏里都有，抽屉头不必再复述一遍。
 */
export function paintChatLogDrawer() {
  const isGroupTarget = !!S.logGroupId;
  const rows0 = logTargetRows();

  let lastSec = '';
  const rows = [];
  for (const c of rows0) {
    const sec = dayBucket(c.updatedAt);
    // 分组标题只在**跨桶**时画一次（同一桶连着几条不重复）
    if (sec && sec !== lastSec) {
      rows.push(`<div class="chatlog-sec">${esc(sec)}</div>`);
      lastSec = sec;
    }
    /*
     * 预览粗体；空会话在单聊里**回落标题**（列表里要靠标题才认得出是跟谁的）。
     * 群的空会话进不了抽屉（上面已按 `hasAnyMessage` 滤掉），这里只是防御性兜底
     * —— 万一将来放开，也不会让几行群会话长得一模一样（每段 title 都是群名）。
     */
    const preview = isGroupTarget
      ? cut(plain(c.lastMessage), 28) || '（这段还没说话）'
      : cut(plain(c.lastMessage), 28) || c.title || '还没聊过';
    // 「当前」标的是"你正在看的那一段"：抽屉从聊天头部打开时它就是当前会话；
    // 从历史会话再打开一次，标记跟着你走（比固定标最新那条更符合直觉）
    const cur = c.id === S.drawerThreadId ? '<i class="chatlog-cur">当前</i>' : '';
    rows.push(`<div class="chatlog-row" data-log="${esc(c.id)}">
      <div class="t"><b>${esc(preview)}${cur}</b><span>${esc(logTime(c.updatedAt))}</span></div>
    </div>`);
  }

  let body;
  if (S.logLoading) {
    body = '<div class="empty" style="padding:32px 12px">正在拉…</div>';
  } else {
    /*
     * 只有当前这一段时**不画任何提示**（2026-10-20 用户要求去掉
     * 「还没有更早的会话 / 每次点『发消息』都会开一段新的」两行文案）：
     * 抽屉里只有一条就是事实本身，画一句解释反而像在说"功能只有这些"。
     * 一条都没有（会话一个字都没说）时也只留空白 —— 空就是空。
     */
    body = rows.join('');
  }

  $('drawer').innerHTML = `
    <div class="drawer-head">
      <b>聊天记录</b>
      <div class="drawer-head-acts">
        <button class="mini auto" id="logClear" title="清空这里的全部聊天记录">清除聊天记录</button>
        <button class="mini" id="drawerClose" title="关闭">×</button>
      </div>
    </div>
    <div class="drawer-body">${body}</div>`;

  $('drawerClose').onclick = closeDrawer;
  $('logClear').onclick = clearChatLog;
  $('drawer').querySelectorAll('[data-log]').forEach((el) => {
    el.onclick = () => {
      // **先关抽屉再开会话**：openConversation 里有"换了会话就关抽屉"的判断，
      // 顺序反过来两边会抢状态（设计 §5.4）。用 openConversationSafe 是因为
      // 这段可能刚被另一个窗口删掉（E2047 → 说人话 + 关抽屉 + 刷列表）
      closeDrawer();
      openConversationSafe(el.dataset.log);
    };
  });
}

/**
 * 「清除聊天记录」（2026-12-11 用户：抽屉头加按钮）：把这个抽屉里的会话**全部物理删掉**。
 *
 * 服务端没有批量接口，一段段走 `DELETE /api/conversations/:id`（与右键删除同一条路）；
 * 有任何一段还在跑就整体拒绝（跟右键删除同一条规矩，服务端也会兜底回 409）。
 * 清完关抽屉、刷左栏；右边正停在被清掉的任何一段上就复位。
 */
async function clearChatLog() {
  const rows = logTargetRows();
  if (!rows.length) return;
  if (rows.some((c) => c.status === '跑中')) {
    toast('还有一段在跑，等它跑完或先终止再清', 'error');
    return;
  }
  const isGroup = !!S.logGroupId;
  const name = isGroup
    ? S.logGroupTitle || ''
    : (S.personas ?? []).find((p) => p.id === S.logPersonaId)?.name || '';
  const ok = await confirmDo(
    isGroup
      ? '清空这个群的全部聊天记录？删除后不可恢复。请确认是否操作？'
      : `清空与「${name || '这位员工'}」的全部聊天记录？删除后不可恢复。请确认是否操作？`,
    { title: '清除聊天记录', ok: '清空', danger: true },
  );
  if (!ok) return;
  const ids = new Set(rows.map((c) => c.id));
  let lastErr = null;
  let done = 0;
  for (const c of rows) {
    try {
      const r = await api(`/api/conversations/${encodeURIComponent(c.id)}`, { method: 'DELETE' });
      S.conversations = r.conversations ?? (S.conversations ?? []).filter((x) => x.id !== c.id);
      if (r.hiddenConversations) S.hiddenConversations = r.hiddenConversations;
      done += 1;
    } catch (err) { lastErr = err; }
  }
  if (S.conversation && ids.has(S.conversation.id)) resetChatPane();
  closeDrawer();
  renderList();
  if (done) toast(isGroup ? '已清空这个群的聊天记录' : '已清空聊天记录');
  if (lastErr) toastConvErr(lastErr);
}



/**
 * 聊天记录抽屉里右键「删除」的那一段（2026-10-20 用户要求：单聊与群的聊天记录都能删）。
 *
 * 跟左栏右键「删除」是**同一件事、同一个接口**：物理删、不可恢复、确认框同一句话
 * （文案口径见 `removeConversationForever`）。差别只在删完重画哪儿：
 *   · 左栏 → 重画列表；
 *   · 这里 → 还要把抽屉自己刷新一次（删的正是抽屉里的那一行），
 *     一条都不剩就直接关掉（空抽屉只剩个标题，看着像出错了）；
 *   · 删的正好是**正在看的那段** → 右边复位（不留一具尸体让人继续打字）。
 *
 * 跑的中的段不删：服务端回 409 + E4002，`toastConvErr` 会说清"等它跑完或先终止"。
 */
export async function deleteSessionFromLog(c) {
  // 整档清空（已解散的群 / 员工已删的单聊）：确认框必须说"全部聊天记录"（与后端分派一致）
  const wipe = wipeScopeOf(c);
  const ok = await confirmDo(
    wipe === 'group'
      ? '这个群已解散。删除后会清空它的全部聊天记录，不可恢复。请确认是否操作？'
      : wipe === 'persona'
        ? '这个员工已删除。删除后会清空他的全部聊天记录，不可恢复。请确认是否操作？'
        : '本次会话删除后，消息内容不可恢复。请确认是否操作？',
    {
      title: wipe ? '删除并清空聊天记录' : '永久删除这段会话',
      ok: '永久删除',
      danger: true,
    },
  );
  if (!ok) return;
  try {
    const r = await api(`/api/conversations/${encodeURIComponent(c.id)}`, { method: 'DELETE' });
    S.conversations = r.conversations ?? (S.conversations ?? []).filter((x) => x.id !== c.id);
    if (r.hiddenConversations) S.hiddenConversations = r.hiddenConversations;
    // 清档：右边停在**这一档里的任何一段**都得复位（全没了）
    const hitting =
      wipe === 'group'
        ? S.conversation?.projectId === gidOf(c)
        : wipe === 'persona'
          ? S.conversation?.kind === 'direct' && S.conversation?.personaId === c.personaId
          : S.conversation?.id === c.id;
    if (hitting) resetChatPane();
    if (S.drawerKind === 'log') {
      // 抽屉当前盯着谁（人 / 群），看它还剩不剩段 —— 剩就重画，不剩就关
      const all = [...(S.conversations ?? []), ...(S.hiddenConversations ?? [])].filter(hasAnyMessage);
      const left = S.logGroupId
        ? all.filter((x) => x.kind === 'group' && (x.projectId || x.id) === S.logGroupId)
        : all.filter((x) => x.kind === 'direct' && x.personaId === S.logPersonaId);
      if (left.length) paintDrawer();
      else closeDrawer();
    }
    renderList();
    toast(
      wipe === 'group'
        ? '已删除。这个群的聊天记录都清掉了'
        : wipe === 'persona'
          ? '已删除。他的聊天记录都清掉了'
          : '已删除这段会话',
    );
  } catch (err) {
    /*
     * E2047 = 另一个窗口刚把它删了：抽屉里那行已经不存在，**列表和抽屉都得刷**，
     * 否则用户对着死行再点一次又撞同一个错（跟 openConversationSafe 一个套路）。
     */
    if (err?.code === 'E2047') {
      if (S.conversation?.id === c.id) resetChatPane();
      await load().catch(() => {});
      if (S.drawerKind === 'log') paintDrawer();
      renderList();
    }
    toastConvErr(err);
  }
}



/* -------------------------------------------------------------- 项目团队页 */

/**
 * 项目团队页：团队就是项目，所以这一页显示的就是「这个项目的成员、协调人和团队会话」。
 * 要聊再点「发消息」（开一段新的团队会话）。
 *
 * 入参是**团队视图**（`/api/projects/:id/team`：id=项目 id / title / assistantPersonaId=协调人 / members），
 * 不是某一段会话 —— 一个项目下面有多段团队会话。
 */
export function paintGroupDetail(group) {
  S.groupThread = group;
  S.groupThreadId = group.id;
  // 团队页从项目树进来时，左栏仍是项目树
  if (S.nav === 'projects') setListTitle([{ label: '项目' }, { label: group.title }]);
  else setListTitle('项目');

  $('groupView').innerHTML = `
    <div class="detail-body">
      <div class="hero">
        <div class="avatar grp big">${esc(initial(group.title))}</div>
        <!-- 「协调人：X · N 人」去掉（2026-11-15 用户实报）：助手和人数在下面的行里都有，纯重复。 -->
        <div>
          <h2>${esc(group.title)}</h2>
        </div>
        <div class="hero-actions">
          <button class="primary" id="gMsg">发消息</button>
        </div>
      </div>
      ${groupSettingsHTML(group)}
    </div>`;

  $('gMsg').onclick = () => toGroupMessages(group);

  wireGroupSettings(group, () => paintGroupDetail(group), $('groupView'));
}



/**
 * 团队页「发消息」= **开一段新的团队会话**（一次任务一段）。
 *
 * 为什么不能直接 `openConversation(projectId)`：项目 id 和会话 id 是两套 id，
 * 拿项目 id 去开会话是 404。所以要么复用当前空会话，要么让服务端落一段新的
 * （`POST /api/projects/:id/sessions`，服务端顺手把整个团队的「不显示」撤掉）。
 *
 * 连点保护跟单聊（toMessages）同一个口径：当前就停在这个团队一段**一条消息都没有**的会话上
 * → 直接复用，别堆空壳。判据是 `S.convEmpty`，由 openConversation 按服务端 messages 写。
 *
 * ⚠️ 复用有个例外（用户实报「发起团队会话列表里没有」）：那段空会话**正被「不显示」收着**
 * 的时候不能复用 —— 复用既不建新段也不发消息，团队就永远没有回列表的机会。
 * 所以被收着的空会话一律走新建，让服务端的"发起即回列表"接手。
 */
export async function toGroupMessages(group) {
  const cur = S.conversation;
  const reuse =
    !!cur &&
    cur.kind === 'group' &&
    cur.projectId === group.id &&
    S.convEmpty &&
    // 正被「不显示」收着的空会话不复用（visible = 这段还在消息列表的数据源里）
    (S.conversations ?? []).some((c) => c.id === cur.id);
  try {
    const convId = reuse
      ? cur.id
      : (await post(`/api/projects/${encodeURIComponent(group.id)}/sessions`)).conversation.id;
    // 团队会话从项目树进
    const { openProjConversation } = await import('./projects.mjs');
    await openProjConversation(convId);
    if (S.conversation?.id !== convId) return;
    await load();
    $('input').focus();
  } catch (err) { toastConvErr(err); }
}



export async function openGroupDetail(groupId) {
  /*
   * 团队页 = **项目团队页**（2026-12-11：群就是项目，团队是项目的一部分）。
   * skipOpen：别让 setNav 顺手重画主列表（下面还有 renderProjectList / paintGroupDetail 要跑）。
   * 顺序要紧：setNav 会把 S.route 清掉，所以必须在 setRoute 之前。
   */
  setNav('projects', { skipOpen: true });
  S.projectList = true;
  setRoute('projGroup', { id: groupId });
  let d;
  try {
    d = await api('/api/projects/' + encodeURIComponent(groupId) + '/team');
  } catch (err) {
    // 刷新后残留的旧路由 / 另一个窗口刚删掉的项目：别卡在一个空白详情页上
    toastConvErr(err);
    setNav('projects');
    return;
  }
  // 先把抽屉清空：两边都渲染同一批 id（drawerSearch 等），同时存在必然打架
  closeDrawer();
  /*
   * 左栏要**指着这个群**（2026-12-05 用户："应该跳转到项目里对应的群"）：
   * 群行的 active 判据是 `S.groupThreadId === g.id`，而它在 paintGroupDetail 里才赋值 ——
   * 这里 renderProjectList 跑在它前面，不先写就画不出高亮。
   */
  S.groupThreadId = groupId;
  S.memberQuery = '';
  S.removeMode = false;
  S.membersExpanded = false;
  showView('group');
  // 左栏保持项目树，并把它所属的那个项目展开 / 选中。
  S.projSel = d.team.projectId ?? null;
  if (!(S.projects ?? []).length) {
    try { S.projects = (await api('/api/projects')).projects ?? []; } catch { /* 画不出来也不拦团队页 */ }
  }
  const { renderProjectList, pjExpand } = await import('./projects.mjs');
  pjExpand(d.team.projectId);
  renderProjectList();
  paintGroupDetail(d.team);
}



/* -------------------------------------------------------------- 群加人 */

export const memberPicked = new Set();


export let memberCandidates = [];

/* 当前选中的部门（'' = 全部）：只在弹窗开着时有意义，openMemberDialog 每次归零 */
let memberDept = '';



/* 部门栏（2026-12-10 用户：「这个改成两栏，左侧部门，右侧专家」）：
   出厂部门按这个顺序排，其它（用户改出来的 / 未分配）排在后面按名字来。 */
const MEMBER_DEPT_ORDER = ['技术部', '项目部', '内容部'];
const memberDeptName = (p) => p.department || '未分配';
const memberDeptRank = (d) => {
  const i = MEMBER_DEPT_ORDER.indexOf(d);
  return i < 0 ? MEMBER_DEPT_ORDER.length : i;
};

/** 候选列表：一律不预选；勾选状态记在 memberPicked 里，搜索/切部门重画都不会丢 */
export function renderMemberCandidates() {
  const q = ($('mSearch').value || '').trim().toLowerCase();

  // 左栏：部门 + 人数（人数按候选人总数算，不随搜索词变化，免得数字乱跳）
  const depts = new Map();
  for (const p of memberCandidates) {
    const d = memberDeptName(p);
    depts.set(d, (depts.get(d) ?? 0) + 1);
  }
  if (memberDept && !depts.has(memberDept)) memberDept = ''; // 这个部门刚被拉空
  const names = [...depts.keys()].sort(
    (a, b) => memberDeptRank(a) - memberDeptRank(b) || a.localeCompare(b, 'zh'),
  );
  const deptBtn = (id, label, n) =>
    `<button type="button" class="m-dept${memberDept === id ? ' on' : ''}" data-mdept="${esc(id)}">${esc(label)}<em>${n}</em></button>`;
  $('mDepts').innerHTML = [
    deptBtn('', '全部', memberCandidates.length),
    ...names.map((d) => deptBtn(d, d, depts.get(d))),
  ].join('');

  // 右栏：先按部门过滤，再按「姓名 / 岗位」搜。
  // 姓名 + 岗位都能搜（2026-11-19 用户：「这个搜索要支持按岗位搜索」）——
  // 跟项目成员弹窗（projects.mjs 的 candidates）同一个拼法
  const rows = memberCandidates.filter(
    (p) =>
      (!memberDept || memberDeptName(p) === memberDept) &&
      (!q || `${p.name}${roleNameOf(p)}`.toLowerCase().includes(q)),
  );
  $('mList').innerHTML = rows.length
    ? rows
        .map(
          (p) => `<label class="member">
            <input type="checkbox" value="${p.id}" ${memberPicked.has(p.id) ? 'checked' : ''} />
            <span>${esc(p.name)}</span><em>${esc(roleNameOf(p) || '—')}</em>
          </label>`,
        )
        .join('')
    // 有人没搜到 vs 一个候选都不剩（刚把最后一批拉进来）：两种「空」说清楚
    : `<div class="dim" style="padding:10px 2px">${memberCandidates.length ? '没找到' : '都拉进来了'}</div>`;
  $('mDepts').querySelectorAll('[data-mdept]').forEach((el) => {
    el.onclick = () => {
      memberDept = el.dataset.mdept || '';
      renderMemberCandidates();
    };
  });
  $('mList').querySelectorAll('input').forEach((el) => {
    el.onchange = () => { if (el.checked) memberPicked.add(el.value); else memberPicked.delete(el.value); };
  });
}

/** 拉人成功后：把已入群的从候选里摘掉、清空勾选并重画 —— 弹窗**不关**，可以接着拉下一批
 *  （2026-11-19 用户：「点击拉进来，窗口不要消失，要能继续拉人。要关闭有上面的关闭按钮」）。
 *  memberCandidates 是 `let` 导出、外部不能重新赋值，所以这里原地 splice。 */
export function consumeMemberCandidates(ids) {
  const gone = new Set(ids);
  for (let i = memberCandidates.length - 1; i >= 0; i--) {
    if (gone.has(memberCandidates[i].id)) memberCandidates.splice(i, 1);
  }
  memberPicked.clear();
  renderMemberCandidates();
}



/**
 * 群成员候选：**整个专家库**（2026-12-10 用户拍板 —— 通讯录没了，添加好友那套也不再有）。
 *
 *   · `S.personas`：已经落过地的数字员工（名字可能被改过，优先用这份）；
 *   · `S.experts`：目录里还没落地的专家 —— 勾选「拉进来」时**服务端**会按目录建出来
 *     （见 app.mjs 的 mOk 与 experts.materializePersona）；`pendingHire` 只用来让
 *     前端在拉完后丢掉过期的目录缓存，不再有"先 hire 再进群"的两步编排。
 *
 * 目录没拉过就先补拉一次；拉不到只列已落地的，不至于整个弹窗打不开。
 */
export async function openMemberDialog(thread) {
  const inGroup = new Set(thread.members.map((m) => m.personaId));
  if (!Array.isArray(S.experts)) {
    const { loadExperts } = await import('./experts.mjs');
    await loadExperts();
  }
  const personas = S.personas ?? [];
  const hiredIds = new Set(personas.map((p) => p.id));
  memberCandidates = [
    ...personas.filter((p) => !inGroup.has(p.id)),
    ...(Array.isArray(S.experts) ? S.experts : [])
      .filter((x) => !x.hired && !hiredIds.has(x.id) && !inGroup.has(x.id))
      .map((x) => ({
        id: x.id, name: x.name, role: x.role, roleKey: x.roleKey,
        department: x.department ?? '', expertKey: x.key, pendingHire: true,
      })),
  ];
  if (!memberCandidates.length) return toast('专家库里的人都已经在群里了');
  memberPicked.clear();
  memberDept = ''; // 每次打开回到「全部」
  $('mSearch').value = '';
  renderMemberCandidates();
  $('memberDlg').dataset.thread = gidOf(thread);
  $('memberDlg').showModal();
}
