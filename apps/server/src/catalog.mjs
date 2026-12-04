import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { repoRoot } from './config.mjs';

/**
 * 推荐清单（「公开」那一栏的来源）。
 *
 * 这不是"市场"：市场要审核、分发、版本、结算，一个人维护不了。
 * 它就是一份**随仓库走的 JSON**，每条写清楚"从哪来、怎么起、要什么凭据"。
 * 等真有生态了，把 listCatalog() 换成读远端 registry 即可，形状不用动。
 *
 * 清单条目 = 连接器登记的一份模板，多两个字段：
 *   · `requires` 缺哪个环境变量就装不起来（界面据此提示）
 *   · `category` 界面分组（生产力 / 开发 / 个人…）
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const FILE = path.join(here, '..', 'catalog', 'connectors.json');

/** `${repo}` / `${cwd}` 在安装时替换成真实路径 */
function substitute(text) {
  return String(text)
    .replace(/\$\{repo\}/g, repoRoot)
    .replace(/\$\{cwd\}/g, repoRoot);
}

/**
 * 前置软件的下载指引（2026-12-03，可选）。
 *
 * 宝螺这类连接器背后是**独立安装的桌面软件**：账本里装了一条，不代表本机有它。
 * 界面在「本机还没装」时把这条给用户看 —— 只给官方下载链接，不做安装按钮
 * （这里是连接器，替另一款软件装东西会喧宾夺主）。没有合法链接就当没写。
 */
function normalizeDownload(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const url = String(raw.url ?? '').trim();
  if (!/^https?:\/\//.test(url)) return null;
  return { label: String(raw.label ?? '').trim(), url };
}

/**
 * 「它有一个本机桌面窗口可以打开」（2026-12-03，可选）。
 *
 * 宝螺这类连接器背后是一款**独立安装的桌面软件**：接了它的 MCP 之后，用户还会想
 * 直接打开那个软件自己的界面去配置。声明了这一条的连接器，详情里才给「打开面板」按钮
 * —— 不是所有连接器都有窗口（echo / filesystem 这些只有进程）。
 */
function normalizeApp(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  return { label: String(raw.label ?? '').trim() || '打开面板' };
}

/** 上一次读清单失败的原因（读不到就说读不到，不让界面显示成"清单是空的"） */
let readError = null;
export function catalogError() {
  return readError;
}

export function listCatalog() {
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    readError = null;
  } catch (err) {
    readError = `推荐清单读不了（${path.basename(FILE)}）：${String(err?.message ?? err)}`;
    return [];
  }
  if (!Array.isArray(raw)) {
    readError = '推荐清单的形状不对：顶层应该是一个数组';
    return [];
  }
  return raw
    .filter((e) => e && typeof e.id === 'string')
    .map((e) => ({
      id: e.id,
      label: String(e.label ?? e.id),
      category: String(e.category ?? '其他'),
      description: String(e.description ?? ''),
      source: { kind: String(e.source?.kind ?? 'manual'), ref: String(e.source?.ref ?? '') },
      transport: e.transport === 'streamable-http' ? 'streamable-http' : 'stdio',
      command: e.command ? substitute(e.command) : '',
      args: Array.isArray(e.args) ? e.args.map(substitute) : [],
      cwd: e.cwd ? substitute(e.cwd) : '',
      url: e.url ? substitute(e.url) : '',
      env: e.env && typeof e.env === 'object' ? { ...e.env } : {},
      requires: Array.isArray(e.requires) ? e.requires.map(String) : [],
      /* 本机前置检查（2026-12-01，可选）：清单条目也能声明，装下去时一并落账本。
         形状见 `connectors.mjs` 的 normalizeCheck。 */
      check: e.check && typeof e.check === 'object'
        ? {
            command: e.check.command ? substitute(String(e.check.command)) : '',
            args: Array.isArray(e.check.args) ? e.check.args.map(substitute) : [],
            timeoutMs: Number(e.check.timeoutMs) > 0 ? Number(e.check.timeoutMs) : undefined,
          }
        : null,
      note: String(e.note ?? ''),
      /* 前置软件的官方下载口（2026-12-03，可选）：界面只在"本机还没装"时用 */
      download: normalizeDownload(e.download),
      /* 它自己的桌面窗口（2026-12-03，可选）：详情里据此给「打开面板」 */
      app: normalizeApp(e.app),
    }))
    .sort((a, b) => a.category.localeCompare(b.category) || a.label.localeCompare(b.label));
}

export function getCatalog(id) {
  return listCatalog().find((e) => e.id === id) ?? null;
}
