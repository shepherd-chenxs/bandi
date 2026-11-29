import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { dataDir } from './config.mjs';
import { EXTERNALS, entryIn, portOpen, sourceCandidates } from './externals.mjs';

/**
 * 「可托管」外部件的起停（2026-11-29）。
 *
 * ── 口径（用户 2026-11-29 定，别自作主张加戏）───────────────────────
 *   · **开** = 班底启动时把它拉起来（就这一件事，没有"守护"）
 *   · **关** = 不拉，界面显示"已关闭"
 *   · **崩了** = 班底不管 —— 不重启、不换备用源。用户原话："不希望做成这种强绑定关系，
 *     我只是想做成一个开关。"
 *   · 所以这里**没有**看门狗、没有指数退避、没有健康检查循环。谁要加，先回来看这三行。
 *
 * ── 为什么是"班底起的"才算数 ──────────────────────────────────────
 * 用户完全可能自己开着一个（跑 `npm run start:standalone`、或者开着桌面版）。那时端口
 * 已经通了，班底**不该再拉第二份** —— 它自己有 `service.lock`，硬拉只会在日志里刷
 * 一堆 EEXIST。所以 start 先探端口：通了就记"别人起的、在跑"，停了也不去杀它。
 * 只有**我们自己 spawn 出来的**才在 shutdown 时收掉（`procs` 里记着）。
 *
 * ── 账本 ────────────────────────────────────────────────────────
 * `data/externals.json`：`{ "<id>": { "enabled": true, "dir": "D:\\…\\token-station" } }`
 * 只存**用户的选择**（开关、目录）。pid 只活在内存里 —— 落盘的话，进程重启后那个 pid
 * 可能是别人的，一杀就是误杀。
 */

/** 账本路径。测试用 BANDI_EXTERNALS 指到临时文件，绝不碰真实账本（同 connectors 的做法） */
const bookFile = () => process.env.BANDI_EXTERNALS ?? path.join(dataDir, 'externals.json');

/** 日志目录：每个外部件一份，落在数据目录下（与 server.log 同一个地方，排查时不用满机找） */
const logsDir = () => path.join(dataDir, 'logs');

/** 我们自己 spawn 出来的那些：id → { child, pid, since }。**只在内存**，见文件头 */
const procs = new Map();

/** 最近一次失败原因，只活在内存里 —— 界面上"为什么没起来"要有个可读的答案 */
const errors = new Map();

/* ------------------------------------------------------------------ 账本 */

function readBook() {
  try {
    const obj = JSON.parse(fs.readFileSync(bookFile(), 'utf8'));
    return obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : {};
  } catch {
    return {};
  }
}

