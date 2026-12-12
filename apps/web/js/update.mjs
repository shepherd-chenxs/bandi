/*
 * update.mjs —— 班底自身「检查更新 / 一键升级」的**前端共用接线**（2026-12-02 v1.8.4）。
 *
 * ── 为什么要有这个模块 ──────────────────────────────────────────
 * 升级入口原先只有标题栏一颗（titlebar.mjs 的 initUpdateBadge），而且它**只在有新版本
 * 时才显示**（无更新 → `wrap.hidden = true`）—— 已是最新时，用户找不到任何地方能问
 * 一句"我是不是最新"；检查失败（断网 / 被墙）也被静默吞掉，连"没查到"都看不见。
 *
 * v1.8.4 在「设置 › 关于」的版本行加了「检查更新」，于是同一条链有了两个入口：
 *   · 标题栏那颗 —— **通知**语义（有事才亮，显眼、被动）
 *   · 关于页那颗 —— **命令**语义（随时可点，主动、低频）
 *
 * 两个入口必须共用一套状态和一套进度轮询。各写一份的后果是确定的：一份在跑
 * "下载中 40%"，另一份还停在"检查中"；关于页查出来的结果标题栏不知道，按钮不亮。
 *
 * 业务口径（查哪个仓库、怎么选安装包、SHA256、静默装、源码检出只下不装）**全在服务端
 * apps/server/src/update.mjs**，这里只做浏览器侧接线，一条判断都不重复实现。
 *
 * ── 2026-12-03 v1.8.9：在壳里改走应用内更新器 ─────────────────────
 * 服务端那条"下载 → 写 bandi-upgrade.cmd → detached cmd 关应用 → 静默装 → 拉起来"
 * 在桌面上会弹一个控制台黑框，还会把窗口赶进托盘（详见 update.mjs 服务端那份的注释）。
 * 所以：**在桌面壳里**（有 Tauri IPC）改调壳自己的命令 update_check / update_install
 * （tauri-plugin-updater，配置在 tauri.conf.json 的 plugins.updater，全程不碰 cmd）；
 * 浏览器 / 手机没有 IPC，仍然走服务端接口 —— 那边现在只查不装。
 *
 * 两条路的**对外契约完全一致**：check() 回 { hasUpdate, current, latest }，
 * startUpgrade() 按 downloading → installing 报状态。两个入口（标题栏 / 关于页）
 * 不用改一行判断。
 */
import { api, post } from './ui.mjs';

/**
 * 壳里的 IPC 调用器（浏览器里返回 null）。
 *
 * 页面是从 http://127.0.0.1:<port> 加载的"远程"来源，能力要过 ACL ——
 * update_check / update_install 在 apps/desktop/permissions/update.toml 里显式开了。
 */
function tauriInvoke() {
  const invoke = window.__TAURI_INTERNALS__?.invoke || window.__TAURI__?.core?.invoke;
  return typeof invoke === 'function' ? invoke : null;
}

/** 订阅壳发来的下载进度（非壳 / 没有 event API 时返回一个空退订函数） */
async function onShellProgress(fn) {
  const listen = window.__TAURI__?.event?.listen;
  if (typeof listen !== 'function') return () => {};
  try {
    return await listen('bandi-update-progress', (e) => fn(e?.payload ?? {}));
  } catch {
    return () => {};
  }
}

/** 最近一次检查结果（null = 还没查过）。两个入口读同一份。 */
let info = null;

/**
 * 正在升级。两个入口都不该再发第二次 apply —— 服务端 startUpdate 本身也会幂等拦，
 * 但前端先拦住能少一轮「按钮没反应」的困惑。
 */
let upgrading = false;

/**
 * 正在跑的那次升级的进度（2026-12-09 用户实报："两处更新入口，点了下面这颗，
 * 上面那颗还亮着"）。`null` = 没在跑。
 *
 * 光有 `upgrading` 不够：它只能拦住第二次点击，**没法让另一个入口显示进度** ——
 * 于是没被点的那颗看起来还能点，点了又静默返回。所以进度也要像检查结果一样广播。
 */
let progress = null;
const progressWatchers = new Set();

