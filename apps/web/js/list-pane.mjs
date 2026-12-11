/* list-pane.mjs —— **二级列表栏唯一的画布调度**，外加「＋」浮层菜单。
 *
 * 2026-12-11 由 contacts.mjs 改名并瘦身（第一性原理清理）：通讯录与消息两个一级栏
 * 2026-12-10 已下线（群 = 项目，会话住进项目页），本文件里对应的列表渲染全部删除，
 * 只留下**还在用**的那些分支：
 *
 *   inbox      → 信箱清单（inbox.mjs）
 *   任务 / 项目 → 整页看板 / 项目树（由页面自己画，这里不接住就会白画一份别人的列表）
 *   plugins    → 工作台内页（代码托管 / 插件主从）
 *   settings   → 设置导航树（桌面分区 / 手机主流设置页）
 *   workflows  → 流程模板 / 实例清单（workflows.mjs / flowpages.mjs）
 *   experts / me → 整页，左栏收起
 *
 * 文件名不再叫 contacts：通讯录已经不在了，"按部门分组的人名索引"也不在了。
 */
import { esc } from './shell.mjs';
import { ICON_CLOUD } from './ui.mjs';
import { openSettings, settingsGroups } from './settings.mjs';
import { renderFlowList } from './workflows.mjs';
import { renderRunList } from './flowpages.mjs';
import { newSkill, openGitPickDialog, openImportDialog } from './skills.mjs';
import { $, S } from './core.mjs';
import { renderProjectList } from './projects.mjs';
// 信箱（2026-11-11 主从改版）：左栏清单归 inbox.mjs 画；两边互相 import，只在运行时调用
import { renderInboxList } from './inbox.mjs';
import { closeCtxMenu } from './ui.mjs';



/* ------------------------------------------------------- 部门排序（唯一剩下的用处） */

/**
 * 中文排序器：拼音序（`zh-Hans-u-co-pinyin`），只依赖浏览器 ICU，不写死"姓氏表"。
 *
 * 通讯录已下线，现在只剩**部门建议列表**（`refreshDeptSuggest`）还按拼音排 ——
 * 员工详情里改部门时，建议项的顺序不该随数据库行序跳。
 */
let pinyinCollator = null;


export const zhNameCollator = () => {
  if (!pinyinCollator) {
    try {
      pinyinCollator = new Intl.Collator('zh-Hans-u-co-pinyin');
    } catch {
      // 理论上不会（Chromium/WebView2 都带 ICU）；真不支持就退回中文默认排序，顺序差点但不断页
      pinyinCollator = new Intl.Collator('zh-Hans');
    }
  }
  return pinyinCollator;
};



/**
 * 部门建议列表（#deptSuggest，员工详情用它）：
 * 库里已有哪些部门就建议哪些，按拼音排。
 * 自由文本字段最怕「技术部 / 技术 部」散成两个组 —— 建议列表是唯一的防手滑手段，
 * 每次开详情前刷一遍（部门改了之后列表就多一个可选项）。
 */
export function refreshDeptSuggest() {
  const dl = $('deptSuggest');
  if (!dl) return;
  const col = zhNameCollator();
  const depts = [...new Set(S.personas.map((p) => String(p.department ?? '').trim()).filter(Boolean))];
  depts.sort((a, b) => col.compare(a, b));
  dl.innerHTML = depts.map((d) => `<option value="${esc(d)}"></option>`).join('');
}



/* -------------------------------------------------------------- 二级列表 */

/** 窄屏判据：用 media query 本身（缓存一份，别每次渲染都新建 MediaQueryList）。 */
const MQ_NARROW = window.matchMedia('(max-width: 900px)');
const isNarrowScreen = () => MQ_NARROW.matches;


