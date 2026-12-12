/* connectors.mjs —— 插件、界面插件（市场那部分）、连接器：添加 / 修改、运行时：这台机器页。
 * 2026-10-22 由 app.js（15537 行单文件）拆出，原生 ESM、无打包器；逻辑逐字搬运。 */
import { esc, toast } from './shell.mjs';
import { api, failHtml, initial, post } from './ui.mjs';
import { setNav } from './state.mjs';
import { openSettings } from './settings.mjs';
import { mountRemoteAccessCard } from './securityadmin.mjs';
import { askConfirm, confirmDo, paintLocalRuntimes, renderBackupSection, taskTail } from './machine.mjs';
import { renderList } from './list-pane.mjs';
import { openProjectsPage, openTaskBoard } from './projects.mjs';
import { openPlugins } from './experts.mjs';
// 「协作」分节 2026-11-02 二十三改搬去 collab.mjs（协作中心页 #clBranchMount）——
// 这边不再 import renderCollabSection / watchCollabSection。与 collab.mjs 的互相 import
// 只剩单向（collab.mjs 引这儿的 headRow / paintModeCard），成环风险反而小了一截。
import { $, S } from './core.mjs';
// 连接器 JSON 的纯解析（不碰 DOM）—— 2026-11-22 起界面只剩一个 JSON 框，见 connjson.mjs 头注释
import { connJsonText, parseConnJson, toolsBrief } from './connjson.mjs';



/* ---------------------------------------------------------------- 插件 */

/**
 * 三个页签（2026-10-25 收成三个：界面插件不再单独一页，用户口径「在插件卡上加个
 * 标签就行」—— 卡上的「界面」标签（plgPanelCardHTML）负责认，列表负责放）：
 * · 公开 —— 能装什么：界面插件市场（catalog/plugins/&lt;id&gt;/）+ 连接器推荐清单（apps/server/catalog/connectors.json，不是市场，是一份"能装什么"的清单）；
 * · 已安装 —— 装了的：界面插件（启用/停用/卸载）+ 连接器账本（data/connectors.json：启停、实探、改、移除）；
 * · 个人 —— 本机来源的（source.kind === 'local'）+ 手工粘一条。
 *
 * 装一条 = 把清单条目落成账本里的一行，班底只**接线**：代码在 codex / claude 自己的进程里跑。
 */
/* 插件页签（2026-11-22 起只剩界面插件 + 独立软件）：连接器搬去「设置 › 扩展 › 连接器」，
   所以「个人」这个只服务连接器的页签也跟着搬过去（见 CONN_TABS）。 */
export const PLG_TABS = [
  ['installed', '已安装'],
  ['catalog', '公开'],
];

/* 连接器页签：装了的（含本机来源、手工粘的）/ 清单里可装的。
   没有「自定义」那一页 —— 它本来画的也是本机来源的连接器，跟「已安装」重复。 */
export const CONN_TABS = [
  ['installed', '已安装'],
  ['catalog', '可添加'],
];



export const isPersonalCat = (c) => c.category === '个人';


export const publicCatalog = () => S.catalog.filter((c) => !isPersonalCat(c));


/* 「个人」页签只画**账本里的**（本机来源 + 手工添加）——
   catalog 里 category='个人' 的那条（回声）**不再上界面**（2026-10-26 用户："把这个例子去掉"）。
   为什么条目本身还留在 catalog：`smoke-connectors` / `smoke-plugin-e2e` 拿它当零依赖 fixture，
   验证「装 → 探 → 停 → 卸」整条链路，删了冒烟就没东西可测了。 */


export const localConnectors = () => S.connectors.filter((c) => c.source?.kind === 'local');


export const connectorById = (id) => S.connectors.find((c) => c.id === id) ?? null;



/*
 * 插件/连接器卡的头像图形（2026-10-25 用户要求：文字方块换图形；同日二改：按 17px 重设计）。
 * 描边风格跟左侧导航、contacts 那套 ICON_* 一致（viewBox 24 / stroke 1.7 / round）。
 * 2026-11-24 用户拍板：图标不再一律灰 —— plgColorFor 给每类/每个连接器配一个主色，
 * 图形描边吃这个色，底与边框在 CSS 里各混一层淡淡的（见 style-ide.css 的 .plg-ico）。
 *
 * 设计约束：.plg-ico svg 最终只有 17px —— 一颗图标**一个主形、最多一处细节**，
 * 笔画再多就糊。六个类别的取舍：
 *   · 开发 = 合体 </>（斜杠把两个括号缝起来，主形完整，不再两笔分离）；
 *   · 生产力 = 闪电修形（下笔更宽、收笔更尖，重心居中）；
 *   · 运维 = 单机柜两层（一个矩形里的层级，替代两个分离矩形的"_eq_"感）；
 *   · 个人 = 钥匙（原人形与左栏通讯录撞形，钥匙的"私人"语义也更准）；
 *   · panel / connector 兜底微调（窗口加内容线，插头出线弯钩代替直垂线）。
 * 连接器按 catalog 的 category 配形，认不出的落「插头」兜底 —— 图形只认**类别**，
 * 不按名字猜（起名千变万化）。
 *
 * 2026-10-25 二轮补充：用户真正要的是「每个连接器自己的品牌图标」，
 * 故新增 CONN_ICONS（按产品 id 认），plgIconFor 优先 id → 类别 → 插头。
 * 类别形保留：给 catalog 之外的自定义连接器兜底。
 */
const IC = (inner) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${inner}</svg>`;

export const PLG_ICONS = {
  // 界面插件：浏览器窗口（框 + 顶栏 + 两颗窗钮 + 内容区一条线）
  panel: IC('<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M3.5 9.2h17"/><path d="M6.2 7h.01M8.7 7h.01"/><path d="M6.5 13h7"/>'),
  // 连接器兜底：插头（两脚留出气口 + 半圆罩 + 出线弯钩）
  connector: IC('<path d="M9 7.2V4.6M15 7.2V4.6"/><path d="M6.8 7.2h10.4v3.4a5.2 5.2 0 0 1-10.4 0z"/><path d="M12 16v1.9c0 1.1.9 2 2 2h1.6"/>'),
  // 独立软件（外部件，2026-11-04「软件」商店条目）：双向交换 —— 这类东西（magpie）的本行
  // 就是"两种协议互转"，两根反向箭头一个主形就说明白了
  软件: IC('<path d="M4.5 8.8h13"/><path d="M14.4 5.6l3.1 3.2-3.1 3.2"/><path d="M19.5 15.2h-13"/><path d="M9.6 12l-3.1 3.2 3.1 3.2"/>'),
  开发: IC('<path d="M8.6 7.6 4.4 12l4.2 4.4"/><path d="M15.4 7.6l4.2 4.4-4.2 4.4"/><path d="M13.4 6 10.6 18"/>'),
  生产力: IC('<path d="M13.4 3 6.4 13.2h4.4L10.6 21l7-10.2h-4.4z"/>'),
  运维: IC('<rect x="4.5" y="3.2" width="15" height="6.9" rx="1.6"/><rect x="4.5" y="13.9" width="15" height="6.9" rx="1.6"/><path d="M7.5 6.6h.01M7.5 17.3h.01"/><path d="M13 6.6h3.3M13 17.3h3.3"/>'),
  个人: IC('<circle cx="7.9" cy="8.3" r="3.9"/><path d="M10.7 11.1l8.1 8.2"/><path d="M15.6 16.9l2.1-2.1M17.9 19.2l2.1-2.1"/>'),
};

/** 连接器卡用哪个图形：先按产品 id 认（品牌形），认不出按类别，再兜底插头 */
export const plgIconFor = (c) => CONN_ICONS[c?.id] ?? PLG_ICONS[c?.category] ?? PLG_ICONS.connector;

/*
 * 配色（2026-11-24）：一颗图标一个主色，选色标准是「双主题下都读得清 + 互相拉得开」。
 * 先按产品 id 认（品牌联想），认不出按类别给色，再兜底 —— 跟 plgIconFor 的认法平行。
 */
const CONN_COLORS = {
  'chrome-devtools': '#4285f4', // Chrome 蓝
  github: '#8250df',            // GitHub 紫
  'sequential-thinking': '#d29922', // 琥珀 —— 思考的暖色
  everything: '#1a7f64',        // 青绿 —— 仪表盘
  filesystem: '#f0883e',        // 橙 —— 文件夹
  memory: '#2da44e',            // 绿 —— 存储
  ssh: '#bf3989',               // 品红 —— 终端
  'echo-local': '#12a5b0',      // 青蓝 —— 声呐
  baoluo: '#d64545',            // 珊瑚红 —— 媒体全链路
};

/**
 * 安装进度那一行：服务端的输出末行常常是
 * `下载（1/2）： https://gh-proxy.com/https://github.com/shepherd-chenxs/...` ——
 * 后半截网址对用户没用，还会把卡撑成两行。这里把它掐掉，只留"做到第几步"。
 * （2026-12-03 用户："底部的安装状态展示一行就行"）
 */
function tailBrief(t) {
  return taskTail(t)
    .replace(/https?:\/\/\S+/g, '')   // 网址整段去掉
    .replace(/[：:]\s*$/, '')         // 网址去掉后只剩一个冒号，一并收掉
    .replace(/\s+/g, ' ')
    .trim();
}
const CAT_COLORS = {
  开发: '#4285f4', 生产力: '#d29922', 运维: '#1a7f64', 个人: '#bf3989',
  panel: '#8250df', connector: '#f0883e', 软件: '#2da44e',
};
/** 卡上图标的主色：先产品 id 再类别，认不出返回 undefined（回落老灰） */
export const plgColorFor = (c) => CONN_COLORS[c?.id] ?? CAT_COLORS[c?.category];

/* 图标方块壳：给了色就内联 --ico-c（CSS 据此描边 + 混底），没给色保持原样 */
const icoChip = (svg, color) =>
  color ? `<div class="plg-ico" style="--ico-c:${color}">${svg}</div>` : `<div class="plg-ico">${svg}</div>`;

/*
 * 每个连接器自己的品牌形（2026-10-25 二轮：用户要的是「产品自己的图标」，
 * 不是类别通配）。仍然 17px 一个主形最多一处细节，描边语言与全局一致。
 */
export const CONN_ICONS = {
  // 浏览器操作 → Chrome 环：外环 + 内环 + 三根辐条（120° 均分）
  'chrome-devtools': IC('<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="3.2"/><path d="M12 8.8V3.5M9.2 13.6l-4.6 2.7M14.8 13.6l4.6 2.7"/>'),
  // GitHub → git 分支：主线两节点 + 分叉线并入
  github: IC('<circle cx="6.5" cy="6" r="2.1"/><circle cx="6.5" cy="18" r="2.1"/><circle cx="17.5" cy="8.5" r="2.1"/><path d="M6.5 8.1v7.8"/><path d="M17.5 10.6c0 3.3-3.3 4.3-8.6 4.6"/>'),
  // 分步思考 → 上台阶 + 前进箭头
  'sequential-thinking': IC('<path d="M3.5 19.5h4.7v-4.7h4.7v-4.7h4.7V5.4h2.9"/><path d="M17.9 3.5l2.6 1.9-2.6 1.9"/>'),
  // 全能测试服务器 → 仪表盘：半弧 + 指针 + 轴心
  everything: IC('<path d="M4.2 15.8a7.8 7.8 0 1 1 15.6 0"/><path d="M12 15.8l3.3-4.3"/><circle cx="12" cy="15.8" r="1.1"/>'),
  // 文件系统 → 文件夹
  filesystem: IC('<path d="M3.5 6.8A1.8 1.8 0 0 1 5.3 5h4.1l2.1 2.4h7.2a1.8 1.8 0 0 1 1.8 1.8v8a1.8 1.8 0 0 1-1.8 1.8H5.3a1.8 1.8 0 0 1-1.8-1.8z"/>'),
  // 长期记忆 → 数据库圆柱（顶面 + 一道中箍 + 底收）
  memory: IC('<ellipse cx="12" cy="6.2" rx="7.5" ry="2.9"/><path d="M4.5 6.2v11.6c0 1.6 3.4 2.9 7.5 2.9s7.5-1.3 7.5-2.9V6.2"/><path d="M4.5 12c0 1.6 3.4 2.9 7.5 2.9s7.5-1.3 7.5-2.9"/>'),
  // SSH → 终端窗口：无标题栏的框 + 提示符 >_
  ssh: IC('<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M7 9.6l3.3 2.9L7 15.4"/><path d="M12.6 15.6H17"/>'),
  // 回声 → 声呐：源点 + 两道外扩波（界面不再摆这张示例卡，但手工装过的人还得有图标）
  'echo-local': IC('<path d="M8.6 12h.01"/><path d="M11.7 8.6a4.8 4.8 0 0 1 0 6.8M14.6 6a9 9 0 0 1 0 12"/>'),
  // 宝螺 → 螺线：半径 1.8 → 3.6 → 5.4 → 7.2 → 8.6 的五段半圆交替上鼓/下鼓，
  // 末段只放大一小步（半圈多一点就收），两圈半，壳口朝右 —— 呼应「螺」字
  // （媒体全链路：解析链接 → 成片），也是现有图标里没有的形
  baoluo: IC('<path d="M10.8 12.2A1.8 1.8 0 0 1 14.4 12.2A3.6 3.6 0 0 1 7.2 12.2A5.4 5.4 0 0 1 18 12.2A7.2 7.2 0 0 1 3.6 12.2A8.6 8.6 0 0 1 20.8 12.2"/>'),
};

/*
 * 卡上「安装」钮的图标形（2026-10-25 三轮：文字钮太大，改成图标小方钮）。
 * 2026-12-01 用户："改成 + 号" —— 原来那枚"下载-入托盘"容易被读成"下载文件"，
 * 而这里做的是"把这条连接器加进来"。一个加号最直白，描边语言与上面一致。
 */
export const ICO_INSTALL = IC('<path d="M12 5.5v13"/><path d="M5.5 12h13"/>');

/* 卡上「安装」图标钮（两路卡共用）：只换壳不换语义，data-plg-act / data-install 照旧走原 handler */
const ibtn = (attrs) =>
  `<button class="plg-ibtn" title="安装" aria-label="安装" ${attrs}>${ICO_INSTALL}</button>`;



/* ---------------------------------------------------------------- 扩展（一页两段）*/

/*
 * 「设置 › 扩展」（2026-12-02 P1）：插件与连接器**合成一页两段**。
 *
 * 为什么合：它们都是"往班底里加东西"，左栏占两行、组头又只有 6 个条目托着，
 * 看着像两件不相干的事。但**数据模型不同**（界面插件/独立软件 vs MCP 来源），
 * 所以不是合成一张卡墙，而是同一页里分两段，共用页头与页级动作。
 *
 * 实现口径（关键）：两个原渲染函数**不改逻辑**，只把自己画到 `#extMount` 里，
 * 页头与类型切换由本函数画。判断"是不是被托管"只看模块级的 extHost —— 它只在
 * renderExtensions 的这一次调用期间非空，退出时 finally 复位，别处（老深链接、
 * repaintExtensions 的兜底）照旧整页画，两条路都通。
 */
let extHost = null;   // 托管渲染目标（#extMount）；空 = 自己画整页
let extSeq = 0;       // 重入序号：动作触发的重画会叠在正在进行的这次上

/** 托管时的加载态：页头归扩展页画，这里只留一句话（别画第二枚页头） */
const extLoading = () => '<div class="empty" style="padding:24px 4px">加载中…</div>';

/** 当前段（旧值/脏值一律归到 plugins） */
const extSegNow = () => (S.extSeg === 'connectors' ? 'connectors' : 'plugins');

