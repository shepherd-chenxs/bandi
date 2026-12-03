#!/usr/bin/env node
/**
 * 班底 · 宝螺连接器启动器（MCP stdio，零依赖）
 *
 * 为什么要有这一层：宝螺是**独立安装**的桌面软件，装在哪由它自己的安装器决定
 * （默认 `%LOCALAPPDATA%\Programs\宝螺`，用户也可以改）。「可添加」里的连接器是一条
 * 随班底分发的登记，不能把某台机器的绝对路径写进去 —— 这一层只做一件事：
 * 在本机找到宝螺的 headless 桥，然后把 stdio 原样转给它。
 *
 * 找的顺序（先显式、后系统、再约定）：
 *   BAOLUO_MCP_BRIDGE   直接指 bridge.cjs（非常规安装/救急）
 *   BAOLUO_MCP_ELECTRON 指 Baoluo.exe，桥路径由它推出来
 *   BAOLUO_DIR          指宝螺源码/解包目录（开发机，**显式指定才用**）
 *   **注册表显示图标**（2026-12-03 加）：安装器会把安装位置写进系统卸载项（DisplayIcon
 *                       指向 `<安装目录>\Baoluo.exe`），用户选了自定义目录写的也是
 *                       真实落点 —— 所以「装在 D 盘某个怪目录」不再需要用户配任何东西
 *   常见安装目录         `%LOCALAPPDATA%\Programs\{宝螺,Baoluo}`、Program Files 下同名目录
 *
 * 只认**安装版**（2026-12-01 用户拍板）：不再自动去找"和班底并排的 baoluo 源码检出"，
 * 免得把开发中的半成品当成正式安装；开发时想用源码版就显式设 BAOLUO_DIR。
 *
 * 桥自己会按需拉起无窗口服务（见宝螺 `docs/headless-mcp.md`），这里不重复那套逻辑；
 * 拉起服务后桥还要以 **完整 Electron** 跑 bundle，所以这里必须用 `ELECTRON_RUN_AS_NODE=1`
 * 把宝螺的 exe 当 node 用（桥会在起服务前把这个变量摘掉）。
 *
 * 找不到就照实报一句人话 —— 别让 MCP 客户端对着 20 秒超时猜。
 *
 * `--check`：只做查找、不启动（找到打印路径 exit 0，找不到写原因 exit 1）。
 * 班底发活前会先跑它 —— 没装宝螺的那一轮就不接线、也不注入"你有宝螺"。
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
/* 开发布局：<仓库>/node_modules/electron/dist/electron.exe + <仓库>/dist/headless/bridge.cjs */
const devExe = (dir) => path.join(dir, 'node_modules', 'electron', 'dist', 'electron.exe');
const devBridge = (dir) => path.join(dir, 'dist', 'headless', 'bridge.cjs');

/**
 * 从 Windows「卸载」注册表里捞宝螺的安装目录（其他平台返回空）。
 *
 * 为什么读这里：宝螺是**独立安装**的桌面软件，装在哪由它自己的安装器决定，而安装器
 * 会把落点写进系统 —— 这是唯一既能覆盖「装在任意位置」、又不用要求用户配任何东西的线索。
 *
 * 只认两个**固定英文值名**，不按 DisplayName 匹配（那是「宝螺 1.4.1」，中文 + 版本号，
 * 而 reg.exe 的输出编码随控制台代码页走，中文 Windows 是 GBK，匹配中文等于自找编码麻烦）：
 *   DisplayIcon      electron-builder 系列必写，形如 `C:\...\Baoluo.exe,0`（,0 是图标序号）
 *   InstallLocation  有的安装器写、有的不写 —— **宝螺 1.4.1 实测这一项是空的**，
 *                    所以它只能当补充，不能当主力
 *
 * 三个根都扫：HKCU（宝螺默认 currentUser 装法）、HKLM 的 64 位与 32 位视图。
 * 解出来的路径**一律还要过文件存在性验证**（见 pairs()）：编码猜错、值解出乱码、
 * 空值，都会因为 `Baoluo.exe` 不存在而落选，不会误认成装好了。
 */
function registryDirs() {
  if (process.platform !== 'win32') return [];
  const roots = [
    'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKLM\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  ];
  const dirs = [];
  for (const root of roots) {
    for (const name of ['DisplayIcon', 'InstallLocation']) {
      const re = new RegExp(`^\\s*${name}\\s+REG_(?:EXPAND_)?SZ\\s+(.+?)\\s*$`);
      for (const line of regLines(root, name)) {
        const m = re.exec(line);
        if (!m) continue;
        const raw = m[1]
          .trim()
          .replace(/^"|"$/g, '') // 有的安装器把整条值加了引号
          .replace(/,\s*-?\d+$/, ''); // DisplayIcon 的图标序号：`...\Baoluo.exe,0`
        if (!raw) continue; // InstallLocation 可能是空字符串
        const dir = /\.exe$/i.test(raw) ? path.dirname(raw) : raw;
        if (dir && !dirs.includes(dir)) dirs.push(dir);
      }
    }
  }
  return dirs;
}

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

/** 安装器默认落点；排在注册表后面，兜「注册表被清理过」的情况 */
function installedDirs() {
  const bases = [
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs'),
    process.env.ProgramFiles,
    process.env['ProgramFiles(x86)'],
  ].filter(Boolean);
  return [
    ...registryDirs(),
    ...bases.flatMap((base) => ['宝螺', 'Baoluo'].map((n) => path.join(base, n))),
  ];
}

/** 候选 { exe, bridge }，按可信度排序；调用方取第一对两个文件都在的 */
function pairs() {
  const out = [];
  const add = (exe, bridge) => out.push({ exe, bridge });
  const env = process.env;

  if (env.BAOLUO_MCP_ELECTRON) {
    const exe = env.BAOLUO_MCP_ELECTRON;
    add(exe, pkgBridge(path.dirname(exe)));
    add(exe, devBridge(path.resolve(path.dirname(exe), '..', '..', '..')));
  }
  if (env.BAOLUO_MCP_BRIDGE) {
    const bridge = env.BAOLUO_MCP_BRIDGE;
    // .../dist/headless/bridge.cjs → 往上四层就是安装目录
    add(path.resolve(path.dirname(bridge), '..', '..', '..', '..', 'Baoluo.exe'), bridge);
    add(devExe(path.resolve(path.dirname(bridge), '..', '..')), bridge);
  }
  if (env.BAOLUO_DIR) {
    add(devExe(env.BAOLUO_DIR), devBridge(env.BAOLUO_DIR));
    add(pkgExe(env.BAOLUO_DIR), pkgBridge(env.BAOLUO_DIR));
  }
  for (const dir of installedDirs()) add(pkgExe(dir), pkgBridge(dir));
  return out;
}

const found = pairs().find(({ exe, bridge }) => isFile(exe) && isFile(bridge));
if (!found) {
  process.stderr.write(
    '没找到宝螺（Baoluo）—— 先装宝螺桌面版；装在默认或自定义目录都会自动找到。\n' +
      '只有免安装的绿色版才需要给这条连接器加环境变量 BAOLUO_MCP_ELECTRON，指到 Baoluo.exe。\n',
  );
  process.exit(1);
}
if (process.argv.includes('--check')) {
  process.stdout.write(`${found.exe}\n`);
  process.exit(0);
}

const child = spawn(found.exe, [found.bridge], {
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
