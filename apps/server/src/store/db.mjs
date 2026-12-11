/*
 * store/db.mjs —— 连接、建表、迁移、工具（唯一持库者）。
 *
 * 2026-10-22 由 store.mjs 拆分而来（决策见 docs/01-迭代版本包/产品决策.md「2026-10-15 技术选型复审」）：
 * SQL 只出现在 **store/ 目录**里；store/ 之外的模块一律从 ../store.mjs 门面拿函数。
 * 本文件是 store/ 内唯一的 DatabaseSync 持有点，域模块从这里 import { db }。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import DatabaseSync from 'better-sqlite3';

import { dataDir, dbPath } from '../config.mjs';
// 岗位 key 的旧文本映射（2026-11-11）：迁移时用，本模块保持与 roles.mjs 同一份口径
import { legacyRoleKey } from '../roles.mjs';
// 状态老值 → 码（2026-11-12）：只在本模块的迁移里用，业务代码别碰（见 status.mjs 文件头）
import {
  LEGACY_TASK_STATUS,
  LEGACY_RUN_STATUS,
  LEGACY_NODE_JOB_STATUS,
  LEGACY_WORKFLOW_RUN_STATUS,
} from './status.mjs';

fs.mkdirSync(dataDir, { recursive: true });

/*
 * **`db` 只在 store/ 目录内可见**（2026-10-15 立规，2026-10-22 拆分后升级）。
 * 以前导出过，于是业务模块自己攒 SQL、server.mjs 也直接伸进来查一句 ——
 * 想换库的时候要改的地方就散成了三处。规矩：**SQL 只出现在 store/ 目录里**
 * （决策见 docs/01-迭代版本包/产品决策.md「2026-10-15 技术选型复审」）；外面要什么，就往域模块里加一个函数、
 * 再从 ../store.mjs 门面 re-export。
 */
/*
 * 导入的落库时刻（2026-10-22，数据管理）：`/api/local/import` 把快照校验后写成
 * `<dbPath>.importing`，**真正换库在这里做** —— 模块加载、连接还没打开，换文件零并发风险。
 * 现库三件套（.db / -wal / -shm）整体改名进 backups/（保留 wal 配对，原样可回滚），
 * 再把快照扶正。别的进程还占着库时 rename 会失败（Windows 上必如此）—— 不崩，留着下次启动再换。
 */

{
  const pending = `${dbPath}.importing`;
  if (fs.existsSync(pending)) {
    const ok = fs.readFileSync(pending).subarray(0, 16).toString('latin1') === 'SQLite format 3\x00';
    if (!ok) {
      fs.rmSync(pending, { force: true });
      console.log('[数据管理] 待导入的文件不是 SQLite 库，已丢弃（本机数据原样）');
    } else {
      const d = new Date();
      const p = (n, w = 2) => String(n).padStart(w, '0');
      const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
      try {
        const backups = path.join(dataDir, 'backups');
        fs.mkdirSync(backups, { recursive: true });
        for (const suf of ['', '-wal', '-shm']) {
          const src = `${dbPath}${suf}`;
          if (fs.existsSync(src)) {
            fs.renameSync(src, path.join(backups, `导入前-${stamp}${suf ? `${suf}` : '.db'}`));
          }
        }
        fs.renameSync(pending, dbPath);
        console.log(`[数据管理] 已应用导入的数据快照，原库备份在 backups/导入前-${stamp}.db`);
      } catch (e) {
        console.log(`[数据管理] 换库没成功（${e?.message ?? e}），下次启动再试；本次仍用现有数据`);
      }
    }
  }
}

export const db = new DatabaseSync(dbPath);


db.exec(`PRAGMA journal_mode = WAL;`);

/*
 * busy_timeout（2026-10-31 收尾回归加）：本机偶发第二个进程也开这条库
 * （smoke 直连 store / 用户拿 sqlite 工具看数据），两边同时写时默认 busy_timeout=0
 * 会立刻抛 database is locked。WAL 下写锁只挡毫秒级 —— 等 5 秒足够，别把偶发竞争变事故。
 */
db.exec(`PRAGMA busy_timeout = 5000;`);

/*
 * ---------------------------------------------------------------- 库的版本号
 *
 * 2026-11-08 加。之前"这个库是哪一代"没有任何一处能回答：迁移是一串幂等函数，
 * 靠 `PRAGMA table_info` 猜列、靠 meta 表里的手写标记位记"跑过没有"。能工作，
 * 但出了事只能一条条读函数、猜顺序；**老程序打开新库更是毫无护栏** ——
 * 它照常写，把新列/新表当不存在，静默产出半对的数据（这比报错难查得多）。
 *
 * `user_version` 是 SQLite 自带的 4 字节整数（不占表、不占行、不用迁移）。
 * 规矩：**加一次迁移就把 SCHEMA_VERSION +1**。启动时只做两件事：
 *   · 库比程序新 → 拒绝启动（写下去是事故，宁可让人先升级）；
 *   · 库比程序旧 → 交给下面那串幂等迁移，跑完把版本号推上去（见文件末尾）。
 *
 * ⚠️ 版本号是**单调递增的整数**，不是日期、不是程序版本号 —— 它只回答"迁移走到第几代"。
 *
 * 沿革：
 *   · 1（2026-11-08）：版本号机制落地（此前全是幂等函数 + meta 标记位）。
 *   · 2（2026-11-08）：回话消息清掉 `meta.progress`（历史过程收起行砍掉，见下方迁移）。
 *   · 3（2026-11-08）：`users` 加 `nickname`（「我的」页昵称，与账号名分开；
 *     迁移在 store/users.mjs，那边建 users 表并 ensureColumn）。
 *   · 4（2026-11-09）：`project_tasks` 加 `assigneeGroupId` / `parentTaskId`
 *     （团队协作模式：卡派给一个群，群助手动态承接；协作子卡挂主卡；
 *     迁移在 store/projects.mjs，那边建 project_tasks 表并 ensureColumn）。
 *   · 5（2026-11-09）：多机节点子系统删除，老库 DROP nodes / node_tokens /
 *     node_invites / node_jobs / node_paths（无存量机；`node_tasks` 保留）。
 *   · 6（2026-11-11）：`personas` 加 `roleKey`（岗位固定与权限模型：权限挂在
 *     系统内置岗位上，判据不再解析 role 文本；迁移在本文件 ensureColumn 之后回填）。
 *   · 7（2026-11-11）：新表 `notices`（左栏「信箱」：平台事实落库，先接建卡失败）。
 *   · 8（2026-11-11）：`member_sessions` 加 `startedAt`（上下文预算：这条 CLI 会话从哪一刻开始，
 *     轮次/年龄/累计 token 超限就轮换，见 session-budget.mjs）。
 *   · 9（2026-11-12）：状态词表统一成码（migrateStatusValuesToCodes：老库里的中文状态值一次性换码）。
 *   · 10（2026-11-13）：`workflow_templates` 加 `autonomous`（自主交付模板：无人工闸节点，实例终态与受阻
 *     自动写信箱汇报给人，让「数字员工自主跑完→汇报」而不让人逐步拍板）。
 *   · 11（2026-11-16）：额度功能退场，老库 DROP `quotas`（限额不再生效，也不该再留一张死表）。
 *   · 12（2026-11-20）：`git_repos` 加 `ghRef` / `remoteUrl`（仓库身份落库：GitHub API 用的
 *     owner/name 在接入时记一次，之后本地目录改名/挪位置不再影响；见 git-repos.mjs 的
 *     backfillRepoIdentity / relocateRepo）。
 *   · 13（2026-11-21）：`project_tasks` 加 `prCiState` / `prCiFailed` / `prCiAt` —— PR 上自动检查的
 *     结论落卡（"CI 绿没绿"从此是卡上的一等事实，见 delivery-evidence.mjs）。
 *   · 14（2026-11-22）：新表 `persona_notes`（经验簿：跨会话记住"这个团队的口径"和"这个人踩过的坑"，
 *     见 store/notes.mjs 与 experience.mjs）。
 *   · 15（2026-11-22）：`runs` 加 `claim` —— 这一轮的**交付落款**（done / blocked / unclaimed / silent）。
 *     落库的是 `run.finalText` 原文判出来的值，因为落库的消息会把 `[完成]` 剥掉（见 runs.mjs 的
 *     persistReply），事后从 messages 里再也判不出来。回归量具与判据核对从此读同一列。
 *   · 16（2026-11-23）：新表 `persona_facts` —— 长期记忆的事实层：平台从**跑通那一轮**的
 *     run_events 里抽出的验证命令 / 重启方式 / 常改文件，按仓库 scope 隔离（见 store/facts.mjs）。
 *   · 17（2026-11-24）：`git_repos.requireGate` —— 仓库级「合并前等检查」开关，默认 1（拦）。
 *     baoluo 这种没配 CI 的仓库，GitHub 一条 check-run 都不会有，checks.state 恒为 none，
 *     前端 blockReason 就永远灰着合并按钮（2026-11-24 用户实报）。按仓库关掉后 none 不拦，
 *     真有 gate 的仓库仍照旧等绿，不用为个别仓库放宽全局规则。
 *   · 18（2026-12-07）：`personas.builtin` 删列，内置员工机制作废（专家库是唯一来源）。
 *   · 19（2026-12-11）：`projects.pmPersonaId` / `memberPersonaIds` 删列 —— 项目就是一个群，
 *     协调人是群助手、成员是群名单（迁移在 store/projects.mjs，那边 dropColumn）。
 */
