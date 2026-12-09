/**
 * runtime-updates.mjs —— 运行时（agent CLI）的「检查新版本 → 一键更新」（2026-12-07）。
 *
 * ── 为什么要有 ────────────────────────────────────────────────
 * magpie 的 Agent 页能显示每个 CLI「当前版本 → 最新版本」并一键更新，用户要求
 * bandi 运行时页照做。这跟 2026-11-04「只识别、不代装」的旧口径相反 —— 2026-12-07
 * 用户明确拍板放开：**只更新已经接入的运行时，不代装新的**。项目章程同步改了。
 *
 * ── 怎么更新（与 magpie 同一个思路）────────────────────────────
 * 按**它是怎么装的**走，不替用户换一种装法：
 *   · npm 全局包 → `npm install -g <pkg>@latest`，并把 `npm_config_prefix` 钉到
 *     这个包所在的 prefix。不钉的话，bandi 自己那份 node 的 npm 可能把它装到
 *     另一个 prefix，用户会看到"更新成功、版本没变"（甚至多出第二份）。
 *   · 厂商原生安装器 → CLI 自己的 updater（`claude update` / `codex update`）。
 * 认不出安装方式时**只显示版本、不给更新按钮** —— 猜错等于装出第二份。
 *
 * ── 版本从哪来 ────────────────────────────────────────────────
 * 当前版本：各适配器的 `probe`（`<cli> --version`，与「识别本机运行时」同一份）。
 * 最新版：npm registry（两族都发布在 npm），10 分钟缓存。查不到就如实说查不到，
 * 不能把"没查到"当成"已是最新"（跟 update.mjs 同一条纪律）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import * as runtimes from './runtimes.mjs';
import { pathDirs } from './path-env.mjs';
import { cmpVer } from './update.mjs';
import { npmGlobalDir } from './config.mjs';

/** 各族在 npm 上的包名 + 「它是不是厂商原生安装器装的」判据（路径形态来自 magpie cliSpec） */
const SPEC = {
  claude: {
    label: 'Claude Code',
    npm: '@anthropic-ai/claude-code',
    // ~/.local/bin/claude(.exe) 与 ~/.local/share/claude/versions/<v> 是官方安装器的落点
    self: (s) => /\/\.local\/share\/claude\/versions\//i.test(s) || /\/\.local\/bin\/claude(\.exe)?$/i.test(s),
  },
  codex: {
    label: 'Codex CLI',
    npm: '@openai/codex',
    // ~/.codex/packages/standalone/releases/… 是 Codex 独立安装器的落点
    self: (s) => /\/\.codex\/packages\/standalone\//i.test(s),
  },
};

/*
 * 默认走 npmmirror（2026-12-09）：终端用户在国内，registry.npmjs.org 经常几十秒才回
 * 甚至连不上；查版本和 `npm install` 都要用同一个源。有私有源用 BANDI_NPM_REGISTRY 覆盖。
 */
const REGISTRY = String(process.env.BANDI_NPM_REGISTRY ?? 'https://registry.npmmirror.com').replace(/\/+$/, '');
const UA = 'bandi-runtime-updater';
/** 版本查询缓存：npm registry 是公共池，页面反复打开别每次都打 */
const CHECK_TTL_MS = 10 * 60 * 1000;
/** 单次更新（下载 + 安装）的硬上限 —— 挂住的 npm 不该让任务永远"在跑" */
const UPDATE_TIMEOUT_MS = 10 * 60 * 1000;

/* ------------------------------------------------------------------ 版本 */

/** 从 `2.1.329 (Claude Code)` / `codex-cli 0.171.0` 里抠出 semver */
export function parseSemver(s) {
  const m = /(\d+\.\d+\.\d+(?:-[0-9A-Za-z.+-]+)?)/.exec(String(s ?? ''));
  return m ? m[1] : null;
}

const exists = (p) => {
  try { return fs.existsSync(p); } catch { return false; }
};

/**
 * npm 全局包的 prefix —— 从 CLI 真身路径倒推，给 `npm install -g` 钉位置用。
 *   win: <prefix>/node_modules/@scope/pkg/...      → <prefix>
 *   POSIX: <prefix>/lib/node_modules/@scope/pkg/…  → <prefix>
 */
