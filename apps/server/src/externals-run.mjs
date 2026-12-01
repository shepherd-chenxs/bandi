import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { dataDir } from './config.mjs';
import { EXTERNALS, dataDirOf, dropPinnedPort, entryIn, gatewayPortOf, installedDir, portOpen, resolveManageDir } from './externals.mjs';
import { readBook, writeBook } from './externals-book.mjs';


/**
 * 「可托管」外部件的起停（2026-11-29）。
 *
 * ── 口径（用户 2026-11-29 定，别自作主张加戏）───────────────────────
 *   · **启用** = 现在就起，并且班底每次启动都把它拉起来（一颗开关，Edge 扩展那种手感）
 *   · **禁用** = 不拉，界面显示"未启用"；正在跑若是班底起的，顺手收掉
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
 * `data/externals.json`：`{ "<id>": { "enabled": true } }`
 * 只存**用户的选择**（开关）。pid 只活在内存里 —— 落盘的话，进程重启后那个 pid
 * 可能是别人的，一杀就是误杀。**目录不记**：装的落点固定（`installedDir`），
 * 源码目录探测那套 2026-11-29 已按用户要求删掉。
 */

/** 日志目录：每个外部件一份，落在数据目录下（与 server.log 同一个地方，排查时不用满机找） */
const logsDir = () => path.join(dataDir, 'logs');

/**
 * 它的**运行时数据**目录（账号池、通道、用量），与程序目录**分开**（2026-11-29）。
 *
 * 实现搬到了 `externals.mjs` 的 `dataDirOf`（2026-12-01）：`gatewayPortOf()` 也要读它
 * （端口就记在这个目录的 settings 里），两处各定义一份早晚走岔。这里原样 re-export，
 * 老调用方（路由 / 冒烟）不用改。
 *
 * 为什么必须分开：安装/导入是**整目录替换**（旧目录改名成 .old- 再换新的）。数据要是躺在
 * 程序目录里，用户换一个新版本的包 = 配好的账号和通道跟着一起没了；它还在跑的时候
 * `service.lock` 占着文件，替换更会直接失败。程序在 `externals/<id>`，数据在 `externals/<id>-data`。
 */
export { dataDirOf };

/** 我们自己 spawn 出来的那些：id → { child, pid, since }。**只在内存**，见文件头 */
const procs = new Map();

/** 最近一次失败原因，只活在内存里 —— 界面上"为什么没起来"要有个可读的答案 */
const errors = new Map();

/**
 * 收掉一个**我们自己起的**子进程 —— 连它的子树一起。
 *
 * ⚠️ `child.kill()` 在 Windows 上只对那一个 pid 发 TerminateProcess，孙进程**不会**跟着死。
 * 词元驿站的 channel 进程是它自己 spawn 的（子进程 cwd 用 `process.cwd()` 继承），
 * 父进程被收掉后这些孙进程会成孤儿继续跑 —— 它们身上带着**安装目录**这个 cwd，
 * 而 Windows 上"是某个进程的 cwd"就等于这个目录被独占：不打开任何文件、看不出谁占着，
 * 但改不了名。于是下一次升级（整目录替换）必然 EBUSY（2026-12-01 用户遇到的那次）。
 * 所以 Windows 上走 taskkill /T /F；**必须在父进程还活着时杀**，它一退就找不到整棵树了。
 * POSIX 上没有这个坑，照旧单杀。
 */
function killTree(child) {
  if (!child) return;
  if (process.platform === 'win32' && child.pid) {
    const r = spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    if (r?.status === 0) return; // 整棵树都收干净了
    // 返 128 之类 = 进程已经没了 / 权限不够 —— 退回单杀，至少别漏掉它自己
  }
  try { child.kill(); } catch { /* 已经没了 */ }
}

/* ------------------------------------------------------------------ 账本 */
/* 读写搬到 `externals-book.mjs`（2026-11-29）：`externals.mjs` 的 declared() 也要读它，
 * 写在这里会成环。pid 仍旧只活在下面那个 Map 里，绝不落盘。 */

/** 可托管的外部件 id（表里有 `manage` 的那些） */
export function manageableIds() {
  return Object.values(EXTERNALS)
    .filter((e) => e?.manage)
    .map((e) => e.id);
}

