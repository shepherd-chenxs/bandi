import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { dataDir, repoRoot } from './config.mjs';

/**
 * 连接器（connector）——「外面来的能力」在班底里的登记与接线。
 *
 * 为什么叫连接器、不叫插件：**市场来的能力不进班底进程**。
 * 班底只做两件事：
 *   ① 登记：它从哪来、要什么凭据、给哪些运行时用（这就是"账本"）
 *   ② 接线：把这条登记翻译成每个 agent CLI 能吃的启动参数
 * 代码在它自己的进程里跑，班底既不 import 它、也不监督它 —— 隔离是白捡的。
 * 代价：能力边界取决于 CLI 支持什么（各家怎么吃 MCP 不一样 ——
 * codex 走 `-c`、claude 走 `--mcp-config`，下面各写各的）。
 *
 * ⚠️ **接线与提示词必须同进退**（2026-11-13 实报）：`promptLines` 往员工首轮注入
 * "你有 ssh 连接器"的前提是 `resolve(family)` 真的生成了启动参数。账本上有、参数
 * 没生成（族没接、写文件失败），提示词就得缩回去 —— 不然模型会拿提示词去找一个
 * 不存在的工具，搜不到就下结论"没有远程通道"（马超的 claude 会话就是这么被
 * "有 ssh 连接器"的提示带偏的：mcp__* 里根本没有，ToolSearch 也搜不到）。
 *
 * 现在只有一种 kind：`mcp`（stdio / streamable-http）。
 * 以后要加别的 kind，在这里加一个 resolve 分支，
 * 存储形状和账本格式都不用动。
 */

/** 现在支持的 kind。写在这儿是为了界面能照着列"能装什么" */
export const KINDS = [
  { id: 'mcp', label: 'MCP server', note: '给数字员工接一个外部工具服务器（本地进程或远端 HTTP）' },
];

/**
 * id 规则：[A-Za-z0-9_-]{1,32} —— 按各运行时里最严的口径取的，
 * 这样同一个 id 谁都能用，不会出现"这边能用、那边装不上"。
 */
const SAFE_ID = /^[A-Za-z0-9_-]{1,32}$/;
export function isValidId(id) {
  return SAFE_ID.test(String(id ?? ''));
}

/** 账本路径。测试用 BANDI_CONNECTORS 指到临时文件，绝不碰真实账本 */
const bookFile = () => process.env.BANDI_CONNECTORS ?? path.join(dataDir, 'connectors.json');

/** 生成的连接器配置文件放这儿（内容寻址，不是用户数据，可以随时删） */
const patchDir = () => process.env.BANDI_CONNECTORS_DIR ?? path.join(dataDir, 'connectors');

/* ------------------------------------------------------------------ 读写 */

function readSaved() {
  try {
    const obj = JSON.parse(fs.readFileSync(bookFile(), 'utf8'));
    return obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : {};
  } catch {
    return {};
  }
}

function writeSaved(obj) {
  const f = bookFile();
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(obj, null, 2), 'utf8');
}

/** 只要 string/number/boolean 的值；其它类型一律当没写 */
function stringMap(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') out[String(k)] = String(v);
  }
  return out;
}

/** 值写成 `env:名字` 表示"引用环境变量"，不是字面量。凭据该走这条 */
const REF = /^env:([A-Za-z_][A-Za-z0-9_]*)$/;
const isRef = (v) => REF.test(String(v ?? ''));
const refName = (v) => REF.exec(String(v))[1];

/** 疑似密钥的键名：字面量写在这儿是要提醒的（见 warnings） */
const SECRET_KEY = /(TOKEN|SECRET|KEY|PASSWORD|PASSWD|CREDENTIAL)/i;

/* -------------------------------------------------------------- 规范化 */

/**
 * 本机前置检查（2026-12-01）：可选的一条命令行，**退出码 0 才算这台机器上有它**。
 *
 * 为什么要有：宝螺这种"独立安装的软件"，账本开着不代表本机装了。以前接线和提示词
 * 只看开关，没装也照样告诉模型"你有宝螺"，模型搜不到工具就下结论"没有这个能力"。
 * 有了 check，发活前先问一句，没有就这一轮不接线、也不注入提示词。
 *
 * 形状：`{ command, args?, timeoutMs? }`。不写就是"永远可用"，老连接器行为不变。
 */
function normalizeCheck(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const command = String(raw.command ?? '').trim();
  if (!command) return null;
  return {
    command,
    args: Array.isArray(raw.args) ? raw.args.map(String) : [],
    timeoutMs: Number(raw.timeoutMs) > 0 ? Number(raw.timeoutMs) : 5000,
  };
}