export async function renderExtensions(seg) {
  if (seg === 'plugins' || seg === 'connectors') S.extSeg = seg;
  const cur = extSegNow();
  $('settingsView').innerHTML = `
    ${headRow(`
      <b>扩展</b>
      <div class="seg ext-seg" role="tablist" aria-label="扩展类型">
        <button type="button" role="tab" aria-selected="${cur === 'plugins'}" data-extseg="plugins" class="${cur === 'plugins' ? 'on' : ''}">插件</button>
        <button type="button" role="tab" aria-selected="${cur === 'connectors'}" data-extseg="connectors" class="${cur === 'connectors' ? 'on' : ''}">连接器</button>
      </div>`, '<span id="extActions"></span>')}
    <div class="detail-body">
      <div id="extMount"></div>
    </div>`;
  for (const el of $('settingsView').querySelectorAll('[data-extseg]')) {
    el.onclick = () => {
      if (el.dataset.extseg === extSegNow()) return;
      void renderExtensions(el.dataset.extseg);
    };
  }
  const my = ++extSeq;
  extHost = $('extMount');
  $('extActions').innerHTML = '';
  try {
    await (cur === 'connectors' ? renderConnectors() : renderPlugins());
  } finally {
    /* 只复位自己这一层：动作触发的重画会拿到新的 extHost，别把它抹掉 */
    if (my === extSeq) extHost = null;
  }
}

export async function renderPlugins() {
  const host = extHost || $('settingsView');
  host.innerHTML = extHost ? extLoading() : rtLoading('插件');
  let list;
  let cat;
  let plg;
  let ext;
  try {
    [list, cat, plg, ext] = await Promise.all([
      api('/api/connectors'),
      api('/api/connectors/catalog'),
      api('/api/plugins'),
      // 「软件」商店条目（2026-11-04）：本机外部件的现状 + 清单。拉不到就整段不画，
      // 不挡插件/连接器 —— 老服务端没有这个接口时页面照常
      api('/api/local/externals').catch(() => null),
    ]);
  } catch (err) {
    host.innerHTML = `${extHost ? '' : headRow('<b>插件</b>')}<div class="empty">${failHtml(err)}</div>`;
    return;
  }
  S.connectors = list.connectors ?? [];
  S.catalog = cat.catalog ?? [];
  S.plugins = plg.plugins ?? [];
  S.catalogError = cat.error ?? null;
  S.extSoftware = ext;   // { externals: 现状(probed), catalog: 清单 } 或 null
  /* 2026-11-22：`/api/runtime-families` 在这里拉过 —— 唯一的读者是连接器弹窗那颗
     「给哪些运行时用」复选框。弹窗改成贴 JSON 后没人读了，请求一起撤掉
     （运行时要限就写在 JSON 里：`"runtimes": ["codex"]`，connjson.mjs 会透传）。 */

  // 旧会话可能还停在已撤掉的「界面插件」页签上 —— 归一到「已安装」（装了的界面插件就在那）
  if (S.pluginTab === 'panels') S.pluginTab = 'installed';
  // 「个人」页签 2026-11-22 随连接器拆页一起撤掉，停在那一档的旧会话归一到「已安装」
  if (S.pluginTab === 'personal') S.pluginTab = 'installed';
  /* 市场卡墙只认 slot='plugins' 的：settings.section 的（远程连接）是内置设置分节，不在这儿摆摊
     （2026-10-26 收编）；内置连接器（builtin）同理 —— 随功能出厂，不进卡墙。 */
  const marketPanels = S.plugins.filter((p) => p.panel?.slot === 'plugins');
  const panelsInstalled = marketPanels.filter((p) => p.installed).length;
  const swInstalled = extSoftware().filter((e) => e.installed).length;

  /* 计数只算**这一页有的东西**（2026-11-22 拆页）：连接器已经搬去「连接器」页，
     它的数字再挂在这里就成了对不上的账。 */
  const counts = {
    installed: panelsInstalled + swInstalled,
    catalog: marketPanels.length + (S.extSoftware?.catalog ?? []).length,
  };

  /*
   * 「国内镜像」开关**不在这里**（2026-12-01 晚撤走）：它 2026-12-01 白天先落在这个页头，
   * 后来提升成全局偏好 —— 真源 config.json 的 mirrorFirst，管住所有出网下载（外部件安装、
   * 更新、查版本、班底自身更新）。开关本体在「设置 › 偏好设置 › 网络」。
   * ⚠️ 别再在这页加回来：两处状态会打架，而且用户想开镜像时不会翻到插件页。
   */
  const plgAction = '<button class="btn-sm" id="plgImport">导入本地包</button>';
  const inner = `
      <div class="seg plg-tabs">
        ${PLG_TABS.map(
          ([key, label]) =>
            `<button data-plgtab="${key}" class="${S.pluginTab === key ? 'on' : ''}">${label}${
              counts[key] ? ` ${counts[key]}` : ''
            }</button>`,
        ).join('')}
      </div>
      <div id="plgBody"></div>`;
  host.innerHTML = extHost
    ? inner
    : `${headRow('<b>插件</b>', plgAction)}<div class="detail-body">${inner}</div>`;
  /* 页级动作只有一处在场：托管时挂到扩展页头，否则挂在插件页头 */
  if (extHost) $('extActions').innerHTML = plgAction;
  $('plgImport').onclick = importLocalPackage;

  $('plgBody').innerHTML =
    S.pluginTab === 'catalog' ? plgCatalogHTML()
    : plgInstalledHTML();
  wirePlugins();
  wirePanelMarket();
  /* 最新版本（2026-12-01）：**等卡墙画完再问** —— GitHub 不通时最多慢这个后台请求
     3 秒，不挡卡片出现；查到新版才补画一次「更新」按钮（见 loadExtUpdates）。 */
  loadExtUpdates();
  /* 连接器的版本探针（probeConnVersions）跟着连接器搬去 renderConnectors —— 这页已经没有
     MCP 卡，再探一遍只会白白拉起宝螺那种本机进程。 */
}



/* --------------------------------------------------------------- 连接器（独立分节）*/

/**
 * 「设置 › 扩展 › 连接器」（2026-11-22 用户："加个子菜单，连接器。把宝螺移动过去"）。
 *
 * 跟「插件」拆开以后各管各的：
 *   · 插件   = 装进班底里的**界面插件** + 自己管自己的**独立软件**（mappie）
 *   · 连接器 = MCP 来源（宝螺、github、ssh…），装一条 = 账本里多一行，班底只接线
 *
 * 只拉两个接口：`/api/connectors`（账本）和 `/api/connectors/catalog`（清单）。不碰
 * `/api/plugins` 和 `/api/local/externals` —— 那是插件页的账，拉来也没人看。
 */
export async function renderConnectors() {
  const host = extHost || $('settingsView');
  host.innerHTML = extHost ? extLoading() : rtLoading('连接器');
  let list;
  let cat;
  try {
    [list, cat] = await Promise.all([api('/api/connectors'), api('/api/connectors/catalog')]);
  } catch (err) {
    host.innerHTML = `${extHost ? '' : headRow('<b>连接器</b>')}<div class="empty">${failHtml(err)}</div>`;
    return;
  }
  S.connectors = list.connectors ?? [];
  S.catalog = cat.catalog ?? [];
  S.catalogError = cat.error ?? null;
  // 旧会话可能停在「自定义」那一页（拆页前的页签）—— 归一到「已安装」
  if (S.connTab !== 'catalog') S.connTab = 'installed';

  const counts = {
    installed: S.connectors.filter((c) => !c.builtin).length,
    catalog: publicCatalog().length,
  };

  /*
   * 「添加连接器」是连接器页的**主动作**，在所有页签都能粘一条 MCP 配置。
   * 位置照卡片墙页的老规矩：动作一律页头右上（.expert-search / .sk-search 同款）；
   * 托管在「扩展」页时挂到同一枚页头（#extActions），不画第二行页头。
   */
  const connAction = '<button class="btn-sm" data-manual="1">＋ 添加连接器</button>';
  const inner = `
      <div class="seg plg-tabs">
        ${CONN_TABS.map(
          ([key, label]) =>
            `<button data-conntab="${key}" class="${S.connTab === key ? 'on' : ''}">${label}${
              counts[key] ? ` ${counts[key]}` : ''
            }</button>`,
        ).join('')}
      </div>
      <div id="plgBody"></div>`;
  host.innerHTML = extHost
    ? inner
    : `${headRow('<b>连接器</b>', connAction)}<div class="detail-body">${inner}</div>`;
  if (extHost) $('extActions').innerHTML = connAction;
  paintConnBody();
}

/** 连接器页的卡墙内容（两个页签共用一次拼装，切页签时只换这个） */
function connBodyHTML() {
  if (S.connTab === 'catalog') {
    const err = S.catalogError ? `<div class="plg-warn">${esc(S.catalogError)}</div>` : '';
    const cards = publicCatalog().map(plgCardHTML);
    return cards.length
      ? `${err}<div class="plg-grid">${cards.join('')}</div>`
      : `${err}<div class="empty">清单是空的</div>`;
  }
  const conns = S.connectors.filter((c) => !c.builtin);   // 内置的（远程连接 SSH）随功能出厂，不上卡墙
  if (!conns.length) {
    /* 空态自己承担引导（跟原「自定义」页同一套虚线框）：整页只剩一句话时中间空一大块 */
    return `<div class="plg-empty">还没有连接器<br /><span class="dim">点右上角「＋ 添加连接器」粘一条 MCP 配置；也可以去「可添加」挑现成的。</span></div>`;
  }
  return `<div class="plg-grid">${conns.map(plgConnCardHTML).join('')}</div>`;
}

function paintConnBody() {
  const body = $('plgBody');
  if (!body) return;
  body.innerHTML = connBodyHTML();
  wirePlugins();          // 卡 / 安装钮 / 「添加连接器」都走同一套接线（下面 data-conntab 那份也在里面）
  probeConnVersions();
}

/** 连接器页签切换：只换 #plgBody，不整页重画（同插件页那条"别闪"的经验） */
function switchConnTab(key) {
  S.connTab = key;
  $('settingsView')?.querySelectorAll('[data-conntab]').forEach((el) => el.classList.toggle('on', el.dataset.conntab === key));
  paintConnBody();
}

/**
 * 扩展页的重画入口：动作（装/卸/删/改）落在哪一段，就重画哪一段。
 * 卡片、详情弹窗、安装轮询里原来都写死 `renderPlugins()`，拆页后必须改走这里。
 *
 * 2026-12-02 P1：两个分节合成「扩展」一页 —— 在这页上重画 = 重画整页（页头动作
 * 也跟着段走，只换内层会留下上一段的「导入本地包」）。老分节名仍兜底，深链接进来
 * 或旧代码还在调时不会画出一片空白。
 */
export function repaintExtensions() {
  if (S.settingsSection === 'extensions') return renderExtensions();
  return S.settingsSection === 'connectors' ? renderConnectors() : renderPlugins();
}



/* ------------------------------------------------- 界面插件（卡片 + 「界面」标签）*/

/**
 * 市场卡：安装 / 停用 / 启用 / 卸载。
 * 和连接器的语义对齐 —— **停用**只是不生效（文件留着），**卸载**是把目录删掉。
 *
 * 2026-10-25 用户拍板的两条口径：
 *   · 不单独占页签 —— 混在「已安装」/「公开」里，靠卡上的**「界面」标签**认；
 *   · **用连接器那种网格卡片**（.plg-grid + .plg-card），跟「公开」里的连接器卡同一个样子，
 *     不再是行式条目。
 */
/**
 * 市场卡（2026-10-25 二轮：卡片改小，点击弹详情）：
 * 卡上只留 名称 / 标签 / 两行简介 +（未装时的）安装钮；
 * 全文、版本、配置错误、启停卸载都在 plgDlg 弹窗里 —— 点卡即出。
 * 和连接器的语义对齐 —— **停用**只是不生效（文件留着），**卸载**是把目录删掉。
 * 不单独占页签，混在「已安装」/「公开」里，靠卡上的**「界面」标签**认。
 */
export function plgPanelCardHTML(p) {
  const tags = [
    '<span class="set-tag">界面</span>',
    p.installed ? '<span class="set-tag">已安装</span>' : '',
    p.installed && p.enabled ? '<span class="set-tag">启用中</span>' : '',
    p.installed && !p.enabled ? '<span class="set-tag">已停用</span>' : '',
    p.connector ? `<span class="set-tag">工具：${esc(p.connector)}</span>` : '',
  ]
    .filter(Boolean)
    .join('');

  const act = !p.valid
    ? ''
    : p.installed
      ? ''
      : ibtn(`data-plg-act="install" data-plg-id="${esc(p.id)}"`);

  return `<div class="plg-card plg-card-click sw-card" data-plgview="panel:${esc(p.id)}" title="点击看详情">
    <div class="sw-head">
      <div class="plg-ico" style="--ico-c:${CAT_COLORS.panel}">${PLG_ICONS.panel}</div>
      <div class="plg-title"><b>${esc(p.label)}</b>${p.valid ? '' : '<span class="set-tag" style="color:var(--bad);border-color:var(--bad)">配置有问题</span>'}</div>
      ${act}
    </div>
    <div class="plg-tags">${tags}</div>
    <div class="plg-desc plg-desc-clamp">${esc(p.description || '')}</div>
  </div>`;
}




export function wirePanelMarket() {
  document.querySelectorAll('[data-plg-act]').forEach((el) => {
    el.onclick = async () => {
      const id = el.dataset.plgId;
      const act = el.dataset.plgAct;
      const p = S.plugins.find((x) => x.id === id);
      if (act === 'uninstall') {
        if (!(await confirmDo(`卸载「${p?.label ?? id}」？\n\n这会删掉 plugins/${id}/ 整个目录（市场源还在，可以再装回来）。`))) return;
      }
      el.disabled = true;
      try {
        if (act === 'uninstall') {
          await api(`/api/plugins/${encodeURIComponent(id)}`, { method: 'DELETE' });
        } else {
          await post(`/api/plugins/${encodeURIComponent(id)}/${act}`, {});
        }
        await repaintExtensions();   // 重新拉市场并重画
        renderList();            // rail 的入口也要跟着变
      } catch (err) {
        toast(err.message, 'error');
        el.disabled = false;
      }
    };
  });
}



/* 凭据键名（`GITHUB_TOKEN（已写死）`）曾经在这里画成芯片。
   2026-11-22 撤：用户是"不懂技术的普通人"，一串大写下划线对他只是噪音；
   密钥配错时由 warnings 兜（那时候才需要看见键名）。 */



/**
 * 装完的提示（2026-11-22 用户："用户是不懂技术的普通人"）。
 *
 * 原来那句是「它要用环境变量：GITHUB_TOKEN\n班底进程里没有的话，运行时会明确报出来」——
 * 「环境变量」「班底进程」「运行时」三个内部词堆在一起，用户读完不知道要去做什么。
 * 现在先说**要干什么**（去配一把访问凭据 + 去哪找），再说**填的时候用哪个名字**。
 * 名字不能整句藏掉：界面上真要填它（设置 → 插件 → 自定义 → 改 → env），
 * 藏了就成了"知道要配、不知道配叫啥"。
 */
function toastConnInstalled(cid, r) {
  const needs = (r?.needs ?? []).filter(Boolean);
  if (!needs.length) return;
  const label = publicCatalog().find((x) => x.id === cid)?.label ?? '这个连接器';
  toast(`装好了。「${label}」还得配一把访问凭据才能用 —— 去它的说明里找申请方式。\n填的时候用这个名字：${needs.join('、')}`);
}

