/**
 * 「外部件」—— 一台机器上**除了班底本身**还需要有的东西。
 *
 * 为什么单开一层，而不是塞进 `plugins/`（2026-10-16 用户提的"把 magpie 当插件"）：
 *   · `plugins/` 那个槽位是**界面面板**（`plugins/<id>/manifest.json` → rail 里一块面板）；
 *   · 而 magpie 这类东西**不是一块界面**，它是那台机器的**运行前提** ——
 *     跟 agent CLI 是同一类：装在那台机器上、我们**只对接命令行**、它自己管自己。
 * 槽位用错，后面所有事都会别扭（"为什么插件装了却没生效"）。
 *
 * 我们只认三件事，且**只认命令与端口**；它自己的配置文件只做**字段级只读**
 * （2026-12-11 起：端口 `standalonePort` 与单点登录用的 `managementKey` 两个字段，
 * 见 gatewayPortOf / managementKeyOf —— 不写回、不解释其他配置、不 import 它的代码）：
 *   ① 命令在不在；② 网关端口通不通；③ 怎么装、怎么让它常驻。
 * 这样它**怎么更新都不用动我们一行代码** —— 这正是不把它做成"插件"的意义。
 *
 * ── 2026-11-30 起，这张表里只剩**可托管的**外部件 ──────────────────────────
 * （`manage` 字段，目前是词元驿站 tokenstation）：用户在自己的项目里，
 * 愿意被班底按开关拉起 —— 因为"它没开，员工就用不上模型"这不是它自己的运维问题，
 * 是班底的用户体验问题。托管口径见 `externals-run.mjs`：
 * **开 = 启动时拉起，关 = 不拉，崩了不管**（不做崩溃重启、不做自动降级 —— 弱绑定，用户定的）。
 * （magpie 那条"只探测的"整条删掉了 —— 2026-11-30 用户："我不需要了"；当年那套
 * PATH/固定位置探测、面板端口、官方安装口的机制随它一起退场。）
 *
 * ⚠️ 安装/常驻命令都写在**这张表里**，跟运行时那份命令表同理：
 * 控制面只能发**外部件 id + 哪一步**，命令由**那台机器**自己查表 —— 递不出任意命令。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { pathDirs } from './path-env.mjs';
import { dataDir } from './config.mjs';

export const EXTERNALS = {
  /**
   * 词元驿站（token-station，2026-11-29）—— 自己的项目，所以**可托管**。
   *
   * 2026-11-30 用户拍板：magpie 整条从表里删掉（"去掉magpie这个插件，我不需要了"）——
   * 表里只剩词元驿站一个。那张表当年的分层（"只探测的 / 可托管的"）也只剩一半，
   * 现在全是可托管的。分层口径见 `externals-run.mjs`：
   * **开 = 启动时拉起，关 = 不拉，崩了不管**（不做崩溃重启、不做自动降级 —— 弱绑定，用户定的）。
   *
   * ⚠️ **端口不归我们定**（2026-12-01 用户："不要指定端口"）。
   *
   * 2026-11-30 那版反过来：`argv` 里钉 `--port 18900`，理由是"它端口冲突时会自动挑一个，
   * 我们就不知道它落在哪了"。这个理由**站不住** —— 它自己会把**实际监听端口**写回
   * 数据目录的 `settings.json`（`service.mjs`：`settings.update({ standalonePort: listener.port })`，
   * 记的是 `listener.port` 不是请求值），冲突自动选完也照样记。所以班底只要**读**就知道，
   * 不需要**钉**。
   *
   * 而钉的代价是实打实的：`--port` 优先级最高（`port ?? savedPort ?? 18063`），它会盖掉
   * 用户自己在词元驿站界面里配的端口，并且被持久化进 settings —— 于是它自己的运行时、
   * 以及按默认端口 18063 配好的客户端全都连不上（用户 2026-12-01 报的那次）。
   *
   * 现在的口径：**只跟随，不指定**。不传 `--port`，端口由它自己决定，班底读 `gatewayPortOf()`。
   *
   * ⚠️ **只认 headless 那个入口**（`packages/standalone/cli.mjs`），不认 exe：桌面版是
   * Tauri 壳，起来会开它自己的窗口，那是"用户自己在用"，不是"班底在托管一个服务"。
   */
  tokenstation: {
    id: 'tokenstation',
    label: '词元驿站',
    note: '本机模型网关：免费池与账号渠道统一成一个 OpenAI 兼容入口，员工直接用它跑活。数据都在本机。',
    home: 'https://github.com/shepherd-chenxs/token-station',
    /**
     * 品牌图标（2026-11-30 用户："词元驿站是有自己的品牌图标的，换成品牌图标"）：
     * 它桌面版 Tauri 壳的 resources/icon.svg，拷进班底静态目录按 URL 引。
     * 界面只在有这个字段时画品牌图，没有就回退到「软件」那枚通用描边图标。
     */
    icon: '/icons/tokenstation.svg',
    /** 可托管（按开关起停）。字段含义见 externals-run.mjs 的文件头 */
    manage: {
      /**
       * 它的**默认端口** —— 只在"读不到它自己记的值"时兜底（还没起过、settings 被删）。
       * 这个数出自它 `cli.mjs` 的 usage（`--port <端口> 监听端口，默认 18063`），不是我们挑的。
       */
      defaultPort: 18063,
      /**
       * 班底**以前钉进它 settings 的那个数**（2026-11-30 → 2026-12-01 之间）。
       * 只用于一次性清理：见到了就删掉那条记录，让它回落到自己的默认值。
       * 不复用这个常量做任何"默认端口"的事 —— 它存在的唯一意义是被删掉。
       */
      legacyPinnedPort: 18900,

      /** 运行体 = 装好的目录（`installedDir`）里的这个入口 */
      entry: ['packages', 'standalone', 'cli.mjs'],
      /** 它的 engines 要求；低于这个版本的 node 起不来，界面要照实说，别让用户对着超时猜 */
      minNode: 22,
      /**
       * **只给数据目录，不给端口**（2026-12-01 用户："不要指定端口"）。
       *
       * `--data-dir` 必须给：落在 `externals/<id>-data`，与程序目录分开 —— 安装/导入是
       * 整目录替换，数据混在程序目录里会被一起换掉（2026-11-29 改）。
       *
       * `--port` 坚决不给：那等于"我们替它决定"，会盖掉用户自己配的端口（它比 savedPort
       * 和默认值都优先），还会被持久化 —— 事故经过见上面的文件头。
       */
      argv: (dataDir) => ['--data-dir', dataDir],
    },
    /**
     * 装：**绿色包**（2026-11-29）。
     *
     * 它没有"独立安装程序"那回事 —— 唯一的 exe 是带窗口的桌面版，正是班底不要的形态
     * （`manage` 要的是那个无界面服务）。所以这里不跑任何外部命令，也不弹任何安装界面：
     * 班底自己下载一个 zip、解压到 `installedDir` 那个固定位置，之后由 `manage` 那条拉起。
     * 装法实现在 `externals-install.mjs`。
     *
     * ⚠️ 包里**不带 node**：班底的安装包自己就带一份（v22.21.0，满足它的 `^22.19.0`）。
     * 「不许要求用户自装运行时」是 v1.0.0 定下的硬约束，这里只是照着用。
     */
    install: {
      dist: {
        /**
         * 地址。`BANDI_TOKENSTATION_URL` 可以整个换掉 —— 本地包、内网共享盘的绝对路径都行
         * （发 Release 之前、或者内网分发时不用改代码；见 externals-install 的本地文件分支）。
         */
        url: process.env.BANDI_TOKENSTATION_URL
          || 'https://github.com/shepherd-chenxs/token-station/releases/latest/download/token-station-standalone.zip',
        /** 直连 GitHub 卡住时的前缀镜像（与 magpie 同款）。只当前缀，文件名不变 */
        mirrors: ['https://gh-proxy.com/'],
        /**
         * 入口之外**还必须有的**文件（相对解压后的目录）。
         *
         * 这是**发布包契约**，不是猜它的内部结构：它的 `packages/standalone/service.mjs`
         * 会 import 仓库根 `src/core` 下那几个运行时文件（不是只靠自己的目录）——
         * 只打 `packages/standalone` 的包会"入口在、一跑就 MODULE_NOT_FOUND"。
         * 装完当场校验一次，比让用户对着日志猜好。
         */
        requires: ['src/core/runtime.js'],
      },
    },
  },

};