export const SCHEMA_VERSION = 19; // 19（2026-12-11）：项目档案的「项目经理 / 成员」两列删除

const dbVersion = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0);
if (dbVersion > SCHEMA_VERSION) {
  console.error(
    [
      '',
      '班底：这个数据目录里的库比当前程序**新**，已停止启动以免写坏数据。',
      `  库的版本：${dbVersion}    当前程序能处理的版本：${SCHEMA_VERSION}`,
      `  数据目录：${dataDir}`,
      '  处理办法（任选一条）：',
      '    · 升级到新版班底再打开（推荐）；',
      '    · 用 BANDI_DATA=<别的空目录> 先跑一份干净的，原数据留着不动。',
      '',
    ].join('\n'),
  );
  process.exit(1);
}

db.exec(`
  CREATE TABLE IF NOT EXISTS personas (
    id            TEXT PRIMARY KEY,
    name          TEXT NOT NULL,
    instructions  TEXT NOT NULL DEFAULT '',
    runtime       TEXT NOT NULL DEFAULT 'codex',
    sandbox       TEXT NOT NULL DEFAULT 'workspace-write',
    cwd           TEXT,
    model         TEXT,
    createdAt     TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS conversations (
    id            TEXT PRIMARY KEY,
    title         TEXT NOT NULL,
    personaId     TEXT NOT NULL,
    sessionId     TEXT,
    status        TEXT NOT NULL DEFAULT 'pending',
    createdAt     TEXT NOT NULL,
    updatedAt     TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS messages (
    id              TEXT PRIMARY KEY,
    conversationId  TEXT NOT NULL,
    runId           TEXT,
    role            TEXT NOT NULL,
    text            TEXT NOT NULL,
    createdAt       TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS runs (
    id              TEXT PRIMARY KEY,
    conversationId  TEXT NOT NULL,
    runtime         TEXT NOT NULL,
    status          TEXT NOT NULL,
    exitCode        INTEGER,
    error           TEXT,
    usage           TEXT,
    startedAt       TEXT NOT NULL,
    endedAt         TEXT
  );

  -- 群成员（1:1 会话不登记：它的成员就是 conversations.personaId）
  CREATE TABLE IF NOT EXISTS thread_members (
    threadId    TEXT NOT NULL,
    personaId   TEXT NOT NULL,
    joinedAt    TEXT NOT NULL,
    PRIMARY KEY (threadId, personaId)
  );

  -- 每个成员在每个会话里各有一条自己的 runtime 会话 + 一条"读到哪儿了"的水位线。
  -- 群聊必须这样：否则两个成员会共用一条上下文，互相污染。
  --
  -- scope：这条 session 是**哪个作用域**的。空串 = 普通会话（手动聊天）。
  -- 'wf:<流程实例id>' = 某一条流程。为什么必须分作用域：经办人只有一个 1:1 会话，
  -- 而那个会话被**多条流程共用**，sessionId 又恰恰是"上下文"本身 —— 不隔离的话，
  -- 新起一条流程会直接续接上一条流程的会话，带着旧记忆开跑。
  -- 隔离之后：**发起一条新流程 = 这个员工那边开一条全新会话**。
  CREATE TABLE IF NOT EXISTS member_sessions (
    threadId       TEXT NOT NULL,
    personaId      TEXT NOT NULL,
    scope          TEXT NOT NULL DEFAULT '',
    sessionId      TEXT,
    lastSeenRowid  INTEGER NOT NULL DEFAULT 0,
    -- 这个 sessionId 是**哪个运行时族**（codex / claude）给的。见下面 ensureColumn 的说明
    family         TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (threadId, personaId, scope)
  );

  -- skill 挂载关系。skill 正文是文件（平台根下 skills/），这里只记「谁挂了哪些」
  CREATE TABLE IF NOT EXISTS persona_skills (
    personaId  TEXT NOT NULL,
    skillName  TEXT NOT NULL,
    addedAt    TEXT NOT NULL,
    enabled    INTEGER NOT NULL DEFAULT 1,   -- 0 = 留着但暂停（不注入 prompt）
    PRIMARY KEY (personaId, skillName)
  );

  CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages (conversationId, createdAt);
  CREATE INDEX IF NOT EXISTS idx_runs_conv ON runs (conversationId, startedAt);
  /*
   * 热路径索引（2026-10-28 性能审查）：
   *   · runs.startedAt —— 按时间查运行（实例/报表按 startedAt 排序或过滤）；
   *   · messages.runId —— runBelongsToWorkflow / 按 run 反查消息。
   *   ⚠️ 只放**主 schema 里已建**的表 —— workflow_tasks / project_tasks 的索引
   *      在各自的建表块后面（放这里新库上会 no such table，整个模块加载失败）。
   */
  CREATE INDEX IF NOT EXISTS idx_runs_started ON runs (startedAt);
  CREATE INDEX IF NOT EXISTS idx_messages_run ON messages (runId);

  /*
   * 运行的**事件流落库**（2026-10-15）。
   *
   * 事件原来只活在进程内存里（runs.mjs 那个 run.events 数组），三个后果：
   *   ① 服务一重启，那次运行的中间过程**永久丢失** —— 只剩最后那段回复；
   *   ② 界面重连只能靠内存数组**全量重放**，而 EventSource 每次重连都要重发一次请求，
   *      于是回话被**重复追加**一遍（真 bug，不是猜的）；
   *   ③ 节点在远端、「看它干」要跨进程甚至跨机器时，内存里那份根本到不了。
   *
   * seq 从 1 起、按**每次运行**单调递增，它就是 SSE 的 id 字段。
   * 浏览器重连时自动把它放进 Last-Event-ID，服务端据此只补发缺的那一段。
   *
   * ⚠️ 本段在模板字符串里：注释中一律不许出现反引号，否则会把模板提前闭合。
   */
  CREATE TABLE IF NOT EXISTS run_events (
    runId  TEXT    NOT NULL,
    seq    INTEGER NOT NULL,
    evt    TEXT    NOT NULL,
    at     TEXT    NOT NULL,
    PRIMARY KEY (runId, seq)
  );
`);

/*
 * **信箱**（2026-11-11 用户拍板：左栏一级「信箱」，未来还要接别的通知）：
 * 平台事实的**落库账本** —— 建卡失败这类"机器侧出了事"先写这里，再决定怎么提醒人。
 * 设计要点：
 *   · 结构化：kind / severity / code / runId / persona / conversation / project 都留着，
 *     点进去能回到出事那一轮；**不让数字员工转述事实**（会被改写）；
 *   · `dedupeKey` 去重：同一轮同一个错误码重试 3 次只记 1 条、次数累加（见 store/notices.mjs）；
 *   · `readAt` 为 NULL = 未读，左栏徽标数它。
 * 新表用 CREATE TABLE IF NOT EXISTS，老库启动即补；加表要同步 SCHEMA_VERSION。
 */
db.exec(`
  CREATE TABLE IF NOT EXISTS notices (
    id             TEXT PRIMARY KEY,
    kind           TEXT NOT NULL,
    severity       TEXT NOT NULL DEFAULT 'warn',
    code           TEXT,
    title          TEXT NOT NULL,
    detail         TEXT,
    personaId      TEXT,
    conversationId TEXT,
    projectId      TEXT,
    runId          TEXT,
    dedupeKey      TEXT,
    count          INTEGER NOT NULL DEFAULT 1,
    readAt         TEXT,
    createdAt      TEXT NOT NULL,
    updatedAt      TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_notices_unread ON notices (readAt, updatedAt);
  CREATE INDEX IF NOT EXISTS idx_notices_dedupe ON notices (dedupeKey);
`);

// 轻量迁移：老库补列（store/ 内共用；门面不转发它，对外不可见）
export function ensureColumn(table, column, ddl) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!cols.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
}