export function renderList() {
  // 列表一重画，原来右键的那一行可能已经不在了 —— 菜单留着就是"点了个寂寞"
  closeCtxMenu();
  /*
   * 页头那几颗挂件（inbox 的「←」、搜索放大镜）挂在 #listBody 外面，
   * 重画 innerHTML 不会连带清掉 —— 每次进来先统一摘一遍，谁需要谁再挂。
   */
  document.querySelectorAll('.list-head > .mb-head-back, .list-head > .mb-head-search').forEach((el) => el.remove());
  /* 手机设置页是灰底（`.mb-set`），别的页面必须是白底：切栏时先摘掉，谁需要谁在自己的分支里加回来。 */
  $('listBody')?.classList.remove('mb-set');
  /*
   * 代码托管页（工作台 › 代码托管）让位（2026-10-29）：左栏整栏（仓库清单 + 底部的
   * GitHub 连接条）归 renderGitRepos 管 —— 它还在 #listFoot 上挂了连接按钮。
   * 这儿连底栏都不能清：搜索键入时 app.mjs 的全局委托每个字都会调到这儿，
   * 清一下按钮就没一次。别的分支照旧"先清后画"。
   */
  if (S.nav === 'plugins' && S.route?.view === 'codeRepos') return;
  // 信箱（2026-11-11 主从改版）：左栏是通知清单（全部/未读 + 一行一条），右区是选中详情；
  // 清单归 inbox.mjs 画，右区不归这里管
  if (S.nav === 'inbox') {
    renderInboxList();
    return;
  }
  /* 任务（2026-12-04 升成一级栏，入口在 rail 的第二格）：整页看板 / 列表，左栏由
     body.no-list 整列收起 —— 这儿没有清单可画。不接住的话会掉到最底下兜底，
     在隐藏的左栏里白跑一趟数据、还会把标题/搜索框状态带歪。 */
  if (S.nav === 'tasks') return;
  /* 项目（2026-12-05 升成一级栏）：左栏 = 项目列表，画法与「工作台 › 项目」那套**同一份**
     （renderProjectList）。看板态（projectList=false）左栏整列收起，没有清单可画 ——
     不接住的话会掉到最底下按兜底分支，在隐藏的左栏里白画一份清单。 */
  if (S.nav === 'projects') {
    if (S.projectList) renderProjectList();
    return;
  }
  /*
   * 左栏底部固定条（#listFoot）每次重画都先清空：它挂的是「已归档」这种**跨列表**的入口，
   * 不该跟着某一份数据残留到设置页上。哪个分支需要，自己再往里写。
   */
  const foot = $('listFoot');
  if (foot) foot.innerHTML = '';
  const q = S.filter.trim().toLowerCase();

  if (S.nav === 'plugins') {
    // 工作台首页是整页宫格（左栏被 CSS 收掉）；
    // 进了**有主从布局**的插件，左栏由 renderPluginMaster 负责画 —— 这里别去清它；
    // 项目页（左栏 = 项目列表）同理，但那个框现在是**能用的搜索框**：得把输入转发过去，
    // 只重画左栏那一列（整页重摆会把输入框连人带字一起换掉，打一个字就瞎）。
    if (S.projectList) return renderProjectList();
    if (S.projectId) return;
    const p = S.plugins.find((x) => x.id === S.plugin);
    if (!p?.panel?.split) $('listBody').innerHTML = '';
    return;
  }

  if (S.nav === 'settings') {
    const groups = settingsGroups();
    /* 页头那个搜索框在设置页一直是**死的**（这个分支从来没读过 q）：框在那儿、
       点进去能打字、列表一个都不动。手机上尤其刺眼（2026-10-31 顺手接上）——
       按分节标题过滤，命中为空的组整个不画。桌面左栏共用同一份结果。
       2026-12-02 P1：**标题之外也认副标题与关键词**（条目元组第 3、5 位）——
       用户找的是功能名不是菜单名，搜「MCP」「备份」「更新」都该命中；
       只认标题的话，这几个词一个都搜不出来（条目从 10 条收到 4 条后更明显）。 */
    const hit = (...parts) =>
      !q || parts.some((t) => t && String(t).toLowerCase().includes(q));
    const shown = groups
      .map((g) => ({
        title: g.title,
        icon: g.icon,
        items: g.items.filter((it) => hit(it[1], it[2], it[4])),
      }))
      .filter((g) => g.items.length);
    /* 占位文案说明作用域（2026-11-02 二十八改）：这一栏搜的是**设置项标题**，
       写「搜索设置」比光秃秃的「搜索」明确。换栏时 state.setNav 会归位默认值。 */
    { const si = $('search'); if (si) si.placeholder = '搜索设置'; }
    /*
     * 手机（≤900px）= **主流设置页**版式（2026-10-31 用户："设置这个页面不应该做成折叠，
     * 应该参考主流手机设置页的做法"）：
     *   一屏五组卡片，组标题是卡片外的一行小灰字 —— **不可点、不收起**；
     *   卡片内是行（右侧 chevron），点行开子页。
     * 旧版把组头做成可折叠的导航树（带 ∨ 箭头、收起后整组消失），那是后台侧边栏的语法，
     * 手机上一屏只有 5 组 10 项、根本不需要收，箭头反而让人以为"这页坏了/点不动"。
     *
     * 桌面左栏同样是**静态**组头（见下面那个分支）：一处行为，两套版式。
     */
    if (isNarrowScreen()) {
      const body = $('listBody');
      body.classList.add('mb-set');
      /*
       * 「← 我的」返回行（2026-11-01）：设置现在是「我的」的下一级 —— 手机底部 tab
       * 停在「我的」上，这一行是回个人中心的路（桌面上左栏本来就有一级菜单，不画）。
       * 走 mb-nav 事件而不是 import setNav：这里 → settings → state 已经绕了一圈，再加
       * 一条就是环（mobile.mjs 里那句注释）。
       */
      const backRow =
        '<div class="mb-set-group"><div class="mb-set-card">' +
        '<div class="item mb-set-back" data-me-back="1">' +
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg>' +
        '<div class="who"><div class="line1"><b>我的</b></div></div>' +
        '</div></div></div>';
      /*
       * 底部的退场行（2026-12-02）：原来在「我的 › 设置」子页最底下，那个子页撤了，
       * 跟着搬到设置列表页最底 —— 手机上"走人"是低频且不可逆的动作，收在设置最下面
       * （2026-11-11 用户原话："退出按钮放到设置页面"）。桌面一直是「我的」身份卡底。
       *
       * 走事件而不是 import logout：list-pane 与 settings 本来就互相 import，再加一条
       * 调用关系只会让环更难拆 —— settings.mjs 那边认领 mb-logout，调的是同一个 logout()。
       * data-nodetail：让 mobile.mjs 的列表点击委托跳过它（否则会被当成"进详情"压一格历史）。
       */
      const outRow = S.auth?.kind === 'user'
        ? '<div class="mb-set-group"><div class="mb-set-card">'
          + '<div class="item mb-set-out" data-me-logout data-nodetail role="button" tabindex="0">'
          + '<div class="who"><div class="line1"><b>退出登录</b></div></div></div></div></div>'
        : '<div class="mb-set-group"><div class="mb-set-card">'
          + '<div class="item mb-set-out" data-me-login data-nodetail role="button" tabindex="0">'
          + '<div class="who"><div class="line1"><b>去登录</b></div></div></div></div></div>';
      body.innerHTML =
        backRow +
        (shown.length
          ? shown
              .map((g) => {
                /* 条目图标同桌面（2026-11-04）：「关于」并入后已无条目传 icon，
                   骨架留着，将来新增条目可直接用 */
                const itemIco = (icon) =>
                  `<svg class="sec-ico" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">${icon}</svg>`;
                const rows = g.items
                  .map(
                    ([key, title, , icon]) => `<div class="item" data-set="${key}" role="button" tabindex="0">
            <div class="who"><div class="line1"><b>${icon ? itemIco(icon) : ''}${esc(title)}</b></div></div>
          </div>`,
                  )
                  .join('');
                /* 组标题空了（设备 / 非管理员那种短清单）就不画标题，直接一张卡。
                   组头图标同桌面（2026-11-02）：单色 currentColor，跟着 .mb-set-head 的灰。 */
                const headIcon = g.icon
                  ? `<svg class="sec-ico" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">${g.icon}</svg>`
                  : '';
                return `<div class="mb-set-group">${
                  g.title ? `<div class="mb-set-head">${headIcon}${esc(g.title)}</div>` : ''
                }<div class="mb-set-card">${rows}</div></div>`;
              })
              .join('') + outRow
          : '<div class="empty" style="padding:40px 16px">没找到相关的设置</div>');
      body.querySelector('[data-me-back]').onclick = () =>
        document.dispatchEvent(new CustomEvent('mb-nav', { detail: { nav: 'me' } }));
      body.querySelector('[data-me-logout]')?.addEventListener('click', () =>
        document.dispatchEvent(new CustomEvent('mb-logout')));
      body.querySelector('[data-me-login]')?.addEventListener('click', () => location.reload());
      body.querySelectorAll('[data-set]').forEach((el) => {
        el.onclick = () => openSettings(el.dataset.set);
        el.onkeydown = (ev) => {
          if (ev.key !== 'Enter' && ev.key !== ' ') return;
          ev.preventDefault();
          openSettings(el.dataset.set);
        };
      });
      return;
    }

    /*
     * 桌面左栏**分区**（2026-10-29 用户定稿："设置页各项乱糟糟的"）：
     * 桌面管理员 = 五组、每组的节挂灰字组头（复用 `.list-sec` 那套视觉）；
     * 设备 / 非管理员的清单太短，`title: null` 不画组头，照旧平铺。
     * 行给组头让位（`.sec-body` 缩进 12px）。
     *
     * 组头**不做折叠**（2026-10-31 用户："设置这个页面不应该做成折叠"）：
     * 原来是 data-sec + ∨ 箭头 + S.secCollapsed['set:xxx'] 那一套，收起后整组消失、
     * 还要在组头右侧补一颗点告诉"你正看的分节收在这里"。一屏十项，收起只是让人多点一下，
     * 两套点法（组头能点、行也能点）反而让"能点哪儿"变含糊 —— 那套分支已删。
     */
    /* 单行（2026-10-29 用户："二级菜单下的说明去掉"）：只画标题，副标题说明不再渲染 ——
       导航树求短求快，说明是阅读负担；数组里的 sub 留着（title 兜底等别处还用得上）。
       条目级小图标（2026-11-04）：内联在标题 <b> 里 —— 别拆进
       .line1（那是 space-between，svg 会被顶到另一头）；单色 currentColor，
       与组头图标同一套语法，尺寸/间距见 style.css 的 .item[data-set] .sec-ico。 */
    const itemIco = (icon) =>
      `<svg class="sec-ico" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">${icon}</svg>`;
    const row = ([key, title, sub, icon]) => `<div class="item ${S.settingsSection === key ? 'active' : ''}" data-set="${key}"
          role="button" tabindex="0" title="${title}">
          <div class="who">
            <div class="line1"><b>${icon ? itemIco(icon) : ''}${title}</b></div>
          </div>
        </div>`;
    $('listBody').innerHTML = shown.length
      ? shown
          .map((g) =>
            g.title
              ? `<div class="list-sec nav static">${g.icon ? `<svg class="sec-ico" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">${g.icon}</svg>` : ''}${esc(g.title)}</div><div class="sec-body nav">${g.items.map(row).join('')}</div>`
              : g.items.map(row).join(''),
          )
          .join('')
      : '<div class="empty" style="padding:28px 10px">没找到相关的设置</div>';
    $('listBody').querySelectorAll('[data-set]').forEach((el) => {
      el.onclick = () => openSettings(el.dataset.set);
      /* 键盘可达（2026-11-02 二十八改）：行是 div，Tab 本来进不来 —— role/tabindex 补上后
         回车与空格要自己接（原生 button 才自带这两个键）。 */
      el.onkeydown = (ev) => {
        if (ev.key !== 'Enter' && ev.key !== ' ') return;
        ev.preventDefault();
        openSettings(el.dataset.set);
      };
    });
    /* 进页定位（2026-11-02）：13 项一屏装不下时，选中项可能根本不在视野里 ——
       进来先把它滚进来，用户不用自己找"我现在在哪"。nearest 不惊动已可见的情况。 */
    $('listBody').querySelector('.item.active')?.scrollIntoView({ block: 'nearest' });
    return;
  }

  // 工作流页的左栏归工作流自己画：**编排 = 模板列表，实例 = 发起记录**。
  if (S.nav === 'workflows') {
    if (S.flowMode === 'run') renderRunList();
    else renderFlowList();
    return;
  }

  // 专家库是整页卡片墙（左栏被 CSS 收掉）：左栏谁都不画，清空兜底。
  if (S.nav === 'experts') {
    $('listBody').innerHTML = '';
    return;
  }

  // 我的页同样整页（左栏收掉）：清空兜底，同上
  if (S.nav === 'me') {
    $('listBody').innerHTML = '';
    return;
  }

  // 兜底：一级栏里没有这个 nav（理论上到不了）—— 不留上一栏的残影
  $('listBody').innerHTML = '';
}



