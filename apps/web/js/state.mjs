/* state.mjs —— 状态。
 * 2026-10-22 由 app.js（15537 行单文件）拆出，原生 ESM、无打包器；逻辑逐字搬运。 */
import { openRoute, savePlace, toast } from './shell.mjs';
import { api } from './ui.mjs';
import { openSettings, openMe } from './settings.mjs';
import { closeAddMenu, renderList, showView } from './list-pane.mjs';
import { openWorkflows } from './workflows.mjs';
import { closeRunStream, setListTitle } from './flowpages.mjs';
import { openExperts, openPlugins } from './experts.mjs';
import { openInbox, paintInboxBadge } from './inbox.mjs';
import { $, S } from './core.mjs';



/* ------------------------------------------------------------------ 壳层标记 */

/*
 * 给网址打「已进工作台」标记（#bandi-app）—— 手机壳的返回键分流要用（MainActivity）。
 *
 * 为什么不用 Cookie 判：Cookie 只能说明"这台机登录过"——登录成功一次就一直在，
 * 停在登录页/配对页时也会被误判成"已登录在工作台"，返回键被吞（2026-11-05 用户实报）。
 * 标记由**网页自己**在认证通过后打上，壳层读 WebView 当前 URL 就能拿到"此刻"的状态。
 * 应用不用 hash 路由（全项目无 hashchange 监听），这个标记不跟任何东西打架。
 */
export function markAppUrl() {
  if (location.hash.includes('bandi-app')) return;
  try {
    history.replaceState(history.state, '', '#bandi-app');
  } catch { /* file:// 之类打不上就算了：壳层按"没标记"放行 */ }
}



/* ------------------------------------------------------------------ 状态 */

/** 老服务端没有 /api/state.replyMode 时，/api/prefs 只兜一次（别每次轮询都多打一条） */
let prefsTried = false;

/**
 * 拉一遍全量状态（/api/state + /api/skills）。
 *
 * 拉完直接把界面落到位：数据全部更新进 S 之后调一次 renderList()。
 */
