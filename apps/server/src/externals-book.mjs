/**
 * 外部件账本：`data/externals.json`
 * `{ "<id>": { "enabled": true, "dir": "D:\\…\\token-station" } }`
 *
 * 为什么单独一个文件（2026-11-29）：**两边都要读它** ——
 *   · `externals-run.mjs`：起停前要知道开关开没开、运行体在哪个目录；
 *   · `externals.mjs` 的 `declared()`：判"装没装"—— 班底自己装到数据目录下的那份
 *     不在 `sourceCandidates()` 里，只看候选位置会把它当成"没装"，界面上又给一颗安装钮。
 *
 * 抽在这儿的另一个原因：`externals.mjs` 是 `externals-run.mjs` 的下游，账本若写在
 * run 里、又被 externals 反过来 import，就成环了。这个文件只依赖 `config.mjs`，不碰别的。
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

/** 账本里记着的那个目录（不管它现在还有没有效 —— 校验是调用方的事） */
export function bookDir(id) {
  return String(readBook()[id]?.dir ?? '').trim();
}

/** 开关状态 */
export function bookEnabled(id) {
  return readBook()[id]?.enabled === true;
}