// 轻量迁移：删列（幂等）。2026-12-07 拆除员工「内置」机制时第一次用 —— 列彻底不要了，只删不补。
export function dropColumn(table, column) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (cols.includes(column)) db.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
}

// 轻量迁移：更早的库里这一列叫 dshSessionId

{
  const cols = db.prepare('PRAGMA table_info(conversations)').all().map((c) => c.name);
  if (cols.includes('dshSessionId') && !cols.includes('sessionId')) {
    db.exec('ALTER TABLE conversations RENAME COLUMN dshSessionId TO sessionId');
  }
}

/*
 * 轻量迁移：member_sessions 加 session 作用域（scope）——
 * 「发起一条新流程 = 该员工的一条全新会话」靠它落地（见 dispatch.sessionScopeOf）。
 *
 * SQLite 改不了主键，只能**重建表**。老数据一律归入 scope=''（普通会话），
 * 语义与改前完全一致：老流程下次派活时拿不到 scoped 行，于是从零开一条新会话 ——
 * 正是要的效果，不需要额外回填。
 */

{
  const cols = db.prepare('PRAGMA table_info(member_sessions)').all().map((c) => c.name);
  if (cols.length && !cols.includes('scope')) {
    db.exec(`
      CREATE TABLE member_sessions_scoped (
        threadId       TEXT NOT NULL,
        personaId      TEXT NOT NULL,
        scope          TEXT NOT NULL DEFAULT '',
        sessionId      TEXT,
        lastSeenRowid  INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (threadId, personaId, scope)
      );
      INSERT OR IGNORE INTO member_sessions_scoped (threadId, personaId, scope, sessionId, lastSeenRowid)
        SELECT threadId, personaId, '', sessionId, lastSeenRowid FROM member_sessions;
      DROP TABLE member_sessions;
      ALTER TABLE member_sessions_scoped RENAME TO member_sessions;
    `);
    console.log('[迁移] member_sessions 加上 scope：一条流程实例 = 一条独立会话');
  }
}

/*
 * member_sessions.family：**这条 sessionId 是哪个运行时族给的**。
 *
 * 会话 id 是各 CLI 自己发的、也各自存各自的（Codex 的 rollout 在 `~/.codex/sessions`，
 * Claude 的存在 `~/.claude/projects`），**互不相通**。换运行时后拿旧 id 去 resume，
 * CLI 会直接报「no rollout found for thread id …」（2026-10-17 实报）。
 * 记下族名，换族时就知道这个 id 不该再传给新运行时了。
 *
 * 老库补列后是 ''（不知道）—— 仍按老行为先试 resume，失败时由 runs 那边自动降级成新会话。
 */

ensureColumn('member_sessions', 'family', "family TEXT NOT NULL DEFAULT ''");

/*
 * member_sessions.startedAt：这条 sessionId 是哪一刻建立/续上的（2026-11-11 上下文预算）。
 * 用它算"这段会话开了多久"和"这段会话跑了几轮"（runs.startedAt ≥ startedAt 的这些行）；
 * 轮换 = sessionId 清空 + startedAt 清空，下一轮 firstTime 重开（见 dispatch 的会话预算段）。
 */
ensureColumn('member_sessions', 'startedAt', 'startedAt TEXT');

/*
 * 「显示思考过程」（历史列，2026-11-08 晚起**不再读写**）：原来 Codex 的 reasoning 事件
 * 关不掉（实测 summary=none / hide_agent_reasoning / effort=minimal 都无效），所以这只能是
 * 平台层的显示开关。后来思考片段被并进实时气泡那行"在动"的日志里，配置项随之退场 ——
 * 列留着不删（老库不做列重建的惯例，同 users 的 salt/hash），新代码一个字节都不碰它。
 */

ensureColumn('personas', 'showThinking', 'showThinking INTEGER NOT NULL DEFAULT 0');
// 技能"暂停"状态：老库里挂上就是启用，补列即可

ensureColumn('persona_skills', 'enabled', 'enabled INTEGER NOT NULL DEFAULT 1');

// 附加目录（JSON 数组）。主工作目录仍是 cwd；平台根由服务端自动附加，不用存这儿。

ensureColumn('personas', 'rootDirs', 'rootDirs TEXT');

/*
 * **岗位**（2026-10-17）：这人在团队里**是什么**，跟"他会干什么"（技能）是两件事。
 *   · 岗位：一个值、可空、自由文本（界面给建议列表）；技能可以有很多、能挂能摘。
 *   · 用途：看人时一眼分清、人工指派时辨认。**引擎不读它** —— 派活仍只认节点上点的名
 *     （见 workflows.assigneeFor；冒烟 smoke-personas.mjs 钉着这条）。
 */

ensureColumn('personas', 'role', 'role TEXT');

/*
 * **内置员工已拆除（2026-12-07）**：员工现在全部是专家库（`p-expert-*`），
 * 「出厂自带、删不掉」这个机制随 `builtin` 标记一并作废 —— 存量库把这一列直接删掉，
 * 新库也不会再建它。前端「内置 · 不可删」随之撤走。
 */

dropColumn('personas', 'builtin');

/*
 * **头像**（2026-10-22）：存的是**文件名**，不是图片二进制 —— 图片放 apps/web/avatars/ 里，
 * 由现成的静态路由服务。为什么坚决不存 base64/二进制进库：库和 WAL 会跟着图片膨胀，
 * 备份变慢、读写变毛；文件名（expert-hetao.png 这种）几字节就够。
 * 路由层只放行白名单后缀的纯文件名，防止借这个字段写路径。
 */

ensureColumn('personas', 'avatar', 'avatar TEXT');

/*
 * **部门**（2026-10-25）：组织架构里他属于哪个部门。跟岗位同一个口径：
 * 一个值、可空、自由文本（界面给建议列表），**只用于看人**（通讯录按部门分组），
 * 引擎不读它、派活也不读它。不建部门表、不做层级 —— 用户拍板的口径：
 * 「部门是给人看的，把人按部门分组」。
 */

ensureColumn('personas', 'department', 'department TEXT');

/*
 * 并发数（2026-10-24，参照同类产品的"每个虚拟员工可配并行任务数"）：
 * 这个人名下同时最多几个 run 在跑。null = 没配过，用默认值（见 store/personas.mjs
 * 的 PERSONA_DEFAULT_MAX_PARALLEL）；配了就按它，最高 PERSONA_MAX_PARALLEL。
 * 是**资源属性**不是身份属性 —— 派活那一刻现查员工记录取值，不进会话快照。
 */
ensureColumn('personas', 'maxParallel', 'maxParallel INTEGER');

/*
 * **岗位 key**（2026-11-11）：权限挂在内置岗位上，人是"被聘用到某个岗位"。
 *
 * 老库只有自由文本 `role`（「岗位 · 职责」两段）。这里补列并**一次性**把能认出来的
 * 文本映射成 key（映射表在 roles.mjs 的 legacyRoleKey）；认不出来的留 NULL
 * —— 没岗位 = 没有任何权限，界面提示重新选岗，**不猜**（猜错比空着危险）。
 * 幂等：只处理 roleKey 还是 NULL 的行；映射不上的下次启动再试（仍空、仍不猜）。
 * 权限判定不再读 role 文本，见 roles.can()。
 */
ensureColumn('personas', 'roleKey', 'roleKey TEXT');

function migratePersonaRoleKeys() {
  const rows = db.prepare('SELECT id, role FROM personas WHERE roleKey IS NULL').all();
  let n = 0;
  for (const r of rows) {
    const key = legacyRoleKey(r.role);
    if (!key) continue;
    db.prepare('UPDATE personas SET roleKey = ? WHERE id = ?').run(key, r.id);
    n += 1;
  }
  if (n) console.log(`[迁移] ${n} 位员工的岗位文本映射成内置岗位 key`);
}

migratePersonaRoleKeys();

/*
 * 这次运行**实际用的模型**：存生效的那个（员工绑的，或没绑时 CLI 自己的默认），
 * 不是员工表上的原始字段 —— 后者为空时这一列就空了，等于没记。解析见 models.effectiveModelOf。
 * 老记录的这一列是 NULL，界面按"没记"处理就行。
 */

ensureColumn('runs', 'model', 'model TEXT');

/*
 * 群聊带来的模型改动，全部是「加列/加表」，不动老数据：
 * - conversations 泛化成 thread：kind 区分 1:1 与群
 * - 消息要知道「是谁说的」：1:1 里 assistant 恒等于对方，群里必须记 personaId
 * - 运行要知道「谁跑的」
 */

ensureColumn('conversations', 'kind', "kind TEXT NOT NULL DEFAULT 'direct'");

ensureColumn('conversations', 'ownerPersonaId', 'ownerPersonaId TEXT');

ensureColumn('messages', 'personaId', 'personaId TEXT');

