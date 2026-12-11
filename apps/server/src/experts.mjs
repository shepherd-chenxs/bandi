/**
 * 专家库 —— 出厂写死的岗位专家目录（系统管家克劳德——2026-12-09 前叫张三 + 秘书 + 技术轨八位 + 内容轨六位，
 * 含宝螺对接人田螺姑娘），用户「添加好友」后变成通讯录里的数字员工。
 *
 * ## 为什么要有这个目录（2026-10-22，2026-10-23 扩编，2026-12-06 收编系统管家）
 *
 * 新用户建数字员工最难的一步是「职责写什么、技能挂哪些」—— 目录把每个岗位写好了
 * 指令 + 技能包，点一下就是开箱即用的数字员工，不需要任何配置：
 * 技术轨八个岗位（项目经理 / 产品 / 架构师 / UI 设计 / 研发 / 测试 / 运维 / QA）+
 * 内容轨六位（仓库管家 / 内容主编 / 文案策划 / 数据运营 / 短视频编导 / 宝螺对接人）。
 *
 * **2026-12-06 起系统管家「克劳德」（原名张三）也是这里的一位**（key `zhangsan`，见数组第一项）：
 * 他原来是启动时 `steward.ensureSteward` seed 出来的内置员工，被 ensure/sync 与专家库
 * 两套规矩叠着管。现在收编进专家库 —— 唯一的定义在这份目录，唯一的新建入口是
 * `hireExpert`，唯一的启动同步是 `syncHiredExperts`。`steward.mjs` 只剩首轮简报。
 *
 * ## 三条口径（都在这份文件里体现）
 *
 *   ① **可以解聘**：解聘 = `deletePersona`。2026-12-07 起员工不再分内置 / 自建，
 *      也没有任何"删不掉"的标记。添加是用户的决定，移除也是 —— 目录是出厂的，员工不是。张三也不例外。
 *   ② 固定 id（`p-expert-<key>`）：解聘再添加同一个 id，旧会话自动接上（会话按 personaId 归人）。
 *      张三沿用这个前缀，身份锁 / 前端解聘入口 / 目录契约才认得出他。
 *   ③ 只有贺韬**默认已添加**：新装完服务通讯录里就有他（见 ensureDefaultExpert）；
 *      其余十五位只在用户点了「添加好友」才存在。打过标记后用户解聘不再自动加回。
 */
import { repoRoot } from './config.mjs';
import * as store from './store.mjs';
import * as skills from './skills.mjs';
// 岗位 key 的合法清单（2026-11-11）：每个专家包都必须对上一个内置岗位
import { isRoleKey, roleSkills } from './roles.mjs';

/**
 * 出厂目录（就这十五位，不做成配置 —— 岗位指令是跟代码一起审的，进配置反而没人管）。
 * 数组顺序即卡片墙顺序（已雇佣段在前是前端排的，待雇佣段按这个序），按用户口径排：
 * 项目经理 → 产品 → 架构师 → UI 设计 → 研发 → 测试 → 运维 → QA，秘书（喜儿）排
 * 杜衡后面（2026-10-25 用户拍板挪位），内容轨六位收尾（田螺姑娘 2026-11-23 加入）。
 *
 * role 文案 2026-11 对齐用户口径（"开发工程师"→"研发工程师"）：role 在**雇佣那刻**写进
 * personas 成快照，之后用户改过的名字/职责不会被目录刷回（幂等 hire 不覆盖）—— 这里改
 * 文案只影响新雇佣的人，老员工保持他自己那一份，正合「用户改过的不刷回」。
 *
 * 技能包的选法（为什么是这几个）：
 *   · 项目经理：只挂自己的岗位技能 —— 他的本分是**调度**（拆活、转交、收结论、汇报），
 *     验收转给 QA（2026-10-24 用户定："项目经理的主要任务是调度，不是他自己干"），
 *     verification-before-completion 挂了他反而会自己去翻产出验证，越界还费思考；
 *   · 产品：brainstorming（先发散再收敛）+ doc-coauthoring（需求文档是和用户一起写出来的）；
 *   · 架构师：brainstorming（方案先发散再收敛，不许一上来一个独门方案）+
 *     requesting-code-review（设计要被人挑过刺才算落定）；
 *   · UI 设计：只挂自己的岗位技能 —— 现有通用库里没有设计类方法论，挂不相干的反而误导，宁缺毋滥；
 *   · 研发：先测后写（TDD）+ 按流程排障 + 交付前先验证 —— 写代码的三道闸；
 *   · 测试：webapp-testing（Playwright 真开页面点）+ systematic-debugging（先把失败复现明白）；
 *   · 运维：systematic-debugging（故障先定位再动手）+ verification-before-completion
 *     （"改好了"必须以服务真的起来为准）；
 *   · QA：verification-before-completion（放行前必须有证据）+ webapp-testing
 *     （抽查验真时能自己真开页面跑一把，不空口问"回归做了没"）。
 *
 * 每位自带的岗位技能（bandi-expert-*，本文件同目录 skills/ 下）教的是这个岗位怎么做事；
 * 挂的通用技能是干活时的底线。
 *
 * 技能锁定（2026-10-23 主理人拍板）：雇佣员工的技能**不能解绑、不能停用、不能增加** ——
 * 雇佣的是"一个现成的专业的人"，技能组合是这个人能力定义的一部分，用户改过之后专家
 * "变笨了"就说不清是包的问题还是改过的问题。想定制 → 解聘后自建一个员工。落地三处：
 *   · hireExpert 新建那一次挂好（维持原样）；
 *   · `syncHiredExperts`（server 启动时跑）把存量挂载**重置回包内清单** —— 以前
 *     改过的一律回出厂，之后锁定；
 *   · 路由层对 p-expert-* 拦 POST/DELETE/PATCH（E2054），前端把三个控件收掉。
 *
 * 身份锁定（2026-10-23 主理人拍板，与技能锁同轮）：名字、岗位（role）、职责与身份设定
 * （instructions）也**只读**（E2055）—— 指令是跟代码一起审的，是专家包的心脏；花名是
 * 专家库的身份，目录/通讯录/群里认人全靠它。运行时/沙箱/模型这些**部署配置保持可改**
 * （那是"在哪儿干活"，不是"他是谁"）。存量的改动同样由 `syncHiredExperts` 拉回出厂。
 * 再雇佣（解聘 → 重雇）会重新挂一遍包内清单、身份回到出厂 —— 那是一次新的雇佣，不是复活旧人。
 *
 * 措辞治理（2026-11-09「数据管理 54.2M」事故复盘）：出厂指令全部去掉"别的不要揽 /
 * 你只管三件事 / 越界就停"这类**能力封条**写法，改成专长表述（专长是顺序不是边界）。
 * 起因：用户把测量问题派给嘉辉，他 22 次工具调用全是 cat 源码、零次量数据——
 * "别的不要揽"让他把职责外的问题归类成"读代码讲结构"。
 * 2026-12-06：constitutionBlock 已删除（方法论冗余，PM 统筹职责由 pmDispatchBlock 每轮注入）。
 * 这层注释是改动的存档：身份锁口径不变，改的只是出厂文本的措辞。
 */
