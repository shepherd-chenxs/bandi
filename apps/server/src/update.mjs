/**
 * update.mjs —— 班底自身的「检查更新 → 一键升级」（2026-12-01）。
 *
 * ── 为什么要有 ────────────────────────────────────────────────
 * 桌面壳是 NSIS 安装出来的（`bandi_<ver>_x64-setup.exe`，currentUser 模式），
 * 以前升级只能自己去 GitHub Releases 找包、手动装。用户要的是：
 * 标题栏发现新版本 → 点一下 → 弹确认 → 确认后自己下、自己装。
 *
 * ── 版本从哪来 ────────────────────────────────────────────────
 * 唯一真源仍是 `version.json`（`platformVersion()`，与 /api/hello、bandi status
 * 同一份口径）；「最新版」= GitHub Releases 的**最新正式 release**（`/releases/latest`
 * 不返回 prerelease / draft，正好是"能给用户装的那一版"）。
 * 比的是数字段，`v1.7.10 > v1.7.9`（别用字符串比较）。
 *
 * ── 装的动作（v1.8.9 起不在这里了）─────────────────────────────
 * 桌面端班底窗口里点的「更新」，走的是**壳自己的 tauri-plugin-updater**
 * （apps/desktop/src/lib.rs 的 update_check / update_install，配置在
 * tauri.conf.json 的 plugins.updater）：查 latest.json → 下载 → 校验 minisign
 * 签名 → NSIS 静默装（`/S /UPDATE /R`）→ 安装器把应用重新拉起来。全程不碰 cmd。
 *
 * 这里原来那套"写一个 `bandi-upgrade.cmd`、detached 起它去关应用 → 静默装 →
 * 拉起来"已整段删除（2026-12-03）。它带来的两个后果用户都实报过：
 *   ① detached 起的 cmd 在 Windows 上照样新开控制台 —— 桌面上多一个黑框；
 *   ② 脚本里 `taskkill`（不带 /F）的 WM_CLOSE 被壳的 CloseRequested 拦成
 *      "藏到托盘"，进程没退，于是窗口跑去托盘、黑框挂着空转几十秒。
 *
 * 本模块现在只剩两件事：**查最新版**（GitHub Releases + 10 分钟缓存），以及
 * 给源码检出**下载**安装包（`mode === 'source'` → `downloaded`，装的动作交给人）。
 * 从浏览器/手机远程触发安装已停用：那会在那台机器的桌面上关掉一个正在用的程序。
 *
 * ⚠️ 版本真源与"当前运行的是哪一份"不一定一致：源码检出（`git pull` 开发中）里
 * version.json 往往比 latest release 新。那种情况 hasUpdate=false，不会出现按钮。
 * 反过来，源码检出时若确实落后，`mode` 是 `source`：包照下、校验照做，但**不装**
 * —— 装的是 %LOCALAPPDATA% 里那份额外的班底，跟手头这份源码没关系，替用户装掉
 * 只会让人困惑（这一步要用户自己决定，见 status 里的 `downloaded`）。
 *
 * ── 进度 ─────────────────────────────────────────────────────
 * 模块内存里一份单例（下载是"这台机器上升级班底"，天然只有一件）。
 * 前端每秒轮询 `/api/update/status`，按钮上的文案跟着走。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { repoRoot, mirrorFirst } from './config.mjs';
import { platformVersion } from './local-mode.mjs';

/** 只认这一个仓库 —— 版本与安装包必须来自同一处，别给"换个源"留口子 */
const REPO = 'shepherd-chenxs/bandi';
const API_RELEASE = `https://api.github.com/repos/${REPO}/releases/latest`;
const UA = 'bandi-desktop-updater';
/** 查过一次就记 10 分钟：GitHub 匿名 API 是 60 次/小时的池子，页面轮询别把它抽干 */
const CHECK_TTL_MS = 10 * 60 * 1000;
/** 单个请求的硬上限（安装包 26MB 左右，5 分钟足够；挂住的连接不该让任务永远"在跑"） */
const DOWNLOAD_TIMEOUT_MS = 5 * 60 * 1000;
/**
 * 下载兜底：直连 GitHub 在国内经常几十 KB/s 甚至断流。gh-proxy 的转发前缀
 * 与「外部件」那条下载是同一个用法（externals.mjs 的 mirrors），一条不通换下一条。
 *
 * 顺序跟随「设置 › 偏好设置 › 网络 › 国内镜像」（config.mirrorFirst，2026-12-01 晚
 * 从插件页提升为全局偏好）：开 = 镜像先试，关 = 直连先试。**另一个永远在队列里兜底** ——
 * 开关只是排序，不是"能不能用"。
 */
