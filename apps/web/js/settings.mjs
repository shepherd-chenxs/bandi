/* settings.mjs —— 设置、我的。
 * 2026-10-22 由 app.js（15537 行单文件）拆出，原生 ESM、无打包器；逻辑逐字搬运。
 * 2026-12-02：「关于」分节并入「这台机器」，本文件不再画那一页（DOM 在 connectors.mjs），
 *   但「检查更新」按钮的接线仍留在这里，由 mb-machine-wire 事件触发 ——
 *   connectors.mjs 已被本文件 import，反过来 import 会成环。 */
import { esc, setRoute, setTheme, toast } from './shell.mjs';
import { api, dt, failHtml, initial, post, showFail, wireDialogHead } from './ui.mjs';
import { headRow, renderConnectors, renderExtensions, renderMachinePage, renderPlugins, renderRuntimePage } from './connectors.mjs';
import { openRemotePage, setPluginRerender } from './experts.mjs';
import { askText, confirmDo } from './machine.mjs';
import { renderList, showView } from './contacts.mjs';
import { setListTitle } from './flowpages.mjs';
import { openCodeRepoPage, renderSkillCards } from './skills.mjs';
/* 「这台机器」版本行的「检查更新」（2026-12-02 v1.8.4）：与标题栏那颗共用同一份状态 */
import {
  activeState,
  busy as updating,
  check,
  labelOf,
  onInfo,
  onProgress,
  progressSnapshot,
  startUpgrade,
  snapshot,
} from './update.mjs';

// 设置 › 审计日志（2026-10-31 IAM Phase 1 建为「安全」；「我的会话」2026-12-07 下线后只剩审计）
import { renderSecurity } from './securityadmin.mjs';
import { $, S } from './core.mjs';
import { registerLayer, registerUp } from './navstack.mjs';



/* ---------------------------------------------------------------- 我的 */

/**
 * 「我的」（2026-10-31，rail 底部新增的一级栏）：**只管"我是谁"** ——
 * 当前登录的人（头像 / 名字 / 身份）+ 退出登录。
 *
 * 为什么不把偏好/关于搬进来：用户拍板「设置还是放到左边菜单栏」—— 设置一节不动，
 * 这里就只放设置页没有的那件事：登录身份。退出登录与用户管理页共用同一份
 * （logout()，两张票一起清），别处再写就是第二套口径。
 *
 * 整页形态（左栏收掉，与工作台/专家库同款，setNav 里已把 no-list 带上）；
 * 容器借设置页的 #settingsView —— 反正两者不会同时出现，省一个常驻节点。
 *
 * 2026-11-01 手机端改造（用户："手机我的页面改造一下。显示当前登录卡，然后加一个设置入口那种"）：
 *   手机底部「我的」tab 以前**直接进设置页**，等于把"我是谁"这一层吞掉了 —— 打开
 *   个人中心却看到一堆开关。现在按主流 App 的「我的」做：**上面一张登录卡、下面一个
 *   设置入口**，设置页退成它的下一级（见 renderList 里那条返回行）。
 *   桌面照旧：左栏本来就有「设置」，这里再摆一个入口是重复，所以入口只在窄屏画。
 *
 * 2026-11-03 桌面重设计（用户："这个页面重新设计一下"）：三段式个人中心 ——
 *   ① 身份卡（.me-hero-card）：头像 + 名字 + 身份章 + 一行说明，页面唯一的视觉重心；
 *   ② 账号安全双卡（.me-sec-grid）：密码 / 动态验证各一张，图标 + 状态章 + 说明 + 动作，
 *      取代原来"一节一行的两张清单卡"；
 *   ③ 退场整行（.me-out-box）：退出登录/断开连接/去登录，整宽一行、文字染色。
 *   版心收窄到 980px（.me-body）—— 这页只有三块内容，铺满 1400px 只会显得空。
 *
 * 2026-11-03 三改：**账户为主**（用户："以账户为主，设备只是它的一个属性"）——
 *   身份卡的标题永远是**账号**：手机设备绑了归属人，头像和名字就取归属账号；
 *   设备本身（型号 / 配对地址 / 配对时间）从身份卡里退出来，落成「这台设备」
 *   属性卡的三行 label + value（.me-dev-box）。零账号形态的老设备没有账号可
 *   显示，才退回设备名兜底，meta 写明"未绑定账号"。原来那行"以「X」的身份使用"
 *   随之作废 —— 账号就是标题，不用再用一句话解释"这是谁"。
 *
 * 2026-11-05 手机端 iOS 风试点（用户："手机页面太线性化……改成 iOS 风是不是更好？
 *   先改我的页面我看看效果"）：手机形态按 iOS 个人中心的读法重排 —— 通栏渐变
 *   hero（身份居中放大）→ 卡片上浮压住渐变下缘 → 卡外灰组头/内缩分割线/居中退场行。
 *   DOM、类名、功能白名单一概没动（本文件代码零改动）—— 样式全在 mobile.css §15b，
 *   桌面（非 mb-narrow）不受影响。
 */

/*
 * 外观选项（2026-11-05 用户：「我的页面加一个主题选择的功能」）。
 * 手机形态只有浅色 / 深色两档 —— 2026-11-17 用户拍板砍掉「跟随系统」：原生壳把
 * WebView 的 prefers-color-scheme 用 uiMode 钉死成上次主题，system 档读它就成了
 * 自锁环（选了跟随系统反而是深色）。桌面 设置 › 偏好 › 主题 仍保留三档，互不影响。
 * 存的是 localStorage 的 bandi.theme；手机即使从别处读到遗留 system，也会在
 * shell.mjs normalizeTheme 按浅色落地，不会走到这里显示。
 */
const THEME_OPTS = [
  ['light', '浅色'],
  ['dark', '深色'],
];
/* themeLabel 已随 2026-11-17 主题行改分段开关退场：不再有"值"文案可显示 */

/*
 * 机器信息（设备名 / 系统 / 版本）2026-12-02 起只画在**设置 › 这台机器**页顶部的
 * 「本机信息」只读卡（connectors.mjs 的 renderDeviceList，桌面与手机同一份 DOM，
 * 不再按窄屏另写三行）。窄屏一行放不下 "Linux 6.8 x64 · 班底 v1.5"，系统与版本仍分开两行。
 * 这里不再留一份 —— 同一个东西两处写法，改一处忘一处就是上次那个"两套设置"的由来。
 */

/*
 * 身份三件套（2026-11-17 个人详情页抽离）：「我的」页与「我的 › 个人资料」子页
 * 都从这一个口子取身份，头像/昵称的读法不写第二份 —— 免得改昵称后两页首字不一致。
 * 昵称存在 users.nickname（服务端 /api/me 带出），**不是账号名** —— 改它不动署名；
 * 2026-11-09 起它是全端显示名（通讯录 / 聊天署名 / 派活选人都先看它，见 shell.mjs
 * 的 userLabel），这两页只是它的入口，不是它的全部生效范围。
 */
function meIdentity() {
  const who = S.auth ?? null;
  const isUser = who?.kind === 'user';
  // 身份卡显示**中枢账号**（登录用的手机号）：本机名条只是实现细节（2026-11-07）
  const name = isUser ? (who?.user?.hub || who?.user?.name || '') : '未登录';
  const nick = isUser ? String(who?.user?.nickname ?? '').trim() : '';
  // 3-4-4 分组（152 6416 0947）：11 位连排没法扫读，运营商 / 银行 App 都这么排
  const isPhoneName = /^1\d{10}$/.test(name);
  const phoneText = isPhoneName ? name.replace(/^(\d{3})(\d{4})(\d{4})$/, '$1 $2 $3') : name;
  const displayName = nick || phoneText;
  return { who, isUser, name, nick, isPhoneName, phoneText, displayName };
}

/**
 * 头像 HTML（两页共用同一套读法）：有昵称取昵称首字；手机号当名字时那个"1"没有含义，
 * 换成中性人形占位图标（iOS 联系人无头像时的读法）；其余取账号名首字。
 * extraCls 给个人详情页放大用（me-ava-lg），「我的」页传空。
 */
function avatarHtml(id, extraCls = '') {
  const { nick, isPhoneName, name } = id;
  const cls = ['me-ava', extraCls, nick ? '' : isPhoneName ? 'me-ava-glyph' : ''].filter(Boolean).join(' ');
  if (nick) return `<span class="${cls}">${esc(initial(nick))}</span>`;
  if (isPhoneName)
    return `<span class="${cls}" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="8.2" r="3.6"/><path d="M4.8 19.4c1.5-3.3 4.1-5 7.2-5s5.7 1.7 7.2 5"/></svg></span>`;
  return `<span class="${cls}">${esc(initial(name))}</span>`;
}

/** 昵称文本清洗 + 20 字校验；不合法返回 null（已 toast），调用方据此退出 */
function cleanNick(raw) {
  const t = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if ([...t].length > 20) { toast('昵称最多 20 个字', 'error'); return null; }
  return t;
}

/**
 * 把昵称写到服务端 + 同步本地（S.auth / S.users，名册立等可见，见 2026-11-09 全端生效口径）。
 * t = 已清洗的最终值；成功 true，旧服务端兜底 false（不抛），网络错误抛出由调用方 toast。
 * 桌面弹窗（editNick）与手机个人详情页行内编辑共用这一把 —— 保存口径只有一处。
 */