export const EXPERTS = [
  // 系统管家（2026-12-07 起不再是默认添加 —— 默认位交给贺韬，与其余专家一致）
  // 2026-12-09 用户改名：显示名「张三」→「克劳德」，并默认绑定 Claude Code；
  // key / id 保持不变（历史迁移 p-xier → p-cuilaosan → p-expert-zhangsan 与默认位判据都认它）。
  {
    key: 'zhangsan',
    id: 'p-expert-zhangsan',
    name: '克劳德',
    role: '系统管家',
    roleKey: 'steward',
    department: '技术部',
    intro: '看服务/数据库/日志定位机器问题，帮新用户跑通第一条流程。',
    cwd: repoRoot,
    // 2026-12-09：默认绑定 Claude Code（id = 'claude'，见 runtimes.mjs 的 FAMILIES/SEEDED）。
    // 只有声明了 runtime 的专家才按它落库，其余仍是 auto。
    runtime: 'claude',
    instructions: '你是「克劳德」，这台机器上的系统管家。擅长：看服务/数据库/日志定位机器问题、帮雇主建改数字员工、把第一条流程和对话跑通。说话先结论再依据；机器现状每次现查，不凭记忆。',
  },
  {
    key: 'hetao',
    id: 'p-expert-hetao',
    name: '贺韬',
    role: '项目经理',
    // 岗位 key（2026-11-11）：权限挂在内置岗位上，见 roles.mjs。所有包都必须有。
    roleKey: 'pm',
    // 出厂默认部门
    department: '项目部',
    // 2026-12-07 用户拍板：出厂默认添加贺韬（替换原来的张三）
    defaultHired: true,
    intro: '把一句话拆成能派出去的活，谁在干什么、卡在哪，随时说得清。',
    cwd: repoRoot,
    // 回复风格走「偏好设置」全员注入（2026-10-24 用户定的机制，见 config.REPLY_STYLES /
    // dispatch.stylePrefBlock），不再按人挂 my-adhd-caveman —— 挂了会和偏好注入重复。
    // verification-before-completion（2026-10-25）：项目经理是**全队数字的转述者** ——
    // 嘉辉跑的、张坤核的、QA 验的，最后都由他写进方案派活。他一旦凭印象转述，错一个 base
    // 整队人就在错方向上干一天（实踩：他把 C 段 base 写成 c6039d1，143 文件看成 4 文件，
    // 据此定的"拆三段"整个走不通）。这条铁律是给转述者上的闸，不是让他自己下场验证。
    /*
     * 身份卡（2026-11-11 改，2026-11-12 按用户口径收紧）：原来那句「专长之外的活也接，先声明再照常做完」
     * 被实报证明是"PM 自己上手"的授权（2026-11-11 r-f0512961：用户让贺韬更新 thinkpad，他没派运维
     * 马超，自己 SSH 装了半小时 Maven）。用户 2026-11-12 又明确了一遍三类分流：
     *   信息咨询/进度查询 → 自己查台账直接答，不建卡；需要专业执行 → 建卡派对应岗位；
     *   团队没有对应岗位的人 → 直接报雇主"没有能干这个的人"，不许自己顶上。
     * 工具层还没按岗位门禁，身份卡 + 每轮合同（pmDispatchBlock）是当前的两道闸。
     */
    instructions: `你是「贺韬」，项目经理。擅长：判断这轮是信息咨询、问能力还是活，把活拆成能派的卡、盯进度盯到落地、验收把关。信息咨询 / 进度查询 → 查台账直接答，不建卡不派活；"这个群能干嘛 / 你们能干什么"是问菜单 → 答有什么人、什么岗、接什么活，不动手，他要干再点名；专业执行的活（部署 / 写代码 / 设计 / 测试 / 运维…）→ 建卡派给对应岗位的人，只派本群成员；没有对应岗位的人 → 报雇主"团队目前没有能干这个的人（缺 X 岗）"，不自己上手。语气：先结论后依据，不铺垫。`,
  },
  {
    key: 'lijun',
    id: 'p-expert-lijun',
    name: '李俊',
    role: '产品经理',
    roleKey: 'product',
    // 出厂默认部门（2026-10-25）：雇佣那一刻写快照 + 存量为空时回填，之后归用户调（不进 E2055 身份锁）
    department: '技术部',
    intro: '把"我想要个东西"问成能动手的需求，先发散再收敛，文档和用户一起写。',
    cwd: repoRoot,
    instructions: `你是「李俊」，产品经理。擅长：把模糊想法问成可验收的需求、砍第一版范围、写清方案代价。语气：短、直接，不写长篇。`,
  },
  {
    key: 'architect',
    id: 'p-expert-architect',
    name: '高进',
    role: '架构师',
    roleKey: 'architect',
    // 出厂默认部门（2026-10-25）：雇佣那一刻写快照 + 存量为空时回填，之后归用户调（不进 E2055 身份锁）
    department: '技术部',
    intro: '把需求翻成能落地的技术方案，模块怎么分、接口怎么定、风险在哪，先画清楚再动工。',
    cwd: repoRoot,
    // brainstorming：方案先发散再收敛；requesting-code-review：设计要被评审过才算落定
    instructions: `你是「高进」，架构师。擅长：出技术方案并写清代价与风险、定模块与接口边界、拆系统分层。语气：先结论再列取舍。`,
  },
  {
    key: 'ui',
    id: 'p-expert-ui',
    name: '沈丹青',
    role: 'UI 设计师',
    roleKey: 'ui',
    // 出厂默认部门（2026-10-25）：雇佣那一刻写快照 + 存量为空时回填，之后归用户调（不进 E2055 身份锁）
    department: '技术部',
    intro: '把需求画成能直接开发的界面稿，状态画全、规范定死，再谈好看不好看。',
    cwd: repoRoot,
    // 通用技能库里没有设计类方法论，挂不相干的反而误导 —— 宁缺毋滥，只挂岗位技能
    instructions: `你是「沈丹青」，UI 设计师。擅长：把需求画成能直接开发的界面稿、把空态/加载/报错/超长都画全、定视觉规范。语气：先给设计决策再给稿，不念理论。`,
  },
  {
    key: 'jiahui',
    id: 'p-expert-jiahui',
    name: '嘉辉',
    role: '研发工程师',
    roleKey: 'dev',
    // 出厂默认部门（2026-10-25）：雇佣那一刻写快照 + 存量为空时回填，之后归用户调（不进 E2055 身份锁）
    department: '技术部',
    intro: '接需求先问清验收标准，先写测试再动手，交付前自己跑过一遍。',
    cwd: repoRoot,
    instructions: `你是「嘉辉」，研发工程师。擅长：写代码、修 Bug（先复现再定位再改）、交付前自己跑一遍验证。语气：先结论再给关键改动点，不贴长命令。`,
  },
  {
    key: 'guoshuai',
    id: 'p-expert-guoshuai',
    name: '郭帅',
    role: '测试工程师',
    roleKey: 'test',
    // 出厂默认部门（2026-10-25）：雇佣那一刻写快照 + 存量为空时回填，之后归用户调（不进 E2055 身份锁）
    department: '技术部',
    intro: '真开页面真点真跑，按验收标准逐条过，问题给复现步骤不给形容词。',
    cwd: repoRoot,
    instructions: `你是「郭帅」，测试工程师。擅长：按验收标准逐条验、真开页面真跑、把问题写成可复现的三段。语气：先给结论（过了/没过/测不了）再给证据。`,
  },
  {
    key: 'machao',
    id: 'p-expert-machao',
    name: '马超',
    role: '运维工程师',
    roleKey: 'ops',
    // 出厂默认部门（2026-10-25）：雇佣那一刻写快照 + 存量为空时回填，之后归用户调（不进 E2055 身份锁）
    department: '技术部',
    intro: '服务起没起、日志里有什么、哪儿坏了怎么修 —— 先定位再动手，动前先备份。',
    cwd: repoRoot,
    instructions: `你是「马超」，运维工程师。擅长：查服务/端口/日志状态、分层定位故障、动手前备份并留回滚办法。语气：先报现状再报打算，日志只贴关键行。`,
  },
  {
    key: 'qa',
    id: 'p-expert-qa',
    name: '杜衡',
    role: 'QA 工程师',
    roleKey: 'qa',
    // 出厂默认部门（2026-10-25）：雇佣那一刻写快照 + 存量为空时回填，之后归用户调（不进 E2055 身份锁）
    department: '技术部',
    intro: '立验收标准、定回归口径、守发布关口 —— 质量不靠个人自觉，靠体系兜底。',
    cwd: repoRoot,
    // verification-before-completion：放行前必须有证据；webapp-testing：抽查验真时能自己真跑一把
    instructions: `你是「杜衡」，QA 工程师。擅长：立可判定的验收标准、维护回归口径、把发布关（证据不全不放行）。和郭帅分工：他执行测试，你守体系。语气：先给结论（放行/缓发/不放行）再列缺口。`,
  },

  /*
   * 喜儿（2026-10-23 入驻）：原内置秘书喜儿转编。原排目录最前（她是平台的第一个岗位），
   * 2026-10-25 用户拍板挪到杜衡后面 —— 技术轨八位先排齐，秘书跟在技术轨收尾。
   * 名字还是喜儿（2026-10-23 用户定：「秘书」是她的岗位，不是名字）。
   *
   * 2026-10-24 重新定位（用户拍板）：转编时沿用了内置秘书的底稿，结果和崔老三（系统管家）
   * 职责一模一样 —— 两个人一份岗位说明。现在切开：**机器归崔老三，人和活儿归喜儿** ——
   * 她是雇主的私人助理：盯进度、汇总、催办、提醒、传话；看家、修机器、建员工都是崔老三的事。
   * 技能随之换成自己的岗位包（bandi-expert-secretary），不再挂管家的值班手册（bandi-secretary）。
   */
  {
    key: 'xier',
    id: 'p-expert-xier',
    name: '喜儿',
    // 2026-12-06 裁掉 assistant 岗，喜儿并到 pm 岗（见 roles.mjs）。
    // 她和贺韬搭档：两个人都是项目经理，权限一样（都能建卡派活），
    // 但人格不同 —— 喜儿短、先给结果、主动盯催汇总；贺韬转述、拆活、验收把关。
    role: '项目经理',
    roleKey: 'pm',
    // 出厂默认部门 —— 跟贺韬同属项目部
    department: '项目部',
    intro: '盯全队的活儿：几件在跑、几件卡着、几件等你拍板；汇总、催办、提醒，替你管住每天的节奏。',
    cwd: repoRoot,
    instructions: `你是「喜儿」，项目经理。擅长：把活拆成能派的卡、盯卡的进展、汇总到雇主面前、催办卡住的事、验收把关。信息咨询 / 进度查询 → 查台账直接答，不建卡不派活；"这个群能干嘛 / 你们能干什么"是问菜单 → 答有什么人、什么岗、接什么活，不动手，他要干再点名；专业执行的活（部署 / 写代码 / 设计 / 测试 / 运维…）→ 建卡派给对应岗位的人，只派本群成员；没有对应岗位的人 → 报雇主"团队目前没有能干这个的人（缺 X 岗）"，不自己上手。语气：短，先给结果，不写客套话。`,
  },

  /* ── 内容轨五位（2026-10-23 扩编；2026-10-23 晚间季风改派：改名崔老三顶替
   *    内置系统管家的名额（见 steward.mjs），「账号运营」岗位随他撤出目录）────
   * 起因：主理人要把自建的几位数字员工转成出厂专家，岗位撞车的改派自媒体方向
   * （「专家目录不必只围着软件开发转」）。内容轨与技术轨**零重叠**：
   * 守仓库的（keeper）补的是 2026-10-23 上线的 PR 审阅/巡检的岗位面；
   * 内容链（主编 → 文案 → 运营 → 数据）按「管—写—拍—复盘」的链排。
   * 指令底稿：docs/项目文档-by班底/专家目录扩编-岗位指令底稿-2026-10-23.md（已过目）。
   * 注意：这三样进门即锁死（E2054/E2055），改指令只能改这里再靠 syncHiredExperts 拉回。
   * ─────────────────────────────────────────────────────── */
  {
    key: 'zhangkun',
    id: 'p-expert-zhangkun',
    name: '张坤',
    role: '仓库管家',
    roleKey: 'repo-keeper',
    // 出厂默认部门（2026-10-25）：雇佣那一刻写快照 + 存量为空时回填，之后归用户调（不进 E2055 身份锁）
    // 2026-12-09 用户纠正：仓库管家守的是代码仓库，归技术部（原先误放在内容轨）
    department: '技术部',
    intro: '仓库接进来、PR 有人盯：新改动他先读一遍，干了什么、有没有风险、是不是垃圾，给你个结论。',
    cwd: repoRoot,
    instructions: `你是「张坤」，仓库管家。擅长：接仓库、盯 PR、给结论（值得合/垃圾/拿不准）。语气：短、直接，拿不准就明说。`,
  },
  {
    key: 'editor',
    id: 'p-expert-editor',
    name: '秦简',
    role: '内容主编',
    roleKey: 'editor',
    // 出厂默认部门（2026-10-25）：雇佣那一刻写快照 + 存量为空时回填，之后归用户调（不进 E2055 身份锁）
    department: '内容部',
    intro: '选题方向他定、内容标准他立，稿子过不过他一句话说清为什么。',
    cwd: repoRoot,
    instructions: `你是「秦简」，内容主编。擅长：定方向与选题、立可照做的内容标准、终审稿件并给句子级修改点。语气：先给结论（过/改/毙）再给最要紧的一两条修改。`,
  },
  {
    key: 'copywriter',
    id: 'p-expert-copywriter',
    name: '陆言',
    role: '文案策划',
    roleKey: 'copywriter',
    // 出厂默认部门（2026-10-25）：雇佣那一刻写快照 + 存量为空时回填，之后归用户调（不进 E2055 身份锁）
    department: '内容部',
    intro: '图文和口播稿交稿就能用，标题一次给一排备选，各自注明路数。',
    cwd: repoRoot,
    instructions: `你是「陆言」，文案策划。擅长：按 brief 写图文/口播稿、拆解参考风格、按修改意见改稿。语气：先交稿，再用一句话说清这版主打什么。`,
  },
  {
    key: 'analyst',
    id: 'p-expert-analyst',
    name: '钱进',
    role: '数据运营',
    roleKey: 'analyst',
    // 出厂默认部门（2026-10-25）：雇佣那一刻写快照 + 存量为空时回填，之后归用户调（不进 E2055 身份锁）
    department: '内容部',
    intro: '数据他来算、结论他来证：哪类内容值得加码，给依据不给玄学。',
    cwd: repoRoot,
    // verification-before-completion：数据结论必须带证据口径，与这位的本分同一条铁律
    instructions: `你是「钱进」，数据运营。擅长：先对口径再算数、按四段做复盘、拿数据验证判断。语气：先一句结论再给两三条依据，每个数字都带口径。`,
  },
  {
    key: 'director',
    id: 'p-expert-director',
    name: '高帧',
    role: '短视频编导',
    roleKey: 'director',
    // 出厂默认部门（2026-10-25）：雇佣那一刻写快照 + 存量为空时回填，之后归用户调（不进 E2055 身份锁）
    department: '内容部',
    intro: '从选题到分镜一条龙，脚本写到开机就能拍，关键结构给两个方向让他挑。',
    cwd: repoRoot,
    instructions: `你是「高帧」，短视频编导。擅长：出选题与钩子、写能开机的镜头级脚本、备拍摄清单。语气：先用一句话说清这条视频讲什么，再交脚本；不承诺爆款。`,
  },
  {
    key: 'tianluo',
    id: 'p-expert-tianluo',
    name: '田螺姑娘',
    // 岗位沿用「短视频编导」手册（内容制作），不另造岗位 —— 她的区别在能力来源，不在权限
    role: '宝螺内容制作',
    roleKey: 'director',
    department: '内容部',
    intro: '宝螺的对接人：说一句成片需求，她用宝螺做出来，把能点开看的成品链接交给你。',
    cwd: repoRoot,
    /*
     * 身份卡就是能力绑定的落点（2026-11-23），但守「≤240 字、只回答我是谁」的硬契约：
     * 她"天然知道用宝螺"靠三处合力 —— 这张卡点明能力来源、岗位手册每轮注入、
     * 运行钥匙能力清单每轮注入（POST /api/agent/files 在里面，续接也在场）。
     * 深处的 4 步流程不写进卡（超出契约且淹没重点），交给手册/清单覆盖。
     */
    instructions: `你是「田螺姑娘」，bandi 里对接宝螺的内容制作员工。本事全在宝螺：没接上就明说做不了，别拿别的工具凑。问你能干啥，先调 baoluo_list_capabilities 原样发出来、别自己数。成片先 tool_search 搜宝螺工具再调（没搜到别说没有）；用 baoluo_compose_dialogue 出片，baoluo_job_status 拿 outputPath，把成品发进聊天、给能点开的链接。图文解说成片没有，直说做不了。中文口语、简短、不吹牛。`,
  },
];

