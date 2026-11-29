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
import { EXTERNALS, entryIn } from './externals.mjs';
import { readBook, writeBook } from './externals-book.mjs';

const extRoot = () => path.join(dataDir, 'externals');

/** 单次下载的硬上限：网络挂起不该让任务永远"执行中"（调用方那边还有 15 分钟兜底） */
const DOWNLOAD_TIMEOUT_MS = 5 * 60 * 1000;

/* ------------------------------------------------------------------ 下载 */

/** 镜像回退顺序：直连 → 表里列的前缀（`gh-proxy.com/<原 URL>` 这种形状） */
function urlsFor(dist) {
  const out = [dist.url];
  for (const m of dist.mirrors ?? []) {
    const prefix = String(m ?? '').trim();
    if (prefix) out.push(`${prefix.replace(/\/+$/, '')}/${dist.url}`);
  }
  return out;
}

async function downloadOne(url, dest, onBytes) {
  const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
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

async function download(dist, dest, log) {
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
  const tries = urlsFor(dist);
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
      });
      return { url, bytes };
    } catch (err) {
      fails.push(`${url} → ${err?.message ?? err}`);
      log(`  这条不通：${err?.message ?? err}\n`);
    }
  }
  throw new Error(`下载失败（${tries.length} 条都试过了）：\n${fails.join('\n')}`);
}

/* ------------------------------------------------------------------ 解压 */

/**
 * 最小 zip 解压：只认 stored(0) 与 deflate(8)，不支持 zip64。
 *
 * 为什么自己写而不是调 `tar`/`unzip`：Windows 的 bsdtar 能解 zip，但 Linux 上不保证
 * （busybox tar 就不行），而 bandi 两边都要跑。这点代码比"看平台挑命令"可控，
 * 也不用为了一个 20 MB 的包去引一个 zip 依赖。
 *
 * 文件用**中央目录**里的压缩长度，不读本地头 —— 本地头的长度为 0（带 data descriptor）
 * 是合法写法，CI 上的打包工具会这么干。
 */
function unzipTo(file, destDir) {
  const buf = fs.readFileSync(file);
  const root = path.resolve(destDir);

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

  let wrote = 0;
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

/* ------------------------------------------------------------------ 安装 */

/**
 * 装一个绿色包外部件。
 *
 * `log` 是任务输出的写入口（`store.appendNodeTaskOutput` 那一层）；不给就静音。
 * 返回 `{ dir, files, bytes, url }`；失败一律 throw —— 调用方负责把话说给用户。
 */
export async function installDist(id, dist, { log = () => {} } = {}) {
  const e = EXTERNALS[id];
  if (!e?.manage) throw new Error(`这个外部件不支持安装：${id}`);
  if (!dist?.url) throw new Error('这张表里没写它的下载地址');

  const stamp = crypto.randomBytes(4).toString('hex');
  const stage = path.join(extRoot(), `.staging-${id}-${stamp}`);
  const zip = `${stage}.zip`;
  const target = path.join(extRoot(), id);

  fs.mkdirSync(stage, { recursive: true });
  try {
    const got = await download(dist, zip, log);
    log(`\n解压 ${(got.bytes / 1048576).toFixed(1)} MB …\n`);
    const files = unzipTo(zip, stage);
    log(`  解出 ${files} 个文件\n`);

    // ① 入口（`packages/standalone/cli.mjs` 这种）
    if (!entryIn(id, stage)) {
      throw new Error(`包里没有入口 ${e.manage.entry.join('/')} —— 打包时要把仓库结构原样带上，别只打子目录`);
    }
    // ② 发布包契约里那些"入口还要靠它"的文件
    const missing = (dist.requires ?? []).filter((rel) => !fs.existsSync(path.join(stage, rel)));
    if (missing.length) {
      throw new Error(`包里缺 ${missing.join('、')} —— 它的 service 会 import 这些，缺了跑起来就报错`);
    }

    // ③ 就位。旧目录先改名（装成了再删）：半路失败时旧版本还完整，不至于两头落空
    let old = null;
    if (fs.existsSync(target)) {
      old = `${target}.old-${stamp}`;
      try {
        fs.renameSync(target, old);
      } catch (err) {
        throw new Error(
          `替换不了 ${target}：${err?.message ?? err}\n`
          + '（多半是它正在跑，文件被占 —— 先在插件页点「停止」，或者关掉你自己开的那个，再装一次）',
        );
      }
    }
    try {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.renameSync(stage, target);
    } catch (err) {
      if (old) {
        try { fs.renameSync(old, target); } catch { /* 回滚也失败就照实报，别假装没事 */ }
      }
      throw err;
    }
    if (old) {
      try { fs.rmSync(old, { recursive: true, force: true }); } catch { /* 删不掉就留着，下次装会覆盖 */ }
    }

    // ④ 记账：起停那边靠这个目录（`resolveManageDir` 先看账本）
    const book = readBook();
    book[id] = { ...(book[id] ?? {}), dir: target };
    writeBook(book);

    return { dir: target, files, bytes: got.bytes, url: got.url };
  } finally {
    // 暂存与压缩包一律清掉；成功时 stage 已经被 rename 走了
    for (const p of [zip, stage]) {
      try { fs.rmSync(p, { recursive: true, force: true }); } catch { /* 清不掉不影响结果 */ }
    }
  }
}