/* ------------------------------------------------------------ 新建选择器 */

/** 「＋」菜单里的图标（描边风格，跟左侧导航一致） */
export const ICON_NOTE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M5 4.5h9l5 5v10H5z"/><path d="M14 4.5v5h5"/><path d="M8.5 13h7M8.5 16h4"/></svg>';


export const ICON_IMPORT = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v9"/><path d="M8.5 10.5 12 14l3.5-3.5"/><path d="M5 16.5v3h14v-3"/></svg>';


/** 执行结果里的产物图标：文件 / 链接（跟上面同一套描边风格） */
export const ICON_FILE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M5 4.5h9l5 5v10H5z"/><path d="M14 4.5v5h5"/></svg>';


export const ICON_LINK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M10.5 13.5a3.5 3.5 0 0 0 5 0l2.5-2.5a3.5 3.5 0 0 0-5-5L11.8 7"/><path d="M13.5 10.5a3.5 3.5 0 0 0-5 0L6 13a3.5 3.5 0 0 0 5 5l1.2-1.2"/></svg>';



/**
 * 「＋」拉出来的选择菜单：一个入口，几种结果。
 * 菜单项形如 { label, hint, icon, run }。技能和代码仓库共用这一套样式。
 */
export let addMenu = null;


/** 打开菜单的那颗按钮 —— 定位和"点别处收起"都靠它，别再写死 `#listAction` */
export let addMenuAnchor = null;