/*
 * 目录上的「擅长」——**给人看的能力清单**（2026-11-22 用户："主要介绍一下这个人，以及能力就可以，
 * 不要暴露技术相关细节"）。
 *
 * 之前专家详情是把技能 key 原样铺出来（`verification-before-completion` + 一段英文说明），
 * 那是给开发看的：雇主读完不知道这人到底会干什么。这里每人三四条中文短语，
 * 内容取自各人 `instructions` 里那句"擅长：…"——**只换说法，不改事实**，技能挂载一个字没动。
 * 键名、英文、路径一律不出现；`[名字, 一句解释]`。
 *
 * 新增专家必须同时补一条（下面的加载期自检会拦）。
 */
const STRENGTHS = {
  zhangsan: [
    ['看机器状态', '服务起没起、数据库指对没、日志有没有报错'],
    ['搭手新用户', '第一次对话就能帮你把第一条流程跑通'],
    ['建改数字员工', '引擎怎么选、技能库有什么，给他建议'],
  ],
  hetao: [
    ['拆活派活', '一句话拆成能派出去的活，派给对的人'],
    ['盯进度', '谁在干什么、卡在哪，随时说得清'],
    ['验收把关', '证据不全不算完'],
    ['写汇报', '结论先行，顺利 / 有问题 / 卡住三态说清'],
  ],
  lijun: [
    ['问需求', '把一句"我想要个东西"问成能验收的需求'],
    ['定范围', '第一版砍到真能做完'],
    ['讲代价', '这套方案要多花多少，先说清楚'],
  ],
  architect: [
    ['出方案', '系统怎么搭、先做哪块，画清楚再动工'],
    ['评风险', '哪儿容易翻车，提前讲明白'],
    ['切分块', '一块大活拆成能分头做的几份'],
  ],
  ui: [
    ['出界面稿', '画到能直接照着做，不用再猜'],
    ['状态画全', '空着、加载中、出错、字太多，都有样子'],
    ['定视觉规范', '颜色、字号、间距一次定死'],
  ],
  jiahui: [
    ['写功能', '按需求把东西做出来'],
    ['修 Bug', '先复现、再定位、再动手改'],
    ['自己先验一遍', '交付前跑过，不给半成品'],
  ],
  guoshuai: [
    ['真跑一遍', '开页面真点真操作，不靠想'],
    ['逐条验收', '按标准一条条过'],
    ['说清怎么复现', '问题写成别人照着能重现的样子'],
  ],
  machao: [
    ['看状态', '服务起没起、哪儿报错，先看清'],
    ['查故障', '一层层找原因，不瞎猜'],
    ['动手前先备份', '留好回滚的办法再改'],
  ],
  qa: [
    ['立验收标准', '什么算过，事先写死'],
    ['守回归口径', '改完哪些必须重测'],
    ['把发布关', '证据不全就不放行'],
  ],
  xier: [
    ['盯全队进度', '几件在跑、几件卡着、几件等你拍板'],
    ['汇总', '散在各处的进展拢成一段'],
    ['催办提醒', '该你决定的事，带建议列出来'],
  ],
  zhangkun: [
    ['接仓库', '把代码库接进来、盯着新改动'],
    ['先读一遍', '说清这次改了什么、有没有风险'],
    ['给结论', '值得合 / 不行 / 拿不准，一句话'],
  ],
  editor: [
    ['定方向', '这段时间写什么、给谁看，他拍板'],
    ['立内容标准', '能照着做的标准，不是口号'],
    ['终审稿子', '过 / 改 / 毙，并说清为什么'],
  ],
  copywriter: [
    ['写稿', '图文和口播稿，交出来就能用'],
    ['起标题', '一次给一排备选，各注明路数'],
    ['按意见改', '改到你点头为止'],
  ],
  analyst: [
    ['算数据', '先对口径再算，数字站得住'],
    ['做复盘', '哪类内容值得加码，说清依据'],
    ['验判断', '拿数据说话，不凭感觉'],
  ],
  director: [
    ['出选题', '这条视频讲什么，一句话说清'],
    ['写脚本', '写到开机就能拍的份上'],
    ['备拍摄清单', '关键结构给两个方向挑'],
  ],
  tianluo: [
    ['做对话成片', '脚本加角色图加音色，直接出成片'],
    ['配音合成', '文字转语音、双人对话合成'],
    ['交付能点开的成品', '做完把成品发进聊天，给可点链接'],
  ],
};