function normalize(id, raw = {}) {
  const transport = raw.transport === 'streamable-http' ? 'streamable-http' : 'stdio';
  const source = raw.source && typeof raw.source === 'object' ? raw.source : {};
  return {
    id,
    kind: 'mcp',
    label: String(raw.label ?? '').trim() || id,
    enabled: raw.enabled !== false,
    source: { kind: String(source.kind ?? 'local'), ref: String(source.ref ?? '') },
    transport,
    command: transport === 'stdio' ? String(raw.command ?? '').trim() : '',
    args: Array.isArray(raw.args) ? raw.args.map(String) : [],
    env: stringMap(raw.env),
    cwd: raw.cwd ? String(raw.cwd) : '',
    url: transport === 'streamable-http' ? String(raw.url ?? '').trim() : '',
    headers: transport === 'streamable-http' ? stringMap(raw.headers) : {},
    bearerTokenEnv: raw.bearerTokenEnv ? String(raw.bearerTokenEnv) : '',
    runtimes: Array.isArray(raw.runtimes) ? raw.runtimes.map(String).filter(Boolean) : [],
    failOnStartup: raw.failOnStartup === true,
    /* 本机前置（2026-12-01，可选）：发活前跑一次，没通过就这一轮不接线。见 normalizeCheck */
    check: normalizeCheck(raw.check),
    note: String(raw.note ?? ''),
    /* 实探到的工具名（2026-11-22）：卡片第三行要说明"接过来什么能力"，靠它。
       只由 probe 写回（setTools），用户配置里写不进来 —— 它是事实，不是声明。 */
    tools: Array.isArray(raw.tools) ? raw.tools.map(String).filter(Boolean) : [],
    /* 每个工具的一句话（2026-12-03）：`tools` 只有英文工具名，界面不能把它们摆给用户看；
       详情里要"列出来这 13 件事是什么"，靠 probe 时一并记下的 description。 */
    toolDocs: Array.isArray(raw.toolDocs)
      ? raw.toolDocs
          .filter((d) => d && typeof d === 'object' && d.name)
          .map((d) => ({ name: String(d.name), desc: String(d.desc ?? '').slice(0, 200) }))
      : [],
    /* 内置（2026-10-26）：出厂自带的连接器 —— 不进推荐清单、卸不掉（403）。
       走 normalize 是为了 saveEntry 合并时把标记保住（current 里带着就丢不了）。 */
    builtin: raw.builtin === true,
  };
}

