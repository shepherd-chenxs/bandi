//! 桌面薄壳。
//!
//! 它只做三件事：**拉起本地控制面 → 把窗口指过去 → 退出时收摊**。
//! 界面不在这里 —— 用 `apps/web`（`apps/desktop/ui/` 那第二套前端 2026-10-15 已删）。
//!
//! 分工：Rust 只管窗口与进程；"控制面起没起、要不要起、退出收不收"在
//! `apps/desktop/shell.mjs`（Node），与 `start.cmd` 共用 `apps/server/src/lifecycle.mjs`。
//! 分工的历史理由见 `docs/01-迭代版本包/产品决策.md`「2026-10-15 技术选型复审」；现行产品形态见 `docs/00-项目总基线/00.2 总体设计/bandi产品设计说明书.md`。
//!
//! `v1.0.0` 那条「SSH 服务器登记」线（`store` / `guide` / `keys` / `ssh` 四个模块、
//! 以及 `~/.bandi/servers.yaml` 那套登记册）已整体删除 —— 它跟"节点"模型相冲。
//! 真要做 SSH 传输时再看 git 历史。
//!
//! 启动防闪这条线（2026-10-22）是三步叠起来的，改之前先看 `pre_stage_geometry`
//! 上面那段长注释：
//!   ① `.visible(false)`：窗口先藏起来，页面加载完再露脸（消灭「建窗到首帧」那段底色）；
//!   ② 隐藏期就把几何摆成**最大化后的样子**（`pre_stage_geometry`）：show 那一刻没有尺寸变化，
//!      也就没有「边角还没画」的底色；
//!   ③ 底色跟着系统深浅色对齐（`align_background_with_theme`）+ 页面加载完再等 ~120ms：
//!      万一 WebView2 第一帧比 show 晚，露出来的也是页面同色。
//!
//! 断线兜底这条线（2026-10-22，用户实报「另一个窗口退出把服务带走，这个窗口裸露
//! `ERR_CONNECTION_REFUSED`」）也在这里：`watch_service` 每 1~2 秒探一次控制面，
//! 探不通就把 WebView 导航到 `offline.html`（`include_str!` 编进 exe）——
//! 服务被误杀导致的断连，**绝不允许再让用户看到 Edge 的原生错误页**。
//! 服务那一头"别被误杀"在 `apps/desktop/shell.mjs`（客户端登记 + 最后一个窗口收摊）。

mod shell;

use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::time::Duration;

use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::webview::PageLoadEvent;
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

/// 版本真源经 build.rs 注入的编译期常量。兜底页（offline.html）显示版本号时用它；
/// 窗口标题 2026-11-24 起不带版本（见 window_title）。
const APP_VERSION: &str = env!("APP_VERSION");

/// 窗口标题：固定「班底」。
///
/// 2026-11-24：不再带版本号 —— 版本看「我的」页（settings.mjs 的页脚 / 版本行，
/// 数据来自服务端 hello.version）。
/// 2026-12-12 用户拍板：标题只写产品名「班底」，**不拼任何状态后缀**
/// （以前是 `BANDI · 没起来` / `BANDI · 正在恢复连接`）—— 状态由页面内容表达，
/// 标题栏只负责告诉人「这是班底」。
fn window_title() -> String {
    "班底".to_string()
}

/// 「页面加载完后再等多久才露脸」。
///
/// `PageLoadEvent::Finished` = WebView2 的 `NavigationCompleted` = 文档 `onload`，
/// **不等于第一帧已经上屏**。实测（无头 Edge + CDP，2026-10-22）首帧比 load 晚 20~50ms；
/// 这段时间窗口露出来的就是窗口/WebView 的底色。压到 120ms 是给首帧 + 首屏渲染留余量，
/// 代价只是双击后多等这一瞬（总启动 ~1.9s，感知不到）。
const FIRST_PAINT_GRACE: Duration = Duration::from_millis(120);

/// 兜底：窗口建出来之后最多藏这么久。`about:blank` / 奇怪的加载失败可能不产生
/// `NavigationCompleted`（tauri-runtime-wry 对 about:blank 直接跳过导航），
/// 没有它窗口就可能永远不出现 —— 那比闪一下严重得多。
const SHOW_FALLBACK: Duration = Duration::from_secs(6);

/// 窗口只露一次脸。`on_page_load` 可能因为重定向/二次导航来好几次，别重复 show。
static SHOWN: AtomicBool = AtomicBool::new(false);

/// 是不是**真的要退出**（托盘菜单「退出班底」置位）。
///
/// 关闭按钮只把窗口藏进托盘（见 `CloseRequested` 那段），进程和控制面都留着 ——
/// 手机那头、局域网里别的设备都还连着它。只有这个旗子立起来，关窗才允许真的关。
static QUITTING: AtomicBool = AtomicBool::new(false);

/// 应用内更新是否正在跑（2026-12-09）。
///
/// 前端那道 `upgrading` 闸是**按页面**的：刷新页面、开第二个窗口都会重置，不能当
/// 唯一防线。这里再锁一道，同时点两次也只会有一个真去下载/安装。
static UPDATE_BUSY: AtomicBool = AtomicBool::new(false);

/// 下载中用户按了「取消下载」（2026-12-12 用户实报："下载慢，而且过程中无法取消"）。
///
/// 插件只给分片回调、没有 cancel 参数，所以取消只能是**把下载 task abort 掉**：
/// `update_install` 把「下载 + 安装」整条放进 task，这里立旗后 select 的另一条分支
/// abort 它 —— 连接随 future 一起断，不用等安装包下完。下一轮 `update_install`
/// 开头会复位。
static UPDATE_CANCEL: AtomicBool = AtomicBool::new(false);

/// 更新清单的两个入口（同一份 Release 上的两个资产）。
///
/// 2026-12-12 之前壳里只认 `latest.json`，而它的下载 URL 写死成 GitHub 直连 ——
/// 「设置 › 偏好设置 › 网络 › 国内镜像」那颗开关根本没接进来，用户看到的是
/// "开关开着、安装包还是从 github.com 慢慢拉"。现在发布同时挂 `latest-mirror.json`
/// （下载 URL 走 gh-proxy），壳按 `mirrorFirst` 决定先拉哪一份；签名校验仍由
/// 插件做，一条也不能少。
const GH_LATEST: &str =
    "https://github.com/shepherd-chenxs/bandi/releases/latest/download/latest.json";
const GH_LATEST_MIRROR: &str =
    "https://github.com/shepherd-chenxs/bandi/releases/latest/download/latest-mirror.json";
const GH_PROXY: &str = "https://gh-proxy.com/";

/// 「国内镜像」的真源是 `%APPDATA%\bandi\config.json` 的 `mirrorFirst`
/// （apps/server/src/config.mjs）。壳里也要读它，否则开关管不到自更新。
/// 没设过时按服务端同一个默认：开（2026-12-03 起国内镜像默认开）。
fn mirror_first() -> bool {
    let dir = match std::env::var("BANDI_DATA") {
        Ok(d) if !d.trim().is_empty() => std::path::PathBuf::from(d),
        _ => match std::env::var("APPDATA") {
            Ok(appdata) => std::path::PathBuf::from(appdata).join("bandi"),
            Err(_) => return true,
        },
    };
    let Ok(raw) = std::fs::read_to_string(dir.join("config.json")) else {
        return true;
    };
    let Ok(cfg) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return true;
    };
    cfg.get("mirrorFirst")
        .and_then(|v| v.as_bool())
        .unwrap_or(true)
}

/// 按「国内镜像」开关排好清单顺序的更新器：开 = 镜像清单在前，关 = 直连清单在前。
fn updater_for(app: &tauri::AppHandle) -> Result<tauri_plugin_updater::Updater, String> {
    use tauri_plugin_updater::UpdaterExt;

    let parse = |s: String| url::Url::parse(&s).map_err(|e| format!("更新地址不对：{e}"));
    let direct = parse(GH_LATEST.to_string())?;
    let mirror = parse(format!("{}{}", GH_PROXY, GH_LATEST_MIRROR))?;
    let endpoints = if mirror_first() {
        vec![mirror, direct]
    } else {
        vec![direct, mirror]
    };

    app.updater_builder()
        .endpoints(endpoints)
        .map_err(|e| format!("更新器没准备好：{e}"))?
        .build()
        .map_err(|e| format!("更新器没准备好：{e}"))
}

/// 提前返回（查不到更新 / 下载失败）时自动放锁；安装成功这条路进程会被安装器关掉，
/// 锁放不放已经无所谓了。
struct UpdateBusyGuard;
impl Drop for UpdateBusyGuard {
    fn drop(&mut self) {
        UPDATE_BUSY.store(false, Ordering::SeqCst);
    }
}

/// 把主窗口从托盘里找回来：还原 → 显示 → 提到前台。
///
/// 三个动作各管一件事，缺一个都有问题：`unminimize` 管"从任务栏最小化里出来"，
/// `show` 管"从托盘隐藏态回来"，`set_focus` 管"别只闪一下又被人盖住"。
/// 任何一步失败都吞掉 —— 窗口已经没了（比如正在退出）时不该 panic。
fn show_main_window(app: &tauri::AppHandle) {
    let Some(win) = app.get_webview_window("main") else {
        return;
    };
    let _ = win.unminimize();
    let _ = win.show();
    let _ = win.set_focus();
}

/// 小登录窗的尺寸（逻辑像素）。
///
/// 登录窗内容（2026-11-29 五次收紧后）：**没有卡片、没有标签行、没有副标题**，
/// 一列 340px 宽、整块 321px 高（实测；错误态把脚注那行换成红字，高度仍是 321 ——
/// 两态同高，表单绝不跳）。内容在壳里**靠上**摆：标题栏底 → 标识固定 26px，
/// 多出来的高度全部给脚下（`html.tb-shell .wrap` 的 `margin-bottom: auto`）。
/// 432 = 60（标题栏 44 + 16）+ 10（内容上边距）+ 321 + 24（富余）+ 16（下 padding），
/// 脚下约 41px；错误文案换到第二行时底部剩 ~21px，仍不滚。
/// 下限 408（富余归零），低于它就出滚动条。
/// 登录窗**不可缩放**（`set_resizable(false)`，双击标题栏也就最大化不了），
/// 登录成功后才由 `apply_window_mode` 切回主窗口（最大化、可缩放）。
const LOGIN_WINDOW_W: f64 = 480.0;
const LOGIN_WINDOW_H: f64 = 432.0;

