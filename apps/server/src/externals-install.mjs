/**
 * 外部件「绿色包」安装器（2026-11-29）。
 *
 * ── 它跟 magpie 那条装法差在哪 ────────────────────────────────────
 * magpie 的装法是**跑它自己的安装程序**（命令在 `externals.mjs` 的表里，我们只负责
 * 把它下载下来、启动起来，安装界面是它自己的）。词元驿站没有那种东西 —— 它唯一的
 * exe 是带窗口的桌面版，而班底要的是那个无界面服务。所以这里**不跑任何外部命令**：
 * 下载一个 zip → 解压到数据目录 → 把目录记进账本。
 *
 * 这条边界比 magpie 更窄（连"启动别人的安装程序"都没有），不是更松。
 *
 * ── 包里不带 node ──────────────────────────────────────────────
 * 班底的安装包自己就带一份 node（v22.21.0，满足词元驿站的 `^22.19.0`）。
 * 「不许要求用户自装运行时」是 v1.0.0 定下的硬约束 —— 别在这条路上破例。
 *
 * ── 装到哪儿、怎么算装好 ────────────────────────────────────────
 *   `<数据目录>/externals/<id>/`（跟它的 `--data-dir` 分开：一个是程序，一个是数据）
 *   位置由 `externals.mjs` 的 `installedDir` 推导，**不记账本**（2026-11-29 用户：
 *   不要源码目录那套，装的路只有下载/导入两条，落点固定，记一份反而会和实际对不上）。
 *   校验两样：`manage.entry` 在、发布包契约里 `dist.requires` 的文件都在。
 *   第二样不能省 —— 它的 service 会 import 仓库根 `src/core` 下那几个运行时文件，
 *   只打 `packages/standalone` 的包会"入口在、一跑就 MODULE_NOT_FOUND"。
 *
 * ── 升级 ──────────────────────────────────────────────────────
 * 目标目录已存在就整份替换（旧目录先改名，装成了再删）。**正在跑的时候替换会失败**
 * （Windows 上文件被占）—— 那就照实报错，让用户先停掉它。这里不去偷偷 kill 进程：
 * 那可能是用户自己开着的，他正拿它调别的客户端。
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { dataDir } from './config.mjs';
import { EXTERNALS, dataDirOf, entryIn, installedDir, latestVersions } from './externals.mjs';

const extRoot = () => path.join(dataDir, 'externals');

/** 单次下载的硬上限：网络挂起不该让任务永远"执行中"（调用方那边还有 15 分钟兜底） */
const DOWNLOAD_TIMEOUT_MS = 5 * 60 * 1000;

/* ------------------------------------------------------------------ 下载 */

/** 镜像回退顺序：默认直连 → 表里列的前缀（`gh-proxy.com/<原 URL>` 这种形状）；
 *  「优先国内镜像」打开时反过来：镜像在前、直连兜底（2026-12-01 用户要求）。 */
function urlsFor(dist, preferMirror = false) {
  const direct = dist.url;
  const mirrored = [];
  for (const m of dist.mirrors ?? []) {
    const prefix = String(m ?? '').trim();
    if (prefix) mirrored.push(`${prefix.replace(/\/+$/, '')}/${dist.url}`);
  }
  return preferMirror ? [...mirrored, direct] : [direct, ...mirrored];
}