async function persistNick(t) {
  const who = S.auth;
  const d = await api(`/api/users/${encodeURIComponent(who.user.id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nickname: t }),
  });
  /*
   * 旧服务端的兜底：它不认识 nickname，会「200 + 原样回 user」—— 不判这一下就会
   * 弹"已保存"却什么都没发生（前端先换了、服务端还没重启的那一小段窗口）。
   * 用 `in` 判而不是判 null：null 是"已清空"的合法值。
   */
  const u = d?.user ?? {};
  if (!('nickname' in u)) { toast('服务端还是旧版本：重启班底后再改昵称', 'error'); return false; }
  if (S.auth?.user) S.auth.user.nickname = u.nickname ?? null;
  const mine = (S.users ?? []).find((x) => x.id === u.id);
  if (mine) mine.nickname = u.nickname ?? null;
  return true;
}

export async function openMe() {
  /*
   * 子页视觉态自愈（2026-11-11，2026-12-02 起只剩个人资料/更改昵称两层）：
   * openMe 是"回到个人中心"的唯一渲染口 —— 换 tab / mb-nav / 子页自己的返回都会落到这里，
   * 子页的视觉态必须跟着收干净，不然画面在「我的」、body 上还挂着子页标记，
   * Esc/返回的判断就会错拍。
   *
   * `mb-me-set` 那一层（「我的 › 设置」子页）2026-12-02 已撤 —— 设置改成全站同一套页，
   * 不再是「我的」的子页。这里保留一行 remove 只是清历史遗留的类，不再有对应页面。
   */
  meProfileOpen = false;
  nickEditOpen = false;
  document.body.classList.remove('mb-me-set');
  document.body.classList.remove('mb-me-profile');
  document.body.classList.remove('mb-me-nickedit');
  setRoute('me');
  setPluginRerender(null);
  showView('settings');
  setListTitle('我的');
  const id = meIdentity();
  const { who, isUser, nick, phoneText, displayName } = id;
  /*
   * 登录方式（2026-12-02 P2）：`via` 只在**不是真登录**时由服务端带出（/api/me 注释）。
   *   · hub        —— 走中枢账号登录（正常形态，多数人看到的是这个）；
   *   · local-key  —— 本机钥匙（数据目录 token）代表机主；
   *   · loopback   —— 回环免登录信任（单机形态）。
   * 这一行是「我的」页唯一说得出"我是怎么进来的"的地方 —— 排查"为什么点退出没反应"
   * 时第一眼看的就是它。
   */
  const viaLabel =
    who?.via === 'local-key' ? '本机钥匙' : who?.via === 'loopback' ? '本机免登录' : '中枢账号';
  const avaHtml = avatarHtml(id);
  /*
   * 「有没有登录态可退」（2026-11-01 实报：回环形态点退出登录没反应）。
   * 2026-11-20 起判据只有一条：**这是不是一次真正的登录**。
   *   · 登录账号 → 有；
   *   · 回环信任 / 本机钥匙代表机主（`/api/me` 带 `via`）→ **没有** —— 清了 Cookie
   *     重载还是同一个机主，摆了按钮就是骗人。
   */
  const canLogout = isUser;
  /*
   * 手机形态功能子集（2026-11-03 用户拍板）：**手机只要一部分功能，甚至是简化版**。
   * 「我的」页在窄屏只留两块：身份卡 + 退场行。设置入口、账号安全双卡都不画 ——
   * 不是藏起来（藏了还能被翻出来），是根本不进 DOM：密码/动态验证/主题这类是
   * PC 独有的管理动作，手机上不渲染就不存在"适配"和"泄漏"两件事。
   * 判据用 body.mb-narrow（mobile.mjs 维护的状态类，import 它会成环）——
   * 与 mobile.css 的 @media 同源同拍：窄屏 = 手机形态，桌面缩窄窗口同样成立。
   */
  const onPhone = document.body.classList.contains('mb-narrow');
  /*
   * 当前机器的信息（2026-11-07）：`/api/hello` 描述**服务着这个页面的机器** ——
   * 桌面 App / 本机浏览器里它就是"这台电脑"；手机浏览器里它是被访问的那台班底机。
   *
   * 2026-12-02：这些行从「我的」页**撤走**了 —— 机器的事统一归「设置 › 这台机器」
   * （那页顶部的「本机信息」只读卡）。同一件事在三个地方各画一遍
   * 正是这次要收的口子：这里留一个只读副本，人就会在两处之间找"哪个能改"。
   */
  const hello = await api('/api/hello').catch(() => null);
  /*
   * 壳标记（2026-11-07）：
   *   · 原生壳（Kotlin，apps/mobile-native）—— WebView 启动前挂好 `window.BandiShell`
   *     （addJavascriptInterface，页面第一行起可用），直接调方法回壳；
   *   · 旧 Tauri 壳 —— initialization_script 注入 `window.__BANDI_SHELL__`（带启动页
   *     地址，导航 hash 流），保留作过渡兜底。
   * 浏览器 / PWA 两个都没有 ——「当前设备」行与退出落点只在壳里生效，桌面行为不变。
   */
  const nativeShell = typeof window.BandiShell !== 'undefined' ? window.BandiShell : null;
  const shell = nativeShell ? { native: true } : (window.__BANDI_SHELL__ ?? null);
  /* 信箱未读数：hero 右上角那颗红点（me-inbox-dot）用；与左栏角标同源（S.noticesUnread） */
  const inboxUnread = Number(S.noticesUnread) || 0;
  /*
   * 身份卡不再有 chip 行（2026-11-11 方案 B 档案卡的两枚 chip 全撤）：
   *   2026-11-17 用户先删「中枢账号」（副行手机号已经说明了"我是谁"），
   *   同日再删「这台机器」—— 清单里就有「当前设备」行，重复。
   *
   * ⚠️ `devName` 仍要留着：下方「当前设备」行（#meSwitchDevice）和子页都读它。
   * 它不是 chip 的余孽，是设备名的单点真源（hello.label 优先，退回 hostname）。
   */
  const devName = hello ? hello.label || hello.hostname || '' : '';
  $('settingsView').innerHTML = `
    ${headRow('<b>我的</b>')}
    <div class="detail-body me-body">
      ${
        /* 两栏改版（2026-11-21 用户拍板「左卡右信息两栏」）：桌面原来四张整宽卡
           （身份 / 这台机器 / 登录密码 / 退出登录）摊在 980 版心里，行行"左标签右远值"，
           大片留白。收成两栏 —— 左边竖排身份卡（头像居中、名字、手机号，修改密码与
           退出登录收进卡底），右边只剩「这台机器」信息卡。手机分支一字不动
           （hero 通栏 + me-one-sec 那套，样式在 mobile.css §15b-e）。 */
        onPhone
          ? `
      <section class="set-sec me-hero-sec">
        <div class="me-hero-card me-hc">
          ${
            /* 头像（2026-11-17 用户："手机端点击头像跳转到个人详情页"）：整颗头像是
               进个人详情页的入口（.me-ava-btn 清除按钮样式、让里面 .me-ava 保持原尺寸）。 */
            `<button type="button" class="me-ava-btn" id="meProfileOpen" aria-label="个人资料">${avaHtml}</button>`
          }
          <div class="me-who">
            <div class="me-name">
              <b>${esc(displayName)}</b>
            </div>
            ${
              /* 副行（2026-11-17）：有昵称 → 手机号；没昵称 → 引导点头像
                 （「＋ 设置昵称」按钮连同弹窗已撤，改去个人详情页设）。 */
              !isUser
                ? `<span class="me-meta">这台机器还没有登录账号</span>`
                : nick
                  ? `<span class="me-meta">${esc(phoneText)}</span>`
                  : `<span class="me-meta">点头像设置昵称</span>`
            }
          </div>
          ${
            /* 信箱图标（2026-11-11）：hero 右缘一颗图标钮，行为与「平台通知」行同一把
               mb-nav（窄屏才画，桌面左栏已有信箱）。红点与行尾读数同源（S.noticesUnread），
               inbox.mjs 的 paintInboxBadge 会一并刷新 —— 0 未读隐藏，>99 折成 99+。 */
            `<button type="button" class="me-inbox-icon" id="meInboxIcon" aria-label="信箱">
                 <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                   <rect x="3" y="5.5" width="18" height="13" rx="2"/>
                   <path d="M3.6 6.6 12 13l8.4-6.4"/>
                   <path d="M3 16.5l5.4-4.2M21 16.5l-5.4-4.2"/>
                 </svg><i class="me-inbox-dot" id="meInboxDot"${inboxUnread ? '' : ' hidden'}>${inboxUnread > 99 ? '99+' : inboxUnread}</i>
               </button>`
          }
        </div>
      </section>
      ${
        /* 「我的」页的分组清单（2026-11-11 深夜第四版）：分组块 —— 满宽、无圆角、
           无描边，块间 10px 页底灰；行间内缩 20 的 hairline。
           主题行（2026-11-17 第五版）：行内分段开关，点档即生效，不再弹底部选择。
           「当前设备」行只在壳里 + 中枢账号会话画 —— 设备列表只存在于壳的启动页。
           「设置」行换栏进全站那套设置页（2026-12-02 起，不再是 openMeSet 子页）；
           主题行留在这里当快捷方式 —— 和设置›偏好 是同一个 setTheme，不算第二份。 */
        `<section class="set-sec me-one-sec">
             <div class="me-one-box" id="meOneBox">
               <div class="me-kv me-cache-row" id="meThemeRow">
                 <span class="me-k">主题</span>
                 <span class="me-theme-seg" id="meThemeSeg" role="group" aria-label="主题切换">
                   ${THEME_OPTS.map(
                     ([v, label]) =>
                       `<button type="button" data-theme-opt="${v}" class="${S.theme === v ? 'on' : ''}">${esc(label)}</button>`,
                   ).join('')}
                 </span>
               </div>
               ${
                 shell && hello && isUser
                   ? `<button type="button" class="me-kv me-cache-row" id="meSwitchDevice">
                        <span class="me-k">当前设备</span>
                        <span class="me-v">${esc(devName || '—')}</span>
                        <i class="me-chevron" aria-hidden="true">›</i>
                      </button>`
                   : ''
               }
               <button type="button" class="me-kv me-cache-row" id="meSetEntry">
                 <span class="me-k">设置</span>
                 <span class="me-v">外观 · 扩展 · 本机</span>
                 <i class="me-chevron" aria-hidden="true">›</i>
               </button>
             </div>
           </section>`
      }
      ${hello?.version ? `<div class="me-foot">班底 v${esc(hello.version)}</div>` : ''}
      `
          : `
      <div class="me-layout">
        <aside class="me-side">
          <div class="me-hero-card me-side-card">
            ${avaHtml}
            <div class="me-who">
              <div class="me-name">
                <b>${esc(displayName)}</b>
                ${
                  /* 昵称入口（2026-11-08）：常驻小铅笔（55% 透明，不抢身份卡的戏）。
                     不做 hover 才显形 —— 手机上没有 hover，藏了就等于没有。 */
                  isUser
                    ? `<button type="button" class="me-edit" id="meNickEdit" title="${nick ? '改昵称' : '设置昵称'}" aria-label="${nick ? '改昵称' : '设置昵称'}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 19.5h4l9.6-9.6a2.1 2.1 0 0 0-3-3L5.5 16.5v3z"/><path d="M13.8 7.2l3 3"/></svg></button>`
                    : ''
                }
              </div>
              ${
                /* 副行：有昵称 → 手机号；没昵称 → 「＋ 设置昵称」按钮（桌面原口径）。 */
                !isUser
                  ? `<span class="me-meta">这台机器还没有登录账号</span>`
                  : nick
                    ? `<span class="me-meta">${esc(phoneText)}</span>`
                    : `<button type="button" class="me-meta me-nick-set" id="meNickSet">＋ 设置昵称</button>`
              }
            </div>
            ${
              /* 动作收进身份卡底（2026-11-21 两栏改版）：修改密码与退出登录原来各占
                 一张整宽卡、一颗按钮孤零零挂在行尾 —— 竖排满宽按钮放进卡里，
                 "账号的事在账号卡上办"。id 不动（mePassword/meLogout/meGoLogin），
                 接线照旧。 */
              `<div class="me-side-actions">
                 ${isUser ? '<button type="button" class="me-side-btn" id="mePassword">修改密码</button>' : ''}
                 ${
                   canLogout
                     ? '<button type="button" class="me-side-btn me-side-danger" id="meLogout">退出登录</button>'
                     : '<button type="button" class="me-side-btn" id="meGoLogin">去登录</button>'
                 }
               </div>`
            }
          </div>
        </aside>
        <div class="me-main">
          ${
            /* 账号信息（2026-12-02 P2）：右栏原来只有一张只读的「本机信息」卡，
               而机器的事 2026-12-02 起统一归「设置 › 这台机器」（那页顶部的「本机信息」卡）。
               这里换成本页真正该回答的问题 —— **我是谁、我从哪进来**：
               账号与昵称身份卡上已经有了，但"登录方式"（中枢账号 / 本机钥匙 / 本机免登录）
               只有这里说得出；昵称显示全名而不是头像首字，便于核对。
               只读：改昵称点身份卡上的铅笔，改密码在身份卡底部。 */
            isUser
              ? `<section class="set-sec">
                   <div class="set-head"><b>账号</b><span class="set-tag">只读</span></div>
                   <div class="me-dev-box">
                     <div class="me-kv"><span class="me-k">账号</span><span class="me-v">${esc(phoneText)}</span></div>
                     <div class="me-kv"><span class="me-k">昵称</span><span class="me-v">${nick ? esc(nick) : '未设置'}</span></div>
                     <div class="me-kv"><span class="me-k">登录方式</span><span class="me-v">${esc(viaLabel)}</span></div>
                   </div>
                 </section>`
              : ''
          }
          ${
            /* 快捷入口（2026-12-02 P2）：右栏下半原来大片留白。这三条是"从身份出发最常去的地方"
               —— 桌面左栏虽然也有，但要跨栏再扫一遍；这里一步到位，且带一句它管什么。
               走 mb-nav（换一级栏）+ 先写 S.settingsSection，桌面左栏才会跟着高亮，
               与 openMe 里那条「在设置里管理」同一套路（只调 openSettings 会只换右半屏）。 */
            `<section class="set-sec">
               <div class="set-head"><b>快捷入口</b></div>
               <div class="me-dev-box">
                 <button type="button" class="me-kv me-link" data-me-go="prefs">
                   <span class="me-k">偏好设置</span><span class="me-v me-v-dim">主题与外观</span><i class="me-chevron" aria-hidden="true">›</i>
                 </button>
                 <button type="button" class="me-kv me-link" data-me-go="machine">
                   <span class="me-k">这台机器</span><span class="me-v me-v-dim">版本 · 系统 · 数据管理</span><i class="me-chevron" aria-hidden="true">›</i>
                 </button>
                 <button type="button" class="me-kv me-link" data-me-go="extensions">
                   <span class="me-k">扩展</span><span class="me-v me-v-dim">插件 · 连接器</span><i class="me-chevron" aria-hidden="true">›</i>
                 </button>
               </div>
             </section>`
          }
        </div>
      </div>
      `}
    </div>`;
  /*
   * 主题（2026-11-11 第四版）：这一行改成「值 + 箭头」，点整行弹底部选择 ——
   * 手机形态下 #ctxMenu 本来就是贴底 sheet（mobile.css §16.12），跟长按会话那个
   * 菜单是同一套语言，用户不用学第二遍；选中项前面点一个 ✓，当前值在行上其实也
   * 一直看得见。
   * setTheme 仍带 keepPage：手机上「设置 › 偏好」那一页根本不存在，不 keepPage
   * 会被踢出「我的」再弹回来（2026-11-05 踩过）。
   */
  /*
   * 主题（2026-11-17 第五版）：行内分段开关，点档即生效 —— 不弹底部选择。
   * setTheme 仍带 keepPage：手机上「设置 › 偏好」那一页根本不存在，不 keepPage
   * 会被踢出「我的」再弹回来（2026-11-05 踩过）。
   * 主题行不再是 <button>，整行点击无动作（me-kv 通用样式仍适用，见 mobile.css）。
   */
  const themeSeg = $('meThemeSeg');
  if (themeSeg) {
    const opts = [...themeSeg.querySelectorAll('[data-theme-opt]')];
    for (const el of opts) {
      el.onclick = () => {
        setTheme(el.dataset.themeOpt, { keepPage: true });
        for (const b of opts) b.classList.toggle('on', b === el);
      };
    }
  }
  $('meLogout')?.addEventListener('click', () => void logout());
  /*
   * 昵称保存（2026-11-08）：走账号接口既有的 PATCH /api/users/:id，只改 users.nickname。
   * 弹窗用全站统一的那个（askText ← askDialog），不用原生 prompt（浏览器画的框跟班底不是
   * 一个东西）。留空 = 清除，界面退回手机号；保存完就地重画这一页（S.auth 里的值先更新）。
   * 2026-11-09 昵称全端生效：名册（S.users）里自己那条也同步改 —— 派活选人立等可见，
   * 不等下一次 /api/state；通讯录不摆自己，不用管。
   */
  const editNick = async () => {
    if (!isUser) return;
    const v = await askText({
      title: '设置昵称',
      body: '昵称是全端的显示名：通讯录、聊天署名、派活选人都会用它。账号名和署名匹配不受影响。留空 = 清除。',
      value: nick,
      placeholder: '最多 20 个字',
      ok: '保存',
    });
    if (v === null) return; // 取消
    const t = cleanNick(v);
    if (t === null) return;
    try {
      if (await persistNick(t)) {
        toast(t ? '昵称已保存' : '昵称已清除');
        await openMe();
      }
    } catch (e) { toast(e.message, 'error'); }
  };
  $('meNickEdit')?.addEventListener('click', () => void editNick());
  $('meNickSet')?.addEventListener('click', () => void editNick());
  /* 头像 → 个人详情页（2026-11-17，只手机端有这颗按钮） */
  $('meProfileOpen')?.addEventListener('click', () => openMeProfile());
  /*
   * 信箱入口（2026-11-11 手机端）：hero 右上角那颗信封图标。走 mb-nav 事件让
   * mobile.mjs 统一 setNav —— 跟下面设置入口（goSet）同一条解环路子，
   * settings 不直接 import state.mjs。（原「平台通知」行入口已删 —— 图标足够，
   * 2026-11-11 用户："这个去掉"。）
   */
  $('meInboxIcon')?.addEventListener('click', () => {
    document.dispatchEvent(new CustomEvent('mb-nav', { detail: { nav: 'inbox' } }));
  });
  /*
   * 当前设备 → 回壳的设备列表（2026-11-07，2026-11-11 挪回「我的」页）：
   * 只在壳里渲染（见上面 shell）。原生壳直接调 BandiShell.openDeviceList()；
   * 旧 Tauri 壳走启动页意图 hash。
   */
  $('meSwitchDevice')?.addEventListener('click', () => {
    if (nativeShell) { nativeShell.openDeviceList(); return; }
    if (shell?.home) location.href = shell.home + '#bandi-devices';
  });
  /*
   * 「设置」入口（2026-11-11 建，2026-12-02 改）：进的是**全站同一套设置页**。
   *
   * 原来这里开的是 openMeSet —— 另一套只给手机的子页（机器三行 / 缓清 / 退出），
   * 与桌面的六个分节同名不同物。结果手机看不到插件、连接器、关于、检查更新，
   * 而 contacts.mjs 里那套"主流手机设置页"版式只有深链接能达到。
   * 现在改成一次换栏：设置页是「我的」的下一级（底部 tab 仍亮「我的」，
   * 返回行走「← 我的」），条目按窄屏过滤见 settingsGroups 的 NARROW_HIDDEN。
   *
   * 走 mb-nav 事件而不是直接 setNav：settings 与 state.mjs 互相 import 会成环
   * （state.mjs 的 settings 分支调 openSettings），事件是本站既有的解环手法。
   */
  $('meSetEntry')?.addEventListener('click', () => {
    document.dispatchEvent(new CustomEvent('mb-nav', { detail: { nav: 'settings' } }));
  });
  /*
   * 右栏「快捷入口」（2026-12-02 P2）：落到对应的设置分节。
   * 桌面左栏是一级栏 —— 光调 openSettings 只换右主区、左栏还亮「我的」，看着像没切过去。
   * 所以先把分节写进 S.settingsSection，再派一次换栏（mobile.mjs 的 mb-nav 监听
   * 在桌面上同样生效，它转成 setNav('settings')，state 的 settings 分支会读这个分节）。
   * 原先只有 da 一条（#meDevMore「在设置里管理」），P2 起三条一个口子。
   */
  for (const el of $('settingsView')?.querySelectorAll('[data-me-go]') ?? []) {
    el.addEventListener('click', () => {
      S.settingsSection = el.dataset.meGo;
      document.dispatchEvent(new CustomEvent('mb-nav', { detail: { nav: 'settings' } }));
    });
  }
  /*
   * 兜底：正常进不到这个分支（面板门前移到登录页，见 auth.mjs 的 wantsPanelHtml），
   * 万一从令牌通道挤进来，至少给一条出路 —— 别再摆一段讲实现细节的说明。
   */
  $('meGoLogin')?.addEventListener('click', () => location.reload());
  // 修改密码（2026-11-10）：只发起，表单与提交在 openPasswordDialog（模块级，见文件尾）
  const goPwd = () => void openPasswordDialog();
  $('mePassword')?.addEventListener('click', goPwd);
  $('mePassword')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      goPwd();
    }
  });
}

/* ---------------------------------------------------------------- 我的 › 个人资料 */

/*
 * 「我的 › 个人资料」子页（2026-11-17 用户："手机端点击头像跳转到个人详情页，
 * 在个人详情页可以修改昵称。这个页面点击昵称弹窗修改的方式去掉"）。
 *
 * 头像在「我的」页整颗可点（#meProfileOpen），进这一页；点昵称行 → 跳转独立的
 * 「更改昵称」页（openNickEdit，主流做法），不再行内编辑、更不走 askText 弹窗。
 * 只手机端有入口 —— 桌面「我的」页的铅笔/弹窗照旧，本页不会在桌面出现。
 *
 * 三级历史栈，每层"一格一类"互斥替换（各自收自己那一格，同 mbDetail 的规矩）：
 *   [我的] → [个人资料 mbMeProfile] → [更改昵称 mbNickEdit]
 *   · 手势/返回键退当前那格；页内 ‹ / Esc 走各自的 close*；
 *   · mobile.mjs 对 body.mb-me-profile / mb-me-nickedit 放行
 *     （Esc 派 *-leave、popstate 不抢），渲染模块不反向 import。
 */
let meProfileOpen = false;
let meProfilePopping = false;

function openMeProfile() {
  const id = meIdentity();
  const { isUser, nick, phoneText } = id;
  meProfileOpen = true;
  nickEditOpen = false; // 重画 = 编辑页已收，别让旧开关残留（换栏后回「我的」也要干净）
  document.body.classList.remove('mb-me-set', 'mb-me-nickedit');
  document.body.classList.add('mb-me-profile');
  $('settingsView').innerHTML = `
    <header class="me-set-nav">
      <button type="button" class="me-set-back" id="meProfileBack" aria-label="返回">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg>
      </button>
      <span class="me-set-title">个人资料</span>
      <span aria-hidden="true"></span>
    </header>
    <div class="detail-body me-body">
      <!-- 只留昵称 + 手机号两行（2026-11-17 用户："这个页面太复杂了，显示两个就行"）：
           头像 hero 那块整段删掉，名字和手机号在清单里各占一行，信息不重复。 -->
      <section class="set-sec me-pf-sec">
        <div class="me-one-box">
          ${
            isUser
              ? `<div class="me-kv pf-nick-row" id="pfNickRow" role="button" tabindex="0">
                   <span class="me-k">昵称</span>
                   <span class="me-v" id="pfNickVal">${nick ? esc(nick) : '未设置'}</span>
                   <i class="me-chevron" aria-hidden="true">›</i>
                 </div>`
              : ''
          }
          <div class="me-kv me-pf-ro">
            <span class="me-k">手机号</span>
            <span class="me-v">${esc(phoneText)}</span>
          </div>
        </div>
      </section>
    </div>`;
  /* 当前格已带资料/编辑标记就复用，不重压（含时序坑：从编辑页保存返回时 history.back()
     异步未落地，此刻 state 还是 mbNickEdit，若只看 mbMeProfile 会误判再压一格 → 幽灵格）。*/
  if (!history.state?.mbMeProfile && !history.state?.mbNickEdit) history.pushState({ mbMeProfile: 1 }, '');
  $('meProfileBack')?.addEventListener('click', () => void closeMeProfile(false));
  wireNickRow(id);
}

/*
 * 昵称行 → 独立「更改昵称」页（2026-11-17 用户二次拍板："参考主流的个人资料页，
 * 点击昵称，跳转到更改昵称的页面进行更改"）—— 从行内编辑改成整页跳转：
 *   · 行本身仍是 .me-kv 清单样式 + chevron，点击 / Enter / 空格进 openNickEdit；
 *   · 保存口径与桌面弹窗共用 cleanNick / persistNick（单点，别抄第二份）。
 */
function wireNickRow(id) {
  const row = $('pfNickRow');
  if (!row || !id.isUser) return;
  row.addEventListener('click', () => openNickEdit(id));
  row.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openNickEdit(id); }
  });
}

/*
 * 「更改昵称」全屏子页（主流设置页同款）：‹ 返回 + 居中标题 + 右上角「保存」，
 * 中间一条输入框 + 一行说明；留空 = 清除昵称（界面退回手机号）。
 *
 * 三级历史栈的第三格：
 *   [我的] → [个人资料 mbMeProfile] → [更改昵称 mbNickEdit]
 * 进页 pushState({mbNickEdit:1})，并摘掉 mb-me-profile —— 视觉层每层互斥替换
 * （与 me-set / me-profile 一样"一层一格一类"），返回/保存都 closeNickEdit
 * 退这一格、重画个人资料页。
 */
let nickEditOpen = false;
let nickEditPopping = false;

function openNickEdit(id) {
  if (!id.isUser) return;
  nickEditOpen = true;
  document.body.classList.remove('mb-me-profile', 'mb-me-set');
  document.body.classList.add('mb-me-nickedit');
  $('settingsView').innerHTML = `
    <header class="me-set-nav me-set-nav-ne">
      <button type="button" class="me-set-back" id="nickEditBack" aria-label="返回">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg>
      </button>
      <span class="me-set-title">更改昵称</span>
      <button type="button" class="me-nick-save" id="nickEditSave">保存</button>
    </header>
    <div class="detail-body me-body">
      <section class="set-sec ne-sec">
        <div class="ne-box">
          <input type="text" class="ne-input" id="nickEditInput" maxlength="40" value="${esc(id.nick)}" placeholder="请输入昵称" aria-label="昵称" />
        </div>
        <p class="ne-hint">昵称是全端的显示名：通讯录、聊天署名、派活选人都会用它。最多 20 个字，留空即清除。</p>
      </section>
    </div>`;
  if (!history.state?.mbNickEdit) history.pushState({ mbNickEdit: 1 }, '');
  $('nickEditBack')?.addEventListener('click', () => void closeNickEdit(false));
  const input = $('nickEditInput');
  const save = async () => {
    const t = cleanNick(input?.value);
    if (t === null) return;
    try {
      if (!(await persistNick(t))) return;
      toast(t ? '昵称已保存' : '昵称已清除');
      void closeNickEdit(false); // 退回个人资料页（它重画时读到新昵称）
    } catch (e) { toast(e.message, 'error'); }
  };
  $('nickEditSave')?.addEventListener('click', () => void save());
  input?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); void save(); }
  });
  requestAnimationFrame(() => { input?.focus(); input?.select(); });
}

/** 收「更改昵称」页回个人资料页：alreadyPopped = 手势/返回键的 popstate 已退过格 */
async function closeNickEdit(alreadyPopped) {
  if (!nickEditOpen) return;
  nickEditOpen = false;
  document.body.classList.remove('mb-me-nickedit');
  if (!alreadyPopped && history.state?.mbNickEdit) {
    nickEditPopping = true;
    history.back();
  }
  // 重画个人资料页：persistNick 已同步新昵称，头像首字 / 大名字 / 昵称行一起刷新
  await openMeProfile();
}

/** 收个人详情页回「我的」：alreadyPopped = 手势/返回键的 popstate 已替我们退过格 */
async function closeMeProfile(alreadyPopped) {
  if (!meProfileOpen) return;
  meProfileOpen = false;
  document.body.classList.remove('mb-me-profile');
  if (!alreadyPopped && history.state?.mbMeProfile) {
    meProfilePopping = true;
    history.back();
  }
  await openMe();
}

window.addEventListener('popstate', () => {
  if (meProfilePopping) { meProfilePopping = false; return; }
  // 退格后仍落在个人资料页这一格 = 从更内层的「更改昵称」页退回来；
  // 那格由 nickEdit 自己收并重画本页，这里别把自己也收掉直接回「我的」。
  if (history.state?.mbMeProfile) return;
  if (meProfileOpen && document.body.classList.contains('mb-me-profile')) void closeMeProfile(true);
});
document.addEventListener('mb-me-profile-leave', () => void closeMeProfile(false));

window.addEventListener('popstate', () => {
  if (nickEditPopping) { nickEditPopping = false; return; }
  if (nickEditOpen && document.body.classList.contains('mb-me-nickedit')) void closeNickEdit(true);
});
document.addEventListener('mb-me-nickedit-leave', () => void closeNickEdit(false));

/* 返回键层级：更改昵称 > 个人资料 > 设置 >「我的」（level 越大越靠内，先被收） */
registerLayer({
  name: 'me-profile',
  level: 55,
  cell: 'mbMeProfile',
  active: () => document.body.classList.contains('mb-me-profile'),
  close: () => void closeMeProfile(true),
});
registerLayer({
  name: 'nick-edit',
  level: 56,
  cell: 'mbNickEdit',
  active: () => document.body.classList.contains('mb-me-nickedit'),
  close: () => void closeNickEdit(true),
});

/* ------------------------------------------------- 偏好设置 › 缓存（仅手机） */

/**
 * 手机偏好页底部的「缓存」块（2026-12-02 从已撤的「我的 › 设置」子页搬来）。
 *
 * 只在窄屏画：手机上页面资源走 Service Worker 缓存，改完前端可能"看着没变"，
 * 这里给一个明确的清缓存重载口。桌面走 /api/web-version 指纹，刷新即新 ——
 * 那块在桌面上只是噪音，所以不进桌面的 DOM。
 */
function phoneCacheBlock() {
  return `
    <section class="set-sec">
      <div class="set-head"><b>缓存</b><span class="set-tag" title="只影响这台手机上的页面资源">仅此手机</span></div>
      <div class="me-dev-box">
        <button type="button" class="me-kv me-cache-row" id="meClearCache">
          <span class="me-k">清除页面缓存</span>
          <span class="me-v" id="meCacheHint">计算中…</span>
          <i class="me-chevron" aria-hidden="true">›</i>
        </button>
      </div>
      <div class="set-box">
        <div class="set-row"><p class="hint">改完前端在手机上没看到变化时点这里：清掉缓存的页面资源，重载即最新版。登录状态与数据不受影响。</p></div>
      </div>
    </section>`;
}

/*
 * 清除缓存行的接线（2026-11-06 建，2026-12-02 随块搬到偏好设置）：
 * 进页先异步算一遍 bandi-static-* 缓存体积亮在行尾；
 * 点击 → confirmDo → 清掉全部 Cache Storage + 注销 Service Worker → location.reload()。
 * 注销而不是只删缓存：SW 注销后这次重载直连网络，index.html 会重新注册出
 * 一个"只装新文件"的 SW —— 相当于把"杀 App 重开"压进一个按钮里。
 * 任何一步失败都不拦重载（清不掉就硬刷，网络优先的 SW 本来也会拿新文件）。
 */
function wireCacheRow() {
  const cacheRow = $('meClearCache');
  if (!cacheRow) return;
  const hint = $('meCacheHint');
  const fmtBytes = (n) =>
    n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.ceil(n / 1024))} KB`;
  const hasCaches = 'caches' in window;
  (async () => {
    /*
     * 没有 caches = 非安全上下文（手机走 http://192.168.5.x 明文 HTTP，Cache Storage /
     * Service Worker 这对安全上下文专属 API 浏览器不给）。没有 SW 就没有 SW 缓存，
     * 页面资源每次都从服务器现拉 —— 无东西可清，行尾说"无需清除"，下面也不绑点击
     * （2026-11-06 用户看到"不支持"问为什么：那话听着像坏了，其实是"没有缓存"）。
     */
    if (!hasCaches) { hint.textContent = '无需清除'; return; }
    let bytes = 0;
    for (const key of await caches.keys()) {
      const store = await caches.open(key);
      for (const req of await store.keys()) {
        const res = await store.match(req);
        if (res) bytes += (await res.blob()).size;
      }
    }
    hint.textContent = bytes ? fmtBytes(bytes) : '无缓存';
  })().catch(() => { hint.textContent = ''; });
  if (!hasCaches) return;   // 没有可清的东西，这行不是按钮 —— 点了只会空转重载
  cacheRow.addEventListener('click', async () => {
    const ok = await confirmDo(
      '清掉手机上缓存的页面资源，然后重新拉最新版。登录状态和数据不受影响。',
      { ok: '清除并刷新', danger: false },
    );
    if (!ok) return;
    try {
      if ('caches' in window) {
        for (const key of await caches.keys()) await caches.delete(key);
      }
      if (navigator.serviceWorker?.getRegistrations) {
        for (const reg of await navigator.serviceWorker.getRegistrations()) await reg.unregister();
      }
    } catch { /* 清不掉就直接刷 */ }
    location.reload();
  });
}

/* ---------------------------------------------------------------- 设置 */
/**
 * 修改密码（2026-11-10）：「我的 › 修改密码」的表单弹窗。
 *
 * 密码存在**中枢**上（本机不存，见 hub/config.mjs 那段），这里只把三栏输入交给
 * 本机 `POST /api/me/password`，由它转发中枢 `/v1/auth/password`（设备凭据代账号办事）。
 * 成功后只 toast + 关弹窗：本机会话 / 其它已登录设备都不受影响，下次登录用新密码。
 *
 * 弹窗形态照 GitHub 连接那个（`gr-conn-dlg` + wireDialogHead，动态建、关即删）；
 * ⚠️ form **不设** `method='dialog'`（那是 git 弹窗的写法，submit 直接关窗）——
 * 这里回车要走「提交」，由 submit 监听器自己 preventDefault。
 */
function openPasswordDialog() {
  const dlg = document.createElement('dialog');
  dlg.className = 'gr-conn-dlg pw-dlg'; // pw-dlg：标签列钉宽，三栏输入框对齐（style.css 同名规则）
  const form = document.createElement('form');
  form.innerHTML = `
    <b>修改密码</b>
    <div class="gr-dlg-body">
      <div class="gr-dlg-row">
        <span class="row-label">当前密码</span>
        <input id="pwOld" type="password" autocomplete="current-password" />
      </div>
      <div class="gr-dlg-row">
        <span class="row-label">新密码</span>
        <input id="pwNew" type="password" placeholder="至少 8 位" autocomplete="new-password" />
      </div>
      <div class="gr-dlg-row">
        <span class="row-label">确认新密码</span>
        <input id="pwNew2" type="password" autocomplete="new-password" />
      </div>
      <div class="gr-dlg-help">密码存在中枢账号上：改完之后，所有设备下次登录都用新密码；已经登录的设备不受影响。</div>
      <div class="gr-conn-actions">
        <span class="gr-dlg-status" id="pwMsg"></span>
        <button type="submit" class="primary" id="pwSave">确认修改</button>
      </div>
    </div>`;
  dlg.append(form);
  document.body.append(dlg);
  wireDialogHead(form); // 动态建的弹窗自己包一次吸顶头（标题 + ×）
  dlg.addEventListener('close', () => dlg.remove());

  const say = (text, bad = true) => {
    const el = form.querySelector('#pwMsg');
    el.textContent = text;
    el.style.color = bad ? 'var(--bad)' : 'var(--ok)';
  };

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const oldPassword = form.querySelector('#pwOld').value;
    const newPassword = form.querySelector('#pwNew').value;
    if (!oldPassword) return say('先填当前密码');
    if (newPassword.length < 8) return say('新密码至少 8 位');
    if (newPassword.length > 128) return say('新密码最多 128 位');
    if (newPassword !== form.querySelector('#pwNew2').value) return say('两次输入的新密码不一样');
    const btn = form.querySelector('#pwSave');
    btn.disabled = true;
    btn.textContent = '提交中…';
    try {
      await api('/api/me/password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ oldPassword, newPassword }),
      });
      toast('密码已修改，下次登录用新密码');
      dlg.close();
    } catch (err) {
      say(err?.message ?? '改密码没成功');
      btn.disabled = false;
      btn.textContent = '确认修改';
    }
  });

  dlg.showModal();
  setTimeout(() => form.querySelector('#pwOld').focus(), 30);
}