export async function load(opts = {}) {
  const [s, sk] = await Promise.all([api('/api/state'), api('/api/skills')]);
  S.runtimes = s.runtimes;
  S.personas = s.personas;
  // 岗位与权限（2026-11-11 Phase 2）：岗位名与"能不能承接团队协作"都从这里来，
  // 权限口径在服务端 roles.mjs，前端只读。必须赶在 renderList 之前落进 S。
  S.roles = s.roles ?? [];
  S.permissions = s.permissions ?? {};
  // 回复模式（2026-12-11）：直播画法按它分流（班底进度胶囊 / 原生 $ 行 + 即时正文）。
  // 服务端 config.json 是唯一真源；设置页切完会就地改 S，下一轮立即可见。
  // /api/state 是主路；还没升级到的旧服务端没有这个字段，用 /api/prefs 兜一次（只兜一次）。
  if (s.replyMode === 'native' || s.replyMode === 'bandi') {
    S.replyMode = s.replyMode;
  } else if (!prefsTried) {
    prefsTried = true;
    try {
      const p = await api('/api/prefs');
      S.replyMode = p?.replyMode === 'native' ? 'native' : 'bandi';
    } catch { /* 拿不到就按班底画法，不影响聊天 */ }
  }
  /*
   * 状态字典（2026-11-12）：状态只有码，中文名只在服务端词表里存一份，随 /api/state 下发。
   * 必须在任何渲染之前落进 S —— 下面那些 render* 就是按 `statusText()` 查表的。
   */
  S.statusDict = s.statusDict ?? S.statusDict;
  S.conversations = s.conversations;
  S.repoRoot = s.repoRoot;
  S.me = s.me;
  // 本机安全形态（IAM §10.1.3，2026-10-31）：`localSecret === 'required'` = 服务器形态 ——
  // 前端据此**不渲染**破坏性本机按钮（数据导出/导入、协作加入/退出、算力加入），
  // 换成"请在本机终端执行 bandi …"的提示；`source` 是"当前浏览器是不是本机"。
  // 页面不猜：字段没有（旧服务）就当 not-required，行为与从前一致。
  S.localSecret = s.localSecret ?? 'not-required';
  S.bandiSource = s.source ?? 'loopback';
  // 真人名册（2026-11-21 独立操作平台）：服务端只下发**自己**一行 —— 看板派活"给自己
  // 派活"与署名自解析用；别人的名字只在署名处出现（服务端拼好：昵称优先，手机号打码）
  S.users = s.users ?? [];
  // 信箱未读数（2026-11-11）：左栏徽标；收件箱页面自己再拉一次列表
  S.noticesUnread = s.noticesUnread ?? 0;
  paintInboxBadge();
  S.skills = sk.skills;
  S.skillsRoot = sk.skillsRoot;
  S.hiddenConversations = s.hiddenConversations ?? [];
  S.teams = s.teams ?? [];
  // 已发布的流程（工作台「工作流」区 + 建任务「由流程执行」的下拉都要用）。
  // 拿不到就当没有，别让整个 load 挂掉
  try {
    S.flowPublished = (await api('/api/workflows')).published ?? [];
  } catch {
    S.flowPublished = [];
  }
  // 项目（工作台入口要显示个数）
  try {
    S.projects = (await api('/api/projects')).projects ?? [];
  } catch {
    S.projects = [];
  }
  /*
   * 我是谁（`/api/me`）。只问一次 —— `load()` 会被通讯录轮询、下拉刷新反复调，
   * 每拍都问一遍没有意义（身份在会话期间不变）。
   *
   * 2026-11-07 起登录即全权：菜单不再按角色收敛（那套体系已退场）。
   * 2026-11-20 起身份只剩一种"人"（operator 下线）：`isUser` 表示**有没有登录态**
   * —— `/api/me` 带 `via` 的（回环信任 / 本机钥匙代表机主）能干活，但没有"退出登录"
   * 这件事，所以不算登录态。
   */
  if (S.auth === undefined) {
    try {
      const me = await api('/api/me');
      S.auth = me ?? null;   // ⚠️ 不能叫 S.me —— 那个字段是「本机用户」(/api/state 的 me)，groups.mjs 在用
      if (me) markAppUrl();   // 认证通过：给壳层的返回键分流报"此刻在工作台"
      S.isUser = me?.kind === 'user' && !me?.via;
      S.isAdmin = true; // 登录即全权：能进到这儿就能看管理设置
    } catch {
      S.auth = null;
      S.isUser = false;
      S.isAdmin = true;
    }
  }
  renderList();
  // 详情页开着时，那枚忙/闲徽标也要跟着变（轮询只重画了列表，没重画详情）
  const open = S.persona ? S.personas.find((x) => x.id === S.persona.id) : null;
  const el = $('dBusy');
  if (open && el) {
    // 徽标要跟通讯录的绿点**同一个来源**（都看 /api/state 的 busy），
    // 否则会出现"绿点 + 详情写空闲"这种自相矛盾（用户实报）
    // 只有忙/闲两态（2026-11-21 用户）：后缀「流程…/对话里」已撤 —— 员工可同时被多处
    // 派活，挑一条显示必然是错的，标签只回答"能不能现在派活"。
    el.textContent = open.busy ? '工作中' : '空闲';
    el.classList.toggle('busy', !!open.busy);
  }
}



/**
 * 一级栏（rail）的**全部合法取值**，唯一一份。
 *
 * 消息 / 通讯录两个栏目 2026-12-10 下线后，nav 只剩这几个；workflows / experts 没有独立
 * 按钮（高亮落在「工作台」）。收敛成一张表的目的：**不认识的名字一律落项目页** ——
 * 以前逐个写 `if (nav === 'messages') …`，删了栏目就得回来补一条，漏一个就画出一页
 * rail 上根本没有按钮的界面（用户实报过两次）。
 */
export const NAVS = new Set(['inbox', 'tasks', 'projects', 'plugins', 'workflows', 'experts', 'schedules', 'settings', 'me']);