/**
 * 已装连接器卡（2026-10-25 用户：「这个也做成卡片，测和改不要了，改太复杂了，用户操作不了」）：
 * 跟市场小卡同款 —— 图标 / 名称 / 标签 / 两行截断说明。
 * 2026-11-22 用户："这里放一个开关控制启用停用" —— 头行右端加一颗开关，
 * 卡上就这**一个**控件，其余（卸载、看全文）仍进详情弹窗（点卡即出）。
 * 测/改整个撤掉 —— 实探和手编 JSON 是排障用的，日常用户用不上，编辑需求走配置文件。
 * 说明文字优先借 catalog 同款连接器的简介（装的时候本来就从那来），借不到退启动命令行。
 */
/**
 * 卡片第三行 = 一句简述。
 *
 * 2026-11-22 用户："这个改成简述" → "简述 baoluo 接过来的能力"。
 * 所以顺序是「这东西是什么」优先，**启动命令排最后**（它是手段，不是用户关心的东西）：
 *   目录描述 → 自己写的 note → 实探到的工具清单（接过来的能力）→ 连接方式兜底。
 * `tools` 由服务端 probe 后写回账本（`setTools`），是事实，不是文案。
 */
export function plgConnCardHTML(c) {
  const desc = publicCatalog().find((x) => x.id === c.id)?.description || c.note || toolsBrief(c.tools) || (c.transport === 'streamable-http' ? '连到远端服务的连接器' : '装在这台电脑上的连接器');
  /* 连接状态（2026-12-01 用户："这个是联通的吗？我看不出来啊"）：
     开关开着不等于连得上，得把结论直接写在卡上，别让人从版本号去猜。
     探针结果在 S.connProbe（后台 probeConnVersions 写进来）。
     2026-12-03 用户："启用停用这个状态标签不该保留，保留是不是已连接未连接 —— 开关已经
     看得出来启用停用了。" 所以这枚标签**只说连接**，永远是「已连接 / 未连接」两态；
     开关关着就是未连接（灰色，title 说明是停用导致的），不再另印一枚「已停用」。 */
  const probe = S.connProbe?.[c.id];
  const status = !c.enabled
    ? `<span class="set-tag" data-connstatus="off" title="已停用 —— 打开右上角开关才会去连">未连接</span>`
    : c.available === false
      ? '<span class="set-tag" data-connstatus="bad" style="color:var(--bad);border-color:var(--bad)" title="这台电脑上没装它">未连接</span>'
      : c.transport !== 'stdio' || c.builtin
        ? ''
        : probe?.ok
          ? '<span class="set-tag" data-connstatus="ok" style="color:var(--ok);border-color:var(--ok)">已连接</span>'
          : probe
            ? `<span class="set-tag" data-connstatus="bad" style="color:var(--bad);border-color:var(--bad)" title="${esc(probe.error ?? '')}">未连接</span>`
            /* 「检测中…」必须**有据**（2026-12-03 用户截图："状态对不上"）。
               原来只要没有结论就写「检测中…」，于是结论被误删/还没探的那一刻，卡片会
               永远转圈，而详情却在说"还没检测过" —— 同一件事两个说法。
               现在只有真的发起了探测（S.connProbing）才这么说；否则就是"还没测过 = 未连接"。 */
            : S.connProbing?.[c.id]
              ? '<span class="set-tag" data-connstatus="waiting">检测中…</span>'
              : '<span class="set-tag" data-connstatus="bad" style="color:var(--bad);border-color:var(--bad)" title="还没检测过 —— 打开开关或点详情里的「重新检测」">未连接</span>';
  const tags = [
    `<span class="set-tag">${c.transport === 'stdio' ? '本机' : '云端'}</span>`,
    status,
    // 版本号（2026-11-22 用户："显示宝螺的版本号"）：探针握手拿的 serverInfo.version，
    // renderPlugins/switchPlgTab 之后由 probeConnVersions 后台补进 DOM
    ...(S.connVersion?.[c.id] ? [`<span class="set-tag" data-connver="1">v${esc(String(S.connVersion[c.id]))}</span>`] : []),
  ].filter(Boolean).join('');
  const warn = (c.warnings ?? []).map((w) => `<div class="plg-warn">${esc(w)}</div>`).join('');
  return `<div class="plg-card plg-card-click sw-card" data-plgview="conn:${esc(c.id)}" title="点击看详情">
    <div class="sw-head">
      ${icoChip(plgIconFor(c), plgColorFor(c))}
      <div class="plg-title"><b>${esc(c.label)}</b></div>
      <label class="switch sm" title="${c.enabled ? '启用中 —— 关掉就不再接线' : '已停用 —— 打开就重新接线'}">
        <input type="checkbox" data-conn-toggle="${esc(c.id)}" ${c.enabled ? 'checked' : ''} /><span></span>
      </label>
    </div>
    <div class="plg-tags">${tags}</div>
    <div class="plg-desc plg-desc-clamp">${esc(desc)}</div>
    ${warn}
  </div>`;
}



/**
 * 「已安装」（插件页）：界面插件（启用/停用/卸载）+ 独立软件。
 * 连接器 2026-11-22 搬去「设置 › 扩展 › 连接器」，这页不再画它们。
 */
export function plgInstalledHTML() {
  const panels = S.plugins.filter((p) => p.installed && p.panel?.slot === 'plugins');
  const probed = extSoftware();
  const sw = (S.extSoftware?.catalog ?? []).filter((e) => probed.some((p) => p.id === e.id && p.installed));
  if (!panels.length && !sw.length) {
    return '<div class="empty">还没装任何插件或软件<br />去「公开」挑一个</div>';
  }
  // 2026-11-22 用户："不要区分软件和连接器，都放一起展示"（连接器已拆走，软件和界面插件仍同一面墙）
  const cards = [...sw.map((e) => swCardHTML(e, probed)), ...panels.map(plgPanelCardHTML)];
  return `<div class="plg-grid">${cards.join('')}</div>`;
}



export function plgCardHTML(c) {
  return `<div class="plg-card plg-card-click sw-card" data-plgview="conn:${esc(c.id)}" title="点击看详情">
    <div class="sw-head">
      ${icoChip(plgIconFor(c), plgColorFor(c))}
      <div class="plg-title"><b>${esc(c.label)}</b></div>
      ${c.installed ? '' : ibtn(`data-install="${esc(c.id)}"`)}
    </div>
    <div class="plg-tags"><span class="set-tag">${esc(c.category)}</span>${c.installed ? '<span class="set-tag">已安装</span>' : ''}</div>
    <div class="plg-desc plg-desc-clamp">${esc(c.description)}</div>
  </div>`;
}

/* ------------------------------------------------- 软件（独立软件的商店条目，2026-11-04） */

/*
 * 「软件」= 独立软件的**商店条目**（magpie 是第一个）。用户原话：
 * "他不需要装到bandi里。他原来是什么样就什么样，这里只是为了不浪费时间去找安装包。"
 * 所以这里的全部职责：认得它、点一下帮你装它、看得见它跑没跑 —— 装上之后它自己管自己，
 * 没有"停用/移除"（那是插件和连接器的语义，独立软件去它自己的安装器里卸）。
 */

/**
 * PUT 一条 JSON（2026-11-29）：`ui.mjs` 的 `post` 只会发 POST，而本机外部件的开关
 * 是 PUT 语义。不去改那个公共封装（动它要过全仓的调用方），这里就地补一个。
 */
const putJson = (p, d) =>
  api(p, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(d ?? {}) });

/** 本机外部件现状（probed）；接口没拉到就空 —— 整段不画，别挡插件/连接器 */
export const extSoftware = () => S.extSoftware?.externals ?? [];

/**
 * 「可托管」那几条的**开关状态**（2026-11-29）：`/api/local/externals` 的 `managed` 栏。
 *
 * 跟 `externals` 分开是服务端定的（一份是端口探测、一份要读账本）。老服务端没有这一栏
 * → 返回 null → 界面上**一个开关也不画**（不是画个默认关着，那会误导）。
 */
export const extManaged = (id) => (S.extSoftware?.managed ?? []).find((x) => x.id === id) ?? null;

/**
 * 版本比较（2026-12-01）：只比数字段，`1.2.0` > `1.0.0`。a 比 b 新返回 1，相等 0，旧 -1。
 * 预发布后缀（`1.2.0-beta`）按主段比较即可 —— 这里只用来决定"要不要给更新按钮"。
 */