/** 校验。返回错误文字（给用户看的一句话），通过则返回 null */
export function validate(entry) {
  if (!isValidId(entry.id)) {
    return '名字只能用字母、数字、下划线、连字符，1–32 位（起点不好看但这是两个 CLI 的交集）';
  }
  if (entry.transport === 'stdio') {
    if (!entry.command) return 'stdio 类型要填「可执行文件」（比如 node / npx / 某个 exe 的绝对路径）';
  } else {
    if (!entry.url) return 'streamable-http 类型要填端点 URL';
    if (!/^https?:\/\//.test(entry.url)) return 'URL 要以 http:// 或 https:// 开头';
  }
  return null;
}

/** 不拦人、但要说出来的事。装之前给用户看 */
export function warnings(entry) {
  const out = [];
  for (const [k, v] of Object.entries({ ...entry.env, ...entry.headers })) {
    if (SECRET_KEY.test(k) && !isRef(v)) {
      out.push(`${k} 看着像密钥，但是字面量：会写进生成的文件（codex 还会进命令行）。建议写成 env:环境变量名`);
    }
  }
  if (entry.transport === 'stdio' && isRef(entry.env?.PATH ?? '')) {
    out.push('PATH 不支持引用，别把整份环境抄进来');
  }
  return out;
}

/* ------------------------------------------------------------------ 账本 */

export function list() {
  const saved = readSaved();
  return Object.entries(saved)
    .filter(([id]) => isValidId(id))
    .map(([id, raw]) => normalize(id, raw))
    .sort((a, b) => a.id.localeCompare(b.id));
}

export function get(id) {
  return list().find((e) => e.id === id) ?? null;
}

/* 前置检查的短缓存：界面每次拉列表、每轮发活都会问一遍，60 秒内同一条不重复起进程。
   只按 check 的配置做指纹 —— 换了检查命令立刻失效，不会拿旧结论骗人。 */
const AVAIL_TTL = 60_000;
const availCache = new Map(); // id -> { at, fp, result }

/**
 * 这台机器上有没有它（2026-12-01）。
 *
 * 没有声明 `check` 的连接器永远算可用 —— 老账本一条都不用改。
 * 有声明就跑那条命令，**退出码 0 才算有**；失败把 stderr 的最后一句话留给界面。
 */
export function available(entry, { fresh = false } = {}) {
  const c = entry?.check;
  if (!c) return { ok: true };
  const fp = JSON.stringify(c);
  const hit = availCache.get(entry.id);
  /* `fresh`（2026-12-03）：**用户刚装了软件**、或者刚拨开关，要他此刻的真相。
     60 秒缓存只该省掉"进页/重画"那种没人主动发问的检查 —— 用它去回答
     "我刚装完，怎么还是未连接"，用户只会以为班底没长眼。 */
  if (!fresh && hit && hit.fp === fp && Date.now() - hit.at < AVAIL_TTL) return hit.result;

  let result;
  try {
    const l = launcher(c);
    execFileSync(l.command, l.args, {
      timeout: c.timeoutMs,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: childEnv(),
      encoding: 'utf8',
    });
    result = { ok: true };
  } catch (err) {
    /* 只用检查命令自己说的话（stderr）；它没说就回一句中文。
       err.message 是英文的 "Command failed: ..."，给用户看没意义。 */
    const said = String(err?.stderr ?? '').trim();
    result = { ok: false, reason: said.split('\n').filter(Boolean).pop() || '前置检查没通过' };
  }
  availCache.set(entry.id, { at: Date.now(), fp, result });
  return result;
}

/**
 * 打开它的**本机桌面窗口**（2026-12-03，宝螺第一例）。
 *
 * 连接器背后可能是一款独立安装的桌面软件（宝螺）。用户在详情里点「打开面板」，
 * 要的是"把那个软件的窗口叫出来"，**不是**再起一个 MCP 桥进程（那是无界面的）。
 *
 * 怎么找程序：跑它声明的 `check`（宝螺那条 `node bandi-baoluo.mjs --check` 的用途
 * 正是打印程序绝对路径），取最后一行。找不到就照实说，不猜路径。
 *
 * 起法：`detached` + `unref`，stdio 全忽略 —— 窗口是**它自己的**，班底退出/重启不该
 * 把它带走。**不带任何参数**：带上 bridge 参数就变成 MCP 桥（无窗口），正好是要避开的那条路。
 */
/**
 * 这台机器上**已经有它的窗口**了吗（2026-12-03 实测教训）。
 *
 * 宝螺这种 Electron 打包版没有单实例锁：直接 spawn 第二个 exe，会真的叠出第二个窗口
 * （实测点了「打开面板」，任务管理器里多出一个 9308 + 三个子进程，两个「宝螺」窗口）。
 * 用户按的是"把窗口叫出来"，不是"再开一个"。所以起之前先看有没有**可见的**窗口。
 *
 * 判据用 .NET 的 `MainWindowHandle`（2026-12-03 第二次修，见下），不再靠窗口标题：
 *   ① 第一版读 `tasklist /V` 的 Window Title，认为没窗口时那列是 `N/A`。
 *   ② 实际中文 Windows 写的是「**暂缺**」—— 于是"只有后台服务进程"被当成"窗口开着"，
 *      用户点了「打开面板」只收到一句"已经开着，去任务栏找"，可任务栏里根本没有它
 *      （2026-12-03 19:28 用户截图："他说宝螺开着，哪里开着了"）。实测那三个进程
 *      `MainWindowHandle` 全是 0，`tasklist` 三行标题全是「暂缺」。
 *   ③ 现在只认 MainWindowHandle ≠ 0：隐藏/离屏窗口（宝螺 --service 那个抖音窗口）不算，
 *      最小化的窗口算（它确实在那儿，叫到前面就行）。跟系统语言无关。
 * 拿不到结论（PowerShell 被拦/没有）就回落到 tasklist，并把各语言版的"无标题"都排除；
 * 两边都失败就当没开，照旧 spawn —— 宁可多重开一个，也别让"点了没反应"。
 */
function hasVisibleWindow(exePath) {
  if (process.platform !== 'win32') return false;
  const file = path.basename(String(exePath ?? ''));
  if (!file) return false;
  const name = file.replace(/\.exe$/i, '').replace(/[^\w.-]/g, '');   // 塞进 PowerShell 单引号串，先洗一遍
  if (!name) return false;
  try {
    const out = execFileSync('powershell', [
      '-NoProfile', '-NonInteractive', '-Command',
      `@(Get-Process -Name '${name}' -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 }).Count`,
    ], {
      timeout: 6000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
      encoding: 'utf8',
    });
    const n = Number(String(out).trim());
    if (Number.isFinite(n)) return n > 0;
  } catch { /* 走下面的 tasklist 兜底 */ }
  try {
    const out = execFileSync('tasklist', ['/FI', `IMAGENAME eq ${file}`, '/V', '/FO', 'CSV', '/NH'], {
      timeout: 4000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
      encoding: 'utf8',
    });
    /* CSV 列序：Image Name, PID, Session Name, Session#, Mem Usage, Status,
       User Name, CPU Time, Window Title —— 标题在第 9 列（索引 8）。
       "没有标题"的写法随语言变：英文 N/A、中文「暂缺」、繁体「不適用」…… 统一当空。 */
    const NO_TITLE = /^(n\/a|暂缺|不適用|不适用|-)$/i;
    return String(out).split(/\r?\n/).some((line) => {
      const cols = line.match(/"([^"]*)"/g) ?? [];
      const title = (cols[8] ?? '').replace(/"/g, '').trim();
      return title && !NO_TITLE.test(title);
    });
  } catch {
    return false;
  }
}

export async function openDesktopApp(entry) {
  const c = entry?.check;
  if (!c?.command) return { error: '这条连接器没写清它的程序在哪，打不开' };
  let out = '';
  try {
    const l = launcher(c);
    out = execFileSync(l.command, l.args, {
      timeout: c.timeoutMs ?? 8000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
      env: childEnv(),
      encoding: 'utf8',
    });
  } catch {
    return { error: '这台电脑上没找到它 —— 先装好再打开' };
  }
  const exe = String(out ?? '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean).pop() ?? '';
  if (!exe || !fs.existsSync(exe)) return { error: '没找到它的程序文件 —— 可能已经被卸掉了' };
  /* 已经开着就别再 spawn（它没有单实例锁，会叠出第二个窗口）—— 让它自己出来就好 */
  if (hasVisibleWindow(exe)) return { ok: true, already: true };
  /* 起的这一下要**把 Electron 的"节点模式"开关洗掉**（2026-12-03 实测）：
     若父进程环境里有 `ELECTRON_RUN_AS_NODE=1`（在 Electron 宿主里跑 node、或从某些 IDE/
     调试器里起的班底，都会有），spawn 出去的 Baoluo.exe 会把自己当普通 node 跑，
     读完命令行就静默退出 —— 任务管理器里看不到新进程，窗口更是没有，而我们还回"打开了"。
     `NODE_OPTIONS` 一并去掉：打包版 Electron 不认那些选项，会在 stderr 刷一句警告。
     这三个变量对"启动别人家的 GUI"没有意义，删掉最干净。 */
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_NO_ATTACH_CONSOLE;
  delete env.NODE_OPTIONS;
  try {
    const child = spawn(exe, [], { detached: true, stdio: 'ignore', windowsHide: false, env });
    child.on('error', () => { /* 起不来的话，下面那轮确认会照实报 */ });
    child.unref();
  } catch (err) {
    return { error: `打不开：${err?.message ?? err}` };
  }
  /* 起来之后**确认一眼窗口真的在**（2026-12-03 用户："他说宝螺开着，哪里开着了"）。
     这一步是"别撒谎"的兜底：spawn 成功只代表进程派发出去了 —— 上面那条 ELECTRON_RUN_AS_NODE
     的坑就是"派发成功、窗口没有、我们还回打开了"。等最多 4 秒（Electron 首帧通常 1–2 秒），
     看得到带窗口的进程才回 ok；看不到就说没起来，让人知道该去看安全软件/重装。 */
  for (let i = 0; i < 8; i += 1) {
    await new Promise((r) => setTimeout(r, 500));
    if (hasVisibleWindow(exe)) return { ok: true, opened: true };
  }
  return { error: '进程起来了，但没看到窗口 —— 可能被安全软件拦了，或它自己退了；再点一次看看' };
}

/** 新增或改一条。返回 { connector } 或 { error, warnings } */
export function saveEntry(id, patch = {}) {  if (!isValidId(id)) return { error: '名字只能用字母、数字、下划线、连字符，1–32 位' };

  const current = get(id);
  const merged = normalize(id, { ...(current ?? {}), ...patch, id });
  const err = validate(merged);
  if (err) return { error: err };

  const saved = readSaved();
  saved[id] = merged;
  writeSaved(saved);
  return { connector: merged, warnings: warnings(merged) };
}

export function setEnabled(id, enabled) {
  const current = get(id);
  if (!current) return { error: '没有这条连接器' };
  return saveEntry(id, { enabled: !!enabled });
}

/**
 * 把实探到的工具名记进账本（2026-11-22）。
 *
 * 只写 `tools` 这一个字段，不走 saveEntry —— 那条路要过 validate、还会把别的字段
 * 按 patch 重算一遍；这里只是记一个事实，不该有能力改动配置。
 * 卡片第三行「简述接过来的能力」就吃这个（旧的 note 是手写的，会过期）。
 */
export function setTools(id, tools, toolDocs = []) {
  const saved = readSaved();
  if (!saved[id]) return { ok: false };
  saved[id].tools = Array.isArray(tools) ? tools.map(String).filter(Boolean) : [];
  saved[id].toolDocs = (Array.isArray(toolDocs) ? toolDocs : [])
    .filter((d) => d && d.name)
    .map((d) => ({ name: String(d.name), desc: String(d.desc ?? '').slice(0, 200) }));
  writeSaved(saved);
  return { ok: true, tools: saved[id].tools, toolDocs: saved[id].toolDocs };
}


export function removeEntry(id) {
  const saved = readSaved();
  if (!(id in saved)) return { removed: false };
  if (saved[id]?.builtin === true) {
    return { error: 'builtin', message: '内置连接器不能卸载（随「工作台 → 研发 → 远程连接」出厂自带）' };
  }
  delete saved[id];
  writeSaved(saved);
  return { removed: true };
}

/** 给界面看的形状：只给 env/headers 的**键**和它是字面量还是引用，不回吐值 */
export function publicList() {
  return list().map((e) => {
    const av = available(e);
    return {
      id: e.id,
      kind: e.kind,
      label: e.label,
      enabled: e.enabled,
      source: e.source,
      transport: e.transport,
      command: e.command,
      args: e.args,
      cwd: e.cwd,
      url: e.url,
      // 一句话说明（2026-11-22：卡上要显示简述，之前没给，卡片只能退回完整命令路径）
      note: e.note,
      env: Object.entries(e.env).map(([k, v]) => ({ key: k, kind: isRef(v) ? 'ref' : 'literal' })),
      headers: Object.entries(e.headers).map(([k, v]) => ({ key: k, kind: isRef(v) ? 'ref' : 'literal' })),
      bearerTokenEnv: e.bearerTokenEnv,
      runtimes: e.runtimes,
      failOnStartup: e.failOnStartup,
      tools: e.tools,
      // 每个工具的一句话（2026-12-03）：详情里列"能做哪些事"，只给件数等于没说
      toolDocs: e.toolDocs,
      /* 本机到底有没有它（2026-12-01）：没装时界面要照实说，别让用户对着空卡猜 */
      available: av.ok,
      checkError: av.ok ? '' : (av.reason ?? ''),
      builtin: !!e.builtin,
      warnings: warnings(e),
    };
  });
}

/* -------------------------------------------------------- 怎么起这个进程 */

/* ---------------------------------------------------------------- 内置 */

/**
 * 内置连接器（2026-10-26）：随「工作台 → 研发 → 远程连接」出厂自带，**不进推荐清单**。
 *
 * 为什么内置：SSH 工具（列登记 / 取公钥 / 执行命令）和登记页面是一体的 ——
 * 登记表就是 ~/.bandi/servers.yaml，工具读的也是它。拆成"可装的扩展"只会
 * 出现"页面在、工具没装"（清单条目没人装）这种半吊子状态。
 *
 * 口径镜像内置员工（steward.ensureSteward）：启动时幂等 seed ——
 * 没有就落一条，有了只补 `builtin: true` 标记，**不改用户改过的其它字段**。
 * 卸载在 removeEntry / DELETE 路由两道闸拦死（403）。
 */
const BUILTIN_CONNECTORS = [
  {
    id: 'ssh',
    /*
     * `builtin: true` 必须写在定义里，不能只靠下面 ensure 的"补标记"分支兜
     * （2026-10-26 实踩）：全新数据目录第一次启动时走的是 `!cur` 那一支，
     * normalize 只看 def 有没有带这个字段 —— 没带就落到 false，于是 SSH 会以
     * "个人连接器"的身份出现在「设置 → 插件 → 个人 → 本机来源」里，
     * 要等**第二次**启动才被补成内置（用户真库因为重启过多次所以看不出来）。
     */
    builtin: true,
    label: '远程连接（SSH）',
    source: { kind: 'local', ref: 'apps/server/mcp/bandi-ssh.mjs' },
    transport: 'stdio',
    command: 'node',
    args: [path.join(repoRoot, 'apps', 'server', 'mcp', 'bandi-ssh.mjs')],
    enabled: true,
    note: '登记表默认只读；要让它自己登记/删除机器，给班底进程加环境变量 BANDI_SSH_ALLOW_WRITE=1。执行默认开着，BANDI_SSH_ALLOW_EXEC=0 可关。',
  },
];

/** 启动时调一次。返回这次动了哪些 id（幂等：都齐了就返回空数组） */
export function ensureBuiltinConnectors() {
  const saved = readSaved();
  const touched = [];
  for (const def of BUILTIN_CONNECTORS) {
    const cur = saved[def.id];
    if (!cur || typeof cur !== 'object') {
      const merged = normalize(def.id, def);
      const err = validate(merged);
      if (err) {
        // 定义是自己写的，写错了是我们的事 —— 说出来但别拦启动
        console.log(`内置连接器 ${def.id} 定义有问题（不影响启动）：${err}`);
        continue;
      }
      // 双保险：定义里忘写 builtin 也照样落成内置（首次启动就该是对的，别指望下一次）
      saved[def.id] = { ...merged, builtin: true };
      touched.push(def.id);
    } else if (cur.builtin !== true) {
      saved[def.id] = { ...cur, builtin: true };
      touched.push(def.id);
    }
  }
  if (touched.length) writeSaved(saved);
  return touched;
}

/**
 * 把账本里指向**旧安装目录**的本地脚本路径改回当前 repoRoot（2026-12-12 用户实报）。
 *
 * 为什么会有旧路径：catalog 的 `${repo}` 是在**安装那一刻**展开成绝对路径存进账本的
 * （见 catalog.mjs 的 substitute）。用户换安装目录重装（比如从
 * `%LOCALAPPDATA%\Programs\bandi-desktop` 换到 `D:\Program Files\bandi-desktop`）后，
 * 账本里还是老路径 —— 宝螺这类连接器的 check 就永远跑在一个不存在的文件上，
 * 表现同样是"装好了却不认"（与 PATH 里没有 node 是两个独立的坑，都会走到同一句提示）。
 *
 * 只动 `source.kind === 'local'` 且 ref 是仓库内相对路径（`apps/...`）的条目：
 * 这种条目的脚本一定在 repoRoot 下，路径可以安全重算。用户自己的脚本、远端 HTTP 一律不碰。
 * 幂等：路径已经对了就一个字节都不写。返回这次改了哪些 id。
 */
export function healLocalPaths() {
  const saved = readSaved();
  const moved = [];
  const norm = (s) => String(s ?? '').replace(/\\/g, '/');
  for (const [id, raw] of Object.entries(saved)) {
    if (!raw || typeof raw !== 'object') continue;
    const src = raw.source && typeof raw.source === 'object' ? raw.source : {};
    if (String(src.kind) !== 'local') continue;
    const ref = norm(src.ref);
    if (!ref.startsWith('apps/')) continue;
    const want = path.join(repoRoot, ...ref.split('/'));
    if (!fs.existsSync(want)) continue;
    /* 只改「是这个脚本、但目录不对」的那种参数；别人手写的相对参数原样留着 */
    const fixArgs = (list) =>
      Array.isArray(list)
        ? list.map((a) => {
            const s = norm(a);
            return s.endsWith(ref) && s !== norm(want) ? want : a;
          })
        : list;
    const next = { ...raw, args: fixArgs(raw.args) };
    if (raw.check && typeof raw.check === 'object') {
      next.check = { ...raw.check, args: fixArgs(raw.check.args) };
    }
    if (JSON.stringify(next) !== JSON.stringify(raw)) {
      saved[id] = next;
      moved.push(id);
    }
  }
  if (moved.length) writeSaved(saved);
  return moved;
}

/**
 * Windows 上 `npx` / `npm` 是 .cmd 垫片：直接起会 ENOENT —— Node 和 CLI 的 MCP 客户端
 * 都不会自己解析 PATHEXT（实测：spawn npx → ENOENT；cmd /c npx → 270ms 起来）。
 * 所以统一在这一处补一层 cmd /c，codex、claude、实探三条路都走它，不各写一遍。
 *
 * 绝对路径的 .exe 不动 —— 那条是实测最稳的形态。
 */
function launcher(entry) {
  const cmd = entry.command;
  if (process.platform !== 'win32') return { command: cmd, args: entry.args };
  const shell = process.env.ComSpec || 'cmd.exe';
  const ext = path.extname(cmd).toLowerCase();
  if (path.isAbsolute(cmd) && (ext === '.exe' || ext === '.com')) return { command: cmd, args: entry.args };
  return { command: shell, args: ['/c', cmd, ...entry.args] };
}

/**
 * 连接器子进程的环境：保证 `node` 一定解析得到（2026-12-12 用户实报「宝螺装了却没检测到」）。
 *
 * 为什么：桌面版自带 node（安装目录里那份），但它**不在系统 PATH 上**；而连接器的
 * check / 启动命令写的就是 `node`（见 apps/server/catalog/connectors.json）。GUI 双击起的班底，
 * PATH 是 Explorer 那份（没有 node），`cmd /c node …` 直接回「'node' 不是内部或外部命令」
 * —— check 失败，界面上就成了"装了也显示未安装/未连接"。
 *
 * 做法与 `agentEnv()`（git-repos.mjs）同一条口径：把我们自己的 node 目录排在最前，
 * 只影响班底派出去的子进程，不动系统环境。
 */
function childEnv() {
  const env = { ...process.env };
  const dir = path.dirname(process.execPath);
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  const cur = env[key] ?? '';
  const same = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
  if (!cur.split(path.delimiter).some((d) => d && same(d, dir))) {
    env[key] = cur ? `${dir}${path.delimiter}${cur}` : dir;
  }
  return env;
}

/* ------------------------------------------------------------ 接线：codex */

/** TOML 字符串：反斜杠要翻倍，否则 Windows 路径会被 TOML 吃掉（与 codex.mjs 同一套写法） */
const tomlString = (s) => '"' + String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';

/**
 * codex：一切走 `-c key=value`（它本来就是这么收 writable_roots 的）。
 * 两处不对称，都记进 notes，不假装支持：
 *   · `env` 里 `env:NAME` 这种引用 **没法表达** —— TOML 里没有表达式，硬要支持就得把密钥内联进命令行，
 *     那是拿密钥换功能，不干。等下一步写 CODEX_HOME 的 profile 文件再补。
 *   · `cwd` / `headers` codex 的 MCP 配置不吃。
 */
function codexArgs(entries, notes) {
  const args = [];
  for (const e of entries) {
    const base = `mcp_servers.${e.id}`;
    if (e.transport === 'stdio') {
      const l = launcher(e);
      args.push('-c', `${base}.command=${tomlString(l.command)}`);
      if (l.args.length) args.push('-c', `${base}.args=[${l.args.map(tomlString).join(',')}]`);
      const literal = {};
      const dropped = [];
      for (const [k, v] of Object.entries(e.env)) {
        if (isRef(v)) dropped.push(k);
        else literal[k] = v;
      }
      if (Object.keys(literal).length) {
        args.push(
          '-c',
          `${base}.env={${Object.entries(literal).map(([k, v]) => `${tomlString(k)}=${tomlString(v)}`).join(',')}}`,
        );
      }
      if (dropped.length) {
        notes.push(`${e.id}：codex 不支持环境变量引用（${dropped.join('、')}），这层没接`);
      }
      if (e.cwd) notes.push(`${e.id}：codex 的 MCP 配置不吃 cwd，已跳过`);
    } else {
      args.push('-c', `${base}.url=${tomlString(e.url)}`);
      if (e.bearerTokenEnv) args.push('-c', `${base}.bearer_token_env_var=${tomlString(e.bearerTokenEnv)}`);
      if (Object.keys(e.headers).length) {
        notes.push(`${e.id}：codex 的 MCP 配置没有 headers，已跳过（用 bearerTokenEnv）`);
      }
    }
  }
  return args;
}

/* ------------------------------------------------------------ 接线：claude */

/**
 * claude：走 `--mcp-config <文件>`（官方口子：一个 JSON，根键 `mcpServers`）。
 *
 * 整份配置落一个**内容寻址**的文件，不碰用户自己的
 * `~/.claude.json` —— 用户在 claude 里自己配的 MCP 照常加载，这份是叠上去的
 * （**不加** `--strict-mcp-config`，那是"只用这一份"的开关，替用户做减法的事不干）。
 *
 * `env:NAME` 引用在这里只能写字面量（claude 不会帮我们解 `!!js` 那种
 * "引用留在文件里、运行时才解析"的写法），所以**从本进程环境解析后落字面量** ——
 * 密钥会进生成的文件（在班底数据目录里、不进 shell 历史与命令行，比 codex 内联进
 * 命令行好一点，但仍然落盘，这点不藏着）。
 *   · 引用的变量本进程没有 → 丢掉这个键。`resolve()` 顶上已经对缺引用统一记了
 *     note（"引用了环境变量 X，但当前进程环境里没有它"），这里不重复说。
 */
function renderClaudeConfig(entries, notes) {
  const servers = {};
  for (const e of entries) {
    const resolveRef = (v) => (isRef(v) ? process.env[refName(v)] : v);
    if (e.transport === 'stdio') {
      const l = launcher(e);
      const server = { command: l.command };
      if (l.args.length) server.args = l.args;
      if (e.cwd) notes.push(`${e.id}：claude 的 MCP 配置不吃 cwd，已跳过`);
      const env = {};
      for (const [k, v] of Object.entries(e.env)) {
        const val = resolveRef(v);
        if (val !== undefined && val !== '') env[k] = String(val);
      }
      if (Object.keys(env).length) server.env = env;
      servers[e.id] = server;
    } else {
      const server = { type: 'http', url: e.url };
      const headers = {};
      for (const [k, v] of Object.entries(e.headers)) {
        const val = resolveRef(v);
        if (val !== undefined && val !== '') headers[k] = String(val);
      }
      // bearerTokenEnv：claude 的 mcp 配置没有 bearer_token_env_var 这个概念
      //（那是 codex 的），等价物是 Authorization 头 —— 解析得出来就替它带上
      if (e.bearerTokenEnv && process.env[e.bearerTokenEnv]) {
        headers.Authorization = `Bearer ${process.env[e.bearerTokenEnv]}`;
      }
      if (Object.keys(headers).length) server.headers = headers;
      servers[e.id] = server;
    }
  }
  return JSON.stringify({ mcpServers: servers }, null, 2) + '\n';
}

/** 内容寻址写法：同内容只写一次，运行期不互相踩 */
function writeClaudeConfig(entries, notes) {
  const json = renderClaudeConfig(entries, notes);
  const hash = crypto.createHash('sha1').update(json).digest('hex').slice(0, 12);
  const dir = patchDir();
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `claude-mcp-${hash}.json`);
  if (!fs.existsSync(file)) fs.writeFileSync(file, json, 'utf8');
  return file;
}

/* ------------------------------------------------------------------ 实探 */

/** 探针结果短缓存（60s）：卡片要显示版本号后会反复探，别每次都拉起进程。只缓存成功。 */
const probeCache = new Map(); // id -> { at, data }
const PROBE_TTL = 60_000;

/**
 * 实探一条连接器：真把它拉起来，走一遍 MCP 握手，把工具名单拿回来。
 * 装完能不能用，点一下就知道 —— 跟运行时管理里的「探测版本」是同一个心思。
 *
 * 只做 stdio。http 那条要引第三方 MCP 客户端，先不做，如实报出来。
 */
/**
 * 结束一次探测拉起的进程。
 *
 * 探测是两级结构：`cmd.exe /c node <启动器>`，启动器再去 spawn 被探测的软件本身
 * （宝螺、SSH 桥…）。Windows 上 `child.kill()` 只作用于**直接子进程**，孙进程会
 * 活下来变成孤儿 —— 2026-12-03 的实报就是这样：宝螺那侧每次失败留下一个完整
 * 窗口进程，用户机器上累积到 56 个，占内存还占着端口。
 *
 * 所以失败时用 `taskkill /T /F` 连整棵树一起收；成功时只轻轻收掉启动器，
 * 因为被调用方按设计是常驻的（宝螺的 headless 服务就常驻在 8765）。
 */
function killChildTree(child, keepGrandchildren) {
  if (!child?.pid) return;
  if (!keepGrandchildren && process.platform === 'win32') {
    try {
      execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
        timeout: 5000,
      });
      return; // 整棵都收了，不用再 kill
    } catch {
      /* taskkill 被拦或进程已退 —— 退回下面那刀 */
    }
  }
  try {
    child.kill();
  } catch {
    /* 已经退了 */
  }
}