/** 订阅升级进度（null = 已结束）。返回退订函数。 */
export function onProgress(fn) {
  progressWatchers.add(fn);
  return () => progressWatchers.delete(fn);
}

/** 最近一次升级进度（可能为 null） */
export function progressSnapshot() {
  return progress;
}

function publishProgress(job) {
  progress = job;
  for (const fn of progressWatchers) {
    try { fn(progress); } catch { /* 单个入口渲染失败不影响别人 */ }
  }
}

/** 进度里这三种状态算"正在更新"，按钮该禁用并显示进度 */
export function activeState(job) {
  return !!job && ['downloading', 'verifying', 'installing'].includes(job.state);
}

/** 检查结果的订阅者。标题栏与关于页各自注册，谁在页面上谁重绘。 */
const watchers = new Set();

/**
 * 订阅「检查结果变了」。返回退订函数。
 *
 * 回调里**必须自己确认元素还在**：关于页切走就整块 innerHTML 换掉了，
 * 而标题栏在浏览器里压根不渲染。取不到元素就安静跳过，别让一个入口的
 * 渲染错误拖垮另一个。
 */
export function onInfo(fn) {
  watchers.add(fn);
  return () => watchers.delete(fn);
}

function publish(next) {
  info = next;
  for (const fn of watchers) {
    try { fn(info); } catch { /* 见 onInfo：单个入口渲染失败不影响别人 */ }
  }
}

/** 最近一次检查结果（可能为 null） */
export function snapshot() {
  return info;
}

/** 是否正在升级中 */
export function busy() {
  return upgrading;
}

/**
 * 查最新版本。
 *
 * `force` 决定带不带 `?force=1`：
 *   · **手动点**（关于页的「检查更新」）必须 force —— 服务端有 10 分钟缓存，
 *     用户点了按钮却拿到十分钟前的结果，会认定"这按钮没用"；
 *   · **自动轮询**（标题栏启动时一次 + 每 30 分钟）不带 force，走缓存，
 *     别把 GitHub 匿名 API 那 60 次/小时的池子抽干。
 *
 * 失败**照实抛**：调用方要能区分「已是最新」和「没查到」—— 那是两件事，
 * 说错会让人以为网络问题不存在（服务端 update.mjs 也钉着这条）。
 */
export async function check({ force = false } = {}) {
  /*
   * 壳里：插件自己保证"真的去查"（没有服务端那层 10 分钟缓存），`force` 在这里
   * 只是为了两个入口共用同一个签名。
   */
  const invoke = tauriInvoke();
  if (invoke) {
    const r = await invoke('update_check', {});
    publish(r);
    return r;
  }
  const r = await api(`/api/update/check${force ? '?force=1' : ''}`);
  publish(r);
  return r;
}

/** 服务端的升级进度（1 秒轮询用） */
export async function status() {
  return api('/api/update/status');
}

/** job.state → 按钮上那句话（两个入口共用同一套措辞） */
export function labelOf(s) {
  switch (s?.state) {
    case 'downloading': return s.pct ? `下载中 ${s.pct}%` : '正在下载…';
    case 'verifying': return '正在校验安装包…';
    case 'installing': return '正在安装，班底即将重启…';
    case 'downloaded': return '已下载';
    case 'cancelled': return '已取消';
    default: return '';
  }
}

/**
 * 下载中能不能取消（2026-12-12 用户实报："下载慢，而且过程中无法取消"）。
 * 只有壳里有 update_cancel；浏览器/手机走服务端那条路，没有取消接口。
 */
export function cancellable(job) {
  return job?.state === 'downloading' && !!tauriInvoke();
}