export function cmpVer(a, b) {
  const seg = (v) => String(v ?? '').split(/[.+-]/).map((x) => Number.parseInt(x, 10) || 0);
  const pa = seg(a);
  const pb = seg(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

/**
 * 查「装的那份」是不是旧了（2026-12-01 用户："更新到 v1.2.0，这里能点按钮更新吗"）。
 *
 * 卡墙先画出来，再单独问 `/api/local/externals/updates`：
 *   · GitHub 不通时最多慢这个后台请求 3 秒，页面早就出来了；
 *   · 服务端缓存 10 分钟，刷新页面不会反复打 GitHub；
 *   · **查到新版才重画一次**（让「更新」按钮出现）；没新版不重画，避免闪。
 */
async function loadExtUpdates() {
  if (!extSoftware().some((x) => x.installed)) return;
  let r;
  try {
    r = await api('/api/local/externals/updates');
  } catch {
    return;   // 查不到就当没有更新，不影响装/用
  }
  S.extLatest = r?.updates ?? {};
  const newer = Object.entries(S.extLatest).some(([id, v]) => {
    const p = extSoftware().find((x) => x.id === id);
    return p?.installed && cmpVer(v, p?.version) > 0;
  });
  /* 查回来时用户可能已经切去别的设置页（#plgBody 不在了）—— 那就不重画，别再报错 */
  if (newer && $('plgBody')) paintPlgBody();
}

/** 清单条目 + 现状 + 最近任务 合成一张软件卡（「公开」「已安装」两处共用同一个样子） */
function swCardHTML(e, probedList) {
  const p = (probedList ?? []).find((x) => x.id === e.id);
  const m = extManaged(e.id);                       // 可托管的那条（词元驿站）：开关状态
  /* 可托管的那种没有 exe：服务端把"装的那份里有入口"也算进 installed（见 declared 的注释） */
  const installed = !!p?.installed;
  const t = S.extSoftware?.tasks?.[e.id] ?? null;   // 最近一次装/起任务 —— 服务端存的，刷新照样在
  /* 安装/更新任务（2026-12-01 加更新后）：以前只在"没装"时算忙，因为装好的卡没有安装入口。
     现在装好的卡也能点「更新」，同一份任务状态在这里也要认；只看 install 类任务 ——
     serve/open 在跑时不该把卡片说成"安装中"。 */
  const busy = !!t && !t.done && t.kind === 'external-install';
  const latest = S.extLatest?.[e.id] ?? null;
  const hasUpdate = installed && !!latest && cmpVer(latest, p?.version) > 0;
  const tags = [
    '<span class="set-tag">独立软件</span>',
    installed ? '<span class="set-tag">已安装</span>' : '',
    /* 可托管的报**开关与本机进程**（这三态是用户关心的）；其余（magpie）报网关在不在 ——
       它归它自己管，班底没有开关可给 */
    m
      ? m.running
        ? '<span class="set-tag">运行中</span>'
        : m.enabled
          ? '<span class="set-tag">已启用 · 没在跑</span>'
          : '<span class="set-tag">未启用</span>'
      : installed && p.gateway
        ? '<span class="set-tag">网关在跑</span>'
        : '',
    busy ? `<span class="set-tag">${t.running ? (installed ? '更新中…' : '安装中…') : '排队中…'}</span>` : '',
    !installed && t?.status === 'failed' ? '<span class="set-tag">上次没装成</span>' : '',
  ]
    .filter(Boolean)
    .join('');
  /* 在装的时候，说明文字那行**就地变成进度**（输出末行），跟「这台机器」页同一套玩法。
     进度只占**一行**（2026-12-03 用户："底部的安装状态展示一行就行"）：网址被 tailBrief
     掐掉，剩下的再超长就省略号收尾，不再把卡撑成两行。 */
  const desc = busy
    ? `<span class="plg-desc-1line" data-ext-tail="${esc(e.id)}">${esc(
        t.running ? `安装中… ${tailBrief(t)}`.trim() : `排队中… ${tailBrief(t) || '（等这台机器空出手）'}`,
      )}</span>`
    : esc(e.note);
  /* 卡右上角：没装给安装钮；装过的可托管那条给「启用」开关（2026-11-29 用户："卡片上加一个开关"，
     之后又说"这个按钮改成启用禁用……跟 edge 里的拓展插件那样"）。
     查到有新版时，开关左边再挂一颗「更新」（2026-12-01）—— 只露按钮，不写"有可用版本"，
     用户要的是简约。更新中的按钮和开关都收起来，别让人重复点。 */
  const updateBtn = hasUpdate && !busy
    ? `<button class="btn-sm ext-upd" data-ext-update="${esc(e.id)}">更新</button>`
    : '';
  /* 正在装的时候，右上角给一颗「取消」（2026-12-03 用户圈着右上角："这地方加个去掉按钮"，
     选定语义 = 取消这次安装）。原来这个位置空着 —— 装到一半（尤其卡在下载）谁也停不下来，
     只能等 15 分钟超时。取消后任务记 cancelled，卡片退回"没装"，安装钮重新出现。 */
  const cancelBtn = busy && t?.id
    ? `<button class="btn-sm ext-cancel" data-ext-cancel="${esc(t.id)}" title="取消这次安装">取消</button>`
    : '';
  const tail = busy
    ? cancelBtn
    : !installed
      ? ibtn(`data-ext-install="${esc(e.id)}"`)
      : installed && m
        ? `${updateBtn}<label class="switch sm ext-sw" title="启用"><input type="checkbox" data-ext-sw="${esc(e.id)}"${m.enabled ? ' checked' : ''} /><span></span></label>`
        : updateBtn;
  return `<div class="plg-card plg-card-click sw-card" data-plgview="ext:${esc(e.id)}" title="点击看详情">
    <div class="sw-head">
      <div class="plg-ico${e.icon ? ' plg-ico-img' : ''}"${e.icon ? '' : ` style="--ico-c:${CAT_COLORS.软件}"`}>${e.icon ? `<img src="${esc(e.icon)}" alt="" />` : PLG_ICONS.软件}</div>
      <div class="plg-title plg-title-col"><b>${esc(e.label)}</b>${p?.version ? `<span class="plg-ver">v${esc(p.version)}</span>` : ''}</div>
      ${tail}
    </div>
    <div class="plg-tags">${tags}</div>
    <div class="plg-desc plg-desc-clamp">${desc}</div>
  </div>`;
}

/**
 * 装一个「软件」条目：排一个 external-install 给本机（本机就地执行，命令出自服务端那张表），
 * 然后重画 —— 卡片立刻变「安装中」，进度和终态由 watchBusySoftware() 盯
 * （刷新页面也一样接得上，状态在服务端任务表里）。
 * Windows 上那一步是"下载官方安装包 + 启动安装程序" —— 任务"完成"
 * 指的是**安装程序已经启动**，真正的安装界面是软件自己的，用户自己点完。
 */
async function installSoftware(id, btn) {
  if (btn) btn.disabled = true;
  /* 两种装法说法不一样（`installKind` 由服务端给）：绿色包没有窗口，说"按它的界面点完"会让人干等 */
  const kind = (S.extSoftware?.catalog ?? []).find((x) => x.id === id)?.installKind;
  toast(kind === 'dist'
    ? '在装了 —— 下完会自己解压，屏幕上不会弹东西。'
    : '在装了 —— 安装窗口弹出来后，按它的界面点完就行。');
  try {
    const r = await post('/api/install/tasks', { kind: 'external-install', family: id });
    if (!r.task?.id) throw new Error('任务没排上');
    await repaintExtensions(); // 立刻重画：卡片这会儿就该变成「安装中」，不等轮询
    renderList();
  } catch (err) {
    if (btn) btn.disabled = false;
    toast(err.message, 'error');
  }
}

/**
 * 导入本地包（2026-11-29，插件页**页头**那颗按钮）。
 *
 * 为什么不先问"导入哪个"：用户手里就一个 zip，让他先点进某张卡、再进详情、再点导入
 * 是多三步。服务端从包里的入口认是谁的（`detectOwner`），认不出才照实回一句
 * "这不是班底认识的包"。
 *
 * 跟「安装」是同一条装配路径（服务端 `installFromZip`）—— 校验、替换、失败话术
 * 全部一致，这里只负责"选文件 + 传字节"。选完直接装，不再弹一层确认 ——
 * 在系统文件选择器里点"打开"本身就已经是确认了。
 */
async function importLocalPackage() {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.zip';
  input.hidden = true;
  document.body.appendChild(input);
  // 取消选择时 onchange 不触发 —— 不在 cancel 里收掉，这个隐藏 input 会一次一次攒下去
  input.oncancel = () => input.remove();
  input.onchange = async () => {
    const f = input.files?.[0] ?? null;
    input.remove();
    if (!f) return;
    if (!/\.zip$/i.test(f.name)) {
      toast('请选打包出来的 .zip —— exe 是它带窗口的桌面版，班底要的是那个无界面服务', 'error');
      return;
    }
    /* 不再弹确认（2026-11-29 用户："不用确认导入了，没啥意义。直接导入"）——
       在文件选择器里点了确定就是同意，再问一遍纯属挡路。
       替换/先停掉那些是失败时才需要知道的事，交给报错那条去说。 */
    try {
      const r = await api(`/api/local/externals/import?name=${encodeURIComponent(f.name)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: await f.arrayBuffer(),
      });
      toast(`「${r.label ?? '外部件'}」装好了。`, 'ok');
      /* 走扩展页的重画入口（2026-12-02）：直接 renderPlugins() 会把「扩展」页头连
         类型段一起抹掉，只剩插件那一段的整页版式 */
      await repaintExtensions();
    } catch (err) {
      toast(err.message, 'error');
    }
  };
  input.click();
}

/**
 * 插件/连接器详情弹窗（2026-10-25）：卡改小后全文都搬到这里。
 * kind: 'panel' 界面插件 / 'conn' 连接器。动作做完关弹窗、重画列表。
 */
/*
 * 单点登录的进门链（2026-12-11 第二次修正，实报：新标签里是 E4010）。
 *
 * 「打开管理页」用 window.open 打开的是**系统浏览器**，它没有班底的会话票；
 * 直接开 SSO 入口会被认证挡下。所以先在班底这边要一条包了 `/shell/enter` 的链接
 * （和「系统浏览器打开文件」同一条通道），点的时候直接开它：先签票，再跳 SSO 入口。
 * 链接不落库；拿不到就退回它自己的登录页，不挡人。
 */
let ssoLink = { family: '', url: '', at: 0 };
async function primeSsoLink(family) {
  if (ssoLink.family === family && Date.now() - ssoLink.at < 10 * 60_000) return;
  try {
    const r = await post('/api/local/externals/sso/link', { family });
    ssoLink = r?.url ? { family, url: r.url, at: Date.now() } : { family: '', url: '', at: 0 };
  } catch {
    ssoLink = { family: '', url: '', at: 0 };
  }
}

export function openPlgDetail(kind, id) {
  const dlg = $('plgDlg'), body = $('plgDlgBody');
  /* 定高弹窗（2026-10-25 "详情卡大小要一致"）：form 是 flex 列 —— 头条钉住、正文自己滚、
     动作条吸底。动作条因此必须在 form 层（正文外），每次打开先清掉上回搬上去的。 */
  const form = dlg.querySelector('form');
  form.querySelector(':scope > .dlg-actions')?.remove();
  /* 维护按钮组（检查更新 / 更新）是打开时现挂到产品头那一行的，正文每回重写会带走它们；
     这里再兜一层：万一上次的残留在标题条里（老版本位置），一并清掉，别攒。 */
  form.querySelector(':scope > .dlg-head .dlg-head-check')?.remove();
  form.querySelector(':scope > .dlg-head .dlg-head-upd')?.remove();
  /* 软件详情比另外两种多一行网关胶囊，内容更高（2026-12-01 用户："这个窗口高度增加"）——
     给弹窗挂个标记，CSS 里只抬这一类的最小高度，不波及插件/连接器详情。 */
  dlg.classList.toggle('is-ext', kind === 'ext');

  if (kind === 'panel') {
    const p = S.plugins.find((x) => x.id === id);
    if (!p) return;
    $('plgDlgTitle').textContent = '界面插件详情';
    const tags = [
      '<span class="set-tag">界面</span>',
      p.installed ? '<span class="set-tag">已安装</span>' : '',
      p.installed && p.enabled ? '<span class="set-tag">启用中</span>' : '',
      p.installed && !p.enabled ? '<span class="set-tag">已停用</span>' : '',
      p.connector ? `<span class="set-tag">工具：${esc(p.connector)}</span>` : '',
    ].filter(Boolean).join('');
    let acts = '';
    if (p.valid && !p.installed) acts = `<button class="primary" data-dlg-act="install">安装</button>`;
    else if (p.valid && p.installed) {
      acts =
        `<button data-dlg-act="${p.enabled ? 'disable' : 'enable'}">${p.enabled ? '停用' : '启用'}</button>` +
        `<button class="danger" data-dlg-act="uninstall">卸载</button>`;
    }
    body.innerHTML = `
      <div class="plg-d-head">
        <div class="plg-ico" style="--ico-c:${CAT_COLORS.panel}">${PLG_ICONS.panel}</div>
        <div class="plg-d-who">
          <div class="plg-title"><b>${esc(p.label)}</b></div>
          <div class="plg-tags">${tags}</div>
        </div>
      </div>
      <div class="plg-desc">${esc(p.description || '（没有说明）')}</div>
      <div class="plg-meta">${esc(p.id)} · v${esc(p.version || '—')}</div>
      ${p.connector ? `<div class="plg-meta">给数字员工带的连接器：${esc(p.connector)}</div>` : ''}
      ${p.valid ? '' : (p.errors ?? []).map((e) => `<div class="plg-warn">${esc(e)}</div>`).join('')}
      ${acts ? `<div class="dlg-actions">${acts}</div>` : ''}
    `;
    /* 动作条一旦搬进 form，就不再是 body 的后代了 —— 事件必须挂到**搬走后的那个节点**上。
       2026-10-26 用户报「点击停用和卸载没有效果」：原按 body 查，一个按钮也查不到，
       onclick 全没绑上，按钮看着能点、点了什么也不发生（不报错、不请求、不关窗）。 */
    const bar = body.querySelector('.dlg-actions');
    if (bar) form.appendChild(bar);
    bar?.querySelectorAll('[data-dlg-act]').forEach((el) => {
      el.onclick = async () => {
        const act = el.dataset.dlgAct;
        if (act === 'uninstall') {
          if (!(await confirmDo(`卸载「${p.label}」？\n\n这会删掉 plugins/${p.id}/ 整个目录（市场源还在，可以再装回来）。`))) return;
        }
        el.disabled = true;
        try {
          if (act === 'uninstall') await api(`/api/plugins/${encodeURIComponent(p.id)}`, { method: 'DELETE' });
          else await post(`/api/plugins/${encodeURIComponent(p.id)}/${act}`, {});
          dlg.close();
          await repaintExtensions();
          renderList();
        } catch (err) {
          el.disabled = false;
          toast(err.message, 'error');
        }
      };
    });
    dlg.showModal();
    return;
  }

  /* 软件条目（2026-11-04）：现状 + 装法 + 它自己的入口（官网 / 面板） */
  if (kind === 'ext') {
    const e = (S.extSoftware?.catalog ?? []).find((x) => x.id === id);
    if (!e) return;
    const p = extSoftware().find((x) => x.id === id);
    $('plgDlgTitle').textContent = '软件详情';
    const mv = extManaged(id);
    const tags = [
      '<span class="set-tag">独立软件</span>',
      p?.installed ? '<span class="set-tag">已安装</span>' : '<span class="set-tag">未安装</span>',
    ].join('');
    const bits = [];
    /* 2026-11-29 用户去掉两行文案：「装它这件事，实际做的是：<下载命令/URL>」和「装在：<路径>」。
       前者把 github 直链糊在脸上、后者用户不需要知道路径。服务端 catalog 里 installCmd 字段
       仍在（安装流程还要用），只是界面不再展示。 */
    /* 可托管（词元驿站）的那颗「启用」开关**只画在卡片上**（2026-11-29 用户："这两个去掉。
       开关外面的卡上已经有了"）。详情里原来那份是复制品：同一个开关出现两次，还容易看成
       两个不同的东西。这里连带那行状态说明一起去掉 —— 卡片标签（运行中 / 已启用 · 没在跑 /
       未启用）已经把状态说完了。 */
    /* 网关状态：可托管的那种（宝螺/词元驿站）以 `mv.running` 为准 —— 跟卡片上的
       「运行中」标签、开关同一份数据；否则会出现"卡片说运行中、详情说没起"的自相矛盾
       （2026-11-30 用户截图）。非托管的仍看 declared 的 `p.gateway`。 */
    const gwPort = p?.gatewayPort ?? mv?.gatewayPort ?? null;
    const gwUp = mv ? mv.running : p?.gateway;
    /* 网关状态（2026-12-01 UI 美化）：原来是一行灰字"网关（127.0.0.1:18900）：在应答 ✓"，
       现在做成"指示灯 + 端口 + 运行中"的小胶囊，一眼看出通没通。
       端口由它自己决定（班底不再指定），这里只显示服务端从它 settings 读回来的那个数。 */
    if (gwPort) {
      bits.push(
        `<div class="plg-meta sw-gw"><span class="sw-dot${gwUp ? ' on' : ''}"></span>`
        + `网关 <code>127.0.0.1:${gwPort}</code>`
        + `<span class="sw-gw-state${gwUp ? '' : ' off'}">${gwUp ? '运行中' : '未运行'}</span></div>`,
      );
    }
    /* 面板分两种形态（2026-11-04 用户纠正）：Windows 上 magpie 是桌面软件，面板是它自己的窗口（不是网页）；
       Linux 上才是网页（端口 3430）。别在 Windows 上报"端口 3430 没起"——那是拿网页的尺子量窗口。
       **可托管的那种没有面板**（词元驿站是无界面服务），整段跳过 —— 否则会白说一句"点下面的按钮
       拉起来"，而下面压根没有那颗按钮（2026-11-29 实测截图里就是这样）。 */
    if (!mv && p?.panelKind === 'app') bits.push('<div class="plg-meta">它的面板：桌面软件自己的窗口（不是网页，点下面的按钮拉起来）</div>');
    else if (!mv && p?.panelPort) {
      /* 网页形态（Linux）没起时不要说半句 —— 下面有「把它的面板起起来」那颗按钮，
         别让人点一个打不开的链接（2026-11-04 thinkpad 实测：面板没起、链接照样给，点了是死页）。 */
      bits.push(
        `<div class="plg-meta">它自己的面板（端口 ${p.panelPort}）：${
          p.panel ? '起着' : e.serveCmd ? '没起 —— 点下面的按钮起它' : '没起'
        }</div>`,
      );
    }
    /* 装了但网关没起是最坑的状态 —— 被它接管的 agent 会全线 502，得喊出来。
       可托管的那种不喊：开关那行已经说了"已启用，但没在跑：<原因>"，再喊一遍是重复；
       而且它没有面板，"去它自己的面板看看"是句空话。 */
    const warn =
      !mv && p?.installed && p.gatewayPort && !p.gateway
        ? '<div class="plg-warn">装了但网关没起 —— 被它接管的 agent 会全线 502。去它自己的面板看看。</div>'
        : '';
    /* 最近一次安装任务（2026-11-04 用户："点击之后显示安装状态"）—— 状态在服务端，
       刷新/改天看都在。在装就不给安装按钮（重复点只会再排一个任务）。 */
    const t = S.extSoftware?.tasks?.[id] ?? null;
    const busy = !p?.installed && !!t && !t.done;
    if (busy) {
      bits.push(`<div class="plg-meta plg-desc-1line" data-ext-tail="${esc(id)}">${t.running ? '安装中…' : '排队中…'} ${esc(tailBrief(t))}</div>`);
    } else if (t?.status === 'failed') {
      bits.push(`<div class="plg-warn">上次安装没成：${esc(taskTail(t) || t.output?.slice(-200) || '（没有输出）')}</div>`);
    } else if (t?.status === 'done' && !p?.installed) {
      bits.push('<div class="plg-warn">上次任务报了「完成」，但这台机器上没认出它装好了 —— 点安装可以再来一遍。</div>');
    }
    /* 打开面板：桌面形态（Windows）→ 拉起它自己的窗口；网页形态（Linux）→ **只在面板起着时**
       给链接（没起就给死页，2026-11-04 thinkpad 实测踩到）；没起但表里有常驻命令 → 给它起起来。
       两条命令都在服务端那张表里，这里只发 id 与步骤（external-open / external-serve），边界不变。 */
    const panelUp = p?.panelKind === 'web' && !!p?.panel;
    /* 可托管的那种（词元驿站）**没有自己的面板** —— 它是无界面服务，界面上就是开关 + 起停。
       不加这个判断，Windows 上装好后会冒出一颗「打开它的面板」（那一步它根本没有），点了只报错。 */
    const hasPanel = !mv;
    let acts = '';
    if (!p?.installed && !busy) acts = `<button class="primary" data-dlg-act="ext-install">安装</button>`;
    else if (hasPanel && p?.installed && p.panelKind === 'app') acts = `<button class="primary" data-dlg-act="ext-panel">打开它的面板</button>`;
    else if (hasPanel && p?.installed && panelUp) acts = `<button class="primary" data-dlg-act="ext-panel">打开它的面板</button>`;
    else if (hasPanel && p?.installed && p.panelKind === 'web' && e.serveCmd) acts = `<button class="primary" data-dlg-act="ext-serve">把它的面板起起来</button>`;
    /* 检查更新（2026-12-01 用户："检查更新按钮放右上角"）：不进底部动作条 —— 那一排是
       「用这个软件」的动作（面板 / 管理页 / 官网），检查更新是「管这个软件」的维护动作，
       蹲到头部 ✕ 左边去。装了的才给：没装的直接「安装」拿到的就是最新。
       请求带 ?force=1 绕过服务端 10 分钟缓存：点这颗就是"现在查"。 */
    /* 两颗维护按钮（「检查更新」+「更新」）：2026-12-01 用户先要它们"放到标题后面，右对齐"，
       紧接着又说"放这里，放插件标题后面不是放上面"—— 最终位置是**产品头那一行的最右**
       （跟产品名 / 版本胶囊同一条基线），不在弹窗标题条（.dlg-head）里。
       `.plg-d-who` 是 flex:1，工具组作为 .plg-d-head 的最后一个孩子自然被顶到最右。
       都是「管这个软件」的维护动作，不进底部那排「用这个软件」（面板 / 管理页 / 官网）。
       「更新」常驻但默认禁用（还没查过 / 已是最新时灰着），查到新版才变绿并带上版本号 ——
       皮肤跟卡片上那颗「更新」一致（--ok 淡绿底绿字），不跟蓝色主操作抢。
       装了的才给：没装的直接「安装」拿到的就是最新。
       ⚠️ 产品头是 body.innerHTML 里才有的，所以这里只留声明 + 挂载函数，
       真正 append 在下面 body.innerHTML 之后调用（mountHeadTools）。 */
    const busyUpd = !!(t && !t.done && t.kind === 'external-install');
    let headTools = null;
    const mountHeadTools = () => {
      if (!p?.installed) return;
      const row = body.querySelector('.plg-d-head');
      if (!row) return;
      const wrap = document.createElement('div');
      wrap.className = 'plg-d-tools';
      const check = document.createElement('button');
      check.type = 'button';
      check.className = 'dlg-head-check';
      check.title = '现在就去查最新版本（绕过缓存）';
      check.textContent = '检查更新';
      const upd = document.createElement('button');
      upd.type = 'button';
      upd.className = 'dlg-head-upd';
      upd.textContent = '更新';
      upd.disabled = true;
      upd.title = '先点「检查更新」看看有没有新版本';
      wrap.append(check, upd);
      row.appendChild(wrap);
      headTools = { check, upd };
      check.addEventListener('click', () => runCheck(check));
      upd.addEventListener('click', () => doUpdate(upd));
    };

    /* 更新这件事本身（确认 → 排更新任务 → 关窗重画）：头部那颗按钮独立接线。
       确认话术与卡片那颗完全一致。 */
    const doUpdate = async (btn) => {
      const ok = await askConfirm({
        title: `更新${e.label}`,
        body: `更新前将先关闭正在运行的${e.label}，待新版下载并安装完成后自动重新启动，其数据不受影响。是否继续更新？`,
        ok: '更新',
        danger: false,
      });
      if (!ok) return;
      btn.disabled = true;
      try {
        await post('/api/install/tasks', { kind: 'external-install', family: id });
        dlg.close();
        toast(`正在更新${e.label} —— 先停掉，再下载最新版，装好会自动打开。`);
        await repaintExtensions();
        renderList();
      } catch (err) {
        btn.disabled = false;
        toast(err.message, 'error');
      }
    };

    /* 查到的结果画两处：底栏左下角一行文案（用户："发现新版本文案显示在左下角"）+
       头部那颗「更新」。latest 为 null = 还没查过 —— 两处都保持安静，不写"已是最新"。 */
    const paintLatest = (latest) => {
      const slot = form.querySelector('[data-ext-upd-result]');
      const hasNew = !!latest && cmpVer(latest, p?.version) > 0;
      if (slot) {
        if (!latest) {
          slot.hidden = true;
        } else if (hasNew) {
          slot.hidden = false;
          slot.className = 'sw-upd sw-upd-new';
          slot.innerHTML = `<span class="sw-upd-badge">新</span>`
            /* 「· 当前 v1.2.0」不要再加回来（2026-12-01 用户：\"这个当前v1.2.0去掉\"）——
               头部产品名右边已经有版本胶囊，底栏重复一遍只是噪声 */
            + `<span class="sw-upd-txt">发现新版本 <b>v${esc(String(latest))}</b>`
            + `${busyUpd ? '<span class="sw-upd-cur">· 正在更新中…</span>' : ''}</span>`;
        } else {
          /* 「✓ 已是最新版本（v1.3.0）」不再常驻底栏（2026-12-03 用户圈图：\"这个去掉\"）——
             头部那颗「更新」灰着、产品名右边的版本胶囊已经在说"它是新的"，这行只是噪声。
             底栏那块地方让给「移除」。 */
          slot.hidden = true;
          slot.innerHTML = '';
        }
      }
      if (!headTools) return;
      if (hasNew) {
        headTools.upd.disabled = busyUpd;
        headTools.upd.textContent = busyUpd ? '更新中…' : `更新到 v${esc(String(latest))}`;
        headTools.upd.title = busyUpd ? '正在更新，装好后会自动重新启动' : `把它更新到 v${esc(String(latest))}`;
      } else {
        headTools.upd.disabled = true;
        headTools.upd.textContent = '更新';
        headTools.upd.title = latest ? '已经是最新版本' : '先点「检查更新」看看有没有新版本';
      }
    };
    /* 点击接线统一在 mountHeadTools 里（按钮是后挂上去的，这里不再重复绑） */
    /* 检查动作（转圈 → 查 → 把结果交给 paintLatest 画）收在这一个函数里，头部按钮单独接线 */
    const runCheck = async (btn) => {
      btn.disabled = true;
      const old = btn.textContent;
      btn.textContent = '检查中…';
      /* 底栏不再同步写一句「正在检查更新…」（2026-12-03 用户截图："重复了，下面的去掉"）——
         转圈已经在这颗按钮上（检查中…），底栏再写一遍是同一件事说两遍。
         这里只把**上一次的结论**收起来（别让旧的"发现新版本"挂着），结果出来再由 paintLatest 画。 */
      const slot = form.querySelector('[data-ext-upd-result]');
      if (slot) {
        slot.hidden = true;
        slot.innerHTML = '';
      }
      try {
        const r = await api('/api/local/externals/updates?force=1');
        S.extLatest = r?.updates ?? {};
        const latest = S.extLatest[id] ?? null;
        paintLatest(latest);
        /* 底栏那行"已是最新"撤掉之后，点「检查更新」查完若是新的，得有一句回执 ——
           否则转了一圈、什么都没变，看着像没点上。 */
        if (latest && cmpVer(latest, p?.version) <= 0) {
          toast(`已是最新版本${p?.version ? `（v${p.version}）` : ''}`);
        }
        /* 卡墙重画：卡片上的「更新」按钮跟着这次结果出现/消失（弹窗开着，重画的是它背后的列表） */
        if (latest && cmpVer(latest, p?.version) > 0) await repaintExtensions();
      } catch (err) {
        if (slot) slot.hidden = true; // 查挂了就收起文案 —— 错误在 toast 里说，底栏不留半句话
        toast(err.message, 'error');
      } finally {
        btn.disabled = false;
        btn.textContent = old;
      }
    };
    /* 可托管的那种不再有「立即启动 / 停止」按钮 —— 上面那颗「启用」开关就是它
       （2026-11-29 用户："这个按钮改成启用禁用……跟 edge 里的拓展插件一样"）。
       没装的时候开关照样能拨，拨了会回一句"还没装"，比灰着不给拨更说得清。
       「打开管理页」（2026-11-29，2026-12-01 用户追问"管理页面入口怎么没了"后确认恢复）：
       词元驿站的真界面是个网页（`127.0.0.1:<网关端口>`）—— 账号池、渠道、Key 都在那儿配。
       **只在端口应答时可点**，没跑时灰着并说明原因。进去要登录（会话 cookie），
       它自己的登录页上有「从本机终端获取令牌」，这条流程归它管，班底不代填 key。 */
    if (mv && p?.installed) {
      const up = !!gwUp;
      const why = up
        ? `打开它自己的界面（127.0.0.1:${gwPort}）`
        : '它现在没在跑 —— 先到卡片上把开关打开';
      acts += `<button class="primary" data-dlg-act="ext-manage"${up ? '' : ' disabled'} title="${why}">打开管理页</button>`;
    }
    if (e.home) acts += `<button data-dlg-act="ext-home" title="在系统浏览器里打开它的项目主页">打开官网</button>`;
    body.innerHTML = `
      <div class="plg-d-head">
        <div class="plg-ico${e.icon ? ' plg-ico-img' : ''}"${e.icon ? '' : ` style="--ico-c:${CAT_COLORS.软件}"`}>${e.icon ? `<img src="${esc(e.icon)}" alt="" />` : PLG_ICONS.软件}</div>
        <div class="plg-d-who">
          <div class="plg-title"><b>${esc(e.label)}</b>${p?.version ? `<span class="plg-ver">v${esc(String(p.version))}</span>` : ''}</div>
          <div class="plg-tags">${tags}</div>
        </div>
      </div>
      <div class="plg-desc">${esc(e.note || '（没有说明）')}</div>
      ${e.downloadUrl ? `<div class="plg-meta">官方下载口：<a href="${esc(e.downloadUrl)}" target="_blank" rel="noopener">${esc(e.downloadUrl)}</a></div>` : ''}
      ${bits.join('')}
      ${warn}
      <div class="dlg-actions">
        ${/* 左下角换人（2026-12-03 用户："这个去掉，加一个移除按钮"）：
             原来常驻的「✓ 已是最新版本」撤掉，位置让给「移除」—— 删除类动作靠左、离主操作远点。
             装了的才给；没装的没什么可移除的。 */''}
        ${p?.installed ? `<button class="danger" data-dlg-act="ext-remove"${busyUpd ? ' disabled' : ''} title="${busyUpd ? '它正在更新 —— 等装完再移除' : '从这台机器上删掉它的程序（账号、通道这些数据留着）'}">移除</button>` : ''}
        ${/* 更新结果落到底栏左半边（2026-12-01 用户："发现新版本文案显示在左下角"）——
             只在**查到新版**时出现；「已是最新」不再占位（见 paintLatest）。 */''}
        <div class="sw-upd" data-ext-upd-result hidden></div>
        <div class="dlg-act-right">${acts}</div>
      </div>
    `;
    const bar = body.querySelector('.dlg-actions');
    if (bar) form.appendChild(bar);
    bar?.querySelectorAll('[data-dlg-act]').forEach((el) => {
      el.onclick = async () => {
        const act = el.dataset.dlgAct;
        if (act === 'ext-remove') {
          /* 移除 = 把这台机器上的**程序**删掉，数据目录（账号池、通道、用量）留着 ——
             跟安装时"程序 / 数据分开"是同一条口径：重装回来还是原来那份配置。
             服务端删之前会先停掉班底起的那个进程；不是班底起的会回一句"先自己停掉"。 */
          const ok = await askConfirm({
            title: `移除${e.label}`,
            body: `将从这台机器上删掉${e.label}的程序。它的账号、通道这些数据留在本机，以后重新装上还能接着用。是否继续？`,
            ok: '移除',
            danger: true,
          });
          if (!ok) return;
          el.disabled = true;
          try {
            await post('/api/local/externals/remove', { id });
            dlg.close();
            toast(`已移除${e.label}。`);
            await repaintExtensions();
            renderList();
          } catch (err) {
            el.disabled = false;
            toast(err.message, 'error');
          }
        } else if (act === 'ext-install') {
          dlg.close();
          await installSoftware(id, null);
        } else if (act === 'ext-panel') {
          if (p.panelKind === 'web') {
            // 网页形态：面板起着才有链接（没起的那条路径由「把它的面板起起来」那颗按钮兜住）
            window.open(p.panelUrl || `http://127.0.0.1:${p.panelPort}`, '_blank', 'noopener');
          } else {
            // 桌面软件的面板是它自己的窗口（Windows 上的 magpie）—— 排个 external-open，
            // 让这台机器自己把 exe 拉起来（命令出自服务端那张表，这里只发 id 与步骤）
            el.disabled = true;
            try {
              await post('/api/install/tasks', { kind: 'external-open', family: id });
              dlg.close();
              toast('打开了 —— 它的面板窗口应该已经弹出来（没看见就去任务栏找）。');
            } catch (err) {
              el.disabled = false;
              toast(err.message, 'error');
            }
          }
        } else if (act === 'ext-serve') {
          /* 网页形态的面板没起：让那台机器按表里那条常驻命令起它（`magpie daemon install --web --lan`）。
             起完面板端口就在了 —— 重新点开这里就能直接打开。 */
          el.disabled = true;
          try {
            await post('/api/install/tasks', { kind: 'external-serve', family: id });
            dlg.close();
            toast('在起它的面板了 —— 起好后重新点开这个软件，就能直接打开面板。');
            await repaintExtensions();
            renderList();
          } catch (err) {
            el.disabled = false;
            toast(err.message, 'error');
          }
        } else if (act === 'ext-manage') {
          /* 它的管理页：本机回环上的一个网页，用系统浏览器打开（和「打开官网」同一条路）。
             词元驿站开的是**进门链**：先签班底会话，再跳 SSO 入口（302 + Set-Cookie），
             最后落到 18063 已是登录状态。链没要到就退回它自己的登录页，不挡人。 */
          const openUrl = id === 'tokenstation' && ssoLink.family === id && ssoLink.url
            && Date.now() - ssoLink.at < 10 * 60_000
            ? ssoLink.url
            : `http://127.0.0.1:${gwPort}`;
          window.open(openUrl, '_blank', 'noopener');
        } else if (act === 'ext-home') {
          window.open(e.home, '_blank', 'noopener');
        } else if (act === 'ext-admin') {
          /* 它的管理页：本机回环上的一个网页，用系统浏览器打开（和「打开官网」同一条路）。
             登录由上面打开详情时的 primeExternalSso 静默换好会话（2026-12-11 单点登录）；
             换不到就退回它自己的登录页，不挡人。 */
          if (mv?.gatewayPort) window.open(`http://127.0.0.1:${mv.gatewayPort}/`, '_blank', 'noopener');
        }
      };
    });
    /* 启用 / 禁用那颗开关**只在卡片上**（2026-11-29 用户："这两个去掉。开关外面的卡上已经有了"），
       详情里不再有第二份 —— 所以这里没有它的接线。卡片的接线在下面 wirePlugins() 的 data-ext-sw 那段。 */
    /* 产品头已经渲染出来了 —— 这时才把「检查更新 / 更新」挂到标题那一行的最右 */
    mountHeadTools();
    /* 打开就把已知的检查结果摆出来：卡片上已经有「更新」的（S.extLatest 有值），
       这里的左下角文案和头部那颗按钮不该是空的。没查过就都保持安静。 */
    paintLatest(S.extLatest?.[id] ?? null);
    /* 词元驿站：先把「进门链」要到手，点「打开管理页」时直接开它（要不到就退回登录页） */
    if (id === 'tokenstation') void primeSsoLink(id);
    dlg.showModal();
    return;
  }

  /* 先认账本（装了的），再退市场/本机清单（没装的）—— 同一 id 两边都有时以账本为准 */
  const led = S.connectors.find((x) => x.id === id) ?? null;
  const c = led ?? publicCatalog().find((x) => x.id === id) ?? localConnectors().find((x) => x.id === id);
  if (!c) return;
  $('plgDlgTitle').textContent = '连接器详情';
  const req = (c.requires ?? []).length
    ? `<div class="plg-req">需要：${c.requires
        .map((r) => `${esc(r.key)}${r.present ? '' : '（当前环境里没有）'}`)
        .join('、')}</div>`
    : '';
  /* 清单里的同一条：描述、说明、下载口都只写在清单里，账本 normalize 不落这些字段。
     装了的那条也要回清单取 —— 只读 led 会拿到安装当时的旧文案（2026-12-03 改书面语后，
     老用户看到的就是上一版）。 */
  const cat = publicCatalog().find((x) => x.id === c.id) ?? null;
  const desc = (led ? cat?.description : c.description) ?? '';
  /* 说明只认清单（2026-12-03 用户："这句文案去掉"）：账本里的 note 是**安装当时**抄下来的
     清单文案，清单删了它还在，老用户会一直看到上一版。所以有清单条目就以清单为准（没有就不显示），
     只有清单里没有的个人连接器才回落到账本自己的 note。 */
  const note = cat ? cat.note ?? '' : c.note ?? '';
  /* 前置软件的下载指引（2026-12-03 用户："宝螺要专门去下载，连接器里应该给出下载指引"）。
     只在**本机还没装**时出现：已装的（led 且 available）不再劝人下载。
     只给一条链接、不做安装按钮 —— 这里是连接器，替另一款软件装东西会喧宾夺主。
     本机缺软件时不再另贴启动器吐的原始报错：那句里全是路径和环境变量，对普通用户没意义。 */
  const dl = cat?.download ?? c.download ?? null;
  const needDl = !!dl && (led ? led.available === false : true);
  const dlHtml = needDl
    ? `<div class="plg-dl">
        <div class="plg-dl-txt">本连接器需配合${esc(dl.label || '配套软件')}使用，请先在本机完成安装。</div>
        <a href="${esc(dl.url)}" target="_blank" rel="noopener">下载${esc(dl.label || '')}</a>
      </div>`
    : '';
  let acts = '';
  let actsLeft = '';
  let ledgerBits = '';
  let headTitle = `<b>${esc(c.label)}</b>`;
  let headTags = `<span class="set-tag">${c.transport === 'stdio' ? '本机' : '云端'}</span>`;
  let headRight = '';   // 头部最右：连接器是个启停开关（2026-12-03 用户："详情卡也放个开关"）
  if (led) {
    /* 装了的：左边只剩移除。启停已上卡片右上角的开关（2026-11-22 用户：
       "里面的控制按钮可以去掉了"）—— 同一件事不再摆两处，免得一个入口改了另一个人不知道。
       文案用「移除」不用「卸载」（2026-12-01 用户："因为是连接器，用卸载这个词容易理解成
       卸载软件"）—— 移除的只是这条接线记录，不删任何软件。
       **2026-12-03 用户："这个按钮放左边"** —— 删除类动作靠左、离主操作远一点，
       右边留给「打开面板」这类正向动作。 */
    actsLeft = `<button class="danger" data-dlg-act="uninstall">移除</button>`;
    /* 「打开面板」（2026-12-03 用户："右边加一个按钮：打开面板。点击之后可以打开宝螺的
       桌面窗口"）：连接器背后是**独立安装的桌面软件**时，把那个软件自己的窗口叫出来。
       只给清单里声明了 `app` 的连接器（echo / filesystem 这些只有进程，没有窗口）。
       **不因为「没装」把它灰掉**（2026-12-03 改）：这按钮是**补救路**（把软件自己的窗口叫出来），
       灰了就成死结 —— 没启动软件 → 连不上 → 不能打开面板 → 永远连不上。
       没装的时候点它，服务端会回一句"这台电脑上没找到它"，界面照实转达。 */
    const appLabel = cat?.app?.label ?? '';
    acts = appLabel
      ? `<button class="primary" data-dlg-act="open-app" title="${led.available === false ? '还没装它 —— 点了会把软件窗口叫出来（装好后才叫得动）' : '打开它自己的桌面窗口'}">${esc(appLabel)}</button>`
      : '';
    /* **详情只说人话**（2026-11-22 用户："不要展示技术性或者路径这些，用户是不懂技术的普通人"）。
       原来这里铺了五行技术内部件，全撤：
         · 完整启动命令（`E:\...\electron.exe E:\...\bridge.cjs`）
         · `给：codex、claude`（运行时是内部概念）
         · 工具原始名（`baoluo_parse_link`…，英文+下划线，对用户是乱码）
         · 凭据键名（`ELECTRON_RUN_AS_NODE（已写死）`）
         · source.kind（`local`，纯内部字段）
       能力件数（"接过 13 个工具"）也撤了 —— 2026-12-03 用户："这个文案去掉"。件数对用户
       不构成信息：知道 13 个和知道 3 个，都改变不了他"用不用它"的决定；工具名与说明仍留在
       账本里排障用。 */
    /* 2026-12-03 用户："你把那 13 条清单去掉" —— 详情里只报件数，不再逐条列工具。
       那份清单（每条工具自己写的一句说明）是当天早些时候加的，摆出来之后详情被拉得
       又长又碎，还都是"查作业/取消作业"这种管理工具。工具名与说明仍留在账本里排障用。 */
    /* 状态从"整行句子"回收成标签（2026-12-03 用户："重新检测按钮放到宝螺标题右边，
       已连接和版本标签放本机标签右边"）—— 详情头部跟卡片用同一套视线：
         名称 + 重新检测
         [本机][已连接][v1.4.2]
       两处看到的是同一排东西，不用再在详情里认第二套说法。长原因（连不上的报错、
       停用的缘由）退到 title，悬停才看，不再占正文一行。 */
    const probe = S.connProbe?.[led.id];
    const ver = S.connVersion?.[led.id];
    const chipBad = (tip) => `<span class="set-tag" data-connstatus="bad" style="color:var(--bad);border-color:var(--bad)" title="${esc(tip)}">未连接</span>`;
    const connChip = led.available === false
      ? chipBad('这台电脑上没找到它')
      : !led.enabled
        ? '<span class="set-tag" data-connstatus="off" title="已停用 —— 打开开关或点名称右边的「重新检测」才会去连">未连接</span>'
        : probe?.ok
          ? '<span class="set-tag" data-connstatus="ok" style="color:var(--ok);border-color:var(--ok)">已连接</span>'
          : probe
            ? chipBad(probe.error ?? '连不上')
            : S.connProbing?.[led.id]
              ? '<span class="set-tag" data-connstatus="waiting">检测中…</span>'
              : chipBad('还没检测过 —— 关掉再拨开开关就会真连一次');
    /* 「重新检测」已撤（2026-12-03 用户："去掉重新检测按钮"）：它和开关是同一件事的两颗入口 ——
       拨开开关本来就是绕开缓存真探一次（`probe:true`）。留两颗按钮只会让人挑。 */
    headTitle = `<b>${esc(c.label)}</b>`;
    headTags = [
      `<span class="set-tag">${c.transport === 'stdio' ? '本机' : '云端'}</span>`,
      connChip,
      ver ? `<span class="set-tag" data-connver="1">v${esc(String(ver))}</span>` : '',
    ].filter(Boolean).join('');
    /* 开关（2026-12-03 用户："详情卡也放个开关"）：卡上那颗的镜像，语义完全一致 ——
       拨开=真探一次、连不上就回弹；拨关=断开。同一份 `applyConnToggle`。 */
    headRight = `<label class="switch sm" title="${led.enabled ? '启用中 —— 关掉就不再接线' : '已停用 —— 打开就重新接线'}">
        <input type="checkbox" data-conn-toggle="${esc(led.id)}" ${led.enabled ? 'checked' : ''} /><span></span>
      </label>`;
    ledgerBits = `${(led.warnings ?? []).map((w) => `<div class="plg-warn">${esc(w)}</div>`).join('')}`;
  } else {
    acts = `<button class="primary" data-dlg-act="install">安装</button>`;
  }
  body.innerHTML = `
    <div class="plg-d-head">
      ${icoChip(plgIconFor(c), plgColorFor(c))}
      <div class="plg-d-who">
        <div class="plg-title">${headTitle}</div>
      </div>
      ${headRight}
    </div>
    ${headTags ? `<div class="plg-tags">${headTags}</div>` : ''}
    ${desc ? `<div class="plg-desc">${esc(desc)}</div>` : ''}
    ${req}
    ${dlHtml}
    ${note ? `<div class="plg-meta">${esc(note)}</div>` : ''}
    ${ledgerBits}
    ${led ? '' : (c.warnings ?? []).map((w) => `<div class="plg-warn">${esc(w)}</div>`).join('')}
    <div class="dlg-actions">${actsLeft}${acts ? `<div class="dlg-act-right">${acts}</div>` : ''}</div>
  `;
  /* 详情里那颗开关（2026-12-03 用户："详情卡也放个开关"）：跟卡上同一份逻辑，拨完就地重开
     这张详情 —— 开关自身和标签（已连接/未连接/版本）都从最新结论重画，别停在旧状态上。 */
  body.querySelectorAll('[data-conn-toggle]').forEach((el) => {
    el.onchange = async () => {
      const cid = el.dataset.connToggle;
      /* 拨开先给「检测中…」：真探最长 20s，这段时间开关已经在上、标签还写着「未连接」，自相矛盾。 */
      if (el.checked) {
        const chip = body.querySelector('.plg-tags [data-connstatus]');
        if (chip) chip.outerHTML = '<span class="set-tag" data-connstatus="waiting">检测中…</span>';
      }
      await applyConnToggle(el);
      if (dlg.open) openPlgDetail(kind, cid);
    };
  });

  /* 同上：动作条搬进 form 后要在 bar 上查，不能在 body 上查（否则按钮没监听） */
  const bar = body.querySelector('.dlg-actions');
  if (bar) form.appendChild(bar);
  bar?.querySelectorAll('[data-dlg-act]').forEach((el) => {
    el.onclick = async () => {
      const act = el.dataset.dlgAct;
      /* 打开它的桌面窗口（2026-12-03）：**不关详情** —— 窗口刚弹出来，人可能还想回头看一眼
         这里的状态；起失败了就地弹一句话。 */
      if (act === 'open-app') {
        el.disabled = true;
        try {
          const r = await post(`/api/connectors/${encodeURIComponent(c.id)}/open`, {});
          /* already（2026-12-03）：它已经在跑了，只是窗口在别处/被别的窗口盖住 ——
             别骗人说"打开了"，也别再起一个（宝螺没单实例锁，会叠出第二个窗口）。
             服务端回 ok 是**确认过窗口真的在**才回来的（2026-12-03 晚），所以这下敢说"出来了"；
             起不来会走 catch 把原因说清楚（以前是先弹"打开了"、再让人对着空桌面找）。 */
          toast(r?.already ? `${c.label}已经开着 —— 去任务栏把它叫到前面就行。` : `打开了 —— ${c.label}的窗口已经出来了。`);
        } catch (err) {
          toast(err.message, 'error');
        } finally {
          el.disabled = false;
        }
        return;
      }
      if (act === 'uninstall') {
        if (!(await confirmDo(`移除「${c.label}」？数字员工下次运行就用不到它了。`))) return;
      }
      el.disabled = true;
      try {
        if (act === 'install') {
          const r = await post('/api/connectors', { from: c.id });
          dlg.close();
          S.pluginTab = 'installed';
          S.connTab = 'installed';
          await repaintExtensions();
          toastConnInstalled(c.id, r);
          return;
        }
        if (act === 'uninstall') {
          await api(`/api/connectors/${encodeURIComponent(c.id)}`, { method: 'DELETE' });
        }
        dlg.close();
        await repaintExtensions();
      } catch (err) {
        el.disabled = false;
        toast(err.message, 'error');
      }
    };
  });
  /* 已经开着就不要再 showModal —— 对 open 状态的 dialog 再调会抛 InvalidStateError。
     「重新检测」是就地重画这张窗（同 kind 同 id），走的正是这条路。 */
  if (!dlg.open) dlg.showModal();
}