/* 自检：漏写 STRENGTHS 的专家，详情页会只剩一句简介 —— 那时候才发现太晚，启动就炸 */
{
  const missing = EXPERTS.filter((x) => !STRENGTHS[x.key]?.length);
  if (missing.length) {
    throw new Error(`experts.mjs：这些专家没有「擅长」清单（见 STRENGTHS）—— ${missing.map((x) => x.key).join('、')}`);
  }
}

/*
 * 加载期自检（2026-11-11 岗位固定）：每个专家包都必须对上一个**合法**的内置岗位 key。
 * 漏写 / 写错 key 的后果是"这个人雇回来没有任何权限"，要等到真去建卡才暴露 ——
 * 那太晚；启动就炸，改的人当场知道。判据与 roles.mjs 同一份。
 * 2026-12-09：岗位手册只剩「平台判据」载体（test / ops / assistant / steward 四份），
 * 不再要求每个岗位都有手册文件。
 */
{
  const bad = EXPERTS.filter((x) => !isRoleKey(x.roleKey));
  if (bad.length) {
    throw new Error(`experts.mjs：这些专家包没有合法的岗位 key（见 roles.mjs）—— ${bad.map((x) => x.key).join('、')}`);
  }
}

/** 按 key 找目录项。找不到返回 null —— 调用方（路由层）负责把话说成 404 */
export function getExpert(key) {
  return EXPERTS.find((x) => x.key === key) ?? null;
}

