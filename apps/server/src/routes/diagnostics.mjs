/* routes/diagnostics.mjs —— 诊断信息与「打开日志目录」（2026-12-02 P2）。
 *
 * 起因（用户："关于页加『打开日志目录』『复制诊断信息』"）：报障时最常要的三样东西
 * —— 我在哪一版、这台机器什么环境、日志在哪 —— 全都得靠记忆或命令行回答。
 * 界面里没有入口，用户就只能截图描述，来回好几轮。
 *
 * 两条口子，都很窄：
 *   ① `GET /api/diagnostics`  → 一份只读快照 + 一段**拼好的可粘贴文本**；
 *   ② `POST /api/diagnostics/open` → 在文件管理器里打开**数据目录**（日志与库都在里面）。
 *
 * **不碰凭据**：token、会话票、config.json 里的密钥一律不进快照 —— 这段文本是要被
 * 复制进聊天窗口发给别人的，里面出现能登录的东西就是把钥匙递出去。
 *
 * 错误码：E2070（诊断口相关）/ E2071（不在本机，开不了窗口）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fail, sendJson } from '../http.mjs';
import { dataDir, dbPath, host, port } from '../config.mjs';
import * as localMode from '../local-mode.mjs';
import { localBind } from './workspace.mjs';

/** 数据目录里的日志（桌面壳写的 shell.log / server.log，CLI 形态可能一个都没有） */
function logFiles() {
  try {
    return fs.readdirSync(dataDir)
      .filter((f) => f.endsWith('.log'))
      .map((f) => {
        const s = fs.statSync(path.join(dataDir, f));
        return { name: f, size: s.size, mtime: s.mtimeMs };
      })
      .sort((a, b) => b.mtime - a.mtime);
  } catch {
    return []; // 目录读不了 = 还没写过日志，不是错误
  }
}

const pad2 = (n) => String(n).padStart(2, '0');
const stamp = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
};
const kb = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** 运行时长说人话（三天两头重启的机器一眼能看出"刚起过"） */
function uptimeText(sec) {
  if (sec < 60) return `${sec} 秒`;
  if (sec < 3600) return `${Math.floor(sec / 60)} 分钟`;
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return h < 48 ? `${h} 小时 ${m} 分` : `${Math.floor(h / 24)} 天 ${h % 24} 小时`;
}

/** 快照 + 可粘贴文本（两份出自同一次读，用户复制的就是屏幕上那份的环境） */
function snapshot() {
  const version = localMode.platformVersion();
  const logs = logFiles();
  const info = {
    version,
    instanceId: localMode.instanceId(),
    hostname: os.hostname() || '未命名机器',
    /*
     * 与 /api/hello 的 `os` 同一口径（`os.type()` 是人话，`Windows_NT` 换成 `Windows`）：
     * 两处说法不一致的话，用户报障时说"我是 Windows"，诊断文本里写着 Windows_NT，
     * 对不上就会多一轮确认。
     */
    os: `${os.type()} ${os.release()} ${os.arch()}`.replace(/^Windows_NT/, 'Windows'),
    platform: process.platform,
    arch: process.arch,
    node: process.version,
    httpPort: port,
    listenHost: host,
    dataDir,
    dbPath,
    uptimeSec: Math.round(process.uptime()),
    logs,
  };
  const text = [
    `班底 ${version ? `v${version}` : '（版本未知）'} · 诊断信息`,
    `生成时间：${stamp(Date.now())}`,
    `实例：${info.instanceId ?? '—'}`,
    `系统：${info.os}（${info.platform} ${info.arch}）`,
    `Node：${info.node}`,
    `服务：http://${info.hostname}:${info.httpPort}（监听 ${info.listenHost}）`,
    `数据目录：${info.dataDir}`,
    `库文件：${info.dbPath}`,
    `运行时长：${uptimeText(info.uptimeSec)}`,
    info.logs.length
      ? `日志：\n${info.logs.map((l) => `  · ${l.name}  ${kb(l.size)}  ${stamp(l.mtime)}`).join('\n')}`
      : '日志：这个目录里还没有 .log（命令行形态只往终端写）',
  ].join('\n');
  return { ...info, text };
}

export async function handleDiagnostics(req, res, url) {
  const method = req.method;

  if (method === 'GET' && url.pathname === '/api/diagnostics') {
    return sendJson(res, 200, snapshot()), true;
  }

  /*
   * 打开日志目录：只在服务**真的绑在这台机器上**时才有意义（与 /api/open 同一条判据）。
   * 服务长在局域网地址上时，点按钮的人坐在另一台电脑前 —— 替他开资源管理器是空动作，
   * 说清楚"去那台机器上开"比转圈强。
   */
  if (method === 'POST' && url.pathname === '/api/diagnostics/open') {
    if (!localBind(host)) {
      return fail(res, 403, 'E2071', '班底服务绑在局域网地址上，不在这台机器 —— 请到跑班底的那台电脑上打开数据目录。'), true;
    }
    try {
      fs.accessSync(dataDir);
    } catch {
      return fail(res, 404, 'E2070', `数据目录不存在：${dataDir}`), true;
    }
    const cmd = process.platform === 'win32' ? 'explorer' : process.platform === 'darwin' ? 'open' : 'xdg-open';
    /*
     * detached + unref：explorer 会把窗口交给自己再退出（Windows 上退出码常是 1），
     * 没人等它，也不该等 —— 这一个 spawn 只是"替我点一下文件夹"。
     */
    spawn(cmd, [dataDir], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    return sendJson(res, 200, { opened: true, dir: dataDir }), true;
  }

  return false;
}