const DOWNLOAD_MIRRORS = ['https://gh-proxy.com/'];

/** 直连 / 镜像两种拼法，按开关排序 */
function orderedUrls(url) {
  const mirrored = DOWNLOAD_MIRRORS.map((p) => `${p.replace(/\/+$/, '')}/${url}`);
  return mirrorFirst() ? [...mirrored, url] : [url, ...mirrored];
}

let checkCache = null; // { at, data }

/* ------------------------------------------------------------------ 版本 */

/** `v1.7.10` → [1,7,10]；不是数字段就算 0 */
function parseVer(v) {
  return String(v ?? '')
    .replace(/^v/i, '')
    .split(/[.\-+]/)
    .map((s) => Number.parseInt(s, 10) || 0);
}

/** a 比 b 新回 1，相等 0，旧 -1 */
export function cmpVer(a, b) {
  const x = parseVer(a);
  const y = parseVer(b);
  const n = Math.max(x.length, y.length);
  for (let i = 0; i < n; i += 1) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

/**
 * 当前是"源码检出"还是"安装版"。
 *
 * 判据：安装布局里 `apps/desktop/` 只有 shell.mjs（见 src/lib.rs 的路径解析注释），
 * 源码检出才有 `apps/desktop/version.json`。只看文件在不在，不 stat 目录结构。
 */
export function installMode() {
  try {
    return fs.existsSync(path.join(repoRoot, 'apps', 'desktop', 'version.json')) ? 'source' : 'installed';
  } catch {
    return 'installed';
  }
}

/* ------------------------------------------------------------------ 检查 */

function pickAssets(assets) {
  const list = Array.isArray(assets) ? assets : [];
  const exe = list.find((a) => /^bandi_.+_x64-setup\.exe$/i.test(a?.name ?? ''));
  const sums = list.find((a) => /^SHA256SUMS.*\.txt$/i.test(a?.name ?? ''));
  return {
    exe: exe
      ? { name: exe.name, url: exe.browser_download_url, size: Number(exe.size) || 0 }
      : null,
    sums: sums ? { name: sums.name, url: sums.browser_download_url } : null,
  };
}

/**
 * 问 GitHub 要"最新正式 release"的 JSON。
 *
 * 也跟随「国内镜像」开关（2026-12-01）：`api.github.com` 在国内常常直接超时，
 * 开镜像时先让 gh-proxy 转发这条 —— 跟 externals.mjs 查版本是同一个拼法。
 * 镜像可能返回 HTML 或 403（中转站限流），所以**每一条都要验是不是真 JSON**，
 * 验不过就换下一条，全失败才抛 —— 抛的时候带上两边各自的错，别只说"失败了"。
 */
async function fetchRelease() {
  const fails = [];
  for (const url of orderedUrls(API_RELEASE)) {
    const tag = url === API_RELEASE ? '直连' : '镜像';
    try {
      const res = await fetch(url, {
        headers: { accept: 'application/vnd.github+json', 'user-agent': UA },
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const rel = await res.json();
      if (!rel || typeof rel !== 'object' || !rel.tag_name) throw new Error('返回的不是 Release JSON');
      return rel;
    } catch (e) {
      fails.push(`${tag}：${e.message}`);
    }
  }
  throw new Error(`GitHub 返回不了最新版（${fails.join('；')}）`);
}

/**
 * 查最新版（带 10 分钟缓存；`force` 是"现在就去查"用）。
 *
 * 失败一律照实抛：调用方（前端）静默忽略就好 —— 检查更新失败不该在界面上吵闹，
 * 更不能让"没查到"被当成"已是最新"（那是两件事）。
 *
 * 缓存不用跟着镜像开关失效：缓存的是**版本数据**（跟从哪条路查到无关），
 * 开关只决定下次真去查的时候走哪条先。
 */
export async function checkLatest({ force = false } = {}) {
  if (!force && checkCache && Date.now() - checkCache.at < CHECK_TTL_MS) return checkCache.data;

  const rel = await fetchRelease();
  const latest = String(rel?.tag_name ?? '').replace(/^v/i, '');
  if (!latest) throw new Error('Release 里没有版本号');
  const { exe, sums } = pickAssets(rel.assets);
  const current = platformVersion();
  const data = {
    current,
    latest,
    hasUpdate: current ? cmpVer(latest, current) > 0 : false,
    mode: installMode(),
    name: exe?.name ?? null,
    url: exe?.url ?? null,
    size: exe?.size ?? 0,
    notes: String(rel?.body ?? '').slice(0, 4000),
    page: rel?.html_url ?? `https://github.com/${REPO}/releases`,
    publishedAt: rel?.published_at ?? null,
    /** 校验清单可能缺（老 release 只有 exe 的哈希行）—— 有就说有，没有就 null */
    sums: sums?.url ?? null,
  };
  checkCache = { at: Date.now(), data };
  return data;
}

/* ------------------------------------------------------------------ 状态 */

/**
 * 升级这件事的**单例状态**。state：
 *   idle        什么都没做
 *   downloading 正在下安装包（pct 有值）
 *   verifying   在做 SHA256 校验
 *   installing  安装器已经点着了（接下来安装器会关掉班底、装完自己拉起来）
 *   downloaded  包下好了但**没装**（只有 source 模式会走到这儿）
 *   error       失败（error 字段是人话）
 */
let job = freshJob();

function freshJob() {
  return { state: 'idle', pct: 0, got: 0, total: 0, latest: null, file: null, error: null, verified: null, at: 0 };
}

export function updateStatus() {
  return { ...job };
}

function setJob(patch) {
  job = { ...job, ...patch, at: Date.now() };
}

/* ------------------------------------------------------------------ 下载 */

/** 一条一条试：按「国内镜像」开关排序（镜像先 / 直连先），另一条兜底 */
function downloadUrls(url) {
  return orderedUrls(url);
}

async function downloadOne(url, dest, onBytes) {
  const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
  const total = Number(res.headers.get('content-length') ?? 0) || 0;
  const out = fs.createWriteStream(dest);
  let got = 0;
  try {
    for await (const chunk of res.body) {
      got += chunk.length;
      onBytes(got, total);
      if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
    }
  } finally {
    await new Promise((r) => out.end(r));
  }
  return got;
}

async function downloadPackage(pkg, dest) {
  const fails = [];
  for (const url of downloadUrls(pkg.url)) {
    try {
      setJob({ got: 0, total: pkg.size || 0, pct: 0 });
      let lastPct = -1;
      await downloadOne(url, dest, (got, total) => {
        const t = total || pkg.size || 0;
        const pct = t ? Math.min(100, Math.floor((got / t) * 100)) : 0;
        // 进度每变 1% 才写一次状态：前端是 1 秒轮询，写太勤没有意义
        if (pct !== lastPct) {
          lastPct = pct;
          setJob({ got, total: t, pct });
        }
      });
      return url;
    } catch (err) {
      fails.push(`${url} → ${err?.message ?? err}`);
    }
  }
  throw new Error(`下载失败（${fails.length} 条都试过了）：${fails.join('；')}`);
}

async function sha256Of(file) {
  const hash = crypto.createHash('sha256');
  await new Promise((resolve, reject) => {
    fs.createReadStream(file)
      .on('data', (c) => hash.update(c))
      .on('end', resolve)
      .on('error', reject);
  });
  return hash.digest('hex');
}

/**
 * 校验安装包（Release 里 `SHA256SUMS-v<ver>.txt` 是 `sha256sum` 的输出格式：
 * `<hash>  <文件名>`，两空格）。拿不到清单就返回 null —— **不冒充校验过**。
 *
 * 清单也按镜像开关排序：几十字节的小文件，被墙时同样会卡 20 秒；
 * 但**拿不到不该让升级失败**（返回 null 就是"未校验"），所以这里默默换下一条。
 */
async function verifyPackage(file, sumsUrl, assetName) {
  if (!sumsUrl) return null;
  let text = null;
  for (const url of orderedUrls(sumsUrl)) {
    try {
      const res = await fetch(url, {
        headers: { 'user-agent': UA },
        redirect: 'follow',
        signal: AbortSignal.timeout(20000),
      });
      if (!res.ok) continue;
      const t = await res.text();
      if (t.includes(assetName)) { text = t; break; }
    } catch {
      /* 换下一条：校验清单取不到不是升级失败的理由 */
    }
  }
  if (!text) return null;
  const line = text.split(/\r?\n/).find((l) => l.includes(assetName));
  if (!line) return null;
  const want = line.trim().split(/\s+/)[0]?.toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(want ?? '')) return null;
  const got = await sha256Of(file);
  if (got !== want) throw new Error(`安装包校验不过（期望 ${want.slice(0, 12)}…，实际 ${got.slice(0, 12)}…）`);
  return got === want;
}

/* ------------------------------------------------------------------ 执行 */

/**
 * 开始升级。重复调用直接回当前状态（不会下两份）。
 *
 * 返回的是**当前状态**，不是最终结果：下载在后台跑，前端靠 /api/update/status 跟。
 */
export async function startUpdate() {
  if (job.state === 'downloading' || job.state === 'verifying' || job.state === 'installing') return updateStatus();

  const info = await checkLatest();
  if (!info.hasUpdate) {
    setJob({ ...freshJob(), state: 'error', error: `已经是最新版本（v${info.current ?? '?'}）` });
    return updateStatus();
  }
  if (!info.url) {
    setJob({ ...freshJob(), state: 'error', error: '这个 Release 里没有 Windows 安装包' });
    return updateStatus();
  }

  job = { ...freshJob(), state: 'downloading', latest: info.latest, total: info.size };

  // 后台跑：HTTP 请求立刻返回，前端轮询进度（下载 26MB 不该让请求挂着）
  (async () => {
    const dir = path.join(os.tmpdir(), 'bandi-update');
    const dest = path.join(dir, info.name);
    try {
      fs.mkdirSync(dir, { recursive: true });
      // 同一版本的残包直接删掉重下：上次可能下到一半断了
      try { fs.rmSync(dest, { force: true }); } catch { /* 删不掉就覆盖写 */ }
      await downloadPackage(info, dest);
      setJob({ state: 'verifying', pct: 100 });
      const verified = await verifyPackage(dest, info.sums, info.name);
      setJob({ verified: verified === true ? 'sha256' : null, file: dest });

      /*
       * 源码检出：只下载、装的动作交给用户。
       * 静默装会在 %LOCALAPPDATA%\bandi-desktop 里装**另一份**班底 —— 跟手头这份源码
       * 无关，替用户点掉只会让人以为"升级了我的开发版"。
       */
      if (info.mode === 'source') {
        setJob({ state: 'downloaded' });
        return;
      }

      /*
       * 只下载，**不再自己装**（v1.8.9 起）。
       *
       * 桌面端班底的窗口里点「更新」，走的是壳自己的 tauri-plugin-updater
       * （apps/desktop/src/lib.rs 的 update_install）：下载 → 校验签名 → NSIS
       * 静默装 → 自己重启，全程不经过 cmd。
       *
       * 这里原来会写一个 `bandi-upgrade.cmd`，用 detached 的 cmd 去"关应用 →
       * 等进程消失 → 装 → 拉起来"。两个后果用户都碰到了：detached 起的 cmd 会
       * 露一个控制台黑框；脚本里的 `taskkill`（不带 /F）被壳的 CloseRequested
       * 拦成"藏到托盘"，于是窗口跑去托盘、黑框挂着空转几十秒。整段已删。
       *
       * 因此现在这条 API 只剩两种正常结果：源码检出 → `downloaded`（把包下到
       * 本地，装的动作交给人）；已安装 → `error` 并说明"请在班底窗口里更新"。
       * 从浏览器/手机远程触发安装这件事，本来就不该给 —— 它会在那台机器的
       * 桌面上凭空关掉一个正在用的程序。
       */
      setJob({
        state: 'error',
        error:
          '请在班底自己的窗口里点「更新」——它会在原地静默装好并自动重开。' +
          '从网页/手机远程触发安装已停用。',
        file: dest,
      });
    } catch (err) {
      setJob({ state: 'error', error: err?.message ?? String(err) });
    }
  })();

  return updateStatus();
}