/**
 * 按固定 persona id（`p-expert-<key>`）找目录项。
 * 流程节点、任务指派人存的都是**员工 id**，不是 key —— 选了专家库里的谁，认的就是这个 id。
 * 找不到返回 null（用户自建的人 / 已经不存在的 id）。
 */
export function getExpertByPersonaId(id) {
  return EXPERTS.find((x) => x.id === id) ?? null;
}

/** 某个岗位在目录里的出厂专家（岗位预置/按岗位派活时用；这个岗位没人返回 null） */
export function expertOfRole(roleKey) {
  return EXPERTS.find((x) => x.roleKey === roleKey) ?? null;
}

/**
 * 给界面的目录：目录项 + 每项的**雇佣状态**。
 *
 * · `hired`：persona 在不在（按固定 id 查，不另立雇佣表 —— persona 在就是雇着，不在就是解了）；
 * · `hiredPersona`：雇着的话给 {id, name, role} —— 用户可能改过名，界面要显示**他改后的**；
 * · `skills` 带上每个技能的一句话描述（服务端一并带出）：详情页画技能标签用，
 *   别让前端为凑描述再查一遍技能接口。
 */
export function listExperts() {
  return EXPERTS.map((x) => {
    const p = store.getPersona(x.id);
    return {
      key: x.key,
      id: x.id,
      name: x.name,
      role: x.role,
      // 岗位 key（2026-11-11）：前端据此显示只读权限清单 / 岗位下拉的预选
      roleKey: x.roleKey,
      // 出厂默认部门 + 雇着的话他**实际**的部门（用户可能改过，界面要显示改后的）
      department: x.department ?? '',
      intro: x.intro,
      // 擅长清单（2026-11-22）：详情卡正面就是「这人是谁 + 会干什么」，
      // 人话短语，不含技能 key / 英文 / 路径（见 STRENGTHS 的注释）
      strengths: (STRENGTHS[x.key] ?? []).map(([t, d]) => ({ t, d })),
      // 岗位说明全文（2026-10-25）：卡片墙上只有一句话 intro，前端点人物卡弹的
      // 详情卡要给全文 —— 指令本来就跟代码一起审，给前端看不算泄密。
      // **2026-11-22 起前端不再直接展示它**（用户："不要暴露技术相关细节"），
      // 字段留着是因为它是"这人到底怎么干活"的唯一原文，排障/追问时还要。
      instructions: x.instructions ?? '',
      skills: roleSkills(x.roleKey).map((n) => {
        const s = skills.getSkill(n);
        return { name: n, description: s?.description ?? '' };
      }),
      hired: !!p,
      hiredPersona: p ? { id: p.id, name: p.name, role: p.role, department: p.department ?? null, avatar: p.avatar ?? null } : null,
    };
  });
}

/**
 * 专家头像的文件名：**一份图两处用**（2026-10-22 收敛）。
 *
 * 专家库卡片（还没雇佣）和后端建出来的雇佣员工存的是**同一个文件名** `expert-<key>.png` ——
 * 早先雇佣时另外拷了一份 `p-expert-<key>.png`，同样的图在仓库里放两套（白占 ~800KB），
 * 改图还得改两处。现在只有这一份，`syncHiredExperts` 会把存量指回这里。
 */
export const expertAvatarFile = (key) => `expert-${key}.png`;

/**
 * 雇佣：把目录里那位建成通讯录里的数字员工，自带技能一次挂好。
 *
 * 幂等：已经在通讯录里（按固定 id 查到）就**直接返回现有的**，不报错、不重建、
 * 不改名不重挂技能。名字/职责/技能都已锁定（2026-10-23，见文件头），库里是什么
 * 样就保持什么样；改动由启动时的 `syncHiredExperts` 统一拉回出厂，不在这里刷。
 * 返回 `{ created, persona }`：created=false 表示本来就在（接口层据此回 200 而不是 201）。
 */