export function plgCatalogHTML() {
  const err = S.catalogError ? `<div class="plg-warn">${esc(S.catalogError)}</div>` : '';
  const panels = S.plugins.filter((p) => p.panel?.slot === 'plugins');   // settings.section 的不进市场（内置设置分节）
  /* 软件 / 界面插件拼在**同一面卡墙**（2026-11-22 用户："标题去掉，也不要区分…都放一起展示"）。
     连接器不再混进来 —— 它的「可添加」在连接器页，清单来源也是另一个接口。 */
  const probed = extSoftware();
  const cards = [
    ...(S.extSoftware?.catalog ?? []).map((e) => swCardHTML(e, probed)),
    ...panels.map(plgPanelCardHTML),
  ];
  if (!cards.length) return `${err}<div class="empty">清单是空的</div>`;
  return `${err}<div class="plg-grid">${cards.join('')}</div>`;
}



/* 「个人（本机来源）」这一页 2026-11-22 删掉：它画的本来就是账本里 source.kind='local' 的连接器，
   跟「已安装」重复；连接器拆成独立分节后，账本卡全在「连接器 › 已安装」里，
   手工添加的入口是那页页头右上的「＋ 添加连接器」。 */




/**
 * 页签切换（2026-11-22 用户："切换 tab 页面会闪"）：
 * 数据已经在内存里（renderPlugins 刚拉过），换页签只是换 #plgBody 的内容 ——
 * 不再走 renderPlugins 的全量重画（那条路先把整页抹成「加载中…」、再发 5 个
 * 请求重建整页，纯闪）。页签按钮在 #plgBody 外面，不用重建，只翻 on 态。
 */