async function downloadOne(url, dest, onBytes, signal = null) {
  /* 用户点「取消」时 signal 会被 abort —— fetch 立刻抛，循环退出（见 download 里那句判断）。
     超时和取消合并成一个 signal，两条路都走同一处中断。 */
  const timeout = AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS);
  const res = await fetch(url, { redirect: 'follow', signal: signal ? AbortSignal.any([timeout, signal]) : timeout });
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status} ${res.statusText}`);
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

async function download(dist, dest, log, preferMirror = false, signal = null) {
  /*
   * 不是 http(s) 的一律当**本地文件**（绝对路径、`file://`、内网共享盘）。
   * 为什么留这条：包发 Release 之前总得能试；内网分发也不必先架个 HTTP 服务。
   */
  if (!/^https?:\/\//i.test(dist.url)) {
    const local = path.resolve(dist.url.replace(/^file:\/\//i, ''));
    log(`用本地包：${local}\n`);
    fs.copyFileSync(local, dest);
    return { url: `本地 ${local}`, bytes: fs.statSync(dest).size };
  }
  const tries = urlsFor(dist, preferMirror);
  const fails = [];
  for (const [i, url] of tries.entries()) {
    try {
      log(`下载（${i + 1}/${tries.length}）：${url}\n`);
      // 进度按 10% 一档报 —— 任务输出是 append 的，每 100ms 刷一行会把日志刷烂
      let lastPct = -10;
      const bytes = await downloadOne(url, dest, (got, total) => {
        if (!total) return;
        const pct = Math.floor((got / total) * 100);
        if (pct - lastPct >= 10) {
          lastPct = pct;
          log(`  ${pct}%  ${(got / 1048576).toFixed(1)} MB / ${(total / 1048576).toFixed(1)} MB\n`);
        }
      }, signal);
      return { url, bytes };
    } catch (err) {
      /* 取消不是"这条不通"：别把它记进失败清单、更别转去试下一条镜像 */
      if (signal?.aborted) throw new Error('已取消安装');
      fails.push(`${url} → ${err?.message ?? err}`);
      log(`  这条不通：${err?.message ?? err}\n`);
    }
  }
  throw new Error(`下载失败（${tries.length} 条都试过了）：\n${fails.join('\n')}`);
}

/* ------------------------------------------------------------------ 解压 */

/**
 * 读中央目录，返回条目（名字 / 压缩方式 / 该条数据在文件里的位置）。
 *
 * 抽出来是因为**两处要用**：解压（unzipTo）和"这个包是谁的"（detectOwner，页头那颗
 * 「导入」按钮不指定外部件，全靠这一步认）。两份解析迟早会不一致，所以只留这一份。
 */
function zipEntries(buf) {
  // EOCD 在文件尾部，后面可能跟最多 64 KB 的注释
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('不是 zip（找不到中央目录结尾）');

  const count = buf.readUInt16LE(eocd + 10);
  let at = buf.readUInt32LE(eocd + 16);
  if (at === 0xffffffff) throw new Error('这个 zip 是 zip64，打包时请关掉 zip64（包远没到 4 GB）');

  const out = [];
  for (let n = 0; n < count; n += 1) {
    if (buf.readUInt32LE(at) !== 0x02014b50) throw new Error(`中央目录第 ${n + 1} 项坏了`);
    const method = buf.readUInt16LE(at + 10);
    const compSize = buf.readUInt32LE(at + 20);
    const nameLen = buf.readUInt16LE(at + 28);
    const extraLen = buf.readUInt16LE(at + 30);
    const commentLen = buf.readUInt16LE(at + 32);
    const localAt = buf.readUInt32LE(at + 42);
    const name = buf.toString('utf8', at + 46, at + 46 + nameLen);
    at += 46 + nameLen + extraLen + commentLen;
    out.push({ name, method, compSize, localAt });
  }
  return out;
}

/**
 * 解压到一个空目录，返回写出的文件数。
 *
 * 只认 stored(0) 与 deflate(8)、不支持 zip64 —— 自己写而不是调 `tar`/`unzip`：
 * Windows 的 bsdtar 能解 zip，Linux 上不保证（busybox tar 就不行），而班底两边都要跑；
 * 也不用为了一个 20 MB 的包去引一个 zip 依赖。文件长度取**中央目录**里的那份，
 * 不读本地头（本地头长度可以为 0，带 data descriptor 是合法写法）。
 */
function unzipTo(file, destDir) {
  const buf = fs.readFileSync(file);
  const root = path.resolve(destDir);

  let wrote = 0;
  for (const { name, method, compSize, localAt } of zipEntries(buf)) {
    // 打包器顺手塞进来的东西，不是我们要的
    // （`.` 是"整目录"那条 —— `tar -C dir .` 打出来的包会带它，落到 writeFileSync 就是 EISDIR）
    if (name === '.' || name === './' || name.endsWith('/') || name.startsWith('__MACOSX/') || name.endsWith('.DS_Store')) continue;

    // zip slip：`../` 或绝对路径一律拒（我们自己的包不会这么写，但别留这个口子）
    const out = path.resolve(root, name);
    if (out !== root && !out.startsWith(root + path.sep)) throw new Error(`包里有个不老实路径：${name}`);

    const localNameLen = buf.readUInt16LE(localAt + 26);
    const localExtraLen = buf.readUInt16LE(localAt + 28);
    const dataAt = localAt + 30 + localNameLen + localExtraLen;
    const raw = buf.subarray(dataAt, dataAt + compSize);

    let data;
    if (method === 0) data = raw;
    else if (method === 8) data = zlib.inflateRawSync(raw);
    else throw new Error(`${name} 的压缩方式 ${method} 不认识（只认 stored / deflate）`);

    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, data);
    wrote += 1;
  }
  return wrote;
}