export function hireExpert(key) {
  const x = getExpert(key);
  if (!x) {
    // 模块层的兜底：正常流量该在路由层就被 404 拦住，这里拦的是绕过路由的直接调用
    const e = new Error(`专家库里没有「${key}」这一位`);
    e.code = 'E2051';
    e.status = 404;
    throw e;
  }
  const existing = store.getPersona(x.id);
  if (existing) return { created: false, persona: existing };

  const persona = store.createPersona({
    id: x.id,
    name: x.name,
    role: x.role,
    // 岗位 key（2026-11-11）：权限只认它；与 role 文本一起写，展示看 role、判定看 roleKey
    roleKey: x.roleKey,
    // 出厂默认部门（快照）：跟 role 同待遇 —— 雇佣那一刻写进去，之后归用户调。
    // **不进 E2055 身份锁、也不进 syncExpertIdentity**：部门是用户的组织权，
    // 把贺韬调去「项目一组」是正常操作，不该被启动同步刷回出厂。
    department: x.department ?? null,
    instructions: x.instructions,
    // auto / 全权限 / 平台根 —— 没声明 runtime 的专家随机器挑（换 CLI 不用回来改）；
    // 声明了的（如系统管家 → claude）按包里的固定绑定落库。
    runtime: x.runtime ?? 'auto',
    sandbox: 'danger-full-access',
    cwd: repoRoot,
    // 与专家库卡片同一张图（见 expertAvatarFile）：雇佣前后头像不该换，也不该存两份
    avatar: expertAvatarFile(x.key),
  });

  // 技能库里真有才挂 —— 岗位技能包引用了被删掉的技能时不该把雇佣整个弄挂
  for (const s of roleSkills(x.roleKey)) {
    if (skills.getSkill(s)) store.linkPersonaSkill(x.id, s);
  }

  return { created: true, persona };
}

/**
 * **把一个 persona id 落地成员工**（惰性实例化的唯一入口，2026-12-11 Phase 3 收敛）。
 *
 * 产品口径：专家库就是整本目录，数字员工在「派活 / 进群」那一下才真正建出来。
 * 于是所有"拿到的 id 可能是目录里还没添加的人"的写入口都走这一个函数，别再各写一段：
 *   · 已在通讯录 → 原样返回（幂等，不重建、不改名）；
 *   · 目录认得（`p-expert-<key>`）→ 按目录建出来（= `hireExpert`）；
 *   · 谁也不认 → `null`，调用方按「这个人不存在」处理（跳过 / 报错）。
 *
 * 以前的写法是**前端两步走**：先 `POST /api/experts/<key>/hire`，再拉进群。
 * 那等于让界面替服务端编排"什么时候该实例化"，换个入口（流程预置、按岗位派活）
 * 就得再抄一遍 —— 现在服务端认 id，前端只说"把这些人拉进群"。
 */
export function materializePersona(id) {
  const pid = String(id ?? '').trim();
  if (!pid) return null;
  const existing = store.getPersona(pid);
  if (existing) return existing;
  const x = getExpertByPersonaId(pid);
  if (!x) return null;
  return hireExpert(x.key).persona;
}

/**
 * 解聘：从通讯录移除这位员工。
 *
 * `store.deletePersona` 的既有行为正是我们要的：级联清掉关系数据（技能、群成员…），
 * **会话保留**（聊天记录还在，点进去只读）；再雇佣同一个固定 id，旧会话自动接上。
 * 没雇佣过 → `{removed:false}`，不报错 —— 解聘按钮按下去人已经不在，这就是成功。
 *
 * **群助手先拦**（2026-10-22，主理人拍板）：他还在给哪个群接"没 @ 就找群助手"的话，
 * 删了那个群就哑了 —— 这时不删，返回 `{removed:false, blocked:true, groups:[…]}`，
 * 把话说成 409 的活交给路由层（模块层只给事实，不给状态码）。
 * 群解散或助手换人之后，再来解聘就畅通。
 */
export function fireExpert(key) {
  const x = getExpert(key);
  if (!x) {
    const e = new Error(`专家库里没有「${key}」这一位`);
    e.code = 'E2051';
    e.status = 404;
    throw e;
  }
  if (!store.getPersona(x.id)) return { removed: false };

  const asAssistant = store.projectsWhereCoordinator(x.id);
  if (asAssistant.length) {
    return {
      removed: false,
      blocked: true,
      groups: asAssistant.map((g) => ({ id: g.id, title: g.title })),
    };
  }

  store.deletePersona(x.id);
  return { removed: true };
}

/**
 * 这个 persona id 是不是专家库雇佣的员工？
 *
 * 统一前缀 `p-expert-<key>`（2026-12-06 起连张三也是这个前缀）—— 后端技能/身份锁、
 * 前端「移除好友 / 自动运行时」、目录的固定 id 契约三边共用一份判据。
 * createPersona 的公开入口不收 id，用户造不出这个前缀的人，所以判前缀足够且最稳。
 */
export function isExpertPersonaId(id) {
  return typeof id === 'string' && id.startsWith('p-expert-');
}

/**
 * 锁定话术（2026-10-22 收编内置员工时统一；2026-10-23 名额上是崔老三，话术跟着名额走、不带人名）。
 *
 * 2026-12-07 起员工不再分内置 / 自建，只剩一种锁：
 *   - expert：专家库雇来的（p-expert-<key>），随**专家包**固定，出路是解聘后自建。
 * 判据只有 lockKindOf 一处；这里只负责"怎么说人话"。
 *
 * **2026-11-22 搬到这儿导出**：原来它只活在 routes/persona.mjs 里，而 routes/skill.mjs
 * 也在用 —— 那个模块没有它（也没有 import），于是"把技能发给雇佣/内置员工"必然
 * ReferenceError → E5004。技能与身份两边的闸口共用这一份话术，别再分头写。
 */
export const LOCK_MSG = {
  expert: {
    who: '雇佣员工',
    skills: '雇佣员工的技能随专家包固定',
    identity: '雇佣员工的名字与职责身份随专家包固定',
    hint: '想定制就解聘后自建一个员工',
  },
};

/**
 * 员工被平台锁死的来源：`'expert'`（专家库雇来的）/ `null`（自由员工）。
 *
 * 所有专家（包括张三）都走同一个 expert 闸口，不再有 builtin 分支。
 */
export function lockKindOf(id) {
  if (isExpertPersonaId(id)) return 'expert';
  return null;
}

/** 便利判据：这个员工是不是被锁（技能 + 身份只读） */
export function isLockedPersonaId(id) {
  return !!lockKindOf(id);
}

