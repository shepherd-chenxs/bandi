/**
 * **代码托管**（GitHub 仓库接入，2026-10-17）。
 *
 * 用户的原话：「我想要他这个代码托管的模块，因为我有很多个 git 仓库」。
 * 所以这里的形态是**仓库是一等资源**：连接 → 挑仓库 → 克隆到本地 → agent 在克隆目录里干活；
 * 项目 / 任务卡**引用**仓库（不把 20 个仓库硬变成 20 个项目）。
 *
 * 凭据（2026-10-17 事故之后的规矩）：
 *   · **一个 fine-grained PAT**，只授权给要接入的那几个仓库（GitHub 侧限定范围）；
 *   · 存在数据目录的 `github-token` 文件里（0600，尽力），**不进库、不进日志、不回显**；
 *   · 克隆/拉取时用 `http.extraheader` 把令牌带在**请求头**里 —— 这样 `.git/config` 里
 *     不会留下带令牌的 URL（那是最常见的泄漏方式）；
 *   · `agentEnv()` 给 agent 子进程用的环境：**删掉一切 GIT_* / GH_TOKEN / GITHUB_TOKEN**，
 *     让 agent 拿不到本机凭据、也起不了交互式认证（上次事故的直接教训）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { dataDir, repoRoot } from './config.mjs';
import * as store from './store.mjs';
// 凭据闸的判据单一来源（钩子也要用，见 secret-paths.mjs 头注释）
import { classifySecretSuspects, findSecretPaths, scanContentForSecrets } from './secret-paths.mjs';
// agent 子进程的 PATH 要拼上"此刻"的机器 PATH —— 见 agentEnv() 里的说明
import { pathDirs } from './path-env.mjs';
import { gitFail, gitFailure } from './error-codes.mjs';

// 码与文案的唯一出口在 error-codes.mjs；这里转出去，调用方（`git.GitError`）不用改。
export { GitError } from './error-codes.mjs';

const TOKEN_FILE = path.join(dataDir, 'github-token');
const REPOS_DIR = path.join(dataDir, 'repos');
const WIN = process.platform === 'win32';

/** 已接入的仓库清单 */
export function listConnected() {
  return store.listGitRepos();
}

/* ---------------------------------------------------------------- 令牌 */

export function readToken() {
  try {
    const t = fs.readFileSync(TOKEN_FILE, 'utf8').trim();
    return t || null;
  } catch {
    return null;
  }
}

/**
 * 给界面看的一小截（**绝不回显完整令牌**）：头 2 位 + 18 个星号 + 尾 4 位。
 *
 * 为什么是这个形状（2026-10-17）：原来只有尾 4 位 —— 认不出是哪一个。
 * 一个 GitHub 账号下往往建了好几个 fine-grained PAT（不同仓库、不同权限），
 * 90 天到期要换的时候，**"当前挂着的是哪一个"才是真正要回答的问题**，
 * 尾 4 位区分不开。头 2 位 + 尾 4 位足够认出来，中间那片星号是明说的"这里还有，但不给你看"。
 * 星号数 2026-10-23 由 6 改 18（用户要求）：掩码看着更像"一长串被盖住了"，不像只空了几格。
 *
 * 星号**固定 18 个**（不按令牌真实长度变）：长度本身是信息 —— 变长变短等于在
 * "报出令牌有多长"，而且每次换令牌界面都会抖一下。
 *
 * 短到头尾就快露完的那种（< 10 位）一个字都不给 —— 那已经不是"掩码"，等于把令牌摊开。
 */
export function tokenHint() {
  const t = readToken();
  if (!t) return null;
  if (t.length < 10) return '******';
  return `${t.slice(0, 2)}${'*'.repeat(18)}${t.slice(-4)}`;
}

export function saveToken(token) {
  const t = String(token ?? '').trim();
  if (!t) throw new Error('令牌是空的');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(TOKEN_FILE, t, { mode: 0o600 });
  try {
    fs.chmodSync(TOKEN_FILE, 0o600); // Windows 上尽力而为
  } catch {
    /* 改不了权限就算了 */
  }
  // 换了令牌，之前记下的那个账号就不再可信了（调用方验完身份会重新记一次）
  forgetLogin();
}

export function clearToken() {
  try {
    fs.rmSync(TOKEN_FILE, { force: true });
  } catch {
    /* 删不掉也当没有 */
  }
  forgetLogin();
}

/* ---------------------------------------------------------------- 身份缓存 */

/**
 * 「当前挂着的是哪个 GitHub 账号」—— **记一份**，别每次打开页面都去问 GitHub。
 *
 * 用户实报（2026-10-17）：「代码托管这个页面显示有延迟，估计是连 github 的原因」。
 * 根因就是状态接口每被看一次就同步查一次 `/user`，而国内访问 api.github.com 常常
 * 几秒起步。所以分两件事：
 *   · 页面先用**本地**状态画出来（令牌文件 + 库里的仓库清单 + 这里记的账号）；
 *   · 身份校验在**画完之后**由界面在后台问（`/api/git/whoami`），拿到了只补一小段文本。
 *
 * 为什么落库（`meta.github_login`）而不是只放内存：程序重启后第一次打开页面
 * 也不该空白一下再跳。库里的值只用于**显示**，不做任何鉴权 —— 真假由后台那次校验负责。
 */
const LOGIN_KEY = 'github_login';
const LOGIN_TTL_MS = 10 * 60 * 1000;
let loginCache; // undefined = 还没从库里读；null = 库里也没有

function readLoginCache() {
  if (loginCache !== undefined) return loginCache;
  try {
    const j = store.getMetaValue(LOGIN_KEY) ? JSON.parse(store.getMetaValue(LOGIN_KEY)) : null;
    loginCache = j?.login ? { login: String(j.login), at: Number(j.at) || 0 } : null;
  } catch {
    loginCache = null;
  }
  return loginCache;
}

export function rememberLogin(login) {
  if (!login) return;
  loginCache = { login: String(login), at: Date.now() };
  try {
    store.setMetaValue(LOGIN_KEY, JSON.stringify(loginCache));
  } catch {
    /* 写不进去就只在内存里记着 */
  }
}

export function forgetLogin() {
  loginCache = null;
  try {
    store.setMetaValue(LOGIN_KEY, null);
  } catch {
    /* 同上 */
  }
}

/** 界面首屏能立刻显示的那个名字（没有就是 null，**不代表没连**） */
export function cachedLogin() {
  return readLoginCache()?.login ?? null;
}

/**
 * 验一次身份。
 *
 * `fresh = false`（默认）：10 分钟内验过就直接用记下的 —— 页面后台那次调用
 * 基本不联网、立即返回，不会因为网络慢又拖住什么。
 * `fresh = true`：一定去问 GitHub（刚连上、或用户手动刷新时）。
 */
export async function whoami({ fresh = false, timeoutMs } = {}) {
  const hit = readLoginCache();
  if (!fresh && hit && Date.now() - hit.at < LOGIN_TTL_MS) return { login: hit.login, cached: true };
  const me = await ghFetch('/user', timeoutMs ? { timeoutMs } : {});
  rememberLogin(me.login);
  return { login: me.login, name: me.name ?? null, avatar: me.avatar_url ?? null, cached: false };
}

/* ---------------------------------------------------------------- GitHub API */

/**
 * 每个 GitHub 请求的上限。
 *
 * `fetch` **默认没有超时** —— 一个卡住的请求会把界面一直悬在"取状态…"上（这正是用户
 * 看到的那段延迟）。有了上限，最坏情况是"明确地说没通"，而不是"永远在转"。
 * 8 秒是给克隆之外的管理类调用定的；克隆/拉取走 git 子进程，另有自己的超时。
 */
const GH_TIMEOUT_MS = Number(process.env.BANDI_GH_TIMEOUT_MS ?? 8000);

/**
 * GitHub API 的**根地址**（2026-10-25，`BANDI_GH_API`）。默认 `api.github.com`，指不了别的就没法测。
 *
 * 为什么要留这个口子（两件事都靠它）：
 *   · **验收**：「建 PR」这条链每一步都在打 GitHub，而班底的冒烟铁律是不联网、不要令牌。
 *     光测纯函数等于没测 —— 请求体写错、422 认不出来、拿旧 sha 去合，全都跑不掉。
 *     有了可指的地址，冒烟能在本机起一个假 GitHub（`fixtures/gh-mock.mjs`）把整条链**真跑一遍**。
 *     ⚠️ 不用「覆盖 `globalThis.fetch`」那招（`smoke-schedules.mjs:179`）：本域的 server 是子进程
 *     起的，父进程换掉的 fetch 影响不到它。
 *   · GitHub Enterprise / 自建镜像的用户 —— 班底不该假定全世界只有 github.com。
 *
 * 只接受 http(s)，且只在**明确设了**的时候才偏离默认：不设 = 行为与今天完全一致。
 */