/// 登录页的文档标题，来自 apps/server/src/auth.mjs 的 `<title>班底 · 登录</title>`。
///
/// 登录页和面板的 URL 都是 `/`（守卫直接回登录 HTML，不做 302），所以 URL 分不出来；
/// 文档标题是两者之间唯一稳定、又不依赖页面脚本的信号。`on_document_title_changed`
/// 挂在 WebView2 的 DocumentTitleChanged 上，静态 `<title>` 在解析 head 时就报过来，
/// 早于 `PageLoadEvent::Finished`，所以在「露脸」之前就能定下窗口形态。
const LOGIN_DOC_TITLE: &str = "班底 · 登录";

/// 窗口形态：小登录窗 / 主窗口。两者是**同一个 OS 窗口**的两种形态 —— 不另开第二个
/// window，Cookie、WebView2 会话与健康巡检都留在原地。
const MODE_UNKNOWN: u8 = 0;
const MODE_LOGIN: u8 = 1;
const MODE_MAIN: u8 = 2;

/// 当前页面的种类，由 `on_document_title_changed` 写入；每次导航 Started 清回 UNKNOWN。
static PAGE_MODE: AtomicU8 = AtomicU8::new(MODE_UNKNOWN);

/// 窗口已经切成的形态。避免同一形态重复 set_size / maximize（登录失败重渲染、
/// 面板普通刷新都会再走一次 Finished；后者不该把用户手动还原的窗口又顶成最大化）。
static WINDOW_MODE: AtomicU8 = AtomicU8::new(MODE_UNKNOWN);

/* ---------------------------------------------------------------- 健康巡检的节拍 */

/// 服务在的时候多久探一次。一次探活就是"一个 TCP 连接 + 几十字节 HTTP"，
/// 2 秒一次的开销可以忽略；再快也没意义 —— 断连后换页晚 2 秒，用户感觉不到。
const HEALTH_INTERVAL: Duration = Duration::from_secs(2);

/// 已经掉线时多久探一次。这段时间用户正面盯着兜底页，恢复得越快越好，
/// 而且这时候的请求都是"连不上立刻失败"，不会因为间隔变小而变贵。
const HEALTH_INTERVAL_OFFLINE: Duration = Duration::from_secs(1);

/// 单次探活的超时。回环地址上连一个本地服务，800ms 还没反应就是真没反应了
/// —— 比它长只会让"服务死了"这件事晚一点被发现。
const HEALTH_TIMEOUT: Duration = Duration::from_millis(800);

/// 连续几次探不通才翻兜底页（2026-10-22 第三轮）。
///
/// 一次失败就翻页太敏感：服务端事件循环被一次 >800ms 的同步任务（大库操作 / GC /
/// 杀软扫描）卡住时，窗口会闪一下兜底页、SPA 的内存态全丢，1 秒后又跳回来 —— 比不翻更糟。
/// 2 次 = 在线时最坏约 `HEALTH_TIMEOUT + HEALTH_INTERVAL * 2` 才判定断连，用户感知不到，
/// 但毛刺被滤掉了。**恢复侧仍然是一次成功就回去**（断连时宁快勿慢）。
const HEALTH_MISSES: u32 = 2;

/// 兜底页。`include_str!` 进二进制：服务没起来时**不能再依赖任何磁盘上的东西**。
const OFFLINE_HTML: &str = include_str!("offline.html");

/// 压掉 WebView2 的**默认网页右键菜单**（2026-11-28，用户实报「桌面端右键显示网页菜单栏」）。
///
/// WebView2 在 Windows 上右键会兜出一张浏览器菜单（刷新 / 打印 / 另存为……）——
/// 那是网页的东西，桌面壳里不该有。这里用 `initialization_script` 在**每个页面**
/// （包括 `data:` 兜底页 / 错误页）加载前注入一段脚本：`contextmenu` 一律
/// `preventDefault`，这张菜单就弹不出来了。
///
/// 两个保留项，别一刀切：
///   · **编辑框**（文本类 input / textarea / contentEditable）不拦 —— 右键剪切/复制/
///     粘贴是 Windows 文本编辑的原生习惯，砍掉等于丢了右键粘贴。普通按钮型控件
///     （checkbox / button）不在白名单里，照压；
///   · 页面**自己**的右键菜单不受影响：`app.mjs` 在 `#listBody` 上有 contextmenu
///     委托（卡片操作菜单），事件冒泡到 document 之前它先处理、并自带 preventDefault；
///     这段脚本只给"没人管的区域"兜底，不抢它的活。
///
/// 放壳里而不是 `apps/web`：浏览器里右键菜单是有用的（开发者要检查元素），这条约束
/// 属于"桌面壳"这个形态 —— 和 `disable_drag_drop_handler` 一个道理。
const SUPPRESS_WEB_CONTEXT_MENU: &str = r#"
document.addEventListener('contextmenu', function (e) {
  var t = e.target;
  var editable = t && (t.isContentEditable === true ||
    t.tagName === 'TEXTAREA' ||
    (t.tagName === 'INPUT' && /^(text|search|url|tel|password|email|number)$/.test(t.type)));
  if (!editable) e.preventDefault();
}, false);
"#;

/// 桌面壳小登录窗的页面侧接线（2026-11-29）。
///
/// 登录页（apps/server/src/auth.mjs）本身零脚本；它顶部那条 `#titlebar` 默认
/// `display:none`，这里在**文档开头**给 `<html>` 加 `tb-shell`，CSS 才把 44px
/// 标题栏显示出来，并给「最小化 / 关闭」接线。
///
/// 为什么放 initialization_script、不在登录页里放 `<script src>`：
///   · 登录闸只放行 `/icons/` 这类公开静态资源，`/js/*.js` 在没有会话时直接 401
///     （登录页的表单与图标能过，脚本过不去）；
///   · 登录页的 CSP 是 `script-src 'self'` + index.html 的内联脚本哈希，往登录页塞
///     内联脚本还得改 CSP 白名单 —— 壳的注入两道都不经过，最省事也最稳。
///
/// `tb-shell` 加在**每个** Tauri 页面（面板自己也会加，幂等；错误页 / 兜底页没有
/// `#titlebar`，这个类对它们没有样式作用）。接线只认「有 tbMin + tbClose、没有 tbMax」
/// 的页面 —— 面板有最大化按钮 `tbMax`，由 apps/web/js/titlebar.mjs 自己接，别重复绑。
///
/// 用 MutationObserver 等 `<html>` 出现：initialization_script 在文档创建时执行，
/// documentElement 不一定已经有；等它一出现就加类，赶在首帧之前，标题栏占的 44px
/// 不会让卡片跳一下。
const LOGIN_WINDOW_CHROME: &str = r#"
(function () {
  function mark() {
    var el = document.documentElement;
    if (!el) return false;
    el.classList.add('tb-shell');
    return true;
  }
  if (!mark()) {
    var obs = new MutationObserver(function () {
      if (mark()) obs.disconnect();
    });
    obs.observe(document, { childList: true, subtree: true });
  }

  var wireTries = 0;
  function wire() {
    var min = document.getElementById('tbMin');
    var close = document.getElementById('tbClose');
    // 面板页也有 tbMin / tbClose，但它还有 tbMax；登录页只有两颗。
    if (!min || !close || document.getElementById('tbMax')) return;

    var api = window.__TAURI__ && window.__TAURI__.window;
    if (!api || !api.getCurrentWindow) {
      // withGlobalTauri 的脚本与 IPC 初始化有极小的时序差：最多再等 1 秒。
      if (window.__TAURI_INTERNALS__ && wireTries++ < 20) setTimeout(wire, 50);
      return;
    }
    var win = api.getCurrentWindow();
    function swallow(p) { if (p && typeof p.catch === 'function') p.catch(function () {}); }
    min.addEventListener('click', function () { if (win.minimize) swallow(win.minimize()); });
    close.addEventListener('click', function () { if (win.close) swallow(win.close()); });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', wire);
  } else {
    wire();
  }
})();
"#;