/** 一层层找"它装哪儿了"——不 spawn，纯看文件（心跳里每秒都可能跑，要便宜） */
/**
 * 「可托管」外部件的**运行体装在哪** —— 只有一个地方，由我们定。
 *
 * 2026-11-29 用户拍板：**不再去猜源码目录**（原来那张"隔壁仓库 / ~/token-station /
 * 环境变量"的候选表整个删掉）。装它的路只有两条 —— 从 GitHub 下载绿色包、或用户自己
 * 导入一个包 —— 两条都落到这里（`externals-install.mjs`），所以位置是**推导出来的**，
 * 不需要账本记、也不需要探测：
 *
 *     <数据目录>/externals/<id>/
 *
 * 为什么删掉源码探测（用户原话："我不需要源码探测那种机制"）：猜中的时候省一次点击，
 * 猜错的时候更糟 —— 机器上恰好有一份别的 checkout，班底就会去跑那一份，用户看到的
 * "装了/没装"与界面上那颗安装钮对不上。装就装，没装就没装。
 */
export const installedDir = (id) => path.join(dataDir, 'externals', id);

/**
 * 「可托管」外部件的**运行时数据**目录（账号池、通道、用量），与程序目录**分开**。
 *
 * 为什么必须分开（2026-11-29）：安装/导入是**整目录替换**（旧目录改名成 `.old-` 再换新的）。
 * 数据要是躺在程序目录里，用户换一个新版本的包 = 配好的账号和通道跟着一起没了；它还在跑
 * 的时候 `service.lock` 占着文件，替换更会直接失败。程序在 `externals/<id>`，数据在 `externals/<id>-data`。
 *
 * 实现放在这里（原在 `externals-run.mjs`）：`gatewayPortOf()` 也要读它（端口就记在这个目录的
 * settings 里），留在那边会成环。`externals-run.mjs` 原样 re-export，调用方不用改。
 */