/* ---------------------------------------------------------------- 设置 */

/**
 * 设置左栏那一列分节：**分组版**（2026-10-29 用户定稿："设置页各项乱糟糟的" → 分区）。
 *
 * 2026-12-02：**五组压两组，再把「关于」并进「这台机器」** —— 现在 2 组 4 条。
 * 分组是要帮人少找，不是把 4 个条目切成 5 段 —— 组头比内容还多的时候，
 * 它在制造噪音，不是在组织信息。收口后只剩一条轴：**改这台机器** / **这台机器能做什么**。
 * 「关于」里那些版本 / 机器名 / 实例 / 地址 / 检查更新 / 诊断，全是这个安装的事实，
 * 2026-12-02 一并收进「这台机器」页，不再单列一个低频入口。
 * 顺序 = 左栏顺序；组头在左栏画成灰字分段标题（contacts.mjs 渲染）。
 *
 * 条目形状：`[key, 标题, 副标题, 图标, 搜索关键词]`。
 * 关键词（2026-12-02）只服务页头搜索框：条目少的时候靠标题找很快，但用户想找的
 * 往往是**功能名**而不是菜单名（搜「MCP」「备份」「更新」）。它不参与渲染。
 *
 * 左栏顶上**只写模块名「设置」**，当前是哪个分节写在**右边**的页头里 ——
 * 跟消息/通讯录同一个主从布局（左列是导航，右面是当前页）。
 */