pub fn run() {
    tauri::Builder::default()
        /*
         * 单实例必须注册在**最前面**（插件的硬要求）：第二个实例在这一步就把参数转给
         * 第一个实例、自己退出，窗口根本不会建出来。
         *
         * 回调做的事：把已经活着的那个窗口翻出来。场景是"开机自启已经开着一个，
         * 用户又双击了桌面图标"—— 看到同一个窗口抬到前台，而不是两个窗口抢同一个服务。
         */
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            show_main_window(app);
        }))
        /*
         * 自身更新（v1.8.9）。配置在 tauri.conf.json 的 `plugins.updater`：
         * 端点指 Release 上的 latest.json，公钥是 minisign 那把（发布时用私钥
         * 给安装包签名，这里用它验）。安装走 NSIS 的 updater 模式：`/S /UPDATE /R`，
         * 静默装、装完把应用重新拉起来 —— 见 installer.nsi 的 .onInstSuccess。
         */
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            pick_directory,
            pick_file,
            update_check,
            update_install,
            update_cancel
        ])
        .setup(|app| {
            // 起控制面（最多等 45 秒）。这段时间还没有窗口 —— 用户看到的是"程序正在启动"。
            //
            // 安装包里那份 Node 从**资源目录**拿：`bundle.resources` 把 `binaries/node.exe`
            // 放成了资源，Windows 上它就在 exe 旁边。拿不到也不致命 —— shell::find_node
            // 还会找便携/开发布局的随包 Node；找不到就明确报错，绝不用 PATH 上的 node。
            let packaged = app
                .path()
                .resolve("node.exe", tauri::path::BaseDirectory::Resource)
                .ok();
            let launch = match shell::find_root() {
                Some(root) => shell::launch(&root, packaged.as_deref()),
                None => shell::Launch::Failed {
                    message: "没找到安装根：往上找了六层，既没看到源码仓库（apps/desktop/shell.mjs + Cargo.toml），\
                              也没看到安装布局（apps/desktop/shell.mjs）。\n\n\
                              用环境变量 BANDI_HOME 指一下目录（仓库根或安装目录都行），再把程序放回去启动。"
                        .to_string(),
                },
            };

            let (target, ready) = match &launch {
                shell::Launch::Ready { url, owned } => {
                    eprintln!(
                        "[壳] 控制面就绪 {url}（{}）",
                        if *owned { "本次由壳启动，退出会收掉" } else {
                            // 2026-10-22 第三轮：收不收已经跟 owned 无关了 —— 按窗口引用计数，
                            // 由「最后一个窗口」决定。这里只说复用，别说"不动它"（那句现在是错的）。
                            "复用已有服务（收不收由最后一个窗口决定）"
                        }
                    );
                    (url.clone(), true)
                }
                shell::Launch::Failed { message } => {
                    eprintln!("[壳] 没起来：{message}");
                    (error_page(message), false)
                }
            };

            let url: tauri::Url = match target.parse() {
                Ok(u) => u,
                Err(e) => {
                    // 到这一步基本只可能是我们自己拼错了 URL；退一张最小错误页，别黑屏
                    error_page(&format!("地址不合法：{e}"))
                        .parse()
                        .unwrap_or_else(|_| tauri::Url::parse("about:blank").expect("about:blank"))
                }
            };

            /*
             * 判断"这次导航是不是我们自己的页面"用的就是它：`http://127.0.0.1:<port>`。
             * 错误页是 `data:`，origin 是 `null`，对不上 —— 正好用来区分「正常页」和「错误页」。
             */
            let app_origin = url.origin().ascii_serialization();
            let target_is_blank = url.as_str() == "about:blank";

            /*
             * 巡检要用的完整地址，**趁 `url` 还没被 Builder 吃掉**先留下：
             * 局域网模式下它带着 `?token=…`，恢复时得原样跳回去，否则会把用户丢到登录页。
             */
            let app_url: tauri::Url = url.clone();

            let title = window_title();

            let win = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url))
                .title(title)
                /*
                 * **不在这里写 `.maximized(true)`**（2026-11-29 小登录窗改造）。
                 *
                 * 窗口现在有两种形态：未登录时是 480×432 的小登录窗，登录后才铺满工作区。
                 * 建窗时还不知道页面是登录页（要等文档标题报过来），所以最大化挪到
                 * `on_page_load` 里由 `apply_window_mode` 决定：
                 *   · 主窗口 → 在 show **之前** `maximize()`。此时窗口还藏着，tao 先记下
                 *     MAXIMIZED 标志、到 `show()` 才补 `ShowWindow(SW_MAXIMIZE)`；而
                 *     `pre_stage_geometry` 已经把几何撑成工作区，WebView2 提前按最终尺寸
                 *     画完 —— 2026-10-22 那条防闪链路原样保留；
                 *   · 登录窗 → 只缩成 LOGIN_WINDOW_W×LOGIN_WINDOW_H 并居中，不最大化。
                 *
                 * 用户要的是"点最大化那个效果"（铺满工作区、保留任务栏），不是
                 * `.fullscreen(true)` 独占全屏 —— 形态切回主窗口时仍然是同一种最大化。
                 *
                 * 尺寸两条留着，**不是冗余**：用户一旦还原主窗口（双击标题栏 / 拖标题栏），
                 * 降落的就是这个 1024×688，最小 880×600 —— 否则会是系统随手给的大小。
                 *
                 * 2026-10-22：还原尺寸从 1280×860 一路等比例缩到 1024×688（×0.8，比例 1.488 不变）。
                 * 用户嫌还原后偏大，先 0.9（1152×774）再 0.8。等比缩小要按同一条比例算两个数，
                 * 只改一个窗口比例就歪了。再小要注意：宽度 880 是下限，高度 688 已贴近 600 的最小值，
                 * 再缩就得同时松动 min_inner_size —— 那要看 UI 在 880 以内还能不能排得下。
                 */
                /*
                 * **自绘标题栏**（2026-11-28，用户看着原生那 32px 的细条问"这是原生的吗？
                 * 改成自定义的，高度增加一些"）。
                 *
                 * 控制面正常时窗口**不带原生装饰**：标题栏改由页面画（apps/web/index.html
                 * 顶部的 `#titlebar`，44px、能拖拽、双击最大化，最小化/最大化/关闭走 IPC）。
                 * 拖拽/双击是 Tauri 内置脚本认 `data-tauri-drag-region`（drag.js，注入每页），
                 * 按钮那三个命令在 capabilities 里单独放行。
                 *
                 * ⚠️ 只在 `ready` 时才关：`ready == false`（error_page）和 `watch_service`
                 * 掉线兜底（offline.html）都是 `data:` URL —— origin 是 `null`，IPC 发不出去
                 * （capability 的 `remote.urls` 匹配不了 null，见 offline.html 文件头的说明），
                 * 页面画不出能用的窗口按钮。所以那两个场景**保持原生标题栏**（`set_decorations`
                 * 在两处导航翻转时同步切换），用户在兜底页上照样有最小化/关闭和系统右键菜单。
                 *
                 * 边缘缩放与最大化贴边不用我们管：tao 对无边框窗口在 WM_NCHITTEST 里做了
                 * 整圈边框命中（event_loop.rs，仅未最大化时），最大化时 WM_NCCALCSIZE 收进
                 * 工作区（连自动隐藏任务栏那 1px 都留了）。
                 */
                .decorations(!ready)
                /*
                 * 关掉壳层的文件拖放接管（2026-11-08 修「看板拖卡拖不动」）。
                 *
                 * Tauri 2 在 Windows 上默认给 WebView2 换上自己的 IDropTarget（用来发
                 * DragDropEvent 文件拖入事件），这一换把 WebView2 原生的 HTML5 拖拽
                 * 整个压掉了 —— dragstart/dragover/drop 一个都不触发，看板拖卡在壳里
                 * 完全失灵（浏览器里正常，所以此前没暴露）。面板从头到尾没用过 Tauri
                 * 的文件拖入事件（web/js 里 grep 不到一处），关掉是纯赚。
                 * Tauri 文档原文：disable it "to use HTML5 drag and drop APIs on the
                 * frontend on Windows since we replace the drag drop handler of WebView2"。
                 */
                .disable_drag_drop_handler()
                /*
                 * 压掉默认网页右键菜单（2026-11-28，见 `SUPPRESS_WEB_CONTEXT_MENU` 的注释）。
                 */
                .initialization_script(SUPPRESS_WEB_CONTEXT_MENU)
                /*
                 * 小登录窗的页面侧接线（`tb-shell` + 最小化/关闭）。见
                 * `LOGIN_WINDOW_CHROME` 的注释：登录页零脚本，且 /js 下的脚本没会话时
                 * 被登录闸 401，所以这段只能从壳里注入。
                 */
                .initialization_script(LOGIN_WINDOW_CHROME)
                /*
                 * **release 先藏起来，等页面画完再露脸；debug 建窗即显示。**
                 *
                 * 窗口一创建就可见的话，从创建到 WebView 画出第一帧之间的那一小段，
                 * 露出来的是**窗口/WebView 自己的底色**，浅色主题下就是一道黑边（用户实报）。
                 *
                 * 藏起来的代价是"启动时多等一瞬才出窗"，但这段时间窗口根本不存在，
                 * 用户看到的是双击后正常的那点延迟，不会有任何闪烁。
                 */
                /* debug 构建直接显示：调试壳要保证双击必定出窗，不能把可见性押在
                   WebView2 的导航/首帧事件上；release 仍走「藏到首帧再露脸」防闪。 */
                .visible(cfg!(debug_assertions))
                /*
                 * 页面种类 = 文档标题（登录页和面板的 URL 都是 `/`，见 LOGIN_DOC_TITLE 的注释）。
                 * 这里只记 PAGE_MODE，**不动窗口** —— 导航还在进行时切形态会把上一个页面
                 * 缩/放得很突兀；真正切窗口统一在 `PageLoadEvent::Finished` 里做。
                 */
                .on_document_title_changed(|_win, title| {
                    let mode = if title.trim() == LOGIN_DOC_TITLE {
                        MODE_LOGIN
                    } else {
                        MODE_MAIN
                    };
                    PAGE_MODE.store(mode, Ordering::SeqCst);
                })
                /*
                 * 页面加载完 → 定窗口形态 → 再等一小段（`FIRST_PAINT_GRACE`）→ 露脸。
                 *
                 * 为什么不在回调里直接 show：① 这里跑在 WebView2 的事件线程上，show 之前
                 * 睡在这儿会卡事件，所以 sleep 放到新线程；② `Finished` 只是 `onload`，
                 * 第一帧可能还差 20~50ms（实测），等够再 show 才不露底色。
                 *
                 * 形态由 PAGE_MODE 定（标题回调写的，通常早于 Finished；`wait_page_mode`
                 * 再兜一小段）：
                 *   · 第一次露脸：先 `apply_window_mode`（登录窗缩尺寸 / 主窗口先 maximize），
                 *     再等首帧、show —— 与隐藏期预摆几何是同一条防闪链路；
                 *   · 窗口已经露脸（退出登录 → 登录页 / 登录成功 → 面板）：页面加载完再切，
                 *     避免把上一个页面缩/放一下；
                 *   · 兜底页（data:）/ 错误页：不套登录形态，保持原来的原生标题栏路径。
                 *
                 * 三种落地形态：
                 *   · 控制面正常（http://127.0.0.1:<port>/…）→ 等 `FIRST_PAINT_GRACE` 再 show；
                 *   · 没起来（data: URL 错误页）→ 没有"等首帧"的意义，立刻 show；
                 *   · 地址都不合法（about:blank 兜底）→ 它根本不一定有导航事件，靠 `SHOW_FALLBACK`。
                 * 另外初始的 about:blank 文档也可能报一次 Finished，那不是我们的页面，跳过。
                 */
                .on_page_load(move |win, payload| {
                    match payload.event() {
                        PageLoadEvent::Started => {
                            // 新文档开始加载：标题还没来，先清掉上一个页面的种类，
                            // 免得这次 Finished 读到上一次导航残留的 MODE_LOGIN。
                            PAGE_MODE.store(MODE_UNKNOWN, Ordering::SeqCst);
                        }
                        PageLoadEvent::Finished => {
                            let page = payload.url().as_str().to_string();
                            if page == "about:blank" && !target_is_blank {
                                return; // 初始空白导航，真正的页面还没来
                            }
                            let win = win.clone();
                            let is_app = !app_origin.is_empty()
                                && app_origin != "null"
                                && page.starts_with(&app_origin);
                            let shown = SHOWN.load(Ordering::SeqCst);
                            std::thread::spawn(move || {
                                if is_app {
                                    // 标题回调正常会先到；晚到 / 没到时最多再等 200ms。
                                    // 仍判不出来就按主窗口走 —— 与改造前的行为一致。
                                    let page_mode = wait_page_mode();
                                    if !shown {
                                        let mode = if page_mode == MODE_UNKNOWN {
                                            MODE_MAIN
                                        } else {
                                            page_mode
                                        };
                                        apply_window_mode(&win, mode);
                                        std::thread::sleep(FIRST_PAINT_GRACE);
                                        show_once(&win, false);
                                    } else if page_mode != MODE_UNKNOWN {
                                        apply_window_mode(&win, page_mode);
                                    }
                                } else if !shown {
                                    // data: 错误页：原生标题栏 + 固定大小居中。
                                    // 不沿用「最大化」：隐藏窗口上的 maximize() 会被 tao 跳过，
                                    // 落到错误页上可能只是一个很小的窗口，内容根本看不清。
                                    if !ready {
                                        size_failure_window(&win);
                                    }
                                    show_once(&win, false);
                                }
                            });
                        }
                    }
                })
                /*
                 * 窗口与 WebView 自身的底色，作为**兜底**（2026-10-22）。
                 *
                 * 真正兜住第一帧的是上面的「藏起来 + 等首帧 + 隐藏期先摆好几何」；
                 * 这条只在两种情况下还有用：
                 *   · 万一将来有人把 `.visible(false)` 去掉 / 改成可见建窗；
                 *   · 窗口已经 show 出来之后若发生二次导航 / 局部白屏，WebView 仍会短暂填这个色。
                 *
                 * 这里先写深色（`:root` 默认档），建完窗立刻按系统深浅色改（见
                 * `align_background_with_theme`）—— 因为 Builder 阶段还不知道主题。
                 */
                .background_color(tauri::webview::Color(8, 9, 10, 255))
                .inner_size(1024.0, 688.0)
                .min_inner_size(880.0, 600.0)
                /*
                 * 外链兜底（2026-10-26，用户实报「去 GitHub 建一个 →」点了没反应）：
                 * 页面里的外链全是 target="_blank"，WebView2 的 NewWindowRequested
                 * 默认被 wry 静默吞掉 —— 壳里点任何外链都没反应。根因修法：
                 * 拦下来交系统默认浏览器开，壳自己永远不冒子窗口。
                 */
                .on_new_window(|url, _features| {
                    open_in_system_browser(url.as_str());
                    tauri::webview::NewWindowResponse::Deny
                })
                .build()?;

            align_background_with_theme(&win);

            /*
             * ───────────────── 托盘 · 关闭即收起（2026-12-01）─────────────────
             *
             * 用户原话："我需要窗口，退出退到托盘态。就是常规软件的那种做法。"
             * 也就是微信 / QQ / Discord 那套：× 不等于退出，只是把窗口收起来；
             * 托盘图标常驻，左键点它把窗口找回来，右键菜单里才有真正的「退出」。
             *
             * 为什么这一步非有不可（不只是体验）：窗口一关 → 没有窗口了 →
             * `RunEvent::ExitRequested` → `shell::stop()` 把控制面一起收掉，
             * 手机端和局域网里别的设备会立刻断连。收藏到托盘意味着**服务继续在跑**，
             * 和"关掉软件"是两件不同的事。
             *
             * 图标用 icons/icon.png（512×512，靠系统缩放出 16/32 各档）：
             * 不开 image-png feature 的话 Image::from_bytes 不认 PNG。
             */
            let tray_show = MenuItem::with_id(app, "tray-show", "打开班底", true, None::<&str>)?;
            let tray_quit = MenuItem::with_id(app, "tray-quit", "退出班底", true, None::<&str>)?;
            let tray_menu = Menu::with_items(app, &[&tray_show, &tray_quit])?;
            TrayIconBuilder::with_id("bandi-tray")
                .icon(tauri::image::Image::from_bytes(include_bytes!(
                    "../icons/icon.png"
                ))?)
                .tooltip("班底")
                .menu(&tray_menu)
                /*
                 * 左键直接开窗、右键才弹菜单 —— Windows 上绝大多数托盘程序是这个手感
                 * （默认行为是左键也弹菜单，那样点一下只会看到两条菜单，开不了窗）。
                 */
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "tray-show" => show_main_window(app),
                    "tray-quit" => {
                        /*
                         * 先立旗、再收摊、最后退出。
                         *
                         * 立旗：`CloseRequested` 的拦截认这个旗，不立的话 `exit` 会在
                         * "最后一个窗口关闭"那一步被自己挡住，变成点了退出没反应。
                         * 收摊：`shell::stop()` 幂等（拿不到子进程就直接返回），
                         * 这里先收一次是为了不依赖事件循环一定走到 `RunEvent::Exit` ——
                         * 万一没走到，控制面就成了没人管的孤儿进程。
                         */
                        QUITTING.store(true, Ordering::SeqCst);
                        shell::stop();
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_main_window(tray.app_handle());
                    }
                })
                .build(app)?;

            /*
             * 关闭按钮的拦截。
             *
             * 前端三颗窗口按钮走的是 `win.close()`（`titlebar.mjs` 与登录窗注入的
             * `LOGIN_WINDOW_CHROME`），所以这里拦 `CloseRequested` 就够，前端一行不用改。
             *
             * `prevent_close()` 之后必须**显式 hide()**：只拦不藏，窗口会留在原地不动，
             * 看起来就是"点了没反应"。
             */
            let win_for_close = win.clone();
            win.on_window_event(move |event| {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    if !QUITTING.load(Ordering::SeqCst) {
                        api.prevent_close();
                        let _ = win_for_close.hide();
                    }
                }
            });

            /*
             * 隐藏期就把窗口摆成「最大化后的几何」—— 这是 2026-10-22 修「启动闪一下」的关键一步，
             * 原因写在这条函数自己的注释里。只在 Windows 上做（Win32 调用）。
             * 只有自绘标题栏（无边框）这条路才摆：错误页是带原生栏的普通窗口，SetWindowPos
             * 设的是**外框**矩形，把它撑到工作区会让边框溢出屏幕（见 pre_stage_geometry 内部）。
             */
            #[cfg(windows)]
            pre_stage_geometry(&win, ready);

            // 兜底：迟迟等不到 NavigationCompleted 时，到点也要露脸（见 SHOW_FALLBACK 的注释）。
            // 没等到页面种类就把窗口最大化露出来（老口径），别把 480×432 的登录窗尺寸
            // 当成主窗口的默认大小。
            let fallback = win.clone();
            std::thread::spawn(move || {
                std::thread::sleep(SHOW_FALLBACK);
                if ready {
                    show_once(&fallback, true);
                } else {
                    // 错误页：固定尺寸居中，别走「没定过形态就最大化」那条（见 size_failure_window）
                    size_failure_window(&fallback);
                    show_once(&fallback, false);
                }
            });

            /*
             * 起健康巡检（`ready == false` 时不用起：那条路已经是本地错误页 `error_page`，
             * 服务压根没起来过，没什么可巡检的，而且那时窗口地址是 data: URL、没有端口）。
             *
             * ⚠️ 先说清**不用重做的那件事**：首次加载不存在"服务还没好就怼 External URL"的竞态 ——
             * `ready` 只在 `shell.mjs` 报 `READY` 之后才成立，而那句是它 `waitHealthy`（探活成功）
             * 之后才写的。所以这里要防的是另一个时序：**页面已经开着，服务后来没了**
             * （2026-10-22 实报：另一个窗口退出时把服务一起收走了）。
             */
            if ready {
                match app_url.port() {
                    Some(port) => watch_service(win.clone(), app_url.clone(), port),
                    None => eprintln!(
                        "[壳] 窗口地址里没有端口，跳过了健康巡检 —— 断线时只能看到 WebView 自己的错误页"
                    ),
                }
            }

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("启动桌面薄壳失败")
        .run(|_app, event| {
            /*
             * 真正的退出只有两条路会走到这儿：
             *   · 托盘菜单「退出班底」→ `app.exit(0)`；
             *   · 系统关机 / 注销（窗口被系统强关）。
             *
             * 点窗口的 × **不会**进来 —— 那条在 setup 里被 `CloseRequested` 拦成 hide 了。
             * 收摊仍然交给 Node 那半（它按"还有没有别的窗口在用"判断，见 shell.mjs）。
             */
            if let tauri::RunEvent::ExitRequested { .. } | tauri::RunEvent::Exit = event {
                shell::stop();
            }
        });
}