export function probe(id, { timeoutMs = 20000, force = false } = {}) {
  const e = get(id);
  if (!e) return Promise.resolve({ ok: false, error: '没有这条连接器' });
  if (e.transport !== 'stdio') {
    return Promise.resolve({ ok: false, error: '只探得了 stdio 类型；http 类型的探测还没做' });
  }
  /* 本机前置没通过（2026-12-01）：不用起进程，直接把原因给界面 —— 比干等 20 秒强。
     但**缓存说"没装"不算数**（2026-12-03）：用户装完软件回来，缓存里还压着一分钟前的
     结论，拿它挡人就等于"装完还是不认"。所以命中失败结论时再 fresh 核一遍（跑一次
     check，几十毫秒），核完结果自身会写回缓存，后面就一致了。`force` 更是直接 fresh。 */
  let av = available(e, { fresh: force });
  if (!av.ok && !force) av = available(e, { fresh: true });
  if (!av.ok) return Promise.resolve({ ok: false, available: false, error: av.reason || '本机没找到它' });
  // 探针结果短缓存（2026-11-22）：连接器卡片要显示版本号后会反复探 —— 60s 内同一条
  // 直接回缓存，不重复拉起进程。只缓存成功；失败下次照常真探。
  //
  // `force`（2026-12-03）：**用户刚拨开开关**时必须真连一次 —— 他要的是"现在通不通"，
  // 不是"一分钟前通不通"。缓存只该省掉进页/重画那类"没人主动发问"的探测。
  const hit = probeCache.get(id);
  if (!force && hit && Date.now() - hit.at < PROBE_TTL) return Promise.resolve(hit.data);

  // 引用型凭据：从**本进程**的环境解析（子进程也是这么继承的）。缺了直接说，别等它起不来
  const env = childEnv();
  const missing = [];
  for (const [k, v] of Object.entries(e.env)) {
    if (isRef(v)) {
      const name = refName(v);
      if (process.env[name] === undefined) missing.push(name);
      else env[k] = process.env[name];
    } else {
      env[k] = v;
    }
  }
  if (missing.length) return Promise.resolve({ ok: false, error: `缺环境变量：${missing.join('、')}` });

  return new Promise((resolve) => {
    let settled = false;
    let err = '';
    let buf = '';
    const l = launcher(e);
    const child = spawn(l.command, l.args, {
      cwd: e.cwd || undefined,
      env,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const done = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      /* 收尾分两种，不要一律 child.kill()（2026-12-03 修）：
         · 成功 —— 只收启动器（桥）本身。它拉起来的**服务进程要留着常驻**，
           收掉就得每次重起；桥下次会先探端口，发现已在就直接复用。
         · 失败 —— 连整棵进程树一起收。Windows 上 child.kill() 只管得到直接子进程
           （cmd.exe），启动器再 spawn 出去的孙进程会变成孤儿：宝螺就是这么在用户
           机器上堆到 56 个进程的 —— 每点一次「连接」多一个窗口，永不退出。 */
      killChildTree(child, result.ok);
      if (result.ok) probeCache.set(id, { at: Date.now(), data: result });
      resolve({ ...result, command: `${l.command} ${l.args.join(' ')}`.trim() });
    };

    const send = (msg) => child.stdin.write(JSON.stringify(msg) + '\n');
    const timer = setTimeout(() => done({ ok: false, error: `${timeoutMs / 1000}s 没握上手`, stderr: err.trim() }), timeoutMs);

    child.on('error', (e2) => done({ ok: false, error: `起不来：${e2.message}` }));
    /* 启动器早退（2026-12-01）：比如宝螺没装，启动器写完一句人话就 exit 1。
       不接这个事件的话要白等满 20 秒才报"没握上手"，原因还被埋在 stderr 里。 */
    child.on('exit', (code, signal) => {
      if (settled) return;
      const tail = err.trim().split('\n').filter(Boolean).pop();
      done({ ok: false, error: tail || `进程退出了（${code ?? signal ?? '?'}）`, stderr: err.trim() });
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (c) => (err += c));
    child.stdout.setEncoding('utf8');
    // serverInfo 在 **initialize**（id=1）的响应里 —— tools/list 的响应没有这个键，
    // 从那儿取永远是 null（2026-11-22 显示版本号时实踩）
    let handshakeInfo = null;
    child.stdout.on('data', (chunk) => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (msg.id === 1 && msg.result) {
          handshakeInfo = msg.result.serverInfo ?? null;
          send({ jsonrpc: '2.0', method: 'notifications/initialized' });
          send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
        } else if (msg.id === 1 && msg.error) {
          done({ ok: false, error: `握手被拒：${msg.error.message}` });
        } else if (msg.id === 2) {
          const listed = Array.isArray(msg.result?.tools) ? msg.result.tools : [];
          /* 名字 + 一句话（2026-12-03）：只记名字，界面就只能报"13 件事"，用户问"哪 13 件"没法答。
             description 是连接器自己写的，照抄；截断只为别把整份说明书塞进账本。 */
          const tools = listed.map((t) => String(t?.name ?? '')).filter(Boolean);
          const toolDocs = listed
            .filter((t) => t?.name)
            .map((t) => ({ name: String(t.name), desc: String(t.description ?? '').replace(/\s+/g, ' ').trim().slice(0, 200) }));
          /* 握上手 = 它确实在这台机器上：顺手把前置检查的缓存改成「有」，
             免得下一次拉列表又回一句「没装」（那是 60s 前的旧结论，跟眼前的事实相反）。 */
          if (e.check) availCache.set(e.id, { at: Date.now(), fp: JSON.stringify(e.check), result: { ok: true } });
          done({ ok: true, available: true, tools, toolDocs, serverInfo: handshakeInfo });
        }
      }
    });

    // 先看它自己报什么版本，我们就回什么版本
    send({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'bandi', version: '0.1.0' } },
    });
  });
}