const GH_API = (() => {
  const raw = String(process.env.BANDI_GH_API ?? '').trim().replace(/\/+$/, '');
  if (!raw) return 'https://api.github.com';
  if (!/^https?:\/\//i.test(raw)) throw new Error(`BANDI_GH_API 要写成 http(s):// 开头的地址：${raw}`);
  return raw;
})();

const ghFetch = async (pathname, { token, method = 'GET', body, timeoutMs = GH_TIMEOUT_MS } = {}) => {
  const t = token ?? readToken();
  if (!t) throw new Error('还没连接 GitHub（先去「工作台 → 研发 → 代码托管」填一个 fine-grained PAT）');
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  let r;
  let text;
  try {
    r = await fetch(`${GH_API}${pathname}`, {
      method,
      headers: {
        Authorization: `Bearer ${t}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'bandi',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: ac.signal,
    });
    text = await r.text();
  } catch (e) {
    if (e?.name === 'AbortError') throw new Error(`GitHub 没在 ${Math.round(timeoutMs / 1000)} 秒内回应（网络或代理的问题）`);
    throw new Error(`连不上 GitHub：${e?.message ?? e}`);
  } finally {
    clearTimeout(timer);
  }
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    /* 非 JSON 原样带着 */
  }
  if (!r.ok) {
    let msg = data?.message ?? text.slice(0, 200);
    // 422 的真话在 errors 数组里（顶层只有干巴巴的 "Validation Failed"）——
    // 不带上它，"No commits between / already exists" 那些人话翻译永远匹配不上（2026-10-30 实测踩过）
    const details = Array.isArray(data?.errors)
      ? data.errors.map((x) => x?.message ?? JSON.stringify(x)).filter(Boolean).join('；')
      : '';
    if (details) msg = `${msg}（${details}）`;
    // **状态码挂在错误上**（2026-10-25）：建/合的分支处理要靠它。
    // 原来调用方用「消息里有没有 '403' 这几个字符」判 —— 那太脆：GitHub 的 404 消息里
    // 完全可能出现一串数字（sha、限额、issue 号），误判就会把"没权限"这种要人换令牌的信号
    // 报成别的原因。文案照旧给人看，`status` 给代码看。
    //
    // **404 带上下文**（2026-11-14 流程「提交 PR」实报）：仓库级资源的 404，最常见的原因是
    // **令牌看不到这个仓库**（fine-grained PAT 只对勾选过的仓库有权限，GitHub 对看不到的
    // 资源一律回 Not Found，不区分"没有"和"没权限"）—— 用户对着一句干巴巴的 Not Found
    // 猜不出来在说谁。路径里认得出 owner/name 就把仓库点名、指路令牌设置。
    const repo404 = r.status === 404 ? String(pathname).match(/^\/repos\/([^/?#]+\/[^/?#]+)/) : null;
    const err = new Error(
      r.status === 401
        ? '令牌无效或已过期（401）'
        : r.status === 403
          ? `这个令牌没有权限做这件事（403）：${msg}`
          : r.status === 404
            ? repo404
              ? `无法访问仓库 ${repo404[1]}（404），请检查该访问令牌的仓库授权。`
              : `没找到（404）：${msg}`
            : `GitHub ${r.status}：${msg}`,
    );
    err.status = r.status;
    err.githubMessage = String(msg ?? '');
    throw err;
  }
  return data;
};

/**
 * GitHub API 的仓库路径：`/repos/owner/name...`（2026-11-20 仓库身份修正）。
 *
 * 为什么单独一个函数（用户："如果我本地仓库改个名字是不是就找不到了？这显然不合理的吧"）：
 * 「本地代码托管」接进来的行，fullName 可能只是目录名（`bandi`）。原来直接拼
 * `/repos/${repo}/pulls` 会得到 `/repos/bandi/pulls` —— GitHub 把它读成
 * "owner=bandi、repo=pulls"，必然 404；而 404 又被翻译成"检查令牌授权"，
 * 人换多少次令牌都没用。拼路径的地方**一处收口**，缺 owner/name 就当场说清楚（E1205），
 * 不再伪装成远端 404（fail-fast，保留 E1xxx 语义）。
 */
function repoApiPath(ref, tail = '') {
  const slug = String(ref ?? '').trim();
  if (!/^[\w.-]+\/[\w.-]+$/.test(slug)) {
    gitFail(
      'E1205',
      `这行仓库没有 GitHub 身份（owner/name），拼出来的地址会是 /repos/${slug || '…'}${tail}。`
        + '先去它的本地目录确认 origin 指向 github.com，或用「仓库 URL」重新接入（令牌权限不用改）。',
    );
  }
  return `/repos/${slug}${tail}`;
}

/** 拿令牌验一次身份：能读到自己是谁就算连上了 */
export async function verifyToken(token) {
  const me = await ghFetch('/user', { token });
  return { login: me.login, name: me.name ?? null, avatar: me.avatar_url ?? null };
}

/** 账号下能看到的仓库（前 100 个，按最近更新排序）——「添加仓库」列表用 */
export async function listAvailableRepos() {
  const list = await ghFetch('/user/repos?per_page=100&sort=updated&affiliation=owner,collaborator,organization_member');
  return list.map((r) => ({
    fullName: r.full_name,
    owner: r.owner?.login ?? r.full_name.split('/')[0],
    name: r.name,
    isPrivate: !!r.private,
    defaultBranch: r.default_branch ?? null,
    language: r.language ?? null,
    updatedAt: r.updated_at ?? null,
    cloneUrl: r.clone_url ?? `https://github.com/${r.full_name}.git`,
    description: r.description ?? null,
    // 这个令牌能不能**写**这个仓库（GitHub 的 permissions 告诉我们）。
    // 说明：fine-grained token 永远能**读**所有公开仓库 —— Repository access 限制的是写权限与私有仓库，
    // 所以"只勾了一个仓库、却看见好几个公开仓库"是正常的（2026-10-17 用户问过）。
    canWrite: r.permissions?.push === true,
  }));
}

/* ---------------------------------------------------------------- git 子进程 */

/**
 * 并发里「这一格没东西可跑」的占位：`Promise.all` 里不接受 undefined，
 * 又不想为分支条件写两套代码 —— 等它跟真实结果同形（code 1 = 没跑成），下游的
 * `if (x.code === 0)` 自然把它当失败跳过，判定逻辑一个字都不用改。
 */
const IDLE_GIT = Promise.resolve({ code: 1, out: '' });

/** 异步跑一个命令（别用 spawnSync 卡住整个控制面）
 *
 * `trim: false` 给**机器格式**的输出用（`git status -z`）：它第一条记录可能以空格开头
 * （` M path`），默认 trim 会把那个空格吃掉、整条记录错位。人看的输出才该 trim。 */
function run(file, args, { cwd, env, timeoutMs = 300000, trim = true } = {}) {
  return new Promise((resolve) => {
    const c = spawn(file, args, { cwd, env: { ...process.env, ...env }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    c.stdout.on('data', (d) => (out += d));
    c.stderr.on('data', (d) => (out += d));
    const timer = setTimeout(() => {
      try {
        c.kill();
      } catch {
        /* 已经结束了 */
      }
    }, timeoutMs);
    c.on('exit', (code) => {
      clearTimeout(timer);
      resolve({ code, out: trim ? out.trim() : out });
    });
    c.on('error', (e) => {
      clearTimeout(timer);
      resolve({ code: -1, out: String(e.message ?? e) });
    });
  });
}

/** 令牌走请求头（**别拼进 URL** —— 那会被写进 .git/config，等于泄漏） */
function gitAuthArgs() {
  const t = readToken();
  if (!t) return [];
  return ['-c', `http.extraheader=AUTHORIZATION: basic ${Buffer.from(`x-access-token:${t}`, 'utf8').toString('base64')}`];
}

const GIT_ENV = { GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' };

/** 仓库本地目录：`<数据目录>/repos/<owner>__<name>`；只允许落在这个目录里 */
export function localPathFor(fullName) {
  const [owner, name] = String(fullName).split('/');
  if (!owner || !name || !/^[\w.-]+$/.test(owner) || !/^[\w.-]+$/.test(name)) throw new Error(`仓库名不合法：${fullName}`);
  return path.join(REPOS_DIR, `${owner}__${name}`);
}

/** 默认克隆基目录（2026-10-30，IDEA 同款）：弹窗「目录」格的初始值 = 这里，URL 里认出项目名再拼上去 */
export function defaultReposDir() {
  return REPOS_DIR;
}

const isGitRepo = (dir) => {
  try {
    return fs.existsSync(path.join(dir, '.git'));
  } catch {
    return false;
  }
};

/**
 * 这个目录在哪个**已接入仓库**里？（2026-10-22，节点工作空间）
 *
 * 派活给节点时，控制面用它判断"这个 cwd 能不能让节点自己 clone"：
 * 命中就把 `{fullName, branch}` 记进活里，节点照着在自己那台机器上 clone/pull。
 * 分支读 `.git/HEAD`（一次同步文件读，不 spawn git）—— 那是总机现在停在的分支，
 * 节点对齐它，干完的改动才落在同一条线上。
 *
 * 只认已接入清单里的仓库（localPath 是它们 clone 的落点）—— 用户随便指的一个
 * 目录里哪怕真有 .git，总机也不知道它的 remote，冒然发给节点去 clone 是猜。
 * 不在仓库里返回 null，调用方去走路径映射那一路。
 */
export function repoForCwd(cwd) {
  if (!cwd) return null;
  const canon = (p) => String(p ?? '').trim().replace(/[\\/]+/g, '/');
  const cw = canon(cwd);
  if (!cw) return null;
  const win = process.platform === 'win32';
  for (const r of store.listGitRepos()) {
    const lp = canon(r.localPath);
    if (!lp) continue;
    const inside = win
      ? cw.toLowerCase() === lp.toLowerCase() || cw.toLowerCase().startsWith(lp.toLowerCase() + '/')
      : cw === lp || cw.startsWith(lp + '/');
    if (!inside) continue;
    let branch = null;
    try {
      const head = fs.readFileSync(path.join(lp, '.git', 'HEAD'), 'utf8').trim();
      const m = /^ref: refs\/heads\/(.+)$/.exec(head);
      if (m) branch = m[1];
    } catch {
      /* HEAD 读不到（裸仓库/异常克隆）就不带分支 —— 节点按默认分支处理 */
    }
    return { fullName: r.fullName, branch, localPath: r.localPath };
  }
  return null;
}

/**
 * 接入一个仓库：克隆到本地（已经克隆过的就拉一下），并记进表。
 * 返回表里的那一行。
 */
/**
 * remote 地址跟 `owner/name` 是不是同一个仓库（https / ssh / 带 .git 都算）。
 * 只用来给个提醒，**不拿它当闸门** —— 有人故意改 remote（fork、镜像）也是合理的。
 */
function sameRepo(url, fullName) {
  const u = String(url ?? '')
    .trim()
    .replace(/^git@([^:]+):/, 'https://$1/')
    .replace(/\.git$/, '')
    .replace(/\/$/, '')
    .toLowerCase();
  return u.endsWith('/' + String(fullName).toLowerCase());
}

/*
 * 从 origin URL 反推 owner/name（2026-10-30 用户实报：仓库那格填了个中文名、点接入"没反应"）。
 * 认三种常见写法：git@host:owner/name.git、ssh://git@host/owner/name.git、https://host/owner/name(.git)。
 * 认不出来返回 null —— 上层决定报什么错。
 */
function repoFromRemote(url) {
  const s = String(url ?? '')
    .trim()
    .replace(/^git@([^:]+):/, 'https://$1/')
    .replace(/\.git$/, '')
    .replace(/\/$/, '');
  const m = /^https?:\/\/[^/]+\/([\w.-]+)\/([\w.-]+)$/.exec(s);
  return m ? `${m[1]}/${m[2]}` : null;
}

/**
 * origin URL → **GitHub 的** owner/name（2026-11-20，仓库身份落库）。
 *
 * 和 repoFromRemote 的区别只有一个，但很重要：**只认 github.com**。
 * repoFromRemote 认的是"任意站点的 owner/name"（本地托管时拿来填 owner/name 两列）；
 * 这个函数回答的是"这行仓库在 GitHub 那边是谁"—— gitee 的 origin 不能变成 GitHub API 的 slug。
 *
 * 认三种写法：`git@github.com:owner/name.git`、`ssh://git@github.com/owner/name.git`、
 * `https://github.com/owner/name(.git)`（www 也认）。认不出返回 null。
 */
function ghRefFromRemote(url) {
  const s = String(url ?? '')
    .trim()
    .replace(/^git@([^:]+):/, 'https://$1/')
    .replace(/^ssh:\/\/git@([^/]+)\//, 'https://$1/')
    .replace(/\.git$/, '')
    .replace(/\/$/, '');
  const m = /^https?:\/\/(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+)$/i.exec(s);
  return m ? `${m[1]}/${m[2]}` : null;
}

/**
 * 按 **URL** 接入（2026-10-30，弹窗加「仓库 URL」来源，IDEA 克隆仓库同款）：
 *   · github.com 的 URL → 按 owner/name 接入，GitHub 全功能（元数据、PR 照常）；
 *   · 别的站（gitee 等）→ 克隆 / 记路径照常，但 fullName 带上 host 前缀
 *     （gitee.com/xx/yy —— 故意不做成 owner/name 形状，前端就不画 GitHub 那套 PR）。
 * 给了 localPath = 用本地现成的克隆（核对 origin）；没给 = 克隆到数据目录。
 */
export async function connectByRemoteUrl(remoteUrl, localPath = null) {
  const raw = String(remoteUrl ?? '').trim().replace(/\.git$/, '').replace(/\/$/, '');
  if (!raw) throw new Error('URL 不能空');
  const mm =
    /^git@([^:/]+)[:/]([\w.-]+)\/([\w.-]+)$/.exec(raw) ??
    /^ssh:\/\/git@([^/]+)\/([\w.-]+)\/([\w.-]+)$/.exec(raw) ??
    /^https?:\/\/([^/]+)\/([\w.-]+)\/([\w.-]+)$/.exec(raw);
  if (!mm) throw new Error('认不出这个 URL 的 owner/name —— 要形如 https://github.com/owner/name.git 或 git@host:owner/name.git');
  const host = mm[1].toLowerCase();
  const owner = mm[2];
  const name = mm[3];
  const isGh = /^(www\.)?github\.com$/.test(host);
  const clean = isGh ? `${owner}/${name}` : `${host}/${owner}/${name}`;
  if (store.getGitRepoByFullName(clean)) throw new Error('这个仓库已经接入过了');

  const recordUrl = (dir, note, warning, defaultBranch, remote = null) => {
    /* 身份在**接入这一刻**定下来（2026-11-20）：ghRef 从 origin 解析，解析不出来但用户
       给的就是 github.com 的 URL，就用 URL 里的 owner/name。之后本地目录怎么改名/挪位置，
       这一行都还是同一个仓库。 */
    const ghRef = ghRefFromRemote(remote) ?? (isGh ? clean : null);
    const row = store.addGitRepo({
      fullName: clean,
      owner,
      name,
      isPrivate: 0,
      defaultBranch: defaultBranch ?? null,
      localPath: dir,
      language: null,
      ghRef,
      remoteUrl: remote ? String(remote).trim() : null,
    });
    return { repo: store.touchGitRepoSync(row.id), note, warning };
  };

  /*
   * 本地已有目录：不克隆，核对 origin 指向是不是这个 URL。
   * **空目录例外**（2026-10-30 用户问"选一个空目录会怎么样"，IDEA 同款语义）：
   * 目录存在但是空的 = 当作克隆目标，直接克隆进去 —— 用户特意选了个目录，就是想放这儿。
   */
  let emptyDirTarget = null;
  if (localPath) {
    const dir = path.resolve(String(localPath).trim());
    if (!fs.existsSync(dir)) {
      /* 目录还不存在（2026-10-30 用户定稿，IDEA 同款：弹窗「目录」= 基目录 + 从 URL 拼的项目名，
         那个路径是预估的、多半还没有）→ 当作克隆目标，克隆时建。 */
      emptyDirTarget = dir;
    } else if (!isGitRepo(dir)) {
      const entries = fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n !== '.DS_Store' && n !== 'Thumbs.db') : [];
      if (entries.length) throw new Error(`这个目录不是 git 仓库（有别的文件、没有 .git）：${dir}`);
      emptyDirTarget = dir; // 空目录：落到下面当克隆目标
    } else {
      if (store.getGitRepoByPath(dir)) throw new Error('这个目录已经接入过了');
      const origin = await run('git', ['remote', 'get-url', 'origin'], { cwd: dir, env: GIT_ENV });
      let warning = null;
      if (origin.code !== 0) warning = '这个目录没有 origin ——「更新项目 / 推送」不可用';
      else if (!sameRepo(origin.out, `${host}/${owner}/${name}`))
        warning = `本地 origin 指向 ${origin.out.trim()}，跟 ${raw} 不一致（fork 或镜像？）`;
      const head = await run('git', ['symbolic-ref', '--short', 'HEAD'], { cwd: dir, env: GIT_ENV });
      return recordUrl(dir, '使用本地已有目录（没有另建克隆）', warning, head.code === 0 ? head.out : null, origin.code === 0 ? origin.out : null);
    }
  }

  /* 克隆：github 走令牌认证，别的站裸 clone（私有仓库会要凭据 —— GIT_ENV 已禁交互提示）。
     目标目录：用户给了空目录 = 就克隆到那儿（emptyDirTarget）；没给 = 数据目录。 */
  const dir = emptyDirTarget ?? (isGh ? localPathFor(clean) : path.join(REPOS_DIR, `${host.replace(/\./g, '-')}__${owner}__${name}`));
  if (!emptyDirTarget) fs.mkdirSync(REPOS_DIR, { recursive: true });
  else fs.mkdirSync(path.dirname(dir), { recursive: true }); // 预估路径的父目录也可能还没有（git 只建叶子）
  const auth = isGh ? gitAuthArgs() : [];
  let note = '';
  if (isGitRepo(dir)) {
    const r = await run('git', [...auth, 'fetch', '--prune', 'origin'], { cwd: dir, env: GIT_ENV });
    if (r.code !== 0) {
      const net = gitNetworkFailure(r.out);
      if (net) gitFail('E1204', net);
      throw new Error(`本地已有目录、但拉取失败：${r.out.split('\n').slice(-3).join(' ')}`);
    }
    note = '本地已有克隆，已拉取';
  } else if (fs.existsSync(dir) && fs.readdirSync(dir).filter((n) => n !== '.DS_Store' && n !== 'Thumbs.db').length) {
    throw new Error(`目录已存在但不是 git 仓库：${dir}（手动挪走再试）`);
  } else {
    const r = await run('git', [...auth, 'clone', '--quiet', raw, dir], { env: GIT_ENV });
    if (r.code !== 0) throw new Error(`克隆失败：${r.out.split('\n').slice(-3).join(' ')}`);
    note = emptyDirTarget ? '已克隆到你选的目录' : '已克隆';
  }
  const head = await run('git', ['symbolic-ref', '--short', 'HEAD'], { cwd: dir, env: GIT_ENV });
  let warning = null;
  if (isGh) {
    try {
      await ghFetch(repoApiPath(clean));
    } catch {
      warning = '令牌读不到这个仓库的元数据（私有仓库要授权），已按 URL 接入';
    }
  }
  return recordUrl(dir, note, warning, head.code === 0 ? head.out : null, raw);
}

/**
 * 接入一个仓库。
 *
 * `localPath`：**本地已经有克隆**时直接用它 —— 不另建一份（用户实报：点了接入又在别处克隆一份，
 * 白占盘、还容易两边不同步）。会核对 origin 指向是不是这个仓库；不一致只**提示**不拦（fork/镜像也合理）。
 */
export async function connectRepo(fullName, info = null, localPath = null) {
  const typed = String(fullName ?? '').trim();

  /*
   * 两条路（2026-10-30 重新定位，用户："这个是把本地的代码托管过来。上面是仓库的名字，下面是路径"）：
   *   ① owner/name  —— 接 GitHub 上的仓库：查元数据、能建 PR；
   *   ② 随便一个名字（中文也行）—— **把本地代码托管进来**：只认本地目录，代码就在本机，
   *      不走 GitHub PR（「更新项目 / 推送」照样能用，那是纯 git，认的是 origin）。
   * 所以名字只在"空"的时候拦人，格式不再是闸门。
   */
  if (!typed) throw new Error('仓库名不能空');
  if (typed.length > 64) throw new Error('仓库名太长（64 字以内）');
  const ghName = /^[\w.-]+\/[\w.-]+$/.test(typed);
  if (!ghName && !localPath) throw new Error('接 GitHub 上的仓库要写成 owner/name；本地代码托管就把本地目录填上');

  const clean = typed;
  if (store.getGitRepoByFullName(clean)) throw new Error('这个仓库已经接入过了');

  /*
   * 元数据**懒加载 + 容错**：本地已有目录这条路不该依赖联网。
   * 私有仓库常见情况：令牌没给它授权（GitHub 只默认开放公开仓库）→ 查 /repos 会 404；
   * 这时仍然要能接入（不克隆、只用本地目录），私有状态就不知道（存 0，界面不显示"私有"）。
   * 本地托管的仓库（名字不是 owner/name）根本不去查 —— 它不是 GitHub 那边的身份。
   */
  let meta = info;
  const getMeta = async () => {
    if (meta) return meta;
    if (!ghName) return null;
    try {
      meta = await ghFetch(repoApiPath(clean));
    } catch {
      meta = null;
    }
    return meta;
  };
  /* originFull = 从本地 origin 反推出的 owner/name（只为填 owner/name 两列，不强求） */
  const record = (dir, note, warning = null, m = null, originFull = null, remote = null) => {
    const slug = originFull ?? (ghName ? clean : null);
    /* 身份落库（2026-11-20）：**origin 说什么就是什么** —— 裸目录名 + GitHub origin
       也要认得出 owner/name；origin 不是 GitHub（纯本地 / gitee）时 ghRef 留空，
       绝不用 fullName 硬凑一个假的 slug。 */
    const ghRef = ghRefFromRemote(remote) ?? (ghName ? clean : null);
    const row = store.addGitRepo({
      fullName: clean,
      owner: m?.owner?.login ?? (slug ? slug.split('/')[0] : ''),
      name: m?.name ?? (slug ? slug.split('/')[1] : clean),
      isPrivate: m?.private ? 1 : 0,
      defaultBranch: m?.default_branch ?? null,
      localPath: dir,
      language: m?.language ?? null,
      ghRef,
      remoteUrl: remote ? String(remote).trim() : null,
    });
    return { repo: store.touchGitRepoSync(row.id), note, warning };
  };

  /* **用本地已有目录**：不克隆，只核对一下。
     空目录例外（与「仓库 URL」来源同一条语义，2026-10-30）：GitHub 来源给了空目录 = 克隆到那儿。 */
  let emptyDirTarget = null;
  if (localPath) {
    const dir = path.resolve(String(localPath).trim());
    if (!fs.existsSync(dir)) {
      /* 目录还不存在（2026-10-30 用户定稿，IDEA 同款：弹窗「目录」= 基目录 + 从 URL 拼的项目名，
         那个路径是预估的、多半还没有）→ 当作克隆目标，克隆时建。 */
      emptyDirTarget = dir;
    } else if (!isGitRepo(dir)) {
      const entries = fs.readdirSync(dir).filter((n) => n !== '.DS_Store' && n !== 'Thumbs.db');
      if (entries.length || !ghName) {
        if (entries.length) throw new Error(`这个目录不是 git 仓库（有别的文件、没有 .git）：${dir}`);
        /* 本地托管没有 URL 可克隆，空目录没意义 —— 保持原来的报错 */
        throw new Error(`这个目录不是 git 仓库（没有 .git）：${dir}`);
      }
      emptyDirTarget = dir; // 空目录：落到下面当克隆目标
    } else {
    const dup = store.getGitRepoByPath(dir);
    if (dup) throw new Error(`这个目录已经接给仓库 ${dup.fullName} 了`);
    const origin = await run('git', ['remote', 'get-url', 'origin'], { cwd: dir, env: GIT_ENV });
    const originFull = origin.code === 0 ? repoFromRemote(origin.out) : null;
    let warning = null;
    if (origin.code !== 0) warning = '这个目录没有 origin —— 接入后「更新项目 / 推送」不可用（本地提交照样能管）';
    else if (ghName && !sameRepo(origin.out, clean)) warning = `本地 origin 指向 ${origin.out}，跟 ${clean} 不一致（fork 或镜像？）`;
    if (!ghName) {
      /* 本地托管：不去查 GitHub，默认分支用本地 HEAD（origin 指向哪个托管站都无所谓） */
      const head = await run('git', ['symbolic-ref', '--short', 'HEAD'], { cwd: dir, env: GIT_ENV });
      const m = { default_branch: head.code === 0 ? head.out : null };
      return record(dir, '使用本地已有目录（本地代码托管，不走 GitHub PR）', warning, m, originFull, origin.code === 0 ? origin.out : null);
    }
    const m = await getMeta();
    if (!m) warning = (warning ? warning + '；' : '') + '令牌读不到这个仓库（私有仓库要授权才读得到元数据），已按本地信息接入';
    // 默认分支：查不到就用本地 HEAD
    if (!m) {
      const head = await run('git', ['symbolic-ref', '--short', 'HEAD'], { cwd: dir, env: GIT_ENV });
      meta = { default_branch: head.code === 0 ? head.out : null };
    }
    return record(dir, '使用本地已有目录（没有另建克隆）', warning, m ?? meta, originFull, origin.code === 0 ? origin.out : null);
    }
  }
  const meta2 = await getMeta();
  if (!meta2) throw new Error('令牌读不到这个仓库（私有仓库要在令牌的 Repository access 里勾上它）');
  meta = meta2;
  /* 目标目录：GitHub 来源给了空目录 = 克隆到你选的目录；没给 = 数据目录 */
  const dir = emptyDirTarget ?? localPathFor(clean);
  if (!emptyDirTarget) fs.mkdirSync(REPOS_DIR, { recursive: true });
  else fs.mkdirSync(path.dirname(dir), { recursive: true }); // 预估路径的父目录也可能还没有（git 只建叶子）
  const url = meta.clone_url ?? `https://github.com/${clean}.git`;

  let note = '';
  if (isGitRepo(dir)) {
    const r = await run('git', [...gitAuthArgs(), 'fetch', '--prune', 'origin'], { cwd: dir, env: GIT_ENV });
    if (r.code !== 0) {
      const net = gitNetworkFailure(r.out);
      if (net) gitFail('E1204', net);
      throw new Error(`本地已有目录、但拉取失败：${r.out.split('\n').slice(-3).join(' ')}`);
    }
    note = '本地已有克隆，已拉取';
  } else if (fs.existsSync(dir) && fs.readdirSync(dir).filter((n) => n !== '.DS_Store' && n !== 'Thumbs.db').length) {
    throw new Error(`目录已存在但不是 git 仓库：${dir}（手动挪走再试）`);
  } else {
    const r = await run('git', [...gitAuthArgs(), 'clone', '--quiet', url, dir], { env: GIT_ENV });
    if (r.code !== 0) {
      const net = gitNetworkFailure(r.out);
      if (net) gitFail('E1204', net);
      throw new Error(`克隆失败：${r.out.split('\n').slice(-3).join(' ')}`);
    }
    note = emptyDirTarget ? '已克隆到你选的目录' : '已克隆';
  }

  return record(dir, note, null, null, null, url);
}

/** 拉一下已接入的仓库（fast-forward；分叉了就说清楚） */
export async function syncRepo(id) {
  const row = store.getGitRepo(id);
  if (!row) throw new Error('仓库不在清单里');
  const r = await run('git', [...gitAuthArgs(), 'pull', '--ff-only'], { cwd: row.localPath, env: GIT_ENV });
  if (r.code !== 0) {
    const out = String(r.out ?? '');
    // 两种最常见的失败先翻译成人话（2026-10-27，分支弹窗「更新项目」实测撞上）：
    // 新建的本地分支还没推过、没有 upstream；本地和远端各有各的提交。
    if (/no tracking information/i.test(out)) {
      throw new Error('当前分支还没推上去过、没有上游 —— 先推一次（「推送」或建 PR），之后就能拉了');
    }
    if (/not possible to fast-forward|divergent/i.test(out)) {
      throw new Error('本地和远端分叉了（各有各的提交），拉不动 —— 先把你的提交推出去，或去那个目录把历史理一下');
    }
    const net = gitNetworkFailure(out);
    if (net) gitFail('E1204', net);
    throw new Error(`拉取没成功：${out.split('\n').slice(-4).join(' ')}`);
  }
  return store.touchGitRepoSync(row.id);
}

/**
 * 「主干」= 平台永远不删、也不许直接提交的那几条（2026-10-30）。
 * 删之前另有"已合并 + 无开着的 PR"兜底。
 */
function isTrunkBranch(name) {
  return /^(main|master|develop|trunk)$/i.test(String(name ?? '').trim());
}

/**
 * 「平台建的分支」= 合完可以顺手删的那些：老前缀 `bandi/…`（存量）或新规范 `<type>/<短描述>`。
 * 人自己起的 `feature/foo` 不在其中 —— 删了是砸人正在干的活，界面上勾了也不删，只把"没删"说出来。
 */
export function isPlatformBranchName(name) {
  const n = String(name ?? '').trim();
  return /^bandi\//.test(n) || new RegExp(`^(${BRANCH_TYPE_ALT})/[a-z0-9][a-z0-9.-]*$`).test(n);
}

/**
 * **合并之后的本地收尾**（2026-10-25）：切回 base、拉最新、删掉本地源分支。
 *
 * 为什么必须做：PR 是在 GitHub 上合的，本地克隆不会自己变 —— 不收尾，人还停在源分支上，
 * 本地 main 也是旧的，下一个任务从旧代码开始（用户实问「合并完还要自己切回 main、拉更新，
 * 能不能集成到平台」）。自动合并（pr-review.doMerge）与手动合并（routes/git.mjs mergeOne）
 * 共用这一处，不再各写一份。
 *
 * 保守边界（宁可不收，也不把人正在干的活搅了）：
 *   · 工作区有未提交改动 → 不动，只说明（正在写代码的树基本都不干净，这一条就是护栏）；
 *   · 当前分支既不是 PR 源分支、也不是 base → 不动（人在别的分支上干活）；
 *   · `pull --ff-only` 分叉就失败，不硬合；
 *   · 删本地分支：只删**功能分支**（不是 base、也不是主干）、且本地 HEAD 与 PR 的 headSha 完全一致的（没有本地独有提交）；
 *     对不上就留着并说明 —— 删分支可以，删掉没推过的提交不行。
 *
 * @param {string} repo fullName
 * @param {{base?: string, head?: string|null, headSha?: string|null, deleteLocal?: boolean}} opts
 *        base 缺省用仓库记录的默认分支；head 为空 = 「当前分支就是要收的那条」（手动「回 base」按钮）
 */
export async function settleAfterMerge(repo, { base = null, head = null, headSha = null, deleteLocal = true } = {}) {
  const row = store.getGitRepoByRef(repo);
  if (!row?.localPath || !isGitRepo(row.localPath)) {
    return { settled: false, skipped: 'no-local', note: '本地没有这个仓库的克隆，没动本地' };
  }

  let st;
  try {
    st = await workState(row);
  } catch (e) {
    return { settled: false, skipped: 'status-failed', note: `读不到本地状态，没动：${String(e?.message ?? e).slice(0, 120)}` };
  }
  if (st.detached) return { settled: false, skipped: 'detached', note: '本地不在任何分支上（detached HEAD），没动' };
  if (st.dirtyCount) {
    return { settled: false, skipped: 'dirty', note: `本地还有 ${st.dirtyCount} 个未提交改动，没替你切分支（先自己处理掉再来）` };
  }

  const baseName = String(base || row.defaultBranch || '').trim();
  if (!baseName) return { settled: false, skipped: 'no-base', note: '不知道 base 是哪个分支，没动本地' };

  // 手动「回 base」：head 空 = 当前这条分支就是要离开的那条；自动合并：只认 PR 的源分支
  const from = head || st.branch;
  if (st.branch !== baseName && st.branch !== from) {
    return { settled: false, skipped: 'other-branch', note: `本地当前在 ${st.branch}，不是这条 PR 的分支，没动` };
  }

  let switched = false;
  if (st.branch !== baseName) {
    const co = await gitIn(row.localPath, ['checkout', baseName], { timeoutMs: GIT_FAST_MS });
    if (co.code !== 0) {
      return { settled: false, skipped: 'checkout-failed', note: `切回 ${baseName} 没成：${co.out.split('\n').slice(-3).join(' ')}` };
    }
    switched = true;
  }

  /*
   * 显式写 `origin <base>`：本地 main 不一定设置过 upstream（手动接入的克隆、测试仓库都常见），
   * 裸 `git pull` 会在这种仓库上直接失败（"There is no tracking information"）。
   * 目标分支已经明确了，就不该再依赖 upstream 配置。
   */
  const pull = await gitIn(row.localPath, ['pull', '--ff-only', 'origin', baseName], { timeoutMs: GIT_PUSH_MS });
  const pulled = pull.code === 0;
  const upToDate = pulled && /Already up[- ]to[- ]date/i.test(pull.out);
  let pullNote = null;
  if (!pulled) pullNote = `拉取没成功：${pull.out.split('\n').slice(-3).join(' ')}`;

  let deleted = null;
  let deleteNote = null;
  const branchToDelete = from && from !== baseName && !isTrunkBranch(from) ? from : null;
  if (deleteLocal && branchToDelete) {
    let okToDelete = false;
    if (headSha) {
      // 自动合并：本地这条分支的 HEAD 必须**正好**是 PR 的 head —— 有本地独有提交就别删
      const sha = await gitIn(row.localPath, ['rev-parse', branchToDelete], { timeoutMs: GIT_FAST_MS });
      okToDelete = sha.code === 0 && sha.out === headSha;
      if (!okToDelete) deleteNote = `本地分支 ${branchToDelete} 上有没推过的提交，没删`;
    } else {
      // 手动「回 base」：pull 成功后 main 已包含它，`-D` 后再交给 git 的合并检查兜底
      okToDelete = pulled;
    }
    if (okToDelete) {
      // 自动合并传了 headSha（已核对过提交就是 PR 的那个）→ 可以 -D；
      // 手动「回 base」没有 PR sha → 用 -d，让 git 自己检查"已合并"再删，避免误删没推过的提交
      const del = await gitIn(row.localPath, ['branch', headSha ? '-D' : '-d', branchToDelete], { timeoutMs: GIT_FAST_MS });
      if (del.code === 0) deleted = branchToDelete;
      else deleteNote = `本地分支 ${branchToDelete} 没删掉：${del.out.split('\n').slice(-2).join(' ')}`;
    } else if (!deleteNote) {
      deleteNote = `本地分支 ${branchToDelete} 没删（本地 ${baseName} 还没包含它）`;
    }
  }

  const bits = [switched ? `已切回 ${baseName}` : `已在 ${baseName}`];
  if (pulled) bits.push(upToDate ? '本地是最新的' : '已拉取最新');
  if (pullNote) bits.push(pullNote);
  if (deleted) bits.push(`删了本地分支 ${deleted}`);
  if (deleteNote) bits.push(deleteNote);
  return { settled: true, base: baseName, switched, pulled, deleted, note: bits.join('，') };
}

/** 从清单移除（**不删本地目录** —— 里面可能有你没推的东西） */
export function removeRepo(id) {
  const row = store.getGitRepo(id);
  if (!row) throw new Error('仓库不在清单里');
  store.deleteGitRepo(id);
  return { removed: row, keptPath: row.localPath };
}

/* ---------------------------------------------------------------- 分支 / 改动 / 历史（2026-10-27） */

/**
 * **IDE 式一站式**的本地 git 操作：分支弹窗（列分支/切分支/拉取更新）、
 * 改动管理（单文件 diff / 单文件丢弃 / 普通提交 / 推送）、最近提交历史。
 *
 * 与建 PR 那套的关系：凭据闸（`findSecretPaths`）、提交身份（`commitIdentityArgs`）、
 * 推送翻译（拒收/没权限）**同一套**，不另写一份 —— 两处话说得不一样，人才会疑惑哪边是真的。
 * 全部**只读本地 git**（除了 fetch/push 要联网），界面上点下去就该有反应。
 */

/**
 * 列出本地分支、远程跟踪分支、最近切过的分支、标签（不联网；分支弹窗点开才调）。
 * 「最近」从 HEAD reflog 的 checkout 记录派生（IDE 分支弹窗同款），只留本地分支、去重、限 6 条；
 * 标签按创建时间倒序、限 30 条（清单是给人挑的，不是全量导出）。
 */
export async function listBranches(row) {
  const cwd = row.localPath;
  if (!isGitRepo(cwd)) throw new Error(`本地目录不是 git 仓库（没有 .git）：${cwd}`);
  /* 这六条**互不依赖**（HEAD、本地、远程、标签、上游、reflog），一次并发发完。
     串行时 6×65ms ≈ 400ms，是分支下拉"点开要等一下"的全部原因（2026-11-20 实测 545ms）。 */
  const [headRef, local, remote, tags, ups, rl] = await Promise.all([
    gitIn(cwd, ['symbolic-ref', '--short', '-q', 'HEAD']),
    gitIn(cwd, ['for-each-ref', 'refs/heads', '--format=%(refname:short)']),
    gitIn(cwd, ['for-each-ref', 'refs/remotes', '--format=%(refname:short)']),
    gitIn(cwd, ['for-each-ref', 'refs/tags', '--format=%(refname:short)', '--sort=-creatordate']),
    /*
     * 每个本地分支的上游 + 领先/落后（2026-10-27，对齐 IDEA 分支弹窗）：
     * IDEA 在「最近 / 本地分支」每行右边写 `origin/main`，分支名后面带 `↗1 / ↘2`。
     * 一个 for-each-ref 就够（`%(upstream:short)` + `%(upstream:track)` 是 git 自己算好的），
     * 不用逐分支 rev-list —— 分支多了也不会把下拉拖慢。
     */
    gitIn(cwd, ['for-each-ref', 'refs/heads', '--format=%(refname:short)\t%(upstream:short)\t%(upstream:track)']),
    gitIn(cwd, ['reflog', '--format=%gs', '-n', '80']),
  ]);
  if (local.code !== 0) throw new Error(`读本地分支失败：${local.out.split('\n').slice(-3).join(' ')}`);
  const current = headRef.code === 0 ? headRef.out : null;
  const localNames = local.out.split('\n').map((s) => s.trim()).filter(Boolean);
  const localUpstreams = {};
  if (ups.code === 0) {
    for (const line of ups.out.split('\n')) {
      if (!line.trim()) continue;
      const [name, upstream, track] = line.split('\t');
      if (!name) continue;
      const inner = /^\[(.+)\]$/.exec(String(track ?? '').trim())?.[1] ?? '';
      localUpstreams[name] = {
        upstream: upstream || null,
        ahead: Number(/ahead (\d+)/.exec(inner)?.[1] ?? 0) || 0,
        behind: Number(/behind (\d+)/.exec(inner)?.[1] ?? 0) || 0,
        gone: /gone/i.test(inner),
      };
    }
  }
  // 「最近」= 当前分支打头（IDEA 也把它列在最近里，带 ✓），后面按 reflog 的切出顺序
  const recent = current ? [current] : [];
  if (rl.code === 0) {
    for (const line of rl.out.split('\n')) {
      const m = /^checkout: moving from .+ to (.+)$/.exec(String(line).trim());
      if (!m) continue;
      const to = m[1];
      if (recent.includes(to) || !localNames.includes(to)) continue;
      recent.push(to);
      if (recent.length >= 6) break;
    }
  }
  return {
    current,
    local: localNames,
    localUpstreams,
    // `origin/HEAD` 是"默认分支指向哪"的别名，不是真分支 —— `refname:short` 下它输出裸
    // `origin`（不带 /HEAD 后缀），所以还要排除不含 `/` 的条目（远程分支短名必有 远程名/分支）
    remote: remote.code === 0
      ? remote.out.split('\n').map((s) => s.trim()).filter((s) => s && s.includes('/') && !/\/HEAD$/.test(s))
      : [],
    recent,
    tags: tags.code === 0 ? tags.out.split('\n').map((s) => s.trim()).filter(Boolean).slice(0, 30) : [],
  };
}

/**
 * 新建分支并切过去（IDE 的「新建分支」）：从**当前 HEAD**拉出。
 * 故意**不做脏工作区闸**：`checkout -b` 不动任何文件，把没提交的改动顺手带到新分支上
 * 正是"干到一半想开新线"的用法（IDE 也这样）；真正会动文件的 checkout（切已有分支）
 * 才在 checkoutBranch 里拦。detached HEAD 也能建（从当前那个 commit 拉出，是 recovery 正路）。
 */
export async function createBranch(row, name) {
  const cwd = row.localPath;
  if (!isGitRepo(cwd)) throw new Error(`本地目录不是 git 仓库（没有 .git）：${cwd}`);
  // 新分支按新规矩命名（`<type>/<短描述>`）；老分支照用不追溯，见 assertNewBranchName
  const b = await assertNameForCreate(cwd, name, { repoName: row.name });
  const co = await gitIn(cwd, ['checkout', '-b', b], { timeoutMs: GIT_FAST_MS });
  if (co.code !== 0) {
    const out = String(co.out ?? '');
    if (/already exists/i.test(out)) throw new Error(`本地已经有分支 ${b} 了 —— 换个名字，或直接在清单里切过去`);
    throw new Error(`建分支没成：${out.split('\n').slice(-3).join(' ')}`);
  }
  return { created: b };
}

/**
 * 切分支（分支弹窗点某一条；标签也走这里 —— `git checkout <tag>` 会进游离 HEAD，
 * 由界面的确认框提前说清，提交/推送在 detached 下各自有明确报错）。
 *
 * 护栏与 `settleAfterMerge` 同一套：脏工作区**不动**、原话带回；git 失败原话带回。
 * 远程分支（`origin/x`）剥掉前缀交给裸 `git checkout` —— git 自己会 dwim 出本地跟踪分支；
 * 本地已有同名分支时就是普通切换，两种情况一条命令都覆盖。
 */
export async function checkoutBranch(row, name) {
  const cwd = row.localPath;
  if (!isGitRepo(cwd)) throw new Error(`本地目录不是 git 仓库（没有 .git）：${cwd}`);
  const target = assertBranchName(String(name ?? '').trim().replace(/^origin\//, ''));
  const st = await workState(row);
  if (st.branch === target) return { switched: false, branch: target, note: `已经在这个分支上了` };
  if (st.dirtyCount) {
    throw new Error(`本地还有 ${st.dirtyCount} 个未提交改动，没替你切分支（先提交或丢弃，再切）`);
  }
  const co = await gitIn(cwd, ['checkout', target], { timeoutMs: GIT_FAST_MS });
  if (co.code !== 0) throw new Error(`切到 ${target} 没成：${co.out.split('\n').slice(-3).join(' ')}`);
  return { switched: true, branch: target };
}

/* ------------------------------------------------------- 凭据闸 v2（2026-11-13） */

/**
 * 读出能扫的文本；null = 没法扫（不存在/已删除、二进制、超过 1MB）。
 * 扫不了 ≠ 有问题：凭据是文本（env/pem/json…），二进制这条链路本来也挡在 keyfile 档的扩展名上。
 */
function readScanText(cwd, relPath) {
  try {
    const full = path.join(cwd, relPath);
    const stat = fs.statSync(full);
    if (!stat.isFile() || stat.size > 1024 * 1024) return null;
    const buf = fs.readFileSync(full);
    if (buf.subarray(0, 8000).includes(0)) return null; // 有 NUL = 二进制
    return buf.toString('utf8');
  } catch {
    return null; // 已删除的文件没有内容可泄，读不到就当干净
  }
}

const secretList = (paths) =>
  `${paths.slice(0, 4).join('、')}${paths.length > 4 ? ` 等 ${paths.length} 个` : ''}`;

/**
 * 凭据闸 v2（2026-11-13，用户实报："作为用户我根本不知道为什么会失败，不应该让用户来处理"）。
 *
 * 文件名只做初筛，命中的分两档 —— 让平台自己消化掉"像"，只把"是"端给人
 * （判据与两档定义见 secret-paths.mjs，钩子走同一份）：
 *   · **实锤档**（.env 本体 / id_rsa / .npmrc…）：按约定就该是凭据，直接拦，
 *     **不问"要不要提交"、没有放行口令** —— `allowSecrets`（界面上那颗危险确认）对这一档
 *     无效：推上去收不回来的东西，确认也不该推。出路是把文件移出改动/改成模板名。
 *   · **像凭据档**（名字带 token/secret/…，如 secret-paths.mjs / token-bucket.mjs）：
 *     内容扫一遍 —— 干净就**自动放行**，用户无感（v1 把自家判据文件都拦下来"等人处理"，
 *     那次教训：机器能判的别甩给人）；扫出密钥特征才拦，报错里带命中原因与出路，
 *     雇主显式确认（allowSecrets）可以放 —— 这才是配得上人工决策的灰区。
 *
 * 返回放行备注（给界面/流程结果留痕）；该拦的直接 throw。
 */
async function secretGate(cwd, entries, { allowSecrets = false } = {}) {
  const { keyfiles, wordy } = classifySecretSuspects(entries.map((f) => f.path));
  const notes = [];
  const hits = [];
  for (const p of wordy) {
    const text = readScanText(cwd, p);
    if (text === null) {
      notes.push(`${p} 文件名像凭据，但内容没法扫（二进制/太大/已删除）—— 按名字放行，自己把关`);
      continue;
    }
    const why = scanContentForSecrets(p, text);
    if (why) hits.push(`${p}（${why}）`);
    else notes.push(`${p} 文件名像凭据，内容扫描没有密钥特征，已放行`);
  }
  if (keyfiles.length) {
    throw new Error(
      `改动里有按约定就该是凭据的文件：${secretList(keyfiles)} —— 这一档推上去就收不回来，平台不提供放行口令。` +
        '把它移出这次改动（要提交模板就改名成 .env.example 这类）；里面的密钥要是已经泄露过，先去轮换再动',
    );
  }
  if (hits.length && !allowSecrets) {
    throw new Error(
      `内容扫描发现像真实密钥的东西：${secretList(hits)} —— 提交即泄露。` +
        '移出改动、挪进 tests/fixtures 这类豁免位、或改成明显的占位值；雇主也可以在界面上显式确认放行',
    );
  }
  return notes;
}

/**
 * 普通提交（**不建 PR、不推送**）：把工作区改动收到分支上。
 * 与建 PR 共用凭据闸（`secretGate` v2）：名字像凭据的先扫内容，干净自动放行；
 * 实锤档与内容实锤才拦 —— 只有内容灰区那档才轮到界面上那颗危险确认。
 *
 * ⚠️ 站在 base（main）上提交会自动先拉一条分支（`autoBranch` 如实回给界面）：
 * 主分支只接受 PR 合进来，不接受本地提交 —— 2026-10-29 定下的规矩。
 */
export async function commitAll(row, { message, allowSecrets = false, paths = null, branch = null } = {}) {
  const msg = String(message ?? '').trim();
  if (!msg) throw new Error('提交说明是空的 —— 一句话说清这次改了什么');
  const st = await workState(row);
  if (st.detached) throw new Error('当前不在任何分支上（detached HEAD）—— 先在那个目录 checkout 回一个分支再提交');
  if (!st.dirtyCount) throw new Error('工作区是干净的，没有可提交的改动');
  /* 勾选提交（2026-10-27，用户："加选择框允许选择提交"）：paths 给了就只收勾选的，
     模式与 commitAndPush 同款 —— 对不上（期间文件变了）直接拒，别静默改提交内容。 */
  const subset = Array.isArray(paths) && paths.length > 0;
  const picked = subset ? st.dirty.filter((f) => paths.includes(f.path)) : st.dirty;
  if (subset && picked.length !== paths.length) {
    throw new Error('选中的文件和工作区对不上了（期间有人动过）—— 重新看一次改动再提交');
  }
  const secretNotes = await secretGate(row.localPath, picked, { allowSecrets });

  /*
   * **主分支闸**（2026-10-29 用户："main 不应该直接提交 —— 提交时就该检查，在 main 上就提示新建分支"）。
   *
   * 以前这里直接在当前分支上 `git commit`：人站在 main 上一提交，main 就被本地提交污染了
   * （随后只能在建 PR 时从 HEAD 补一条分支兜住 —— 那是事后擦屁股，主分支历史已经脏了）。
   * 现在提交前先看一眼：站在 base 上就先拉一条分支，提交落在新分支上，main 一条提交都不多。
   *
   * 不"报错挡人"：挡住等于让人先手动切分支再回来重来（多一步，且他多半不知道叫什么名）。
   * 默认名由服务端给（`suggestBranchName`，界面上那张卡里看得见、能改）。
   */
  const base = row.defaultBranch || null;
  const branchName = branch ? await assertNameForCreate(row.localPath, branch, { repoName: row.name }) : null;
  let autoBranch = null;
  if (base && st.branch === base) {
    const target = branchName ?? suggestBranchName(msg, new Date(), { repoName: row.name });
    if (target === base) throw new Error(`不能直接提交到 ${base}（主分支）—— 给这条改动起个分支名`);
    const create = await gitIn(row.localPath, ['checkout', '-b', target], { timeoutMs: GIT_FAST_MS });
    if (create.code !== 0) {
      // 分支已存在就切过去接着用（同一个分支上补一次提交是常态），不动它的历史
      const reuse = await gitIn(row.localPath, ['checkout', target], { timeoutMs: GIT_FAST_MS });
      if (reuse.code !== 0) {
        throw new Error(`从 ${base} 拉分支 ${target} 没成：${(create.out || reuse.out).split('\n').slice(-3).join(' ')}`);
      }
    }
    autoBranch = { from: base, to: target };
  }
  const onBranch = autoBranch?.to ?? st.branch;
  const idArgs = await commitIdentityArgs(row.localPath);
  const addTargets = addTargetsOf(picked);
  // 全是"已暂存的删除"时 targets 为空：整提（非子集）补一把 -A 兜底；子集时什么都不 add
  //（勾的都在 index 里了，再 -A 会把没勾的也带上）
  const addArgs = addTargets.length ? ['add', '-A', '--', ...addTargets] : subset ? null : ['add', '-A'];
  if (addArgs) {
    const add = await gitIn(row.localPath, addArgs, { timeoutMs: GIT_FAST_MS });
    if (add.code !== 0) throw new Error(`git add 没成：${add.out.split('\n').slice(-3).join(' ')}`);
  }
  const commit = await gitIn(row.localPath, [...idArgs, 'commit', '-m', msg]);
  if (commit.code !== 0) throw new Error(`提交没成：${commit.out.split('\n').slice(-4).join(' ')}`);
  const sha = await gitIn(row.localPath, ['rev-parse', 'HEAD']);
  return { committed: { sha: sha.code === 0 ? sha.out : null, subject: msg }, branch: onBranch, files: picked.length, autoBranch, secretNotes };
}

/**
 * 「生成提交说明」要的素材（2026-10-29）。
 *
 * 只取**勾选的**那批文件（没勾就是整片工作区），跟 commitAll 的口径保持一致 ——
 * 说明跟真提交进去的内容对不上，比没有说明更糟。
 *
 * 三块信息，都是模型写得准的最小集：
 *   · `files`  路径 + porcelain 状态（M/A/D/??）
 *   · `stat`   `git diff --stat` 的原文（行数增减）
 *   · `diff`   截断到 maxDiffChars 的 diff 正文
 * 未跟踪文件不在 `git diff` 里，单独给一份清单，让模型知道"这几个是新加的"。
 */
export async function changeDigest(row, { paths = null, maxDiffChars = 4000 } = {}) {
  const st = await workState(row);
  if (!st.dirtyCount) throw new Error('工作区是干净的，没有可提交的改动');
  const subset = Array.isArray(paths) && paths.length > 0;
  const picked = subset ? st.dirty.filter((f) => paths.includes(f.path)) : st.dirty;
  if (!picked.length) throw new Error('勾选的文件不在改动里了（期间有人动过）—— 重新看一次改动再生成');

  const files = picked.map((f) => ({ path: f.path, status: String(f.status) }));
  const tracked = files.filter((f) => f.status !== '??').map((f) => f.path);
  const untracked = files.filter((f) => f.status === '??').map((f) => f.path);

  let stat = '';
  let diff = '';
  if (tracked.length) {
    const s = await gitIn(row.localPath, ['diff', 'HEAD', '--stat', '--', ...tracked], { timeoutMs: GIT_FAST_MS });
    if (s.code === 0) stat = s.out;
    const d = await gitIn(row.localPath, ['diff', 'HEAD', '--', ...tracked], { timeoutMs: GIT_FAST_MS });
    if (d.code === 0) diff = d.out;
  }
  return {
    fullName: row.fullName,
    branch: st.branch,
    files,
    untracked,
    stat,
    diff: diff.slice(0, maxDiffChars),
    diffTruncated: diff.length > maxDiffChars,
  };
}


/**
 * 「连不上远端」的识别与翻译（push / fetch / clone 共用，**纯函数**，E1204）。
 * 命中返回一句人话（原始信息垫底），没命中返回 null —— 调用方照旧走自己的报错路。
 */
export function gitNetworkFailure(text) {
  const t = String(text ?? '');
  if (!/Failed to connect|Could not resolve host|Connection (timed out|refused)|connect(?:ion)? timed out|over proxy|SSL certificate problem/i.test(t)) return null;
  const raw = t.split('\n').map((l) => l.trim()).filter(Boolean).slice(-2).join(' ');
  const host = t.match(/(?:Failed to connect to|Could not resolve host:)\s*([^\s:]+)/i)?.[1] ?? 'github.com';
  return `连接不上 ${host}。检查网络/代理，恢复后重试。原始信息：${raw}`;
}

/**
 * 把 `git push` 的失败输出翻译成**报错规范**的形态（**纯函数**，冒烟直接钉）。
 *
 * 报错规范（2026-11-14 定；码表唯一真源是 apps/server/src/error-codes.mjs）：
 * 每条面向人的错 = **错误码 + 一句结论 + 出路**，原始输出永远垫底 —— 排障要它，但它不该抢第一眼。
 * 2026-11-14 实报：代理没通时，用户在流程卡上看到的是一整条 curl 原文
 * （"Failed to connect to github.com:443 over proxy 127.0.0.1 …"）。这属于**常见报错**，
 * 该有码有人话（"连接不上 GitHub"），而不是每次都让人自己读 fatal。
 *
 * git 域码表（E12xx，对齐 http.mjs 的分段）：
 *   E1201 分支保护规则挡的   E1202 历史/同名分支冲突   E1203 令牌权限不够
 *   E1204 连不上远端（网络/代理/DNS）                  E1299 没认出来的推送失败
 *
 * 返回 `{ code, text }`；调用方用 `GitError` 抛 —— 文案直接进界面，`.code` 供路由/程序透传。
 *
 * 2026-10-27 实报（翻译为什么先认"保护规则"）：人往 `main` 直接推，被 GitHub 规则集拒了，
 * 应用却按"非快进"那档说「远端有本地没有的提交 —— 先点同步」，完全反了（本地其实是领先的）。
 * 原始输出长这样：
 *
 *   remote: - Changes must be made through a pull request.
 *   remote: - Required status check "gate" is expected.
 *   ! [remote rejected] main -> main (push declined due to repository rule violations)
 *
 * 所以**先认"保护规则"这一档**（它同样带 `[remote rejected]`，必须先于非快进判断），
 * 并把 `remote:` 里的规则原话带上 —— 人得知道挡他的是"必须走 PR"还是"gate 没过"。
 *
 * @param {string} out  git push 的输出（stdout + stderr）
 * @param {{branch?: string|null, remote?: string, base?: string|null, rejectedHint?: 'sync'|'rename'}} opts
 */
export function translatePushFailure(out, { branch = null, remote = 'origin', base = null, rejectedHint = 'sync' } = {}) {
  const text = String(out ?? '');
  const raw = text.split('\n').map((l) => l.trim()).filter(Boolean).slice(-4).join(' ');
  const ruleLines = text
    .split('\n')
    .map((l) => l.replace(/^remote:\s*/, '').trim())
    .filter((l) => l && /\b(pull request|required status check|repository rule|protected branch)\b/i.test(l))
    .slice(0, 3);
  const rules = ruleLines.length ? `（${ruleLines.join('；')}）` : '';

  // ① 分支保护 / ruleset —— 不是"你落后了"，是"这个分支不许直接推"（E1201）
  if (/push declined due to repository rule|must be made through a pull request|protected branch|required status check|GH006/i.test(text)) {
    const who = `${remote}${branch ? ` 的 ${branch}` : ''}`;
    return base && branch === base
      ? gitFailure('E1201', `推不上去：${who} 是 base 分支、有保护规则${rules} —— 不能直接推。改成切一条新分支推上去、建 PR，等 gate 检查绿了再合并。平台**不会强推**，也绕不过保护。原始信息：${raw}`)
      : gitFailure('E1201', `推不上去：${who} 分支有保护规则${rules} —— 不能直接推。改成推一条新分支、建 PR（平台不会强推，也绕不过保护）。原始信息：${raw}`);
  }
  // ② 快进不了：远端有你本地没有的提交（这才是"先更新"那种）（E1202）
  if (/rejected|non-fast-forward/i.test(text)) {
    return gitFailure(
      'E1202',
      rejectedHint === 'rename'
        ? `远端已经有一个不同的 ${branch ?? '同名'} 分支（推送被拒）。平台**不会强推** —— 换一个分支名，或先在那个目录把分支理干净。原始信息：${raw}`
        : `远端有本地没有的提交（推送被拒）。平台**不会强推** —— 点开分支下拉的「更新项目」拉一次再推；分叉了拉不动就去那个目录理历史。原始信息：${raw}`,
    );
  }
  // ③ 权限（E1203）
  if (/Permission denied|403|Authentication failed|invalid credentials|Write access/i.test(text)) {
    return gitFailure('E1203', `推不上去：这个令牌对 ${remote} 没有 Contents: write（或在 Repository access 里没选中它）。原始信息：${raw}`);
  }
  // ④ 连不上远端（网络 / 代理 / DNS）—— 最高频的一档，curl 原文不糊脸上（E1204）
  const net = gitNetworkFailure(text);
  if (net) return gitFailure('E1204', net);
  // ⑤ 没认出来的也带码（E1299）：排障时能和"常见档"区分开，原文附上
  return gitFailure('E1299', `推送失败（没认出的原因）：${text.trim() || 'git 没给原因'}`);
}

/**
 * 推送当前分支（普通 push，**绝不强推**）。
 * 与 commitAndPush 只有一处不同：建 PR 只往新分支推，这里推的就是人现在站的分支 ——
 * 这是人自己的明确动作，平台不替他挑分支，也不拦"直接推 main"（单人仓库这是常态）；
 * 但**仓库自己的规则**（分支保护）会拒，拒了就说清楚是规则挡的（2026-10-27）。
 */
export async function pushCurrent(row) {
  const st = await workState(row);
  if (!st.hasRemote) throw new Error('这个目录没有 origin（手动接入的本地克隆要先把 origin 指回 GitHub）—— 没有 origin 就推不上去');
  if (st.detached) throw new Error('当前不在任何分支上（detached HEAD）—— 先 checkout 回一个分支再推');
  const push = await gitIn(row.localPath, [...gitAuthArgs(), 'push', '--set-upstream', 'origin', `refs/heads/${st.branch}:refs/heads/${st.branch}`], { timeoutMs: GIT_PUSH_MS });
  if (push.code !== 0) {
    const t = translatePushFailure(String(push.out ?? ''), { branch: st.branch, base: row.defaultBranch ?? null });
    gitFail(t.code, t.text);
  }
  return { pushed: st.branch };
}

/** `fetch --prune origin`：给分支弹窗的「拉取更新」用 —— 刷新远程分支清单，不动工作区 */
export async function fetchRepo(row) {
  if (!isGitRepo(row.localPath)) throw new Error(`本地目录不是 git 仓库（没有 .git）：${row.localPath}`);
  const r = await gitIn(row.localPath, [...gitAuthArgs(), 'fetch', '--prune', 'origin'], { timeoutMs: GIT_PUSH_MS });
  if (r.code !== 0) {
    // 连不上是 fetch 的最高频失败（和推送同一张码表，E1204），别把 curl 原文糊给人
    const net = gitNetworkFailure(r.out);
    if (net) gitFail('E1204', net);
    throw new Error(`拉取没成功：${r.out.split('\n').slice(-3).join(' ')}`);
  }
  return { fetched: true };
}

/**
 * HEAD 最近 N 条提交（不联网）。空仓库（一条提交都没有）不算错，回空清单。
 *
 * 2026-11-20 用户："我想要 idea 的那个图形树效果" —— 后端补上画树需要的三样东西：
 *   · `--branches --remotes --tags HEAD`：只沿 HEAD 走永远是一条直线，分支分叉/合并不存在；
 *   · `%P`（父哈希）+ `%H`（全长）：前端按 lane 连父子线，短哈希不够做精确匹配；
 *   · `%D`（refs）：节点上挂「当前分支 / 远程分支 / 标签」的胶囊。
 * `--topo-order` 保证父提交永远排在子提交之后，并行开发时才不会画成回环。
 *
 * 条数（2026-11-20 用户："为啥在 idea 上展示这么多，bandi 只展示一部分"）：
 * 原来写死 50 条，而 IDEA 的 Log 是几百上千条一路滚下来的 —— 下限放到 300，
 * 并多拉一条回来判断「后面还有没有」，前端据此决定要不要摆「加载更多」。
 * 上限 2000：一次 SVG 画几千条线会拖慢整页，再多就该上虚拟滚动了。
 */
export async function recentLog(row, limit = 50) {
  const cwd = row.localPath;
  if (!isGitRepo(cwd)) throw new Error(`本地目录不是 git 仓库（没有 .git）：${cwd}`);
  const n = Math.max(1, Math.min(Number(limit) || 50, 2000));
  const log = await gitIn(cwd, [
    'log', `--max-count=${n + 1}`, '--topo-order', '--date=iso-local',
    '--branches', '--remotes', '--tags', 'HEAD',
    '--pretty=format:%H%x09%h%x09%P%x09%an%x09%ad%x09%D%x09%s',
  ]);
  if (log.code !== 0) return { commits: [], note: log.out.split('\n').filter(Boolean).slice(-1)[0] ?? null };
  const rows = log.out.split('\n').filter(Boolean).map((line) => {
    const [full, sha, parents, author, date, refs, ...rest] = line.split('\t');
    return {
      sha,
      full,
      parents: parents ? parents.split(' ').filter(Boolean) : [],
      author,
      date,
      refs: refs || '',
      subject: rest.join('\t'),
    };
  });
  const more = rows.length > n;
  return { commits: more ? rows.slice(0, n) : rows, more };
}

/**
 * 丢弃指定文件的未提交改动（IDE 的 Rollback）。
 *
 * path 必须在**当下**的工作区清单里 —— 拿着旧清单来丢，要么文件刚被提交/丢弃过，
 * 要么是乱传的路径，都拒。处置按 porcelain 的 X 列分派（Y 列只是工作区态，restore 全兜住）：
 *   · `??` 未跟踪 → `git clean -f`（"丢弃"一个新文件 = 删掉它）；
 *   · `A` 新增（已暂存、HEAD 里没有）→ `git rm -f`（index + 工作区一起清）；
 *   · `R`/`C` 重命名/复制 → 新路径同上，旧路径 `checkout HEAD --` 恢复；
 *   · 其余（M/D/T 或仅工作区态）→ `checkout HEAD --`（index 和工作区一起回到 HEAD）。
 */
export async function discardPaths(row, paths) {
  const list = (Array.isArray(paths) ? paths : [paths]).map((p) => String(p ?? '').trim()).filter(Boolean);
  if (!list.length) throw new Error('没有要丢弃的文件');
  const st = await workState(row);
  if (!st.dirtyCount) throw new Error('工作区是干净的，没有可丢弃的改动');
  const known = new Map(st.dirty.map((f) => [f.path, f]));
  const unknown = list.filter((p) => !known.has(p));
  if (unknown.length) throw new Error(`这些文件不在当前改动清单里（可能刚被提交/丢弃过，刷新一下）：${unknown.slice(0, 3).join('、')}`);
  const discarded = [];
  for (const p of list) {
    const f = known.get(p);
    const xy = String(f.status ?? '');
    const steps = [];
    if (xy === '??') steps.push([['clean', '-f', '--', p]]);
    else if (xy[0] === 'R' || xy[0] === 'C') {
      steps.push([['rm', '-f', '-q', '--', p]], [['checkout', 'HEAD', '--', f.from]]);
    } else if (xy[0] === 'A') steps.push([['rm', '-f', '-q', '--', p]]);
    else steps.push([['checkout', 'HEAD', '--', p]]);
    for (const [args] of steps) {
      const r = await gitIn(row.localPath, args, { timeoutMs: GIT_FAST_MS });
      if (r.code !== 0) throw new Error(`丢弃 ${p} 没成：${r.out.split('\n').slice(-2).join(' ')}`);
    }
    discarded.push(p);
  }
  return { discarded };
}

/**
 * 单个未提交文件的 diff（人看的 unified diff，只读）。
 *
 * 统一用 `git diff HEAD`：把已暂存和未暂存合成"相对 HEAD"的一份，跟 IDE 的 Local Changes
 * 一个口径 —— 分开看 staged/unstaged 对这个界面太细了。未跟踪的文件 diff HEAD 看不见，
 * 先 `add -N`（intent-to-add，轻量登记、不算真暂存，提交时 `add -A` 照样收编）再看。
 */
export async function fileDiff(row, path) {
  const p = String(path ?? '');
  const st = await workState(row);
  const f = st.dirty.find((x) => x.path === p || x.from === p);
  if (!f) throw new Error('这个文件不在当前改动清单里（可能刚被提交/丢弃过，刷新一下）');
  const xy = String(f.status ?? '');
  if (xy === '??') {
    const n = await gitIn(row.localPath, ['add', '-N', '--', f.path], { timeoutMs: GIT_FAST_MS });
    if (n.code !== 0) throw new Error(`登记新文件没成：${n.out.split('\n').slice(-2).join(' ')}`);
  }
  const paths = f.from ? [f.path, f.from] : [f.path];
  const d = await gitIn(row.localPath, ['diff', 'HEAD', '--no-color', '--', ...paths], { timeoutMs: GIT_FAST_MS });
  if (d.code !== 0) throw new Error(`读 diff 没成：${d.out.split('\n').slice(-2).join(' ')}`);
  return { path: f.path, status: xy, diff: d.out };
}

/* ---------------------------------------------------------------- 分支管理（2026-10-27） */

/**
 * 分支名 → 本地 / 远端**已存在**的那个 ref（口径与 `listBranches` 一致）。
 *
 * 名字先过 `assertBranchName`，再由这里拼成 `refs/heads/…` / `refs/remotes/origin/…` ——
 * 绝不把调用方给的字符串直接当 git 参数或路径。远端只认 `origin/` 一种写法
 * （界面「远程分支」那一组给的就是 `origin/x`）。
 */
async function branchRefOf(cwd, rawName) {
  const n = String(rawName ?? '').trim();
  if (!n) throw new Error('没说哪个分支');
  if (n.startsWith('origin/')) {
    const short = assertBranchName(n.slice('origin/'.length));
    const ref = `refs/remotes/origin/${short}`;
    const r = await gitIn(cwd, ['rev-parse', '--verify', '--quiet', ref], { timeoutMs: GIT_FAST_MS });
    if (r.code !== 0 || !r.out) throw new Error(`找不到远端分支 origin/${short}（先点「更新项目」拉一次）`);
    return { ref, name: `origin/${short}` };
  }
  const short = assertBranchName(n);
  const ref = `refs/heads/${short}`;
  const r = await gitIn(cwd, ['rev-parse', '--verify', '--quiet', ref], { timeoutMs: GIT_FAST_MS });
  if (r.code !== 0 || !r.out) throw new Error(`本地没有分支 ${short}（先点「更新项目」拉一次，或看远端分支列表）`);
  return { ref, name: short };
}

/** 远端合并判断的基准：`origin/<base>` 在就用它（远端为准），否则退回本地 base */
async function remoteBaseRef(cwd, baseName) {
  const ob = await gitIn(cwd, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${baseName}`], { timeoutMs: GIT_FAST_MS });
  if (ob.code === 0 && ob.out) return `refs/remotes/origin/${baseName}`;
  return (await branchRefOf(cwd, baseName)).ref;
}

/**
 * **与 base 比较**（只读，IDE 的 Compare with Branch 同款）。
 *
 * 用三点 diff `base...branch`：从两条分支**分叉点**算到 branch 的改动 —— 这才是
 * "这条分支相对 base 改了什么"，两点 diff 会把 base 后来的提交也倒着显示成改动。
 *
 * 返回里带中括号 ref（`baseRef` / `targetRef`），逐文件 diff 复用同一个基准，
 * 不再让前端传 ref 进来（那是把 git 参数交给浏览器）。
 */
export async function compareBranch(row, { branch = null, base = null } = {}) {
  const cwd = row.localPath;
  if (!isGitRepo(cwd)) throw new Error(`本地目录不是 git 仓库（没有 .git）：${cwd}`);
  const baseName = String(base || row.defaultBranch || '').trim();
  if (!baseName) throw new Error('仓库没记默认分支（base）—— 先在仓库设置里填一个');
  const st = await workState(row);
  const target = await branchRefOf(cwd, branch || st.branch || '');
  const baseRef = await branchRefOf(cwd, baseName);
  if (target.ref === baseRef.ref) throw new Error(`和 base（${baseName}）是同一个分支 —— 没有可比的改动`);
  const ns = await gitIn(
    cwd,
    ['-c', 'core.quotepath=false', 'diff', '--name-status', '--no-color', `${baseRef.ref}...${target.ref}`],
    { timeoutMs: GIT_FAST_MS },
  );
  if (ns.code !== 0) throw new Error(`读对比清单没成：${ns.out.split('\n').slice(-2).join(' ')}`);
  const files = ns.out
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [code, a, b] = line.split('\t');
      const kind = String(code ?? '');
      const moved = kind.startsWith('R') || kind.startsWith('C');
      return { code: kind, status: kind[0] || 'M', path: moved ? b : a, from: moved ? a : null };
    });
  const short = await gitIn(cwd, ['diff', '--shortstat', `${baseRef.ref}...${target.ref}`], { timeoutMs: GIT_FAST_MS });
  return {
    base: baseName,
    branch: target.name,
    baseRef: baseRef.ref,
    targetRef: target.ref,
    files,
    shortstat: String(short.out ?? '').trim() || null,
  };
}

/** 对比里单个文件的 diff（path 必须**当下**还在对比清单里 —— 拿旧清单来查一律拒） */
export async function branchFileDiff(row, { branch = null, base = null, path } = {}) {
  const p = String(path ?? '');
  if (!p) throw new Error('要指定文件');
  const cmp = await compareBranch(row, { branch, base });
  const f = cmp.files.find((x) => x.path === p || x.from === p);
  if (!f) throw new Error('这个文件不在对比清单里（可能刚变过，刷新一下再试）');
  const paths = f.from && f.from !== f.path ? [f.path, f.from] : [f.path];
  const d = await gitIn(row.localPath, ['diff', '--no-color', `${cmp.baseRef}...${cmp.targetRef}`, '--', ...paths], {
    timeoutMs: GIT_FAST_MS,
  });
  if (d.code !== 0) throw new Error(`读 diff 没成：${d.out.split('\n').slice(-2).join(' ')}`);
  return { path: f.path, status: f.code, diff: d.out };
}

/**
 * **删分支**（本地 / 远端）。删分支 = 扔提交的最后一道口子，所以护栏比别的动作更紧：
 *
 *   · 不能删 base 分支；
 *   · 本地不能删**当前所在**的分支（要先切走 —— 和 checkout 的脏工作区护栏同一个出发点）；
 *   · 必须**已合并进 base**（`merge-base --is-ancestor` 先挡一道，`git branch -d` 再兜一道）——
 *     没合并的分支一律不删，"删分支把活扔了"不在平台的能力范围内；
 *   · 远端只删**功能分支**（不是 base / main / master / develop）；还得先确认**没有开着的 PR** ——
 *     删掉 PR 的 head 分支等于把那个 PR 弄成"无从查看"，先合/关再删；
 *   · 删远端前先 fetch，合并判断用的是**刚拉到的** origin/<base>，不吃过期引用。
 */
export async function deleteBranch(row, { branch, remote = false, base = null } = {}) {
  const cwd = row.localPath;
  if (!isGitRepo(cwd)) throw new Error(`本地目录不是 git 仓库（没有 .git）：${cwd}`);
  const raw = String(branch ?? '').trim();
  const askRemote = !!remote || raw.startsWith('origin/');
  const name = assertBranchName(raw.replace(/^origin\//, ''));
  const baseName = String(base || row.defaultBranch || '').trim();
  if (!baseName) throw new Error('仓库没记默认分支（base）—— 先在仓库设置里填一个');
  if (name === baseName) throw new Error(`不能删 base 分支（${baseName}）`);

  if (askRemote) {
    if (!isPlatformBranchName(name)) throw new Error(`远端只删平台建的分支（<type>/<短描述> 或老的 bandi/…）；${name} 不是，要删请去 GitHub 上删`);
    if (!readToken()) throw new Error('先连接 GitHub 才能删远端分支（令牌只存本机）');
    // API 只认 owner/name：本地托管行 fullName 可能只是目录名（见 githubRefOf）
    const ref = await githubRefOf(row);
    const open = await findOpenPullForHead(ref, name, row.owner).catch(() => null);
    if (open) throw new Error(`这条分支上还有开着的 PR #${open.number} —— 先把它合掉或关掉，再删分支`);
    const f = await gitIn(cwd, [...gitAuthArgs(), 'fetch', '--prune', 'origin'], { timeoutMs: GIT_PUSH_MS });
    if (f.code !== 0) throw new Error(`拉远端分支状态没成（查网络 / 令牌）：${f.out.split('\n').slice(-2).join(' ')}`);
    const rref = `refs/remotes/origin/${name}`;
    const exist = await gitIn(cwd, ['rev-parse', '--verify', '--quiet', rref], { timeoutMs: GIT_FAST_MS });
    if (exist.code !== 0 || !exist.out) throw new Error(`远端已经没有 ${name} 了（可能刚被人删掉）—— 刷新一下`);
    const merged = await gitIn(cwd, ['merge-base', '--is-ancestor', rref, await remoteBaseRef(cwd, baseName)], {
      timeoutMs: GIT_FAST_MS,
    });
    if (merged.code !== 0) throw new Error(`${name} 还有没合并进 ${baseName} 的提交 —— 先合并（建 PR）再删，别用删分支丢代码`);
    await deleteRemoteBranch(ref, name);
    return { deleted: name, remote: true };
  }

  const st = await workState(row);
  if (st.branch === name) throw new Error(`不能删当前所在的分支（${name}）—— 先切到别的分支`);
  const ref = `refs/heads/${name}`;
  const exist = await gitIn(cwd, ['rev-parse', '--verify', '--quiet', ref], { timeoutMs: GIT_FAST_MS });
  if (exist.code !== 0 || !exist.out) throw new Error(`本地没有分支 ${name}（可能刚删过）—— 刷新一下`);
  const baseRef = await branchRefOf(cwd, baseName);
  const merged = await gitIn(cwd, ['merge-base', '--is-ancestor', ref, baseRef.ref], { timeoutMs: GIT_FAST_MS });
  if (merged.code !== 0) throw new Error(`${name} 还有没合并进 ${baseName} 的提交 —— 先合并（建 PR）再删，别用删分支丢代码`);
  const del = await gitIn(cwd, ['branch', '-d', name], { timeoutMs: GIT_FAST_MS });
  if (del.code !== 0) throw new Error(`删分支没成：${del.out.split('\n').slice(-2).join(' ')}`);
  return { deleted: name, remote: false };
}

/* ---------------------------------------------------------------- agent 的环境 */

/**
 * 给 agent 子进程的环境：**把本机凭据相关的东西全拿掉**（2026-10-17 事故的直接教训）。
 *
 * 删的是：`GIT_*`（凭据助手/配置/询问口令）、`GH_TOKEN`/`GITHUB_TOKEN`、`GCM_*`。
 * 加的是：`GIT_TERMINAL_PROMPT=0`（不许交互式要口令）、`GCM_INTERACTIVE=never`。
 *
 * ⚠️ 说清楚它**不解决**什么：Windows 凭据管理器是"同用户任何进程都能读"的，
 * 真要隔离得换用户/容器跑。这是"把最容易的路堵上"，不是完整沙箱。
 */
export function agentEnv() {
  const env = { ...process.env };
  for (const k of Object.keys(env)) {
    if (/^GIT_/i.test(k) || /^GIT_/i.test(k) || /^GCM_/i.test(k) || /^GH_TOKEN$/i.test(k) || /^GITHUB_TOKEN$/i.test(k)) delete env[k];
  }
  env.GIT_TERMINAL_PROMPT = '0';
  env.GCM_INTERACTIVE = 'never';
  /*
   * 把**我们自己的 node 目录**塞到 PATH 最前（2026-11-03，手机会话实报）。
   *
   * 背景：班底服务本身就是 node 跑的，但这台机器的 node 往往**不在 PATH 上**
   * （桌面壳用打包进 target/debug 的那份 node.exe 起服务）。agent CLI 内部
   * 会经 cmd 再拉 `node`（.cmd shim / 工具脚本），一拉就是 cmd 的
   * 「'node' 不是内部或外部命令」—— GBK 字节落到库里就是一串 ◆ 乱码，一次运行
   * 刷六七行，把真正的报错顶到看不见。
   *
   * 放最前面而不是追加：真装了 node 的机器上同版本优先级不变（我们那份也是
   * 官方 node），而没装的机器就此有了 node 可用。只影响班底派出去的子进程，
   * 不动系统环境。
   */
  const nodeDir = path.dirname(process.execPath);
  /*
   * PATH 并上**注册表此刻**的系统/用户 PATH（2026-11-15 用户实报「环境找不到 git」）。
   *
   * agent 子进程的 PATH 继承的是班底进程启动那一刻的快照 —— 装完 git（或任何 CLI）
   * 之后只重起 agent / 只重起服务都不够，只要桌面壳那个父进程还活着，快照就是旧的，
   * 子进程里 `git` / `node` 一律"命令不可用"，而人查注册表明明是装好的。
   * path-env.mjs 探测 CLI 时早就解过同一类问题（"装完即见，不用重启"），但只管
   * **班底自己找可执行文件**这一层；agent 子进程里的工具解析（git/gh/…）是另一层，
   * 这儿把同一份 `pathDirs()` 并进 PATH 才算补齐。探测与子进程环境从此一个口径：
   * 机器上此刻装了的，agent 就用得到。5 秒记忆化在 path-env.mjs 里，spawn 频率吃不到它。
   */
  const dirs = pathDirs();
  if (!dirs.some((d) => (WIN ? d.toLowerCase() : d) === (WIN ? nodeDir.toLowerCase() : nodeDir))) {
    dirs.unshift(nodeDir);
  }
  env.PATH = dirs.join(path.delimiter);
  return env;
}

/* ---------------------------------------------------------------- PR 联动 */

/** 从「PR 链接」或「owner/name#123」解析 { repo, number }；解析不出返回 null */
export function parsePrRef(input) {
  const s = String(input ?? '').trim();
  let m = /^https?:\/\/github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)/i.exec(s);
  if (m) return { repo: `${m[1]}/${m[2]}`, number: Number(m[3]) };
  m = /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(s);
  if (m) return { repo: m[1], number: Number(m[2]) };
  return null;
}

/**
 * 把「巡检报上来的 PR 信息」归一成卡片上的那五个字段（2026-10-17）。
 *
 * 巡检脚本（`tools/repo-scan.mjs`）手里是 GitHub 的原始形状（`html_url` / `state` / `merged_at`），
 * 卡片要的是另一套。解析不出来的**返回 null** —— 让调用方按"这次没带 PR"处理，
 * 绝不写半截字段进库：少一个 `prNumber`，界面就会画出「PR null」这种没名字的标签。
 */
export function prFieldsOf(pr) {
  const ref = parsePrRef(pr?.url ?? pr?.ref ?? '');
  if (!ref) return null;
  const state = ['open', 'merged', 'closed'].includes(pr?.state) ? pr.state : 'open';
  const title = String(pr?.title ?? '').trim();
  return {
    prRepo: ref.repo,
    prNumber: ref.number,
    prState: state,
    prTitle: title || null,
    prCheckedAt: new Date().toISOString(),
  };
}

/**
 * 列出一个仓库**开着的** PR（走平台令牌，私有仓库也能列）。
 *
 * 给「PR 巡检」定时任务用（2026-10-17）。和 `fetchPull` 的分工：
 *   · 这里是**清单**（列表接口，一次 30 条，不逐条查详情 —— 那是 30 次请求）；
 *   · 单条状态（尤其 merged）只有 `fetchPull` 知道：列表里关掉/合掉的 PR 根本不会出现。
 * 所以巡检是"列表发现新的 + 按卡上记的再查一遍旧的"，两件事都得有。
 */
export async function listOpenPulls(repo) {
  const list = await ghFetch(repoApiPath(repo, '/pulls?state=open&per_page=30&sort=updated&direction=desc'));
  return (Array.isArray(list) ? list : []).map((p) => ({
    number: Number(p.number),
    title: String(p.title ?? ''),
    url: p.html_url ?? `https://github.com/${repo}/pull/${p.number}`,
    author: p.user?.login ?? '',
    draft: !!p.draft,
    // head.sha：这次改动**最新的提交号**。「新 PR」的判定就靠它 —— PR 改描述不算新，
    // 推了新提交（sha 变了）才算新改动、才值得再烧一次模型去审。
    headSha: p.head?.sha ?? null,
    /*
     * 2026-10-27「PR 区域」：把"这条 PR 从哪来、能不能合"摆到行上（原来只有编号/标题/作者）。
     *   · baseRef / headRef → 行上写 `head → base`；
     *   · mergeable / mergeableState → 合并按钮能不能按（conflict / behind / blocked / draft）；
     *   · mergeable 是 GitHub 懒计算的：刚建/刚推可能先回 null，界面按"未知"处理，别当成"能合"。
     */
    baseRef: p.base?.ref ?? null,
    headRef: p.head?.ref ?? null,
    mergeable: typeof p.mergeable === 'boolean' ? p.mergeable : null,
    mergeableState: p.mergeable_state ?? null,
    updatedAt: p.updated_at ?? null,
    // 列表里全是 open（只查 state=open）；显式带上 state，前端认「当前分支 PR 是否开着」
    state: 'open',
  }));
}

/**
 * GitHub 的 check-runs → 一个能放在 PR 行上的结论（**纯函数**，冒烟直接钉）。
 *
 * 为什么归约成一句话就够：界面只需要回答"现在能不能合" —— gate 绿了没、是不是还在跑、
 * 红了是哪条。逐条 check 的细节去 GitHub 看，不在这个列表里摊。
 *
 * 优先级：有任何失败结论 → failure；还有没跑完的 → pending；一条都没有 → none；全绿 → success。
 */
export function summarizeChecks(runs) {
  const list = Array.isArray(runs) ? runs : [];
  if (!list.length) return { state: 'none', total: 0, failed: [], pending: [] };
  const failed = list
    .filter((r) => ['failure', 'timed_out', 'cancelled', 'action_required', 'startup_failure'].includes(r.conclusion))
    .map((r) => r.name)
    .filter(Boolean);
  const pending = list
    .filter((r) => r.conclusion === null || r.conclusion === undefined)
    .map((r) => r.name)
    .filter(Boolean);
  const total = list.length;
  if (failed.length) return { state: 'failure', total, failed, pending };
  if (pending.length) return { state: 'pending', total, failed: [], pending };
  return { state: 'success', total, failed: [], pending: [] };
}

/** 查一条提交的 checks 汇总（PR 区每行用；失败降级成 unknown，不挡别的 PR 显示） */
export async function pullChecks(repo, sha) {
  if (!sha) return { state: 'unknown', total: 0, failed: [], pending: [] };
  const data = await ghFetch(repoApiPath(repo, `/commits/${sha}/check-runs?per_page=100`));
  return summarizeChecks(data?.check_runs);
}

/**
 * base 分支在 GitHub 上有没有保护（2026-12-15 实报：token-station 的 PR #1 合不了）。
 *
 * 为什么需要它：检查门槛（requireGate）的初衷是「main 有分支保护时，检查没跑完会被 GitHub 拒」。
 * 但没配 CI 的仓库（只有 tag 发版 workflow），checks.state 恒为 none，前端 blockReason 就把合并
 * 按钮永久灰掉 —— 连 GitHub 本身都不拦（main 没有保护）也被平台拦死了。
 * 这里只读 `GET /branches/{branch}` 的 `protected`（不需要 admin 权限）；读不到返回 null，
 * 前端按「可能有保护」保守处理，行为不变。
 */
export async function branchProtected(repo, branch) {
  const b = String(branch ?? '').trim();
  if (!b) return null;
  try {
    const data = await ghFetch(repoApiPath(repo, `/branches/${encodeURIComponent(b)}`));
    return typeof data?.protected === 'boolean' ? data.protected : null;
  } catch {
    return null;
  }
}

/**
 * gate 明细（2026-10-29 用户："界面如果不通过就卡住了，得有个修复功能"）：
 * 行上那颗 `gate ✗` 只会说"红了"，人只能跑去 GitHub 翻日志 —— 就地给出**红在哪**：
 *   · runs：这条 headSha 上每条 check 的结论 / 耗时 / 详情链接；
 *   · jobs：失败的下钻一层 —— Actions 那边按 head_sha 找最近一条失败的 run，
 *     带出哪个 job、哪个 step 红的（日志全文不拉，又大又慢，网页上看更舒服）。
 * Actions 接口拿不到（令牌没勾 Actions 权限 / 仓库禁用）就不下钻，runs 明细照样给。
 */
export async function gateDetail(repo, sha) {
  if (!sha) return { state: 'unknown', total: 0, failed: [], pending: [], runs: [], jobs: [] };
  const data = await ghFetch(repoApiPath(repo, `/commits/${sha}/check-runs?per_page=100`));
  const runs = (Array.isArray(data?.check_runs) ? data.check_runs : []).map((r) => ({
    name: r.name ?? '',
    status: r.status ?? '',
    conclusion: r.conclusion ?? null,
    seconds: r.started_at && r.completed_at
      ? Math.max(0, Math.round((Date.parse(r.completed_at) - Date.parse(r.started_at)) / 1000))
      : null,
    url: r.html_url ?? null,
  }));
  const summary = summarizeChecks(data?.check_runs);
  let jobs = [];
  try {
    const wl = await ghFetch(repoApiPath(repo, `/actions/runs?head_sha=${sha}&per_page=10`));
    const bad = (Array.isArray(wl?.workflow_runs) ? wl.workflow_runs : [])
      .find((w) => ['failure', 'timed_out', 'cancelled', 'action_required'].includes(w.conclusion));
    if (bad) {
      const jd = await ghFetch(repoApiPath(repo, `/actions/runs/${bad.id}/jobs?per_page=20`));
      jobs = (Array.isArray(jd?.jobs) ? jd.jobs : [])
        .filter((j) => j.conclusion !== 'success')
        .map((j) => ({
          name: j.name ?? '',
          conclusion: j.conclusion ?? null,
          url: j.html_url ?? null,
          steps: (Array.isArray(j.steps) ? j.steps : [])
            .filter((s) => s.conclusion && !['success', 'skipped'].includes(s.conclusion))
            .map((s) => ({ name: s.name ?? '', conclusion: s.conclusion ?? null })),
        }));
    }
  } catch {
    /* 下钻拿不到就算了 —— 明细面板的主菜（runs）已经够指路 */
  }
  return { ...summary, runs, jobs };
}

/**
 * 重跑失败的检查（2026-10-29）：偶发红（网络抖 / runner 超时）不该逼人改一版假提交。
 * 只重跑 headSha 上**最近一条失败的 run**；没有失败的可跑就明说，不当成功。
 * 令牌没勾 Actions 写权限时 GitHub 会 403 —— 原话带回，界面上指去网页点 Re-run。
 */
export async function rerunGate(repo, sha) {
  if (!sha) throw new Error('这个 PR 拿不到 head 提交 —— 重跑不了，去 GitHub 页面上点 Re-run');
  const wl = await ghFetch(repoApiPath(repo, `/actions/runs?head_sha=${sha}&per_page=20`));
  const bad = (Array.isArray(wl?.workflow_runs) ? wl.workflow_runs : [])
    .find((w) => ['failure', 'timed_out', 'cancelled', 'action_required'].includes(w.conclusion));
  if (!bad) throw new Error('没有失败的检查可重跑 —— 要么还在跑，要么已经全绿（等一下再刷新看看）');
  try {
    await ghFetch(repoApiPath(repo, `/actions/runs/${bad.id}/rerun`), { method: 'POST' });
  } catch (e) {
    /*
     * 403 最常见：细粒度 PAT 默认「Actions 只读」，重跑要写权限 —— 这得人去改令牌，
     * 光回一句"没权限"人还是卡着，把两条路都指出来（改令牌 / 去 GitHub 手动点）。
     */
    if (e?.status === 403) {
      throw new Error(
        '重跑需要令牌有「Actions: 读写」权限 —— 细粒度 PAT 要在仓库权限里勾上 Actions: Read and write，'
        + '改完在「连接 GitHub」弹窗里重填一次令牌；不想改令牌就直接去 GitHub 上点 Re-run',
      );
    }
    throw e;
  }
  return { rerun: true, url: bad.html_url ?? null };
}

/** 列出开着的 issue（剔除 PR —— GitHub 的 issues 接口把 PR 也当 issue 返回） */
export async function listOpenIssues(repo) {
  const list = await ghFetch(repoApiPath(repo, '/issues?state=open&per_page=30&sort=updated&direction=desc'));
  return (Array.isArray(list) ? list : [])
    .filter((x) => !x.pull_request)
    .map((x) => ({
      number: Number(x.number),
      title: String(x.title ?? ''),
      url: x.html_url ?? '',
      author: x.user?.login ?? '',
      labels: (x.labels ?? []).map((l) => (typeof l === 'string' ? l : l.name)).filter(Boolean),
    }));
}

/** 查一个 PR 的当前状态（走平台令牌）；state 归一成 open / merged / closed */
export async function fetchPull(repo, number) {
  const pr = await ghFetch(repoApiPath(repo, `/pulls/${number}`));
  return {
    repo,
    number: Number(number),
    title: pr.title ?? '',
    state: pr.merged ? 'merged' : pr.state === 'open' ? 'open' : 'closed',
    mergedAt: pr.merged_at ?? null,
    url: pr.html_url ?? `https://github.com/${repo}/pull/${number}`,
    headRef: pr.head?.ref ?? null,
    // —— 审阅与合并闸需要的（2026-10-23，PRD 第五节/第六节）——
    headSha: pr.head?.sha ?? null,
    author: pr.user?.login ?? '',
    body: pr.body ?? '',
    additions: Number(pr.additions ?? 0),
    deletions: Number(pr.deletions ?? 0),
    changedFiles: Number(pr.changed_files ?? 0),
    draft: !!pr.draft,
    mergeableState: pr.mergeable_state ?? null,
  };
}

/**
 * 列出一个 PR 的**改动文件**（审阅的素材，不是给人看的 diff —— 人看 diff 去 GitHub）。
 *
 * 每个文件带上 GitHub 返回的 patch（超过一定大小的文件 GitHub 不给 patch，那就只报文件名）。
 * patch 在这里**截短**：给模型的是判断素材不是全文，单文件 1200 字、总量 24000 字封顶，
 * 再大的 PR 说明它本来就该人多花时间看，而不是让模型硬吞。
 */
export async function listPullFiles(repo, number) {
  const list = await ghFetch(repoApiPath(repo, `/pulls/${number}/files?per_page=50`));
  let budget = 24000;
  return (Array.isArray(list) ? list : []).map((f) => {
    let patch = typeof f.patch === 'string' ? f.patch : null;
    if (patch && patch.length > 1200) patch = patch.slice(0, 1199) + '…（截短）';
    if (patch && patch.length > budget) {
      patch = null;
    } else if (patch) {
      budget -= patch.length;
    }
    return {
      filename: f.filename ?? '',
      status: f.status ?? 'modified',
      additions: Number(f.additions ?? 0),
      deletions: Number(f.deletions ?? 0),
      patch,
    };
  });
}

/**
 * 这个提交上 CI 跑得怎么样（合并闸第 2 条的判据来源）。
 *
 * 归一成三档：success（全绿）/ failure（有红的）/ none（**什么检查都没配**）。
 * ⚠️ 「跑着呢」(pending) 也归进 failure 档的语义 —— 闸的规矩是"没有绿就不算过"，
 * 引用 PRD 第六节：没有 CI 状态不算过，不然绕过安检门的合并就成了常态。
 */
export async function getChecks(repo, sha) {
  if (!sha) return { state: 'none' };
  let runs = [];
  try {
    const data = await ghFetch(repoApiPath(repo, `/commits/${sha}/check-runs?per_page=100`));
    runs = Array.isArray(data?.check_runs) ? data.check_runs : [];
  } catch {
    /* check-runs 拿不到（老令牌/仓库禁用 Actions）就按"没有 CI"算，别让闸卡死 */
    return { state: 'none' };
  }
  if (!runs.length) return { state: 'none' };
  if (runs.some((r) => r.conclusion === 'failure' || r.conclusion === 'timed_out' || r.conclusion === 'cancelled' || r.status !== 'completed')) {
    return { state: 'failure', failed: runs.filter((r) => r.conclusion && r.conclusion !== 'success').map((r) => r.name).slice(0, 3) };
  }
  return { state: 'success' };
}

/**
 * 合并被 GitHub 拒（405 / not mergeable）时的"为什么"翻译（**纯函数**，冒烟直接钉）。
 *
 * 2026-10-27 实报：`gate` 还在跑时点「合并」→ 405，界面却说「多半是有冲突、或分支保护
 * （必需检查/必需审阅）没过」，人以为代码有问题。GitHub 的原话其实分得很清，按原话分档：
 *   · 「Required status check "gate" is in progress.」→ 检查没跑完，等绿了再合，**不是冲突**；
 *   · 「…is expected.」/没过 → 检查没跑/没通过；
 *   · review / approve → 需要审阅；
 *   · conflict / not mergeable → 真冲突；
 *   · 其它 → 原话带回。
 */
export function explainMergeRejection(message) {
  const m = String(message ?? '');
  const rules = m
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .join('；');
  if (/required status check|required checks?/i.test(m)) {
    const running = /in progress/i.test(m);
    return `合并被拒（405）：必需的检查${running ? '还在跑' : '没跑过/没通过'}（${rules}）—— ${running ? '等 gate 绿了再合，这不是冲突' : '先让检查跑绿再合'}。`;
  }
  if (/\b(review|approv)/i.test(m)) return `合并被拒（405）：还需要审阅通过（${rules}）—— 去 GitHub 上过审再合。`;
  if (/conflict|not mergeable|cleanly/i.test(m)) {
    return `合并被拒（405）：分支有冲突、当前不可合并（${rules}）—— 先把 base 合进分支、解决冲突再合。`;
  }
  return `合并被拒（405）：${rules || 'GitHub 没给原因'}`;
}

/**
 * 合并一个 PR（2026-10-23；2026-10-25 起与 `createPull` 并列为平台两处写 GitHub 的地方）。
 *
 * 谁能走到这儿由调用方管（流程合并节点的判据表 / 「工作台 → 研发 → 代码托管」上的人点按钮），
 * 这里只管把 API 调了、把结果说人话：
 *   · 405「not mergeable」按 GitHub 的原话分档（检查没跑完 / 需要审阅 / 有冲突 ——
 *     见 explainMergeRejection），别一律说成"多半有冲突"；
 *   · 403 是令牌没有 contents:write —— 那是**该等人换令牌**的明确信号，带上原话；
 *   · 409 是给了 `sha` 但 head 期间变了（有人推了新提交）—— 必须让人重看，别盲重试。
 */
export async function mergePull(repo, number, { commitTitle = null, mergeMethod = 'merge', sha = null } = {}) {
  const body = { merge_method: mergeMethod };
  if (commitTitle) body.commit_title = commitTitle;
  // 乐观锁：拿闸判据看下的那个 head SHA 去合，期间有人推提交就撞 409，而不是合掉一份没看过的改动
  if (sha) body.sha = sha;
  try {
    const data = await ghFetch(repoApiPath(repo, `/pulls/${number}/merge`), { method: 'PUT', body });
    return { merged: !!data.merged, message: data.message ?? '', sha: data.sha ?? null };
  } catch (e) {
    if (e?.status === 409) throw new Error('这个 PR 在你看的这段时间里被人推了新提交（409）：刷新后重看再合');
    if (e?.status === 405 || /not mergeable/i.test(String(e?.githubMessage ?? ''))) throw new Error(explainMergeRejection(e?.githubMessage ?? e?.message ?? String(e)));
    if (e?.status === 403) throw new Error(`令牌没有合并权限（403）：${e?.githubMessage ?? e.message}——去 GitHub 给这个 PAT 勾上 contents:write 再换一次（现在挂的是 ${tokenHint() ?? '没令牌'}）`);
    throw e;
  }
}

/* ---------------------------------------------------------------- 建 PR（写侧，2026-10-25） */

/**
 * 「员工在克隆目录里改完 → 平台上点一下出 PR」缺的那半截。
 *
 * 为什么做在服务端、而不是给员工装一个会建 PR 的技能（2026-10-25 用户问"github 上有没有现成的"）：
 *   · 令牌只在这侧 —— `agentEnv()` 把 `GIT_*`/`GH_TOKEN`/`GITHUB_TOKEN` 全删了（2026-10-17 事故后的规矩），
 *     让员工拿 `gh` 建 PR 等于把凭据发回去，还绕开 `tools/check-pr.mjs` 与合并四闸；
 *   · 建/合是**外部可见且难收回**的动作，账要落在平台（卡上五个字段 + 流程实例），不能只留在会话里；
 *   · 零依赖：用已有的 `fetch` + `spawn git`，不引 octokit、不要求装 gh。
 *
 * 沿用其**交互**约定，实现全部自研：收尾分支的"先确认 base、别默认强推、没测绿不结"来自
 * obra/superpowers 的 `finishing-a-development-branch`（MIT）；PR 正文该带"改了什么 + 怎么验的"
 * 来自 create-pr-with-evidence 那条契约。
 */

/** 只读本地 git 的命令上限（一次状态查询不该把人挂在网络/磁盘上） */
const GIT_FAST_MS = 20000;
/** push 的上限：大仓库第一次推一个分支，比一次状态查询慢得多 */
const GIT_PUSH_MS = 180000;

/**
 * 分支名的规矩（git 的 ref 规则里最容易撞的那几条，先在服务端挡一道）。
 * 挡住比让 push 报一堆英文强。
 */
export function assertBranchName(name) {
  const b = String(name ?? '').trim();
  if (!b) throw new Error('分支名是空的');
  if (b.length > 100) throw new Error(`分支名太长（${b.length} 个字符，上限 100）`);
  if (/[\s~^:?*[\\\u0000-\u001f\u007f]/.test(b)) throw new Error('分支名不能有空格和 ~ ^ : ? * [ ] \\ 这些字符');
  if (b.startsWith('/') || b.endsWith('/') || b.includes('//')) throw new Error('分支名不能以 / 开头或结尾，也不能有连续的 //');
  if (b.startsWith('.') || b.endsWith('.') || b.includes('..')) throw new Error('分支名不能以 . 开头/结尾，也不能有 ..');
  if (b.includes('@{')) throw new Error('分支名不能含 @{（git 保留）');
  if (b.endsWith('.lock')) throw new Error('分支名不能以 .lock 结尾（git 保留）');
  if (/^(HEAD|FETCH_HEAD|ORIG_HEAD|MERGE_HEAD|refs)$/i.test(b)) throw new Error(`分支名不能叫 ${b}（git 保留）`);
  return b;
}

/**
 * 标签名（2026-12-11）：和分支名同一套引用规则 —— GitHub 上标签和分支共用一个命名空间，
 * 允许的字符、保留名、`..` / `.lock` 这些雷完全一样，只是报错要说「标签名」。
 */
export function assertTagName(name) {
  const t = String(name ?? '').trim();
  if (!t) throw new Error('标签名是空的');
  if (t.length > 100) throw new Error(`标签名太长（${t.length} 个字符，上限 100）`);
  if (/[\s~^:?*[\\\u0000-\u001f\u007f]/.test(t)) throw new Error('标签名不能有空格和 ~ ^ : ? * [ ] \\ 这些字符');
  if (t.startsWith('/') || t.endsWith('/') || t.includes('//')) throw new Error('标签名不能以 / 开头或结尾，也不能有连续的 //');
  if (t.startsWith('.') || t.endsWith('.') || t.includes('..')) throw new Error('标签名不能以 . 开头/结尾，也不能有 ..');
  if (t.includes('@{')) throw new Error('标签名不能含 @{（git 保留）');
  if (t.endsWith('.lock')) throw new Error('标签名不能以 .lock 结尾（git 保留）');
  if (/^(HEAD|FETCH_HEAD|ORIG_HEAD|MERGE_HEAD|refs)$/i.test(t)) throw new Error(`标签名不能叫 ${t}（git 保留）`);
  return t;
}

/**
 * 打标签并推到远端（2026-12-11）。
 *
 * **annotated tag**（带说明），不打轻量标签：`git tag -n` 能看到"谁、为什么"，
 * 也符合"发布点是人工决定"的口径 —— 轻量标签在日志里和分支指针分不清。
 * 默认打在**当前 HEAD**：合并后 `settleAfterMerge` 已经把工作区切回 base 并拉过，
 * 这时 HEAD 就是刚合进去的那个提交（不打远端分支名，避免本地远程引用过期）。
 *
 * 幂等：同名标签**已经指向同一个提交**时返回 `already: true`（推成功但收尾挂了，
 * 引擎重试这一步不该报"标签已存在"）；指向别的提交则是明确的冲突，让人换名字。
 */
export async function createTag(row, { name, message = null, ref = null } = {}) {
  if (!row?.localPath || !isGitRepo(row.localPath)) {
    throw new Error(`本地目录不是 git 仓库（没有 .git）：${row?.localPath ?? ''}`);
  }
  const tag = assertTagName(name);
  const at = String(ref ?? 'HEAD').trim() || 'HEAD';
  const cwd = row.localPath;
  const st = await workState(row);
  if (!st.hasRemote) throw new Error('这个目录没有 origin（手动接入的本地克隆要先把 origin 指回 GitHub）—— 标签推不上去');

  const exist = await gitIn(cwd, ['rev-parse', '-q', '--verify', `refs/tags/${tag}^{commit}`]);
  if (exist.code === 0) {
    const target = await gitIn(cwd, ['rev-parse', '-q', '--verify', `${at}^{commit}`]);
    if (target.code === 0 && target.out.trim() === exist.out.trim()) {
      return { tag, ref: at, sha: exist.out.trim(), pushed: false, already: true };
    }
    throw new Error(`标签 ${tag} 已经存在，且不指向 ${at} —— 换一个名字，或先删掉旧标签`);
  }

  const made = await gitIn(cwd, ['tag', '-a', tag, '-m', String(message ?? '').trim() || `bandi: ${tag}`, at]);
  if (made.code !== 0) {
    throw new Error(`打标签失败：${String(made.out ?? made.err ?? '').split('\n').slice(-3).join(' ')}`);
  }
  const sha = (await gitIn(cwd, ['rev-parse', '--verify', `${tag}^{commit}`])).out.trim();
  const push = await gitIn(cwd, [...gitAuthArgs(), 'push', 'origin', `refs/tags/${tag}`], { timeoutMs: GIT_PUSH_MS });
  if (push.code !== 0) {
    // 和 pushCurrent 同一张网络码表：先认"连不上"，再报原文尾巴
    const net = gitNetworkFailure(push.out);
    if (net) gitFail('E1204', net);
    throw new Error(`标签 ${tag} 已在本地，但推到远端失败：${String(push.out ?? '').split('\n').slice(-3).join(' ')}`);
  }
  return { tag, ref: at, sha, pushed: true, already: false };
}

/**
 * 分支名的规矩（2026-10-30）：`<type>/v<版本>-<短描述>`，例 `fix/v1.4.1-pr-gate-smoke`。
 *
 * 老默认名是 `bandi/<标题的 ASCII 短串>-<时间戳>`，而"标题"常常是仓库名或纯中文 ——
 * 软件自己生成 `bandi/bandi-20261029-125019`：前缀重复、没类型、没语义，两个 PR 只差一串数字。
 *
 * 版本段是**发布线**（和公司 Gitlab 规范里 `hotfix-v1.12.5` 同一个思路），不是每条分支自己升一版；
 * 同一版本里有好几条分支靠短描述区分。仓库里没有 version.json 时不带版本段（老办法兜住）。
 */
export const BRANCH_TYPES = ['feat', 'fix', 'chore', 'docs', 'refactor', 'test', 'perf'];
const BRANCH_TYPE_ALT = BRANCH_TYPES.join('|');
const SEMVER = 'v\\d+\\.\\d+\\.\\d+';

/** 当前版本（`apps/desktop/version.json` / 根目录 version.json）：分支名里的版本段用它，读不到就不带 */
function currentVersion() {
  for (const p of [path.join(repoRoot, 'apps', 'desktop', 'version.json'), path.join(repoRoot, 'version.json')]) {
    try {
      const j = JSON.parse(fs.readFileSync(p, 'utf8'));
      const v = String(j?.version ?? '').trim();
      if (/^\d+\.\d+\.\d+$/.test(v)) return v;
    } catch {
      /* 换下一个位置 */
    }
  }
  return null;
}

/** 类型从哪来：先认 Conventional 前缀（`fix(server): …`），再认中文关键词，都不像就 chore */
export function branchTypeOf(text) {
  const t = String(text ?? '').trim();
  const head = new RegExp(`^\\s*(${BRANCH_TYPE_ALT})\\b`, 'i').exec(t);
  if (head) return head[1].toLowerCase();
  if (/修复|修好|修掉|改正|回滚|bug|hotfix|revert/i.test(t)) return 'fix';
  if (/新增|添加|加上|补上|实现|支持|引入/i.test(t)) return 'feat';
  if (/文档|注释|README|CHANGELOG|docs/i.test(t)) return 'docs';
  if (/重构|拆分|整理|抽成|refactor/i.test(t)) return 'refactor';
  if (/测试|冒烟|用例|smoke|test/i.test(t)) return 'test';
  if (/优化|性能|提速|perf/i.test(t)) return 'perf';
  return 'chore';
}

/** 标题 → 短描述：去掉类型前缀，只留小写 ASCII，符号折成 `-`（中文会被折空，交给时间戳兜底） */
export function branchSlugOf(text) {
  return String(text ?? '')
    .replace(new RegExp(`^\\s*(${BRANCH_TYPE_ALT})(\\([^)]*\\))?:?\\s*`, 'i'), '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
}

/**
 * 建议分支名：`<type>/v<版本>-<短描述>`；短描述折不出来、或只剩仓库名时，用时间戳兜底。
 * 版本读不到（仓库里没有 version.json）就不带版本段。
 */
export function suggestBranchName(title, at = new Date(), { repoName = '', version = null } = {}) {
  const p = (n) => String(n).padStart(2, '0');
  const type = branchTypeOf(title);
  const stamp = `${at.getFullYear()}${p(at.getMonth() + 1)}${p(at.getDate())}-${p(at.getHours())}${p(at.getMinutes())}${p(at.getSeconds())}`;
  let slug = branchSlugOf(title);
  const repoSlug = branchSlugOf(repoName);
  if (slug && repoSlug && slug === repoSlug) slug = '';
  const ver = String(version ?? currentVersion() ?? '').trim();
  const verSeg = /^\d+\.\d+\.\d+$/.test(ver) ? `v${ver}-` : '';
  return `${type}/${verSeg}${slug || stamp}`;
}

/**
 * 新建分支时的名字闸：必须 `<type>/v<版本>-<短描述>`（仓库没有版本文件时允许省掉版本段）。
 * 只对新名字生效（既有分支走 `assertBranchName` 的语法检查就够）—— 老分支只读不拦，否则连切过去都做不了。
 */
export function assertNewBranchName(name, { repoName = '', version = null } = {}) {
  const b = assertBranchName(name);
  const ver = String(version ?? currentVersion() ?? '').trim();
  // 仓库有版本号 → 版本段必写；没有（别的仓库接进来但没 version.json）→ 允许省掉，不然没法建分支
  const verSeg = /^\d+\.\d+\.\d+$/.test(ver) ? `${SEMVER}-` : `(?:${SEMVER}-)?`;
  const m = new RegExp(`^(${BRANCH_TYPE_ALT})/${verSeg}([a-z0-9][a-z0-9.-]{0,63})$`).exec(b);
  if (!m) {
    throw new Error(
      `分支名要写成 <type>/v<版本>-<短描述>（例：fix/v1.4.1-pr-gate-smoke）：type 只能是 ${BRANCH_TYPES.join(' / ')}，版本是 x.y.z，短描述用小写英文、数字、点或横线。现在给的是「${b}」`,
    );
  }
  const repoSlug = branchSlugOf(repoName);
  if (repoSlug && m[2] === repoSlug) {
    throw new Error(`短描述不能就是仓库名（${m[2]}）—— 换成"这次改了什么"，或者留空让它自动带时间戳`);
  }
  return b;
}

/** 建新分支前先确认它不存在：存在就是"接着用老分支"，不按新规矩要求它 */
async function branchExists(cwd, name) {
  const r = await gitIn(cwd, ['rev-parse', '--verify', '--quiet', `refs/heads/${name}`], { timeoutMs: GIT_FAST_MS });
  return r.code === 0 && String(r.out ?? '') !== '';
}

/** 名字闸的统一入口：已有的分支照用，新分支必须符合新规矩 */
async function assertNameForCreate(cwd, name, { repoName = '' } = {}) {
  const b = assertBranchName(name);
  if (await branchExists(cwd, b)) return b;
  return assertNewBranchName(b, { repoName });
}
/*
 * **凭据闸**（推上去就收不回来：git 历史里的 secret 只能靠强推抹，公开仓库抹不掉）。
 *
 * 判据已抽到 `secret-paths.mjs`（2026-11-13）：agent 的 pre-push 钩子也要挡同一批文件，
 * 两处必须用**同一份正则** —— 详见那个文件的头注释。
 */
export { findSecretPaths };

/**
 * 解析 `git status --porcelain -z`。
 *
 * 为什么用 `-z`：文件名里可以有空格、中文、引号，按行切会把一个路径切成两半；
 * 重命名/复制的记录在 `-z` 下是**两条** NUL 结尾的字段（新路径在前、原路径在后），必须连着读，
 * 否则下一行会被当成一条独立记录、路径错位。
 */
export function parseStatusZ(raw) {
  const parts = String(raw ?? '').split('\0').filter((s) => s !== '');
  const out = [];
  for (let i = 0; i < parts.length; i++) {
    let rec = parts[i];
    /*
     * 防御（2026-10-25 实报）：调用方如果对 -z 输出做了 trim，第一条记录会从 `" M apps/…"`
     * 变成 `"M apps/…"` —— 第三位不再是分隔空格，slice(3) 会吃掉路径首字母
     * （弹窗把 apps/… 显示成 pps/…，提交时 git add 报 pathspec 不存在）。
     * 正常记录的第 3 位**一定**是空格；不是就补回来（第 2 位是空格的才可能是被 trim 的）。
     */
    if (i === 0 && rec.length > 2 && rec[1] === ' ' && rec[2] !== ' ') rec = ` ${rec}`;
    const xy = rec.slice(0, 2);
    const path = rec.slice(3);
    const entry = { status: xy, path };
    // 重命名/复制：X（index）或 Y（worktree）任一列是 R/C 都要把下一条源路径读掉
    // （`R ` 已暂存重命名、` R` 未暂存重命名都是这个形状；只认 X 列会把源路径错当成一条独立记录）
    if (/[RC]/.test(xy)) entry.from = parts[++i];
    out.push(entry);
  }
  return out;
}

/** 跑一次 git（合并 stdout/stderr；超时后由 run() 掐掉）。`trim` 只有机器格式（-z）才关 */
const gitIn = async (cwd, args, { timeoutMs = GIT_FAST_MS, env = GIT_ENV, trim = true } = {}) => run('git', args, { cwd, env, timeoutMs, trim });

/**
 * 提交身份：仓库（含全局）配了就用配好的，**没配才兜底**。
 * 兜底用 GitHub 的 noreply 邮箱，这样提交能归到账号上、又不用把真实邮箱写进代码里。
 */
async function commitIdentityArgs(cwd) {
  const args = [];
  const name = await gitIn(cwd, ['config', 'user.name']);
  if (name.code !== 0 || !name.out) args.push('-c', `user.name=${cachedLogin() || 'bandi'}`);
  const email = await gitIn(cwd, ['config', 'user.email']);
  if (email.code !== 0 || !email.out) {
    const login = cachedLogin();
    args.push('-c', `user.email=${login ? `${login}@users.noreply.github.com` : 'bandi@localhost'}`);
  }
  return args;
}

/** base 分支：库里的 defaultBranch → origin/HEAD → main（都拿不到就说清楚，不猜） */
async function resolveBase(row, askedBase) {
  let name = null;
  if (askedBase) name = assertBranchName(askedBase);
  else if (row.defaultBranch) name = row.defaultBranch;
  else {
    const head = await gitIn(row.localPath, ['symbolic-ref', '--short', '-q', 'refs/remotes/origin/HEAD']);
    if (head.code === 0 && head.out) name = head.out.replace(/^origin\//, '');
  }
  if (!name) {
    throw new Error('不知道要合进哪个分支（仓库没记默认分支、本地也没有 origin/HEAD）——在弹窗里填一个 base');
  }
  /*
   * **自愈**（2026-11-13 实报）：登记的默认分支名可能已经不存在（比如登记当天的工作分支后来删了），
   * 这时以前直接抛"本地还没有 origin/xxx 这个引用"——员工和人都被卡住，只能人肉查库。
   * 现在两级兜底：① 先 `git fetch origin --prune` 拉一次（引用缺了多半是没同步）；
   * ② 还缺就退 `origin/HEAD`（真正的默认分支）并**在日志里写明换了**，别静默改目标。
   */
  const hasRef = async (n) =>
    (await gitIn(row.localPath, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${n}`], { timeoutMs: GIT_FAST_MS })).code === 0;
  if (await hasRef(name)) return name;
  await gitIn(row.localPath, ['fetch', 'origin', '--prune'], { timeoutMs: GIT_PUSH_MS });
  if (await hasRef(name)) return name;
  const head = await gitIn(row.localPath, ['symbolic-ref', '--short', '-q', 'refs/remotes/origin/HEAD']);
  const fallback = head.code === 0 && head.out ? head.out.replace(/^origin\//, '') : 'main';
  if (fallback !== name && (await hasRef(fallback))) {
    console.warn(`[git] base 分支 ${name} 在远端不存在（登记的信息过时了）—— 这次改用 ${fallback}；建议去「代码托管」把默认分支改对`);
    return fallback;
  }
  throw new Error(`本地和远端都没有分支 ${name}（拉过一次也没有）——去「代码托管」检查默认分支，或在弹窗里换个 base`);
}

/**
 * 本地工作区状态（**不联网**：全读本地 git，界面上那颗按钮点下去要立刻有反应）。
 *
 * `ahead` 可能为 null —— 本地还没有 `origin/<base>` 这个引用（刚接入没同步过），
 * 这时候不能报"0 个提交领先"（那是假话），要报"不知道"并让人先「更新项目」拉一次。
 */
export async function workState(row, { fetch = false } = {}) {
  const cwd = row.localPath;
  if (!isGitRepo(cwd)) throw new Error(`本地目录不是 git 仓库（没有 .git）：${cwd}`);
  /*
   * fetch=true 时先拉一次远端（2026-12-10 实报）：ahead 一直拿本地缓存的 origin/<base> 算，
   * PR 在 GitHub 上合并后本地引用还停在旧位置，于是「领先 N」一直不消。拉完再比才是远端真实差异。
   * 拉取失败不挡读状态（离线/没网也能看本地事实），只跳过不刷新；界面重试即可。
   */
  if (fetch && row.localPath) {
    try {
      await gitIn(cwd, [...gitAuthArgs(), 'fetch', '--prune', 'origin'], { timeoutMs: GIT_PUSH_MS });
    } catch {
      /* 拉不到就按现有本地引用算，不把整个状态读取拖挂 */
    }
  }
  /*
   * 这里的 git 调用**必须并发**（2026-11-20 实测 + 改）。
   *
   * 单次 `git <任何子命令>` 在 Windows 上是 65~70ms —— `git --version` 自己也要 65ms，
   * 慢的是进程启动，不是 git 运算。原来这 11 次串行 = 730ms，点开仓库就是"卡一下"，
   * 用户体感上会算到「历史」那张卡头上。
   *
   * 现在拆成三层 Promise.all：还是 11 个进程，wall time 落到 ~350ms，**命令和解析一个字没动**。
   * 别为了"少开进程"去合并命令：实测 11→8 只多省 40ms，却要动 status/upstream 的解析
   * （`pps/` 那类事故就出在这段）。要提速就并行，别改命令。
   *
   * 顺序说明：verify 和 status/remote/HEAD 一起发；`count/log/back` 只依赖 branch+base，
   * 不等 verify —— base 不存在时它们本来就只报错、结果被忽略（`baseKnown` 兜住），行为不变。
   */
  const base = row.defaultBranch || null;
  const [origin, headRef, st, verify] = await Promise.all([
    gitIn(cwd, ['remote', 'get-url', 'origin']),
    gitIn(cwd, ['symbolic-ref', '--short', '-q', 'HEAD']),
    /*
     * ⚠️ **trim:false**：`-z` 的第一条记录可以以空格开头（" M path"）。run() 默认 trim 会
     * 吃掉那个空格，记录整体错位、路径首字母被 slice(3) 切掉 —— 2026-10-25 实报：
     * 弹窗把 `apps/...` 显示成 `pps/...`，提交时 `git add` 报 pathspec 不存在。
     */
    gitIn(cwd, ['status', '--porcelain', '--untracked-files=all', '-z'], { trim: false }),
    base ? gitIn(cwd, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${base}`]) : IDLE_GIT,
  ]);
  const hasRemote = origin.code === 0 && !!origin.out;
  const branch = headRef.code === 0 ? headRef.out : null;
  if (st.code !== 0) throw new Error(`读工作区状态失败：${st.out.split('\n').slice(-3).join(' ')}`);
  const dirty = parseStatusZ(st.out);

  let ahead = null;
  let aheadCommits = [];
  let behind = null;
  const baseKnown = !!base && !!branch && verify.code === 0 && verify.out !== '';
  // 三层里的第二层：base 的三个查询 + 上游名，四个一起发（detached / 没 base 时退化成 IDLE）
  const [count, log, back, up] = await Promise.all([
    baseKnown ? gitIn(cwd, ['rev-list', '--count', `origin/${base}..HEAD`]) : IDLE_GIT,
    baseKnown ? gitIn(cwd, ['log', '--format=%h %s', `origin/${base}..HEAD`, '-n', '20']) : IDLE_GIT,
    baseKnown ? gitIn(cwd, ['rev-list', '--count', `HEAD..origin/${base}`]) : IDLE_GIT,
    branch ? gitIn(cwd, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']) : IDLE_GIT,
  ]);
  if (count.code === 0) ahead = Number(count.out) || 0;
  if (log.code === 0) aheadCommits = log.out.split('\n').filter(Boolean).map((l) => ({ sha: l.slice(0, 7), subject: l.slice(8) }));
  if (back.code === 0) behind = Number(back.out) || 0;

  /*
   * 上游（`@{u}`）与"已提交、还没推送"的计数（2026-10-27 用户实报：提交完没推，界面看不出来）。
   *
   * 和上面的 `ahead` **不是一回事**：ahead 是"领先 base 几条"，已经推过的分支照样算领先；
   * 这里要的是"本地有多少提交到不了上游" —— 只有 `上游..HEAD` 才是真没推的。
   * `upstream` 为 null = 既没设追踪、远端也没有同名分支（新分支还没推过，或远端分支被删了）；
   * 界面据此说"还没推到远端"。
   */
  let upstream = up.code === 0 && up.out ? up.out : null;
  /*
   * 分支在远端存在、但本地没设追踪（2026-12-12 用户实报："待建 PR 1 条提交，建 PR 不可点，
   * 推送区又说没有需要推送的"）：`@{u}` 查不到不代表没推过 —— 员工/脚本常用
   * `git push origin HEAD:refs/heads/<branch>` 推送（不设上游），别的机器 fetch 后本地
   * 新建同名分支也不会自动追踪。此时提交明明在远端，界面却一直卡在"先推送"，建 PR
   * 也会被服务端的同一个条件拒掉。这里退一步：本地有 `origin/<branch>` 就按它认上游。
   * 远端已删但本地 ref 还在的过期情况与 `@{u}` 一样，靠刷新/fetch 收敛。
   */
  if (!upstream && branch) {
    const guess = `origin/${branch}`;
    const probe = await gitIn(cwd, ['rev-parse', '--verify', '--quiet', `refs/remotes/${guess}`]);
    if (probe.code === 0 && probe.out) upstream = guess;
  }
  let unpushed = null;
  let unpulled = null;
  let unpushedCommits = [];
  if (upstream) {
    // 三层里的第三层：两个计数 + 推送清单，三个一起发
    const [a, b, ul] = await Promise.all([
      gitIn(cwd, ['rev-list', '--count', `${upstream}..HEAD`]),
      gitIn(cwd, ['rev-list', '--count', `HEAD..${upstream}`]),
      // 推送区要展示的清单（2026-10-29 用户："提交下面加一个推送区，展示没有推送的提交"）：
      // 跟「历史」卡同款格式（sha / 作者 / 时间 / 说明），上限 20 条，多出来的只报数
      gitIn(cwd, ['log', '--max-count=20', '--date=iso-local', '--pretty=format:%h%x09%an%x09%ad%x09%s', `${upstream}..HEAD`]),
    ]);
    if (a.code === 0) unpushed = Number(a.out) || 0;
    if (b.code === 0) unpulled = Number(b.out) || 0;
    if (ul.code === 0) {
      unpushedCommits = ul.out.split('\n').filter(Boolean).map((line) => {
        const [sha, author, date, ...rest] = line.split('\t');
        return { sha, author, date, subject: rest.join('\t') };
      });
    }
  }

  return {
    fullName: row.fullName,
    localPath: cwd,
    branch,
    detached: !branch,
    hasRemote,
    originUrl: hasRemote ? origin.out : null,
    base,
    baseKnown,
    ahead,
    aheadCommits,
    behind,
    upstream,
    unpushed,
    unpushedCommits,
    unpulled,
    dirty,
    dirtyCount: dirty.length,
    // 名字初筛的"嫌疑名单"（界面提前提示用）—— 真闸在 secretGate：内容说了算，别拿这份当结论
    secrets: findSecretPaths(dirty.map((f) => f.path)),
    /*
     * 默认分支名由服务端给（`<type>/<短描述>`，规则只留一处，界面和人敲的是同一套）。
     * 类型取这条分支上**已提交的第一个主题**（`fix(server): …` 直接取 fix；中文按关键词猜），不再是仓库名。
     */
    suggest: suggestBranchName(aheadCommits?.[0]?.subject ?? '', new Date(), { repoName: row.name }),
    // 站在 base（main）上：界面据此把提交卡换成"建分支并提交"（主分支不收本地提交）
    onBase: !!base && branch === base,
    canShip: dirty.length > 0 || (ahead ?? 0) > 0,
    /*
     * 建 PR 的唯一门槛（2026-10-29 用户："提交和建 PR 一起，说不清也不好控制"）：
     * PR 只装**已提交**的东西 —— 有领先 base 的提交才建得出来。工作区脏不脏不影响能不能建 PR，
     * 只是那些没提交的改动进不去（界面要明说）。
     */
    canPr: (ahead ?? 0) > 0,
    // 「现在就能建 PR」= 有东西进 PR 且已经推到远端 —— 推送和建 PR 拆开后的闸（2026-10-29）
    canPrNow: (ahead ?? 0) > 0 && !!upstream && (unpushed ?? 0) === 0,
  };
}

/**
 * 「提交 PR」流程节点的**无事可做**判定（2026-11-14）：工作区干净、分支也不领先 base ——
 * 这时建 PR 无事可做，原因是"没有新提交"，不是出了故障。流程里要照实说一句
 * 「不需要建 PR」并照常往下走，不能标红失败等人重跑（用户："已经没有新提交的代码，
 * 不用建 PR 了，那应该告诉用户"）。
 *
 * 返回原因一句话（给人看），有东西可交 / 状态算不出来时返回 null（让 commitAndPush
 * 按它自己的闸报：detached、没 origin、base 引用没拉过……各有各的说法，不在这里抢）。
 */
export function nothingNewForPr(st) {
  if (!st || typeof st !== 'object') return null;
  if ((st.dirty?.length ?? 0) > 0 || (st.ahead ?? 0) > 0) return null; // 脏文件会被收进提交；领先 base 的提交能进 PR
  if (!st.baseKnown) return null; // 连 origin/<base> 都没有 → 是"没同步过"，不是"没东西"
  return st.onBase
    ? `工作区干净、还在 base（${st.base}）上 —— 没有要提交的改动，也就没有 PR 可建`
    : `工作区干净、当前分支也没有领先 base（${st.base}）的提交 —— 改动可能已经进了 base（刚合并过），或这一步之前没产生新改动`;
}

/**
 * GitHub API 用的仓库引用（`owner/name`）。
 *
 * 2026-11-20 重写（用户："如果我本地仓库改个名字是不是就找不到了？这显然不合理的吧"）：
 * 身份改成**接入时落库**（git_repos.ghRef），这里只是读取 —— 本地目录改名、挪位置、
 * 甚至盘符变了，都不再影响"这行仓库在 GitHub 那边是谁"。
 *
 * 读取顺序：
 *   ① 库里的 ghRef（正常路径，不碰磁盘）；
 *   ② 老库没有 ghRef：从本地 origin 解一次，**顺手回写**（下次就不用再解）；
 *   ③ 都没有：原样返回 fullName —— 让 `repoApiPath` 去说"这行没有 GitHub 身份"（E1205），
 *      不再拼一个假地址去打 GitHub、再把人引到"检查令牌授权"的假原因上。
 */
export async function githubRefOf(row) {
  const stored = String(row?.ghRef ?? '').trim();
  if (/^[\w.-]+\/[\w.-]+$/.test(stored)) return stored;
  const name = String(row?.fullName ?? '');
  // 没有本地目录时**不许**跑 git：cwd 为空会继承服务进程的工作目录，
  // 于是把"平台自己那个仓库"的 origin 当成这行的真身 —— 张冠李戴比 404 更难查。
  if (row?.localPath) {
    try {
      const r = await gitIn(row.localPath, ['remote', 'get-url', 'origin']);
      if (r.code === 0) {
        const ref = ghRefFromRemote(r.out);
        if (ref) {
          // row.id 不存在（冒烟里手搓的行）就不写 —— 一次读操作不该改库
          if (row.id) {
            try {
              store.setGitRepoIdentity(row.id, { ghRef: ref, remoteUrl: String(r.out).trim() });
            } catch {
              /* 写不进去只影响下次再解一次 */
            }
          }
          return ref;
        }
      }
    } catch {
      /* origin 读不到就按 fullName 兜底 */
    }
  }
  return name;
}

/**
 * 老库的仓库身份回填（2026-11-20，**幂等**）。
 *
 * 2026-11-20 之前 `git_repos` 没有 ghRef：GitHub API 用的 owner/name 是每次从本地
 * origin 现推的。本地目录一改名，PR / 合并那一路就全断 —— 身份不该长在路径上。
 *
 * 现在接入时已经写库；这个函数只管**老行**：启动时扫一遍，ghRef 空着的按 origin 补上。
 * 读 origin 要起 git 子进程，所以不能放 db.mjs（SQL 只归 store/），由 server.mjs 启动时调用。
 * 读不出来（没有 origin / 不是 GitHub 地址 / 目录不在了）就跳过 —— 下次启动再试，不拦启动。
 */
export async function backfillRepoIdentity() {
  let fixed = 0;
  for (const row of store.listGitRepos()) {
    if (/^[\w.-]+\/[\w.-]+$/.test(String(row.ghRef ?? '').trim())) continue;
    if (!row.localPath || !isGitRepo(row.localPath)) continue;
    const r = await gitIn(row.localPath, ['remote', 'get-url', 'origin']).catch(() => null);
    if (!r || r.code !== 0 || !String(r.out ?? '').trim()) continue;
    const remote = String(r.out).trim();
    const ghRef = ghRefFromRemote(remote);
    store.setGitRepoIdentity(row.id, { ghRef: ghRef ?? null, remoteUrl: remote });
    if (ghRef) fixed += 1;
  }
  return fixed;
}

/**
 * 目录重定位（2026-11-20）：本地克隆被改名 / 挪走后，把这行指到新位置。
 *
 * 身份（ghRef / remoteUrl）**不跟着路径走** —— 这正是"改个目录名就找不到仓库"要修的病根。
 * 这里只改 localPath 这个指针，前提是新目录确实是同一个仓库：
 *   · 有 .git；
 *   · origin 能读出来，且跟这行记的身份对得上（对不上就**拒绝**，不是警告 ——
 *     接错行会造成"张冠李戴"，比找不到更难查）。
 *
 * 界面还没接（2026-11-20 先定后端与交互方案）；冒烟直接调它钉行为。
 */
export async function relocateRepo(id, newLocalPath) {
  const row = store.getGitRepo(id);
  if (!row) throw new Error('仓库不在清单里');
  const raw = String(newLocalPath ?? '').trim();
  if (!raw) throw new Error('要指定新目录');
  const dir = path.resolve(raw);
  if (!fs.existsSync(dir)) throw new Error(`目录不存在：${dir}`);
  if (!isGitRepo(dir)) throw new Error(`这个目录不是 git 仓库（没有 .git）：${dir}`);
  const dup = store.getGitRepoByPath(dir);
  if (dup && dup.id !== row.id) throw new Error(`这个目录已经接给仓库 ${dup.fullName} 了`);

  const origin = await gitIn(dir, ['remote', 'get-url', 'origin']);
  if (origin.code !== 0) throw new Error('这个目录没有 origin —— 认不出是不是同一个仓库，没敢接');
  const remote = String(origin.out ?? '').trim();
  // 这行记的身份：ghRef 优先，其次从 remoteUrl 反推（老库可能只有 remoteUrl）
  const want = /^[\w.-]+\/[\w.-]+$/.test(String(row.ghRef ?? '').trim()) ? String(row.ghRef).trim() : repoFromRemote(row.remoteUrl);
  const got = repoFromRemote(remote);
  if (want && got && want.toLowerCase() !== got.toLowerCase()) {
    throw new Error(`新目录的 origin 指向 ${remote}，跟这行记的 ${want} 不是同一个仓库 —— 先确认再改`);
  }

  store.setGitRepoPath(row.id, dir);
  // 顺手补身份（老的本地托管行可能一直没有 ghRef）
  const ghRef = ghRefFromRemote(remote);
  if (ghRef && ghRef !== row.ghRef) store.setGitRepoIdentity(row.id, { ghRef, remoteUrl: remote });
  return store.getGitRepo(row.id);
}

/**
 * 把工作区条目变成 `git add -A --` 的 pathspec（2026-10-25）。
 *
 * 不能无脑把 `path` 和 `from` 都塞进去 —— 用户实报过一次：
 *   · `R `（**已暂存**的重命名）：旧路径已经不在工作区，index 里已经是删除，
 *     传它会 fatal `pathspec ... did not match any files`；只加新路径即可（index 仍会认成 rename）。
 *   · `D `（已暂存的删除）：同理，index 已经是删除，传它也会 fatal；跳过。
 *   · ` R`（工作区侧重命名、还没暂存，如 `git add -N` 之后）：旧路径**必须**一起带上，
 *     否则提交出来是"新增一份 + 旧文件还在"。
 *   · ` D`（未暂存删除）：传路径是对的（`git add -A` 认 index 里的旧记录，把删除记下）。
 */
function addTargetsOf(entries) {
  const targets = [];
  for (const f of entries) {
    const xy = String(f.status ?? '');
    if (xy === 'D ') continue; // 已暂存的删除：index 已经记着，不需要再 add
    if (xy[0] === 'R' || xy[0] === 'C') {
      targets.push(f.path); // 已暂存的重命名/复制：只加新路径，旧路径的删除已在 index
      continue;
    }
    if (f.from) targets.push(f.path, f.from);
    else targets.push(f.path);
  }
  return targets;
}

/**
 * 把工作区改动收成一个提交并推上去（**建 PR 的前半截**，不碰 GitHub API）。
 *
 * 三条硬规矩（都是"推上去收不回来"那一类）：
 *   · 只在新分支上提交，绝不往 base 上提交（`assertBranchName` + base 同名直接拒）；
 *   · 推不上去就**说清楚**，绝不 `--force`（远端同名分支不是你的，多半是别人的活）；
 *   · 凭据闸 v2（`secretGate`）：名字像凭据的先扫内容，干净自动放行；实锤档没有口令通道，
 *     内容实锤要雇主显式确认（`allowSecrets`）—— 界面上那颗危险确认只管这一档灰区。
 */
export async function commitAndPush(row, { branch = null, message = null, paths = null, allowSecrets = false, base = null, pushOnly = false } = {}) {
  const st = await workState(row);
  if (!st.hasRemote) throw new Error('这个目录没有 origin（手动接入的本地克隆要先把 origin 指回 GitHub）—— 没有 origin 就推不上去');
  if (st.detached) throw new Error('当前不在任何分支上（detached HEAD）—— 先在那个目录 checkout 回一个分支');

  /* pushOnly（2026-10-29）：只推**已提交**的东西，一个脏文件都不碰 —— 「建 PR」只负责推送 + 建 PR，
     提交是「提交」那颗按钮的事。两条路各管一件事，出问题也说得清是谁干的。 */
  const picked = pushOnly ? [] : Array.isArray(paths) && paths.length ? st.dirty.filter((f) => paths.includes(f.path)) : st.dirty;
  if (!pushOnly && Array.isArray(paths) && paths.length && picked.length !== paths.length) {
    throw new Error('选中的文件和工作区对不上了（期间有人动过）—— 重新看一次改动再提交');
  }
  const secretNotes = await secretGate(row.localPath, picked, { allowSecrets });

  const targetBase = await resolveBase(row, base);
  let branchName = branch ? await assertNameForCreate(row.localPath, branch, { repoName: row.name }) : null;
  let committed = null;

  if (picked.length) {
    if (!branchName) branchName = suggestBranchName(message, new Date(), { repoName: row.name });
    if (branchName === targetBase) throw new Error(`新分支不能和 base 同名（${branchName}）—— 换个名字，不然没有可比的东西`);
    if (branchName !== st.branch) {
      const create = await gitIn(row.localPath, ['checkout', '-b', branchName]);
      if (create.code !== 0) {
        // 分支已经存在就切过去继续用（同一个分支上补一次提交是常态），但**不动它的历史**
        const reuse = await gitIn(row.localPath, ['checkout', branchName]);
        if (reuse.code !== 0) throw new Error(`切到分支 ${branchName} 没成：${(create.out || reuse.out).split('\n').slice(-3).join(' ')}`);
      }
    }
    const idArgs = await commitIdentityArgs(row.localPath);
    const addTargets = addTargetsOf(picked);
    const add = await gitIn(row.localPath, ['add', '-A', '--', ...addTargets], { timeoutMs: GIT_PUSH_MS });
    if (add.code !== 0) throw new Error(`git add 没成：${add.out.split('\n').slice(-3).join(' ')}`);
    const msg = String(message ?? branchName).trim() || branchName;
    const commit = await gitIn(row.localPath, [...idArgs, 'commit', '-m', msg]);
    if (commit.code !== 0) throw new Error(`提交没成：${commit.out.split('\n').slice(-4).join(' ')}`);
    const sha = await gitIn(row.localPath, ['rev-parse', 'HEAD']);
    committed = { sha: sha.code === 0 ? sha.out : null, subject: msg };
  } else {
    /*
     * 不提交，只推**已经提交**的东西。两种来源：工作区本来就干净（人自己在外头提交了），
     * 或者 pushOnly（建 PR 这条路 —— 脏文件一律不碰）。
     */
    if (!branchName) branchName = st.branch;
    const dirtyNote = st.dirtyCount
      ? `（另外还有 ${st.dirtyCount} 个未提交改动，不会进这条 PR —— 要带上就先在「提交」里提交）`
      : '';
    if (branchName === targetBase) {
      throw new Error(`你现在就在 base（${targetBase}）上，没有自己的分支可以推${dirtyNote} —— 把「新分支名」换一个，提交会从当前 HEAD 拉一条新分支推上去`);
    }
    if (!st.ahead) {
      throw new Error(
        st.baseKnown
          ? `当前分支没有领先 base 的提交 —— 没有东西可以进 PR${dirtyNote || '（工作区也是干净的，先改点东西）'}`
          : `本地还没有 origin/${targetBase} 这个引用 —— 点开分支下拉的「更新项目」拉一次再说`,
      );
    }
    if (branchName !== st.branch) {
      // 换了个名字：从当前 HEAD 拉出来（不动原来的分支指针），否则 push 会报"src refspec 不存在"
      const create = await gitIn(row.localPath, ['branch', branchName, st.branch || 'HEAD']);
      if (create.code !== 0) throw new Error(`建分支 ${branchName} 没成：${create.out.split('\n').slice(-3).join(' ')}`);
    }
  }

    const pushEnv = allowSecrets ? { ...GIT_ENV, BANDI_HOOK_ALLOW_SECRETS: '1' } : GIT_ENV;
    const push = await gitIn(row.localPath, [...gitAuthArgs(), 'push', '--set-upstream', 'origin', `refs/heads/${branchName}:refs/heads/${branchName}`], { timeoutMs: GIT_PUSH_MS, env: pushEnv });
  if (push.code !== 0) {
    const t = translatePushFailure(String(push.out ?? ''), {
      branch: branchName,
      base: targetBase,
      rejectedHint: 'rename',
    });
    gitFail(t.code, t.text);
  }

  return { branch: branchName, base: targetBase, committed, files: picked, secretNotes };
}

/**
 * 建 PR 前**先查重**（同一个 head 分支再点一次不该撞 422，也不该建出两个 PR）。
 * `head` 过滤的格式是 `owner:branch`（GitHub 文档口径）。
 */
export async function findOpenPullForHead(repo, branch, owner = null) {
  const who = owner || String(repo).split('/')[0];
  const list = await ghFetch(repoApiPath(repo, `/pulls?state=open&head=${encodeURIComponent(`${who}:${branch}`)}`));
  const hit = (Array.isArray(list) ? list : [])[0];
  if (!hit) return null;
  return normalizePull(repo, hit);
}

/** 把 GitHub 的 PR 形状归成平台内部那一份（`fetchPull` 同族，字段少几个不影响显示） */
function normalizePull(repo, pr) {
  return {
    repo,
    number: Number(pr.number),
    title: pr.title ?? '',
    state: pr.merged ? 'merged' : pr.state === 'open' ? 'open' : 'closed',
    url: pr.html_url ?? `https://github.com/${repo}/pull/${pr.number}`,
    headRef: pr.head?.ref ?? null,
    headSha: pr.head?.sha ?? null,
    baseRef: pr.base?.ref ?? null,
    author: pr.user?.login ?? '',
    draft: !!pr.draft,
  };
}

/**
 * 建 PR（`POST /repos/{owner}/{repo}/pulls`）。
 *
 * 422 是这个接口最常撞的，分三档翻译成人话（逐字文案社区常见、官方文档未列，按语义判）：
 *   · head 与 base 之间没有提交 —— 多半是选错 base；
 *   · 同 head 已有 open PR —— 那就该走「查重」那条路，撞上了说明是并发；
 *   · 别的 422（base 不存在等）原样带回。
 * 403 是**权限没勾**，与合并的 403 不是同一个：这里要说 `Pull requests: Read and write`。
 */
export async function createPull(repo, { head, base, title, body = '', draft = false }) {
  const t = String(title ?? '').trim();
  if (!t) throw new Error('PR 标题不能是空的');
  if (!head || !base) throw new Error('要说清源分支和 base');
  if (head === base) throw new Error(`源分支和 base 是同一个（${base}）—— GitHub 没有可比的东西`);
  try {
    const pr = await ghFetch(repoApiPath(repo, '/pulls'), { method: 'POST', body: { title: t, head, base, body: String(body ?? ''), draft: !!draft } });
    return { pr: normalizePull(repo, pr), created: true };
  } catch (e) {
    const m = String(e?.githubMessage ?? e?.message ?? e);
    // 422 在这个接口最常撞，分三档翻译成人话（逐字文案是社区常见、官方文档只列 422，
    // 所以按**语义**判、并且把原话带回 —— 认不出来时人说得出到底撞了哪个）
    if (e?.status === 422 && /No commits between/i.test(m)) {
      throw new Error(`这两个分支之间没有新提交（${base} … ${head}）—— 要么改动没提交，要么 base 选错了；如果这条分支**刚合并过**，说明改动已经进了 ${base}，不用再建 PR：${m}`);
    }
    if (e?.status === 422 && /already exists/i.test(m)) {
      const existing = await findOpenPullForHead(repo, head).catch(() => null);
      if (existing) return { pr: existing, created: false };
      throw new Error(`这个分支已经有一个 open PR 了：${m}`);
    }
    if (e?.status === 403) throw new Error(`令牌没有建 PR 的权限（403）：${m} —— 这个 PAT 要勾上 Pull requests: Read and write（现在挂的是 ${tokenHint() ?? '没令牌'}）`);
    throw e;
  }
}

/** 列一个仓库开着的 PR（建 PR 弹窗与合并入口共用；上限 30 条，走的是 `listOpenPulls`） */
export async function listPullsForRepo(repo) {
  return listOpenPulls(repo);
}

/**
 * 列某条分支上所有状态的 PR（open / merged / closed），按最近更新在前。
 *
 * 为什么要这条（2026-12-10 实报）：合并请求面板只查 state=open，PR 一合并就从列表消失，
 * 前端 prs=[] 就落到「还没有 PR」空态 —— 连「已合并」都体现不出来。合并/关闭的终态得靠
 * state=all&head= 单独补查一次，才能识别「这条分支的 PR 已经合了 / 关了」。
 */
export async function listPullsForHead(repo, branch) {
  const owner = String(repo ?? '').split('/')[0];
  const b = String(branch ?? '').trim();
  if (!owner || !b) return [];
  const list = await ghFetch(
    repoApiPath(repo, `/pulls?state=all&head=${encodeURIComponent(`${owner}:${b}`)}&per_page=10&sort=updated&direction=desc`),
  );
  return (Array.isArray(list) ? list : []).map((p) => ({
    number: Number(p.number),
    title: String(p.title ?? ''),
    url: p.html_url ?? `https://github.com/${repo}/pull/${p.number}`,
    author: p.user?.login ?? '',
    draft: !!p.draft,
    headSha: p.head?.sha ?? null,
    baseRef: p.base?.ref ?? null,
    headRef: p.head?.ref ?? null,
    mergeable: typeof p.mergeable === 'boolean' ? p.mergeable : null,
    mergeableState: p.mergeable_state ?? null,
    updatedAt: p.updated_at ?? null,
    state: p.merged_at ? 'merged' : p.state === 'open' ? 'open' : 'closed',
    mergedAt: p.merged_at ?? null,
  }));
}

/** 当前所在分支名（读本地 HEAD；detached / 非仓库返回 null）。给 PR 面板补查当前分支终态用 */
export async function currentBranch(row) {
  if (!row?.localPath || !isGitRepo(row.localPath)) return null;
  const r = await gitIn(row.localPath, ['symbolic-ref', '--short', '-q', 'HEAD']);
  return r.code === 0 && r.out ? r.out : null;
}

/** 合完删源分支（可选，对应 `gh pr merge --delete-branch`）；失败不谎报成功 */
export async function deleteRemoteBranch(repo, branch) {
  const b = assertBranchName(branch);
  await ghFetch(repoApiPath(repo, `/git/refs/heads/${b}`), { method: 'DELETE' });
  return { deleted: b };
}

/**
 * 一句话跑完「本地改动 → 分支 → 推送 → PR」，建出来的 PR 立刻写进任务卡。
 *
 * 编排放在这里（不是放在 routes 里）有两个理由：
 *   · 以后流程引擎的动作节点（`pr-create`）要复用同一条路，不能出现第二份"怎么建 PR"；
 *   · 顺序是有讲究的：推送成功才建 PR、建之前必查重、建完第一件事是把 URL 落到卡上
 *     （网络在中间断了，人至少知道这个 PR 可能已经存在）。
 *
 * `includeDirty`（2026-10-29，用户："提交和建 PR 一起，说不清也不好控制"）：
 *   · 默认 `true` —— 卡上/员工那条路还是"把改动提交上去再建 PR"，agent 干完活手上就是一堆脏文件；
 *   · 代码托管页那颗按钮走 `false` —— **只推已提交的**，提交是「提交」按钮单独一步。
 */
export async function openPr(row, { title, body, base, branch, message, draft, paths, allowSecrets, includeDirty = true, push = false } = {}) {
  /*
   * 推送和建 PR 拆开（2026-10-29 用户："推送和 PR 拆开，这里只是建 PR 就可以，因为前面的推送已经做了"）：
   *   · push:false（界面那条路，默认）—— 只建 PR：head 就是当前分支，且必须已经推到远端；
   *     没推完就报错指路推送区，**绝不顺手推** —— 推是「推送」区那颗按钮的事，两件事别混在一颗按钮里。
   *   · push:true（流程节点那条路）—— 全自动：提交/推送/建 PR 一口气，跟以前一样（人不在场，没有"先推送"可指）。
   */
  let pushed;
  if (push) {
    pushed = await commitAndPush(row, {
      branch,
      message: message ?? title,
      paths: includeDirty ? paths : null,
      allowSecrets,
      base,
      pushOnly: !includeDirty,
    });
  } else {
    const st = await workState(row);
    if (st.detached || !st.branch) throw new Error('当前不在任何分支上（detached HEAD）—— 先在那个目录 checkout 回一个分支再建 PR');
    if (!st.upstream || (st.unpushed ?? 0) > 0) {
      throw new Error(`这条分支还有 ${st.unpushed ?? '若干'} 个提交没推送 —— 先在「提交」卡的推送区点「推送」，推完再回来建 PR`);
    }
    pushed = { branch: st.branch, base: await resolveBase(row, base), committed: null, files: [] };
  }
  // API 用的仓库引用：本地托管行 fullName 可能没有 owner 段，从 origin 解（见 githubRefOf）。
  // 解不出来就原样 —— 那时的 404 文案会如实说"访问不了这个仓库"。
  const repoRef = await githubRefOf(row);
  const existing = await findOpenPullForHead(repoRef, pushed.branch, row.owner);
  if (existing) return { pr: existing, created: false, ...pushed };
  const out = await createPull(repoRef, {
    head: pushed.branch,
    base: pushed.base,
    title: title || pushed.branch,
    body: body ?? '',
    draft: !!draft,
  });
  return { ...out, ...pushed };
}