export const dataDirOf = (id) => path.join(dataDir, 'externals', `${id}-data`);

/**
 * 「它现在监听哪个端口」—— **由它自己说，不由我们定**（2026-12-01 用户："不要指定端口"）。
 *
 * 词元驿站启动时会把**实际监听端口**写回数据目录的 `settings.json`：
 *
 *     service.mjs:  settings.update({ standalonePort: listener.port })
 *
 * 记的是 `listener.port`（真的在听的那个），不是请求值 —— 所以"冲突时自动挑一个可用端口"
 * 这件事它自己记账了，班底只需要**读**。这就是钉端口那个理由没能站住的地方。
 *
 * 优先级也一并跟着它走：`--port`（我们不再给）→ settings 里的 savedPort → 它的默认 18063。
 * 于是用户在词元驿站界面里改了端口、或者机器上端口冲突它自己换了号，班底下次探测就自动
 * 跟上，不需要重启、不需要配置。
 *
 * `fresh`：启动等待期间要**绕过 mtime 缓存** —— 它换端口是在我们眼皮底下发生的，同一毫秒
 * 内写完的文件按 mtime 判断可能读不出变化。
 */
const portCache = new Map();
export function gatewayPortOf(id, { fresh = false } = {}) {
  const e = EXTERNALS[id];
  if (!e) return null;
  // 固定端口的外部件照旧（目前表里没有，留着这条分支给以后的"只探测"型）
  if (!e.manage) return e.gatewayPort ?? null;

  const fallback = e.manage.defaultPort ?? null;
  const file = path.join(dataDirOf(id), 'settings.json');
  try {
    const st = fs.statSync(file);
    if (!fresh) {
      const hit = portCache.get(id);
      if (hit && hit.mtime === st.mtimeMs) return hit.port;
    }
    const p = Number(JSON.parse(fs.readFileSync(file, 'utf8'))?.standalonePort);
    const port = Number.isInteger(p) && p > 0 && p <= 65535 ? p : fallback;
    portCache.set(id, { mtime: st.mtimeMs, port });
    return port;
  } catch {
    portCache.delete(id);   // 还没起过 / settings 还没写出来
    return fallback;
  }
}

/**
 * 它的**管理令牌**（2026-12-11，词元驿站单点登录用）。
 *
 * 班底本来就在读同一个 `settings.json` 取端口（见 gatewayPortOf），所以这里不是新开一条
 * "解析配置"的口子，而是同一次读取多拿一个字段。约束写死：
 *   · **只读**，永远不写回（`dropPinnedPort` 是唯一会写的地方，且只在它没跑时）；
 *   · **不外传、不落日志**：只用于服务端向它换一个管理会话，返回值里只有会话 cookie；
 *   · 没有 `managementKey` 时退回 `forwardKey`（它的登录接口两个都认，后者不是特权会话）。
 */
export function managementKeyOf(id) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(dataDirOf(id), 'settings.json'), 'utf8'));
    for (const k of [j?.managementKey, j?.forwardKey]) {
      if (typeof k === 'string' && k.trim()) return k.trim();
    }
    return null;
  } catch {
    return null;   // 没装 / 没起过 / 文件坏了 —— 交给调用方退回手动登录
  }
}

/**
 * 一次性清理：把班底**钉进**它 settings 的那个端口删掉（2026-12-01）。
 *
 * 2026-11-30 → 2026-12-01 那一版用 `--port 18900` 拉起，词元驿站会把 18900 写回 settings。
 * 现在不传 `--port` 了，但它会优先用 settings 里的 savedPort —— 那份污染还在，光"不指定"
 * 是回不到 18063 的。所以见到**恰好是我们钉过的那个数**就删掉那条记录（用户自己配的
 * 其他端口一律不动）。删掉后它取默认 18063。
 *
 * ⚠️ 只能在**它没在跑**的时候做：运行中的那份 settings 由它自己持有，我们改完会被它 flush 回去。
 * 调用点（`externals-run.start`）已经保证"端口不通"才走到这儿。
 */
export function dropPinnedPort(id) {
  const e = EXTERNALS[id];
  const pinned = e?.manage?.legacyPinnedPort;
  if (!pinned) return false;
  const file = path.join(dataDirOf(id), 'settings.json');
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const j = JSON.parse(raw);
    if (Number(j?.standalonePort) !== pinned) return false;
    delete j.standalonePort;
    fs.writeFileSync(file, JSON.stringify(j, null, 2) + '\n');
    portCache.delete(id);
    return true;
  } catch {
    return false;   // 没装 / 没起过 / 文件坏了 —— 都不是错误，交给它自己用默认值
  }
}

/** 目录里有没有这个外部件的入口；有就返回入口绝对路径，否则 null */
export function entryIn(id, dir) {
  const e = EXTERNALS[id];
  if (!e?.manage || !dir) return null;
  const p = path.join(String(dir), ...e.manage.entry);
  try {
    return fs.existsSync(p) ? p : null;
  } catch {
    return null;
  }
}