/* 附件清单（2026-10-23）：JSON 数组 [{name,size,mime,path,url}]，null = 没带附件。
   文件本体在 <dataDir>/uploads/<conversationId>/ 下，path 是给员工读的绝对路径，
   url 是界面回显用的 /api/files/... 地址。 */
ensureColumn('messages', 'atts', 'atts TEXT');

/* 结构化元数据（2026-10-24 卡票消息）：JSON 对象，null = 普通文本消息。
   现在只有一种：{type:'card', cardId} —— PM 建卡、卡片回执这类消息带上它，
   界面在气泡里画一张**卡票**（状态点 + 标题 + 执行人），点它直达任务卡详情页。
   text 照常写一句人话兜底：老视图 / 纯文本上下文（喂给 agent 的历史）不认 meta 也不丢信息。 */
ensureColumn('messages', 'meta', 'meta TEXT');

ensureColumn('runs', 'personaId', 'personaId TEXT');
/*
 * 这次执行是**哪一步流程**办的 —— 派活时就知道（dispatch 收到的 `taskId`），
 * 就顺手记下来，别等以后靠"回复里带没带标记"去反推：
 * 跑挂了、被中止、压根没产出回复的那些轮次，反推不出来，任务面板会把它们
 * 当成"聊天派活"（2026-10-14 踩过）。空 = 手动聊天的活。
 */

ensureColumn('runs', 'taskId', 'taskId TEXT');

/*
 * 群主的语义改过一次：
 *  - 老：ownerPersonaId 指一个 agent，没 @ 就找它
 *  - 新：ownerUserId 是**创建人**（人），assistantPersonaId 是**群助手**（agent），没 @ 找群助手
 * ownerPersonaId 保留作历史列，不再读。
 */

ensureColumn('conversations', 'ownerUserId', 'ownerUserId TEXT');

ensureColumn('conversations', 'assistantPersonaId', 'assistantPersonaId TEXT');

// 「从消息列表移除」用：只影响列表显示，不碰消息本身

ensureColumn('conversations', 'hiddenAt', 'hiddenAt TEXT');
// 「解散」用：群被解散的时间。跟 hiddenAt 的区别是**语义**——
// hiddenAt 是"先收起来，还能恢复"，dissolvedAt 是"这个群结束了"。

ensureColumn('conversations', 'dissolvedAt', 'dissolvedAt TEXT');

/*
 * 群 = **容器**，会话 = 容器里的一段（2026-10-20 用户要求「群也要能每次开新会话」）。
 *
 * 为什么要单独一张表：以前「一个群」就是 `conversations` 里的一行，群名/群助手/成员都挂在那行上；
 * 一旦允许一个群有多段会话，这些**群级**的属性就不能再挂在某一段会话上了（删掉那段，群就没了）。
 * 所以：
 *   · `groups`          —— 群的身份证：名字、群助手、解散时间（**不属于任何一段会话**）
 *   · `group_members`   —— 群的成员名单（群级，改一次对所有会话生效）
 *   · `conversations.groupId` —— 这段会话属于哪个群（NULL = 单聊 / 工单）
 * `thread_members` 仍然保留，作为**每段会话**的成员快照（dispatch 的 @ 人、没 @ 找群助手都读它）——
 * 建会话时从 group_members 拷一份，群改成员时同步到所有未解散的会话。
 */

db.exec(`
  CREATE TABLE IF NOT EXISTS groups (
    id                TEXT PRIMARY KEY,
    title             TEXT NOT NULL,
    assistantPersonaId TEXT,
    createdAt         TEXT NOT NULL,
    updatedAt         TEXT NOT NULL,
    dissolvedAt       TEXT
  );

  CREATE TABLE IF NOT EXISTS group_members (
    groupId   TEXT NOT NULL,
    personaId TEXT NOT NULL,
    joinedAt  TEXT NOT NULL,
    PRIMARY KEY (groupId, personaId)
  );
`);

// `conversations.groupId`：这段会话属于哪个群。空 = 不是群会话。

ensureColumn('conversations', 'groupId', 'groupId TEXT');

/*
 * `groups.projectId`：这个群挂在哪个项目上（2026-11-11 用户拍板「一项目一群 + 可空可换」）。
 *
 * 为什么要这一列：群里的活原本用成员各自的 cwd 跑，项目目录/看板卡归属全靠人自觉；
 * 挂上项目之后，群会话派活时把这个 projectId 当 `opts.projectId` 传下去（见 dispatch.mjs），
 * 上面那两样就全自动了。
 *
 * **可空**：不关联就是纯聊天群，行为与从前一字不差（不传 projectId）。
 * **一群最多一个项目、一个项目最多归一个群**：唯一性在写入口（routes/group.mjs）挡，
 * 不建唯一索引 —— 已解散的群会释放项目，SQLite 的部分索引条件写起来比一处校验更绕。
 */

ensureColumn('groups', 'projectId', 'projectId TEXT');

/*
 * 迁移老数据（幂等）：以前「群 = 一行 conversations」。
 * 对每个还没有 groupId 的群会话：
 *   ① 用它的 id 建一条 groups（群身份沿用原来的 id，所有已有引用都不变）；
 *   ② 把它的 thread_members 拷成 group_members（那是当时唯一的成员名单）；
 *   ③ 自己成为这个群的第一段会话（groupId = 自己的 id）。
 */

