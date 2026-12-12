/**
 * 自绘标题栏的窗口控制（2026-11-28 用户："顶部是原生的吗？改成自定义的，高度增加一些"）。
 *
 * 结构与样式在 index.html 的 `#titlebar` / style.css 的「零级：自绘标题栏」，壳那边在
 * apps/desktop/src/lib.rs（`.decorations(false)` + capabilities 放行四个 window 命令）。
 * 这个模块只接线：
 *   · 三颗按钮 → 最小化 / 最大化-还原 / 关闭（IPC）；
 *   · 拖拽与双击最大化**不在这里** —— Tauri 内置脚本认 `data-tauri-drag-region`
 *     （拖拽 mousedown 起拖、双击 internal-toggle-maximize），这两条由壳与 ACL 管。
 *   · 「有新版本」按钮 → 确认框 → 下载并静默安装（2026-12-01，见 initUpdateBadge）。
 *
 * 只在桌面壳里生效：`__TAURI_INTERNALS__` 是壳注入的，浏览器 / PWA / Android 壳里
 * 没有 —— 直接返回（标题栏本身也由 html.tb-shell 隐藏着，这里只是双保险）。
 * 老壳（旧版 exe 带着新页面跑）ACL 里没有这几个命令：invoke 会被拒，每颗按钮
 * 各自 .catch 兜住，不影响页面其余功能（与 shell.mjs 的 setTheme 同一口径）。
 */
import { toast } from './shell.mjs';
import { api } from './ui.mjs';
import { confirmDo } from './machine.mjs';
/*
 * 升级这条链的两个入口（这里 + 「设置 › 关于」的版本行）共用 js/update.mjs 的状态
 * 与进度轮询 —— 别在这里再写一份 poll/apply（2026-12-02 抽出去的，原因见那个文件头）。
 */
import {
  activeState,
  busy as updating,
  cancellable,
  cancelUpgrade,
  check,
  labelOf,
  onInfo,
  onProgress,
  progressSnapshot,
  startUpgrade,
  snapshot,
} from './update.mjs';

export function initTitlebar() {
  const min = document.getElementById('tbMin');
  const max = document.getElementById('tbMax');
  const close = document.getElementById('tbClose');
  if (!min || !max || !close) return;

  const tauriWin = window.__TAURI_INTERNALS__ && window.__TAURI__?.window?.getCurrentWindow?.();
  if (!tauriWin) return;

  /*
   * 最大化态 → 最大化按钮换「还原」图标（Windows 标题栏的习惯）。
   * 没有事件订阅可用（订阅要开 core:event 权限），就盯 DOM 的 resize：
   * 窗口尺寸一变（最大化 / 还原 / 拖边）都过这里，isMaximized 读一次按结果换图标。
   * resize 会连发，压一个 150ms 的去抖 —— 图标不赶时间。
   */
  let maxTimer = null;
  async function syncMax() {
    try {
      const maxed = await tauriWin.isMaximized();
      const icoMax = max.querySelector('.tb-ico-max');
      const icoRestore = max.querySelector('.tb-ico-restore');
      if (icoMax) icoMax.hidden = !!maxed;
      if (icoRestore) icoRestore.hidden = !maxed;
      const label = maxed ? '还原' : '最大化';
      max.setAttribute('aria-label', label);
      max.setAttribute('data-tip', label);
    } catch { /* 老壳读不到就算了，图标停在「最大化」 */ }
  }
  window.addEventListener('resize', () => {
    clearTimeout(maxTimer);
    maxTimer = setTimeout(syncMax, 150);
  });
  syncMax();

  /*
   * ⚠️ 光靠 resize 盖不住**启动那一次**：壳的防闪链路（lib.rs `pre_stage_geometry`）
   * 在窗口还藏着时就把它摆成最大化后的几何，show() 那一刻补的真最大化**尺寸不变**
   * —— resize 一次都不触发，图标会停在「最大化」。补两个触发点：
   *   · visibilitychange：show() 会让文档从 hidden 翻成 visible，正好在最大化之后；
   *   · 两个定时兜底（壳的 show 最晚可拖到页面加载后 6 秒，见 SHOW_FALLBACK，
   *     但那已是异常路径；正常 ~120ms 就露脸，1.5s 足够）。
   */
  document.addEventListener('visibilitychange', () => { if (!document.hidden) syncMax(); });
  setTimeout(syncMax, 500);
  setTimeout(syncMax, 1500);

  /* 三个命令各自兜错：拒绝（老壳 ACL 没开）只让这一颗按钮哑掉，别冒到控制台外 */
  min.addEventListener('click', () => { tauriWin.minimize?.().catch?.(() => {}); });
  max.addEventListener('click', () => { tauriWin.toggleMaximize?.().catch?.(() => {}); });
  close.addEventListener('click', () => { tauriWin.close?.().catch?.(() => {}); });

  initUpdateBadge();
  fillBrandVersion();
}

/* ------------------------------------------------------------ 字标旁的版本号 */

/**
 * 标题栏左上角「班底」后面那枚版本号（2026-12-02 用户："在左上角产品标题后面加上版本号"）。
 *
 * 数据只认 `/api/hello` 的 `version` —— 「设置 › 关于」「我的」页报的也是它
 * （服务端读 `apps/desktop/version.json`；安装版读安装目录根上那份）。
 * 三处必须同一个数，所以这里不自己拼 package.json，也不写死。
 *
 * 取不到（服务刚起 / 断网 / 老服务没有这字段）就**一直藏着**：标题栏不是报错的地方，
 * 写「未知」比不写更吵。这不影响别的功能 —— 整个函数自己兜住。
 */