/** 叫壳停掉正在下载的安装包；返回是否真的把取消请求发出去了 */
export async function cancelUpgrade() {
  const invoke = tauriInvoke();
  if (!invoke) return false;
  try {
    await invoke('update_cancel', {});
    return true;
  } catch {
    return false;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 终态：到这几个状态就停止轮询（installing 之后本进程会被安装器关掉） */
const DONE = new Set(['installing', 'downloaded', 'error', 'idle']);

/**
 * 开始升级并跟到终态。
 *
 * ⚠️ 名字不用 `run`：`tools/smoke-web-imports.mjs` 是按**标识符名**核对"谁导出了什么、
 * 谁用了却没 import"，而 `run` 在 shell.mjs 等地是极普通的局部名 —— 取 `run` 会让
 * 那个检查以为 shell.mjs 用了这里的导出却没 import（2026-12-02 第一次 CI 就这么红）。
 * 导出名要带上自己的语义前缀。
 *
 * `onState(job)` 每次状态变化调一次，拿到的是服务端那条 job 的完整快照
 * （state / pct / latest / error / file），由入口自己决定怎么显示。
 *
 * 返回终态快照；重复调用（already upgrading）回 null。
 *
 * ⚠️ 轮询里有两条"正常"的失败路径，都不能当错误处理：
 *   · 安装器已经把服务关掉了 → fetch 失败 → 继续等一下，页面本身马上也会没；
 *   · 状态一直是 idle → 服务重启了（新旧版本交替的瞬间）→ 按终态收。
 */
/**
 * 壳里的升级：交给 tauri-plugin-updater 的 update_install。
 *
 * ⚠️ 这个 Promise 在 Windows 上**不会 resolve** —— 插件起完安装器就 `exit(0)`，
 * 页面跟着窗口一起没了。所以这里不写"装完再提示一句"的收尾，也不设超时兜底：
 * 用户看到的是窗口消失几秒、然后新版本自己回来。resolve 只可能出现在"根本没装成"
 * （检不到更新 / 下载校验失败）这种情况，那条路走 catch。
 */
async function startShellUpgrade(invoke, onState) {
  upgrading = true;
  let un = () => {};
  try {
    un = await onShellProgress((p) => {
      if (p.installing) {
        onState({ state: 'installing', pct: 100 });
        return;
      }
      onState({ state: 'downloading', pct: p.pct ?? null, got: p.got, total: p.total });
    });
    const r = await invoke('update_install', {});
    const done = { state: 'installing', pct: 100, ...(r ?? {}) };
    onState(done);
    return done;
  } catch (err) {
    const why = typeof err === 'string' ? err : (err?.message ?? String(err));
    // 下载中点了「取消下载」：lib.rs 的 update_cancel 会让 update_install 以这句 reject。
    // 它不是错误，别弹红条 —— 按钮回到「更新到 vX」就行。
    const failed = why.includes('已取消') ? { state: 'cancelled' } : { state: 'error', error: why };
    onState(failed);
    return failed;
  } finally {
    upgrading = false;
    try {
      un();
    } catch {
      /* 进程都要没了，退订失败无所谓 */
    }
  }
}

export async function startUpgrade({ onState = () => {} } = {}) {
  if (upgrading) return null;
  /* 每次状态变化同时广播给两个入口，谁点的那颗不再独占进度显示 */
  const emit = (job) => {
    publishProgress(job);
    onState(job);
  };
  // 壳里：应用内更新器（不碰 cmd，不会有黑框）。浏览器/手机：服务端那条老路。
  const invoke = tauriInvoke();
  try {
    if (invoke) return await startShellUpgrade(invoke, emit);
    return await startServerUpgrade(emit);
  } finally {
    publishProgress(null);
  }
}

/** 浏览器 / 手机那条路：服务端下载 → 校验 → 静默装，1 秒轮询进度 */
async function startServerUpgrade(onState) {
  upgrading = true;
  const started = Date.now();
  try {
    const first = await post('/api/update/apply', {});
    onState(first);
    if (first?.state === 'error' || DONE.has(first?.state)) return first;

    /*
     * 上限 12 分钟：26MB 的包在慢网 + 校验，够用了。没有上限的话，万一
     * 服务端卡在某个中间态（或者 status 一直失败），这里就是个永不退出的循环。
     */
    while (Date.now() - started < 12 * 60 * 1000) {
      await sleep(1000);
      let s;
      try {
        s = await status();
      } catch {
        continue; // 安装器正在关服务 —— 属于预期，不是错
      }
      onState(s);
      if (DONE.has(s?.state)) return s;
    }
    const timeout = { state: 'error', error: '等升级结果超时了（12 分钟），去看看班底是否已经重启' };
    onState(timeout);
    return timeout;
  } finally {
    upgrading = false;
  }
}