function writeBook(obj) {
  const file = bookFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(obj, null, 2)}\n`, 'utf8');
}

/** 可托管的外部件 id（表里有 `manage` 的那些） */
export function manageableIds() {
  return Object.values(EXTERNALS)
    .filter((e) => e?.manage)
    .map((e) => e.id);
}

/* ------------------------------------------------------- 运行体在哪儿 */

/**
 * 定这个外部件的源码目录。
 *
 * 顺序：账本里配的（用户选过就别猜了）→ `sourceCandidates()` 的常见位置。
 * 都没有就返回 null —— 调用方要**照实说"还没配目录"**，别报一个含糊的"启动失败"。
 */
export function resolveDir(id) {
  const saved = String(readBook()[id]?.dir ?? '').trim();
  if (saved) {
    const abs = path.resolve(saved);
    if (entryIn(id, abs)) return abs;
  }
  for (const d of sourceCandidates(id)) {
    if (entryIn(id, d)) return d;
  }
  return null;
}

/* ------------------------------------------------------------------ 状态 */

/**
 * 每个可托管外部件此刻的样子。`running` **一律以端口为准**（不是"我记得我起过"）——
 * 用户自己开的、崩了的、我们起的，三种情况端口都说了实话。
 */
export async function states() {
  const book = readBook();
  const out = [];
  for (const id of manageableIds()) {
    const e = EXTERNALS[id];
    const saved = book[id] ?? {};
    const dir = resolveDir(id);
    const running = e.gatewayPort ? await portOpen(e.gatewayPort) : null;
    const mine = procs.get(id);
    out.push({
      id,
      label: e.label,
      enabled: saved.enabled === true,
      gatewayPort: e.gatewayPort ?? null,
      dir: dir ?? '',
      entry: dir ? entryIn(id, dir) : null,
      /** 端口在应答。注意：running 为真但 pid 为空 = 不是班底起的（用户自己开的） */
      running: running === true,
      pid: mine?.pid ?? null,
      since: mine?.since ?? null,
      /** 最近一次起的失败原因（内存态；重启班底就清空） */
      error: errors.get(id) ?? null,
    });
  }
  return out;
}

/* ------------------------------------------------------------------ 开关 */

/** 开 / 关（只写账本）。返回 `{id, enabled}` 或 `{error}` —— 不抛，路由照样子说话 */
export function setEnabled(id, enabled) {
  if (!EXTERNALS[id]?.manage) return { error: `这个外部件不支持开关：${id}` };
  const book = readBook();
  book[id] = { ...(book[id] ?? {}), enabled: !!enabled };
  writeBook(book);
  return { id, enabled: !!enabled };
}

/** 记下用户选的目录（账单里存着，下次不用再猜） */
export function setDir(id, dir) {
  if (!EXTERNALS[id]?.manage) return { error: `这个外部件不支持托管：${id}` };
  const abs = String(dir ?? '').trim() ? path.resolve(String(dir).trim()) : '';
  if (abs && !entryIn(id, abs)) {
    return { error: `这个目录里没有 ${EXTERNALS[id].manage.entry.join('/')}` };
  }
  const book = readBook();
  book[id] = { ...(book[id] ?? {}), ...(abs ? { dir: abs } : { dir: '' }) };
  writeBook(book);
  return { id, dir: abs };
}

/* ------------------------------------------------------------------ 起停 */

/** node 主版本够不够（它的 engines 要求）。不够就直说，别让用户对着 15 秒超时猜 */
function nodeTooOld(min) {
  const major = Number(String(process.versions.node).split('.')[0]);
  return Number.isFinite(min) && Number.isFinite(major) ? major < min : false;
}

/**
 * 起一个。**幂等**：端口已经通就直接返回 `reused: true`，不再拉第二份。
 *
 * 返回 `{ running, reused?, pid?, error? }` —— 不抛异常，让调用方（启动流程 / 路由）
 * 各自决定怎么说话。
 */
export async function start(id) {
  const e = EXTERNALS[id];
  if (!e?.manage) return { running: false, error: `这个外部件不支持托管：${id}` };

  // ① 已经在应答（用户自己开的，或我们上次起的还没退）—— 一律复用，别再拉
  if (e.gatewayPort && (await portOpen(e.gatewayPort))) {
    errors.delete(id);
    return { running: true, reused: true, pid: procs.get(id)?.pid ?? null };
  }

  // ② 运行体在哪
  const dir = resolveDir(id);
  if (!dir) {
    const error = `找不到 ${e.label} 的运行体：请指定它的源码目录（要含 ${e.manage.entry.join('/')}）`;
    errors.set(id, error);
    return { running: false, error };
  }

  // ③ node 版本（它自己的 engines 要求；用跑班底的这个 node，不另找）
  if (nodeTooOld(e.manage.minNode)) {
    const error = `Node ${process.versions.node} 太旧，${e.label} 要求 ≥${e.manage.minNode}`;
    errors.set(id, error);
    return { running: false, error };
  }

  // ④ 拉起来。日志进数据目录 —— 起不来时第一现场就在那儿，不用去翻终端
  const entry = entryIn(id, dir);
  const argv = e.manage.argv(e.gatewayPort, path.join(dataDir, 'externals', id));
  let logFd = null;
  try {
    fs.mkdirSync(logsDir(), { recursive: true });
    logFd = fs.openSync(path.join(logsDir(), `external-${id}.log`), 'a');
    fs.writeSync(logFd, `\n=== ${new Date().toISOString()} 启动 ${entry}\n`);
  } catch {
    /* 日志开不了也要能起（写不了日志不是拒绝启动的理由） */
  }

  let child;
  try {
    child = spawn(process.execPath, [entry, ...argv], {
      cwd: dir,
      stdio: ['ignore', logFd ?? 'ignore', logFd ?? 'ignore'],
      // Windows 上别弹黑框：它是无界面服务，不是用户要看的程序
      windowsHide: true,
    });
  } catch (err) {
    if (logFd !== null) {
      try { fs.closeSync(logFd); } catch { /* 已经关了 */ }
    }
    const error = `启动失败：${err?.message ?? err}`;
    errors.set(id, error);
    return { running: false, error };
  }
  // 父进程手里的 fd 用完就关（子进程已经继承了它自己的那份）
  if (logFd !== null) {
    try { fs.closeSync(logFd); } catch { /* 同上 */ }
  }

  let exited = null;
  child.once('exit', (code, signal) => {
    exited = { code, signal };
    // 自己退了就从账上划掉（不是我们杀的），下次 states 会显示 running=false
    if (procs.get(id)?.child === child) procs.delete(id);
  });
  child.once('error', (err) => {
    errors.set(id, `启动失败：${err?.message ?? err}`);
  });

  // ⑤ 等端口应答（最多 15 秒）。等不到就把它收掉 —— 留一个半死的进程没用
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (exited) break;
    if (await portOpen(e.gatewayPort, 400)) {
      procs.set(id, { child, pid: child.pid ?? null, since: new Date().toISOString() });
      errors.delete(id);
      return { running: true, pid: child.pid ?? null };
    }
    await new Promise((r) => setTimeout(r, 250));
  }

  try { child.kill(); } catch { /* 已经没了 */ }
  const error = exited
    ? `${e.label} 起来就退了（退出码 ${exited.code ?? '?'}${exited.signal ? ` / ${exited.signal}` : ''}）—— 看 ${path.join(logsDir(), `external-${id}.log`)}`
    : `${e.label} 15 秒内没在 ${e.gatewayPort} 端口应答 —— 看 ${path.join(logsDir(), `external-${id}.log`)}`;
  errors.set(id, error);
  return { running: false, error };
}

/**
 * 停一个。**只杀我们自己起的那个** —— 用户自己开的，班底没资格关
 * （他可能正在用它调别的客户端）。
 */
export async function stop(id) {
  const mine = procs.get(id);
  if (!mine) {
    const e = EXTERNALS[id];
    if (e?.gatewayPort && (await portOpen(e.gatewayPort))) {
      return { running: true, error: `${e.label} 正在跑，但不是班底起的 —— 不关它（用你自己的方式停）` };
    }
    return { running: false };
  }
  try { mine.child.kill(); } catch { /* 已经没了 */ }
  procs.delete(id);
  // 等端口真的松开（最多 3 秒）。不等的话紧接着 start 会看到"端口还通"而误判成已在跑
  const e = EXTERNALS[id];
  if (e?.gatewayPort) {
    const deadline = Date.now() + 3_000;
    while (Date.now() < deadline) {
      if (!(await portOpen(e.gatewayPort, 200))) break;
      await new Promise((r) => setTimeout(r, 150));
    }
  }
  return { running: false };
}

/**
 * 班底启动时调一次：账本里开了的全拉起来。
 *
 * **绝不抛、绝不拦启动** —— 与 server.mjs 里那些"内置员工同步失败不影响启动"同一条口径：
 * 一个模型网关没起来，不该让人连班底界面都打不开。
 */
export async function startEnabled() {
  const results = [];
  for (const id of manageableIds()) {
    if (readBook()[id]?.enabled !== true) continue;
    try {
      const r = await start(id);
      results.push({ id, ...r });
      if (!r.running) console.log(`外部件 ${id} 没起来（不影响启动）：${r.error}`);
    } catch (err) {
      const error = String(err?.message ?? err);
      errors.set(id, error);
      results.push({ id, running: false, error });
      console.log(`外部件 ${id} 没起来（不影响启动）：${error}`);
    }
  }
  return results;
}

/** 班底退出时收掉自己起的那些。同步、尽力而为 —— 收不掉的（崩溃退出）下次启动会按"端口已通"复用 */
export function shutdownAll() {
  for (const [id, mine] of procs) {
    try { mine.child.kill(); } catch { /* 已经没了 */ }
    procs.delete(id);
  }
}