/* ------------------------------------------------------- 运行体在哪儿 */

/**
 * 定这个外部件的运行体目录。
 *
 * 实现搬到了 `externals.mjs` 的 `resolveManageDir()`（2026-11-29）：`declared()` 判
 * "装没装"要用同一套顺序，两处各写一遍早晚会走岔。这里留着旧名字给老调用方。
 */
export function resolveDir(id) {
  return resolveManageDir(id);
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
    // 端口**问它自己**（它启动时把实际监听端口写回 settings），不是我们钉的常量
    const port = gatewayPortOf(id);
    const running = port ? await portOpen(port) : null;
    const mine = procs.get(id);
    out.push({
      id,
      label: e.label,
      enabled: saved.enabled === true,
      gatewayPort: port,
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

/**
 * 启用 / 禁用。**拨开就现在生效**（2026-11-29 用户："跟 edge 里的拓展插件那样"）：
 *
 *   · 打开 → 写账本 + **立刻拉起来**（下次班底启动自然也拉它）
 *   · 关掉 → 写账本 + **收掉班底起的那个**（用户自己开的不动，理由见 stop）
 *
 * 与旧口径的区别：原来这里只写账本、"拨了要等下次重启才生效"，所以旁边还得挂一颗
 * 「立即启动」。用户要的是 Edge 那种手感 —— 一颗开关说了算。那颗按钮随之撤掉。
 *
 * **起不来不算拨失败**：开关状态照旧生效（账本已写），返回里带 `error` 让界面照实说。
 * 若把失败也当"没拨动"，开关会弹回去，用户以为坏了，却说不清是"没启用"还是"启用了但起不来"。
 */

export async function setEnabled(id, enabled) {
  if (!EXTERNALS[id]?.manage) return { error: `这个外部件不支持开关：${id}` };
  const on = !!enabled;
  const book = readBook();
  book[id] = { ...(book[id] ?? {}), enabled: on };
  writeBook(book);

  const r = on ? await start(id) : await stop(id);

  /* `port` 一并带出去（2026-12-01）：端口现在由它自己决定，调用方（界面/冒烟）不该
   * 再拿"我以为的端口"去说事。没起来时没有这个字段。 */
  return {
    id,
    enabled: on,
    running: r.running === true,
    ...(r.port ? { port: r.port } : {}),
    ...(r.error ? { error: r.error } : {}),
  };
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
 * 返回 `{ running, reused?, pid?, port?, error? }` —— 不抛异常，让调用方（启动流程 / 路由）
 * 各自决定怎么说话。`port` 是**它自己落在的那个端口**（从它的 settings 读回来的），
 * 不是我们给它的；起不来时没有这个字段。
 */
export async function start(id) {
  const e = EXTERNALS[id];
  if (!e?.manage) return { running: false, error: `这个外部件不支持托管：${id}` };

  // ① 已经在应答（用户自己开的，或我们上次起的还没退）—— 一律复用，别再拉
  const before = gatewayPortOf(id, { fresh: true });
  if (before && (await portOpen(before))) {
    errors.delete(id);
    return { running: true, reused: true, pid: procs.get(id)?.pid ?? null };
  }

  /*
   * ①' 它没在跑 —— 顺手清掉班底**以前钉进去**的那个端口（2026-12-01）。
   *
   * 只能在这种情况下做：运行中的那份 settings 由它自己持有，改了会被它 flush 回去。
   * 这一步是为了让"不指定端口"真的回落到它的默认值 —— 光不传 `--port` 不够，
   * 它还会优先用 settings 里那个被我们写坏的 savedPort。
   */
  if (dropPinnedPort(id)) {
    console.log(`外部件 ${id}：清掉了班底以前钉进去的端口，回到它自己的默认值（${e.manage.defaultPort ?? '它自己定'}）`);
  }

  // ② 运行体在哪：只有一个可能 —— 装的那份（`<数据目录>/externals/<id>`）
  const dir = resolveDir(id);
  if (!dir) {
    const error = `${e.label}还没装 —— 先在插件页点「安装」（从 GitHub 下载），或者用页头的「导入本地包」装一个 zip。`
      + `装好会落在 ${installedDir(id)}，入口是 ${e.manage.entry.join('/')}`;
    errors.set(id, error);
    return { running: false, error };
  }

  // ③ node 版本（它自己的 engines 要求；用跑班底的这个 node，不另找）
  if (nodeTooOld(e.manage.minNode)) {
    const error = `Node ${process.versions.node} 太旧，${e.label} 要求 ≥${e.manage.minNode}`;
    errors.set(id, error);
    return { running: false, error };
  }

  // ④ 拉起来。**不给 --port**（2026-12-01 用户："不要指定端口"）—— 端口由它自己决定，
  //    我们会从它写回的 settings 里读（`gatewayPortOf`）。日志进数据目录，起不来时第一现场就在那儿
  const entry = entryIn(id, dir);
  const argv = e.manage.argv(dataDirOf(id));
  let logFd = null;
  try {
    fs.mkdirSync(logsDir(), { recursive: true });
    logFd = fs.openSync(path.join(logsDir(), `external-${id}.log`), 'a');
    fs.writeSync(logFd, `\n=== ${new Date().toISOString()} 启动 ${entry}\n`);
  } catch {
    /* 日志开不了也要能起（写不了日志不是拒绝启动的理由） */
  }

  /* 工作目录**不放在安装目录里**（2026-12-01 事故的根）。
     原来这里是 `cwd: dir`：子进程、以及它自己 spawn 的那些 channel 子进程，全都把
     `externals/<id>` 当成 cwd。Windows 上这等于把程序目录独占住 —— 不打开任何文件，
     但整目录改不了名，升级时的整目录替换就 EBUSY。
     它的入口只用相对**自身文件**的路径找 `src/core`（`import '../../src/core/...'`），
     不读 cwd 下的资源，所以挪到数据目录是安全的；语义上也更对 —— 程序目录是随时会被
     整个换掉的，工作目录不该是它。 */
  const workDir = dataDirOf(id);
  try {
    fs.mkdirSync(workDir, { recursive: true }); // spawn 的 cwd 必须已存在，否则 ENOENT
  } catch { /* 建不了就让 spawn 自己报，别在这儿提前失败 */ }

  let child;
  try {
    child = spawn(process.execPath, [entry, ...argv], {
      cwd: workDir,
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

  // ⑤ 等端口应答（最多 15 秒）。**每轮重读**端口：它可能因为冲突自己换了一个号，
  //    换完会写回 settings —— 按 mtime 缓存读不出来，所以 `fresh`。
  //    等不到就把它收掉 —— 留一个半死的进程没用
  const deadline = Date.now() + 15_000;
  let port = gatewayPortOf(id, { fresh: true });
  while (Date.now() < deadline) {
    if (exited) break;
    port = gatewayPortOf(id, { fresh: true });
    if (port && (await portOpen(port, 400))) {
      procs.set(id, { child, pid: child.pid ?? null, since: new Date().toISOString() });
      errors.delete(id);
      return { running: true, pid: child.pid ?? null, port };
    }
    await new Promise((r) => setTimeout(r, 250));
  }

  killTree(child); // 端口一直不应答 —— 连它拉起的子树一起收，别留孤儿占着目录
  const error = exited
    ? `${e.label} 起来就退了（退出码 ${exited.code ?? '?'}${exited.signal ? ` / ${exited.signal}` : ''}）—— 看 ${path.join(logsDir(), `external-${id}.log`)}`
    : `${e.label} 15 秒内没在 ${port ?? '它记的端口'} 端口应答 —— 看 ${path.join(logsDir(), `external-${id}.log`)}`;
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
    const port = gatewayPortOf(id, { fresh: true });
    if (port && (await portOpen(port))) {
      return { running: true, error: `${e.label} 正在跑，但不是班底起的 —— 不关它（用你自己的方式停）` };
    }
    return { running: false };
  }
  // 连子树一起收（它的 channel 子进程是它自己 spawn 的，只杀父进程会留下孤儿 —— 见 killTree）
  killTree(mine.child);
  procs.delete(id);
  // 等端口真的松开（最多 3 秒）。不等的话紧接着 start 会看到"端口还通"而误判成已在跑
  const port = gatewayPortOf(id, { fresh: true });
  if (port) {
    const deadline = Date.now() + 3_000;
    while (Date.now() < deadline) {
      if (!(await portOpen(port, 200))) break;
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
    killTree(mine.child);
    procs.delete(id);
  }
}