/**
 * 只重画卡墙（页签钮不动）。
 *
 * 开关、安装这类**就地变化**走这条：数据已经在内存里（S.extSoftware 刚被接口回写），
 * 没必要整页重画 —— `renderPlugins` 会先把整页抹成「加载中…」再发几个请求，看着像闪。
 * 与连接器卡的 `paintConnBody()` 同一个理由。
 */
function paintPlgBody() {
  $('plgBody').innerHTML = S.pluginTab === 'catalog' ? plgCatalogHTML() : plgInstalledHTML();
  wirePlugins(); // 新 body 里的卡/按钮重新接线；页签钮是 onclick 覆盖式绑定，不会叠
}

function switchPlgTab(key) {
  S.pluginTab = key;
  const root = $('settingsView');
  root.querySelectorAll('[data-plgtab]').forEach((el) => el.classList.toggle('on', el.dataset.plgtab === key));
  paintPlgBody();
}

/**
 * 连接器卡的版本号（2026-11-22 用户："显示宝螺的版本号"）：
 * 版本来自 MCP 握手（initialize 的 serverInfo.version），唯一可靠来源是服务端探针
 * （POST /api/connectors/<id>/probe）。探针会真拉起进程，所以：①后台异步，不挡渲染；
 * ②5 分钟内不重复探（服务端另有 60s 缓存兜底）；③探到的版本就地往 .plg-tags 尾部
 * 补一枚小标签，不打扰布局。公开页没有账本卡，不探。
 */
const CONN_VER_TTL = 5 * 60 * 1000;

export async function probeConnVersions() {
  if (S.connTab === 'catalog') return;   // 清单卡没有账本条目，没得探
  const targets = (S.connectors ?? []).filter((c) => {
    if (!c.enabled) return false;                           // 已停用就不探 —— 省一次子进程拉起、也避免「已停用 + 未连接」重复
    /* 2026-12-03 用户："我安装了宝螺，这个地方怎么去检测呢？"——
       上一版这里有一条 `available === false 就不探`（想省一次进程），它把路堵死了：
       用户装完软件，列表里的 available 还是旧结论「没装」，于是永远不进探测队列，
       永远「未连接」。本机装没装**自己能变**，只有真探一次才知道 —— 这一行撤掉。
       代价是没装的连接器会多起一次子进程（几毫秒就失败），换来"装完立刻认"。 */
    if (c.builtin || c.transport !== 'stdio') return false;   // 内置的不上卡墙；http 探不了
    const at = S.connVersionAt?.[c.id];
    return !at || Date.now() - at > CONN_VER_TTL;
  });
  for (const c of targets) {
    S.connVersionAt = S.connVersionAt ?? {};
    S.connVersionAt[c.id] = Date.now();                       // 先记时间戳，防并发重复探
    /* 真正发起探测的那一刻才挂「检测中…」（2026-12-03）：卡上那枚标签据此显示，
       没有这个标记就不许写"检测中"，免得永远转圈。finally 里一定摘掉。 */
    S.connProbing = S.connProbing ?? {};
    S.connProbing[c.id] = true;
    post(`/api/connectors/${encodeURIComponent(c.id)}/probe`, {})
      .then((r) => {
        const ok = !!r?.ok;
        const ver = String(r?.serverInfo?.version ?? '').trim();
        /* 结论落进 S.connProbe（2026-12-01）：重画卡片/打开详情时要能直接说出
           「已连接 / 未连接」，不能只看开关。 */
        S.connProbe = S.connProbe ?? {};
        S.connProbe[c.id] = ok ? { ok: true } : { ok: false, error: String(r?.error ?? '').trim() || '连不上' };
        /* 工具件数也回写（2026-12-03）：卡上那句「接过 N 个工具」读的是 c.tools。
           （每条工具的说明 `toolDocs` 前端不再用 —— 详情里那份清单已按用户要求撤掉。） */
        if (ok) c.tools = Array.isArray(r?.tools) ? r.tools : c.tools;
        /* 「装没装」这个结论也跟着这一次真探走（2026-12-03）：探成功 = 它就在本机，
           列表里那份「没装」的旧结论必须一起翻篇，否则详情还挂着"请先在本机完成安装"、
           卡片还印着"这台电脑上没装它"。反过来探失败且服务端说没找到，也照实改掉。 */
        if (r && typeof r.available === 'boolean') c.available = r.available;
        if (ok && ver) {
          S.connVersion = S.connVersion ?? {};
          S.connVersion[c.id] = ver;
        }
        if (!ok) delete S.connVersionAt[c.id];   // 失败放开，下次进页再试
        const tags = document.querySelector(`[data-plgview="conn:${c.id}"] .plg-tags`);
        if (!tags) return;
        /* 先摘掉卡上已有的那枚状态（「检测中…」/「未连接」）。
           2026-12-03 用户截图："重复" —— 卡上有两枚「未连接」。原因是「本机没装」那一支
           忘了挂 data-connstatus，`querySelector` 摘不到它，探测失败后又**追加**了一枚。
           现在所有状态标签都带这个属性，这里也改成清干净（不只摘第一枚），双保险。 */
        tags.querySelectorAll('[data-connstatus]').forEach((el) => el.remove());
        if (ok) {
          tags.insertAdjacentHTML('beforeend', '<span class="set-tag" data-connstatus="ok" style="color:var(--ok);border-color:var(--ok)">已连接</span>');
          if (ver && !tags.querySelector('[data-connver]')) {
            tags.insertAdjacentHTML('beforeend', `<span class="set-tag" data-connver="1">v${esc(ver)}</span>`);
          }
        } else {
          tags.insertAdjacentHTML(
            'beforeend',
            `<span class="set-tag" data-connstatus="bad" style="color:var(--bad);border-color:var(--bad)" title="${esc(S.connProbe[c.id].error)}">未连接</span>`,
          );
        }
      })
      .catch(() => {
        delete S.connVersionAt[c.id];                         // 请求本身失败，下次进页再试
      })
      .finally(() => {
        if (S.connProbing) delete S.connProbing[c.id];         // 不管成没成，「检测中…」到此为止
      });
  }
}