export function setNav(nav, opts = {}) {
  // 历史位置记录 / 旧深链 / 拼错的栏名：统一落项目页（见 NAVS 的说明）
  if (!NAVS.has(nav)) nav = 'projects';
  const prevNav = S.nav;
  S.nav = nav;
  // 一级栏只是兜底：具体页面的入口函数会在摆好后调 setRoute 覆盖成更具体的那个
  S.route = null;
  // 工作流的「已归档」是左栏的子视图：离开工作流、或正常进来都退回主清单。
  // 归档视图里删完模板要留在原地，走 openWorkflows(id, {keepView:true}) 把旗子带上。
  if (!opts.keepFlowArchiveView) S.flowArchivedView = false;
  // 左栏底部固定条是**跨列表**的（工作流的「已归档 N」挂这儿）：
  // 切栏先清空，谁的入口谁自己再写 —— 不然从工作流切去代码托管，那行「已归档」还赖在页底。
  const lf = $('listFoot');
  if (lf) lf.innerHTML = '';
  // 离开工作台那一栏 = 离开项目列表 / 项目看板 / 全局面板 —— 顺手清掉。
  // 不清的话它们会一直挂着：位置记里留着一个"在看板"（刷新时那条路会被优先捡起来），
  // 而从看板点会话卡会切到项目页（那时看板状态就该结束）。这些标志只对这两栏有意义。
  // 2026-12-05：项目升成一级栏（nav = 'projects'），这两个栏都得留着这些标志。
  if (nav !== 'plugins' && nav !== 'projects') {
    S.projectList = false;
    S.projectId = null;
    S.boardAll = false;
    // 也意味着离开了插件主从页（远程连接 / 代码托管）：把「上次给哪个插件画过」忘掉，
    // 下次进来重新清一次搜索词（见 renderPluginMaster / renderGitRepos），
    // 不然上个栏目的关键词会把左边的机器 / 仓库全滤没，看着像"全丢了"。
    S.pluginSearchFor = null;
    // 项目页那个框同理（S.projSearchFor 记「上次是谁在用 #search」）：
    // 不重置的话，下次进项目页会以为框是自己的、不去清旧关键词。
    S.projSearchFor = null;
  }
  // 工作流编排的入口搬到**工作台**里了（rail 上不再单列一项）。
  // 它仍是一级栏的一种状态（左栏归属、位置记忆都靠它），所以高亮落在「工作台」上 ——
  // 否则看着像"哪儿都没选中"。
  // 专家库同理（2026-12-10）：入口在工作台宫格的磁贴里，高亮跟着落在「工作台」。
  // 定时任务（2026-12-13）：手机升成底部 tab 后它有了自己的 nav，桌面 rail 仍没有按钮，
  // 高亮同样落在「工作台」（手机上由 tab 栏按 S.route 单独点「定时任务」）。
  const hl = nav === 'workflows' || nav === 'experts' || nav === 'schedules' ? 'plugins' : nav;
  document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.nav === hl));
  setListTitle(
    nav === 'inbox' ? '信箱'
    : nav === 'tasks' ? '任务'
    : nav === 'workflows' ? '流程编排'
    : nav === 'plugins' ? '工作台'
    : nav === 'projects' ? '项目'
    : nav === 'experts' ? '专家库'
    : nav === 'schedules' ? '定时任务'
    : nav === 'me' ? '我的'
    : '设置',
  );
  $('listAction').textContent = '＋';
  $('listAction').title = '新建项目群';
  // 消息/通讯录页已下线：右上角 ＋ 只在项目页露脸（其余整页左栏都收起）
  $('listAction').classList.toggle(
    'hidden',
    nav === 'settings' || nav === 'inbox' || nav === 'workflows' || nav === 'plugins' || nav === 'experts' || nav === 'schedules' || nav === 'me' || nav === 'tasks',
  );
  // 工作台：宫格首页左栏整个收掉；进插件后左栏让位给插件自己的列表（搜索框对插件没用）。
  // 专家库是整页卡片墙，搜索框同样没用 —— 一起收掉。我的页同理（整页，见 settings.mjs openMe）。
  // 信箱（2026-11-12）：通知多了翻着找费劲，搜索框放开 —— 过滤在 inbox.mjs 自己做。
  $('search').closest('.list-search')?.classList.toggle('hidden', nav === 'plugins' || nav === 'experts' || nav === 'schedules' || nav === 'me' || nav === 'tasks');
  // 换栏顺手清搜索（2026-10-29）：旧关键词是上一个栏的语境（在代码托管搜仓库名，
  // 切到项目不该还滤着）。只在**真的换了栏**时清 —— 同栏内点行重摆
  // （比如项目树里点开一段会话）不能把用户正打着字的搜索框清掉。
  if (prevNav !== nav && S.filter) {
    S.filter = '';
    const si = $('search');
    if (si) si.value = '';
  }
  closeAddMenu();
  // 工作台是整页宫格，二级列表栏在那儿没用 —— 整列收掉（见 CSS 的 body.no-list）。专家库、我的页同理。
  // 信箱（2026-11-11 用户："改成左侧列表，右边详情"）：左栏不再收掉，清单就住在二级列表里。
  // 任务（2026-12-04 升成一级栏）：任务页是满屏看板/列表，左栏同样没有东西可放，一起收掉。
  document.body.classList.toggle('no-list', nav === 'plugins' || nav === 'experts' || nav === 'schedules' || nav === 'me' || nav === 'tasks');
  /*
   * 占位文案按栏回落（2026-11-02）：各页在自己的 renderList 分支里改 placeholder
   * （搜流程 / 搜项目名 / 搜索设置 …），换栏时先归位默认值，否则从设置切回消息，
   * 框里还写着「搜索设置」。默认值必须在 renderList **之前**写 —— 页面自己的覆盖后到。
   */
  if (prevNav !== nav) {
    const si = $('search');
    if (si) si.placeholder = '搜索';
  }
  renderList();
  savePlace();   // 换了位置就记下来，刷新后能回来
  // 离开工作流页就把它那条实时流收掉：留着的话跑完会去重画左栏，
  // 而左栏此刻属于别人 —— 两个页面抢着画（踩过）
  if (nav !== 'workflows') closeRunStream();

  // 主区要跟着一级栏走，否则会出现「点了技能，右边还停在聊天」这种错位
  // skipOpen：调用方自己会打开具体内容（比如"发起流程后直接落到实例页"），
  // 这里就别再开一次默认页 —— 否则两边抢着渲染，谁后回来谁赢
  if (opts.skipOpen) return;
  if (nav === 'settings') openSettings(S.settingsSection);
  else if (nav === 'me') openMe();
  else if (nav === 'workflows') openWorkflows().catch((e) => toast(e.message, 'error'));
  else if (nav === 'plugins') openPlugins().catch((e) => toast(e.message, 'error'));
  else if (nav === 'experts') openExperts().catch((e) => toast(e.message, 'error'));
  // 项目（2026-12-05 升成一级栏）：页本身住在工作台那套整页里（#pluginView），
  // 走 openRoute 转一手（同「任务」）。openProjectsPage 里还会自己摆左栏标题/搜索框。
  else if (nav === 'projects') openRoute({ view: 'projects' }).catch((e) => toast(e.message, 'error'));
  // 任务（2026-12-04 升成一级栏）：页本身住在工作台那套整页里（#pluginView），
  // 所以走 openRoute 转一手 —— 「任务」这个栏没有自己的页面函数，就是 taskBoard 那条路由。
  // 别在这儿直接 import openTaskBoard：state ← projects 已经反向依赖（projects 要 setNav），
  // 再连一条就成环了；openRoute 本来就是"整站唯一的分发点"。
  else if (nav === 'tasks') openRoute({ view: 'taskBoard' }).catch((e) => toast(e.message, 'error'));
  // 定时任务（2026-12-13 升成手机底部 tab）：页面仍住在工作台那套整页里（#pluginView），
  // 跟「任务」一样走 openRoute 转一手；ROUTES.schedules 里把 nav 落成 schedules。
  else if (nav === 'schedules') openRoute({ view: 'schedules' }).catch((e) => toast(e.message, 'error'));
  else if (nav === 'inbox') openInbox();
  // 兜底（一级栏之外的老 nav 名）：主区回聊天视图
  else showView('chat');
}
