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
import { dataDir } from './config.mjs';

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
 * 「优先国内镜像」开关（2026-12-01 用户："加一个国内镜像的开关，打开开关优先使用国内镜像"）。
 *
 * 存账本里单独一栏（`_settings`），**不占外部件 id**：读的人只按键取（book[id]），
 * 不会把它当成某个外部件的开关。装/更新时的下载顺序由它决定：
 * 开 = 镜像在前、直连兜底；关 = 直连在前、镜像兜底（沿用原行为）。
 */
export function bookMirrorFirst() {
  return readBook()._settings?.mirrorFirst === true;
}

export function setBookMirrorFirst(on) {
  const book = readBook();
  book._settings = { ...(book._settings ?? {}), mirrorFirst: on === true };
  writeBook(book);
  return book._settings.mirrorFirst;
}