export function closeAddMenu() {
  /* 点外部收起的监听跟菜单同生共死（openAddMenu 里挂、这里摘），别留孤儿监听 */
  if (addMenuDismiss) { document.removeEventListener('pointerdown', addMenuDismiss, true); addMenuDismiss = null; }
  if (addMenu) { addMenu.remove(); addMenu = null; }
  addMenuAnchor = null;
}

/** 点外部收起（capture）：菜单外一按就收，点菜单/锚点按钮本身不拦 —— 锚点再点一次的收起由调用方自己 toggle */
let addMenuDismiss = null;

export function openAddMenu(items, anchor = null, opts = {}) {
  closeAddMenu();
  /*
   * ⚠️ 菜单**永远挂在 body 上**（2026-11-06 实机报障后定的规矩）。
   *
   * 原来它 append 进 `.list-head`、absolute top:calc(100% - 4px) 溢到栏外。而手机端
   * `.list-head` 带 backdrop-filter（玻璃导航栏 = 合成层），Android WebView 会把
   * **溢出合成层的子元素裁掉不画**：实机只剩贴着栏的一条白，下半透出搜索框和列表，
   * 看着像"菜单半透明 / 渲染坏了"。桌面 Chrome 不裁，所以模拟器截图一直正常。
   *
   * 位置观感**一点没变**（右缘 16px、栏底再往上 4px 起 —— 就是原来那处下拉），
   * 只是换成 body 下的 position:fixed 按视口坐标摆，跟玻璃栏不沾亲。
   */
  const narrow = matchMedia('(max-width: 900px)').matches;
  /*
   * opts（2026-11-06 定时派活详情页的 ⋯ 菜单也走这一套后加的）：
   *   · below —— 无视 .list-head，永远 position:fixed 从锚点按钮**正下方**长出来（右缘对齐锚点）。
   *     详情页是 z-index 90 的整页覆盖层，背后的 .list-head 量出来照样有矩形，走老逻辑会挂错地方。
   *   · outsideClose —— 点菜单/锚点以外任意处收起。
   *   · width —— 收窄菜单（CSS 默认 196px）。必须在量宽**之前**写上，placeBelow 的右对齐才算得准。
   */
  const { below = false, outsideClose = false, width = 0 } = opts;
  const box = document.createElement('div');
  box.className = 'add-menu';
  if (width) box.style.width = `${width}px`;
  const rowHTML = (it, i) => `<button data-add="${i}"${it.danger ? ' class="is-danger"' : ''} title="${esc(it.hint)}">
      <i class="ico">${it.icon ?? ''}</i>
      <span class="txt"><b>${esc(it.label)}</b></span>
    </button>`;
  box.innerHTML = items.map(rowHTML).join('');
  document.body.append(box);
  const anchorEl = anchor ?? document.querySelector('#listAction');

  /** 按锚点的视口矩形摆位：从按钮下面 6px 长出来，右缘对齐按钮（⋯ 都在右上角），左右别探出视口。量不到矩形（隐藏/没传）返回 false 走老逻辑 */
  const placeBelow = () => {
    const br = anchorEl?.getBoundingClientRect();
    if (!br || (!br.width && !br.height)) return false;
    const w = box.getBoundingClientRect().width || 196;
    let left = br.right - w;
    left = Math.min(Math.max(left, 8), window.innerWidth - w - 8);
    box.style.position = 'fixed';
    box.style.left = Math.round(left) + 'px';
    box.style.right = 'auto';
    box.style.top = Math.round(br.bottom + 6) + 'px';
    return true;
  };

  if (below && placeBelow()) {
    /* 位置已按锚点定好 */
  } else if (narrow) {
    /*
     * 手机：坐标照抄原下拉 —— 右缘 16px（.list-head 的 padding）、
     * 顶边 = 导航栏底 - 4px（原来那条 top: calc(100% - 4px)）。
     * 用导航栏的视口矩形算，不依赖它是定位祖先。
     */
    const head = document.querySelector('.list-head');
    const inList = !!head && head.getClientRects().length > 0;
    box.style.position = 'fixed';
    if (inList) {
      box.style.top = Math.round(head.getBoundingClientRect().bottom - 4) + 'px';
      box.style.left = 'auto';
      box.style.right = '16px';
    } else {
      /* 主区那颗「＋」（技能 / 代码仓库…）：还是从按钮下面长出来，居中于按钮 */
      const br = anchorEl?.getBoundingClientRect();
      const w = box.getBoundingClientRect().width || 196;
      const left = br
        ? Math.min(Math.max(br.left + br.width / 2 - w / 2, 8), window.innerWidth - w - 8)
        : 8;
      box.style.left = Math.round(left) + 'px';
      box.style.right = 'auto';
      box.style.top = Math.round((br?.bottom ?? 8) + 6) + 'px';
    }
  } else {
    /*
     * 挂哪儿：左栏**真的显示着**才挂 `.list-head`，否则挂 body。
     *
     * 2026-10-26 用户报「＋ 添加仓库 打不开」：代码托管是工作台下的整页，`body.no-list`
     * 把整个 `.list-panel` 设成 `display:none` —— 菜单 append 进去了，元素在、事件也绑上了，
     * 但量出来 0×0、坐标 0,0，永远看不见（不是"没反应"，是"渲染在一个不显示的地方"）。
     * 挂 body 时改用 `position:fixed` 直接按按钮的视口坐标摆，不再需要左栏当坐标原点。
     */
    const head = document.querySelector('.list-head');
    const inList = !!head && head.getClientRects().length > 0;
    if (inList) head.append(box); else document.body.append(box);
    /*
     * 让「＋」落在菜单的中线上：按**打开它的那颗按钮**算，不写死像素。
     *
     * ⚠️ 以前这里写死 `#listAction`。技能搬进「设置 → 技能」之后，那颗 ＋ 在主区
     * （`#skNew`），而 `#listAction` 在设置页是**隐藏的** —— 隐藏元素的 getBoundingClientRect()
     * 全是 0，菜单会跑到左上角去。
     */
    const btn = anchorEl?.getBoundingClientRect();
    if (btn) {
      const w = box.getBoundingClientRect().width || 196; // 刚 append 就量，宽度可能还是 0（样式没落地）
      let left = btn.left + btn.width / 2 - w / 2;
      left = Math.min(Math.max(left, 8), window.innerWidth - w - 8); // 别探出视口
      if (inList) {
        const hb = head.getBoundingClientRect();
        box.style.left = Math.round(left - hb.left) + 'px';
        box.style.right = 'auto';
        /*
         * 竖直位置：**打开菜单的那颗按钮不在左栏头部里**时（主区那颗「＋」，
         * 比如「代码仓库 → ＋ 添加仓库」），菜单得跟着按钮走。
         *
         * CSS 里写的是 `top: calc(100% - 4px)` —— 那是"紧贴左栏页头下面"，
         * 对页头里那颗 ＋ 正好；但主区那颗 ＋ 在页面几十到几百像素以下，
         * 菜单会**浮在按钮上方老远**，看着像从别处冒出来的。
         */
        if (!head.contains(anchorEl)) {
          box.style.top = Math.round(btn.bottom - hb.top + 6) + 'px';
        }
      } else {
        // 挂在 body 上：没有左栏可以当坐标原点，直接固定在按钮正下方
        box.style.position = 'fixed';
        box.style.left = Math.round(left) + 'px';
        box.style.right = 'auto';
        box.style.top = Math.round(btn.bottom + 6) + 'px';
      }
    }
  }
  box.querySelectorAll('[data-add]').forEach((b) => {
    b.onclick = () => { closeAddMenu(); items[Number(b.dataset.add)].run(); };
  });
  addMenuAnchor = anchorEl;
  addMenu = box;
  if (outsideClose) {
    addMenuDismiss = (e) => {
      if (!addMenu) return;
      if (addMenu.contains(e.target) || (addMenuAnchor && addMenuAnchor.contains(e.target))) return;
      closeAddMenu();
    };
    document.addEventListener('pointerdown', addMenuDismiss, true);
  }
  return box;
}