/**
 * 在 PATH 上找 —— 用户态装的那种（Linux 上是 `~/.local/bin/magpie`）通常就这么能看见。
 * 2026-11-04 补：PATH 来源换成 `pathDirs()`（进程快照 ∪ 注册表此刻的系统/用户 PATH，
 * 见 path-env.mjs）—— bandi 先启动、magpie 后装，也能被看见。
 */
function onPath(name) {
  const exts = process.platform === 'win32' ? ['', '.exe', '.cmd', '.bat'] : [''];
  for (const d of pathDirs()) {
    for (const x of exts) {
      const p = path.join(d, name + x);
      try {
        if (fs.existsSync(p)) return p;
      } catch { /* 不可读就跳过 */ }
    }
  }
  return null;
}

/**
 * "`Program Files` 可能在别的盘" —— 这机器就是（magpie 在 `D:\Program Files\magpie`，
 * 而 `%ProgramFiles%` 指的是 C 盘）。从 PATH 里那些住在 `X:\AppData\` 下面的条目推盘符，
 * 跟 runtimes.mjs 里 appRoots() 同一个思路。
 */
function programFilesDirs(name) {
  const out = [];
  // 2026-11-04 补：同样换成 pathDirs() —— 盘符推导跟着注册表此刻的 PATH 走
  for (const d of pathDirs()) {
    const m = /^([A-Za-z]:)[\\/]AppData[\\/]/i.exec(String(d).trim());
    if (m) {
      out.push(path.join(m[1] + path.sep, 'Program Files', name));
      out.push(path.join(m[1] + path.sep, 'Program Files (x86)', name));
    }
  }
  return out;
}

function whereIs(id) {
  const direct = onPath(id);
  if (direct) return direct;
  for (const p of programFilesDirs(id)) {
    try {
      if (fs.existsSync(path.join(p, process.platform === 'win32' ? `${id}.exe` : id)) || fs.existsSync(p)) return p;
    } catch { /* 同上 */ }
  }
  /*
   * ⚠️ **配置目录不算"装过"**（2026-10-16 踩到）：它只是数据，而且卸载时我特意留着它
   * （供应商/密钥是用户的东西）。拿它当证据的后果正是最尴尬的那种：
   * 卸载之后照样报"装了" → 界面上那颗按钮从「装上并常驻」变成「重设常驻」→ **没法重装** ✗。
   * 所以这里不再看 `.config/magpie`；"装没装"改由**功能性判据**兜底（见 declared：网关/面板在应答）。
   */
  return null;
}

/** 端口通不通。超时卡在 300ms —— 端口被防火墙吞掉时别把心跳拖住 */
export function portOpen(port, timeoutMs = 300) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      try { sock.destroy(); } catch { /* 已经断了 */ }
      resolve(ok);
    };
    const sock = net.connect({ port, host: '127.0.0.1' });
    sock.setTimeout(timeoutMs);
    sock.once('connect', () => done(true));
    sock.once('timeout', () => done(false));
    sock.once('error', () => done(false));
  });
}

/**
 * 这台机器在局域网里的地址（挑一个最像局域网的 IPv4）。
 *
 * 为什么要报这个：面板的链接得指向**能连上的地址**。主机名（`sea-ThinkPad-P15-Gen-1`）
 * 在别人机器上不一定解析得出来，而 `192.168.x.x` 在同一个局域网里一定行。
 *
 * 导出是给**节点**用的：它要把 magpie 打印的那串链接里"局域网那条"挑出来
 * （magpie 会把 docker 的 172.x 也一起列出来 —— 那不是你要点的那个）。
 */
export function lanAddrs() {
  const out = [];
  try {
    for (const list of Object.values(os.networkInterfaces())) {
      for (const ni of list ?? []) {
        if (ni.family !== 'IPv4' || ni.internal) continue;
        out.push(ni.address);
      }
    }
  } catch { /* 拿不到就算了 */ }
  // 私有网段排前面（`192.168.` 更常见，排最前）
  const rank = (a) => (/^192\.168\./.test(a) ? 0 : /^10\./.test(a) ? 1 : /^172\.(1[6-9]|2\d|3[01])\./.test(a) ? 2 : 3);
  return out.sort((a, b) => rank(a) - rank(b));
}
/**
 * 可托管外部件的运行体目录：**只有一个可能**（`installedDir`），入口在就算装好了。
 *
 * 2026-11-29 用户砍掉了"源码目录"那套（探测候选 + 账本里手填的目录）—— 装它的路只剩
 * 下载/导入两条，落点固定，所以这里不再有"优先级"：要么那儿有一份能跑的，要么就没装。
 * 调用方拿到 null 时要照实说"还没装"，别报一个含糊的"启动失败"。
 */
export function resolveManageDir(id) {
  const e = EXTERNALS[id];
  if (!e?.manage) return null;
  const dir = installedDir(id);
  return entryIn(id, dir) ? dir : null;
}

/**
 * 可托管外部件的**版本号**：读装的那份（`installedDir`）里它自己的 `package.json`。
 * 词元驿站读 `packages/standalone/package.json` —— 它的 `service.mjs` 启动时打印的
 * "our-free-model-standalone 1.0.0" 就出自这个文件，两边永远同源同值。
 * （仓库根上那个 package.json **不在发布包里** —— 2026-11-30 实查 installedDir，
 * 根上只有 packages/src/vendor/LICENSE。）
 *
 * 心跳每次都会路过这里，但磁盘读不能每次都来 —— 按 mtime 缓存：文件没动过就抄上次的。
 * 读不到（没装 / 布局变了）返回 null，界面那格就不画，别硬编一个假版本。
 */