/// 等 `on_document_title_changed` 把页面种类报过来。
///
/// 静态 `<title>` 在解析 head 时就触发 DocumentTitleChanged，正常比
/// `PageLoadEvent::Finished` 早；这里只是给"标题回调晚到"留一条窄兜底 —— 每 10ms
/// 看一次，最多 200ms。判不出来返回 UNKNOWN，调用方按主窗口兜底（老行为）。
fn wait_page_mode() -> u8 {
    for _ in 0..20 {
        let mode = PAGE_MODE.load(Ordering::SeqCst);
        if mode != MODE_UNKNOWN {
            return mode;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    MODE_UNKNOWN
}

/// 把同一个窗口切成登录窗 / 主窗口。幂等：`WINDOW_MODE` 已经是目标形态就直接返回。
///
/// 登录窗：480×432、居中、不可缩放/不可最大化，标题写「班底 · 登录」（任务栏可见）。
/// 主窗口：可缩放、最小 880×600、标题回 `BANDI`、最大化。
///
/// 所有 setter 都是**投递到主线程执行**的（Tauri 的 dispatcher 保序），所以这里可以
/// 从 on_page_load 的工作线程调用；执行顺序就是调用顺序：
///   · 登录窗先 `unmaximize` 再 `set_size` —— 最大化状态下 set_size 只改还原尺寸，
///     视觉上不缩；
///   · 登录窗先放宽 `min_size` —— 建窗时写的是主窗口的 880，不放宽就缩不到 480；
///   · 主窗口先恢复 min_size 再 `maximize`，别让登录窗的尺寸卡住主窗口。
fn apply_window_mode(win: &tauri::WebviewWindow, mode: u8) {
    if mode != MODE_LOGIN && mode != MODE_MAIN {
        return;
    }
    /*
     * 标题每次都对齐，不受下面的幂等早退影响：`watch_service` 掉线/恢复时会重写标题，
     * 如果掉线前是小登录窗，这个函数会因为形态没变而早退，任务栏标题就停在主窗口的名字上。
     */
    if mode == MODE_LOGIN {
        let _ = win.set_title(LOGIN_DOC_TITLE);
    } else {
        let _ = win.set_title(&window_title());
    }
    if WINDOW_MODE.swap(mode, Ordering::SeqCst) == mode {
        return;
    }

    if mode == MODE_LOGIN {
        let _ = win.unmaximize();
        let _ = win.set_resizable(false);
        let _ = win.set_maximizable(false);
        let _ = win.set_minimizable(true);
        let _ = win.set_min_size(Some(tauri::LogicalSize::new(LOGIN_WINDOW_W, LOGIN_WINDOW_H)));
        let _ = win.set_size(tauri::LogicalSize::new(LOGIN_WINDOW_W, LOGIN_WINDOW_H));
        let _ = win.center();
        /*
         * 登录页底色（apps/server/src/auth.mjs 的 --bg）：缩窗/重排时露出来的边
         * 不是主窗口的底色。登录页本身没有手动主题开关，跟随系统 —— 与 win.theme() 同源。
         */
        let bg = match win.theme() {
            Ok(tauri::Theme::Light) => tauri::webview::Color(0xf4, 0xf6, 0xf9, 255),
            _ => tauri::webview::Color(0x0f, 0x11, 0x16, 255),
        };
        let _ = win.set_background_color(Some(bg));
        eprintln!("[壳] 切到小登录窗 {LOGIN_WINDOW_W}×{LOGIN_WINDOW_H}");
    } else {
        let _ = win.set_resizable(true);
        let _ = win.set_maximizable(true);
        let _ = win.set_minimizable(true);
        let _ = win.set_min_size(Some(tauri::LogicalSize::new(880.0, 600.0)));
        align_background_with_theme(win);
        let _ = win.maximize();
        eprintln!("[壳] 切回主窗口（最大化）");
    }
}

/// 露脸 + 拿焦点，**只做一次**。
///
/// 由后台线程调用（见调用处注释）：`WebviewWindow` 是 Clone + Send 的，`show()` /
/// `set_focus()` 会被 Tauri 投递到主线程执行，不要求当前就在主线程。
///
/// `maximize_if_unset`：只在 `SHOW_FALLBACK` 那条"页面加载事件迟迟不来"的兜底路径
/// 传 true —— 还没定过形态就按老口径最大化，别把 1024×688/480×432 当成最终尺寸。
fn show_once(win: &tauri::WebviewWindow, maximize_if_unset: bool) {
    if SHOWN.swap(true, Ordering::SeqCst) {
        return;
    }
    if maximize_if_unset && WINDOW_MODE.load(Ordering::SeqCst) == MODE_UNKNOWN {
        let _ = win.maximize();
        WINDOW_MODE.store(MODE_MAIN, Ordering::SeqCst);
    }
    let _ = win.show();
    let _ = win.set_focus();
    /*
     * 露脸之后才补「还原尺寸」（见 `fix_restore_size`）。
     *
     * 为什么不能提前补：`SetWindowPlacement(showCmd = SW_SHOWMAXIMIZED)` 会**把隐藏窗口显示出来**
     * ——2026-10-22 真机日志实测 `visible` 从 false 变 true。提前调等于把「藏到首帧」这条
     * 自己拆了（而且那一下正好露在页面还没画的时刻，就是用户看到的那一闪）。
     * 所以顺序只能是：隐藏期只摆几何（`pre_stage_geometry`）→ show →
     * 在这个已经最大化的窗口上把 rcNormalPosition 写回 1024×688（同状态，视觉无变化）。
     *
     * ⚠️ 只有主窗口（`MODE_MAIN`）能走这一条：`fix_restore_size` 的 showCmd 是
     * SW_SHOWMAXIMIZED —— 登录窗会被顶成最大化，起不来那张错误页（`MODE_UNKNOWN`）
     * 也会被撑满，`size_failure_window` 定的固定尺寸就白设了。
     */
    #[cfg(windows)]
    if WINDOW_MODE.load(Ordering::SeqCst) == MODE_MAIN {
        fix_restore_size(win);
    }
}

/// 把窗口层与 WebView2 层的默认底色对齐到**页面首帧的实际底色**。
///
/// 为什么：从 show 到页面第一帧上屏之间，露出来的是这两层的底色。原来写死深色 `#08090a`，
/// 浅色主题用户就会看见一下深色闪 —— 页面自己的首帧底色（`apps/web/index.html` 的
/// 内联 style）是 `#f7f8f9`，两者正好相反。
///
/// 取值来源：`win.theme()` 读的是 Windows 系统深浅色（`AppsUseLightTheme`），
/// 与页面内联脚本的 `prefers-color-scheme` **同源**，所以默认 `bandi.theme='system'` 的用户
/// 一定对得上。手动把主题设成与系统相反的用户覆盖不到 —— 那种情况由「隐藏期先摆好几何 +
/// 等 120ms」兜住，不会露底色。
fn align_background_with_theme(win: &tauri::WebviewWindow) {
    let color = match win.theme() {
        Ok(tauri::Theme::Light) => tauri::webview::Color(0xf7, 0xf8, 0xf9, 255),
        _ => tauri::webview::Color(0x08, 0x09, 0x0a, 255),
    };
    let _ = win.set_background_color(Some(color));
}

/// 窗口还藏着的时候，先把它撑成「最大化后的几何」。
///
/// **为什么必须提前摆**：`tao` 对**不可见**窗口刻意跳过 `ShowWindow(SW_MAXIMIZE)`
/// （tao-0.37.1 `window_state.rs:360-373`，注释原话 "This is to avoid the window from
/// flashing"）。于是从建窗到 `show()` 之间，窗口一直是 `inner_size` 的 1024×688，
/// WebView2 也只按这个尺寸布局/绘制。`show()` 里才补 `SW_MAXIMIZE`：窗口几何瞬间变成全屏，
/// 但 WebView2 还没来得及 resize/重绘 —— 多出来的边角露出的是**窗口底色**
/// （浅色主题下就是「黑框一闪」）。2026-10-22 逐帧录屏确认过：show 后头 3~6 帧，
/// 内容还缩在左上角 1024×688 的框里，右边/下边是窗口底色。
///
/// 做法就一句 `SetWindowPos`：把窗口撑到**工作区**大小（隐藏期也生效），WebView2 跟着
/// `WM_SIZE` 重新布局/绘制。这样 `show()` 那一刻「窗口几何 = 最大化后的几何」，
/// 没有尺寸变化，也就没有"边角还没画"。
///
/// ⚠️ **别在这里顺手改「还原尺寸」**：`SetWindowPlacement(showCmd = SW_SHOWMAXIMIZED)`
/// 会把隐藏窗口**直接显示出来**（真机日志实测 可见性 false → true），等于把「藏到首帧」
/// 这条自己拆了。还原尺寸在露脸之后补（见 `fix_restore_size`）。
///
/// 失败就静默放弃（窗口照样能出来，只是回到原来那条「show 时才最大化」的路）。
///
/// `ready == false`（错误页、带原生标题栏）时不做：这条函数按**无边框窗口**摆几何
/// （SetWindowPos 设外框矩形＝客户区），带装饰的窗口这么设会让边框溢出工作区几像素。
/// 错误页是罕见兜底路径，直接跳过、走「show 时才最大化」的老路就行。
#[cfg(windows)]
fn pre_stage_geometry(win: &tauri::WebviewWindow, ready: bool) {
    if !ready {
        return;
    }
    use windows::Win32::Foundation::RECT;
    use windows::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        SetWindowPos, SWP_NOACTIVATE, SWP_NOOWNERZORDER, SWP_NOZORDER,
    };

    let Ok(hwnd) = win.hwnd() else { return };

    // 工作区 = 最大化后窗口能占的那块（要减掉任务栏）。读不到就退回主显示器整块。
    let mut work = RECT {
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
    };
    unsafe {
        let monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
        let mut info: MONITORINFO = std::mem::zeroed();
        info.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
        if GetMonitorInfoW(monitor, &mut info).as_bool() {
            work = info.rcWork;
        }
    }
    if work.right <= work.left || work.bottom <= work.top {
        if let Ok(Some(mon)) = win.primary_monitor() {
            let pos = mon.position();
            let size = mon.size();
            work = RECT {
                left: pos.x,
                top: pos.y,
                right: pos.x + size.width as i32,
                bottom: pos.y + size.height as i32,
            };
        } else {
            return;
        }
    }

    let _ = unsafe {
        SetWindowPos(
            hwnd,
            None,
            work.left,
            work.top,
            work.right - work.left,
            work.bottom - work.top,
            SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOOWNERZORDER,
        )
    };
}

/// 露脸之后，把「双击标题栏还原」的尺寸写回 1024×688（按 DPI 折算、居中）。
///
/// 为什么只能在 show 之后：见 `pre_stage_geometry` 的 ⚠️ —— 带 `SW_SHOWMAXIMIZED` 的
/// `SetWindowPlacement` 会把隐藏窗口显示出来。此时窗口已经是最大化状态，再写一次同样状态的
/// placement 只改 `rcNormalPosition`，视觉上不该有变化；不写的话 Windows 会把「还原」记成
/// 工作区大小 —— 双击标题栏后窗口还是满屏，等于没有还原。
#[cfg(windows)]
fn fix_restore_size(win: &tauri::WebviewWindow) {
    use windows::Win32::Foundation::{POINT, RECT};
    use windows::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        SetWindowPlacement, SW_SHOWMAXIMIZED, WINDOWPLACEMENT, WINDOWPLACEMENT_FLAGS,
    };

    let Ok(hwnd) = win.hwnd() else { return };
    let scale = win.scale_factor().unwrap_or(1.0);

    let mut work = RECT {
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
    };
    unsafe {
        let monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
        let mut info: MONITORINFO = std::mem::zeroed();
        info.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
        if GetMonitorInfoW(monitor, &mut info).as_bool() {
            work = info.rcWork;
        }
    }
    if work.right <= work.left || work.bottom <= work.top {
        if let Ok(Some(mon)) = win.primary_monitor() {
            let pos = mon.position();
            let size = mon.size();
            work = RECT {
                left: pos.x,
                top: pos.y,
                right: pos.x + size.width as i32,
                bottom: pos.y + size.height as i32,
            };
        } else {
            return;
        }
    }

    // 还原尺寸 = builder 里的 1024×688（逻辑像素）× DPI，摆在工作区正中
    let (nw, nh) = ((1024.0 * scale).round() as i32, (688.0 * scale).round() as i32);
    let nx = work.left + (work.right - work.left - nw) / 2;
    let ny = work.top + (work.bottom - work.top - nh) / 2;
    let placement = WINDOWPLACEMENT {
        length: std::mem::size_of::<WINDOWPLACEMENT>() as u32,
        flags: WINDOWPLACEMENT_FLAGS(0),
        showCmd: SW_SHOWMAXIMIZED.0 as u32,
        ptMinPosition: POINT { x: 0, y: 0 },
        ptMaxPosition: POINT { x: 0, y: 0 },
        rcNormalPosition: RECT {
            left: nx,
            top: ny,
            right: nx + nw,
            bottom: ny + nh,
        },
    };
    let _ = unsafe { SetWindowPlacement(hwnd, &placement) };
}