export function npmPrefixFrom(cliPath) {
  const orig = String(cliPath ?? '').replace(/\\/g, '/');
  // 只拿小写副本找位置，**切原串**：POSIX 路径大小写敏感，返回小写 prefix 会装到错的目录
  const at = orig.toLowerCase().lastIndexOf('/node_modules/');
  if (at < 0) return null;
  let prefix = orig.slice(0, at);
  if (/\/lib$/i.test(prefix)) prefix = prefix.replace(/\/lib$/i, '');
  return prefix || null;
}

/**
 * 这个 CLI 是怎么装的 —— 决定用哪条更新命令。
 * 先判原生（判据更具体），再看它是不是 npm 包里那个真身；都不像就返回 null。
 */
export function installKind(family, cliPath) {
  const spec = SPEC[family];
  if (!spec || !cliPath) return null;
  const slash = String(cliPath).replace(/\\/g, '/');
  if (spec.self(slash)) {
    return {
      via: 'self',
      command: family === 'codex' ? `node ${path.basename(slash)} update` : `${path.basename(slash)} update`,
    };
  }
  if (slash.toLowerCase().includes(`/node_modules/${spec.npm}/`)) {
    return {
      via: 'npm',
      pkg: spec.npm,
      prefix: npmPrefixFrom(cliPath),
      command: `npm install -g ${spec.npm}@latest`,
    };
  }
  return null;
}

/* -------------------------------------------------------- npm registry */

const latestCache = new Map(); // pkg → { at, version, error }

/**
 * pkg 的最新版本。缓存 10 分钟，失败也缓存（短时间内别反复打一个连不上的源）。
 * 返回 { version, error } —— 失败时 version 为 null，界面据此**不显示更新按钮**。
 */