{
  const legacy = db
    .prepare("SELECT id, title, assistantPersonaId, createdAt, updatedAt, dissolvedAt FROM conversations WHERE kind = 'group' AND (groupId IS NULL OR groupId = '')")
    .all();
  if (legacy.length) {
    const insGroup = db.prepare(
      `INSERT OR IGNORE INTO groups (id, title, assistantPersonaId, createdAt, updatedAt, dissolvedAt)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    const copyMembers = db.prepare(
      `INSERT OR IGNORE INTO group_members (groupId, personaId, joinedAt)
       SELECT ?, personaId, joinedAt FROM thread_members WHERE threadId = ?`,
    );
    const setGid = db.prepare('UPDATE conversations SET groupId = ? WHERE id = ?');
    db.exec('BEGIN');
    try {
      for (const c of legacy) {
        insGroup.run(c.id, c.title, c.assistantPersonaId ?? null, c.createdAt, c.updatedAt, c.dissolvedAt ?? null);
        copyMembers.run(c.id, c.id);
        setGid.run(c.id, c.id);
      }
      db.exec('COMMIT');
      console.log(`[迁移] 群改成"群 + 多段会话"：处理了 ${legacy.length} 个老群`);
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
}

// 迁移老群：原来的 agent 群主 → 群助手；群主置为创建人

db.exec(`UPDATE conversations SET assistantPersonaId = ownerPersonaId
          WHERE kind = 'group' AND assistantPersonaId IS NULL AND ownerPersonaId IS NOT NULL`);

db.exec(`UPDATE conversations SET ownerUserId = 'local-user'
          WHERE kind = 'group' AND ownerUserId IS NULL`);

// 群不该带 personaId。曾经写成群助手，导致「点员工开对话」把群查了出来。

db.exec(`UPDATE conversations SET personaId = '' WHERE kind = 'group' AND personaId <> ''`);

// 回填：老数据里 assistant 的消息与运行都归属该会话的员工

db.exec(`UPDATE messages SET personaId = (SELECT c.personaId FROM conversations c WHERE c.id = messages.conversationId)
          WHERE personaId IS NULL AND role = 'assistant'`);

db.exec(`UPDATE runs SET personaId = (SELECT c.personaId FROM conversations c WHERE c.id = runs.conversationId)
          WHERE personaId IS NULL`);

// 回填：把老的 conversations.sessionId 搬进 member_sessions，水位线设到「已读到最新」

db.exec(`INSERT OR IGNORE INTO member_sessions (threadId, personaId, sessionId, lastSeenRowid)
         SELECT c.id, c.personaId, c.sessionId,
                (SELECT COALESCE(MAX(m.rowid), 0) FROM messages m WHERE m.conversationId = c.id)
           FROM conversations c
          WHERE c.sessionId IS NOT NULL AND c.kind = 'direct' AND c.personaId IS NOT NULL`);


export const newId = (prefix) => `${prefix}-${crypto.randomUUID().slice(0, 8)}`;

export const nowIso = () => new Date().toISOString();

/* --------------------------------------------------------------- 工作流 */

/*
 * OA 那套：**模板 → 实例 → 逐步执行**。
 * 三张表分开，是因为它们的生命周期完全不同：
 *   模板   —— 设计好的流程定义，改版时不动历史实例（实例的步骤是**开跑时拷下来的**）
 *   实例   —— 从模板起的一条流程（一次交付 / 一个需求）
 *   步骤   —— 每步的实时状态：谁在做、做到哪、多久没动
 *
 * ⚠️ 注意 `workflow_runs`（流程实例）和 `runs`（一次 agent 执行）是两个东西：
 *    步骤上的 `agentRunId` 指的是后者。别混。
 */

db.exec(`
  CREATE TABLE IF NOT EXISTS workflow_templates (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    steps       TEXT NOT NULL,
    builtIn     INTEGER NOT NULL DEFAULT 0,
    createdAt   TEXT NOT NULL,
    updatedAt   TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS workflow_runs (
    id          TEXT PRIMARY KEY,
    templateId  TEXT NOT NULL,
    title       TEXT NOT NULL,
    status      TEXT NOT NULL DEFAULT 'doing',
    currentStep INTEGER NOT NULL DEFAULT 0,
    note        TEXT,
    createdAt   TEXT NOT NULL,
    updatedAt   TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS workflow_steps (
    id                 TEXT PRIMARY KEY,
    runId              TEXT NOT NULL,
    idx                INTEGER NOT NULL,
    name               TEXT NOT NULL,
    detail             TEXT NOT NULL DEFAULT '',
    assigneePersonaId  TEXT,
    mode               TEXT NOT NULL DEFAULT 'confirm',
    status             TEXT NOT NULL DEFAULT 'todo',
    note               TEXT,
    conversationId     TEXT,
    agentRunId         TEXT,
    startedAt          TEXT,
    endedAt            TEXT,
    UNIQUE (runId, idx)
  );
`);

/*
 * 流程**任务**（v2）：引擎从"线性下一步"改成"按边跳转"之后，同一个节点会被**访问多次**
 * —— 测试不通过打回开发，就是第二次到「写代码」。所以：
 *
 *   · 实例只记**当前在哪个节点**（currentNodeId）
 *   · 每访问一次节点 = 一条任务（visit 从 1 开始）
 *   · 办理痕迹全在任务表上：谁办的、什么时候、通过了还是驳回了、产出是什么
 *
 * 旧表 workflow_steps 不再写入，只在迁移时读一次（见下面的 migrateWorkflowV1）。
 */

db.exec(`
  -- 一次性迁移的标记位（"这个迁移跑过了没有"）
  CREATE TABLE IF NOT EXISTS meta (
    key   TEXT PRIMARY KEY,
    value TEXT
  );

  CREATE TABLE IF NOT EXISTS workflow_tasks (
    id                 TEXT PRIMARY KEY,
    runId              TEXT NOT NULL,
    nodeId             TEXT NOT NULL,
    nodeName           TEXT NOT NULL,
    visit              INTEGER NOT NULL DEFAULT 1,
    detail             TEXT NOT NULL DEFAULT '',
    assigneePersonaId  TEXT,
    status             TEXT NOT NULL DEFAULT 'todo',
    decision           TEXT,
    note               TEXT,
    conversationId     TEXT,
    agentRunId         TEXT,
    startedAt          TEXT,
    endedAt            TEXT,
    UNIQUE (runId, nodeId, visit)
  );

  -- 每次 agent run 收尾 onAgentRunFinished 都按 agentRunId 反查这一条（无索引 = 全表扫）
  CREATE INDEX IF NOT EXISTS idx_workflow_tasks_agentrun ON workflow_tasks (agentRunId);
`);

/*
 * 订正一句**落在库里的**界面指引。
 *
 * 「没人可派」的 note 是**写的时候**拼好存下来的（见 workflows.mjs），不是读时算的，
 * 所以操作从流程底部搬进右侧「任务卡」之后，老步骤上那句"在下面的「指派给谁」里选"
 * 就指向了一个已经不存在的地方。这里就地订正，下次派人时本来就会写新的。
 * 幂等：改过之后 LIKE 匹配不到，重复启动不会再动。
 *
 * ⚠️ 必须放在 workflow_tasks 建表**之后** —— 放前面的话全新库上这张表还不存在，
 *    整个模块直接加载失败。
 */

db.exec(`UPDATE workflow_tasks
            SET note = REPLACE(note, '在下面的「指派给谁」里选一个人就能接着办', '点这一步的「任务卡」选一个人就能接着办')
          WHERE note LIKE '%在下面的「指派给谁」%'`);
/*
 * 上面那条订正的是**更早**的说法（「指派给谁」）。后来「任务卡」也撤了 ——
 * 它的内容全搬进了时间轴那一步的行里：改状态/改指派就是点「状态」「经办人」那两行本身。
 * 所以再串一条，把备注里那句"点「任务卡」"改成新的去处。
 *
 * 两条**都要留着**：旧库可能停在任意一代说法上，串起来才都能到最新。
 * 同样幂等（改过之后 LIKE 匹配不到，重复启动不再动）。
 */

db.exec(`UPDATE workflow_tasks
            SET note = REPLACE(note, '点这一步的「任务卡」选一个人就能接着办', '点上面「经办人」那儿选一个人就能接着办')
          WHERE note LIKE '%任务卡%'`);

/*
 * 流程步骤的状态更名（2026-10-17）：「待开始」这个叫法去掉了 —— 它和「待办」本来就是
 * 同一个意思（"到站了、还没开跑"），两个词并存只会让人问"差在哪"。
 * 老库里的存量行在这条 UPDATE 里一次性改过来；新库的建表默认值已经是「待办」。
 * 改完之后「待办」不再只是个记号：调度节拍会把停在待办的步骤自动派出去（见 workflows.retryPendingSteps）。
 * ⚠️ 必须放在 workflow_tasks 建表之后 —— 放前面的话全新库上这张表还不存在（前面那条订正踩过同一个坑）。
 */

for (const t of ['workflow_tasks', 'workflow_steps']) {
  db.prepare(`UPDATE ${t} SET status = 'todo' WHERE status = '待开始'`).run();
}

/*
 * 任务状态更名（2026-10-24 状态体系重设计）：「待确认」→「待验收」。
 * 为什么改：看板上「待人确认」和「停下等人」两列名字都带"等人"，谁也说不清差在哪。
 * 两者其实是两类等待 —— **干完了等验收**（正向，点个头就完成）和**出问题了等人拍板**
 * （异常，不给输入就永远停着）。名字把"等什么"说出来，两列才分得开：
 * 待验收 / 已阻塞（列名同步改，见 project-tasks.mjs 的 COLUMNS）。
 * 老库存量行一次性改过来；project_tasks 那张表的迁移在 store/projects.mjs（表在那边建）。
 */

for (const t of ['workflow_tasks', 'workflow_steps']) {
  db.prepare(`UPDATE ${t} SET status = 'review' WHERE status = '待确认'`).run();
}


ensureColumn('workflow_templates', 'nodes', 'nodes TEXT');

ensureColumn('workflow_templates', 'startNode', 'startNode TEXT');
// 发布：null = 草稿（只在工作流模块里编）；有值 = 已发布（工作台里能点开起流程）

ensureColumn('workflow_templates', 'publishedAt', 'publishedAt TEXT');
// 归档：null = 在清单里；有值 = 收起来了（模板不删、历史实例原样留着）
ensureColumn('workflow_templates', 'archivedAt', 'archivedAt TEXT');
// 自主交付：null/0 = 普通流程（人可逐步拍板）；1 = 自主模板（无 manual 节点，实例跑完/受阻自动汇报信箱）
ensureColumn('workflow_templates', 'autonomous', 'autonomous INTEGER DEFAULT 0');
// 场地：这个单子挂在哪个会话里跑（项目群 / 某个数字员工的会话）

ensureColumn('workflow_runs', 'threadId', 'threadId TEXT');
// 发起时填的「想法」：这段话就是发给第一个执行人的第一句，也是以后回头看的起因

ensureColumn('workflow_runs', 'intent', 'intent TEXT');

ensureColumn('workflow_runs', 'currentNodeId', 'currentNodeId TEXT');
/*
 * 一步的**执行结果**（2026-10-18）：`{ state, summary, artifacts[], error }` 的 JSON。
 *
 * 为什么不复用 `note`：note 是给列表一行用的、**存的时候就截到 160 字**；
 * 而产物（改了哪个文件）经常落在被截掉的后半段里 —— 前端再想拆也拆不出来。
 * 所以结果在 run 结束那一刻、拿**全文**拆好存这儿，界面照着渲染就行。
 */

ensureColumn('workflow_tasks', 'result', 'result TEXT');

/*
 * PR 审阅与授权合并（2026-10-23，docs/05-归档区/PRD-2026-10-23-PR审阅与授权合并.md）：
 *   · workflow_runs 记 prRepo/prNumber —— 实例要拿它写回值班卡、执行合并。
 *     放在 runs 上而不是重新建关联表：一条审阅实例就是一个 PR，1:1 的东西不配多一张表。
 *   · git_repos 的两列（绑定管理员 + 授权开关）在**建表之后**补，见下面 git_repos 那段 ——
 *     建表语句在本文件靠后，提前 ALTER 会「no such table」（第一次就踩了）。
 */
ensureColumn('workflow_runs', 'prRepo', 'prRepo TEXT');
ensureColumn('workflow_runs', 'prNumber', 'prNumber INTEGER');

/**
 * 补「开始节点」这个显式概念。
 *
 * 原来"谁是第一步"是靠 nodes 数组顺序**隐式**决定的，画布上也看不出来。
 * 现在模板单独记 startNode。老模板：
 *   · 把它第一个节点定为开始
 *   · 所有节点**右移 180**，给画布左边的「开始」腾位置
 * 只动坐标，名字/说明/连线一律不碰。
 */

function migrateAddStartNode() {
  const done = db.prepare("SELECT value FROM meta WHERE key = 'flow_start'").get();
  if (done) return;
  let n = 0;
  for (const t of db.prepare('SELECT * FROM workflow_templates').all()) {
    if (t.startNode) continue;
    let nodes;
    try {
      nodes = JSON.parse(t.nodes || t.steps || '[]');
    } catch {
      continue;
    }
    if (!Array.isArray(nodes) || !nodes.length) continue;
    const shifted = nodes.map((x) => ({ ...x, x: (Number.isFinite(x.x) ? x.x : 40) + 180 }));
    db.prepare('UPDATE workflow_templates SET nodes = ?, startNode = ? WHERE id = ?').run(
      JSON.stringify(shifted),
      nodes[0].id,
      t.id,
    );
    n++;
  }
  db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('flow_start', ?)").run(nowIso());
  if (n) console.log(`工作流：${n} 个模板补上了开始节点`);
}

/**
 * v1 → v2 迁移：把老的 steps 实例搬成 tasks。
 * 班底是单机产品，用户的流程实例可能只有几条 —— **宁可迁移也不删**。
 * 节点 id 用 `n{序号}`，和新内建模板的 id 对齐，所以迁移后还能继续往下走。
 */

function migrateWorkflowV1() {
  const done = db.prepare("SELECT value FROM meta WHERE key = 'workflow_v2'").get();
  if (done) return;
  const runs = db.prepare('SELECT id, currentStep FROM workflow_runs').all();
  for (const r of runs) {
    const steps = db.prepare('SELECT * FROM workflow_steps WHERE runId = ? ORDER BY idx').all(r.id);
    for (const s of steps) {
      db.prepare(
        `INSERT OR IGNORE INTO workflow_tasks
           (id, runId, nodeId, nodeName, visit, detail, assigneePersonaId, status, note, conversationId, agentRunId, startedAt, endedAt)
         VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        s.id, r.id, `n${s.idx + 1}`, s.name, s.detail ?? '', s.assigneePersonaId ?? null,
        s.status, s.note ?? null, s.conversationId ?? null, s.agentRunId ?? null, s.startedAt ?? null, s.endedAt ?? null,
      );
    }
    if (steps.length) {
      db.prepare('UPDATE workflow_runs SET currentNodeId = ? WHERE id = ?').run(`n${r.currentStep + 1}`, r.id);
    }
  }
  db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('workflow_v2', ?)").run(nowIso());
  if (runs.length) console.log(`工作流 v1→v2：迁移了 ${runs.length} 条流程实例`);
}

migrateWorkflowV1();

migrateAddStartNode();

/**
 * 会话级权限覆盖。
 *
 * 原来权限只挂在员工身上：想"波哥平时只读，这个会话给他完全权限"就表达不了。
 * 加一列 `conversations.sandbox`：**NULL = 跟随员工默认**，有值 = 只在这个会话里覆盖。
 * 派活时取 `会话 ?? 员工`（每次派活都重新读，所以改完下一轮就生效）。
 *
 * **手动收回**：用户明确要这个语义（不是"下一轮自动回落"）。为了防止忘记收回，
 * 前端会把"被覆盖"的会话显眼标出来。
 */

function migrateAddConversationSandbox() {
  ensureColumn('conversations', 'sandbox', 'sandbox TEXT');
}

migrateAddConversationSandbox();

/**
 * 状态名归到「确认族」：`待审批` → `待确认`（2026-10-24 状态重设计后最终名是「待验收」，
 * 这条迁移直接写最终名 —— 中间那句「待确认」在同一个启动里已被更早的更名迁移收走了，
 * 绕一道会在这两条之间留下一批错的「待确认」）。
 *
 * 为什么改：同一个东西界面上有四个说法 —— 节点开关（人工干预）、状态（待审批）、
 * 按钮（确认这一步完成）、提示（等你拍板）。节点开关现在统一叫「需要人工确认完成」，
 * 状态就跟着叫（现名「待验收」），按钮和提示本来就是"确认"。
 *
 * ⚠️ 有意思的是：库里**本来就有一条老数据叫「待确认」** —— 更早的版本用的就是这个名，
 *    后来被改成「待审批」。所以这次是**改回去**，那条老数据反而变成合法值了
 *    （之后又被上面那条更名迁移收成「待验收」）；要订正的是中间那批「待审批」。
 */

function migrateTaskStatusToConfirm() {
  const n = db.prepare("UPDATE workflow_tasks SET status = 'review' WHERE status = '待审批'").run();
  if (n.changes) console.log(`[迁移] ${n.changes} 条任务状态：待审批 → 待验收`);
}

migrateTaskStatusToConfirm();

/** 把会话的权限覆盖设成某个值；传 null / 空 = 收回，跟随员工默认 */

function migrateAddConversationModel() {
  ensureColumn('conversations', 'model', 'model TEXT');
}
migrateAddConversationModel();

/**
 * **工单会话**（2026-10-18）：流程的每一步、看板上的每张卡，各在自己的会话里跑。
 *
 * 为什么要有：原来流程和任务卡都派进员工唯一那条 1:1，于是
 *   ① 消息模块被自动派活淹没；② 忙判定是按会话算的 → 一个员工同一时刻只能干一件活。
 * 拆开之后：1:1 只做人和他的对话；每条流程 / 每张卡各一条工单会话（kind='exec'），
 * 自己的上下文、自己的执行槽。**并发由项目互斥 + 每人上限兜着**（见 dispatch.mjs）。
 *
 * `execScope` 是"这条工单是谁"：`wf:<流程实例 id>` / `task:<任务卡 id>`。
 * 同一张卡返工复用它 —— 上下文连续，但不会串到别的卡上。
 */

function migrateAddExecConversation() {
  ensureColumn('conversations', 'execScope', 'execScope TEXT');
  ensureColumn('conversations', 'projectId', 'projectId TEXT');
  // 这次执行在哪个项目里干活 —— 项目互斥（同一目录同时只跑一个）靠它判
  ensureColumn('runs', 'projectId', 'projectId TEXT');
  /*
   * 交付落款（2026-11-22，结构版本 15）：**必须在落库前从原文判**。
   * persistReply 会把首行/末行那个单独的 `[完成]` 剥掉（那是给平台的机器信号，不是给人看的标题），
   * 所以 messages 里事后判不出来 —— 2026-11-22 的回归量具就是这么把 4 条"写了 [完成]"读成
   * unclaimed 的。判据核对与回归量具现在都读这一列。
   */
  ensureColumn('runs', 'claim', 'claim TEXT');
}
migrateAddExecConversation();

db.exec(`
  CREATE TABLE IF NOT EXISTS node_tasks (
    id        TEXT PRIMARY KEY,
    nodeId    TEXT NOT NULL,
    kind      TEXT NOT NULL,
    family    TEXT NOT NULL,
    status    TEXT NOT NULL DEFAULT 'pending',
    output    TEXT NOT NULL DEFAULT '',
    createdAt TEXT NOT NULL,
    claimedAt TEXT,
    endedAt   TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_node_tasks_queue ON node_tasks (nodeId, status, createdAt);
`);

/*
 * 这一步的**参数**（现在只有"走镜像装"的那个前缀）。为什么单独一列而不是塞进 family：
 * `family` 是"做哪件事"，这一列是"怎么做" —— 混在一起，以后想加第二种参数就得改语义。
 * ⚠️ 它**不是命令**：节点拿到它之后，仍然只跑自己那张固定命令表里的命令（见 externals.commandFor）。
 */

ensureColumn('node_tasks', 'arg', 'arg TEXT');


/* 版本 11（2026-11-16）：额度功能退场 —— 限额不再有人读，老库的表也别留着占位置。 */
db.exec('DROP TABLE IF EXISTS quotas');

db.exec(`
  CREATE TABLE IF NOT EXISTS git_repos (
    id            TEXT PRIMARY KEY,
    fullName      TEXT NOT NULL UNIQUE,
    owner         TEXT NOT NULL,
    name          TEXT NOT NULL,
    isPrivate     INTEGER NOT NULL DEFAULT 0,
    defaultBranch TEXT,
    localPath     TEXT NOT NULL,
    language      TEXT,
    addedAt       TEXT NOT NULL,
    lastSyncAt    TEXT
  );
`);

/*
 * 仓库的**值班设置**（2026-10-23，PR 审阅与授权合并）——绑在仓库上不绑在人身上：
 * 巡检 / 审阅 / 合并都是按仓库发起的，「这个仓库的 PR 找谁看」自然长在仓库这一行上。
 *   · keeperPersonaId：值班管理员（数字员工）。空 = 没绑，行为与 2026-10-17 的巡检完全一致；
 *   · autoMerge：授权自动合并。**默认关** —— 不可逆操作的开头必须是"人来开"。
 */
ensureColumn('git_repos', 'keeperPersonaId', 'keeperPersonaId TEXT');
ensureColumn('git_repos', 'autoMerge', 'autoMerge INTEGER NOT NULL DEFAULT 0');
/*
 * requireGate（2026-11-24）：**默认 1 = 合并前等检查**（保持既有仓库行为不变）。
 * 只有明确关掉的仓库（没配 CI 的）才跳过 none 拦截，见前端 blockReason 与 PR 设置卡。
 */
ensureColumn('git_repos', 'requireGate', 'requireGate INTEGER NOT NULL DEFAULT 1');

/*
 * 仓库身份落库（2026-11-20 用户："idea 怎么做的，trae 怎么做的？如果我本地仓库改个名字
 * 是不是就找不到了？这显然不合理的吧"）。
 *
 *   · ghRef：GitHub API 认的 owner/name。接入时从 remote 解析一次就写死在这里；
 *     fullName 只当显示名，localPath 只是"代码现在放在哪"的指针 —— 三者不再互相顶替。
 *   · remoteUrl：接入时的远端地址。目录重定位（relocateRepo）拿它核对"新目录是不是同一个仓库"。
 *
 * 老库回填**不在这里做**：读 origin 要起 git 子进程，而 SQL 只归 store/ 管。
 * 回填在 git-repos.mjs 的 backfillRepoIdentity()，由 server.mjs 启动时调用（幂等）。
 */
ensureColumn('git_repos', 'ghRef', 'ghRef TEXT');
ensureColumn('git_repos', 'remoteUrl', 'remoteUrl TEXT');

/* 2026-11-20 用户："仓库管理员默认张坤、不允许改" —— 历史仓库的空值一次性补齐。
   幂等：只碰还空着的那几行。库里必须真是张坤，否则会出现"界面写着张坤、
   实际没绑所以不审"的假象（没绑 = 不派审 = 自动合并永远等不到触发）。 */
db.prepare(
  "UPDATE git_repos SET keeperPersonaId = 'p-expert-zhangkun' WHERE keeperPersonaId IS NULL OR keeperPersonaId = ''",
).run();


export function getMetaValue(key) {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key);
  return row?.value ?? null;
}