/// 桌面壳提供的**原生目录选择框**，页面通过 IPC 调用（项目「工作目录」等处的「选择」按钮）。
///
/// 为什么放在壳里、不放在服务端（2026-10-22 用户实报「点了选择没反应」）：
/// Windows 的目录框必须有**属主窗口**才会压在它上面、并跟着窗口激活；服务端是没有窗口的
/// 后台进程，它 spawn 的 PowerShell 弹的框没有属主 —— 实测窗口 `IsWindowVisible=false`，
/// 用户只看到按钮一直转「…」。壳手里有 HWND，`IFileOpenDialog` 带着 owner 弹，
/// 就是系统标准的那个「选择文件夹」对话框。
///
/// 用**系统默认浏览器**打开外链（`on_new_window` 的落点）。
///
/// 只放行 `http(s)` —— 别的 scheme（`file:` / 自定义协议）一律不碰，
/// 壳不该成为任意协议的发射器。Windows 走 `ShellExecuteW`（shell32 自带，不引进程依赖）；
/// 其余平台走 `open` / `xdg-open`。
fn open_in_system_browser(url: &str) {
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return;
    }
    #[cfg(windows)]
    {
        use windows::core::{HSTRING, PCWSTR};
        use windows::Win32::UI::Shell::ShellExecuteW;
        use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
        let op = HSTRING::from("open");
        let file = HSTRING::from(url);
        unsafe {
            ShellExecuteW(None, &op, &file, PCWSTR::null(), PCWSTR::null(), SW_SHOWNORMAL);
        }
    }
    #[cfg(not(windows))]
    {
        let opener = if cfg!(target_os = "macos") { "open" } else { "xdg-open" };
        let _ = std::process::Command::new(opener).arg(url).spawn();
    }
}