/** 技能的「＋」：手写一个还是从本地导入 */
export const skillAddItems = () => [
  { label: '新建技能', hint: '从空白 SKILL.md 开始写', icon: ICON_NOTE, run: newSkill },
  { label: '从本地导入', hint: '把本机已有的 SKILL.md 拷进库里', icon: ICON_IMPORT, run: openImportDialog },
];



/**
 * 「代码仓库」的「＋ 添加仓库」：一条路（2026-10-30 用户："这个界面改成参考图这种"）——
 * 弹窗里左边挑来源（GitHub / 本地代码托管），不再让用户在菜单里先选一次。
 *
 * 两条路**一直都在**（不像原来那样：没连 GitHub 时压根没有"从 GitHub 挑"）——
 * 没连就让它点下去，弹窗里会把"拉不到清单"的原因说出来，那比"这个入口不存在"清楚。
 */
export const gitAddRepoItems = (onDone) => [
  {
    label: '添加仓库…',
    hint: '从 GitHub 挑一个，或把本地代码托管进来',
    icon: ICON_CLOUD,
    run: () => openGitPickDialog(onDone),
  },
];



/* ------------------------------------------------------------ 视图切换 */

/**
 * 员工详情的**自动保存**：模块级一个引用，由 renderDetail 挂上。
 *
 * 为什么要有：保存从"点按钮"改成"改了就算"之后，最后那次输入还在防抖队列里，
 * 这时切视图 / 打开别的员工 / 关窗口，不先 flush 就丢了 —— 用户会以为"我明明改了"。
 */
export const detailSave = { flush: null };



export function showView(which) {
  if (which !== 'detail' && detailSave.flush) detailSave.flush(); // 离开详情前先落盘（自动保存的兜底）
  const on = (id, cond) => $(id)?.classList.toggle('shown', cond);
  $('chatView')?.classList.toggle('hidden', which !== 'chat');
  // 2026-10-22：全部改可选链 —— 某个 view 容器万一缺了（expertsView 就漏建过），
  // 只损失那一页，不该把整个 showView 炸掉连累所有页面白屏
  on('detailView', which === 'detail');
  on('settingsView', which === 'settings');
  on('inboxView', which === 'inbox');
  on('groupView', which === 'group');
  on('expertsView', which === 'experts');
  on('pluginView', which === 'plugin');
  on('flowView', which === 'flow');
  on('placeholderView', which === 'placeholder');
}