/**
 * 连接器的启停开关 —— 卡上和详情里共用这一份（2026-12-03 用户："详情卡也放个开关"）。
 * 只改账本那一行；**不平移整页** —— 成功后就地重画卡墙（跟运行时开关同一条"别闪"的经验）。
 *
 * 拨开这一次带 `probe: true`（服务端绕开 60s 探针缓存真连一次，结论随响应回来），
 * 期间卡上标签先显示「检测中…」；拨关就清掉上一次的连接结论 —— 断开了不该还挂着「已连接」。
 * 进页/重画那一轮仍是原来的后台探测 + 缓存（那条逻辑没问题，不动）。
 * 返回值不用看：失败路径自己拨回开关、自己 toast、自己重画。
 */
async function applyConnToggle(el) {
  const id = el.dataset.connToggle;
  const enabled = el.checked;
  const card = el.closest('.plg-card');
  const setCardStatus = (html) => {
    const tags = card?.querySelector('.plg-tags');
    if (!tags || !html) return;
    const cur = tags.querySelector('[data-connstatus]');
    if (cur) cur.outerHTML = html;
    else tags.insertAdjacentHTML('afterbegin', html);
  };
  if (enabled) {
    setCardStatus('<span class="set-tag" data-connstatus="waiting">检测中…</span>');
    el.disabled = true;          // 探测最长 20s，别让人连点出第二个进程
  }
  try {
    const r = await api(`/api/connectors/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(enabled ? { enabled, probe: true } : { enabled }),
    });
    const c = S.connectors.find((x) => x.id === id);
    /* 账本以服务端回的为准（2026-12-03）：拨开但没连上时，服务端已经把 enabled 回滚成
       false 并在响应里带 `enabled:false` —— 这里若还照 `enabled` 记 true，界面会显示
       一个账本里并不存在的"开"。 */
    if (c) c.enabled = r && typeof r.enabled === 'boolean' ? r.enabled : enabled;
    S.connProbe = S.connProbe ?? {};
    S.connVersionAt = S.connVersionAt ?? {};
    if (enabled) {
      const p = r?.probe;
      if (p) {
        S.connProbe[id] = p.ok ? { ok: true } : { ok: false, error: String(p.error ?? '').trim() || '连不上' };
        /* 「装没装」以这一次真探为准（2026-12-03 用户："开关打开的时候先查是否安装宝螺、
           能否连上，如果连不上就不能打开"）。探失败时服务端会带 available:false + 原因。 */
        if (c && typeof p.available === 'boolean') c.available = p.available;
        /* 刚探到的工具件数顺手写回内存里的那一条：卡上「接过 N 个工具」读的是 c.tools，
           不回写的话要等下一次整页拉取才更新。 */
        if (p.ok && c) c.tools = Array.isArray(p.tools) ? p.tools : c.tools;
        const ver = String(p.serverInfo?.version ?? '').trim();
        if (p.ok && ver) S.connVersion = { ...(S.connVersion ?? {}), [id]: ver };
        S.connVersionAt[id] = Date.now();   // 刚真探过，重画后的后台探测别再来一遍
        if (!p.ok) {
          /* **连不上就不留着"开"**（2026-12-03 用户的口径）：服务端已回滚账本，
             这里只负责把话说清楚 —— 是"没装"还是"装了没连上"，两句不同的话。 */
          const said = String(p.error ?? '').trim() || '原因不明';
          delete S.connProbe[id];
          delete S.connVersionAt[id];
          toast(p.available === false
            ? `没打开：这台电脑上没找到它 —— ${said}`
            : `没打开：没连上 —— ${said}`, 'error');
          paintConnBody();
          return;
        }
      }
    } else {
      delete S.connProbe[id];
      delete S.connVersionAt[id];          // 下次打开开关/进页重新探
    }
    paintConnBody();
  } catch (err) {
    el.checked = !enabled; // 没存上就把开关拨回去，别让人以为真停了
    el.disabled = false;
    toast(err.message, 'error');
    paintConnBody();
  }
}

export function wirePlugins() {
  const root = $('settingsView');
  root.querySelectorAll('[data-plgtab]').forEach((el) => {
    el.onclick = () => switchPlgTab(el.dataset.plgtab);
  });
  // 连接器页的两枚页签（同一份接线函数给两个页面用，选择器各管各的，不会互相误绑）
  root.querySelectorAll('[data-conntab]').forEach((el) => {
    el.onclick = () => switchConnTab(el.dataset.conntab);
  });

  /* 小卡点开详情；卡内控件（安装钮、启停开关）自己有 handler，不冒泡成「看详情」 */
  root.querySelectorAll('[data-plgview]').forEach((el) => {
    el.onclick = (ev) => {
      if (ev.target.closest('button, .switch')) return;
      const [kind, id] = el.dataset.plgview.split(':');
      openPlgDetail(kind, id);
    };
  });

  /* 连接器卡右上角的启停开关（2026-11-22 用户："这里放一个开关控制启用停用"）。
     只改账本那一行；**不平移整页** —— 成功后就地重画卡墙（跟运行时开关同一条"别闪"的经验）。

     2026-12-03 用户："打开开关的时候，它不去读缓存，直接去测一下是不是连通的。"
     所以**拨开**这一次带 `probe: true`（服务端绕开 60s 探针缓存真连一次，结论随响应回来），
     期间标签先显示「检测中…」；拨关就清掉上一次的连接结论 —— 断开了不该还挂着「已连接」。
     进页/重画那一轮仍是原来的后台探测 + 缓存（那条逻辑没问题，不动）。

     2026-12-03 用户："详情卡也放个开关" —— 同一颗开关现在卡上和详情各有一枚，
     逻辑抽成 `applyConnToggle(el)` 一份，两处都调它，别写成两套会慢慢分岔的代码。 */
  root.querySelectorAll('[data-conn-toggle]').forEach((el) => {
    el.onchange = () => applyConnToggle(el);
  });

  /* 软件卡右上角那颗「启用」开关（2026-11-29 用户："卡片上加一个开关" → 之后改成启用/禁用）。
     与详情里那颗同一个接口、同一个语义：**拨开就现在起**，拨关就收掉班底起的那个。
     拨完就地重画卡墙（不平移整页），状态从接口回的 managed 写回内存。
     卡本身是「点击看详情」，`.switch` 已在上面那条 handler 里排除，不会误触。 */
  root.querySelectorAll('[data-ext-sw]').forEach((el) => {
    el.onchange = async () => {
      const id = el.dataset.extSw;
      const on = el.checked;
      el.disabled = true;
      try {
        const r = await putJson('/api/local/externals/enabled', { id, enabled: on });
        if (r?.managed) S.extSoftware.managed = r.managed;
        const mv = extManaged(id);
        if (on) {
          if (mv?.running) toast(mv.pid ? '已启用 —— 起来了。' : '已启用 —— 它本来就在跑。');
          else toast(r?.error || '已启用，但没起来。', 'error');
        } else {
          toast(r?.error ? `已禁用 —— ${r.error}` : '已禁用。');
        }
        paintPlgBody();
      } catch (err) {
        el.checked = !on; // 没存上就拨回去，别让界面显示一个没生效的状态
        el.disabled = false;
        toast(err.message, 'error');
      }
    };
  });

  /* 卡片上的「更新」（2026-12-01 用户："点击更新之后，提示用户会关闭当前插件进行更新。
     用户确认之后进行更新"）。确认框说清会先关再装再开；确认后走同一条安装任务通道
     （服务端会先停、装完再拉起，见 routes/localTasks.mjs 的 dist 分支）。 */
  root.querySelectorAll('[data-ext-update]').forEach((el) => {
    el.onclick = async (ev) => {
      ev.stopPropagation();   // 别冒泡成"点卡看详情"
      const id = el.dataset.extUpdate;
      const label = (S.extSoftware?.catalog ?? []).find((x) => x.id === id)?.label ?? '它';
      const ok = await askConfirm({
        title: `更新${label}`,
        body: `更新前将先关闭正在运行的${label}，待新版下载并安装完成后自动重新启动，其数据不受影响。是否继续更新？`,
        ok: '更新',
        danger: false,
      });
      if (!ok) return;
      el.disabled = true;
      try {
        const r = await post('/api/install/tasks', { kind: 'external-install', family: id });
        if (!r.task?.id) throw new Error('任务没排上');
        toast(`正在更新${label} —— 先停掉，再下载最新版，装好会自动打开。`);
        await repaintExtensions();   // 卡片立刻变成「更新中…」，进度由 watchBusySoftware 接着盯
        renderList();
      } catch (err) {
        el.disabled = false;
        toast(err.message, 'error');
      }
    };
  });

  root.querySelectorAll('[data-install]').forEach((el) => {
    el.onclick = async () => {
      el.disabled = true;
      try {
        const r = await post('/api/connectors', { from: el.dataset.install });
        // 装完回「已安装」——两个页面各记各的页签
        S.pluginTab = 'installed';
        S.connTab = 'installed';
        await repaintExtensions();
        toastConnInstalled(el.dataset.install, r);
      } catch (err) {
        el.disabled = false;
        toast(err.message, 'error');
      }
    };
  });

  /* 2026-10-25 用户口径：测/改撤掉、停/卸进详情弹窗 —— 行式条目的 data-probe/
     data-toggle/data-edit/data-del 接线随之移除（弹窗里自己绑 data-dlg-act）。 */

  root.querySelectorAll('[data-ext-install]').forEach((el) => {
    el.onclick = async (ev) => {
      ev.stopPropagation(); // 别冒泡成"点卡看详情"
      await installSoftware(el.dataset.extInstall, el);
    };
  });

  /* 卡片右上角「取消」（2026-12-03）：装到一半想停 —— DELETE 掉那件任务，
     服务端中止下载/杀掉安装进程，状态记 cancelled；这里重画一次，卡片退回"没装"。 */
  root.querySelectorAll('[data-ext-cancel]').forEach((el) => {
    el.onclick = async (ev) => {
      ev.stopPropagation();
      const id = el.dataset.extCancel;
      el.disabled = true;
      try {
        await api(`/api/install/tasks/${encodeURIComponent(id)}`, { method: 'DELETE' });
        toast('已取消这次安装。');
        await repaintExtensions();
        renderList();
      } catch (err) {
        el.disabled = false;
        toast(err.message, 'error');
      }
    };
  });

  watchBusySoftware();

  root.querySelectorAll('[data-manual]').forEach((el) => {
    el.onclick = () => openConnDialog(null);
  });
}

/**
 * 有「软件」条目正装着就**接着盯**（2026-11-04 用户："点击之后显示安装状态"）。
 *
 * 为什么独立于 installSoftware 的轮询：那份定时器活在点击那次渲染里 —— 用户一刷新
 * 页面它就没了，而任务在那台机器上**还在跑**。进度该跟「这台机器」页同一原则：
 * 状态在服务端，界面只负责接上（scheduleTaskPoll 同款思路）。做完才整页重画一次；
 * 跑的时候只就地改进度那行（2026-10-16 "页面不停刷新"的教训）。
 */
function watchBusySoftware() {
  clearTimeout(S.extWatchTimer);
  const busy = Object.entries(S.extSoftware?.tasks ?? {}).filter(([, t]) => t && !t.done);
  if (!busy.length) return;
  S.extWatchTimer = setTimeout(async () => {
    let dirty = false;
    for (const [family, t] of busy) {
      let next = null;
      try {
        next = (await api(`/api/install/tasks/${encodeURIComponent(t.id)}`)).task;
      } catch {
        continue; // 抖一下等下一轮
      }
      if (!next) continue;
      if (next.done) {
        dirty = true; // 做完/失败 —— 交给整页重画（探针也会跟着更新）
        /* 名字用中文标签，别把 id（tokenstation）直接怼给用户；catalog 里没有才退回去 */
        const hit = (S.extSoftware?.catalog ?? []).find((x) => x.id === family);
        const name = hit?.label || family;
        if (next.status === 'done') {
          S.pluginTab = 'installed';
          /* 绿色包装完给一句话：装 ≠ 启用 —— 开关还在卡片上，不说他会以为已经生效了 */
          if (hit?.installKind === 'dist') {
            toast(`「${name}」装好了 —— 把卡片上那颗开关打开就起来了。`);
          }
        } else {
          /* 任务输出末行带「装失败：」前缀（服务端 localTasks 写的），toast 上再重复一遍
             就成了"没装成：装失败：…"—— 去掉前缀，让理由直接接在冒号后面 */
          const why = (taskTail(next) || '看服务端日志').replace(/^装失败：/, '');
          toast(`「${name}」没装成：${why}`, 'error');
        }
      } else {
        const line = `${next.running ? '安装中…' : '排队中…'} ${tailBrief(next)}`.trim();
        for (const el of document.querySelectorAll(`[data-ext-tail="${CSS.escape(family)}"]`)) el.textContent = line;
      }
    }
    if (dirty) {
      await repaintExtensions();
      renderList();
    } else {
      watchBusySoftware(); // 接着盯
    }
  }, 1500);
}



/* ------------------------------------------------- 连接器：添加 / 修改
 *
 * **2026-11-22 用户拍板：不做界面化的字段翻译。**
 *   「这个是有技术含量的。即便你做成界面化，用户也不会用的。那不如省事一点，不做这个界面化的翻译。」
 * 弹窗里只剩一个 JSON 框，贴一段 `mcpServers`（形状与 Claude Desktop / Cursor / 本仓导出的
 * claude 配置一致，导出即导入）。纯解析在 ./connjson.mjs（不碰 DOM，能被 node 直接跑），
 * 这里只管提交和弹窗。
 */

export let connEditing = null;

/**
 * 提交。一次可能多条 —— 后端只有单条接口（POST / PATCH），这里逐条发，
 * 失败的收起来一次说完：**不做预览，但也不许静默吞掉**。
 * 改的时候 id 以账本那条为准（id 是账本键 + 工具名前缀，框里看得见、但不许顺手改）。
 */
export async function commitConnJson(text, editing) {
  const { list, ignored } = parseConnJson(text);
  const inPlace = !!editing && list.length === 1;
  const ids = [];
  const failed = [];
  for (const [id, body] of list) {
    try {
      if (inPlace) {
        await api(`/api/connectors/${encodeURIComponent(editing.id)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...body, id: editing.id }),
        });
        ids.push(editing.id);
      } else {
        await post('/api/connectors', body);
        ids.push(id);
      }
    } catch (err) {
      failed.push(`${id}：${err.message}`);
    }
  }
  return { ids, failed, ignored };
}