export function setMetaValue(key, value) {
  if (value === null || value === undefined) {
    db.prepare('DELETE FROM meta WHERE key = ?').run(key);
    return;
  }
  db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(key, String(value));
}

/* ---------------------------------------------------------------- 定时任务（2026-10-17） */
/*
 * 「隔一段时间自动做一件事」是第一等需求（PR 巡检是第一个用户），所以**先有调度器、再有巡检**：
 * 节拍（多久跑一次）、开关、上次结果都在这一张表里，动作本身在 `schedules.mjs` 的动作注册表里。
 *
 * 为什么存**间隔分钟**而不是 cron 表达式：Windows 上没有 cron，装一个 cron 解析器又违背零依赖；
 * 「间隔」只是七种重复方式（间隔/单次/每天/每周/每双周/每月/每年，对齐 WorkBuddy 自己的定时任务）
 * 里的一种，时间类的方式存「几点 / 星期几 / 几号 / 几月」，比 cron 表达式人一眼就懂。
 *
 * `config` 是 JSON（动作自己解释，比如 PR 巡检的仓库与落哪个项目）—— 调度核心不看它。
 * `lastRunAt` 不只是给人看的：**下次什么时候该跑**由它算（重启后天然接上，不另存 nextRunAt）。
 */

db.exec(`
  CREATE TABLE IF NOT EXISTS schedule_jobs (
    id           TEXT PRIMARY KEY,
    name         TEXT NOT NULL,
    action       TEXT NOT NULL,
    everyMinutes INTEGER NOT NULL,
    enabled      INTEGER NOT NULL DEFAULT 1,
    config       TEXT,
    lastRunAt    TEXT,
    lastStatus   TEXT,
    lastError    TEXT,
    lastSummary  TEXT,
    createdAt    TEXT NOT NULL,
    updatedAt    TEXT NOT NULL
  );
`);

