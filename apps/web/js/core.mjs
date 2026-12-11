/* core.mjs —— prelude（$、S、esc 等全站基础件）。
 * 2026-10-22 由 app.js（15537 行单文件）拆出，原生 ESM、无打包器；逻辑逐字搬运。 */
/* 班底 · 前端。三级结构：图标栏 → 列表 → 内容 */
export const $ = (id) => document.getElementById(id);



/*
 * 本机接口前缀（/api/local）：本机状态、数据导入导出等。
 * 多机节点子系统已删除 —— 不再有「本机 = 算力节点」的身份与启动分岔；
 * 本机软件商店安装任务改挂 /api/install/tasks（原节点任务路径已删，响应形状不变）。
 */
export const LOCAL_BASE = '/api/local';



export const S = {
  /*
   * 一级栏（rail）取值只有这几个（见 state.mjs 的 NAVS 与 index.html 的 .nav-btn）：
   *   inbox | tasks | projects | plugins | workflows | experts | settings | me
   * workflows / experts 没有自己的 buttons，高亮落在「工作台」上。
   * 默认落项目页 —— 消息 / 通讯录两个栏目 2026-12-10 已下线。
   */
  nav: 'projects',
  /*
   * 状态字典（2026-11-12）：**状态只有码**，中文名是码的 label，由服务端 `/api/state`
   * 的 `statusDict` 下发（唯一一份在 `apps/server/src/store/status.mjs`）。
   * 前端**不许自己写一张中文状态表** —— 那正是这次要根除的"同一个状态两套写法"。
   * 渲染一律走 `statusText(code)`；拿不到字典时退回码本身（宁可难看，不可猜错）。
   */
  statusDict: null,
  /*
   * **整站只有一个"我在哪儿"**（2026-10-17 统一路由）。形状：{ view, ...params }。
   * 以前每加一个页面都要在 savePlace（逐字段）和 restorePlace（逐页 if/else）各登记一次，
   * 忘了就"刷新记不住位置"—— 项目页 / 任务看板 / 流程实例 / 任务卡，四次都是这个病。
   * 现在：存位置＝存这个对象；恢复＝openRoute(它)；新页面＝入口里一行 setRoute ＋ ROUTES 表一行。
   */
  route: null,
  filter: '',
  runtimes: [],
  personas: [],
  conversations: [],
  // 真人名册（/api/state 的 users；2026-11-21 独立操作平台起只含自己）：派活给自己、署名自解析
  users: [],
  skills: [],
  skill: null,
  skillsRoot: '',
  persona: null,
  conversation: null,
  es: null,
  running: false,
  drawerOpen: false,
  drawerThreadId: null,
  drawerThread: null,
  removeMode: false,
  membersExpanded: false,
  memberQuery: '',
  settingsSection: 'prefs',
  /* 「设置 › 扩展」页当前是哪一段（2026-12-02 P1：插件与连接器合成一页）：
     plugins | connectors。只存在内存里 —— 刷新后回到插件段，与"记住位置"同档即可。 */
  extSeg: 'plugins',
  // 岗位与权限（/api/state 下发；roles.mjs 是唯一事实源）
  roles: [],
  permissions: {},
  // 回复模式（2026-12-11，/api/state 下发）：bandi = 进度胶囊 + 收尾落正文；
  // native = 原生画法（工具 $ 行 + 正文即时追加，无胶囊/计时）。服务端 config.json 是真源。
  replyMode: 'bandi',
  pluginTab: 'installed',   // installed | catalog | personal
  connectors: [],
  catalog: [],
  catalogError: null,
  theme: 'system',          // light | dark | system
  rtScan: null,             // 「识别本机运行时」的扫描结果（null = 这轮还没扫过）
  taskPoll: null,           // 「有活在做就自己刷」的定时器（见 scheduleTaskPoll）
  groupThreadId: null,      // 正在看的「项目团队」页（从项目树进来）—— 存的是**项目 id**（团队 = 项目）
  groupThread: null,        // 团队视图（{id=projectId, title, assistantPersonaId=协调人, members}）
  /*
   * 被「不显示」收走的会话（2026-10-20 去掉会话归档后）。
   * `conversations` 是列表用的（不含隐藏的）；这一份**只给聊天记录抽屉**用 ——
   * 「不显示」= 不在消息列表占行，但聊天记录里必须还看得到。
   */
  hiddenConversations: [],
  /*
   * **项目团队列表**（2026-12-11）：群不再是独立实体 —— 团队就是项目（成员 + 协调人 + 团队会话）。
   * 项目树、任务卡的团队选择器、聊天头部都读这一份；零成员的队伍也在（没人不代表项目不存在）。
   */
  teams: [],
  /*
   * 专家库（2026-10-23 改版）：左侧一级栏「专家库」，整页分区卡片墙（GET /api/experts）。
   * null = 还没拉过 —— 第一次进专家库时补拉（openExperts 里触发），雇佣/解聘后整体重拉。
   * 目录是服务端常量，本端只缓存不推算：**雇没雇以 hired 字段为准**，别在本地比对 personas
   * （两份数据到达时间不同，比出中间态就闪错标记）。
   */
  experts: null,
  /*
   * 右侧抽屉只有一个 DOM（#drawer），两种内容共用，靠 drawerKind 分流（2026-10-20）：
   *   nil     = 没开
   *   'group' = 群成员设置（openGroupDrawer 写、paintDrawer 走原逻辑）
   *   'log'   = 聊天记录（openChatLogDrawer 写、paintDrawer 首行就转 paintChatLogDrawer）
   * 谁开谁置，closeDrawer 一律清空 —— 不清就会出现"下一次开群设置画出来是聊天记录"。
   */
  drawerKind: null,
  logPersonaId: null,       // 聊天记录抽屉看的是谁（渲染时从 S.conversations 现算，不缓存列表）
  logGroupId: null,         // 群聊天记录：抽屉看的是哪个群（一个群有多段会话，见 openChatLogDrawer）
  logGroupTitle: null,      // 群名（抽屉标题用；不与 rows 耦合，抽屉空着也知道自己在看哪个群）
  logLoading: false,        // 抽屉「正在拉…」瞬时标记，取完 / 关闭都置 false
  /*
   * 当前打开的这段会话**一条消息都没有**（「发消息」连点复用它，别堆空壳）。
   * openConversation 按服务端返回的 messages 写、send 首行清 —— 不落盘、不进路由：
   * 刷新后重新按库里算，结论一致。
   */
  convEmpty: false,
  plugins: [],              // 界面插件（plugins/<id>/manifest.json）
  plugin: null,             // 当前选中的插件 id
  pluginData: {},           // 插件面板按接口缓存的数据
  pluginForm: {},           // 插件表单的当前值 / 正在编辑哪一行
  pluginFormDlg: null,      // 弹窗里正在编辑的表单（{plugin, block, fid}）
  pluginRow: null,          // 主从布局里左栏选中的那一行（按 master.keyField 存）
  // 平台的「项目」页：列表 / 某个项目的任务看板。两个都要能刷新后回来
  //（不记的话刷新就掉回工作台 —— 用户 2026-10-14 实报）
  projectList: false,       // 在看项目列表
  // 项目树里点中的员工（{projectId, personaId}）：高亮看"点的是哪一行"，
  // 不跟着会话自己的 projectId 走（点班底李俊、开的是他没挂项目的直聊时也不串到默认项目）
  projEmpSel: null,
  projectId: null,          // 在看哪个项目的看板
  boardAll: false,          // 在看<b>全局任务看板</b>（所有项目的活，工作台那个入口）
  // 看板的筛选：项目看板与全局面板**共用一套**（它们本来就是同一张看板换个范围）。
  // 四个维度，空数组 = 那一维不设限：状态 / 负责人（员工 id）/ 项目（项目 id）/ 来源（manual|repo|flow|chat）。
  // 切页面、刷新重画都不丢 —— 它就存在这儿。
  kbFilter: { statuses: [], assignees: [], projects: [], sources: [] },
  kbHiddenCols: [],         // 「列设置」里整列藏掉的状态列（列 key）。跟筛选一样两块看板共用一套
  /*
   * 「只看我的 / 全量」（2026-11-11 用户定）：默认只看**我派的卡**（我建的/派的 + 指定我执行的）。
   * 验收人 = 派活人：我派的卡我验收；贺韬派的卡（含子卡）归他验收，默认不进我的视图。
   */
  // 信箱（2026-11-11）：未读数给左栏徽标；列表页里选「全部 / 未读」
  noticesUnread: 0,
  inboxFilter: 'all',
  kbMine: true,
  kbPane: '',               // 筛选弹层停在哪一维（二级）；空串 = 一级（维度清单）。只在这一次开合里有效
  kbSearch: '',             // 二级里的搜索词（只有负责人/项目有搜索框）；换维、返回、重开都清掉
  /*
   * 列表视图的**查询条件**（2026-12-04 用户："在列表上加查询条件"）。
   * 与看板筛选 `kbFilter` 是两套，别合并：那边是四维多选、管"这块板摆哪些卡"；
   * 这里是四个单值、管"这几十行里看哪几行"（关键词 / 状态 / 项目 / 执行人）。
   * 共用一个对象会互相污染 —— 看板勾了三个人，切到列表莫名只剩三行。
   */
  tlQuery: { q: '', status: '', project: '', who: '' },
  kbLast: null,             // 最后一次画出来的看板数据 + 重画回调（筛选变了原地重画用）
  flowTemplates: [],        // 工作流模板（这个模块只管模板，不管跑起来的实例）
  designerId: null,         // 流程设计器：正在编辑哪个模板
  designerOpen: null,       // 设计器开着的话记模板 id（重开页面能回这儿）
  designerDraft: [],        // 设计器里的节点草稿（改一处存一处，切走也不丢）
  designerRestored: false,  // 这次打开时是否恢复了本地草稿（界面上要提示）
  designerDraftAt: null,    // 草稿是什么时候存的（提示里说"3 分钟前"）
  dzPanelCollapsed: false,  // 属性面板收起来了（记在本地，下次进来还是收着的）
  designerPublished: false, // 这个模板发布没有（按钮上显示"发布"还是"已发布"）
  designerRunCount: 0,      // 这个模板跑过多少次（详情接口给的；页头那颗「历史记录 N」2026-12-05 已撤）
  designerName: '',
  // 流程运行态：工作台可点的已发布流程 / 单子 / 当前回复的是哪条
  flowPublished: [],
  flowMode: 'design',   // 工作流视图的两个模式：design = 编排模板，run = 看发起记录
  /*
   * 实例总览（2026-12-04）：`flowGlobal` 为真时左栏是**跨模板、跨项目**的全部实例，
   * 副行先写项目名；`flowProjectId` 非空表示只这一项（从项目主页「查看全部」进来）。
   * 它只影响**左栏怎么画**，详情页还是那一个 `paintRun`。
   */
  flowGlobal: false,
  flowProjectId: null,
  flowTemplate: null,   // run 模式看的是哪个模板的发起记录
  flowRuns: [],
  flowRunId: null,
  flowRun: null,
  flowStarting: null,
  /*
   * 定时任务页的**查询条件**（2026-12-04 建，2026-12-05 换形状）：
   * `{ q, status, project, result }` —— 关键词 / 启停 / 归属项目 / 上次结果。
   * 原来只有一对项目筛选（`schedProjectId/Name` + 页头那枚「只看：X ×」胶囊），
   * 2026-12-05 并进查询条的项目下拉：两个筛子同时存在就会各筛各的，清了一个另一个还在偷偷过滤。
   * 由 openSchedules 初始化（从项目主页进来时把项目灌进 project 那一格），不进位置记忆。
   */
  schQuery: null,
};

/**
 * 状态码 → 显示名。**全前端唯一一处翻译**（字典来自服务端 statusDict）。
 * kind：task（默认）/ run / workflow / node —— 四套词表各有各的码。
 * 认不出就返回码本身：界面难看一点，也好过在 JS 里再写一张中文表。
 */
export const statusText = (code, kind = 'task') => S.statusDict?.[kind]?.[code] ?? String(code ?? '');