async function fillBrandVersion() {
  const el = document.getElementById('tbBrandVer');
  if (!el) return;
  try {
    const h = await api('/api/hello');
    if (!h?.version) return;
    el.textContent = `v${h.version}`;
    el.hidden = false;
  } catch { /* 静默：见上面 */ }
}

/* ------------------------------------------------------------ 有新版本 */

/**
 * 标题栏那颗「有新版本」按钮（2026-12-01 用户："有新版本时这里显示更新按钮，
 * 点更新按钮弹出确认框，点确认进行更新"）。
 *
 * 口径：
 *   · 启动后 2.5 秒查一次（别跟着首屏抢带宽），之后每 30 分钟一次 —— 新版不是急事；
 *     这两次都**不带 force**，走服务端 10 分钟缓存（GitHub 匿名 API 只有 60 次/小时）；
 *   · 查不到（断网 / 被墙 / 服务在重启）**什么都不做**：不能把"没查到"说成"已是最新"，
 *     也不该在界面上吵闹 —— 想主动问一句的人去「设置 › 关于」；
 *   · 查到有新版才亮按钮，文案带版本号；点下去先走全站统一的确认框
 *     （安装会关掉并重启班底，得让人知道会发生什么）；
 *   · 确认后按钮变进度条（下载 % → 校验 → 安装），不再可点。
 *     只有**源码检出**会停在 downloaded（包下好了、装的动作交给用户，见 update.mjs）。
 *
 * 2026-12-02（v1.8.4）：检查结果与升级进度全交给 js/update.mjs —— 关于页那颗
 * 「检查更新」查到的东西，这里也能亮起来（onInfo 订阅同一份状态）。
 */
function initUpdateBadge() {
  const wrap = document.getElementById('tbUpdateWrap');
  const btn = document.getElementById('tbUpdate');
  const txt = document.getElementById('tbUpdateTxt');
  if (!wrap || !btn || !txt) return;

  const setText = (s) => { txt.textContent = s; };

  /**
   * 两个入口共用的那一份状态：正在更新就显示进度（不管是谁点的），否则按检查结果画。
   * 2026-12-09 之前这里只看检查结果 —— 从「设置 › 这台机器」那颗开始下载后，
   * 这颗按钮还亮着"有新版本"，点下去又因为 `updating()` 静默返回，像坏了。
   */
  function paint() {
    const job = progressSnapshot();
    if (activeState(job)) {
      wrap.hidden = false;
      // 下载中这颗按钮就是「取消下载」的入口（2026-12-12 用户："过程中无法取消"）
      const canCancel = cancellable(job);
      btn.disabled = !canCancel;
      setText(canCancel ? `${labelOf(job) || '正在下载…'} · 取消` : (labelOf(job) || '正在更新…'));
      btn.setAttribute('aria-label', canCancel ? '取消下载安装包' : '正在更新班底');
      btn.dataset.tip = canCancel ? '点一下停止下载' : '正在更新，装完会自动重启';
      return;
    }
    const next = snapshot();
    if (!next?.hasUpdate) {
      wrap.hidden = true;
      return;
    }
    wrap.hidden = false;
    btn.disabled = updating();
    setText(`有新版本 v${next.latest}`);
    btn.setAttribute('aria-label', `有新版本 v${next.latest}，点击更新`);
    btn.dataset.tip = `当前 v${next.current ?? '?'} → 新版本 v${next.latest}，点击更新`;
  }

  /* 关于页查到的结果、另一颗按钮发起的进度，都走同一份状态 */
  onInfo(paint);
  onProgress(paint);

  async function apply() {
    if (updating()) {
      toast('正在更新中，等这次装完', 'ok');
      return;
    }
    const info = snapshot();
    if (!info?.hasUpdate) return;
    const cur = info.current ? `v${info.current}` : '当前版本';
    const ok = await confirmDo(
      `发现新版本 v${info.latest}（你现在是 ${cur}）。\n\n`
      + '确认后会下载安装包、校验完整性，然后自动安装 —— 班底会**关闭并重启一次**。',
      { title: '更新班底', ok: '立即更新', danger: false },
    );
    if (!ok) return;

    /* busy 的置位/复位由 run() 内部管（两个入口共用一个闸，别各算一份） */
    btn.disabled = true;
    setText('正在准备…');
    try {
      const s = await startUpgrade({
        onState: (job) => { const line = labelOf(job); if (line) setText(line); },
      });
      if (s?.state === 'installing') return; // 按钮停在"正在安装"，别再改回来
      if (s?.state === 'downloaded') {
        toast(`安装包已下载：${s.file}\n当前是源码运行，装新版请手动运行它`, 'ok');
      } else if (s?.state === 'error') {
        toast(s.error ?? '升级失败', 'error');
      }
    } catch (e) {
      toast(e?.message ?? '升级没能开始', 'error');
    }
    btn.disabled = false;
    paint();
  }

  btn.addEventListener('click', () => {
    if (cancellable(progressSnapshot())) {
      cancelUpgrade().then((ok) => { if (ok) toast('已取消下载', 'ok'); });
      return;
    }
    apply();
  });

  // 首屏别跟着抢：2.5 秒后再查；之后半小时一次（服务端还有 10 分钟缓存）
  const autoCheck = () => { if (!updating()) check().catch(() => {}); };
  setTimeout(autoCheck, 2500);
  setInterval(autoCheck, 30 * 60 * 1000);
}