export const SETTINGS_GROUPS = [
  {
    /* 「员工」（2026-12-06 P0 新增）：数字员工的权限与能力。 */
    title: '员工',
    icon: '<circle cx="6" cy="4" r="2"/><path d="M2 10c.7-2.2 2.3-3.5 4-3.5s3.3 1.3 4 3.5"/><path d="M6 8v3M4 11h4"/>',
    items: [
      ['roles', '员工权限', '岗位 · 能力 · 运行钥匙 API', null,
       '员工 权限 岗位 能力 API 运行钥匙 接口'],
    ],
  },
  {
    /* 「本机」（2026-12-02 P1：五组压两组）：这两条改的东西都**只影响这台机器**
       —— 外观存在这个浏览器里，运行时/数据管理动的是这台机上的班底。 */
    title: '本机',
    /* 组头小图标（2026-11-02 用户："加上看看"）：只给组头、单色 currentColor（跟随组头灰）、
       14 viewBox 线性 path —— 条目不加，避免 emoji 墙；组是不可点的分隔标签，图标保持安静。 */
    icon: '<circle cx="5" cy="3.5" r="1.6"/><path d="M2 3.5h1.4M6.6 3.5H12M2 10.5h5.9M11.1 10.5H12"/><circle cx="9.5" cy="10.5" r="1.6"/>',
    items: [
      ['prefs', '偏好设置', '主题与外观', null, '外观 主题 深色 浅色 缓存 网络 镜像 代理'],
      /* 「这台机器」（2026-10-21 用户拍板：与「运行时」合并成一页）——
         2026-11-01 六改：模式卡搬到「手机连接」页（切档不用跨页），这页只剩设备 + 数据管理。
         总机/分机角色已于 2026-11-09 随多机节点子系统删除；这里只留本机信息与数据管理。
         ⚠️ 2026-12-03 用户推翻"合并"：「把运行时单独拉出来作为设置的一个子菜单」——
         这台机器只讲**机器的只读事实**（版本 / 系统 / 机器名 / 地址）与维护动作（日志 /
         诊断 / 远程连接 / 数据备份）；运行时（装了哪些 agent CLI、接没接、什么版本）
         自己一页，见下面 'runtimes'。key 从原来的 'runtimes' 让给运行时页，本页改用
         'machine'（旧深链接 `section:'machine'` 语义正好一致）。 */
      ['machine', '这台机器', '版本 · 系统 · 数据管理', null,
       '版本 系统 机器名 实例 服务地址 数据 备份 快照 导出 导入 远程连接 关于 检查更新 升级 诊断 日志 产品'],
      /* 「运行时」单列一节（2026-12-03 用户："把运行时单独拉出来作为设置的一个子菜单"）。
         它原来夹在「这台机器」中间：翻机器信息被一排开关挡着，改运行时又要先滚过三块只读卡。
         现在两者各说各的 —— 机器是"这台机器是什么"，运行时是"这台机器能干活的东西"。
         聊天气泡里那句「设置 → 运行时」的链接（data-goto-runtimes）落的就是这一页。 */
      ['runtimes', '运行时', '本机的 agent CLI', null,
       '运行时 Claude Codex CLI 接入 识别 版本 模型 agent'],
    ],
  },
  {
    /* 「扩展与账号」（2026-12-02 P1）：
       · 扩展 = 插件 + 连接器（2026-12-02 合成一页两段，左栏只占一行）；
       · 审计日志 = 谁在什么时候做了什么（原「会话与审计」；「我的会话」2026-12-07 下线）。 */
    title: '扩展与账号',
    icon: '<path d="M7 1.8l1.3 3.9L12.2 7 8.3 8.3 7 12.2 5.7 8.3 1.8 7l3.9-1.3z"/>',
    items: [
      /* 插件与连接器的差别是**数据模型**（界面插件/独立软件 vs MCP 来源），一页两段就够，
         不必占两行 —— 两行的时候组头比内容还多，看着像没整理完。 */
      ['extensions', '扩展', '插件 · 连接器', null, '插件 连接器 MCP 宝螺 软件 安装 导入'],
      /* 只剩审计日志；「我的会话」2026-12-07 下线。手机不列（NARROW_HIDDEN）。 */
      ['security', '审计日志', '谁在什么时候做了什么', null, '安全 审计 日志'],
      /* 「技能」不单独成节（2026-11-22 用户拍板）：
         「skill 只是一个过渡期的产品，早晚会被淘汰掉……不需要显示这个模块，主要是以专家的
           方式体现。我需要某个 skill 的能力，直接在对话窗口让某个专家挂上，不再需要从一个
           单独的入口来操作。」
         「代码托管」「远程连接」同理在「工作台 → 研发」（2026-10-26）。
         ⚠️ 别再把这些入口加回来。 */
    ],
  },
  /* 「关于」这一行 2026-12-02 撤掉了：版本 / 机器名 / 实例 / 服务地址 / 检查更新
     全部并进「这台机器」页（connectors.mjs renderDeviceList 的「本机信息」卡）。
     左栏不再有低频的第二个入口，机器的事只在一处说。
     2026-12-04：「维护与诊断」（日志目录 / 诊断信息）按用户拍板整节撤掉，别加回来。 */
];