const verCache = new Map();
function managedVersion(id) {
  const e = EXTERNALS[id];
  if (!e?.manage) return null;
  const dir = installedDir(id);
  /* 发布包里的 `.bandi-release.json`（2026-12-01 补）：词元驿站的 release tag（v1.2.0）
     和包里 `packages/standalone/package.json` 的 version（还写着 1.0.0）不是一回事 ——
     只看后者的话，刚更新完也会永远显示「有新版」。装的时候把 tag 记在包里，优先读它。 */
  const marker = path.join(dir, '.bandi-release.json');
  const pkg = path.join(dir, ...e.manage.entry.slice(0, -1), 'package.json');
  try {
    const st = fs.statSync(fs.existsSync(marker) ? marker : pkg);
    const hit = verCache.get(id);
    if (hit && hit.mtime === st.mtimeMs) return hit.v;
    let v = null;
    try {
      v = String(JSON.parse(fs.readFileSync(marker, 'utf8')).tag ?? '').trim() || null;
    } catch { /* 没有标记文件就走包里那份 */ }
    if (!v) v = JSON.parse(fs.readFileSync(pkg, 'utf8')).version ?? null;
    verCache.set(id, { mtime: st.mtimeMs, v });
    return v;
  } catch {
    verCache.delete(id);
    return null;
  }
}

/**
 * 最新版本（2026-12-01 用户："词元驿站更新到了 v1.2.0，这里能点击按钮更新吗"）。
 *
 * 只做**提示**：卡片上要不要出「更新」按钮，看这里查回来的版本比装的那份新。
 * 查不到（GitHub 不通 / 限流 / 没发 Release）就是空 —— 不挡安装、不挡运行。
 *
 * 频率：结果缓存 10 分钟（`LATEST_TTL`），**不是定时轮询** —— 只有打开插件页、
 * 前端来问 `<GET /api/local/externals/updates>` 时才查一次。GitHub 匿名接口
 * 60 次/小时/IP，这个频率留足了余量。
 */
const LATEST_TTL = 10 * 60 * 1000;
const LATEST_FAIL_TTL = 60 * 1000;   // 没查到时短一点，切了镜像开关不用干等 10 分钟
const latestCache = new Map();   // id → { at, v }（v=null 表示查过但没查到）
const latestInflight = new Map();