/* ---------------------------------------------------------------- 自身更新 */

/// 查一次有没有新版本。字段与服务端 `/api/update/check` **同名**（`hasUpdate` /
/// `current` / `latest`）—— 前端两个入口（标题栏那颗通知、关于页那颗命令）因此
/// 一行判断都不用改。
///
/// 2026-12-03 v1.8.9 换掉了自研的那条路。原来是：服务端下 26MB 的包、算 SHA256、
/// 写一个 `bandi-upgrade.cmd`，再用 `cmd /d /c` detached 起它去"关应用 → 静默装 →
/// 拉起来"。用户实际看到的是两个东西叠在一起：
///   ① detached 起的 cmd 在 Windows 上照样新开一个控制台 —— 桌面上凭空多一个黑框；
///   ② 脚本里 `taskkill`（不带 /F）发的 WM_CLOSE 被壳自己的 `CloseRequested` 拦成
///      "藏到托盘"，进程根本没退，于是窗口跑去托盘、黑框挂着空转几十秒才被 /F 掐。
/// 插件把"下载 → 校验签名 → 静默装 NSIS → 自己重启"整条收在 Rust 里，全程不碰
/// cmd，也就不存在控制台窗口。
#[tauri::command]
async fn update_check(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    let current = app.package_info().version.to_string();
    let updater = updater_for(&app)?;
    // 查不到**照实报错**，不说成"已是最新"：服务端那条也钉着这句话，用户接下来
    // 要做的事完全不同（一个该查网络，一个什么都不用做）。
    let found = updater.check().await.map_err(|e| format!("查不到最新版本：{e}"))?;

    Ok(match found {
        Some(update) => serde_json::json!({
            "hasUpdate": true,
            "current": current,
            "latest": update.version.to_string(),
            "notes": update.body,
        }),
        None => serde_json::json!({ "hasUpdate": false, "current": current }),
    })
}

/// 下载中用户按「取消下载」时调这里：立旗，`update_install` 的 select 那条分支
/// 会在 200ms 内看到并 abort 掉下载 task。没有正在跑的更新时调它无害（下一轮
/// `update_install` 开头会把旗复位）。
#[tauri::command]
fn update_cancel() {
    UPDATE_CANCEL.store(true, Ordering::SeqCst);
}

/// 下载并装上。**这是最后一句会执行到的话**：Windows 上 `install()` 会起安装器然后
/// `std::process::exit(0)`，进程就此结束 —— 前端不要等它的返回值来收尾，窗口会被
/// 安装器关掉、装完自己回来。
///
/// 进度用事件 `bandi-update-progress` 往外发（{ got, total, pct, installing }）：
/// 命令是 await 着的，不能靠返回值刷进度条。
///
/// 「下载 + 安装」整条放在 task 里（2026-12-12）：只有 task 能被 abort，而插件的
/// `download()` 没有 cancel 参数 —— 这是唯一能让用户在下载中途停下来的办法。
#[tauri::command]
async fn update_install(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    use std::sync::atomic::{AtomicU64, Ordering};
    use tauri::Emitter;

    // 先占锁：第二次点「更新」（另一个入口 / 刷新后的页面 / 第二个窗口）直接回绝，
    // 不然会并发下载、并发起安装器，最坏是装到一半互相覆盖。
    if UPDATE_BUSY.swap(true, Ordering::SeqCst) {
        return Err("已经在更新中了，等这次装完再试".to_string());
    }
    let _busy = UpdateBusyGuard;
    UPDATE_CANCEL.store(false, Ordering::SeqCst);

    let updater = updater_for(&app)?;
    let Some(update) = updater.check().await.map_err(|e| format!("查不到最新版本：{e}"))?
    else {
        return Err("已经是最新版本，没有可装的更新".to_string());
    };
    let latest = update.version.to_string();

    let task_app = app.clone();
    let mut task = tauri::async_runtime::spawn(async move {
        let got = AtomicU64::new(0);
        let emitter = task_app.clone();
        let bytes = update
            .download(
                move |chunk, total| {
                    let n = got.fetch_add(chunk as u64, Ordering::Relaxed) + chunk as u64;
                    let pct = total
                        .filter(|t| *t > 0)
                        .map(|t| (n.saturating_mul(100) / t).min(100) as u32);
                    let _ = emitter.emit(
                        "bandi-update-progress",
                        serde_json::json!({ "got": n, "total": total, "pct": pct }),
                    );
                },
                || {},
            )
            .await
            .map_err(|e| format!("下载安装包失败：{e}"))?;

        // 取消发生在"最后一片刚下完、安装还没开始"的缝里：这里再挡一次。
        if UPDATE_CANCEL.load(Ordering::SeqCst) {
            return Err("已取消下载".to_string());
        }

        let _ = task_app.emit(
            "bandi-update-progress",
            serde_json::json!({ "pct": 100, "installing": true }),
        );

        /*
         * 先把自己的摊子收了**再**装，顺序不能反。
         *
         * 安装器要覆盖 `$INSTDIR\node.exe`，而控制面就是它 —— 那个 node 是 shell.mjs 起的
         * 子进程，本进程一 `exit` 就成孤儿，安装器静默覆盖会直接失败（v1.8.2 那次"点了升级
         * 版本没变"就是这么来的）。`shell::stop()` 的做法跟正常退出一样：关 stdin 让
         * shell.mjs 自己收掉它起的控制面，最多等 STOP_GRACE（8 秒）再掐。
         *
         * 收完之后页面就连不上服务了（页面本身就是它发的），所以顺手把窗口藏掉 ——
         * 用户看到的是"窗口收起 → 静默装 → 新版自己回来"，而不是一屏断线的错误。
         */
        shell::stop();
        if let Some(win) = task_app.get_webview_window("main") {
            let _ = win.hide();
        }

        update.install(bytes).map_err(|e| format!("安装失败：{e}"))?;

        // 走到这儿说明不是 Windows（那边 install 里已经 exit 了，这行永远到不了）。
        // 别的平台装完自己重开；`Ok` 只是为了让返回类型闭合，前端拿不到它。
        #[cfg(not(windows))]
        task_app.restart();
        #[allow(unreachable_code)]
        Ok::<serde_json::Value, String>(serde_json::json!({ "installing": true, "latest": latest }))
    });

    // 等「下载+安装」或「用户取消」谁先到。select 结束后再 abort —— 在分支里直接叫
    // abort 会和 `&mut task` 那个借用打架。
    let cancelled = async {
        while !UPDATE_CANCEL.load(Ordering::SeqCst) {
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
    };
    tokio::pin!(cancelled);

    let settled = tokio::select! {
        res = &mut task => Some(res),
        _ = &mut cancelled => None,
    };

    match settled {
        Some(res) => res
            .map_err(|e| format!("更新任务异常：{e}"))
            .and_then(|r| r),
        None => {
            task.abort();
            Err("已取消下载".to_string())
        }
    }
}

/// 返回：选中的绝对路径；用户取消返回 `None`；出问题返回 `Err`（前端会退回页内浏览）。
#[tauri::command]
async fn pick_directory(
    window: tauri::WebviewWindow,
    title: Option<String>,
    default_path: Option<String>,
) -> Result<Option<String>, String> {
    #[cfg(windows)]
    {
        let hwnd = window.hwnd().map_err(|e| format!("拿不到窗口句柄：{e}"))?;
        // HWND 不是 Send：跨线程只传裸值，进了线程再组回去
        let hwnd_raw = hwnd.0 as isize;
        tauri::async_runtime::spawn_blocking(move || {
            // 单独开线程：目录框要求 STA 套间，tokio 的工作线程可能已经被初始化成 MTA
            std::thread::spawn(move || {
                let hwnd = windows::Win32::Foundation::HWND(
                    hwnd_raw as *mut std::ffi::c_void,
                );
                pick_folder_blocking(hwnd, title, default_path)
            })
            .join()
            .map_err(|_| "选择目录的线程异常退出".to_string())?
        })
        .await
        .map_err(|e| format!("选择目录失败：{e}"))?
    }
    #[cfg(not(windows))]
    {
        let _ = (window, title, default_path);
        Err("这个系统上还没做原生目录选择框".to_string())
    }
}

/// 真正弹 `IFileOpenDialog`（只选文件夹）。跑在一条自己初始化的 STA 线程上。
#[cfg(windows)]
fn pick_folder_blocking(
    hwnd: windows::Win32::Foundation::HWND,
    title: Option<String>,
    default_path: Option<String>,
) -> Result<Option<String>, String> {
    use windows::core::{HRESULT, HSTRING, IUnknown};
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, IBindCtx, CLSCTX_INPROC_SERVER,
        COINIT_APARTMENTTHREADED,
    };
    use windows::Win32::UI::Shell::{
        FileOpenDialog, IFileOpenDialog, IShellItem, SHCreateItemFromParsingName,
        FOS_FORCEFILESYSTEM, FOS_PATHMUSTEXIST, FOS_PICKFOLDERS, SIGDN_FILESYSPATH,
    };

    // 用户点「取消」时 IFileOpenDialog::Show 返回 HRESULT_FROM_WIN32(ERROR_CANCELLED=1223)
    let cancelled = HRESULT::from_win32(1223);

    let hr = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
    if hr.is_err() {
        return Err(format!("COM 初始化失败：{}", hr.message()));
    }

    let result = (|| -> Result<Option<String>, String> {
        unsafe {
            let dialog: IFileOpenDialog =
                CoCreateInstance(&FileOpenDialog, None::<&IUnknown>, CLSCTX_INPROC_SERVER)
                    .map_err(|e| format!("创建目录选择框失败：{}", e.message()))?;
            dialog
                .SetOptions(FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST)
                .map_err(|e| format!("设置目录选择框失败：{}", e.message()))?;
            let _ = dialog.SetTitle(&HSTRING::from(title.unwrap_or_else(|| "选择目录".into())));
            let _ = dialog.SetOkButtonLabel(&HSTRING::from("选这个目录"));
            if let Some(start) = default_path.as_deref().filter(|s| !s.is_empty()) {
                if let Ok(item) = SHCreateItemFromParsingName::<_, _, IShellItem>(
                    &HSTRING::from(start),
                    None::<&IBindCtx>,
                ) {
                    let _ = dialog.SetFolder(&item);
                }
            }
            match dialog.Show(Some(hwnd)) {
                Ok(()) => {}
                Err(e) if e.code() == cancelled => return Ok(None),
                Err(e) => return Err(format!("目录选择框打不开：{}", e.message())),
            }
            let item = dialog
                .GetResult()
                .map_err(|e| format!("没拿到选择结果：{}", e.message()))?;
            let name = item
                .GetDisplayName(SIGDN_FILESYSPATH)
                .map_err(|e| format!("没拿到路径：{}", e.message()))?;
            let path = name
                .to_string()
                .map_err(|e| format!("路径转不成文本：{e}"))?;
            if path.is_empty() {
                return Ok(None);
            }
            Ok(Some(path))
        }
    })();

    unsafe { CoUninitialize() };
    result
}

