/**
 * 外部件开关账本：`data/externals.json`
 * `{ "<id>": { "enabled": true } }`
 *
 * 2026-11-29 收窄：这里**只记用户的开关**（"班底启动时拉不拉它"）。
 * 目录不记了 —— 装的落点是推导出来的固定位置（`externals.mjs` 的 `installedDir`），
 * 源码目录探测那套已按用户要求整个删掉，账本里再存一份 `dir` 只会和实际装的地方对不上。
 *
 * 为什么代码放这个单独文件：`externals-run.mjs`（起停）要用它；而 `externals.mjs` 那边
 * 判"装没装"只看文件系统、不读账本，所以这个文件只依赖 `config.mjs`，不会绕回去成环。
 *
 * 只存**用户的选择**。pid 绝不落盘 —— 进程重启后那个 pid 可能是别人的，一杀就是误杀。
 */
import fs from 'node:fs';
import path from 'node:path';
import { dataDir, mirrorFirstPref, writeMirrorFirst } from './config.mjs';

/** 账本路径。测试用 `BANDI_EXTERNALS` 指到临时文件，绝不碰真实账本（同 connectors 的做法） */
export const bookFile = () => process.env.BANDI_EXTERNALS ?? path.join(dataDir, 'externals.json');

export function readBook() {
  try {
    const obj = JSON.parse(fs.readFileSync(bookFile(), 'utf8'));
    return obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : {};
  } catch {
    return {};
  }
}

export function writeBook(obj) {
  const file = bookFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(obj, null, 2)}\n`, 'utf8');
}

/** 开关状态 */
export function bookEnabled(id) {
  return readBook()[id]?.enabled === true;
}

/**
 * 「优先国内镜像」开关 —— **单一真源在 config.json**（2026-12-01 晚提升为全局偏好）。
 *
 * 白天那版把开关存在账本 `_settings.mirrorFirst` 里，只够管外部件；但同一条偏好
 * 还要管"下安装包"（update.mjs），而那条路跟账本无关。所以真源搬到平台的
 * `config.json`（config.mjs 的 mirrorFirst / writeMirrorFirst），这里只剩两个兼容壳：
 *
 *   · 读：config 里设过就以它为准；**没设过**才去看账本里的旧值，有就顺手搬过去
 *     （一次性迁移，老用户升级后开关不会莫名其妙变成关着的）。
 *   · 写：直接写 config；账本里那份留着不动（不删用户数据，也不再有人读它）。
 *
 * 装 / 更新时的下载顺序由它决定：
 * 开 = 镜像在前、直连兜底；关 = 直连在前、镜像兜底（沿用老行为）。
 */
export function bookMirrorFirst() {
  const pref = mirrorFirstPref();
  if (pref !== null) return pref;
  if (readBook()._settings?.mirrorFirst === true) {
    writeMirrorFirst(true);
    return true;
  }
  // 2026-12-03：国内镜像默认开启（新装 / 新用户从此处进来；老用户在 config.json 里
  // 已存显式 true/false 的走上面 pref !== null 那行，不受影响）。
  return true;
}

export function setBookMirrorFirst(on) {
  return writeMirrorFirst(on === true);
}