/* ---------------------------------------------------------------- 对外接口 */

/**
 * 首轮注入给模型的那几行。
 *
 * 为什么必须有一段提示词：codex 把外部工具放在 **tool_search 后面**，不在预置工具列表里 ——
 * 实测里模型会直接说"没有 echo 工具"。不告诉它去搜，"装上了"就只是账本上的一行。
 * claude 那边工具是直接列出来的（开了 tool_search 时会延迟暴露），
 * 命名都是 mcp__<连接器>__<工具>，所以只提一句。
 *
 * ⚠️ 以 **resolve 的结果**为准，不看账本开关：args 真的生成了才算"这轮有连接器"。
 * 2026-11-13 实报：claude 族还没接线时，这里照注入"你有 ssh 连接器"，模型拿着提示
 * 去 mcp__* 里找、ToolSearch 里搜，搜不到就下结论"没有远程通道" —— 提示词在骗它。
 */
export function promptLines(family) {
  // 闸门看 resolve（参数真生成了才算接线成功）；名单也用 resolve 的 active ——
  // 2026-12-01 起 resolve 会把"本机没装"的条目剔掉，这里再读 activeFor 就又会把
  // 没接线的连接器说成"你有"，前功尽弃。
  const wiring = resolve(family);
  if (!wiring.args.length) return [];
  const all = list();
  const active = wiring.active.map((id) => all.find((e) => e.id === id)).filter(Boolean);
  if (!active.length) return [];
  const example = active[0].id;
  const how =
    family === 'codex'
      ? `要用它们时，先用 tool_search 按关键字搜（比如 \`${example}\`），找到再调用 —— 没搜到之前，不要说"没有这个工具"。`
      : '工具名形如 mcp__<连接器名>__<工具名>；参数照工具自己的定义填。';
  return [...active.map((e) => `- ${e.id}：${e.label}`), how];
}