function githubRepo(home) {
  const m = /github\.com\/([^/]+)\/([^/?#]+)/i.exec(String(home ?? ''));
  return m ? `${m[1]}/${m[2].replace(/\.git$/i, '')}` : null;
}

/** 镜像前缀 + 原 URL（跟下载同一个拼法：`https://gh-proxy.com/https://github.com/…`） */
function joinMirror(prefix, url) {
  return `${String(prefix).replace(/\/+$/, '')}/${url}`;
}

function mirrorPrefixes(e) {
  return (e.install?.dist?.mirrors ?? []).map((m) => String(m ?? '').trim()).filter(Boolean);
}

/** 问 GitHub API 要 tag。镜像也能转发这条（前端只是换个前缀）。 */
async function tagFromApi(url) {
  try {
    const res = await fetch(url, {
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'bandi' },
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return null;
    const j = await res.json();
    return String(j?.tag_name ?? '').trim().replace(/^v/i, '') || null;
  } catch {
    return null;
  }
}

/**
 * 兜底：`/releases/latest` 会 302 到 `/releases/tag/<tag>`（或下载地址里的 tag）。
 * API 被挡时多数镜像仍然转发这条跳转 —— 不用把整包下下来就知道最新版。
 */
async function tagFromRedirect(url) {
  try {
    const res = await fetch(url, {
      redirect: 'manual',
      headers: { 'user-agent': 'bandi' },
      signal: AbortSignal.timeout(3000),
    });
    const loc = res.headers.get('location') ?? '';
    const m = /\/releases\/(?:tag|download)\/([^/?#]+)/i.exec(loc)
      || /\/releases\/tag\/([^/?#]+)/i.exec(res.url ?? '');
    return m ? decodeURIComponent(m[1]).replace(/^v/i, '') || null : null;
  } catch {
    return null;
  }
}

/**
 * 查最新版本：**跟随「国内镜像」开关**（2026-12-01 用户："也改成可走镜像"）。
 *
 * order 由调用方给的 preferMirror 决定：
 *   开 → 镜像在前（API 与跳转两条都先试镜像），直连兜底；
 *   关 → 直连在前，镜像兜底（不再"镜像完全用不上"）。
 */
async function fetchLatestVersion(e, preferMirror) {
  const repo = githubRepo(e.home);
  if (!repo) return null;
  const api = `https://api.github.com/repos/${repo}/releases/latest`;
  const page = `https://github.com/${repo}/releases/latest`;
  const mirrors = mirrorPrefixes(e);
  const order = (direct) => (preferMirror
    ? [...mirrors.map((m) => joinMirror(m, direct)), direct]
    : [direct, ...mirrors.map((m) => joinMirror(m, direct))]);

  for (const u of order(api)) {
    const v = await tagFromApi(u);
    if (v) return v;
  }
  for (const u of order(page)) {
    const v = await tagFromRedirect(u);
    if (v) return v;
  }
  return null;
}

/**
 * 每个可托管外部件的最新版本（`{ id: '1.2.0' }`；查不到的 id 不出现在结果里）。
 *
 * 并发请求去重（同一个 id、同一种镜像偏好同时来两次只发一次），避免进页面时重复打 GitHub。
 *
 * `force`（2026-12-01 用户："做一个检查更新按钮，用来手动检查更新"）：绕过缓存**现在查**。
 * 自动加载（进页面那次）仍走缓存；手动检查是用户点名要"最新"，10 分钟内的旧结果对他没用。
 */
export async function latestVersions({ preferMirror = false, force = false } = {}) {
  const out = {};
  const jobs = Object.values(EXTERNALS)
    .filter((e) => e.manage && e.home)
    .map(async (e) => {
      const hit = force ? null : latestCache.get(e.id);
      if (hit) {
        const ttl = hit.v ? LATEST_TTL : LATEST_FAIL_TTL;
        if (Date.now() - hit.at < ttl) {
          if (hit.v) out[e.id] = hit.v;
          return;
        }
      }
      const key = `${e.id}:${preferMirror ? 'm' : 'd'}`;
      let job = latestInflight.get(key);
      if (!job) {
        job = fetchLatestVersion(e, preferMirror)
          .then((v) => {
            latestCache.set(e.id, { at: Date.now(), v });
            return v;
          })
          .finally(() => latestInflight.delete(key));
        latestInflight.set(key, job);
      }
      const v = await job;
      if (v) out[e.id] = v;
    });
  await Promise.all(jobs);
  return out;
}

/**
 * 这台机器上的外部件现状。**节点每次心跳都会报一份**（跟 runtimes 同一套机制），
 * 控制面自己那台也用它 —— 于是"网关没起"这种事在界面上是看得见的，
 * 而不是等 agent 报 502 才知道。
 */
export async function declared(managedStates = null) {
  const out = [];
  const lan = lanAddrs();
  /*
   * 可托管外部件：网关状态**复用 states() 那次探测**（调用方把 managed 传进来）。
   * 同一个响应里两处各探一次的话，启动/关闭窗口期内会出现"卡片运行中、详情网关没起"——
   * 2026-11-30 用户截图实测到了。没传（心跳/节点）就还是自己探。
   */
  const runningById = new Map(
    (Array.isArray(managedStates) ? managedStates : []).map((m) => [m.id, m.running]),
  );
  /*
   * 面板分**两种形态**（2026-11-04 用户纠正）：Windows 上 magpie 是桌面软件，
   * 面板 = 它自己的窗口（不是网页）—— 探 3430 没有意义，网页链接也不该给；
   * POSIX 上才是 `magpie web` 那个网页（端口 3430）。`panelKind` 把这件事
   * 明明白白报给界面：'app' = 桌面窗口（用 open 那一步拉起来），'web' = 网页（给链接）。
   */
  const win = process.platform === 'win32';
  for (const e of Object.values(EXTERNALS)) {
    const where = whereIs(e.id);
    // 网关在不在：装了但网关没起，是最坑的状态（agent 指向它 → 全线 502）
    // 端口按它自己的记录来（`gatewayPortOf`），不按我们钉过的常量
    const gwPort = gatewayPortOf(e.id);
    const gateway = runningById.has(e.id)
      ? runningById.get(e.id)
      : gwPort ? await portOpen(gwPort) : null;
    const panel = !win && e.panelPort ? await portOpen(e.panelPort) : null;
    /*
     * 「装没装」用**功能性判据**：命令在 **或** 网关/面板在应答。
     * 只看文件位置会骗人（用户态装的落点五花八门、卸载也可能留下配置目录 —— 见 whereIs 的注释），
     * 而"端口在应答"这件事骗不了人：能应答就说明它确实装着并在跑。
     */
    const installed = !!where || gateway === true || panel === true;
    /*
     * 可托管的那种**没有 exe**（词元驿站跑的是目录里的 `packages/standalone/cli.mjs`），
     * 上面三条判据全落空 → 不跑的时候会被当成"没装"，界面上给一颗装不了的安装钮。
     * 所以补一条：**装的那份（`installedDir`）里有它的入口**就算装过。
     */
    const manageDir = e.manage ? (resolveManageDir(e.id) ?? '') : '';
    out.push({
      id: e.id,
      label: e.label,
      /** 品牌图标 URL（2026-11-30）；没有这个字段时界面回退到通用图标 */
      icon: e.icon ?? null,
      installed: installed || !!manageDir,
      where: where ?? manageDir,
      /** 版本号（2026-11-30 用户："在这里显示词元驿站的版本"）：读装的那份的 package.json。只有可托管的读得到 */
      version: e.manage && manageDir ? managedVersion(e.id) : null,
      gateway,
      gatewayPort: gwPort,
      /** 能不能被班底按开关起停（现在只有词元驿站）。界面的开关只画在这个为真的卡上 */
      manageable: !!e.manage,
      panelKind: win ? 'app' : 'web',
      panel,
      panelPort: win ? null : (e.panelPort ?? null),
      panelUrl: !win && e.panelPort && lan.length ? `http://${lan[0]}:${e.panelPort}` : null,
    });
  }
  return out;
}

/**
 * 面板链接要**带访问密钥** —— magpie 的页面不带就是 401（2026-10-16 实测：
 * 直接开 `http://192.168.5.19:3430` 得到"未经授权"）。密钥不由我们编，问它自己要
 * （`magpie daemon web` 会打印带密钥的链接），并**缓存 10 分钟**：密钥跨重启不变，
 * 没必要每次心跳都 spawn 一个进程。
 *
 * 2026-11-04 从当时的节点客户端搬到这里（该文件已随多机子系统于 2026-11-09 删除）：
 * **本机**那条路（routes/local.mjs 的软件商店）也要用它 —— 不然本机界面上给的是
 * declared() 里"按局域网地址猜的"那条，点开一片 401。
 */
const panelCache = new Map();
export async function panelUrlFor(id, port) {
  const hit = panelCache.get(id);
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.url;
  const want = lanAddrs();
  /*
   * ⚠️ 用 `whereIs(id)` 拿**真实路径**，别只写命令名（2026-11-04 thinkpad 实测）：
   * systemd 起的服务里 PATH 没有 `~/.local/bin`，`spawn('magpie')` 直接 ENOENT → 链接恒为 null，
   * 而探测那边走的是 whereIs（能找到），于是"面板起着却没链接"。同一个坑 2026-10-16 在探测侧踩过。
   */
  const bin = whereIs(id) ?? id;
  /*
   * ⚠️ Linux 上还得补 `XDG_RUNTIME_DIR`（2026-11-04 thinkpad 实测）：`magpie daemon web`
   * 内部走 `systemctl --user` 问会话总线，而 **systemd 起的服务**环境里没有这个变量 ——
   * 报 "can't reach your session's service manager"，于是链接恒为 null（面板明明起着）。
   * 值就是 `/run/user/<uid>`，存在才补（不存在说明这台机器压根没有用户会话，补了也没用）。
   */
  const env = { ...process.env, PATH: pathDirs().join(path.delimiter) };
  if (process.platform === 'linux' && !env.XDG_RUNTIME_DIR && typeof process.getuid === 'function') {
    const rt = `/run/user/${process.getuid()}`;
    try {
      if (fs.existsSync(rt)) env.XDG_RUNTIME_DIR = rt;
    } catch { /* 看不见就算了 */ }
  }
  const url = await new Promise((resolve) => {
    let out = '';
    let child;
    try {
      child = spawn(bin, ['daemon', 'web'], {
        env,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch {
      return resolve(null);
    }
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* 已经退了 */ }
      resolve(null);
    }, 4000);
    const onData = (c) => { out += String(c); };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
    child.on('error', () => { clearTimeout(timer); resolve(null); });
    child.on('close', () => {
      clearTimeout(timer);
      // 它会把每个网卡都列一遍（docker 的 172.x 也在里头）—— 挑"我自己那张局域网卡"那条
      const urls = [...out.matchAll(/https?:\/\/[^\s"']*\/\?k=[A-Za-z0-9._-]+/g)].map((m) => m[0]);
      const mine = urls.find((u) => want.some((ip) => u.includes(`//${ip}:${port}`)));
      resolve(mine ?? urls.find((u) => u.includes(`:${port}/`)) ?? null);
    });
  });
  panelCache.set(id, { url, at: Date.now() });
  return url;
}

/**
 * 给现状补上带密钥的面板链接（**只在面板真的起着时**才去问 —— 没起就不用 spawn 一个进程）。
 * 节点心跳与本机软件商店共用这一条，免得两处各写一份、其中一处忘了带密钥。
 */
export async function withPanelUrls(list) {
  for (const e of list) {
    if (!e.panel || !e.panelPort) continue;
    const keyed = await panelUrlFor(e.id, e.panelPort);
    if (keyed) e.panelUrl = keyed; // 用带密钥的那条，盖掉"按局域网地址猜的"那条
  }
  return list;
}

/**
 * 界面上要的说明（含"**那台机器**能不能一键装"）。
 *
 * ⚠️ 平台要按**目标机器**算，不能按控制面自己 —— 2026-10-16 差点漏掉：
 * 控制面在云端（Linux）时，给一台 Windows 节点也会给出 `curl | sh` ✗。
 * 所以 `platform` 由调用方传那台机器的（节点自报的 `platform`）。
 */
export function publicExternals(platform = process.platform) {
  const plat = String(platform);
  const win = /win/i.test(plat);
  return Object.values(EXTERNALS).map((e) => {
    // win32 规格可能是**按架构算的函数**（挑下载口用）—— 界面说明也按同一个算法出
    const raw = e.install?.[win ? 'win32' : 'posix'];
    const spec = typeof raw === 'function' ? raw(plat) : raw;
    return {
      id: e.id,
      label: e.label,
      /** 品牌图标 URL（2026-11-30）；没有这个字段时界面回退到通用图标 */
      icon: e.icon ?? null,
      note: e.note,
      home: e.home,
      gatewayPort: gatewayPortOf(e.id),
      // 面板形态跟着**那台机器**走（同 platform 的口径）：Windows = 桌面窗口，POSIX = 网页
      panelKind: win ? 'app' : 'web',
      panelPort: win ? null : (e.panelPort ?? null),
      installCmd: e.install?.dist
        ? `下载绿色包并解压到数据目录（${e.install.dist.url}）`
        : (spec?.cmd ?? null),
      /**
       * 装法是哪种 —— 界面拿它决定**说什么话**（2026-11-29）：
       *   `dist`    = 班底自己下载解压，没有窗口（词元驿站）→ 别跟用户说"按它的界面点完"；
       *   `program` = 跑它自己的安装程序（magpie）→ 安装界面是它的，用户自己点。
       * `null` = 这台机器上装不了。
       */
      installKind: e.install?.dist ? 'dist' : spec ? 'program' : null,
      serveCmd: e.serve?.[win ? 'win32' : 'posix']?.cmd ?? null,
      /** 可托管？给前端画那颗「启用」开关用；`entry` 只是给人看的一句话，别拿去拼路径 */
      manage: e.manage
        ? {
          gatewayPort: gatewayPortOf(e.id),
          minNode: e.manage.minNode ?? null,
          entry: e.manage.entry.join('/'),

        }
        : null,
      // 一键装不了时的兜底：官方固定下载口（浏览器点开就能拿到安装包）
      downloadUrl: e.download?.[plat.toLowerCase()] ?? null,
      /**
       * 走镜像时按顺序试的那些前缀（**普通用户不需要知道**，界面只给一个勾选框）。
       * Windows 上给不出来（走的是官方下载口，没有镜像一说），所以给空数组。
       */
      mirrors: win || !e.mirrors?.length ? [] : e.mirrors.filter((m) => mirrorOk(m)),
    };
  });
}

/**
 * 镜像前缀能不能用。**这是安全边界，不是格式洁癖**：
 * 这个值会被拼进 `sh -c '… --mirror "<前缀>"'`，所以只要它带了引号、反引号、`$`、`;`、`|`、`&`、
 * 括号、通配符、空白、换行 —— 那就是一条注入通道。
 *
 * ⚠️ 第一版我照"URL 里合法的字符"写，于是把 `;` `&` `(` `)` `*` `!` 也放进来了 ——
 * **用例当场抓出来**（`https://a.com/;id` 被放行）。这里要的是**白名单**：
 * 只留 URL 常用**且**在 shell 里绝无含义的那些。
 * （模板里那个双引号也保留着 —— 但"靠引号兜住"不该是唯一的一道。）
 */
export function mirrorOk(prefix) {
  const s = String(prefix ?? '').trim();
  if (!s) return false;
  if (s.length > 200) return false;
  return /^[A-Za-z0-9._~:/?#@=%,+-]+$/.test(s);
}

/**
 * 某一步要跑什么。`step` 是 `install`（装上）或 `serve`（装成常驻服务）。
 *
 * 返回 null = 这一步在**这个平台**上没法一键做 —— 调用方要如实说清楚，别装作能装。
 * 规格允许是**函数**（win32 那条要按 CPU 架构挑下载口），函数收 platform 字符串。
 *
 * `opts.mirror`（只有 POSIX 的 install 用得上）：走 GitHub 镜像装。**先过 mirrorOk()**，
 * 不过就当没有。Windows 那条走官方下载口，没有镜像一说 —— 给了也拒。
 *
 * ⚠️ 控制面**校验**时也要传那台节点的平台（`node.platform`）：不然 Linux 控制面会放行一个
 * posix 任务给 Windows 节点，节点那边再拒一次 —— 白绕一圈。
 */
export function commandFor(step, id, platform = process.platform, opts = {}) {
  const e = EXTERNALS[id];
  if (!e) return null;
  /*
   * 绿色包（`dist`）：**没有可以跑的外部命令** —— 装的动作是班底自己下载解压
   * （见 externals-install.mjs）。所以这里给的是"要什么"，不是"跑什么"。
   * 跨平台同一份纯 JS 包，因此不走下面 win32/posix 那条分支。
   */
  if (e[step]?.dist) {
    const m = String(opts.mirror ?? '').trim();
    const base = e[step].dist;
    const dist = m && mirrorOk(m) ? { ...base, mirrors: [m, ...(base.mirrors ?? [])] } : base;
    return { dist, cmd: `下载绿色包并解压（${dist.url}）` };
  }
  const win = /win/i.test(String(platform));
  const raw = e[step]?.[win ? 'win32' : 'posix'];
  const spec = typeof raw === 'function' ? raw(platform) : raw;
  if (!spec?.bin || !Array.isArray(spec.args)) return null;
  const mirror = String(opts.mirror ?? '').trim();
  if (mirror) {
    if (win || step !== 'install' || !e.install?.withMirror || !mirrorOk(mirror)) return null;
    const m = e.install.withMirror(mirror);
    return { bin: m.bin, args: m.args, cmd: m.cmd };
  }
  return { bin: spec.bin, args: spec.args, cmd: spec.cmd, raw: !!spec.raw };
}