/*
 * 「代码托管」「远程连接」**不再列在设置左栏**（2026-10-26 用户："设置里的代码托管和远程连接入口去掉"），
 * 入口统一在「工作台 → 研发」区（见 experts.mjs 的 DEV_TILES）。
 * ⚠️ 同日二改：它们**连渲染也搬走了**（各自成了工作台的整页，`openRemotePage` /
 *    `openCodeRepoPage`），这里只是"不再列出"—— 老位置 `openSettings('code' / 'remote')`
 *    在函数开头一律转发，别在这儿再加渲染分支（会画出第二个宿主）。
 *
 * 已搬走、不再出现在这里的：数据管理（2026-10-29 起 = 「这台机器」页底部的一个区，machine.mjs
 * renderBackupSection）、飞书（2026-10-29 起 = 员工详情 › 配置 tab › 「飞书」子页，chat.mjs
 * mountFeishuPanel）。`openSettings` 里留着对应 section 的旧路由转发，别删。

/**
 * 当前身份能看到的设置分节（**平铺**）：openSettings 的兜底判断用这一份。
 * 登录即全权（2026-11-07），只有这一份清单 —— 手机设备那套受限子集随设备令牌退场。
 *
 * `includeHidden`（2026-12-03）：手机左栏隐藏的分节（NARROW_HIDDEN）**不是没权限**，
 * 只是不列出来 —— 深链接仍要能打开。openSettings 用 includeHidden:true 做路由白名单，
 * 否则聊天气泡里那句「设置 → 运行时」在手机上会被兜底甩到「偏好设置」。
 */