/* 2026-10-17 晚：加「重复方式」。老库一列列 ALTER（列可能已存在），旧行全部归成 interval
 * —— everyMinutes 还在、语义不变，迁移完老任务照常按间隔跑。 */

for (const ddl of [
  "ALTER TABLE schedule_jobs ADD COLUMN repeat TEXT",
  "ALTER TABLE schedule_jobs ADD COLUMN atTime TEXT",
  "ALTER TABLE schedule_jobs ADD COLUMN weekday INTEGER",
  "ALTER TABLE schedule_jobs ADD COLUMN dayOfMonth INTEGER",
  "ALTER TABLE schedule_jobs ADD COLUMN month INTEGER",
  "ALTER TABLE schedule_jobs ADD COLUMN runAt TEXT",
]) {
  try {
    db.exec(ddl);
  } catch {
    /* 已有这列（重复启动），跳过 */
  }
}

db.prepare("UPDATE schedule_jobs SET repeat = 'interval' WHERE repeat IS NULL").run();


/*
 * 经验簿（2026-11-22，缺口①的最小版）：**跨会话**该记住的东西，落在库里，而不是留在某条 CLI 会话里。
 *
 * 只收两类，且都要求"能指回一件发生过的事"：
 *   · kind='repo'    这个团队的口径（"服务端改完必须重启""静态资源直读不用重启"…）
 *   · kind='pitfall' 这个人踩过的坑（平台核出来过：声称完成却没跑测试、报了没发生过的执行…）
 * **不记"聊过什么"** —— 聊天摘要是心理安慰，还占上下文；要细节去翻会话与 run_events。
 *
 * source 只有两种：'audit'（平台从核对结果里自动记的，带 runId 可回溯）与 'manual'（人显式记的）。
 * hits 是"这件事又被证实了几次"，不是点赞数 —— 淘汰的是 hits 低且最久没动的那些。
 */
db.exec(`
  CREATE TABLE IF NOT EXISTS persona_notes (
    id         TEXT PRIMARY KEY,
    personaId  TEXT NOT NULL,
    kind       TEXT NOT NULL,
    text       TEXT NOT NULL,
    source     TEXT NOT NULL DEFAULT 'manual',
    hits       INTEGER NOT NULL DEFAULT 1,
    evidence   TEXT,
    dedupe     TEXT NOT NULL,
    createdAt  TEXT NOT NULL,
    updatedAt  TEXT NOT NULL,
    UNIQUE (personaId, dedupe)
  );

  CREATE INDEX IF NOT EXISTS idx_persona_notes_persona ON persona_notes (personaId, kind, updatedAt DESC);
`);

/*
 * 长期记忆的事实层（2026-11-23，缺口①补完）：**平台自己从跑通的轮次里抽出来的事实**。
 *
 * 与 `persona_notes` 的分工：
 *   · 口径 / 坑（notes）是"人给的规矩"和"被核出来的错"，一句话一条；
 *   · 事实（facts）是"这个仓里怎么跑、常改哪儿"，来源是 `run_events` 里**真的发生过**的
 *     tool 事件 —— 验证命令、重启命令、改动集中的文件。不生成摘要，不猜意图。
 *
 * `scope` 是仓库根（小写、正斜杠），'' 表示不分仓库。没有 scope 的话，"这个仓用 npm test"
 * 会被带进另一个仓，比不记更坏 —— 注入时只认当前仓库 + 全局那批。
 * hits = 这件事在几轮里被重复证实（不是点赞数）；淘汰规则与经验簿一致。
 */
