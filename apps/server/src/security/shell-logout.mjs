/* security/shell-logout.mjs —— 「这台机器上的人按过退出登录」这笔记忆（2026-11-29）。
 *
 * 为什么需要它：桌面壳**启动时根本不走登录页** —— 它读数据目录里的 `local_secret`，
 * 把窗口开在 `/shell/enter?secret=…`，服务端核过「本机直连 + 文件秘密」就发一张
 * 180 天的本机会话（`auth.mjs` 的 SHELL_ENTER_PATH）。于是「退出登录」只删掉**当前
 * 那一张**票，关窗再开又自动进门 —— 用户看到的当然就是「退出了还能直接进去」。
 * 这不是缓存脏了，是"本机凭据"这条路从来没被退出动作碰过。
 *
 * 口径三条：
 *   · 只有**本机直连**的退出才落标记。手机、局域网里别的浏览器退出登录，不该把
 *     主机这个人踢回登录页（它们不是"这台机器上的人"）；
 *   · **本机直连的一次成功登录就清掉它**（账号密码 / 中枢票 / 本机钥匙 / 进门）——
 *     标记的语义是"这台机器的最后一次动作是退出"，不是"封禁"。手机上登录不清：
 *     那不是"这台机器上有人登录"，清了会让桌面下次启动又悄悄自己进去；
 *   · 壳（`apps/desktop/shell.mjs` 的 `windowUrl()`）与服务端（`handleShellEnter`）
 *     **两边都认这个文件**：壳据此不拼 `/shell/enter`，服务端据此直接拒。壳换了、
 *     或有人手动拼地址，都不会绕过。
 *
 * 内容是一行 ISO 时间戳，只为排查时看得出"什么时候退的"；语义上只看在不在。
 */
import fs from 'node:fs';
import path from 'node:path';
import { dataDir } from '../config.mjs';

/** 文件名（壳那边硬编码同一个名字：它读不到这个模块，两边改一处就得改两处） */
export const FILE_NAME = 'shell_logout';

const fileOf = (dir) => path.join(dir || dataDir, FILE_NAME);

/** 有没有这条记忆 */
export function marked(dir) {
  try {
    return fs.existsSync(fileOf(dir));
  } catch {
    return false;
  }
}

/**
 * 记上。写不下去（只读盘 / 权限）**不抛**：宁可这一次"退出得不彻底"，
 * 也不能让退出动作本身失败 —— 服务端那张票已经删了，不该给用户一个错误提示。
 */
export function mark(dir) {
  const file = fileOf(dir);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${new Date().toISOString()}\n`, { encoding: 'utf8', mode: 0o600 });
    return true;
  } catch (e) {
    console.warn(`[安全] 记退出标记失败（下次开壳可能仍自动进门）：${e?.message ?? e}`);
    return false;
  }
}

/** 有人真的登录了一次 → 作废（下次开壳恢复自动进门） */
export function clear(dir) {
  try {
    fs.rmSync(fileOf(dir), { force: true });
  } catch {
    /* 删不掉无所谓：下一次登录成功还会再删一遍，而它只影响"下次开壳要不要自动进门" */
  }
}
