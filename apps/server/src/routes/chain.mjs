/*
 * routes/chain.mjs —— **分发顺序表**（2026-11-08）。
 *
 * 这个文件只做一件事：把「请求按什么顺序问各个域模块」从 `server.mjs` 里的一段
 * if 链，变成**一张可读、可审、可检查的数组**。
 *
 * **为什么必须集中**：每个 `handleX` 自己判自己那段路径，判不到就 `return false`，
 * 于是「谁先谁后」只存在于 server.mjs 的**书写顺序**里 —— 那是最难 review 的一种契约：
 *   · 顺序错了不报错，只是某条路由被更早的通配条目抢走（历史上的 `/api/nodes/register`
 *     被 `/api/nodes/:id` 抢走就是真踩过的；端点已删，教训保留，见 route-policy 注释）；
 *   · 加一个模块要"插在对的位置"，而"对的位置"没有任何文字说明；
 *   · 十几个路由文件的文件头都写着「主分发顺序见 ../server.mjs 的 CHAIN」——
 *     而那个 `CHAIN` 从来不存在（2026-11-08 之前的漂移：注释指着一个没有的符号）。
 *
 * 现在 `CHAIN` 就是它。规矩：
 *   ① **顺序 = 数组下标**，先匹配先赢；
 *   ② 每个 `routes/*.mjs` 导出的 handler 必须在这张表里出现**恰好一次**
 *      （`tools/check-dispatch-chain.mjs` 在 PR 门禁里扫，漏挂会红）；
 *   ③ 加模块 = 在表里插一行 + 写清"为什么在这个位置"，别只写"新模块"。
 *
 * 与 `server.mjs` 里那张**精确 key 表**（`GET /api/hello` 这类字面量）的关系：
 * 那张表查一次哈希就够了，排在链**之前**（热路径）；这里这条链负责所有带动态段的路径。
 * 两层，不是一个机制写两遍 —— 精确匹配的条目在链里只会变成更慢的一堆正则。
 */

import { handleEvents } from './events.mjs';
import { handleConversation } from './conversation.mjs';
import { handlePersona } from './persona.mjs';
import { handleRoles } from './roles.mjs';
import { handleAgentCards } from './agent-cards.mjs';
import { handleAgentDeliver } from './agent-deliver.mjs';
import { handleAgentFiles } from './agent-files.mjs';
import { handleExpert } from './expert.mjs';
import { handleUsers } from './users.mjs';
import { handleProject } from './project.mjs';
import { handleWorkspace } from './workspace.mjs';
import { handleStatus } from './status.mjs';
import { handleFs } from './fs.mjs';
import { handleGroup } from './group.mjs';
import { handleSkill } from './skill.mjs';
import { handleConnector } from './connector.mjs';
import { handleRuntime } from './runtime.mjs';
import { handleLocalTasks } from './localTasks.mjs';
import { handlePluginAction } from './plugin.mjs';
import { handleSsh } from './ssh.mjs';
import { handleWorkflow } from './workflow.mjs';
import { handleRun } from './run.mjs';
import { handleGit } from './git.mjs';
import { handleSchedules } from './schedules.mjs';
import { handlePrefs } from './prefs.mjs';
import { handleFeishu } from './feishu.mjs';
import { handleUpdate } from './update.mjs';
import { handleDiagnostics } from './diagnostics.mjs';

/**
 * 顺序表。**改顺序前先想清楚谁会抢谁的路径** —— 越宽的通配越要往后放。
 */