export function settingsSections({ includeHidden = false } = {}) {
  return settingsGroups({ includeHidden }).flatMap((g) => g.items);
}

/*
 * 窄屏（手机）不列的分节（2026-12-02 P0）。
 *
 * 背景：手机上原先根本没有这套设置页的入口 —— 「我的 → 设置」进的是 openMeSet
 * 那个另造的子页（机器 / 缓存 / 退出）。现在入口归一到这一套，于是"哪些条目该给手机"
 * 必须在**同一份清单**里表达，而不是再维护第二套页面。
 *
 * 判据：重管理动作（坐电脑上做的事）。审计日志是管理员翻记录用的，手机上既不顺手
 * 也没有场景。数据备份不是整节隐藏，而是页内裁块（connectors.mjs 的 renderDeviceList
 * 按窄屏跳过）—— 它的入口和数据都还在「这台机器」页里；「本机信息」只读卡手机照画，
 * 它只是信息，没有要动手的地方。
 *
 * 「运行时」2026-12-03 单列成页后也进这份名单：它是装/接/换版本的重管理，跟数据备份
 * 同一档。深链接（聊天气泡的「设置 → 运行时」）照样能打开那页，只是手机左栏不多一行。
 */
const NARROW_HIDDEN = new Set(['security', 'runtimes']);

/**
 * 左栏分组渲染用：`[{title, items}]`。
 * 组内顺序即左栏顺序，`settingsSections()` 就是把它拍平的，两份永远同源。
 * 窄屏在这里就滤好：调用方（contacts.mjs 的左栏 / openSettings 的兜底）都不用各自再判一次。
 */
export function settingsGroups({ includeHidden = false } = {}) {
  if (!document.body.classList.contains('mb-narrow')) return SETTINGS_GROUPS;
  return SETTINGS_GROUPS
    .map((g) => ({ ...g, items: g.items.filter(([k]) => includeHidden || !NARROW_HIDDEN.has(k)) }))
    .filter((g) => g.items.length);
}



/*
 * 返回键：设置页的上一层是「我的」（2026-12-02 归一后）。
 *
 * 手机上从「我的」点进设置，系统返回键该回「我的」。不登记的话，navstack 落到兜底规则
 * ——"非首页 tab 回工作台"（mobile.mjs 的 registerHomeUp('plugins')），人会从设置直接
 * 跳到工作台，等于回来的路不对。
 *
 * 走事件而不是 import setNav：settings.mjs 与 state.mjs 互相 import 会成环
 * （state.mjs 的 settings 分支调 openSettings），mb-nav 是本站既有的解环手法。
 * curView() 取 S.route.view，openSettings 里的 setRoute('settings', …) 正好对上。
 * 桌面上没有系统返回键，这条只在手机壳里生效。
 */
registerUp('settings', () => {
  document.dispatchEvent(new CustomEvent('mb-nav', { detail: { nav: 'me' } }));
});

/* ---------------------------------------------------------------- 员工权限 */

/**
 * 「员工权限」页（2026-12-06）：左列员工，右侧能力清单 + API 路径查询。
 *
 * 为什么不做"权限编辑器"：岗位权限是 roles.mjs 内置常量（PERMISSIONS + ROLES），
 * 改了要发版，前端没有写接口。这页就是只读矩阵 —— 一眼看见"嘉辉能干什么、贺韬能干什么"，
 * 够了。用户要改权限改岗位还是去专家库 / 员工详情。
 */
export async function renderRolesPage() {
  const host = $('settingsView');
  if (!host) return;
  host.innerHTML = '';

  host.innerHTML = `
    <div class="mb-role-wrap">
      <div class="mb-role-left">
        <input type="search" id="mbRoleSearch" placeholder="搜员工 / 岗位 / 能力" />
        <div id="mbRoleList"></div>
      </div>
      <div class="mb-role-right" id="mbRoleDetail">
        <div class="mb-empty">左边点一个员工，看他的能力清单和 API 权限</div>
      </div>
    </div>
  `;

  const listEl = $('mbRoleList');
  const detailEl = $('mbRoleDetail');
  const searchEl = $('mbRoleSearch');

  // 拉数据
  let personas = [];
  let roles = [];
  let perms = {};
  let apis = [];
  try {
    /*
     * 花名册走 /api/state（2026-12-06）：平台**没有** GET /api/personas 列表口 ——
     * 只有 /api/personas/:id 详情与 POST 建人，正源是 state.personas
     * （route-policy 的 state.read 注释也写着"PM 先读 /api/state，别找 /api/personas"）。
     * 岗位 / 权限另有细口；/api/roles 自 2026-12-06 起返回裸数组，
     * 老服务返回 {roles, permissions} —— 两种形状都认（前端可能先于服务端刷新）。
     */
    const [state, roleRows, permMap, runtimeApis] = await Promise.all([
      api('/api/state'),
      api('/api/roles'),
      api('/api/permissions'),
      api('/api/routes/runtime'),
    ]);
    personas = state.personas ?? [];
    roles = Array.isArray(roleRows) ? roleRows : (roleRows?.roles ?? []);
    perms = permMap ?? roleRows?.permissions ?? {};
    apis = runtimeApis ?? [];
  } catch (err) {
    listEl.innerHTML = `<div class="mb-empty">加载失败：${err?.message ?? '接口挂了'}</div>`;
    return;
  }

  // 岗位 map
  const roleMap = Object.fromEntries(roles.map((r) => [r.key, r]));

  function renderList(filter = '') {
    const kw = filter.trim().toLowerCase();
    const filtered = personas.filter((p) => {
      if (!kw) return true;
      const hay = `${p.name} ${p.roleKey} ${(roleMap[p.roleKey]?.name ?? '')} ${(roleMap[p.roleKey]?.permissions ?? []).join(' ')}`.toLowerCase();
      return hay.includes(kw);
    });
    listEl.innerHTML = filtered.map((p) => {
      const role = roleMap[p.roleKey];
      // 2026-12-07 用户：左列只留姓名 + 岗位，能力标签不再铺在列表里（右侧详情已经列全）。
      return `
        <div class="mb-role-item" data-id="${p.id}">
          <div class="mb-role-name">${esc(p.name)}</div>
          <div class="mb-role-sub">${esc(role?.name ?? p.roleKey ?? '')}</div>
        </div>
      `;
    }).join('') || '<div class="mb-empty">没匹配的员工</div>';

    // 点选
    listEl.querySelectorAll('.mb-role-item').forEach((el) => {
      el.addEventListener('click', () => {
        listEl.querySelectorAll('.mb-role-item.active').forEach((x) => x.classList.remove('active'));
        el.classList.add('active');
        renderDetail(el.dataset.id);
      });
    });
  }

  function renderDetail(id) {
    const p = personas.find((x) => x.id === id);
    if (!p) { detailEl.innerHTML = '<div class="mb-empty">员工不存在</div>'; return; }
    const role = roleMap[p.roleKey];
    const permKeys = role?.permissions ?? [];

    // 按权限分组的 API
    const permApis = permKeys.map((k) => ({ key: k, label: perms[k] ?? k, apis: [] }));

    // 通用能力（所有人）
    const commonApis = [
      { call: 'GET /api/state', note: '台账全量' },
      { call: 'GET /api/projects', note: '项目 brief' },
      { call: 'GET /api/tasks', note: '全部任务卡' },
      { call: 'GET /api/runtimes', note: '运行时状态' },
      { call: 'PATCH /api/projects/tasks/{id}', note: '改自己建的卡' },
      { call: 'POST /api/projects/tasks/{id}/pr', note: '关联 / 刷新 / 建 PR' },
      { call: 'POST /api/agent/gate', note: '跑全量闸门' },
      { call: 'POST /api/agent/files', note: '发文件进聊天' },
      { call: 'GET /api/personas/{id}/notes', note: '查经验簿' },
      { call: 'GET /api/personas/{id}/facts', note: '查事实层' },
    ];

    // PM 额外
    let pmApis = [];
    if (permKeys.includes('card.create')) {
      pmApis = [
        { call: 'POST /api/agent/cards', note: '建卡' },
        { call: 'POST /api/agent/cards/batch', note: '批量建卡' },
      ];
    }
    // repo-keeper 额外
    let repoApis = [];
    if (permKeys.includes('repo.deliver')) {
      repoApis = [
        { call: 'POST /api/agent/deliver', note: '交付：提交→推送→开 PR' },
      ];
    }

    const section = (title, items) => items.length ? `
      <div class="mb-role-section">
        <div class="mb-role-section-title">${title}</div>
        ${items.map((a) => `
          <div class="mb-role-api">
            <code>${esc(a.call)}</code>
            <span class="mb-role-api-note">${esc(a.note ?? '')}</span>
          </div>
        `).join('')}
      </div>
    ` : '';

    detailEl.innerHTML = `
      <div class="mb-role-head">
        <div class="mb-role-head-name">${esc(p.name)}</div>
        <div class="mb-role-head-role">${esc(role?.name ?? '')}</div>
        ${permKeys.length
          ? `<div class="mb-role-head-perms">${permKeys.map((k) => `<span class="mb-role-perm-chip">${esc(perms[k] ?? k)}</span>`).join('')}</div>`
          : '<div class="mb-role-head-perms mb-muted">岗位无额外权限</div>'}
      </div>
      ${section('通用能力（所有人）', commonApis)}
      ${permKeys.includes('card.create') ? section('PM 专属', pmApis) : ''}
      ${permKeys.includes('repo.deliver') ? section('仓库专属', repoApis) : ''}
    `;
  }

  // 搜索
  searchEl?.addEventListener('input', (e) => renderList(e.target.value));

  renderList();
}

