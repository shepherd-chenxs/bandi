#!/usr/bin/env node
/**
 * 班底 · 宝螺连接器启动器（MCP stdio，零依赖）
 *
 * 检测方式**只有一种**（2026-12-12 用户拍板）：读 Windows「卸载」注册表里的
 * `DisplayIcon`。宝螺的安装器（electron-builder）必写这一项，值形如
 * `C:\...\Baoluo.exe,0`；用户选了自定义目录，写的也是真实落点。
 *
 * 为什么砍掉其余路子：上一版并列了 BAOLUO_MCP_BRIDGE / BAOLUO_MCP_ELECTRON /
 * BAOLUO_DIR / 常见安装目录 四五条路 —— 命中哪条没人说得清，出问题只能靠猜。
 * 现在只留最靠谱的一条：查注册表，定位问题看这一处就够。
 *
 * 判定 = 卸载项给出 `Baoluo.exe` 的目录 + 这两个文件都在：
 *   <安装目录>\Baoluo.exe
 *   <安装目录>\resources\app.asar.unpacked\dist\headless\bridge.cjs
 * （文件存在性不是"第二种检测方式"，是同一个结论的完整性校验：注册表还在但文件被
 *   删了，同样算没装好，照实报出来。）
 *
 * `--check`：只做查找、不启动（找到打印 exe 路径 exit 0，找不到写原因 exit 1）。
 * 班底发活前会先跑它 —— 没装宝螺的那一轮就不接线、也不注入"你有宝螺"。
 *
 * 桥自己会按需拉起无窗口服务（见宝螺 docs/headless-mcp.md）；拉起服务后桥还要以
 * 完整 Electron 跑 bundle，所以这里必须用 `ELECTRON_RUN_AS_NODE=1` 把宝螺的 exe 当
 * node 用（桥会在起服务前把这个变量摘掉）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';

const isFile = (p) => {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
};

/* 打包布局：<安装>/Baoluo.exe + <安装>/resources/app.asar.unpacked/dist/headless/bridge.cjs */
const pkgExe = (dir) => path.join(dir, 'Baoluo.exe');
const pkgBridge = (dir) => path.join(dir, 'resources', 'app.asar.unpacked', 'dist', 'headless', 'bridge.cjs');

/* 三个卸载项根：宝螺默认 currentUser 装法（HKCU），以及 all-users 装法的 64/32 位视图 */
const UNINSTALL_ROOTS = [
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'HKLM\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
];

/** 跑一次 reg query，按 GBK 解出文本行；失败（键不存在/无权限/被拦）就当没有 */
function regLines(root, name) {
  let out;
  try {
    out = execFileSync('reg', ['query', root, '/s', '/v', name], {
      encoding: 'buffer',
      windowsHide: true,
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return [];
  }
  try {
    return new TextDecoder('gbk').decode(out).split(/\r?\n/);
  } catch {
    return out.toString('utf8').split(/\r?\n/); // 极老的 Node 没有 gbk 解码器
  }
}

/**
 * 唯一入口：从卸载项的 `DisplayIcon` 解出 Baoluo.exe 的绝对路径。
 *
 * 只看**值名**和 exe 文件名（都是 ASCII），不匹配 DisplayName（"宝螺 1.4.5" 是中文 +
 * 版本号，reg.exe 的输出编码随控制台代码页走，匹配中文等于自找麻烦）。
 * DisplayIcon 形如 `C:\...\Baoluo.exe,0`，末尾图标序号要剥掉。
 */
function exeFromRegistry() {
  if (process.platform !== 'win32') return null;
  const re = /^\s*DisplayIcon\s+REG_(?:EXPAND_)?SZ\s+(.+?)\s*$/;
  for (const root of UNINSTALL_ROOTS) {
    for (const line of regLines(root, 'DisplayIcon')) {
      const m = re.exec(line);
      if (!m) continue;
      const raw = m[1]
        .replace(/,\s*-?\d+$/, '') // 图标序号：`...\Baoluo.exe,0`
        .trim()
        .replace(/^"|"$/g, '') // 有的安装器把整条值加了引号
        .trim();
      if (!raw || path.basename(raw).toLowerCase() !== 'baoluo.exe') continue;
      if (isFile(raw)) return raw;
    }
  }
  return null;
}

const exe = exeFromRegistry();
if (!exe) {
  process.stderr.write(
    '没找到宝螺（Baoluo）—— 本机没有它的安装登记（Windows「应用和功能」里也没有）。先装宝螺桌面版，装完即可用。\n',
  );
  process.exit(1);
}
const bridge = pkgBridge(path.dirname(exe));
if (!isFile(bridge)) {
  process.stderr.write(`找到了宝螺 ${exe}，但缺无界面桥：${bridge}\n这个安装不完整，重装一次宝螺即可。\n`);
  process.exit(1);
}
if (process.argv.includes('--check')) {
  process.stdout.write(`${exe}\n`);
  process.exit(0);
}

const child = spawn(exe, [bridge], {
  stdio: 'inherit',
  windowsHide: true,
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
});
child.on('error', (err) => {
  process.stderr.write(`宝螺的桥起不来：${err?.message ?? err}\n`);
  process.exit(1);
});
child.on('exit', (code, signal) => {
  process.exit(code ?? (signal ? 1 : 0));
});