/**
 * 给一次运行算出"要往 CLI 参数里加什么"。
 *
 * @param family 协议族（codex / claude）—— 按族算，因为同一族的多个实例共用一套命令行
 * @returns {{args:string[], files:string[], active:string[], notes:string[]}}
 *   失败不抛：接不上就记 notes，运行照跑（连接器坏了不该让人连话都说不了）
 */
export function resolve(family) {
  const out = { args: [], files: [], active: [], notes: [] };
  const enabled = list().filter((e) => e.enabled && (!e.runtimes.length || e.runtimes.includes(family)));
  if (!enabled.length) return out;

  /* 本机前置（2026-12-01）：没装就不生成参数、也不进 active —— 提示词跟着缩回去。
     账本和开关原样保留，装好之后下一轮自动恢复接线。 */
  const entries = [];
  for (const e of enabled) {
    const av = available(e);
    if (!av.ok) {
      out.notes.push(`${e.id}：本机没找到它（${av.reason || '前置检查没通过'}），这次没接线`);
      continue;
    }
    entries.push(e);
  }
  if (!entries.length) return out;

  out.active = entries.map((e) => e.id);

  // 引用型凭据要由**本进程**的环境提供（子进程继承它）。缺了的话整条激活会失败，
  // 报的是一句莫名的配置错误 —— 在这儿先说清楚，别让人对着一条莫名的警告猜。
  for (const e of entries) {
    for (const [k, v] of Object.entries({ ...e.env, ...e.headers })) {
      if (isRef(v) && process.env[refName(v)] === undefined) {
        out.notes.push(`${e.id}：${k} 引用了环境变量 ${refName(v)}，但当前进程环境里没有它`);
      }
    }
  }

  try {
    if (family === 'codex') {
      out.args = codexArgs(entries, out.notes);
    } else if (family === 'claude') {
      // 2026-11-13 接上（此前一直走上面的"还没接"分支）：马超在 claude 上搜不到
      // mcp__ssh__* 就是这一行缺了 —— 连接器账本开着、提示词也注入了，工具却没挂
      const file = writeClaudeConfig(entries, out.notes);
      out.files = [file];
      out.args = ['--mcp-config', file];
    } else {
      out.notes.push(`协议族 ${family} 还没接连接器，${entries.length} 条登记这次没生效`);
    }
  } catch (err) {
    out.args = [];
    out.files = [];
    out.notes.push(`连接器接线失败：${String(err?.message ?? err)}`);
  }
  return out;
}