/**
 * 这个 zip 是哪个外部件的包（2026-11-29）。
 *
 * 为什么要它：插件页页头那颗「导入」按钮**不先问"导入哪个"** —— 用户手里就一个包，
 * 让他先点进某张卡再点导入是多一步。认法只看一件硬事实：**它的入口在不在包里**
 * （`manage.entry`，例如 `packages/standalone/cli.mjs`）。用 `endsWith` 而不是全等，
 * 是因为有人打包时会多套一层目录（`token-station-standalone/packages/...`）。
 *
 * 认不出就返回 null —— 调用方要照实说"这不是班底认识的包"，别猜一个装上去。
 */
export function detectOwner(zipPath) {
  const names = zipEntries(fs.readFileSync(zipPath)).map((x) => x.name.replace(/^\.\//, ''));
  for (const [id, e] of Object.entries(EXTERNALS)) {
    if (!e?.manage?.entry?.length) continue;
    const entry = e.manage.entry.join('/');
    if (names.some((n) => n === entry || n.endsWith(`/${entry}`))) return id;
  }
  return null;
}

/* ------------------------------------------------------------------ 安装 */

/** 同步睡一小会儿（这里全是同步文件操作，不值得为几十毫秒改成异步） */
function sleepSync(ms) {
  if (!ms) return;
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch { /* 不让等就算了 */ }
}

/** 把一个目录里的东西**逐个**搬到另一个目录；中途失败就把已搬的搬回来再抛 */
function moveEntries(from, to) {
  const moved = [];
  try {
    for (const name of fs.readdirSync(from)) {
      fs.renameSync(path.join(from, name), path.join(to, name));
      moved.push(name);
    }
  } catch (err) {
    for (const name of moved.reverse()) {
      try { fs.renameSync(path.join(to, name), path.join(from, name)); } catch { /* 回滚失败就报原错 */ }
    }
    throw err;
  }
  return moved.length;
}

/**
 * 把旧版本从 `from` 挪到 `to`（2026-12-01）。
 *
 * 正常情况一次 `rename` 就完事。**Windows 上有个坑**：目标目录本身会**一直**改不了名 ——
 * 不是文件被锁，而是有进程把它当成自己的工作目录（拿目录句柄），哪怕那个进程早就不在
 * 班底账上了、端口也空着。这时 EBUSY/EPERM 不是"再等一会儿"能好的，重试再多次也没用。
 * 但目录里的**文件**没被锁 —— 那就退一步：只把内容搬走，给它留个空壳。
 * 装新版本时同理（见下面 ③ 那段），逐个搬进去。
 *
 * 返回 `{ ok, mode }`，mode 为 'dir'（整目录挪走）或 'entries'（只搬了内容）。
 */
function retireDir(from, to, log) {
  let last = null;
  for (const wait of [0, 150, 400, 900]) {
    sleepSync(wait);
    try {
      fs.renameSync(from, to);
      return { ok: true, mode: 'dir' };
    } catch (err) {
      last = err;
    }
  }
  try {
    fs.mkdirSync(to, { recursive: true });
    moveEntries(from, to);
    log?.('旧目录本身被占用（多半被某个进程当成工作目录了）—— 改成逐项替换\n');
    return { ok: true, mode: 'entries' };
  } catch (err) {
    try { fs.rmSync(to, { recursive: true, force: true }); } catch { /* 清不掉就算了 */ }
    return { ok: false, error: `${last?.message ?? last}；连内容都搬不动：${err?.message ?? err}` };
  }
}

/**
 * 从一个**已经落到本地的 zip** 装（2026-11-29 加的「导入本地包」走的就是这条）。
 *
 * 为什么单列出来：装这件事的真正内容是"解压 + 校验 + 就位 + 记账"，跟 zip 从哪儿来
 * 无关。下载那条（`installDist`）和导入那条共用这一段，不各写一遍 —— 否则"校验漏了一条"
 * 这种错只会在一半的路上被修。
 *
 * `requires` 不给就用表里那份**发布包契约**：导入的包跟下载的包必须是同一种形状，
 * 不能因为"是用户自己选的"就把契约放掉。
 *
 * 返回 `{ dir, files, bytes, url }`；失败一律 throw —— 调用方负责把话说给用户。
 */
export async function installFromZip(id, zipPath, { log = () => {}, source = '', requires = null } = {}) {
  const e = EXTERNALS[id];
  if (!e?.manage) throw new Error(`这个外部件不支持安装：${id}`);
  const need = requires ?? e.install?.dist?.requires ?? [];

  const stamp = crypto.randomBytes(4).toString('hex');
  const stage = path.join(extRoot(), `.staging-${id}-${stamp}`);
  const target = installedDir(id);
  const bytes = fs.statSync(zipPath).size;

  fs.mkdirSync(stage, { recursive: true });
  try {
    log(`解压 ${(bytes / 1048576).toFixed(1)} MB …\n`);
    const files = unzipTo(zipPath, stage);
    log(`  解出 ${files} 个文件\n`);

    // ① 入口（`packages/standalone/cli.mjs` 这种）
    if (!entryIn(id, stage)) {
      throw new Error(`包里没有入口 ${e.manage.entry.join('/')} —— 打包时要把仓库结构原样带上，别只打子目录`);
    }
    // ② 发布包契约里那些"入口还要靠它"的文件
    const missing = need.filter((rel) => !fs.existsSync(path.join(stage, rel)));
    if (missing.length) {
      throw new Error(`包里缺 ${missing.join('、')} —— 它的 service 会 import 这些，缺了跑起来就报错`);
    }

    // ③ 就位。旧目录先挪走（装成了再删）：半路失败时旧版本还完整，不至于两头落空
    let old = null;      // 旧版本挪到哪儿
    let oldMode = 'dir'; // 'dir' = 整个目录改名走了；'entries' = 只有内容搬走了（根目录被占）
    if (fs.existsSync(target)) {
      old = `${target}.old-${stamp}`;
      const r = retireDir(target, old, log);
      if (!r.ok) {
        /* 一句话说完（前端只取任务输出的**最后一行**当 toast，分两行的话后半句会丢） */
        throw new Error(
          `替换不了 ${target}：${r.error}`
          + ' —— 多半是它正在跑、文件被占：先在插件页点「停止」，或者关掉你自己开的那个，再装一次',
        );
      }
      oldMode = r.mode;
    }
    try {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      /* 根目录还在 = 它被某个进程占着（Windows 常见：被当成工作目录），连空壳都拿不走。
         那就把暂存里的内容逐个搬进去 —— 文件本身没被锁，搬得动。 */
      if (fs.existsSync(target)) {
        moveEntries(stage, target);
        try { fs.rmSync(stage, { recursive: true, force: true }); } catch { /* 空目录，删不掉无所谓 */ }
      } else {
        fs.renameSync(stage, target);
      }
    } catch (err) {
      /* 回滚：把刚搬进去的新文件清掉，旧版本原样放回（它还在 old 里，没动过） */
      if (old) {
        try {
          if (oldMode === 'dir') {
            try { fs.rmSync(target, { recursive: true, force: true }); } catch { /* 下面 rename 会报 */ }
            fs.renameSync(old, target);
          } else {
            for (const name of fs.readdirSync(target)) {
              try { fs.rmSync(path.join(target, name), { recursive: true, force: true }); } catch { /* 尽力 */ }
            }
            moveEntries(old, target);
          }
        } catch { /* 回滚也失败就照实报，别假装没事 */ }
      }
      throw err;
    }
    if (old) {
      try { fs.rmSync(old, { recursive: true, force: true }); } catch { /* 删不掉就留着，下次装会覆盖 */ }
    }

    // ④ 就位即算装好：起停那边判"装没装"就是看这个目录里有没有入口（`resolveManageDir`），
    //    没有账本要写 —— 装到哪儿是推导出来的（`installedDir`），不存第二份
    return { dir: target, files, bytes, url: source || zipPath };
  } finally {
    // 只清**暂存目录**：zip 是调用方的（下载那条自己删，导入那条清它自己的临时文件），
    // 这里删掉别人的文件会把"回滚排查"的最后一点线索也抹了
    try { fs.rmSync(stage, { recursive: true, force: true }); } catch { /* 清不掉不影响结果 */ }
  }
}

/* ------------------------------------------------------------------ 两条入口 */

/**
 * 这次装的到底是哪个 release（2026-12-01）。
 *
 * 词元驿站的 tag（v1.2.0）和包里 `package.json` 的 version（1.0.0）不一致 ——
 * 只读包内文件会让"刚更新完"仍显示有新版。所以装完往安装目录写一份
 * `.bandi-release.json`，版本号优先读它（见 externals.mjs 的 managedVersion）。
 * `/releases/download/<tag>/` 直接从 URL 认；`/releases/latest/` 问一次 GitHub。
 */
function tagFromUrl(url) {
  const m = /\/releases\/download\/([^/]+)\//i.exec(String(url ?? ''));
  return m ? decodeURIComponent(m[1]).replace(/^v/i, '') : null;
}

async function installedTag(id, url, preferMirror) {
  const fromUrl = tagFromUrl(url);
  if (fromUrl) return fromUrl;
  if (/\/releases\/latest\//i.test(String(url ?? ''))) {
    return (await latestVersions({ preferMirror }))[id] ?? null;
  }
  return null;   // 本地包/内网包：不知道 release tag，就沿用包里的 version
}

/**
 * 装一个绿色包外部件：**下载 → 交给 installFromZip**。
 *
 * `log` 是任务输出的写入口（`store.appendNodeTaskOutput` 那一层）；不给就静音。
 */
export async function installDist(id, dist, { log = () => {}, preferMirror = false, signal = null } = {}) {
  const e = EXTERNALS[id];
  if (!e?.manage) throw new Error(`这个外部件不支持安装：${id}`);
  if (!dist?.url) throw new Error('这张表里没写它的下载地址');

  const zip = path.join(extRoot(), `.download-${id}-${crypto.randomBytes(4).toString('hex')}.zip`);
  fs.mkdirSync(extRoot(), { recursive: true });
  try {
    const got = await download(dist, zip, log, preferMirror, signal);
    log('\n');
    /* 下载完、解压前再看一眼：解压是同步的一段 CPU 活，中途停不下来，
       所以在它还**没开始**的时候拦住（取消要让人立刻看到结果，不能等解压完）。 */
    if (signal?.aborted) throw new Error('已取消安装');
    const r = await installFromZip(id, zip, { log, source: got.url, requires: dist.requires ?? null });
    /* 记 release tag（就是界面上的版本号来源）—— 写在安装目录里，整目录替换时跟着走 */
    try {
      const tag = await installedTag(id, got.url, preferMirror);
      if (tag) {
        fs.writeFileSync(
          path.join(r.dir, '.bandi-release.json'),
          `${JSON.stringify({ tag, source: got.url, at: new Date().toISOString() }, null, 2)}\n`,
          'utf8',
        );
      }
    } catch { /* 记不上不挡安装：界面这时回退读包里的 version */ }
    return r;
  } finally {
    try { fs.rmSync(zip, { force: true }); } catch { /* 清不掉不影响结果 */ }
  }
}

/**
 * 装一个用户自己选的包（2026-11-29「导入」，入口在插件页页头那颗按钮）。
 *
 * `id` 可以不给（或给 `'auto'`）：从包里**认出**是谁的包（`detectOwner` 只看入口在不在）。
 * 为什么要有这条路：用户手里就一个包，插件页那颗按钮不该先问"导入哪个" —— 认不出
 * 才报错，并且话说清"这不是班底认识的包"。
 *
 * 收到的是字节流，先落成临时文件再走 `installFromZip` —— 解压那一段按文件读，
 * 不为此再写一份"从 Buffer 解压"的分支（两份解压逻辑迟早不一致）。
 *
 * `fileName` 只用于日志与回执（"来自 导入 token-station-standalone.zip"），
 * **绝不拿来拼路径** —— 那是上传方能控制的内容。
 *
 * 返回里带 `id` / `label`：页头那颗按钮不知道用户导的是哪个，回执要能说出名字。
 */
export async function importZipBuffer(id, buf, { log = () => {}, fileName = '' } = {}) {
  if (!buf?.length) throw new Error('收到的是空文件');
  // 只看魔数：PK\003\004（正常）/ PK\005\006（空包）/ PK\007\008（分卷）。
  // 提前拦一句"这不是 zip"，比让解压器回"找不到中央目录结尾"好懂
  if (!(buf[0] === 0x50 && buf[1] === 0x4b)) {
    throw new Error('这不是 zip 包 —— 请选打包出来的 .zip（别选 exe 安装包，班底要的是那个无界面服务）');
  }

  const dir = path.join(extRoot(), '.imports');
  fs.mkdirSync(dir, { recursive: true });
  const zip = path.join(dir, `${id || 'auto'}-${crypto.randomBytes(4).toString('hex')}.zip`);
  fs.writeFileSync(zip, buf);
  try {
    const which = id && id !== 'auto' ? id : detectOwner(zip);
    if (!which) {
      throw new Error('这个包里没有班底认识的外部件 —— 要的是它的绿色包（里面得有 packages/standalone/cli.mjs 这种入口）');
    }
    const e = EXTERNALS[which];
    if (!e?.manage) throw new Error(`这个外部件不支持安装：${which}`);
    const r = await installFromZip(which, zip, {
      log,
      source: fileName ? `导入 ${fileName}` : '导入的本地包',
    });
    return { ...r, id: which, label: e.label };
  } finally {
    try { fs.rmSync(zip, { force: true }); } catch { /* 清不掉不影响结果 */ }
    // 空了就顺手收掉目录；还有别人的就不动（rmdir 只删空目录，非空会抛，忽略）
    try { fs.rmdirSync(dir); } catch { /* 非空 / 不存在：都不用管 */ }
  }
}

/**
 * 把这台机器上装的**程序**删掉（数据目录留着）。2026-12-03 软件详情里那颗「移除」走这条。
 *
 * ── 为什么数据留着 ─────────────────────────────────────────────
 * 账号池、通道、用量都在 `externals/<id>-data`（见 externals.mjs 的 dataDirOf）。用户移除
 * 软件多半只是"先不装它"，把配置一起删掉是不可逆的 —— 跟安装时"整目录替换、数据不受影响"
 * 是同一条口径。要连数据一起删是另一件事（得让人明确勾选），不在这里顺手做。
 *
 * ── 怎么删 ────────────────────────────────────────────────────
 * 先改名再删（跟安装时替换旧目录同一招）：Windows 上它被某个进程当成工作目录时，
 * `rmSync` 会 EPERM/EBUSY，而改名只要根目录没被锁；改成 `.removed-*` 后就算删不掉也
 * 不影响"已经没装"（`resolveManageDir` 只看 `externals/<id>` 有没有入口）。
 *
 * 调之前**必须先停进程**（调用方负责，`externalsRun.stop`）。这里不 kill 任何东西 ——
 * 那可能是用户自己开的，他正拿它调别的客户端（installFromZip 上面那条注释同口径）。
 */
export function removeInstalled(id, { log = () => {} } = {}) {
  const e = EXTERNALS[id];
  if (!e?.manage) throw new Error(`这个外部件不支持移除：${id}`);
  const dir = installedDir(id);

  /* 上次删剩的壳（改名成了、删失败）顺手清一遍 —— 不在这儿做它们会一直占着盘 */
  try {
    for (const name of fs.readdirSync(extRoot())) {
      if (name.startsWith(`${id}.removed-`) || name.startsWith(`.staging-${id}-`)) {
        try { fs.rmSync(path.join(extRoot(), name), { recursive: true, force: true }); } catch { /* 还被占着，下次再说 */ }
      }
    }
  } catch { /* 连 externals 目录都没有 = 什么都没装过 */ }

  if (!fs.existsSync(dir)) throw new Error(`${e.label}没装在这台机器上`);

  const stamp = crypto.randomBytes(4).toString('hex');
  const bin = `${dir}.removed-${stamp}`;
  let moved = false;
  try {
    fs.renameSync(dir, bin);
    moved = true;
  } catch { /* 根目录被某个进程占着 —— 退回整目录删 */ }

  if (moved) {
    try {
      fs.rmSync(bin, { recursive: true, force: true });
    } catch {
      log(`程序目录已改名到 ${bin}，但删不干净（被占用）—— 界面已经认为它没装了，下次移除会再清\n`);
    }
  } else {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (err) {
      throw new Error(`删不掉 ${dir}：${err?.message ?? err} —— 它多半还在跑，先把进程关掉再试`);
    }
  }
  log(`已删程序目录 ${dir}\n`);
  return { ok: true, dir, dataDir: dataDirOf(id) };
}