/// 返回：选中的文件绝对路径；用户取消返回 `None`；出问题返回 `Err`。
/// （远程连接「私钥路径」的选择按钮用 —— 和 pick_directory 同一套 IFileOpenDialog，
/// 只是不带 FOS_PICKFOLDERS，改选**文件**。）
#[tauri::command]
async fn pick_file(
    window: tauri::WebviewWindow,
    title: Option<String>,
    default_path: Option<String>,
) -> Result<Option<String>, String> {
    #[cfg(windows)]
    {
        let hwnd = window.hwnd().map_err(|e| format!("拿不到窗口句柄：{e}"))?;
        // HWND 不是 Send：跨线程只传裸值，进了线程再组回去
        let hwnd_raw = hwnd.0 as isize;
        tauri::async_runtime::spawn_blocking(move || {
            // 单独开线程：文件框要求 STA 套间，tokio 的工作线程可能已经被初始化成 MTA
            std::thread::spawn(move || {
                let hwnd = windows::Win32::Foundation::HWND(
                    hwnd_raw as *mut std::ffi::c_void,
                );
                pick_file_blocking(hwnd, title, default_path)
            })
            .join()
            .map_err(|_| "选择文件的线程异常退出".to_string())?
        })
        .await
        .map_err(|e| format!("选择文件失败：{e}"))?
    }
    #[cfg(not(windows))]
    {
        let _ = (window, title, default_path);
        Err("这个系统上还没做原生文件选择框".to_string())
    }
}

/// 真正弹 `IFileOpenDialog`（选文件，不设扩展名过滤 —— 私钥可能是 .pem / .pub / 无后缀）。
/// 跑在一条自己初始化的 STA 线程上。结构与 pick_folder_blocking 同模。
#[cfg(windows)]
fn pick_file_blocking(
    hwnd: windows::Win32::Foundation::HWND,
    title: Option<String>,
    default_path: Option<String>,
) -> Result<Option<String>, String> {
    use windows::core::{HRESULT, HSTRING, IUnknown};
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, IBindCtx, CLSCTX_INPROC_SERVER,
        COINIT_APARTMENTTHREADED,
    };
    use windows::Win32::UI::Shell::{
        FileOpenDialog, IFileOpenDialog, IShellItem, SHCreateItemFromParsingName,
        FOS_FILEMUSTEXIST, FOS_PATHMUSTEXIST, SIGDN_FILESYSPATH,
    };

    // 用户点「取消」时 IFileOpenDialog::Show 返回 HRESULT_FROM_WIN32(ERROR_CANCELLED=1223)
    let cancelled = HRESULT::from_win32(1223);

    let hr = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
    if hr.is_err() {
        return Err(format!("COM 初始化失败：{}", hr.message()));
    }

    let result = (|| -> Result<Option<String>, String> {
        unsafe {
            let dialog: IFileOpenDialog =
                CoCreateInstance(&FileOpenDialog, None::<&IUnknown>, CLSCTX_INPROC_SERVER)
                    .map_err(|e| format!("创建文件选择框失败：{}", e.message()))?;
            dialog
                .SetOptions(FOS_FILEMUSTEXIST | FOS_PATHMUSTEXIST)
                .map_err(|e| format!("设置文件选择框失败：{}", e.message()))?;
            let _ = dialog.SetTitle(&HSTRING::from(title.unwrap_or_else(|| "选择文件".into())));
            let _ = dialog.SetOkButtonLabel(&HSTRING::from("选这个文件"));
            if let Some(start) = default_path.as_deref().filter(|s| !s.is_empty()) {
                if let Ok(item) = SHCreateItemFromParsingName::<_, _, IShellItem>(
                    &HSTRING::from(start),
                    None::<&IBindCtx>,
                ) {
                    let _ = dialog.SetFolder(&item);
                }
            }
            match dialog.Show(Some(hwnd)) {
                Ok(()) => {}
                Err(e) if e.code() == cancelled => return Ok(None),
                Err(e) => return Err(format!("文件选择框打不开：{}", e.message())),
            }
            let item = dialog
                .GetResult()
                .map_err(|e| format!("没拿到选择结果：{}", e.message()))?;
            let name = item
                .GetDisplayName(SIGDN_FILESYSPATH)
                .map_err(|e| format!("没拿到路径：{}", e.message()))?;
            let path = name
                .to_string()
                .map_err(|e| format!("路径转不成文本：{e}"))?;
            if path.is_empty() {
                return Ok(None);
            }
            Ok(Some(path))
        }
    })();

    unsafe { CoUninitialize() };
    result
}

/* ------------------------------------------------- 断连兜底（健康巡检 + 离线页） */

/// 探一下控制面还在不在：往 `127.0.0.1:<port>` 写一句最小 HTTP GET，看有没有人回话。
///
/// **为什么不用 reqwest**：为探一个回环地址引入一整套异步 HTTP（连带 tokio / hyper / TLS）
/// 不值当 —— 编译体积、依赖面、构建时间都要付账，而这里需要的只有"端口上有个 HTTP 服务
/// 在回话吗"这一个比特。std 的 `TcpStream` 写一行请求就够。
///
/// **判定标准故意宽松**：只要回来的是个像样的 HTTP 响应就算"在"。理由是
///   ① 200 / 401 / 403 都是班底（后者是鉴权 / 来源闸在拦，见 lifecycle.mjs 的 `isUp`）；
///   ② 500 之类也说明端口上有个真服务在回话 —— 它能渲染出自己的错误页，
///      而不是 WebView 那张"连不上"；
///   ③ 我们唯一要拦的是"端口上没人"（连接被拒 / 超时 / 一个字都不回），那种情况
///      一定会让 WebView2 渲染 `ERR_CONNECTION_REFUSED`，也就是用户实报的那个画面。
fn service_alive(port: u16) -> bool {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let Ok(mut stream) = TcpStream::connect_timeout(&addr, HEALTH_TIMEOUT) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(HEALTH_TIMEOUT));
    let _ = stream.set_write_timeout(Some(HEALTH_TIMEOUT));

    let request = format!(
        "GET /api/ping HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\
         User-Agent: bandi-desktop\r\nAccept: */*\r\nConnection: close\r\n\r\n"
    );
    if stream.write_all(request.as_bytes()).is_err() {
        return false;
    }

    // 只要状态行就够了（2026-11-08 从 /api/state 改探 /api/ping：免鉴权的健康口 ——
    // 原来每 1~2 秒一次的探测在开了鉴权的监听下全吃 401，审计里每分钟多几十条「拒绝访问」）
    let mut buf = [0u8; 256];
    match stream.read(&mut buf) {
        // 连上了却一句话不说：不是能给人看的服务，照"不可达"处理
        Ok(0) => false,
        Ok(n) => String::from_utf8_lossy(&buf[..n]).starts_with("HTTP/1."),
        Err(_) => false,
    }
}