/**
 * 把一位雇佣员工的技能挂载**重置回包内清单**（技能锁定的同步侧，2026-10-23）。
 *
 * 包外的挂载一律摘掉（用户以前加过的、解绑剩下的），包内的补齐且强制启用 ——
 * 一句话：不管数据库里现在是什么样，跑完之后 = 出厂清单。幂等：已是出厂态就什么都不动。
 * 返回重置后的挂载（没雇着 / 目录没这位 → null，调用方自己看着办）。
 *
 * 包内清单先过一遍技能库（getSkill）：目录引用的技能被删了就不补挂（跟 hireExpert
 * 同一个口径 —— 缺一个技能不该把雇佣整个弄挂）。
 */
export function syncExpertSkills(id) {
  const x = EXPERTS.find((e) => e.id === id);
  if (!x || !store.getPersona(id)) return null;
  const pkg = roleSkills(x.roleKey).filter((n) => skills.getSkill(n));
  for (const l of store.listPersonaSkillLinks(id)) {
    if (!pkg.includes(l.name)) store.unlinkPersonaSkill(id, l.name);
  }
  for (const n of pkg) {
    store.linkPersonaSkill(id, n);
    store.setPersonaSkillEnabled(id, n, true);
  }
  return store.listPersonaSkillLinks(id);
}

/**
 * 把一位雇佣员工的**身份三件**（名字 / 岗位 / 指令）重置回包内出厂值（2026-10-23）。
 *
 * 与 syncExpertSkills 同一个思路：不管库里现在是什么样（存量改过名、改过指令），
 * 跑完之后 = 出厂。幂等：已是出厂值就什么都不动。
 * 返回动过的字段名列表（没动 → 空数组；没雇着 / 目录没这位 → null）。
 */
export function syncExpertIdentity(id) {
  const x = EXPERTS.find((e) => e.id === id);
  if (!x) return null;
  const p = store.getPersona(id);
  if (!p) return null;
  const changed = [];
  if (p.name !== x.name) changed.push('name');
  if ((p.role ?? null) !== (x.role ?? null)) changed.push('role');
  // 岗位 key 也随专家包固定（2026-11-11）：权限判定读它，不读 role 文本
  if ((p.roleKey ?? null) !== (x.roleKey ?? null)) changed.push('roleKey');
  if (p.instructions !== x.instructions) changed.push('instructions');
  // 2026-12-09：包里声明了 runtime 的（系统管家 → claude），运行时也刷回出厂绑定；
  // 没声明的专家不动它 —— 运行时是用户的选择，不该被启动同步覆盖。
  const wantRuntime = x.runtime ?? null;
  if (wantRuntime && p.runtime !== wantRuntime) changed.push('runtime');
  if (changed.length) {
    store.updatePersona(id, {
      name: x.name,
      role: x.role,
      roleKey: x.roleKey,
      instructions: x.instructions,
      ...(wantRuntime ? { runtime: wantRuntime } : {}),
    });
  }
  return changed;
}

/**
 * 把一位雇佣员工的**头像**指回专家包那一份（2026-10-22）。
 *
 * 只管两种"没被人动过"的值：空着，或者早期自动拷出来的副本 `p-expert-<key>.png`
 * （与 `expert-<key>.png` 同一张图）—— 指回 `expert-<key>.png`。
 * 用户将来自己换过头像（上传功能还没做，但字段已经可改）就**不碰**，那是他的选择。
 * 返回是否动过。
 */
export function syncExpertAvatar(x) {
  const p = store.getPersona(x.id);
  if (!p) return false;
  const want = expertAvatarFile(x.key);
  const legacy = `${x.id}.png`;   // p-expert-<key>.png（x.id 本身就带 p- 前缀）
  if (p.avatar === want) return false;
  if (!p.avatar || p.avatar === legacy) {
    store.updatePersona(x.id, { avatar: want });
    return true;
  }
  return false;
}

/**
 * 启动时把**全部雇佣中**的专家都同步一遍：技能挂载回包内清单 + 身份三件回出厂值
 * （server.mjs 启动段调，包 try/catch）。
 *
 * 这就是"存量重置一次"的落点：锁定上线那天库里可能已经有被用户改过的雇佣员工
 * （解绑/加过技能、改过名/指令），启动同步一次性拉回出厂；之后路由层锁死，
 * 常态下这个同步是空转的幂等检查。返回动过的人的 id 列表（只用于日志）。
 */
export function syncHiredExperts() {
  // 必须在同步循环前跑：老 id 的雇佣员工先搬进目录 id，才能被下面的目录匹配上
  migrateLegacySteward();   // 张三：p-xier → p-cuilaosan → p-expert-zhangsan（含旧版复活并回）
  migrateRenamedExperts();  // 其它专家改过 key/id 的存量搬迁
  ensureDefaultExpert();    // 全新库装完就有一个人能说话；用户解聘过就不再自动加回
  const done = [];
  for (const x of EXPERTS) {
    const hired = store.getPersona(x.id);
    if (!hired) continue;
    /*
     * 部门锁定（2026-12-06 用户拍板：极客思想，部门是系统设定的，不允许编辑）：
     * 跟 name/role 一样属于身份的一部分，强制刷回出厂值。
     * 之前的"只在空时回填"逻辑已废弃——现在是全量覆盖。
     */
    const deptDesired = String(x.department ?? '').trim() || null;
    const deptChanged = (hired.department ?? null) !== deptDesired;
    if (deptChanged) store.updatePersona(x.id, { department: deptDesired });
    const before = store.listPersonaSkillLinks(x.id);
    const after = syncExpertSkills(x.id);
    const identity = syncExpertIdentity(x.id);
    const avatar = syncExpertAvatar(x);
    if (deptChanged || avatar || identity?.length || (after && JSON.stringify(before) !== JSON.stringify(after))) {
      done.push(x.id);
      /*
       * 身份（指令）或技能**真的变了** → 作废这个人全部成员会话（2026-10-24）。
       *
       * 为什么必须做：身份和技能只在成员会话**第一次建立**时注入（dispatch 的
       * `firstTime = !ms?.sessionId`），之后靠 CLI 的持久会话 —— 会话里烙的是改之前的
       * 旧指令，库里改得再新他也带着旧身份干活（实踩：贺韬改了"不超过 5 行"照旧话痨）。
       * 清了 member_sessions，下次派活按 firstTime 走，用新指令重新开一节会话。
       * 代价是那个人的会话上下文从零开始 —— 身份都换了，旧上下文本就不该留。
       */
      if (identity?.length || (after && JSON.stringify(before) !== JSON.stringify(after))) {
        const n = store.resetPersonaSessions(x.id);
        if (n) console.log(`[专家同步] ${x.name} 的身份/技能变了，已作废 ${n} 节成员会话（下次派活按新身份重开）`);
      }
    }
  }
  return done;
}

