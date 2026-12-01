; 班底 · NSIS 钩子（Tauri 的 bundle.windows.nsis.installerHooks 指过来）
;
; 只有一件事：**卸载时按确认页那个勾选框决定要不要连数据一起删（完全卸载）**。
;
; 为什么要做成"选项"而不是默认删：数据目录里有库（会话、事件流、流程实例）、
; 访问令牌、插件与连接器配置、机器登记表。误删等于把用户的工作抹掉，
; 所以勾选框默认**不勾**，静默卸载（/S）、被动卸载（/P）、更新卸载也一律**不删**。
;
; 问句在 installer.nsi 的 un.ConfirmShow（确认页上的"一个勾选框 + 一行说明"），
; 这里是**执行**那一段：2026-11-29 之前是同一文件里一个 MessageBox —— 弹窗从页面上
; 摘下来问，点掉才看得见进度页；现在问句回到页面上，删除仍只在这里发生。
;
; ⚠️ 本文件必须是 **UTF-8 带 BOM**。Tauri 生成的 installer.nsi 里写着 `Unicode true`，
;    makensis 3 只认「带 BOM 的 UTF-8」或 ANSI —— 存成不带 BOM 的 UTF-8 会直接编译失败
;    （Bad text encoding）。改这个文件时别把 BOM 弄丢。
;
; ⚠️ 相对路径都要靠 $INSTDIR：这里只能引用**安装目录里**的东西。
;    2026-12-01 之后自启是单纯的注册表值（HKCU\...\Run 的 BANDI），删它不需要动 node，
;    所以这条限制只影响下面"注册 bandi 命令"那一步。