db.exec(`
  CREATE TABLE IF NOT EXISTS persona_facts (
    id         TEXT PRIMARY KEY,
    personaId  TEXT NOT NULL,
    scope      TEXT NOT NULL DEFAULT '',
    kind       TEXT NOT NULL,
    text       TEXT NOT NULL,
    source     TEXT NOT NULL DEFAULT 'audit',
    hits       INTEGER NOT NULL DEFAULT 1,
    evidence   TEXT,
    dedupe     TEXT NOT NULL,
    createdAt  TEXT NOT NULL,
    updatedAt  TEXT NOT NULL,
    UNIQUE (personaId, dedupe)
  );

  CREATE INDEX IF NOT EXISTS idx_persona_facts_persona ON persona_facts (personaId, scope, kind, updatedAt DESC);
`);

export function backupTo(file) {
  db.exec(`VACUUM INTO '${String(file).replace(/'/g, "''")}'`);
  return file;
}

/*
 * 2026-11-09：多机节点子系统彻底删除（用户拍板：无存量机）。
 * 建表语句已随 store/nodes.mjs 一起删掉，老库里的残留表在这里清掉 —— 幂等，没有就跳过：
 *   nodes        机器登记 / 心跳
 *   node_tokens  每节点令牌（含 scope）
 *   node_invites 一次性邀请码
 *   node_jobs    派给节点的运行队列
 *   node_paths   远程路径 ↔ 本机路径映射
 * `node_tasks` **不动**：本机软件商店一键安装仍走这张表（nodeId 恒为 'local'）。
 */
for (const t of ['nodes', 'node_tokens', 'node_invites', 'node_jobs', 'node_paths']) {
  db.exec(`DROP TABLE IF EXISTS ${t}`);
}

/*
 * 2026-11-07：本地账号凭据层与角色/菜单体系整体退场（账号挪到身份中枢，登录即全权）。
 * 这些表的建表语句随模块一起删掉了，老库里还躺着的副本在这里清掉 —— 幂等，没有就跳过：
 *   roles / role_menus / role_permissions   角色与菜单（授权改为「登录即全权」）
 *   user_otp / otp_challenges               TOTP 二段验证
 *   access_tokens / refresh_tokens          at_/rf_ 换票链（无真实消费者）
 * users 表里的死列（salt/hash/roleId/hasPassword 等）留着不读，不做重建。
 */
for (const t of [
  'roles',
  'role_menus',
  'role_permissions',
  'user_otp',
  'otp_challenges',
  'access_tokens',
  'refresh_tokens',
]) {
  db.exec(`DROP TABLE IF EXISTS ${t}`);
}

/*
 * 2026-11-08：历史「过程收起行」整体砍掉（用户："运行进度卡是落库了吗？感觉也没啥用"）。
 *
 * 回话消息的 `meta.progress` 是服务端收尾时摘的运行快照（2026-11-05 加），界面拿它画
 * 气泡顶上那行「✓ 意图 · N 步 · 用时 ▾」。现在渲染层和写入端都删了，老库里的副本
 * 没有任何读者，留着只是让"这条消息的 meta 里到底有什么"多一层要人猜的历史层。
 *
 * 幂等：没有 progress 的行一行都不碰；`json_remove` 之后只剩空对象的直接把 meta 置 NULL
 * （不然会留一堆 `'{}'`，读的时候还得判空）；meta 不是合法 JSON 的老脏行也跳过
 * （`json_valid` 护栏 —— json_remove 遇到坏 JSON 会直接抛，迁移不能因为一行脏数据中断）。
 */
function migrateDropMessageProgress() {
  const n = db
    .prepare(
      `UPDATE messages
          SET meta = CASE WHEN json_remove(meta, '$.progress') = '{}' THEN NULL
                          ELSE json_remove(meta, '$.progress') END
        WHERE meta IS NOT NULL
          AND json_valid(meta)
          AND json_extract(meta, '$.progress') IS NOT NULL`,
    )
    .run();
  if (n.changes) console.log(`[迁移] ${n.changes} 条回话消息清掉过程快照 meta.progress`);
}

migrateDropMessageProgress();

/*
 * **状态值统一成码**（2026-11-12，用户拍板"系统里永远只能有状态码，不能既有状态码又有其他"）。
 *
 * 之前状态的真身是中文（`project_tasks.status = '待办'`），同一个状态在别处又有 `todo` /
 * 数字等写法，接口/库/前端各认一套 —— 数字员工建卡连续 400 E2058 就是这么来的
 * （`??` 是被 shell 打烂的中文，`todo` 是模型猜的另一种写法）。现在码是唯一真身，
 * 中文退成 label（`store/status.mjs`）。这条迁移把**老库里已经落下的中文值**一次性换成码。
 *
 * 幂等：只有命中老中文值才改（改完再跑一次 changes=0）；认不出的值一根手指都不碰
 * —— 宁可留一条脏数据让人看见，也不要猜着改。
 */
function migrateStatusValuesToCodes() {
  // 几套词表的旧值并成一张表用：彼此没有"同一个词对应两个码"的冲突
  // （`失败`/`完成` 在任务态与运行态里落点一致），所以不必按列挑表。
  const legacy = {
    ...LEGACY_TASK_STATUS,
    ...LEGACY_RUN_STATUS,
    ...LEGACY_NODE_JOB_STATUS,
    ...LEGACY_WORKFLOW_RUN_STATUS,
  };
  const columns = [
    ['project_tasks', 'status'],
    ['workflow_tasks', 'status'],
    ['workflow_steps', 'status'], // 旧表（v1），只在迁移时还读得到
    ['workflow_runs', 'status'],
    ['runs', 'status'],
    ['conversations', 'status'],
    ['node_tasks', 'status'],
  ];
  let total = 0;
  const hasTable = (t) =>
    !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
  for (const [table, col] of columns) {
    // 有的表不归本文件建（`project_tasks` 在 store/projects.mjs）—— 全新库这时还没有它，
    // 那就没有老值可迁，跳过即可（别为了一条 UPDATE 去猜建表顺序）。
    if (!hasTable(table)) continue;
    const stmt = db.prepare(`UPDATE ${table} SET ${col} = ? WHERE ${col} = ?`);
    for (const [from, to] of Object.entries(legacy)) {
      total += Number(stmt.run(to, from).changes ?? 0);
    }
  }
  if (total) console.log(`[迁移] ${total} 条状态值：中文 → 码（idea / todo / doing / …）`);
}

migrateStatusValuesToCodes();

/*
 * 清掉内建流程旧名里的括号说明（2026-11-16，用户："去掉括号里的文案"）。
 *
 * 背景：出厂名「自主交付（自迭代，无人工拍板）」2026-11-16 简化成「自主交付」，
 * 但**已经发起的实例标题是发起那一刻的快照**，ensure 刷模板名管不到它 —— 老单子上
 * 还挂着那串括号。这里把存量标题里的 `（自迭代，无人工拍板）` 整段摘掉，改成新名，
 * 只动这几张表的标题列、只动恰好含这段的，别的括号（项目名、想法正文）一根手指不碰。
 *
 * 幂等：UPDATE 只命中含旧串的行，跑过一次就再无命中；新发起的实例本来就是新名。
 */
function migrateSelfDeliveryTitleSuffix() {
  const OLD = '自主交付（自迭代，无人工拍板）';
  const NEW = '自主交付';
  const targets = [
    ['conversations', 'title'],
    ['workflow_runs', 'title'],
    ['project_tasks', 'title'],
    ['notices', 'title'],
  ];
  const hasTable = (t) =>
    !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
  const like = `%${OLD}%`;
  let total = 0;
  for (const [table, col] of targets) {
    if (!hasTable(table)) continue;
    const rows = db.prepare(`SELECT rowid AS rid, ${col} AS v FROM ${table} WHERE ${col} LIKE ?`).all(like);
    const stmt = db.prepare(`UPDATE ${table} SET ${col} = ? WHERE rowid = ?`);
    for (const r of rows) {
      // JS 侧整段替换，避免 SQL 里拼中括号转义；只换这一处，其余原样
      const updated = String(r.v).split(OLD).join(NEW);
      if (updated !== r.v) total += Number(stmt.run(updated, r.rid).changes ?? 0);
    }
  }
  if (total) console.log(`[迁移] ${total} 条标题清掉「（自迭代，无人工拍板）」旧名后缀`);
}

migrateSelfDeliveryTitleSuffix();

/*
 * ------------------------------------------------------------------ 版本号落地
 *
 * 放在**全部建表与迁移之后**：走到这里说明这一代迁移确实跑完了，再盖章。
 * 只在真的变了时打印 —— 否则每次启动刷一行"0 → 1"，人就不看了。
 */
if (dbVersion < SCHEMA_VERSION) {
  db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`); // 常量整数，不是外部输入
  console.log(`[数据库] 结构版本 ${dbVersion} → ${SCHEMA_VERSION}`);
}