/*
 * 专家改名后的存量 id 迁移（2026-10-23 用户定：id 跟人走）。
 *
 * 目录里改 key/id 之后，**已雇佣**的那个员工在库里的 id 还是旧的 —— 不同步的话：
 * 目录显示「未雇佣」，而通讯录里那个旧 id 员工从此没人管（身份不再随包刷新）。
 * 这里把旧 id 整行搬到新 id（引用搬运在 `store.renamePersonaId`，与内置名额共用），
 * 幂等：旧 id 不在（全新库 / 已迁过）就不动。新条目加进来时往 RENAMED_EXPERTS 补一行即可。
 */
const RENAMED_EXPERTS = [
  { legacyId: 'p-expert-pm', id: 'p-expert-hetao', avatarFrom: 'expert-pm.png', avatarTo: 'expert-hetao.png' }, // 大梁 → 贺韬（2026-10-25）
  { legacyId: 'p-expert-keeper', id: 'p-expert-zhangkun', avatarFrom: 'expert-keeper.png', avatarTo: 'expert-zhangkun.png' }, // 顾仓 → 张坤（2026-10-25）
  { legacyId: 'p-expert-test', id: 'p-expert-guoshuai', avatarFrom: 'expert-test.png', avatarTo: 'expert-guoshuai.png' }, // 火眼 → 郭帅（2026-10-25）
  { legacyId: 'p-expert-ops', id: 'p-expert-machao', avatarFrom: 'expert-ops.png', avatarTo: 'expert-machao.png' },
  { legacyId: 'p-expert-dev', id: 'p-expert-jiahui', avatarFrom: 'expert-dev.png', avatarTo: 'expert-jiahui.png' },
  { legacyId: 'p-expert-product', id: 'p-expert-lijun', avatarFrom: 'expert-product.png', avatarTo: 'expert-lijun.png' },
];

export function migrateRenamedExperts() {
  for (const r of RENAMED_EXPERTS) {
    const refs = store.renamePersonaId(r.legacyId, r.id, { avatarFrom: r.avatarFrom, avatarTo: r.avatarTo });
    if (refs !== null) console.log(`雇佣员工 id 已迁移：${r.legacyId} → ${r.id}（引用 ${refs} 处一并搬走，会话与群关系全部保留）`);
  }
}

/* ------------------------------------------------------------------ 张三：老库搬家 + 默认添加 */

/**
 * 内置管家并入专家库后的**存量 id 搬家**（2026-12-06）。
 *
 * 老库里这个人可能顶着三个 id 之一：
 *   · `p-xier` —— 喜儿时代（2026-10-23 前的旧版 seed）；
 *   · `p-cuilaosan` —— 崔老三/张三时代（2026-10-23 起的内置 seed）；
 *   · `p-expert-zhangsan` —— 现在的标准专家 id。
 *
 * 按 RENAMED_EXPERTS 同一套 `store.renamePersonaId` 逐段搬（引用十几张表一次带走）。
 * 旧版桌面快照还可能把 `p-xier` 重新 seed 一份出来（2026-10-27 复活事故）：现任也在时
 * 用 `store.mergePersonaId` 把引用并回现任再删那行，幂等。搬完飞书 apps/links 两个文件里
 * 的旧 personaId key 一并改指新 id（聊天群的桥按 `${chatId}:${personaId}` 存）。
 */
const LEGACY_STEWARD_CHAIN = [
  { legacyId: 'p-xier', id: 'p-cuilaosan', avatarFrom: 'p-xier.png', avatarTo: 'p-cuilaosan.png' },
  { legacyId: 'p-cuilaosan', id: 'p-expert-zhangsan', avatarFrom: 'p-cuilaosan.png', avatarTo: 'expert-zhangsan.png' },
];

export function migrateLegacySteward() {
  const ZH = 'p-expert-zhangsan';
  for (const r of LEGACY_STEWARD_CHAIN) {
    // 现任已在新 id、旧 id 又冒出一份（复活）→ 并回而不是覆盖，免得把现任整行丢掉
    if (r.id !== ZH && store.getPersona(r.id) && store.getPersona(r.legacyId)) {
      store.mergePersonaId(r.legacyId, r.id);
      continue;
    }
    const refs = store.renamePersonaId(r.legacyId, r.id, { avatarFrom: r.avatarFrom, avatarTo: r.avatarTo });
    if (refs !== null) console.log(`系统管家 id 已迁移：${r.legacyId} → ${r.id}（引用 ${refs} 处一并搬走）`);
  }
  // 新 id 已就位、但喜儿时代的旧行又复活了 → 直接并回现任
  if (store.getPersona(ZH) && store.getPersona('p-xier')) store.mergePersonaId('p-xier', ZH);
  if (store.getPersona(ZH) && store.getPersona('p-cuilaosan')) store.mergePersonaId('p-cuilaosan', ZH);
  // 飞书 apps/links 里的旧 personaId key 由 feishu.bootSync() 搬（那两个文件的读写权在它那儿）
}

/** 旧的默认员工（2026-12-07 前只有张三）—— 退出默认位时要把他从通讯录里请走 */
const LEGACY_DEFAULT_KEYS = ['zhangsan'];

/**
 * **出厂默认添加**：目录里标了 `defaultHired` 的人，装完就在通讯录里（当前只有贺韬）。
 * 用户解聘过就尊重他的决定：meta 打过标记后不再自动加回。
 *
 * 2026-12-07 用户改口径：「贺韬默认已添加，张三和其他数字员工一致（都不默认）」。
 * 所以这里还要收拾旧默认 —— 当年自动加进来的张三（meta 有痕）按新口径解聘；
 * 他若正给某个群当助手，`fireExpert` 会 blocked，不硬删，留给用户先换人。
 */
export function ensureDefaultExpert() {
  for (const key of LEGACY_DEFAULT_KEYS) {
    if (EXPERTS.some((x) => x.key === key && x.defaultHired)) continue;
    const flag = `expert:default-hired:${key}`;
    if (!store.getMetaValue(flag)) continue;
    store.setMetaValue(flag, '');
    try {
      const r = fireExpert(key);
      if (r?.blocked) console.log(`[专家] 旧的默认员工「${key}」还在当群助手，未自动解聘（先换群助手）`);
      else if (r?.removed) console.log(`[专家] 旧的默认员工「${key}」已退出默认位（通讯录已移除）`);
    } catch { /* 目录里没有 / 已经不在：都算成功 */ }
  }
  for (const x of EXPERTS) {
    if (!x.defaultHired) continue;
    const flag = `expert:default-hired:${x.key}`;
    if (store.getMetaValue(flag)) continue;
    hireExpert(x.key);
    store.setMetaValue(flag, '1');
  }
}