export function openSettings(section) {
  /* 旧路由兼容（2026-12-03 反转）：以前「这台机器」的 key 是 'runtimes'（它当年就是
     运行时页），运行时拆出去之后 'runtimes' 归**运行时页**，这台机器改用 'machine'。
     老版本存下的 `section:'machine'` 语义正好一致，不用转。 */
  /*
   * 旧路由兼容：「关于」2026-12-02 起整页并入「这台机器」（左栏不再有这一行）。
   * 两处都要转：显式传进来的深链接，以及刷新后从 S.settingsSection 恢复出来的旧值
   * —— 只转前者的话，老用户一刷新就会被下面的 allowed 兜底甩到「偏好设置」。
   * 2026-12-03：目标从 'runtimes' 改成 'machine' —— 版本 / 机器名 / 诊断都在那页。
   */
  if (section === 'about') section = 'machine';
  if (S.settingsSection === 'about') S.settingsSection = 'machine';
  /* 旧路由兼容：「数据管理」2026-10-29 起是「这台机器」页底部的一个区，不再是分节 */
  if (section === 'backup') section = 'machine';
  /*
   * 旧路由兼容：「插件」「连接器」2026-12-02 起是「扩展」页的两段（P1）——
   * 老深链接、存下的 S.settingsSection、别处残留的调用都先落到段上再进页，
   * 不然 allowed 里找不到这两个 key，会被兜底甩到第一项（偏好设置），
   * 用户点"连接器"却看到主题开关。
   */
  if (section === 'plugins' || section === 'connectors') {
    S.extSeg = section;
    section = 'extensions';
  }
  /*
   * 「代码托管」「远程连接」已经搬成**工作台研发区的独立整页**（2026-10-26 二改）：
   * 它们不再是设置的分节，直接转发过去。
   * 这里必须**在切设置页之前**拦：老位置（历史深链接、刷新恢复存下的 section、
   * 别处残留的 openSettings('remote')）先画一遍设置页再跳，会闪一下、且左栏乱。
   */
  if (section === 'code') return openCodeRepoPage();
  if (section === 'remote') return openRemotePage();
  /*
   * 分节收敛（2026-10-28）：深链接、刷新恢复存下的 `S.settingsSection`、或别处残留的
   * openSettings('skills') 都可能指到**当前身份碰不到**的分节。设备形态不收敛的话，
   * 会画出一个每行都 403 的设置页 —— 所以按 `settingsSections()` 兜到第一个可用分节。
   */
  const allowed = settingsSections({ includeHidden: true });   // 手机隐藏 ≠ 打不开（见函数注释）
  const want = section || S.settingsSection || 'prefs';
  section = allowed.some(([k]) => k === want) ? want : allowed[0][0];
  setRoute('settings', { section });
  S.settingsSection = section;
  setPluginRerender(null);   // 换分节 = 换宿主：面板表单提交后的重画别再指回上一页
  showView('settings');
  /* 左栏顶上只写「设置」：这一列本身就是设置的分节列表，当前分节是右边的页面标题。
     2026-10-19 用户截图：「这个二级标题应该放在右边」—— 之前写成「设置 › 偏好设置」，
     等于把右边页面的标题挂在左边的列表头上，切换分节时左栏标题跟着跳，列表反而不像导航了。 */
  setListTitle('设置');
  renderList();
  if (S.settingsSection === 'machine') return renderMachinePage();
  if (S.settingsSection === 'runtimes') return renderRuntimePage();
  if (S.settingsSection === 'extensions') return renderExtensions();
  /* 老分节名仍兜底：深链接被 openSettings 转成 extensions 了，但 repaintExtensions 等
     内部调用可能还拿着旧的 S.settingsSection（例如从详情弹窗回来的那次重画） */
  if (S.settingsSection === 'plugins') return renderPlugins();
  if (S.settingsSection === 'connectors') return renderConnectors();
  if (S.settingsSection === 'skills') return renderSkillCards();
  if (S.settingsSection === 'security') return renderSecurity();
  if (S.settingsSection === 'roles') return renderRolesPage();
  if (S.settingsSection !== 'prefs') return;

  /*
   * 窄屏与桌面共用这一页（2026-12-02 P0：手机不再另造「我的 › 设置」子页）。
   * 两处必须分叉，各有一条硬理由：
   *   · 主题档位 —— 手机只有两档（2026-11-17 拍板砍「跟随系统」）：原生壳把 WebView 的
   *     prefers-color-scheme 用 uiMode 钉死成上次主题，system 档读它就成了自锁环
   *     （选了跟随系统反而是深色）。桌面三档不变。
   *   · 缓存块 —— 只有手机有 Service Worker 缓存要清；桌面靠 /api/web-version 指纹，
   *     刷新即新，这一块在桌面上是噪音。
   */
  const narrow = document.body.classList.contains('mb-narrow');
  const opts = narrow
    ? [['light', '浅色'], ['dark', '深色']]
    : [['light', '浅色'], ['dark', '深色'], ['system', '跟随系统']];
  $('settingsView').innerHTML = `
    ${headRow('<b>偏好设置</b>')}
    <div class="detail-body">
      <section class="set-sec">
        <div class="set-head"><b>外观</b></div>
        <div class="set-box">
          <div class="set-row">
            <span class="set-label">主题</span>
            <div class="seg" id="themeSeg">
              ${opts
                .map(
                  ([v, label]) =>
                    `<button data-theme-opt="${v}" class="${S.theme === v ? 'on' : ''}">${label}</button>`,
                )
                .join('')}
            </div>
          </div>
        </div>
      </section>
      <div id="netSecHost"></div>
      ${narrow ? phoneCacheBlock() : ''}
    </div>`;

  $('themeSeg').querySelectorAll('[data-theme-opt]').forEach((el) => {
    el.onclick = () => setTheme(el.dataset.themeOpt);
  });
  loadPrefsExtras().catch(() => {}); // 偏好里要问服务端的两项（都存在 config.json，跟设备走）
  if (narrow) wireCacheRow();        // 手机独有的缓存块（桌面上没有这个节点，不调用）
}

/*
 * 服务端那项偏好（2026-12-05 起只管国内镜像；原来是"镜像 + 回复风格"两项一起画）：
 *
 *   · 网络 › 国内镜像 —— 与「外观」同属"这台机器怎么用"，所以紧跟其后。
 *     真源在 config.json 的 mirrorFirst，管住**所有出网下载**（外部件安装/更新/查版本、
 *     班底自身更新）。插件页头部那颗旧开关 2026-12-01 晚撤掉了：要进"设置 › 插件"
 *     才看得见，还管不到下安装包，且两处状态会打架。
 *
 * 回复风格 2026-12-05 撤掉：不再让用户选，全员固定「言简意赅」（服务端派活时
 * 恒注入 my-adhd-caveman 技能），设置页不再渲染、API 也不再收发这个字段。
 */
async function loadPrefsExtras() {
  const netHost = $('netSecHost');
  if (!netHost) return;
  let data = null;
  try {
    data = await api('/api/prefs');
  } catch (e) {
    netHost.innerHTML = `<section class="set-sec"><div class="set-box"><div class="empty">${failHtml(e)}</div></div></section>`;
    return;
  }

  const on = data?.mirrorFirst === true;
  netHost.innerHTML = `
    <section class="set-sec">
      <div class="set-head"><b>网络</b></div>
      <div class="set-box">
        <div class="set-row">
          <span class="set-label">国内镜像</span>
          <label class="switch" title="开启后下载优先走国内镜像"><input type="checkbox" id="mirrorSw"${on ? ' checked' : ''} /><span></span></label>
        </div>
        <div class="set-row"><p class="hint">开启后，插件软件包与班底自身更新都优先走国内镜像（gh-proxy），失败自动回退直连；关掉则先直连、卡住才换镜像。</p></div>
      </div>
    </section>`;
  const sw = $('mirrorSw');
  if (sw) {
    sw.onchange = async () => {
      const want = sw.checked;
      try {
        const r = await api('/api/prefs', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ mirrorFirst: want }),
        });
        const real = r?.mirrorFirst === true;
        if (sw.checked !== real) sw.checked = real;   // 以服务端存下的为准
        toast(real ? '已开启：下载优先走国内镜像。' : '已关闭：下载优先直连 GitHub。');
      } catch (err) {
        sw.checked = !want;   // 没存上就拨回去
        toast(err.message, 'error');
      }
    };
  }
}




/* ---------------------------------------------------------------- 飞书（已迁走） */

/* 2026-10-29 用户定稿：飞书从「设置」搬进员工详情 › 配置 tab › 「飞书」子页，
 * 改成员工级 —— 一个数字员工对应一个飞书自建应用（自己的 App ID / Secret、
 * 自己的长连接通道、自己的白名单）。表单渲染在 chat.mjs 的 mountFeishuPanel。 */

/* ---------------------------------------------------- 退出登录（账号口径单点） */
/**
 * 退出登录（2026-11-07 从 useradmin.mjs 并入 —— 那一页删了）：删掉服务端那张会话票 +
 * **清掉两张 Cookie（登录票与访问令牌）**，然后整页重载。为什么要连令牌一起清：
 * 令牌 Cookie 一年有效，握着它的浏览器被"令牌优先"永远放进面板，只清会话票退了个寂寞。
 * 为什么是 location.reload()：重载走服务端的闸，由它决定给登录页还是面板。
 */
