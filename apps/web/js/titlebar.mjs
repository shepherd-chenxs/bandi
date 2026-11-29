/**
 * 自绘标题栏的窗口控制（2026-11-28 用户："顶部是原生的吗？改成自定义的，高度增加一些"）。
 *
 * 结构与样式在 index.html 的 `#titlebar` / style.css 的「零级：自绘标题栏」，壳那边在
 * apps/desktop/src/lib.rs（`.decorations(false)` + capabilities 放行四个 window 命令）。
 * 这个模块只接线：
 *   · 三颗按钮 → 最小化 / 最大化-还原 / 关闭（IPC）；
 *   · 拖拽与双击最大化**不在这里** —— Tauri 内置脚本认 `data-tauri-drag-region`
 *     （拖拽 mousedown 起拖、双击 internal-toggle-maximize），这两条由壳与 ACL 管。
 *
 * 只在桌面壳里生效：`__TAURI_INTERNALS__` 是壳注入的，浏览器 / PWA / Android 壳里
 * 没有 —— 直接返回（标题栏本身也由 html.tb-shell 隐藏着，这里只是双保险）。
 * 老壳（旧版 exe 带着新页面跑）ACL 里没有这几个命令：invoke 会被拒，每颗按钮
 * 各自 .catch 兜住，不影响页面其余功能（与 shell.mjs 的 setTheme 同一口径）。
 */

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
}
