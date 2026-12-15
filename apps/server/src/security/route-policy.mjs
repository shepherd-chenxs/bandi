/*
 * security/route-policy.mjs —— **全站路由登记清单（默认拒绝）**。
 *
 * 一条铁律：**没登记的 `/api/*` 路径一律 404 `E4090`** —— guard 在认证之前先查这张表，
 * "服务里有但清单上没有"的接口从根上不存在。新加路由必须先来这里登记，smoke 的
 * 覆盖率扫描（扫 routes/*.mjs 的 `/api/` 字面量）会逼着两端同步。
 *
 * 字段口径：
 *   · `m`      —— 方法（文档用途 + 将来收紧；运行时登记检查只看路径，方法级
 *                 拒绝仍由 decide()/handler 负责 —— 分两步收，一次全收必翻车）；
 *   · `auth`   —— `public`（guard 在认证前放行）/ `session`（要身份，按 kind 判）/
 *                 `local`（本机接口，handler 里走 authorizeLocal）；
 *   · `run`    —— **运行钥匙**（数字员工进程，`X-Bandi-Run-Token`）可达：建卡通道 +
 *                 只读台账。没标的一律 403 `E4034`。2026-11-08 全员群实报 401 后补：
 *                 真机监听 0.0.0.0 时认证层不认这把钥匙，建卡与台账整条断掉；
 *                 现在开哪几扇门全凭这个标记（见 policy.mjs 的 run 分支）。
 *
 * 2026-11-07：`perm` / `member` 字段与角色体系一起退场 —— 登录用户全权，
 * 分级只剩 `run`（一轮活）自己的边界；`operator` 2026-11-20 下线（本机钥匙 →
 * 机主本人，不再是第三种身份）。手机设备那条（`device` 标）随配对
 * 体系同日退场：手机现在也是登录进来的 user。多机节点的全部条目
 * （nodes.* / run.events / run.finish）2026-11-09 随子系统整体删除；
 * 本机软件商店安装任务通道改挂 `/api/install/tasks`（原 /api/nodes/local/tasks）。
 */

/* ------------------------------------------------------------------ 助记 */