export const CHAIN = [
  // ── 长连接与"页面一开就要"的：排最前，别让它们在别的 handler 里排队
  { id: 'events', handle: handleEvents, note: '全局 SSE（/api/events）—— 长命连接，链头' },
  { id: 'conversation', handle: handleConversation, note: '会话详情与发消息' },
  { id: 'persona', handle: handlePersona, note: '数字员工' },
  // 员工权限查询（2026-12-06）：PERMISSIONS 人话清单 + ROLES 岗位表 + 运行钥匙 API 路径清单
  { id: 'roles', handle: handleRoles, note: '员工权限 / 岗位 / 运行钥匙 API 查询' },

  // ── 员工"工作证"通道：自成一套身份（run token），不能跟在别的鉴权后面
  { id: 'agent-cards', handle: handleAgentCards, note: '建卡通道（X-Bandi-Run-Token）' },
  // 交付/闸门动作（2026-11-19）：同一把钥匙，但这是"一口气做完一串"的通道 —— 见 agent-deliver.mjs 头注释
  { id: 'agent-deliver', handle: handleAgentDeliver, note: '交付与闸门动作（X-Bandi-Run-Token）' },
  // 产物发进聊天（2026-11-23）：同一把钥匙，把本地产物登记成会话附件，回话带可点链接
  { id: 'agent-files', handle: handleAgentFiles, note: '产物入库通道（X-Bandi-Run-Token）' },

  { id: 'expert', handle: handleExpert, note: '专家库' },
  // /api/me 是"每个页面启动都会问一次"的接口，能早一步就早一步
  { id: 'users', handle: handleUsers, note: '账号 / 登录 / 安全（含 /api/me）' },
  { id: 'project', handle: handleProject, note: '项目、看板卡、评论、附件' },
  { id: 'workspace', handle: handleWorkspace, note: '工作区文件读取 + 系统打开' },
  { id: 'status', handle: handleStatus, note: '控制面重启' },
  { id: 'fs', handle: handleFs, note: '目录列举（选工作目录用）' },
  { id: 'group', handle: handleGroup, note: '群聊' },
  { id: 'skill', handle: handleSkill, note: '技能包' },
  { id: 'connector', handle: handleConnector, note: '连接器（MCP 之类）' },
  { id: 'runtime', handle: handleRuntime, note: '运行时 / 模型清单' },

  // ── 本机安装任务：本机软件商店（apps/server/src/routes/localTasks.mjs）。
  //    多机节点子系统（node / nodeWork）已于 2026-11-09 整体删除
  { id: 'localTasks', handle: handleLocalTasks, note: '本机软件商店安装任务' },

  { id: 'plugin', handle: handlePluginAction, note: '插件装卸' },
  { id: 'ssh', handle: handleSsh, note: '远程机器（SSH）' },
  { id: 'workflow', handle: handleWorkflow, note: '流程模板与实例' },
  { id: 'run', handle: handleRun, note: '单次运行：事件流（SSE）与停止' },
  { id: 'git', handle: handleGit, note: '代码托管 / PR（路径最宽，排后面）' },
  { id: 'schedules', handle: handleSchedules, note: '定时任务' },
  { id: 'prefs', handle: handlePrefs, note: '回复风格偏好' },
  { id: 'feishu', handle: handleFeishu, note: '飞书通道（挂在 /api/personas/:id/feishu）' },
  // 班底自身的检查更新 / 一键升级（2026-12-01）：三条**字面量路径**，跟谁都不抢，
  // 排最后不影响任何既有路由（放前面也行，这里按"新增的往后放"处理，改动面最小）。
  { id: 'update', handle: handleUpdate, note: '检查更新 / 升级状态 / 一键升级（/api/update/*）' },
  // 诊断信息与「打开日志目录」（2026-12-02 P2）：两条字面量路径，同上，排最后。
  { id: 'diagnostics', handle: handleDiagnostics, note: '诊断快照 / 打开数据（日志）目录（/api/diagnostics*）' },
];

/*
 * 加载期自检：粘错一行（写成 undefined、或者 id 撞名）在启动时就炸，
 * 而不是等到某条路由 404 才回头找。这两样都是"改表时手滑"的典型形态。
 */
{
  const ids = new Set();
  for (const e of CHAIN) {
    if (!e || typeof e.handle !== 'function') throw new Error(`routes/chain.mjs：${e?.id ?? '?'} 没有 handle 函数`);
    if (ids.has(e.id)) throw new Error(`routes/chain.mjs：id 重复 —— ${e.id}`);
    ids.add(e.id);
  }
}

/**
 * 按顺序问一遍。返回 true = 这条请求已经被某个域模块接走。
 *
 * 返回值的口径要跟改造前的 if 链**一模一样**：只有严格 `false` 才算"不是我"，
 * 其余（含 `undefined`，比如 handler 里 `return sendJson(...)`）都算已处理 ——
 * 这条口径写歪了，表现为"某个接口回完还继续往下走"，最后一个 404 把响应盖掉。
 */
export async function runChain(req, res, url) {
  for (const entry of CHAIN) {
    const out = await entry.handle(req, res, url);
    if (out !== false) return true;
  }
  return false;
}