export function openConnDialog(entry) {
  connEditing = entry ?? null;
  $('connDlgTitle').textContent = entry ? `改连接器：${entry.id}` : '添加连接器';
  $('connJson').value = connJsonText(entry);
  /* 凭据只把**键名**说出来：值不下发（publicList 的安全口径），所以框里不写 env ——
     不写＝服务端 merge 保留原值。这行是给"我知道有个 token，但不想动它"的人看的。 */
  const keys = [...(entry?.env ?? []), ...(entry?.headers ?? [])].map((x) => x.key);
  $('connKeys').innerHTML = keys.length
    ? `<br>现有凭据键：${keys.map(esc).join('、')}。不动就别写，原值保留；要换才写进 env / headers。`
    : '';
  $('connDlg').showModal();
  setTimeout(() => $('connJson').focus(), 30);
}



/* ----------------------------------------------------- 运行时：设备 → CLI → 详情 */

// 加载态：右页头先写当前页标题（左栏只写「设置」），正文里说一声
export const rtLoading = (title) => `${headRow(`<b>${esc(title)}</b>`)}<div class="empty" style="padding:24px 4px">加载中…</div>`;



/**
 * 页头的「← 工作台」—— **2026-10-19 起不再调用**（用户要求统一去掉，见 headRow 的注释）。
 *
 * 当初加它的理由记在这儿，免得以后有人"发现"它没被用就删掉、过了半年又想不明白为什么要加：
 * 这些页的左栏一进来就换成了自己的列表，原来左栏顶上那条「‹ 工作台」就没了，
 * 只能靠页头那段灰面包屑点回去 —— 而面包屑第一段是灰的，一眼看不出能点。
 * 后来验证下来：**左栏那几行本身就够用**，按钮是重复入口。所以撤掉按钮，只留这份实现。
 */
export function backToWorkbench(label = '工作台') {
  return `<button class="icon-btn head-back" data-back-wb title="回${esc(label)}">
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor"
                 stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M14 6l-6 6 6 6" />
            </svg>
            <span>${esc(label)}</span>
          </button>`;
}



/**
 * 页头统一结构：左边标题（可以是一段 HTML，比如带徽标 / 输入框），右边按钮组。
 *
 * **不要返回按钮**（2026-10-19 用户第二次指着它说「统一去掉这个按钮」）。
 * 理由跟项目页那次一样，只是现在推广到全部子页：**每一页的左栏都已经写着"上一级"**
 *   · 项目 / 看板 —— 左栏是项目清单
 *   · 工作流 / 流程记录 —— 左栏是流程模板 / 发起记录清单
 *   · 定时任务 / 插件面板 —— 左栏是工具清单
 * 想回哪儿都能直接点那一行，页头再放一枚「← 工作台」就是同一件事的第二个入口，
 * 还白占页头最左边、把标题推得比别处靠右。
 *
 * 因此 `backToWorkbench` / `wireBackWb` 一对**保留但不再调用** ——
 * 留着是因为它们把"哪一页该回哪"这条知识写下来了（任务卡回看板、看板回项目），
 * 哪天要重新加回按钮，接线不用再猜一遍。
 */
export function headRow(titleHtml, actionsHtml = '') {
  return `<div class="detail-head head-row"><div class="head-title">${titleHtml || ''}</div>${
    actionsHtml ? `<div class="head-actions">${actionsHtml}</div>` : ''
  }</div>`;
}



/**
 * 接线页头那枚「← 上级」—— **2026-10-19 起不再调用**（按钮已从 headRow 里撤掉）。
 * 留着它是因为它把"哪一页回哪里"这条知识写下来了：任务卡回看板、看板回项目、
 * 其余回工作台。哪天要把按钮加回来，直接接这一根，不用每页重猜一遍。
 */
export function wireBackWb(root, back = () => openPlugins()) {
  root.querySelector('[data-back-wb]')?.addEventListener('click', () => {
    Promise.resolve()
      .then(back)
      .catch((e) => toast(e.message, 'error'));
  });
}



/**
 * 「上一级」点下去做什么 —— 面包屑的跳转表。
 *
 * 为什么要一张表 + 一次事件委托，而不是每处 `el.onclick = …`：
 *   · 页面是随时重建的（十几处 innerHTML），逐个绑定既啰嗦又会漏；
 *   · 页面里不该知道"怎么回项目/怎么回工作台"这些路由细节，写在这儿才好一起看。
 *
 * 值收一个 arg（比如「项目清单里选中它」）。指向的必须是**上一层**，不是"往回退一步"。
 *
 * ⚠️ 2026-10-19 设置 / 流程模块的面包屑撤掉之后，`settings` / `skills` / `flows`
 *    三个键没有宿主了，已删。`devices` / `device` 2026-10-20 又加回来了：
 *    这台机器页是单层页面，两个键都回到这里（CLI 详情页 2026-11-16 撤了）。
 *    以后要在别处用，照原样加回来即可：settings→openSettings('prefs')、
 *    skills→openSettings('skills')、flows→openWorkflows()。
 */
export const CRUMB_GO = {
  workbench: () => setNav('plugins'),   // 工作台宫格首页（点一级栏那条路，顺带收左栏）
  // 工作台里的几处
  // 带 arg 就是"项目清单里选中它"（面包屑里点某个项目的名字回到它的详情页）
  projects: (id) => openProjectsPage(id ?? undefined),
  board: () => openTaskBoard(),
  // 任务一级栏：点面包屑回到全局面板（2026-12-05 任务升成一级栏，跟 workbench 并列）
  tasks: () => { setNav('tasks', { skipOpen: true }); return openTaskBoard(); },
  // 这台机器页（旧的设备详情页 / CLI 详情页已撤，都回到这里）
  devices: () => renderMachinePage(),
  device: () => renderMachinePage(),
  // 设置子页（技能等）的面包屑回设置首页
  settings: () => openSettings('prefs'),
  // 技能详情的面包屑回技能列表
  skills: () => openSettings('skills'),
};



/**
 * 可点的面包屑（2026-10-19 起全站子页页头都用它）。
 *
 * items: `[{ label, to?, arg? }]` —— 最后一段**不传 to**（那是当前位置，不该点）。
 *   · `to` 是 `CRUMB_GO` 里的键，不是 URL；
 *   · `arg` 给需要 id 的那种（比如回某个项目）。
 *
 * 层级只表达"我在哪一层"，不承担"后退"——所以别把上一级的上一级也塞进来凑数，
 * 三层以内最好读；四层以上先想想是不是层级设计本身有问题。
 */
export function breadcrumb(items) {
  return `<nav class="crumb">${items
    .map((it, i) => {
      const sep = i ? '<span class="crumb-sep">›</span>' : '';
      if (!it.to) return `${sep}<span class="crumb-cur">${esc(it.label)}</span>`;
      return (
        `${sep}<button type="button" class="crumb-btn" data-crumb-to="${esc(it.to)}"` +
        `${it.arg != null ? ` data-crumb-arg="${esc(it.arg)}"` : ''}>${esc(it.label)}</button>`
      );
    })
    .join('')}</nav>`;
}



/**
 * 「局域网」那一行的状态话术已经不要了（2026-10-20 用户圈掉「已经开着 ✓」）：
 * 开/关由开关本身表达，"改了要点重启"由上面那句说明承担 —— 卡上不再有第三句话。
 */

/* 名字与实际对齐（2026-12-03）：运行时拆成自己的页之后，这个名字再叫 renderRuntimes
   就是在骗人 —— 它画的是「这台机器」。改名 renderMachinePage，调用方（settings 的分发、
   面包屑、machine.mjs 的兜底）一并改。 */
export async function renderMachinePage() {
  return renderDeviceList();
}



/* 「这台机器」页 —— 本机信息 + 远程连接 + 数据管理。
   2026-12-02：「关于」整页并进来，左栏不再有第二个入口。版本 / 机器名 / 实例 /
   服务地址原来在「关于」画一份、这页顶部的摘要行又画一份；现在收成顶部一张
   「本机信息」只读卡，桌面与手机同一份 DOM，机器的事只在一处说。
   同日再收一次口：「上次备份」不是机器事实，是数据管理的状态 —— 从本机信息卡
   挪到「数据管理」区，跟备份快照列表同源（那边本来就拉 /api/local/backups）。
   2026-12-03：「运行时」整块搬出去成了左栏自己的分节（renderRuntimePage）——
   这页回归"机器的只读事实 + 维护动作"，别再往里塞会长会变的东西。
   2026-12-04：用户拍板「维护与诊断」（打开日志目录 / 复制诊断信息）对用户没啥用，
   整节撤掉、不再渲染；服务端 /api/diagnostics* 两个接口保留，别处排障仍可调。 */

export async function renderDeviceList() {
  // 左栏只写「设置」（在 openSettings 里），这一页的标题「这台机器」在右页头
  $('settingsView').innerHTML = rtLoading('这台机器');

  /* 运行时那一块 2026-12-03 搬去自己的页了（见下面 renderRuntimePage），这页不再拉
     /api/devices —— 本机信息全部来自 /api/hello，「远程连接」卡自己拉 /api/lan，
     数据管理区自己拉 /api/local/backups。少一次请求，也少一处"哪个接口挂了"的分支。 */


  /*
   * 数据口径仍只有 /api/hello —— 服务端自己的答案，界面不写死版本字面量
   * （写死一份，升级时就出现「页面 1.1.0、服务 1.2.0」这种自相矛盾）。
   *
   * 窄屏（手机）与桌面的分工（2026-12-02 P0）：
   *   · 「本机信息」只读卡两种形态都画 —— 它只是信息，没有要动手的地方；
   *     只放用户看得懂的机器事实：产品 / 版本 / 机器名（2026-12-04 用户拍板：
   *     系统 / 实例标识 / 服务地址对用户没意义，不再显示）。
   *   · 数据备份（含「上次备份」）是**坐电脑上做的重管理**，手机不画
   *     （2026-11-03 用户拍板 "手机只要一部分功能"）—— 不是藏，是根本不进 DOM。
   *     所以「上次备份」随数据管理区一起只在桌面出现，别再往本机信息卡里补一份。
   *   · 「检查更新」只在桌面给：点了会把主机上的班底关掉重装，人正拿手机时
   *     看不了安装过程。
   */
  const narrow = document.body.classList.contains('mb-narrow');
  const hello = await api('/api/hello').catch(() => null);
  const canUpdate = !narrow && /^Windows/i.test(hello?.os ?? '');
  const infoRow = (label, valueHtml) =>
    `<div class="set-row"><span class="set-label">${label}</span>${valueHtml}</div>`;

  $('settingsView').innerHTML = `
    ${headRow('<b>这台机器</b>')}
    <div class="detail-body">
      <section class="set-sec">
        <div class="set-head"><b>本机信息</b><span class="set-tag">只读</span></div>
        <!-- 2026-12-04 用户拍板：卡内排版改宝螺「关于」页那种 —— 标签左列固定宽、
             值紧跟其右、行间不画线。卡外标题保留，只换卡内（.info-card 专属样式，
             不动全站 .set-row）。 -->
        <div class="set-box info-card">
          ${infoRow('产品', '<div class="machine-data">班底 <span class="sub">自托管的多 agent 协作平台</span></div>')}
          ${infoRow('版本', `<div class="about-ver">
              <div class="about-ver-line">
                <span class="machine-data">${hello?.version ? esc(`v${hello.version}`) : '—'}</span>
                ${canUpdate ? '<button type="button" class="btn-sm" id="machineCheck">检查更新</button>' : ''}
                <!-- 2026-12-12 用户：结果那句话跟在按钮后面，不要另起一行 -->
                <p class="about-upd-note" id="machineUpdNote" hidden></p>
                <!-- 2026-12-12 用户：查到新版本时，括号里给一颗「更新到此版本」的文字按钮
                     （原来括号里写的是"当前 vX"，冗余；两颗按钮都只要字，不要边框底色） -->
                ${canUpdate ? '<span class="about-upd-act" id="machineUpdAct" hidden>（<button type="button" id="machineApply">更新到此版本</button>）</span>' : ''}
              </div>
            </div>`)}
          ${infoRow('机器名', `<div class="machine-data">${esc(hello?.hostname || '—')}</div>`)}
        </div>
      </section>
      <!-- 「维护与诊断」2026-12-04 按用户拍板整节撤掉（对用户没啥用），别加回来。 -->
      <!-- 「远程连接」卡（2026-11-07 从旧安全页迁来；2026-11-08 起改纯运行期开关）：
           开/关 = netmode 的 remoteAccess 闸，渲染+接线都在 securityadmin.mjs 的
           mountRemoteAccessCard 里；不 await，别挡着下面两块先出来。 -->
      <div id="remoteMount"></div>
      ${narrow ? '' : '<div id="dmMount"></div>'}
    </div>`;

  /* 「远程连接」卡：页头下面第一块，不 await */
  mountRemoteAccessCard($('remoteMount'));
  /*
   * 按钮接线在 settings.mjs（它 import 了本文件，反过来 import 会成环）：
   * DOM 齐了就派事件，桌面手机两条分支都要走到 —— 别放在 narrow return 之后。
   */
  document.dispatchEvent(new CustomEvent('mb-machine-wire'));
  if (narrow) return;   // 手机上就两块：本机信息 + 远程连接开关
  /* 数据管理区：进页挂一次（里面的导出/导入按钮和快照列表跟模式无关，重挂反而白拉一遍接口） */
  renderBackupSection($('dmMount'));
}

/* 「运行时」页（2026-12-03 用户："把运行时单独拉出来作为设置的一个子菜单"）。
 *
 * 它原来长在「这台机器」页中间（远程连接 / 数据管理之间）。那页的标题是"机器的
 * 事实"——版本、系统、机器名、地址、备份；运行时是**另一类东西**：这台机器上装了
 * 哪些 agent CLI、接没接、版本多少，是自己会长、会变、要动手的一块。摆在同一页里，
 * 用户翻"机器信息"时被一屏运行时开关挡着，改运行时又得先滚过三块只读卡。
 *
 * 数据与接线一个字没动：整节还是 machine.mjs 的 paintLocalRuntimes（识别 / 开关 /
 * 增删全在里面，就地重画），这里只负责给它一个自己的页头和挂载点。
 * 手机不列这一条（见 settings.mjs 的 NARROW_HIDDEN）—— 运行时是坐电脑上做的重管理；
 * 但深链接（聊天气泡里的「设置 → 运行时」）照样能落进来，不能因为窄屏就白页。
 */
export async function renderRuntimePage() {
  $('settingsView').innerHTML = rtLoading('运行时');
  let list = [];
  try {
    list = (await api('/api/devices')).devices;
  } catch (err) {
    $('settingsView').innerHTML = `${headRow('<b>运行时</b>')}<div class="empty">${failHtml(err)}</div>`;
    return;
  }
  const localDev = list.find((d) => d.kind === 'local');
  $('settingsView').innerHTML = `
    ${headRow('<b>运行时</b>')}
    <div class="detail-body"><div id="rtMount"></div></div>`;
  if (!localDev) {
    $('rtMount').innerHTML = '<div class="empty">没认出这台机器的本机记录 —— 刷新一下再看。</div>';
    return;
  }
  paintLocalRuntimes($('rtMount'), localDev.id).catch(() => {});
}