async function logout() {
  /*
   * 文案（2026-11-07 手机实机截图，用户定稿）：「是否确认退出当前账号？」——
   * 一句话问完，不再解释登录票/访问令牌怎么清；`big` 把两颗按钮抬到拇指档。
   */
  const ok = await confirmDo('是否确认退出当前账号？', {
    title: '退出登录',
    ok: '退出',
    big: true,
  });
  if (!ok) return;
  try {
    await api('/api/logout', { method: 'POST' });
  } catch (e) {
    // 401 = 服务端本来就认不出这张票了，等同于退出成功；其它失败要说出来并停在原地
    if (e?.status !== 401) {
      toast(e?.message ?? '退出失败', 'error');
      return;
    }
  }
  /*
   * 壳里退出（2026-11-07 用户：「点击退出按钮，退出到最开始的登录页」）：面板自己的
   * 登录页对壳没有意义 —— 机器会话上面 /api/logout 已清，这里把人交回壳：
   *   · 原生壳 → BandiShell.onLoggedOut()：原生清中枢会话与 Cookie，回登录页；
   *   · 旧 Tauri 壳 → 启动页 #bandi-bye 意图（launcher.js boot 清中枢会话）。
   * 浏览器 / PWA 维持原样：重载走服务端的闸。
   *
   * ⚠️ 壳对象**必须在这里重新取**：`nativeShell` 是 openMe() 里的局部 const（见上），
   * 而 logout() 是从 useradmin.mjs 并进来的**模块级**函数 —— 原先直接引用它，
   * 严格模式下就是 `ReferenceError: nativeShell is not defined`：
   * /api/logout 已经执行（会话真删了）、页面却没跳，用户看到的就是
   * 「点击退出没有反应」（2026-11-07 实报）。桌面浏览器同样会走到这行，一并中。
   */
  const nativeShell = typeof window.BandiShell !== 'undefined' ? window.BandiShell : null;
  if (nativeShell) {
    try {
      nativeShell.onLoggedOut();
      return;
    } catch {
      /* 桥调用失败（壳版本老 / 方法没实现）→ 落到下面的重载，别把人卡在原地 */
    }
  }
  const shellHome = window.__BANDI_SHELL__?.home;
  if (shellHome) {
    location.href = shellHome + '#bandi-bye';
    return;
  }
  location.reload();
}

/*
 * 手机设置列表底部的退场行（2026-12-02）：contacts.mjs 渲染那一行时派 mb-logout 过来。
 * 为什么不让 contacts 直接 import logout：两个模块本来就互相 import，再加一条调用
 * 关系只是把环缠得更紧 —— 事件是本站既有的解环手法（mb-nav / mb-cv-home 同款）。
 * 口径只有这一处：logout() 同时清会话票与访问令牌，别处再写就是第二套。
 */
document.addEventListener('mb-logout', () => void logout());

/* 「关于」页已于 2026-12-02 撤掉 —— 版本 / 机器名 / 实例 / 服务地址 / 检查更新
   全部并进「设置 › 这台机器」（connectors.mjs 的 renderDeviceList）。这里不再有第二个宿主。
   「检查更新」的接线仍留在本文件下面：它要 import update.mjs 与 ui.mjs，而
   connectors.mjs 已被本文件 import，反向 import 会成环 —— 改由 mb-machine-wire 事件触发。
   2026-12-04：「维护与诊断」那两颗按钮（打开日志目录 / 复制诊断信息）随整节 UI 一起撤掉，
   接线（原 wireMachineDiagnostics）也一并删除；服务端 /api/diagnostics* 接口保留。 */


/* --------------------------------------------- 「这台机器」页的「检查更新」 */

/** 上次挂在这颗按钮上的退订函数 —— 进一次「这台机器」页重挂一次，别让订阅无限累积 */
let machineOffInfo = null;
let machineOffProgress = null;

/**
 * 「设置 › 这台机器 › 版本行」那颗「检查更新」（2026-12-02 v1.8.4）。
 *
 * 一颗按钮管两个动作，按 `found` 切换：
 *   · 还没查到新版本 → 「检查更新」（点了 force 查一次）
 *   · 查到有新版本   → 「更新到 vX.Y.Z」（点了走确认框 + 下载 + 校验 + 静默装）
 *
 * 三种结果**都要说话**，这是它和标题栏那颗最大的区别（那颗查不到是静默的）：
 *   · 有新版 → 按钮变「更新到 vX」，行下一句"发现新版本 …"
 *   · 已最新 → 行下"已是最新版本 vX"
 *   · 查不到 → 行下警告色"检查失败…" + toast 具体原因
 *     绝不能把"没查到"说成"已是最新"—— 用户接下来要做的事完全不同（服务端
 *     update.mjs 的文件头也钉着这条）。
 */
function wireMachineUpdate() {
  const btn = document.getElementById('machineCheck');
  const note = document.getElementById('machineUpdNote');
  if (!btn || !note) return;

  let found = null;   // 最近一次「检查」的结果（不含自动轮询的）

  const say = (text, tone = '') => {
    note.hidden = !text;
    note.textContent = text || '';
    note.dataset.tone = tone;
  };

  const idleBtn = (text = '检查更新') => {
    btn.disabled = false;
    btn.classList.remove('primary');
    btn.textContent = text;
  };

  const offerBtn = (info) => {
    btn.disabled = false;
    btn.classList.add('primary');
    btn.textContent = `更新到 v${info.latest}`;
  };

  async function doCheck() {
    if (updating()) return;
    btn.disabled = true;
    btn.classList.remove('primary');
    btn.textContent = '检查中…';
    say('');
    try {
      // 手动点**必须** force：服务端有 10 分钟缓存，不带就拿到十分钟前的结果，像按钮坏了
      found = await check({ force: true });
      if (found?.hasUpdate) {
        offerBtn(found);
        say(`发现新版本 v${found.latest}（当前 v${found.current ?? '?'}）`, 'ok');
      } else {
        idleBtn();
        say(`已是最新版本${found?.current ? ` v${found.current}` : ''}`, '');
      }
    } catch (e) {
      found = null;
      idleBtn();
      say('检查失败：取不到最新版本', 'warn');
      /*
       * 2026-12-04：壳里（Tauri）失败时 reject 的是一段**字符串**（lib.rs update_check
       * 的 map_err），不是 Error —— 只取 e.message 会拿到 undefined，超时 / HTTP 码
       * 这些真正原因就丢了，界面上只剩"检查更新失败"这句默认文案。字符串照原样显示。
       */
      const why = typeof e === 'string' ? e : (e?.message ?? '');
      toast(why || '检查更新失败', 'error');
    }
  }

  async function doApply() {
    if (!found?.hasUpdate || updating()) return;
    const ok = await confirmDo(
      `发现新版本 v${found.latest}（你现在是 v${found.current ?? '?'}）。\n\n`
      + '确认后会下载安装包、校验完整性，然后自动安装 —— 班底会**关闭并重启一次**。',
      { title: '更新班底', ok: '立即更新', danger: false },
    );
    if (!ok) return;

    /* busy 的置位/复位在 run() 里统一管（与标题栏那颗同一个闸） */
    btn.disabled = true;
    btn.textContent = '正在准备…';
    try {
      const s = await startUpgrade({
        onState: (job) => {
          const line = labelOf(job);
          if (line) btn.textContent = line;
        },
      });
      if (s?.state === 'installing') return; // 页面马上就要被安装器关掉，别再改回来
      if (s?.state === 'downloaded') {
        toast(`安装包已下载：${s.file}\n当前是源码运行，装新版请手动运行它`, 'ok');
      } else if (s?.state === 'error') {
        toast(s.error ?? '升级失败', 'error');
      }
      offerBtn(found);
    } catch (e) {
      toast(e?.message ?? '升级没能开始', 'error');
      offerBtn(found);
    }
  }

  btn.addEventListener('click', () => (found?.hasUpdate ? doApply() : doCheck()));

  /*
   * 与标题栏同源：标题栏（或上一轮自动检查）已经查到的新版本，进这一页就摆出来，
   * 不用让人再点一次「检查更新」。
   * 反向同理 —— 这里查到之后 publish 会把标题栏那颗也点亮（titlebar 的 onInfo）。
   */
  const known = snapshot();
  if (known?.hasUpdate) {
    found = known;
    offerBtn(known);
    say(`发现新版本 v${known.latest}（当前 v${known.current ?? '?'}）`, 'ok');
  }

  /* 按钮正在忙（检查中 / 升级中）就别覆盖它的文案 —— 自动检查撞进来时尤其明显 */
  machineOffInfo?.();
  machineOffInfo = onInfo((info) => {
    if (btn.disabled) return;
    if (info?.hasUpdate) {
      found = info;
      offerBtn(info);
      say(`发现新版本 v${info.latest}（当前 v${info.current ?? '?'}）`, 'ok');
    } else if (info) {
      found = null;
      idleBtn();
      say(`已是最新版本${info.current ? ` v${info.current}` : ''}`, '');
    }
  });

  /*
   * 进度与标题栏同源（2026-12-09）：不管哪颗按钮发起的更新，这一行都显示同一句
   * 「下载中 N%」并禁用 —— 否则另一颗还亮着，点下去又静默返回，像坏了。
   */
  const paintProgress = () => {
    const job = progressSnapshot();
    if (activeState(job)) {
      btn.disabled = true;
      btn.classList.remove('primary');
      btn.textContent = labelOf(job) || '正在更新…';
      return true;
    }
    return false;
  };
  machineOffProgress?.();
  machineOffProgress = onProgress(() => {
    if (paintProgress()) return;
    if (updating()) return; // 本页 doApply 收尾时会自己恢复按钮
    if (found?.hasUpdate) offerBtn(found);
    else idleBtn();
  });
  paintProgress(); // 进页面时正好在更新，也直接摆出来
}

/*
 * 「这台机器」页画完后的接线（2026-12-02）：connectors.mjs 只负责 DOM，画完派一个事件，
 * 这里把「检查更新」挂上。事件是本站既有的解环手法（mb-logout / mb-nav 同款）——
 * settings.mjs 已经 import 了 connectors.mjs，反过来 import 必成环。
 * 每次重画都先退订旧的 onInfo（wireMachineUpdate 内部已做），避免订阅越攒越多。
 */
document.addEventListener('mb-machine-wire', () => {
  if (document.getElementById('machineCheck')) wireMachineUpdate();
});