; ─────────────────────────────────────────────────────────────────────────────
; 装之前：确认**旧目录**里没有还在跑的桌面程序。
;
; 为什么要管旧目录（2026-11-29 换自定义 NSIS 模板 installer.nsi 之后才有的问题）：
; 默认模板把安装目录定成 %LOCALAPPDATA%\班底（产品名）；新模板搬去
; %LOCALAPPDATA%\bandi-desktop（英文目录名 —— 不能用 "Bandi"，那是 `bandi` 全局命令
; shim 的目录，Windows 路径不区分大小写）。升级装新版时，旧目录里可能仍有在跑的
; 班底.exe —— 不等它退出，Section Install 复制文件就会踩锁。
; CheckIfAppIsRunning（tauri 的 utils.nsh）走 Restart Manager：引导关闭、礼貌等待，
; 不强杀。旧目录里的文件不动 —— 新版会覆盖卸载登记，旧目录只剩程序文件、没有数据，
; 留给用户自己删即可（数据在 %APPDATA%\bandi，卸载按下面那个问句处理）。
!macro NSIS_HOOK_PREINSTALL
  ReadRegStr $R8 SHCTX "Software\Microsoft\Windows\CurrentVersion\Uninstall\班底" "InstallLocation"
  ${If} $R8 == ""
    StrCpy $R8 "$LOCALAPPDATA\班底"
  ${EndIf}
  ; InstallLocation 写入时带引号（"$INSTDIR"），先剥掉再比对
  StrCpy $R9 $R8 1
  ${If} $R9 == '"'
    StrCpy $R8 $R8 "" 1
    StrCpy $R8 $R8 -1
  ${EndIf}
  ${If} $R8 != $INSTDIR
    !insertmacro CheckIfAppIsRunning "$R8\班底.exe" "班底"
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ; 卸载器可能被提权拉起 —— 先把外壳变量钉在当前用户上，
  ; 否则 $APPDATA / $SMSTARTUP 会指到管理员的目录，等于删错地方、又没删干净。
  SetShellVarContext current

  ; 撤掉「bandi」这个全局命令（shim + 用户 PATH 里那一项）。
  ; 放在下面"要不要删数据"那一段**之前**：用户不勾也算卸载程序，命令不该留着。
  nsExec::ExecToLog '"$INSTDIR\node.exe" "$INSTDIR\apps\server\src\cli.mjs" install-cli --remove'
  Pop $0

  ; 静默卸载 / 更新卸载都没有确认页（勾选框不存在，$UnCleanDataState 为空）——
  ; 一律保数据，和上一版 MessageBox 的「默认否」是同一条口径。
  ; 勾选框本身在 installer.nsi 的 un.ConfirmShow 里建，翻页时把结果存进这个变量。
  StrCmp $UnCleanDataState "1" 0 bandi_keep_data

  ; ── 1. 先把可能在跑的东西收掉 ────────────────────────────────────────────
  ; 自启那条 .cmd 是**带循环**的：光删文件它会把控制面再拉起来，库一直占着就删不干净。
  ; 只杀这三类进程（node / cmd / wscript）**并且**命令行里带本安装目录或 bandi-node 的 ——
  ; bandi-node 是已下线节点子系统的老数据目录，这里只为给老用户清场；
  ; 不碰用户自己别的 node，也**不会误伤卸载器自己**（它叫 uninstall.exe，不在名单里）。
  ; ⚠️ 别想着用 $$PID 排除自己：那是 PowerShell 自己的 PID，不是卸载器的。
  nsExec::ExecToLog 'taskkill /F /IM "bandi-desktop.exe" /T'
  Pop $0
  nsExec::ExecToLog 'taskkill /F /IM "班底.exe" /T'
  Pop $0
  nsExec::ExecToLog 'powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-CimInstance Win32_Process | Where-Object { $$_.Name -in @(''node.exe'',''cmd.exe'',''wscript.exe'') -and $$_.CommandLine -and ($$_.CommandLine -like ''*$INSTDIR*'' -or $$_.CommandLine -like ''*bandi-node*'') } | ForEach-Object { Stop-Process -Id $$_.ProcessId -Force -ErrorAction SilentlyContinue }"'
  Pop $0
  Sleep 1500

  ; ── 2. 撤掉开机自启 ──────────────────────────────────────────────────────
  ; 2026-12-01 起自启是**注册表 Run 键**（installer.nsi 的 WriteAutoStart 写的），
  ; 删一个值就完事 —— 不再为了"删一条启动项"去执行一遍 node 脚本。
  ; 静默卸载、更新卸载也照样执行（这一段在"要不要删数据"的分支之前，无条件）。
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "BANDI"
  ; 老版本（v1.8.0 及以前）留在 Startup 里的 vbs 一并清掉：
  ; 那个 vbs 自己不退，光删文件是不够的 —— 上面第 1 步的进程清理会连 wscript 一起收。
  ; ⚠️ 是 $SMSTARTUP 不是 $STARTUP（NSIS 没有后者），SetShellVarContext current 之后
  ;    它指当前用户的启动文件夹。
  Delete "$SMSTARTUP\bandi-control-plane.vbs"
  Delete "$SMSTARTUP\bandi-node.vbs"

  ; ── 3. 数据与登记表 ──────────────────────────────────────────────────────
  RMDir /r "$APPDATA\bandi"         ; 控制面数据：库、访问令牌、端口、插件与连接器、日志、备份
  RMDir /r "$APPDATA\bandi-node"    ; 历史残留：已下线节点子系统的数据 + 自启脚本（.cmd）
  RMDir /r "$PROFILE\.bandi"        ; 服务器登记表 servers.yaml
  ; WebView2 的用户数据目录（EBWebView 缓存/会话/IndexedDB，2026-11-29 补）：
  ; 完全卸载时一并清掉，装回来等于全新一次浏览器内核。
  RMDir /r "$LOCALAPPDATA\app.local.desktop-shell"
  ; 自启文件上面第 2 步已经清过（注册表键 + 老版本 vbs），这里不再重复。

  bandi_keep_data:
!macroend

; ─────────────────────────────────────────────────────────────────────────────
; 装完：把 `bandi` 注册成一个全局命令（状态一屏 / 起停 / 日志 / 本机形态）。
;
; 逻辑**只在 cli.mjs 里一份** —— 写 shim、读改写用户 PATH（连 REG_SZ / REG_EXPAND_SZ 一起认）
; 都在那儿。NSIS 里再抄一遍 PATH 处理，两边必然跑偏；而 PATH 写坏是"当天看不出、第二天
; 一堆命令找不到"那类事故，所以宁可只留一个实现。
;
; 静默安装（/S）也照样注册：这是功能，不是可选项。注册失败不拦安装（Pop 掉返回值就继续），
; 用户还能从开始菜单进 —— 少一条命令不该让整个安装失败。
!macro NSIS_HOOK_POSTINSTALL
  ; 自定义进度页（installer.nsi）在这一步的最后一段：命令注册要跑一次 node（写 shim +
  ; 改 PATH），有点耗时，给它一行状态文字。PROGRESS_STEP 宏在 installer.nsi 里定义，
  ; 展开时机在本钩子被插入进 Section Install 时 —— 那时它已定义，嵌套宏成立。
  !insertmacro PROGRESS_STEP 96 "正在注册 bandi 命令"
  nsExec::ExecToLog '"$INSTDIR\node.exe" "$INSTDIR\apps\server\src\cli.mjs" install-cli --path'
  Pop $0
!macroend