/// 健康巡检：断了换兜底页，回来了自动跳回去。
///
/// 跑在一条后台线程上，和 `show_once` / `fix_restore_size` 同一套路数 ——
/// `WebviewWindow` 是 Clone + Send 的，`navigate` / `set_title` 会被投递到主线程执行，
/// 不要求自己在主线程（也不能在主线程：那会卡住事件循环）。
///
/// 状态机只有两个状态（在线 / 离线），靠 `offline` 这个局部布尔记着 —— **只在状态翻转时
/// 才导航**，否则每 2 秒都会把页面重刷一遍，用户正在填的东西全丢。
///
/// 两处 2026-10-22 第三轮的加固（都写在对应分支的注释里）：
///   · **去抖**：连续 `HEALTH_MISSES` 次探不通才翻页（一次 >800ms 的卡顿不该把页面刷掉）；
///   · **导航失败要重试**：`navigate` 失败时**不翻转状态**，下一轮接着试 ——
///     旧版是把 `offline` 先置了再导航，失败一次就再也回不来（注释写着"下一轮还会再试"，其实没有）。
///
/// ⚠️ **这条巡检是唯一的恢复路径**，别指望兜底页自己能做什么：它是 `data:` URL，
/// origin 是 opaque(`null`)，从那一页发起的网络请求和 IPC 全被浏览器/ACL 拒掉
/// （2026-10-22 QA 实测，原因写在 `offline.html` 文件头）。所以兜底页里没有「重试」按钮，
/// 只在 flip 时导航。
fn watch_service(win: tauri::WebviewWindow, app_url: tauri::Url, port: u16) {
    eprintln!("[壳] 健康巡检开始：每 {}s 探一次 127.0.0.1:{port}", HEALTH_INTERVAL.as_secs());

    std::thread::spawn(move || {
        let mut offline = false;
        // 连续探不通的次数（恢复一次就清零）—— 见 HEALTH_MISSES 的注释
        let mut misses: u32 = 0;
        loop {
            std::thread::sleep(if offline {
                HEALTH_INTERVAL_OFFLINE
            } else {
                HEALTH_INTERVAL
            });

            let alive = service_alive(port);

            if alive {
                misses = 0;
                if offline {
                    /*
                     * 恢复：**导航成功才算真的回去了**。失败就保持 offline = true，
                     * 下一轮（1 秒后）接着试 —— 否则一次瞬时失败会让窗口永远停在兜底页。
                     */
                    eprintln!("[壳] 控制面回来了 —— 导航回控制面");
                    match win.navigate(app_url.clone()) {
                        Ok(()) => {
                            offline = false;
                            let _ = win.set_title(&window_title());
                            /*
                             * 撤掉原生标题栏，把窗口还给页面的自绘标题栏（见建窗处
                             * `.decorations(!ready)` 的注释）：控制面页面自己画栏 +
                             * Tauri 的 drag region。兜底页期间借出去的原生栏在这里交还。
                             */
                            let _ = win.set_decorations(false);
                        }
                        Err(e) => eprintln!("[壳] 导航回控制面失败：{e} —— 巡检下一轮再试"),
                    }
                }
                continue;
            }

            misses = misses.saturating_add(1);
            if offline {
                continue; // 已经在兜底页上了：别每秒再导航一遍
            }
            if misses < HEALTH_MISSES {
                continue; // 去抖：一次探不通不算数
            }

            eprintln!(
                "[壳] 控制面连续 {} 次探不通（127.0.0.1:{port}）—— 换成本地兜底页，开始自动恢复",
                misses
            );
            let url = match offline_page().parse::<tauri::Url>() {
                Ok(url) => url,
                // 拼不出来基本只可能是 percent-encoding 出了问题；窗口保持原状，下一轮重新累计再试
                Err(e) => {
                    eprintln!("[壳] 兜底页地址不合法：{e}");
                    misses = 0;
                    continue;
                }
            };
            match win.navigate(url) {
                Ok(()) => {
                    offline = true;
                    let _ = win.set_title(&window_title());
                    /*
                     * 兜底页是 `data:` URL，IPC 发不出去（origin 是 `null`）—— 页面自绘
                     * 标题栏的最小化/关闭按钮在那儿全是摆设，拖拽区也不工作。把**原生标题栏
                     * 借给它**：用户在兜底页上照样有窗口按钮和系统右键菜单（页面文案里的
                     * 「关掉这个窗口」有着落）。服务恢复后在上面那处交还。
                     */
                    let _ = win.set_decorations(true);
                    eprintln!("[壳] 已切到兜底页，等服务恢复（巡检每 {}s 一次）", HEALTH_INTERVAL_OFFLINE.as_secs());
                }
                // **不翻状态**：没导航成功就当没发生，下一轮重来（旧版在这里把用户永久卡在错误页）
                Err(e) => {
                    eprintln!("[壳] 兜底页导航失败：{e} —— 巡检下一轮再试");
                    misses = 0;
                }
            }
        }
    });
}

/// 兜底页的地址：一个 `data:` URL。
///
/// **为什么是 `data:` 而不是自定义协议 origin**（这是本次唯一一处路线取舍，写清楚免得后人重走）：
///   · `data:` URL 不依赖任何协议注册、也不依赖磁盘文件（HTML 已 `include_str!` 编进 exe），
///     而且是这个壳里**已经被验证过**的一条路 —— 起不来时的 `error_page` 就是 `data:` URL；
///   · 代价：`data:` 的 origin 是 opaque（`null`）—— 页面里**发不了 IPC**（capability 的
///     `remote.urls` 匹配不了 `null`），也**发不了网络请求**（Local Network Access 直接拒）。
///     所以兜底页只陈述状态，不提供任何"手动操作"：一个点不动、或者会骗人的按钮，
///     比没有按钮更糟。恢复全靠上面那条巡检。
///   · 换成自定义协议 origin 能救回交互能力，但要引入协议注册 + ACL + 一条只有真机才能
///     验证的加载路径。为一个按钮换来一份没人验证过的机制，不划算。
///
/// 占位符替换不做 HTML 转义：`APP_VERSION` 是我们自己写死的版本号，不含引号与尖括号。
fn offline_page() -> String {
    let html = OFFLINE_HTML
        .replace("__BANDI_VERSION__", APP_VERSION);
    format!("data:text/html;charset=utf-8,{}", pct(&html))
}

/// 起不来时的窗口几何：固定大小 + 居中。
///
/// 为什么不用「最大化」：错误页带原生标题栏，`pre_stage_geometry` 不适用；而
/// `maximize()` 作用在**还没显示**的窗口上会被 tao 跳过（见 `pre_stage_geometry` 的注释），
/// 结果可能是原尺寸甚至更小的一个窗口，错误内容根本看不清。固定尺寸最稳。
///
/// 建窗时写的是主窗口的 `min_inner_size(880×600)`，不先放宽就缩不到 720×520。
fn size_failure_window(win: &tauri::WebviewWindow) {
    let _ = win.set_min_size(Some(tauri::LogicalSize::new(420.0, 300.0)));
    let _ = win.set_size(tauri::LogicalSize::new(720.0, 520.0));
    let _ = win.center();
}

/// 起不来时给一张**本地**错误页（不依赖任何服务）。
///
/// 为什么要它：最终用户是双击进来的，起不来时如果只是一片空白或浏览器错误页，
/// 他既不知道发生了什么、也不知道去哪儿看。这里把原因原样摆出来。
///
/// 版式（2026-12-12 用户要求重做）：内容居中 —— 上方是失败图标，下面是「启动失败」，
/// 再往下才是原因与排查提示。标题栏只写「班底」，状态不放在标题里。
///
/// data: URL 里不能出现非 ASCII，所以逐个字节做百分号编码。
fn error_page(message: &str) -> String {
    let html = format!(
        "<!doctype html><meta charset=utf-8>\
         <meta name=color-scheme content='light dark'>\
         <title>班底</title>\
         <style>\
           :root{{color-scheme:light dark;--bg:#f7f8f9;--fg:#1f2328;--dim:#6b7280;--block:#fff;--line:#e6e8eb;--bad:#d92d20;--bad-bg:rgba(217,45,32,.09)}}\
           @media (prefers-color-scheme:dark){{:root{{--bg:#08090a;--fg:#e8e8e8;--dim:#9aa0a6;--block:#131518;--line:#26282c;--bad:#ff6b5e;--bad-bg:rgba(255,107,94,.12)}}}}\
           *{{box-sizing:border-box}}\
           html,body{{height:100%}}\
           body{{margin:0;padding:32px;display:grid;place-items:center;background:var(--bg);color:var(--fg);\
             font:14px/1.75 system-ui,-apple-system,'Segoe UI','Microsoft YaHei',sans-serif;-webkit-font-smoothing:antialiased}}\
           main{{width:min(560px,100%);text-align:center}}\
           .icon{{width:76px;height:76px;margin:0 auto 20px;display:grid;place-items:center;border-radius:50%;\
             background:var(--bad-bg);color:var(--bad)}}\
           h1{{margin:0 0 18px;font-size:20px;font-weight:600;letter-spacing:.01em}}\
           pre{{margin:0;padding:16px 18px;text-align:left;white-space:pre-wrap;word-break:break-word;\
             background:var(--block);border:1px solid var(--line);border-radius:12px;color:var(--fg);\
             font:12.5px/1.75 ui-monospace,SFMono-Regular,Consolas,monospace;max-height:38vh;overflow:auto}}\
           .hint{{margin:18px 0 0;text-align:left;font-size:12.5px;color:var(--dim)}}\
           .hint code{{background:var(--block);border:1px solid var(--line);padding:1px 5px;border-radius:4px}}\
         </style>\
         <main>\
           <div class=icon>\
             <svg width=38 height=38 viewBox='0 0 24 24' fill=none stroke=currentColor stroke-width=1.7 \
               stroke-linecap=round stroke-linejoin=round>\
               <path d='M21.73 18 13.73 4a2 2 0 0 0-3.46 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z'/>\
               <path d='M12 9v4'/><path d='M12 17h.01'/>\
             </svg>\
           </div>\
           <h1>启动失败</h1>\
           <pre>{}</pre>\
           <p class=hint>排查：数据目录下的 <code>server.log</code> 有完整日志；\
           端口被别的程序占着时上面那句会写明是谁；部署与排查见仓库 <code>deploy/README.md</code>。</p>\
         </main>",
        esc(message)
    );
    format!("data:text/html;charset=utf-8,{}", pct(&html))
}

fn esc(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

/// 除了 URL 里的"无保留字符"，其余一律百分号编码 —— 最省心也最不容易出错。
fn pct(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.as_bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(*b as char),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}