const seg = (s) => s.replace(/\//g, '\\/'); // 写正则时少打反斜杠
const id1 = '([^/]+)'; // 一段动态 id

/** 动态段模式速写：p('/api/conversations', id1) → /^\/api\/conversations\/([^/]+)$/ */
const p = (...parts) => new RegExp(`^${parts.map(seg).join('\\/')}$`);

/*
 * `call` 字段（2026-11-19）：这条路由**从外面怎么调**的人话写法，只给 `run: true` 的条目写。
 *
 * 为什么要有它：`path` 是正则（p() 拼的），模型看不了；以前"运行钥匙能干什么"是在
 * dispatch / runs 里**手写一遍**，于是出现了"prompt 说可以调 GET /api/tasks、模型却不知道
 * 基址在哪、连试 6 次命令"这种结构性问题（实报 r-3e67b107，45.6 秒）。
 * 现在只有这一份：能调什么 = run:true 的条目，怎么调 = 同一行的 call；
 * 注入文案由 capabilities.mjs 从这里生成，写不出不存在的接口。
 */
/* ------------------------------------------------------------------ 清单 */

export const ROUTES = [
  /* ---------------------------------------------------- public（认证前放行） */
  { id: 'hello', m: ['GET'], path: p('/api/hello'), auth: 'public', note: '加入向导探测；披露字段与 UDP 应答同源，故意无秘密（§5.4）' },
  /*
   * **健康探测口**（2026-11-08）：桌面壳的 watch_service 每 1~2 秒探一次
   * 「端口上有个班底在回话」。它在 server.mjs 里**排在认证之前**返回，所以这条登记
   * 不改变任何行为 —— 登记的意义是把"故意免鉴权"写在清单上，而不是靠"它跑得早、
   * 没人查得到"（覆盖率扫描 B 段正是拿这张表判每个 /api 字面量）。
   * 响应只有 `{ ok, platform, authRequired }`：platform 这个字段 401 响应体里本来就带，
   * authRequired 与"任何 /api 有没有凭据都试得出来"同信息量 —— 零新增暴露
   * （2026-11-10 晚加，给桌面壳决定要不要走 /shell/enter，免得每次开壳都裸打 /api/state 吃 401）。
   */
  { id: 'ping', m: ['GET', 'HEAD'], path: p('/api/ping'), auth: 'public', note: '健康探测；认证之前返回，只回 {ok, platform, authRequired}' },
  /*
   * 版本指纹（2026-11-09 从 session 改 public）：只回前端文件指纹，零敏感 ——
   * 旧页面（会话失效后）每 60 秒轮询一次，原先每次 401 都进审计，刷成噪音；
   * 改成跟 /api/ping / /api/hello 一样的免鉴权探活口径（guard 里放行）。
   */
  { id: 'web.version', m: ['GET'], path: p('/api/web-version'), auth: 'public', note: '60 秒版本指纹轮询，零敏感；免鉴权（避免旧页面轮询刷 401 审计）' },
  { id: 'logout', m: ['POST'], path: p('/api/logout'), auth: 'public', note: '登出自检（有票才有的撤）' },

  /* ------------------------------------------------------------ 本机接口 */
  // auth:'local' = handler 里 authorizeLocal() 说了算（§8.5 矩阵 / 姊妹文档）；
  // 这里登记只为「存在性」—— 漏登记会被默认拒绝 404。
  { id: 'local.status', m: ['GET'], path: p('/api/local/status'), auth: 'local' },
  // 外部件现状（2026-11-04）：插件页「软件」商店条目 —— 只读
  { id: 'local.externals', m: ['GET'], path: p('/api/local/externals'), auth: 'local' },
  // 最新版本（2026-12-01）：卡片上的「更新」按钮要不要出现 —— 只读，不碰本机文件
  { id: 'local.externals.updates', m: ['GET'], path: p('/api/local/externals/updates'), auth: 'local' },
  // 国内镜像开关（2026-12-01）：装/更新时优先镜像 —— 只写一条下载偏好
  { id: 'local.externals.mirror', m: ['PUT'], path: p('/api/local/externals/mirror'), auth: 'local' },
  // 可托管外部件的开关与起停（2026-11-29，词元驿站第一例）——
  // id 走 body 不走路径：local-policy 的 rowFor 是精确路径匹配，带参路径登记不进去
  { id: 'local.externals.enabled', m: ['PUT'], path: p('/api/local/externals/enabled'), auth: 'local' },
  { id: 'local.externals.start', m: ['POST'], path: p('/api/local/externals/start'), auth: 'local' },
  { id: 'local.externals.stop', m: ['POST'], path: p('/api/local/externals/stop'), auth: 'local' },
  { id: 'local.externals.sso', m: ['GET'], path: p('/api/local/externals/sso/open'), auth: 'local', note: '外部件单点登录（词元驿站）：302 + Set-Cookie 种管理会话，再跳它的控制台' },
  { id: 'local.externals.ssoLink', m: ['POST'], path: p('/api/local/externals/sso/link'), auth: 'local', note: '把 SSO 入口包成 /shell/enter 进门链（系统浏览器没有班底会话票）' },
  // 移除（2026-12-03）：删程序目录、留数据目录；id 同样走 body
  { id: 'local.externals.remove', m: ['POST', 'DELETE'], path: p('/api/local/externals/remove'), auth: 'local' },
  // 导入本地包（2026-11-29）：body 是 zip 原始字节，id 走 query —— 所以登记路径不带参数
  { id: 'local.externals.import', m: ['POST'], path: p('/api/local/externals/import'), auth: 'local' },
  { id: 'local.backups', m: ['GET'], path: p('/api/local/backups'), auth: 'local' },
  { id: 'local.export', m: ['POST'], path: p('/api/local/export'), auth: 'local' },
  { id: 'local.import', m: ['POST'], path: p('/api/local/import'), auth: 'local' },
  { id: 'local.probe', m: ['POST'], path: p('/api/local/probe'), auth: 'local' },
  { id: 'local.hosts.add', m: ['POST'], path: p('/api/local/hosts/add'), auth: 'local' },
  { id: 'local.hosts.remove', m: ['POST'], path: p('/api/local/hosts/remove'), auth: 'local' },
  { id: 'local.hosts.test', m: ['POST'], path: p('/api/local/hosts/test'), auth: 'local' },

  /* ------------------------------------------------- 登录用户与手机设备共用 */
  { id: 'state.read', m: ['GET'], path: p('/api/state'), auth: 'session', run: true, call: 'GET /api/state', note: '运行钥匙可读（台账全量：花名册人 id / 谁在忙 / 会话；PM 先读这条，别找 /api/personas）' },
  { id: 'me.read', m: ['GET'], path: p('/api/me'), auth: 'session', note: '「我是谁」—— 登录完第一件事' },
  // 改中枢密码（2026-11-10）：本机不存密码，真验证在中枢（/v1/auth/password）。
  // 这里登记的是"存在"；handler 里要求有真实账号（运行钥匙过不来）。
  { id: 'me.password', m: ['POST'], path: p('/api/me/password'), auth: 'session', note: '「我的 › 修改密码」：转发中枢，本机不存密码' },
  { id: 'skills.list', m: ['GET'], path: p('/api/skills'), auth: 'session' },
  // 信箱（2026-11-11）：列表 / 未读数 / 标记已读 —— 都是登录用户自己的界面状态
  { id: 'notices.list', m: ['GET'], path: p('/api/notices'), auth: 'session' },
  { id: 'notices.unread', m: ['GET'], path: p('/api/notices/unread'), auth: 'session' },
  { id: 'notices.read', m: ['POST'], path: p('/api/notices/read'), auth: 'session' },
  // 删除通知（2026-11-12）：单条 / 批量（ids 数组）/ 清空（all）—— 与 read 同一类"自己箱子的维护动作"
  { id: 'notices.delete', m: ['POST'], path: p('/api/notices/delete'), auth: 'session' },
  // 岗位清单（2026-11-11）：岗位系统内置、权限挂在岗位上 —— 只读下发，界面画岗位下拉与权限矩阵
  { id: 'roles.list', m: ['GET'], path: p('/api/roles'), auth: 'session' },
  // 2026-12-06 员工权限页：能力清单 + 按人过滤 + 运行钥匙 API 路径查询
  { id: 'permissions.list', m: ['GET'], path: p('/api/permissions'), auth: 'session' },
  { id: 'permissions.byPersona', m: ['GET'], path: p('/api/permissions/by-persona/:id'), auth: 'session' },
  { id: 'routes.runtime', m: ['GET'], path: p('/api/routes/runtime'), auth: 'session', run: true,
    call: 'GET /api/routes/runtime',
    note: '运行钥匙可读：查自己能调的接口路径（?k=关键词过滤；路径不确定时先查这里，别猜）' },
  { id: 'workflows.list', m: ['GET'], path: p('/api/workflows'), auth: 'session' },
  { id: 'projects.list', m: ['GET'], path: p('/api/projects'), auth: 'session', run: true, call: 'GET /api/projects', note: '运行钥匙可读（PM brief：拿项目 id / 目录；秘书台账）' },
  { id: 'tasks.list', m: ['GET'], path: p('/api/tasks'), auth: 'session', run: true, call: 'GET /api/tasks', note: '运行钥匙可读（秘书台账：全部任务卡）' },
  { id: 'prefs.read', m: ['GET'], path: p('/api/prefs'), auth: 'session', note: '平台偏好读（国内镜像 / 回复模式）：设备也放行（手机设置页要画）' },
  // 2026-11-04 补登（用户实报 E4090）：当时设置 › 偏好还有「言简意赅」开关，PUT 漏登
  // 会一点就 404 E4090。2026-12-05 回复风格撤掉（全员固定言简意赅）；2026-12-11 加了
  // 「回复模式」实验开关。路径语义不变：改**这台机器**的偏好，登录用户可改、设备不给。
  { id: 'prefs.write', m: ['PUT'], path: p('/api/prefs'), auth: 'session' },
  { id: 'events.sse', m: ['GET'], path: p('/api/events'), auth: 'session', note: '全局 SSE；panel 禁（只许单运行流）' },
  { id: 'runtimes.list', m: ['GET'], path: p('/api/runtimes'), auth: 'session', run: true, call: 'GET /api/runtimes', note: '分机模式页要机器名/版本；运行钥匙可读（值班手册：CLI 配没配好）' },
  { id: 'local.status.forUser', m: ['GET'], path: p('/api/local/status'), auth: 'session', note: '与 local.status 同路径：登记处放行，handler 的 authorizeLocal 照旧把员外身份拦下（E4091）' },
  { id: 'run.stream', m: ['GET'], path: p('/api/runs', id1, 'stream'), auth: 'session', note: '单运行事件流（SSE）' },
  // 证据索引（2026-11-09 检修 P2）：聊天里「证据」按钮点它 —— 只回工具/错误/时长摘要，
  // 完整事件仍走 stream 回放。只读、不新增任何写面。
  { id: 'run.evidence', m: ['GET'], path: p('/api/runs', id1, 'evidence'), auth: 'session', note: '运行证据摘要（工具/错误/时长）；细节走 stream' },
  // 耗时摘要（2026-11-19）：模型往返次数 / 首次出话时刻 / 之后空转多久 —— 排障用，只读
  { id: 'run.summary', m: ['GET'], path: p('/api/runs', id1, 'summary'), auth: 'session', note: '耗时摘要（轮次 / 工具数 / 空转时长）' },
  { id: 'conv.detail', m: ['GET'], path: p('/api/conversations', id1), auth: 'session' },
  // 上下文占用环（2026-11-12）：只读摘要（单轮上下文 / 预算阈值 / 轮换预览），无写面。
  // 与 conv.detail 同档 —— 输入区那颗环跟会话详情一起可见。
  { id: 'conv.context', m: ['GET'], path: p('/api/conversations', id1, 'context'), auth: 'session' },
  { id: 'conv.send', m: ['POST'], path: p('/api/conversations', id1, 'messages'), auth: 'session' },
  { id: 'card.detail', m: ['GET'], path: p('/api/projects/tasks', id1), auth: 'session' },
  { id: 'card.patch', m: ['PATCH'], path: p('/api/projects/tasks', id1), auth: 'session', run: true, call: 'PATCH /api/projects/tasks/{id}', note: '手机审批只放 {status, note}（字段级闸在 project.mjs）；2026-11-09 起运行钥匙可改**自己建的/自己当群助手的**卡（让 PM 能退待办/重跑/取消，不把活留成空话）' },
  { id: 'card.comments', m: ['GET', 'POST'], path: p('/api/projects/tasks', id1, 'comments'), auth: 'session' },
  { id: 'card.files', m: ['GET', 'POST'], path: p('/api/projects/tasks', id1, 'files'), auth: 'session' },
  { id: 'card.pr', m: ['GET', 'POST'], path: p('/api/projects/tasks', id1, 'pr(?:/refresh|/create|/merge)?'), auth: 'session', run: true, call: 'POST /api/projects/tasks/{id}/pr', note: '2026-11-21 起执行人可用运行钥匙**关联 / 刷新 / 建 PR**（干完活把 PR 挂到卡上，卡才有证据）；**合并 /merge 仍是人的动作**，不接受运行钥匙（仓库管家的合并权落在 pr-merge 审阅流程，见 routes/git.mjs 与 pr-review.mjs）' },
  { id: 'board', m: ['GET'], path: p('/api/projects', id1, 'tasks'), auth: 'session' },
  { id: 'card.create', m: ['POST'], path: p('/api/projects', id1, 'tasks'), auth: 'session',
    note: '手机建卡（2026-11-03 实机放开）："人不在电脑前想起一件事要派下去"是手机端核心场景，绑人后建卡署名走 actorUser=归属人。只开**建**——删卡/改归属留在桌面；PATCH 的 {status, note} 字段级闸仍在 project.mjs' },
  { id: 'persona.detail', m: ['GET'], path: p('/api/personas', id1), auth: 'session' },
  { id: 'persona.tasks', m: ['GET'], path: p('/api/personas', id1, 'tasks'), auth: 'session', run: true, call: 'GET /api/personas/{id}/tasks', note: '运行钥匙可读（秘书台账：单个人手上的活）' },
  { id: 'project.team', m: ['GET'], path: p('/api/projects', id1, 'team'), auth: 'session' },
  { id: 'run.abort', m: ['POST'], path: p('/api/runs', id1, 'abort'), auth: 'session', note: '能派不能停 = 会话永远「正在输入」' },

  /* --------------------------------------- 需要权限（role_permissions 可扩） */
  { id: 'conv.create', m: ['POST'], path: p('/api/conversations'), auth: 'session',
    note: '手机「发消息」的第一步（2026-11-03 实机：E4033）。通讯录点人进详情 → 详情点「发消息」→ 与这个人**还没聊过**时没有可复用的会话，必须先建一段（openDirectChat 的 ③ 分支）。原来没开 device，于是「先聊过的能发、没聊过的报 E4033」—— 看着像"发消息按钮坏了"。只开建：改名/删会话/不显示仍是桌面的事' },
  { id: 'conv.update', m: ['PUT'], path: p('/api/conversations', id1), auth: 'session' },
  { id: 'conv.delete', m: ['DELETE'], path: p('/api/conversations', id1), auth: 'session' },
  { id: 'conv.hide', m: ['POST'], path: p('/api/conversations', id1, 'hide'), auth: 'session' },
  { id: 'conv.files', m: ['POST'], path: p('/api/conversations', id1, 'files'), auth: 'session' },
  { id: 'files.get', m: ['GET'], path: p('/api/files', id1, id1), auth: 'session' },
  { id: 'persona.create', m: ['POST'], path: p('/api/personas'), auth: 'session' },
  { id: 'persona.update', m: ['PUT', 'PATCH'], path: p('/api/personas', id1), auth: 'session', note: '手机执行配置卡（2026-11-05）：设备只许改 runtime/model/maxParallel 三项，身份字段以库中现值原样回填 —— 字段级闸在 persona.mjs' },
  { id: 'persona.delete', m: ['DELETE'], path: p('/api/personas', id1), auth: 'session' },
  { id: 'persona.open', m: ['POST'], path: p('/api/personas', id1, 'open'), auth: 'session' },
  { id: 'persona.runtimeSkills', m: ['GET', 'PUT'], path: p('/api/personas', id1, 'runtime-skills'), auth: 'session' },
  { id: 'persona.skills', m: ['GET', 'POST'], path: p('/api/personas', id1, 'skills'), auth: 'session' },
  { id: 'persona.skill.one', m: ['PUT', 'DELETE'], path: p('/api/personas', id1, 'skills', id1), auth: 'session' },
  /*
   * 经验簿（2026-11-22，缺口①）：跨会话记住的"口径"与"踩过的坑"。
   *   · 读：运行钥匙也能读（自己那份账，派活时平台已经替你注入了，跑起来想核对时用得上）；
   *   · 写：**不给运行钥匙** —— 员工能在对话里自己记一条口径，是刻意留的路（听到雇主定规矩时
   *     落盘），走的是他自己那条 CLI 的登录；但"运行中途改自己的经验簿"没有必要，
   *     而且会让"谁记的"变模糊（source 只有 audit / manual 两种）。要开，先想清楚这一点。
   */
  { id: 'persona.notes', m: ['GET', 'POST', 'DELETE'], path: p('/api/personas', id1, 'notes'), auth: 'session', run: true, call: 'GET /api/personas/{id}/notes', note: '运行钥匙只读：这个人记住了哪些口径与坑；?all=1 才清空' },
  { id: 'persona.note.one', m: ['DELETE'], path: p('/api/personas', id1, 'notes', id1), auth: 'session' },
  /* 长期记忆的事实层（2026-11-23）：只读 + 删。**没有 POST** —— 事实只从跑通的那一轮里抽，
     人写的东西走上面 notes（口径）；两条路混在一起"谁记的"就分不清了。 */
  { id: 'persona.facts', m: ['GET', 'DELETE'], path: p('/api/personas', id1, 'facts'), auth: 'session', run: true, call: 'GET /api/personas/{id}/facts', note: '运行钥匙只读：平台从跑通轮次里抽出的验证命令/常改文件；?all=1 才清空' },
  { id: 'persona.fact.one', m: ['DELETE'], path: p('/api/personas', id1, 'facts', id1), auth: 'session' },
  { id: 'persona.feishu', m: ['GET', 'PUT', 'POST'], path: p('/api/personas', id1, 'feishu(?:/test|/start|/stop)?'), auth: 'session' },
  { id: 'project.create', m: ['POST'], path: p('/api/projects'), auth: 'session' },
  /*
   * 项目团队（2026-12-11）：原 `/api/groups/*` 并入项目 —— 群不再是独立实体，
   * 路径参数就是项目 id。手机的三个既有场景（进团队聊天 / 事后拉人 / 建完选人）原样保留。
   */
  { id: 'project.sessions', m: ['POST'], path: p('/api/projects', id1, 'sessions'), auth: 'session',
    note: '手机进团队聊天要用（2026-11-05）：一个团队"一次任务一段"，没有可复用的空会话时前端会落一段新的；不开就 E4033' },
  { id: 'project.members', m: ['POST'], path: p('/api/projects', id1, 'members'), auth: 'session',
    note: '手机建完项目选人拉进来要用（2026-11-05 实机 E4033）；踢人（project.member.one）仍留桌面' },
  { id: 'project.member.one', m: ['DELETE'], path: p('/api/projects', id1, 'members', id1), auth: 'session' },
  // 项目主页聚合（2026-12-04）：任务统计 + 最近 5 张卡 + 流程实例 + 群 + 定时任务，一次请求画完。
  // 只读；`/tasks` 那口一个字节没动，看板仍在吃它。
  { id: 'project.overview', m: ['GET'], path: p('/api/projects', id1, 'overview'), auth: 'session',
    note: '项目主页：把"这个项目有几摊活在跑"一次给全（统计口径与看板同源）' },
  { id: 'project.update', m: ['PATCH', 'PUT'], path: p('/api/projects', id1), auth: 'session' },
  { id: 'project.delete', m: ['DELETE'], path: p('/api/projects', id1), auth: 'session' },
  { id: 'project.tasks', m: ['POST'], path: p('/api/projects', id1, 'tasks'), auth: 'session' },
  { id: 'project.repoCards', m: ['GET', 'POST'], path: p('/api/projects', id1, 'repo-cards'), auth: 'session' },
  { id: 'card.delete', m: ['DELETE'], path: p('/api/projects/tasks', id1), auth: 'session' },
  { id: 'workflow.create', m: ['POST'], path: p('/api/workflows'), auth: 'session' },
  { id: 'wf.tpl.list', m: ['GET'], path: p('/api/workflows/templates'), auth: 'session',
    note: '只读清单（名字 + 发布态）：手机建定时任务时「交给流程」要选一条，读不到就成了"一条都没有"的假空态' },
  { id: 'wf.tpl.create', m: ['POST'], path: p('/api/workflows/templates'), auth: 'session' },
  { id: 'wf.tpl.one', m: ['GET', 'PUT', 'POST', 'DELETE'], path: p('/api/workflows/templates', id1), auth: 'session' },
  { id: 'wf.tpl.archive', m: ['POST'], path: p('/api/workflows/templates', id1, 'archive'), auth: 'session' },
  { id: 'wf.tpl.publish', m: ['POST'], path: p('/api/workflows/templates', id1, 'publish'), auth: 'session' },
  { id: 'wf.tpl.runs', m: ['GET'], path: p('/api/workflows/templates', id1, 'runs'), auth: 'session' },
  { id: 'wf.run.create', m: ['POST'], path: p('/api/workflows/runs'), auth: 'session' },
  // 实例总览（2026-12-04）：跨模板、跨项目的一列。可按 projectId / status 筛。
  // 项目主页的「流程实例 › 查看全部」和流程页的「全部实例」入口共用这一口。
  { id: 'wf.run.list', m: ['GET'], path: p('/api/workflows/runs'), auth: 'session',
    note: '实例总览（?projectId=&status=&limit=）；不带参数 = 原来那 100 条同口径' },
  { id: 'wf.run.one', m: ['GET', 'DELETE'], path: p('/api/workflows/runs', id1), auth: 'session' },
  { id: 'wf.run.act', m: ['POST'], path: p('/api/workflows/runs', id1, '(?:start|decide|retry|assign|status|abort)'), auth: 'session' },
  { id: 'wf.run.stepCard', m: ['POST'], path: p('/api/workflows/runs', id1, 'tasks', id1, 'card'), auth: 'session' },
  { id: 'schedule.list', m: ['GET'], path: p('/api/schedules'), auth: 'session' },
  { id: 'schedule.create', m: ['POST'], path: p('/api/schedules'), auth: 'session' },
  { id: 'schedule.one', m: ['PATCH', 'DELETE'], path: p('/api/schedules', id1), auth: 'session' },
  { id: 'schedule.run', m: ['POST'], path: p('/api/schedules', id1, 'run'), auth: 'session' },
  { id: 'skill.create', m: ['POST'], path: p('/api/skills'), auth: 'session' },
  { id: 'skill.discover', m: ['POST'], path: p('/api/skills/discover'), auth: 'session', note: 'body 里 root 是任意本机路径 —— 供应链投毒面，panel 收' },
  { id: 'skill.import', m: ['POST'], path: p('/api/skills/import'), auth: 'session', note: '同上' },
  { id: 'skill.one', m: ['GET', 'PUT', 'PATCH', 'DELETE'], path: p('/api/skills', id1), auth: 'session' },
  { id: 'skill.personas', m: ['POST'], path: p('/api/skills', id1, 'personas'), auth: 'session' },
  { id: 'connector.list', m: ['GET'], path: p('/api/connectors'), auth: 'session' },
  { id: 'connector.catalog', m: ['GET'], path: p('/api/connectors/catalog'), auth: 'session' },
  { id: 'connector.create', m: ['POST'], path: p('/api/connectors'), auth: 'session' },
  { id: 'connector.one', m: ['PUT', 'PATCH', 'DELETE'], path: p('/api/connectors', id1), auth: 'session' },
  { id: 'connector.probe', m: ['POST'], path: p('/api/connectors', id1, 'probe'), auth: 'session' },
  // 打开它的本机桌面窗口（2026-12-03，宝螺第一例）：连接器详情那颗「打开面板」
  { id: 'connector.open', m: ['POST'], path: p('/api/connectors', id1, 'open'), auth: 'session' },
  { id: 'git.status', m: ['GET'], path: p('/api/git/status'), auth: 'session' },
  { id: 'git.whoami', m: ['GET'], path: p('/api/git/whoami'), auth: 'session' },
  { id: 'git.available', m: ['GET'], path: p('/api/git/available'), auth: 'session' },
  { id: 'git.repos.list', m: ['GET'], path: p('/api/git/repos'), auth: 'session' },
  { id: 'git.repos.create', m: ['POST'], path: p('/api/git/repos'), auth: 'session' },
  { id: 'git.repos.dir', m: ['GET'], path: p('/api/git/repos-dir'), auth: 'session' },
  { id: 'git.token', m: ['POST', 'DELETE'], path: p('/api/git/token'), auth: 'session', note: '连接器凭据' },
  { id: 'git.prs.refresh', m: ['POST'], path: p('/api/git/prs/refresh'), auth: 'session' },
  { id: 'git.repo.one', m: ['GET', 'DELETE'], path: p('/api/git/repos', id1), auth: 'session' },
  { id: 'git.repo.settings', m: ['POST'], path: p('/api/git/repos', id1, 'settings'), auth: 'session' },
  { id: 'git.repo.relocate', m: ['POST'], path: p('/api/git/repos', id1, 'relocate'), auth: 'session', note: '本地目录改名/挪位置后重新指一下（身份不变，E1115）' },
  { id: 'git.repo.patrol', m: ['POST'], path: p('/api/git/repos', id1, 'patrol'), auth: 'session' },
  { id: 'git.repo.patrolRun', m: ['POST'], path: p('/api/git/repos', id1, 'patrol', 'run'), auth: 'session' },
  { id: 'git.repo.changes', m: ['GET'], path: p('/api/git/repos', id1, 'changes'), auth: 'session' },
  { id: 'git.repo.log', m: ['GET'], path: p('/api/git/repos', id1, 'log'), auth: 'session' },
  { id: 'git.repo.diff', m: ['GET'], path: p('/api/git/repos', id1, 'diff'), auth: 'session' },
  { id: 'git.repo.discard', m: ['POST'], path: p('/api/git/repos', id1, 'discard'), auth: 'session' },
  { id: 'git.repo.branches', m: ['GET'], path: p('/api/git/repos', id1, 'branches'), auth: 'session' },
  { id: 'git.repo.checkout', m: ['POST'], path: p('/api/git/repos', id1, 'checkout'), auth: 'session' },
  { id: 'git.repo.branch', m: ['POST'], path: p('/api/git/repos', id1, 'branch'), auth: 'session' },
  { id: 'git.repo.branchDelete', m: ['POST'], path: p('/api/git/repos', id1, 'branch-delete'), auth: 'session' },
  { id: 'git.repo.branchDiff', m: ['GET'], path: p('/api/git/repos', id1, 'branch-diff'), auth: 'session' },
  { id: 'git.repo.branchDiffFile', m: ['GET'], path: p('/api/git/repos', id1, 'branch-diff', 'file'), auth: 'session' },
  { id: 'git.repo.commit', m: ['POST'], path: p('/api/git/repos', id1, 'commit'), auth: 'session' },
  { id: 'git.repo.suggestCommit', m: ['POST'], path: p('/api/git/repos', id1, 'suggest-commit'), auth: 'session' },
  { id: 'git.repo.suggestPr', m: ['POST'], path: p('/api/git/repos', id1, 'suggest-pr'), auth: 'session' },
  { id: 'git.repo.push', m: ['POST'], path: p('/api/git/repos', id1, 'push'), auth: 'session' },
  { id: 'git.repo.tag', m: ['POST'], path: p('/api/git/repos', id1, 'tags'), auth: 'session', note: '打标签并推送（E1116）；流程里的 git-tag 动作节点也走它' },
  { id: 'git.repo.fetch', m: ['POST'], path: p('/api/git/repos', id1, 'fetch'), auth: 'session' },
  { id: 'git.repo.sync', m: ['POST'], path: p('/api/git/repos', id1, 'sync'), auth: 'session' },
  { id: 'git.repo.back', m: ['POST'], path: p('/api/git/repos', id1, 'back'), auth: 'session' },
  { id: 'git.repo.prs', m: ['GET', 'POST'], path: p('/api/git/repos', id1, 'prs'), auth: 'session' },
  { id: 'git.repo.pr.one', m: ['POST', 'DELETE'], path: p('/api/git/repos', id1, 'prs', '(\\d+)'), auth: 'session' },
  { id: 'git.repo.pr.checks', m: ['GET', 'POST'], path: p('/api/git/repos', id1, 'prs', '(\\d+)', 'checks(?:/rerun)?'), auth: 'session' },
  { id: 'git.repo.pr.fix', m: ['POST'], path: p('/api/git/repos', id1, 'prs', '(\\d+)', 'fix'), auth: 'session' },
  { id: 'git.repo.pr.merge', m: ['POST'], path: p('/api/git/repos', id1, 'prs', '(\\d+)', 'merge'), auth: 'session' },
  { id: 'ssh.list', m: ['GET'], path: p('/api/ssh/servers'), auth: 'session' },
  { id: 'ssh.create', m: ['POST'], path: p('/api/ssh/servers'), auth: 'session', note: '含私钥路径' },
  { id: 'ssh.one', m: ['DELETE', 'PUT'], path: p('/api/ssh/servers', id1), auth: 'session' },
  { id: 'ssh.key', m: ['GET', 'POST'], path: p('/api/ssh/servers', id1, 'key'), auth: 'session', note: 'GET=读公钥/引导步骤（详情页），POST=生成密钥对' },
  { id: 'ssh.test', m: ['POST'], path: p('/api/ssh/servers', id1, 'test'), auth: 'session' },
  { id: 'ssh.hostkey', m: ['POST'], path: p('/api/ssh/servers', id1, 'hostkey'), auth: 'session', note: '清本机主机指纹并重测（弹窗「更新指纹并重试」按钮）；这是"我确认服务器换过身份"的操作' },
  { id: 'workspace.file', m: ['GET', 'POST'], path: p('/api/workspace/file'), auth: 'session' },
  { id: 'open.path', m: ['POST'], path: p('/api/open'), auth: 'session' },
  /*
   * 诊断（2026-12-02 P2）：「关于」页的「复制诊断信息」「打开日志目录」。
   * 读的只回版本 / 系统 / 路径 / 日志清单（**不含任何凭据**，见 routes/diagnostics.mjs 头注释）；
   * open 只是在**本机**拉起一次文件管理器，handler 里另判绑定地址与目录存在性。
   */
  { id: 'diagnostics.info', m: ['GET'], path: p('/api/diagnostics'), auth: 'session' },
  { id: 'diagnostics.open', m: ['POST'], path: p('/api/diagnostics/open'), auth: 'session' },
  { id: 'fs.dirs', m: ['GET'], path: p('/api/fs/dirs'), auth: 'session', note: '任意目录列举 = 摸操作员整块磁盘' },
  { id: 'plugins.list', m: ['GET'], path: p('/api/plugins'), auth: 'session' },
  { id: 'plugin.action', m: ['POST'], path: p('/api/plugins', id1, '(?:install|enable|disable)'), auth: 'session', note: '插件装卸 = 在总机上落代码' },
  { id: 'plugin.delete', m: ['DELETE'], path: p('/api/plugins', id1), auth: 'session' },
  /*
   * 班底自身的检查更新 / 一键升级（2026-12-01）：标题栏那颗「有新版本」按钮的
   * 三条接口。读的两条只回版本号与下载进度；apply 是**在本机落安装包并跑安装器**，
   * 跟本机软件商店安装任务同一档（session = 登录用户全权）。
   */
  { id: 'update.check', m: ['GET'], path: p('/api/update/check'), auth: 'session', note: '查 GitHub Releases 最新版；只读，不碰本机文件' },
  { id: 'update.status', m: ['GET'], path: p('/api/update/status'), auth: 'session', note: '升级进度（下载 %/校验/安装）' },
  { id: 'update.apply', m: ['POST'], path: p('/api/update/apply'), auth: 'session', note: '下载并静默安装新版（安装器会关闭并重启班底）' },
  /*
   * 本机软件商店安装任务（原 nodes.dispatch / nodes.task.one 改名保留，2026-11-09）：
   * 多机节点子系统删除后，nodeId 恒为 'local'，路径从 /api/nodes/local/tasks 改为
   * /api/install/tasks，响应形状不变。auth 照搬原条目（session）。
   */
  { id: 'localTasks.dispatch', m: ['POST'], path: p('/api/install/tasks'), auth: 'session', note: '本机软件商店安装任务（一键装/常驻/打开面板）' },
  { id: 'localTasks.list', m: ['GET'], path: p('/api/install/tasks'), auth: 'session', note: '本机安装任务列表（新的在前）' },
  { id: 'localTasks.one', m: ['GET'], path: p('/api/install/tasks', id1), auth: 'session', note: '本机安装任务详情（装装进度轮询）' },
  { id: 'localTasks.cancel', m: ['DELETE'], path: p('/api/install/tasks', id1), auth: 'session', note: '取消本机安装任务（2026-12-03：装到一半想停）' },
  { id: 'devices.list', m: ['GET'], path: p('/api/devices'), auth: 'session' },
  { id: 'devices.create', m: ['POST'], path: p('/api/devices'), auth: 'session' },
  { id: 'devices.one', m: ['GET', 'DELETE'], path: p('/api/devices', id1), auth: 'session' },
  { id: 'devices.rename', m: ['POST'], path: p('/api/devices', id1, 'rename'), auth: 'session' },
  { id: 'devices.runtimes', m: ['POST'], path: p('/api/devices', id1, 'runtimes'), auth: 'session' },
  { id: 'devices.runtime.one', m: ['PATCH'], path: p('/api/devices', id1, 'runtimes', id1), auth: 'session' },
  { id: 'runtime.detect', m: ['GET'], path: p('/api/runtimes/detect'), auth: 'session' },
  { id: 'runtime.test', m: ['POST'], path: p('/api/runtimes/test'), auth: 'session' },
  { id: 'runtime.families', m: ['GET'], path: p('/api/runtime-families'), auth: 'session' },
  { id: 'runtime.models', m: ['GET'], path: p('/api/runtimes', id1, 'models'), auth: 'session', note: '只读模型清单（2026-11-05）：手机能设模型就得能读清单 —— 名字列表，无敏感' },
  { id: 'runtime.updates', m: ['GET', 'POST'], path: p('/api/runtimes', 'updates'), auth: 'session', note: '检查运行时新版本 / 更新已接入的 CLI（2026-12-07）：会代跑 npm / CLI updater，只给登录用户' },
  { id: 'runtime.updates.status', m: ['GET'], path: p('/api/runtimes', 'updates', 'status'), auth: 'session' },
  { id: 'runtime.install', m: ['POST'], path: p('/api/runtimes', 'install'), auth: 'session', note: '安装 agent CLI（2026-12-07）：用户点「安装」才跑 npm install -g，装完自动接入' },
  { id: 'lan.read', m: ['GET'], path: p('/api/lan'), auth: 'session' },
  { id: 'lan.write', m: ['POST'], path: p('/api/lan'), auth: 'session', note: '局域网开关' },
  { id: 'control.restart', m: ['POST'], path: p('/api/control-plane/restart'), auth: 'session', note: '重启控制面（改了监听地址后生效；只给被 systemd/桌面壳监护的进程，E1061）' },
  { id: 'experts.list', m: ['GET'], path: p('/api/experts'), auth: 'session' },
  { id: 'expert.hire', m: ['POST'], path: p('/api/experts', id1, 'hire'), auth: 'session' },
  { id: 'expert.fire', m: ['POST'], path: p('/api/experts', id1, 'fire'), auth: 'session' },
  { id: 'agent.cards', m: ['POST'], path: p('/api/agent/cards'), auth: 'session', run: true, call: 'POST /api/agent/cards', note: '建卡通道：运行钥匙可达；建卡权按岗位认（403 E2057 在 handler，agent-auth）' },
  { id: 'agent.cards.batch', m: ['POST'], path: p('/api/agent/cards/batch'), auth: 'session', run: true, call: 'POST /api/agent/cards/batch', note: '批量建卡通道：先全量校验再建，一张不合格整批拒；运行钥匙可达' },
  /*
   * 交付/闸门两条（2026-11-19）：**这就是"少绕几圈"的机制**。
   *
   * 以前 agent 交付要自己拼 `git add / commit / push` + 建 PR，6 条命令 = 6 次模型往返
   * （实报 9 条命令、6 分钟纯等待，命令本身 6 秒）。现在一条命令做一个动作，
   * 平台侧把确定性流程一次跑完。登记在这里 = 能力清单自动注入（capabilities.mjs 只读这张表），
   * 所以不需要另外教它"能干什么"。
   */
  { id: 'agent.gate', m: ['POST'], path: p('/api/agent/gate'), auth: 'session', run: true, call: 'POST /api/agent/gate', note: '跑全量闸门：只回"过没过 + 挂了哪几项 + 日志路径"，别自己一条条跑用例' },
  { id: 'agent.deliver', m: ['POST'], path: p('/api/agent/deliver'), auth: 'session', run: true, call: 'POST /api/agent/deliver', note: '交付：推送 → 开 PR 一条命令做完，体 {title, message}；默认只推已提交（includeDirty:false），要带未提交改动必须 includeDirty:true + paths 点名。仓库按这次活的项目选，不按工作目录' },
  /*
   * 产物发进聊天（2026-11-23）：做出了成片 / 图 / 报告，用这条把本地文件登记成本次会话附件，
   * 回话里就带一颗能点开的 chip（也把返回的 url 写进回话文本兜底）。
   * 登记在表里 = 每轮能力清单自动注入，续接会话不会"忘了自己能把文件发出去"。
   */
  { id: 'agent.files', m: ['POST'], path: p('/api/agent/files'), auth: 'session', run: true, call: 'POST /api/agent/files', note: '把做好的本地文件发进聊天：体 {path: 文件绝对路径, name?: 显示名}；回 file.url 可点开，附件随你的回话显示' },
  { id: 'users.list', m: ['GET'], path: p('/api/users'), auth: 'session' },
  { id: 'users.create', m: ['POST'], path: p('/api/users'), auth: 'session', note: '建影子账号（预占名字，等中枢账号首次登录时绑定）' },
  { id: 'users.one', m: ['GET', 'PATCH', 'DELETE'], path: p('/api/users', id1), auth: 'session' },
  { id: 'security.sessions', m: ['GET'], path: p('/api/security/sessions'), auth: 'session' },
  { id: 'security.revokeOthers', m: ['POST'], path: p('/api/security/sessions/revoke-others'), auth: 'session', note: '踢自己的其它会话，本人操作不算管理' },
  { id: 'security.audit', m: ['GET'], path: p('/api/security/audit'), auth: 'session' },
  { id: 'security.auditExport', m: ['GET'], path: p('/api/security/audit/export'), auth: 'session', note: '审计日志全量导出（2026-11-03）；读的是同一份数据，权限同 audit' },
  { id: 'security.auditClear', m: ['POST'], path: p('/api/security/audit/clear'), auth: 'session', note: '彻底清空审计日志（主表+归档一起删、不留痕迹；破坏性动作，走 security:manage 而不是 audit:read）' },
];

/* ------------------------------------------------------------------ 查询 */

const COMPILED = ROUTES.map((r) => ({ ...r, re: r.path }));

/**
 * 登记了这条「路径 + 方法」吗。guard 在认证之前调它 —— 未登记 = 这个接口
 * 不存在（404 E4090）。**方法也要登记**：同一路径只登记部分方法时（如
 * `/api/security/audit` 只有 GET），没登记的方法同样 404（v2.8 修正 —— 旧版
 * 只看路径，其它方法会借已登记条目溜过这道闸，PDP 那层的方法感知被它架空）。
 * HEAD 按 GET 算；OPTIONS 交给 CORS 层处理，这里放行。
 */
export function isRegistered(pathname, method) {
  const p = String(pathname ?? '');
  const m = String(method ?? '').toUpperCase();
  if (m === 'OPTIONS') return true;
  const eff = m === 'HEAD' ? 'GET' : m;
  return COMPILED.some((r) => r.re.test(p) && (!eff || r.m.includes(eff)));
}

/**
 * 按路径（+ 方法）找登记项（PDP 用）。
 *
 * 两条规则：
 *   · **session 条目优先** —— 同一路径可能有多条登记（`/api/local/status` 一条
 *     auth:'local'、一条给登录用户的 session 条目），判"这个**已认证**的身份
 *     能不能过"该看 session 那条；
 *   · **方法必须命中** —— 同一路径不同方法待遇不同（`GET /api/prefs` 与
 *     `PUT /api/prefs` 不是一回事；`GET /api/lan` 只读、`POST /api/lan`
 *     是写）。带 method 时**只认方法命中的条目**，找不到就
 *     返回 null（v2.8 修正：旧版回落到同路径其它方法的条目，未登记的方法会
 *     借别的条目的宽松标放行 —— 方法闸等于没有）。
 */
export function findRoute(pathname, method) {
  const p = String(pathname ?? '');
  const m = String(method ?? '').toUpperCase();
  const eff = m === 'HEAD' ? 'GET' : m;
  if (eff) {
    const byMethod = COMPILED.find((r) => r.auth === 'session' && r.re.test(p) && r.m.includes(eff))
      ?? COMPILED.find((r) => r.re.test(p) && r.m.includes(eff));
    if (byMethod) return byMethod;
    return null;
  }
  return COMPILED.find((r) => r.auth === 'session' && r.re.test(p)) ?? COMPILED.find((r) => r.re.test(p)) ?? null;
}