async function npmLatest(pkg, { force = false } = {}) {
  const hit = latestCache.get(pkg);
  if (!force && hit && Date.now() - hit.at < CHECK_TTL_MS) return hit;
  const out = { at: Date.now(), version: null, error: null };
  try {
    // 路径形态与 npm 官方一致：@scope/name → @scope%2fname
    const url = `${REGISTRY}/${pkg.replace('/', '%2f')}/latest`;
    const res = await fetch(url, {
      headers: { accept: 'application/json', 'user-agent': UA },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const j = await res.json();
    out.version = parseSemver(j?.version) ?? null;
    if (!out.version) out.error = 'registry 返回里没有版本号';
  } catch (e) {
    out.error = `查不到最新版：${e?.message ?? e}`;
  }
  latestCache.set(pkg, out);
  return out;
}

/* ---------------------------------------------------------------- 检查 */

let checkCache = null; // { at, data }

/**
 * 检查所有**已接入**的运行时（不碰未接入的 —— 用户没要求装新的）。
 * 每条返回：当前版本 / 最新版 / 怎么更新 / 有没有新版。
 */
export async function checkAll({ force = false } = {}) {
  if (!force && checkCache && Date.now() - checkCache.at < CHECK_TTL_MS) {
    return { ...checkCache.data, cached: true };
  }
  const list = runtimes.publicList();
  const out = await Promise.all(list.map((r) => inspectOne(r, { force })));
  // 同一 pkg 只查一次 registry（通常就两族各一条，这里顺手去重）
  const data = { runtimes: out, checkedAt: new Date().toISOString() };
  checkCache = { at: Date.now(), data };
  return { ...data, cached: false };
}

async function inspectOne(r, { force = false } = {}) {
  const base = {
    id: r.id,
    family: r.family,
    label: r.label,
    path: r.path,
    enabled: r.enabled,
    version: null,
    latest: null,
    via: null,
    command: null,
    hasUpdate: false,
    error: null,
  };
  if (!SPEC[r.family]) return { ...base, error: '这个协议族暂不支持检查更新' };

  // 当前版本：真身不在了就别 spawn 一个空路径
  if (r.pathExists && r.launchable) {
    const p = await runtimes.probePath(r.family, r.path);
    if (p.ok) base.version = parseSemver(p.version) ?? String(p.version ?? '').trim();
    else base.error = p.error ?? '读不到当前版本';
  } else if (!r.pathExists) {
    base.error = '这个运行时的可执行文件已经不在了';
  } else {
    base.error = '这个路径班底起不来（多半指到了 .cmd 脚本）';
  }

  const kind = installKind(r.family, r.path);
  if (kind) {
    base.via = kind.via;
    base.command = kind.command;
  }

  const latest = await npmLatest(SPEC[r.family].npm, { force });
  base.latest = latest.version;
  if (latest.error) base.error = base.error ? `${base.error}；${latest.error}` : latest.error;

  base.hasUpdate = !!(base.version && base.latest && cmpVer(base.latest, base.version) > 0 && base.via);
  return base;
}

/* ---------------------------------------------------------------- 更新 */

/** 更新任务：单例（"这台机器上升级 CLI"天然就一件，全部更新是串行跑） */
let job = { state: 'idle', action: null, at: 0, current: null, done: 0, total: 0, results: [], error: null };

export function status() {
  return { ...job, results: job.results.map((x) => ({ ...x })) };
}

export function isRunning() {
  return job.state === 'running';
}

/**
 * 开始更新。`ids` 指定运行时；`all: true` 更新所有有新版且认得出装法的。
 * 立刻返回状态，真正的安装在后台跑 —— 一次 npm 安装几十秒，HTTP 请求不该挂着。
 */
export async function startUpdate({ ids = null, all = false } = {}) {
  if (isRunning()) return status();
  let check;
  try {
    check = await checkAll({ force: true });
  } catch (e) {
    job = { ...job, state: 'error', at: Date.now(), error: e?.message ?? String(e) };
    return status();
  }
  const wanted = new Set(Array.isArray(ids) ? ids : []);
  const list = check.runtimes.filter((r) => r.hasUpdate && r.via && (all || wanted.has(r.id)));
  if (!list.length) {
    job = {
      ...job,
      state: 'done',
      action: 'update',
      at: Date.now(),
      current: null,
      done: 0,
      total: 0,
      results: [],
      error: '没有可更新的运行时（要么已是最新，要么认不出它是怎么装的）',
    };
    return status();
  }

  job = { state: 'running', action: 'update', at: Date.now(), current: null, done: 0, total: list.length, results: [], error: null };
  (async () => {
    for (const r of list) {
      job.current = { id: r.id, label: r.label };
      try {
        const done = await updateOne(r);
        job.results.push(done);
      } catch (e) {
        job.results.push({ id: r.id, label: r.label, ok: false, error: e?.message ?? String(e) });
      }
      job.done += 1;
    }
    job.state = 'done';
    job.current = null;
    job.at = Date.now();
    // 下一次打开页面必须重新问版本（刚装完，缓存里还是旧的）
    checkCache = null;
  })();
  return status();
}

/**
 * **安装一个运行时**（2026-12-07 用户在运行时页点「安装」）：
 * `npm install -g <pkg>@latest`。优先用**安装包自带的 npm**（终端用户机器上没有 npm，
 * 2026-12-09 起自带），装进 bandi 私有 prefix（`<数据目录>/npm-global`）——
 * 探测会扫这里，所以装完一定认得出，也不会跟用户自己的全局包混在一起。
 * 只有旧安装包 / 开发机没有自带 npm 时，才退回 PATH 上那个（装到它自己的 prefix）。
 *
 * 装完**重新探测**，找到能用的真身就自动接入（addRuntime），不需要用户再点识别。
 * 已装但没接入的，直接接入、不重复跑 npm。任务同样走 `status()` 轮询。
 */
export async function startInstall({ family } = {}) {
  if (isRunning()) return status();
  const spec = SPEC[family];
  if (!spec) {
    job = { ...job, state: 'error', action: 'install', at: Date.now(), error: '这个协议族暂不支持安装' };
    return status();
  }

  // 已经装好了（只是没接入）→ 直接接入，不重复跑 npm
  const found = runtimes.detectFamily(family).find((c) => c.usable);
  if (found) {
    const added = runtimes.addRuntime('local', { family, path: found.path });
    job = {
      ...job,
      state: added.error ? 'error' : 'done',
      action: 'install',
      at: Date.now(),
      current: null,
      done: 1,
      total: 1,
      results: [
        added.error
          ? { family, ok: false, error: added.error }
          : { id: added.runtime.id, family, label: added.runtime.label, ok: true, via: 'detected', path: found.path },
      ],
      error: added.error ?? null,
    };
    checkCache = null;
    return status();
  }

  job = {
    state: 'running',
    action: 'install',
    at: Date.now(),
    current: { id: family, label: spec.label },
    done: 0,
    total: 1,
    results: [],
    error: null,
  };
  (async () => {
    try {
      // 自带 npm 优先：用户机器上通常没有第二个 npm；用它就把包钉进私有 prefix
      const bundled = findBundledNpm();
      const res = await npmInstall(spec.npm, bundled ? npmGlobalDir : null, bundled ?? findPathNpm());
      const hit = runtimes.detectFamily(family).find((c) => c.usable);
      if (!hit) throw new Error(`装完了但没探测到可执行文件：${res.tail || '没有输出'}`);
      const added = runtimes.addRuntime('local', { family, path: hit.path });
      if (added.error) throw new Error(added.error);
      job.results.push({ id: added.runtime.id, family, label: added.runtime.label, ok: true, via: 'npm', path: hit.path });
      job.done = 1;
      console.log(`[运行时] 已安装并接入「${added.runtime.label}」（${hit.path}）`);
    } catch (e) {
      job.results.push({ family, label: spec.label, ok: false, error: e?.message ?? String(e) });
      console.log(`[运行时] 安装「${spec.label}」失败：${e?.message ?? e}`);
    }
    job.state = 'done';
    job.current = null;
    job.at = Date.now();
    checkCache = null;
  })();
  return status();
}

async function updateOne(r) {
  const kind = installKind(r.family, r.path);
  if (!kind) throw new Error('认不出它是怎么装的 —— 请在终端里自己更新');
  const beforeProbe = await runtimes.probePath(r.family, r.path);
  const before = beforeProbe.ok ? parseSemver(beforeProbe.version) : null;

  const res = kind.via === 'npm'
    ? await npmInstall(kind.pkg, kind.prefix)
    : await selfUpdate(r.family, r.path);

  // 装完**重新问版本**，不拿 npm 的输出当结论（npm 退出 0 不等于真的换上了）
  const afterProbe = await runtimes.probePath(r.family, r.path);
  const after = afterProbe.ok ? parseSemver(afterProbe.version) : null;
  if (!after) throw new Error(`更新命令跑完了，但读不到新版本：${res.tail || '没有输出'}`);
  if (before && cmpVer(after, before) <= 0) {
    throw new Error(`更新命令跑完了，版本还是 ${after}：${res.tail || '没有输出'}`);
  }
  return { id: r.id, label: r.label, ok: true, before, after, via: kind.via };
}

/**
 * **PATH 上的 npm** —— 只有没有自带 npm 时才用（开发机 / 旧安装包）。它的全局 prefix
 * 就是用户平时 `npm i -g` 装到哪儿，装完探测也找得到。
 */
function findPathNpm() {
  const names = process.platform === 'win32' ? ['npm.cmd', 'npm.exe', 'npm'] : ['npm'];
  for (const d of pathDirs()) {
    for (const n of names) {
      const p = path.join(d, n);
      if (exists(p)) return { file: p, args: [], shell: process.platform === 'win32' };
    }
  }
  return null;
}

/**
 * node **旁边**自带的 npm-cli.js —— 安装包把 `node_modules/npm` 与 node.exe 并排放
 * （见 `apps/desktop/fetch-node.mjs`）。除自带布局外，也认旧的 prefix 布局（上一级）。
 */
export function npmCliBeside(execDir) {
  const cands = [
    path.join(execDir, 'node_modules', 'npm', 'bin', 'npm-cli.js'), // 自带（Windows）
    path.join(execDir, 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'), // 自带（POSIX）
    path.resolve(execDir, '..', 'node_modules', 'npm', 'bin', 'npm-cli.js'), // prefix 布局（Windows）
    path.resolve(execDir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'), // prefix 布局（POSIX）
  ];
  for (const c of cands) if (exists(c)) return c;
  return null;
}

/** 自带 npm 的启动器：用同一个 node 跑 npm-cli.js（和 codex 用 node 跑 .js 同一套路） */
function findBundledNpm() {
  const cli = npmCliBeside(path.dirname(process.execPath));
  return cli ? { file: process.execPath, args: [cli], shell: false } : null;
}

/** 找 npm：**自带优先**（终端用户没有 npm）；没有再看 PATH（开发机 / 旧安装包） */
function findNpm() {
  const bundled = findBundledNpm();
  if (bundled) return bundled;
  // 退路：PATH 上找 npm（Windows 的 .cmd 必须挂 shell）
  const names = process.platform === 'win32' ? ['npm.cmd', 'npm.exe'] : ['npm'];
  for (const d of pathDirs()) {
    for (const n of names) {
      const p = path.join(d, n);
      if (exists(p)) return { file: p, args: [], shell: process.platform === 'win32' };
    }
  }
  return null;
}

function npmInstall(pkg, prefix, runner = null) {
  const npm = runner ?? findNpm();
  if (!npm) {
    throw new Error('这台机器上找不到 npm —— 这个 CLI 是 npm 装的，先确认 npm 能用再重试');
  }
  const args = [...npm.args, 'install', '-g', `${pkg}@latest`];
  const env = {
    ...process.env,
    // 钉死 prefix：否则可能装进 bandi 自己那份 node 的全局目录，用户看到"更新成功但版本没变"
    ...(prefix ? { npm_config_prefix: prefix } : {}),
    npm_config_global: 'true',
    npm_config_registry: REGISTRY, // 与查版本同一个源，国内不至于卡在 registry.npmjs.org
    // GUI 起的 bandi 进程 PATH 往往缺版本管理器目录；探测用的这份就是"此刻的 PATH"
    PATH: pathDirs().join(path.delimiter),
  };
  return runCmd(npm.file, args, { env, shell: npm.shell });
}

function selfUpdate(family, cliPath) {
  const env = { ...process.env, PATH: pathDirs().join(path.delimiter) };
  if (family === 'codex') return runCmd(process.execPath, [cliPath, 'update'], { env });
  return runCmd(cliPath, ['update'], { env });
}

/** 跑一条更新命令：收输出、带超时；失败时把最后几行带回去（人话里要能说清为什么） */
function runCmd(file, args, { env, shell = false } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(file, args, {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env,
        shell,
      });
    } catch (e) {
      reject(new Error(`起不来：${[e?.code, e?.message].filter(Boolean).join(' ')}`));
      return;
    }
    let out = '';
    let err = '';
    let settled = false;
    const cap = (s) => (s.length > 20000 ? s.slice(-20000) : s); // 只留尾部，npm 输出可能很长
    child.stdout.on('data', (c) => { out = cap(out + c); });
    child.stderr.on('data', (c) => { err = cap(err + c); });
    child.on('error', (e) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`起不来：${e.message}`));
    });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill(); } catch { /* 已经退了 */ }
      reject(new Error('更新超时（10 分钟）—— 网络或安装器卡住了'));
    }, UPDATE_TIMEOUT_MS);
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const tail = lastLines(`${out}\n${err}`, 3);
      if (code === 0) resolve({ ok: true, tail });
      else reject(new Error(`${args.join(' ')} 退出码 ${code}${tail ? `：${tail}` : ''}`));
    });
  });
}

function lastLines(s, n) {
  return String(s ?? '')
    .split(/\r?\n/)
    .map((x) => x.trim())
    .filter(Boolean)
    .slice(-n)
    .join(' / ');
}

/** 更新成功后让下一次检查重新问 registry（前端改完会用 force 再拉一遍，这里是双保险） */
export function forgetLatest() {
  latestCache.clear();
  checkCache = null;
}