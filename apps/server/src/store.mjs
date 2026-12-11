/*
 * store.mjs —— 门面（2026-10-22 拆分）。
 *
 * 对外 API：原有 178 个导出**逐一比对过、一个不少**；另多 3 个跨域私有助手
 * （purgeConversation / purgeDissolvedGroup / purgePersonaHistory —— 删除链路要跨
 * 会话/群/员工三域复用，收不回来）。实现按域拆进 ./store/*.mjs，这里只负责 re-export。
 * 调用方一律 `import * as store from './store.mjs'`，不受拆分影响。
 * 规矩不变：**SQL 只出现在 store/ 目录里**（决策见 docs/01-迭代版本包/产品决策.md「2026-10-15 技术选型复审」）；
 * `db` 本体从这里开始不再外泄 —— 只有 store/ 内的模块拿得到。
 *
 * 域地图：db=连接/建表/迁移 · personas=数字员工 · personaSkills=技能挂载 ·
 * conversations/messages/groups=会话与消息 · runs=一次执行及事件流 ·
 * projects/projectTasks=项目与看板卡 · nodeTasks=本机安装任务 · workflows=流程引擎 ·
 * gitRepos=仓库 · schedules=定时任务 ·
 * users=账号与登录会话（2026-11-07 起只是中枢账号的本机影子，无密码）。
 */

export { newId, nowIso, getMetaValue, setMetaValue, backupTo } from './store/db.mjs';
// 状态词表（2026-11-08）：任务是八态、运行是六态，列怎么分、聊天怎么翻译，全在这一处。
// **纯数据、不碰库** —— 所以看板、流程、冒烟都能直接 import，不会因为"要开库"而复制一份。
export * from './store/status.mjs';
export * from './store/personas.mjs';
export * from './store/personaSkills.mjs';
export * from './store/conversations.mjs';
export * from './store/messages.mjs';
export * from './store/projectTeam.mjs';
export * from './store/runs.mjs';
export * from './store/projects.mjs';
export * from './store/projectTasks.mjs';
// 信箱（2026-11-11）：平台事实的落库账本 —— 建卡失败等事件先记这儿，界面与以后的摘要都读它
export * from './store/notices.mjs';
// 经验簿（2026-11-22）：跨会话记住的口径与踩过的坑 —— 只收"能指回一件真事"的条目
export * from './store/notes.mjs';
// 长期记忆的事实层（2026-11-23）：平台从跑通的轮次里抽出的验证命令 / 重启方式 / 常改文件
export * from './store/facts.mjs';
export * from './store/nodeTasks.mjs';
export * from './store/workflows.mjs';
export * from './store/gitRepos.mjs';
export * from './store/schedules.mjs';
// 账号与登录会话：users / user_sessions 两张表。
// 2026-11-07 起本地账号只是「中枢账号在本机的影子」：认证全在中枢（POST /hub/login），
// 这里不再存密码 —— 登录 = hub 绑定（hub_links）+ 发一张本机会话。
export * from './store/users.mjs';
// 安全审计（2026-10-31 IAM Phase 1）：security_events —— append-only（触发器兜底），
// 401/403 由策略层当场记、写操作 pending → finish 回填（见 store/audit.mjs 文件头）
export * from './store/audit.mjs';
// 身份中枢的本地授权表（2026-11-06）：hub_links —— 中枢账号 ↔ 本机用户。
// 「认证在中枢、授权在主机」那条规则的落地物，别和 user_sessions 混
export * from './store/hubLinks.mjs';
