; 班底 · 自定义 NSIS 安装引导（2026-11-29，参照 token-station 的做法）：
; 基于 Tauri 2.12 的默认模板 fork 出一套仿 TIM 安装器的自绘界面 ——
;   · 欢迎页 = 无边框蓝头图 + 大按钮 + 折叠的「自定义安装」（路径/桌面快捷方式/开机自启）；
;   · 进度页 = 品牌角标 + 居中图标 + 自绘进度条（${PROGRESS_STEP} 驱动，不走原生进度条）；
;   · 完成页 = 「安装完成 + 已安装到 + 立即启动」；
;   · 语言固定简体中文（文案全中文），installMode 默认 currentUser 免管理员。
; 占位符集合与 tauri-cli 2.12.x 官方模板逐一核对过（完全一致），CLI 升级时以
; `crates/tauri-bundler/src/bundle/windows/nsis/installer.nsi` 为准重新对一遍。
; 产品的差异点都集中在这几处：INSTALLDIRNAME / CLR_* 颜色 / 标语与许可链接 /
; WriteAutoStart（写 HKCU Run 键，拉起桌面程序）/ 卸载确认页勾选框（拆掉，由 installer-hooks.nsh 负责）。
Unicode true
ManifestDPIAware true
; Add in `dpiAwareness` `PerMonitorV2` to manifest for Windows 10 1607+ (note this should not affect lower versions since they should be able to ignore this and pick up `dpiAware` `true` set by `ManifestDPIAware true`)
; Currently undocumented on NSIS's website but is in the Docs folder of source tree, see
; https://github.com/kichik/nsis/blob/5fc0b87b819a9eec006df4967d08e522ddd651c9/Docs/src/attributes.but#L286-L300
; https://github.com/tauri-apps/tauri/pull/10106
ManifestDPIAwareness PerMonitorV2

!if "{{compression}}" == "none"
  SetCompress off
!else
  ; Set the compression algorithm. We default to LZMA.
  SetCompressor /SOLID "{{compression}}"
!endif

; Keep above !include to stay ahead of any plugin command
; see https://github.com/tauri-apps/tauri/pull/15422#discussion_r3289239624
{{#if signed_plugins_path}}
!addplugindir "{{signed_plugins_path}}"
{{/if}}

!include MUI2.nsh
!include FileFunc.nsh
!include x64.nsh
!include WordFunc.nsh
!include "utils.nsh"
!include "FileAssociation.nsh"
!include "Win\COM.nsh"
!include "Win\Propkey.nsh"
!include "Win\RestartManager.nsh"
!include "StrFunc.nsh"
${StrCase}
${StrLoc}

{{#if installer_hooks}}
!include "{{installer_hooks}}"
{{/if}}

!define WEBVIEW2APPGUID "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"

!define MANUFACTURER "{{manufacturer}}"
!define PRODUCTNAME "{{product_name}}"
; 安装目录名保持英文，避免中文路径给命令行/工具带来麻烦（显示名仍用 PRODUCTNAME）。
; 不能用 "Bandi"：%LOCALAPPDATA%\bandi 已经是 `bandi` 全局命令的 shim 目录
; （cli.mjs install-cli 建的），Windows 路径不区分大小写，会跟安装目录撞车。
!define INSTALLDIRNAME "bandi-desktop"
!define VERSION "{{version}}"
!define VERSIONWITHBUILD "{{version_with_build}}"
!define HOMEPAGE "{{homepage}}"
!define INSTALLMODE "{{install_mode}}"
!define LICENSE "{{license}}"
!define INSTALLERICON "{{installer_icon}}"
!define SIDEBARIMAGE "{{sidebar_image}}"
!define HEADERIMAGE "{{header_image}}"
!define UNINSTALLERICON "{{uninstaller_icon}}"
!define UNINSTALLERHEADERIMAGE "{{uninstaller_header_image}}"
!define MAINBINARYNAME "{{main_binary_name}}"
!define MAINBINARYSRCPATH "{{main_binary_path}}"
!define BUNDLEID "{{bundle_id}}"
!define COPYRIGHT "{{copyright}}"
!define OUTFILE "{{out_file}}"
!define ARCH "{{arch}}"
!define ADDITIONALPLUGINSPATH "{{additional_plugins_path}}"
!define ALLOWDOWNGRADES "{{allow_downgrades}}"
!define DISPLAYLANGUAGESELECTOR "{{display_language_selector}}"
!define INSTALLWEBVIEW2MODE "{{install_webview2_mode}}"
!define WEBVIEW2INSTALLERARGS "{{webview2_installer_args}}"
!define WEBVIEW2BOOTSTRAPPERPATH "{{webview2_bootstrapper_path}}"
!define WEBVIEW2INSTALLERPATH "{{webview2_installer_path}}"
!define MINIMUMWEBVIEW2VERSION "{{minimum_webview2_version}}"
!define UNINSTKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${PRODUCTNAME}"
!define MANUKEY "Software\${MANUFACTURER}"
!define MANUPRODUCTKEY "${MANUKEY}\${PRODUCTNAME}"
!define UNINSTALLERSIGNCOMMAND "{{uninstaller_sign_cmd}}"
!define ESTIMATEDSIZE "{{estimated_size}}"
!define STARTMENUFOLDER "{{start_menu_folder}}"

Var PassiveMode
Var UpdateMode
Var NoShortcutMode
Var WixMode
Var OldMainBinaryName

Name "${PRODUCTNAME}"
BrandingText "${COPYRIGHT}"
OutFile "${OUTFILE}"

; We don't actually use this value as default install path,
; it's just for nsis to append the product name folder in the directory selector
; https://nsis.sourceforge.io/Reference/InstallDir
!define PLACEHOLDER_INSTALL_DIR "placeholder\${PRODUCTNAME}"
InstallDir "${PLACEHOLDER_INSTALL_DIR}"

VIProductVersion "${VERSIONWITHBUILD}"
VIAddVersionKey "ProductName" "${PRODUCTNAME}"
VIAddVersionKey "FileDescription" "${PRODUCTNAME}"
; 2026-12-01 补："公司"字段不能空。
; 实测 v1.8.0 的安装包（未签名）属性里"公司"是空白的，而 Windows 的信誉评分
; （SmartScreen / 国产杀软的"未知发行商"启发）会看这一项 —— 空着等于自己交代"来路不明"。
; ${MANUFACTURER} 来自 tauri.conf 的 bundle.publisher（牧羊人），安装器写注册表
; Publisher 用的就是它，两边同源。
; 注意：本地没有 makensis，这条只能靠 CI 出包后验：右键 exe → 属性 → 详细信息。
VIAddVersionKey "CompanyName" "${MANUFACTURER}"
VIAddVersionKey "LegalCopyright" "${COPYRIGHT}"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"

# additional plugins
!addplugindir "${ADDITIONALPLUGINSPATH}"

; Uninstaller signing command
!if "${UNINSTALLERSIGNCOMMAND}" != ""
  !uninstfinalize '${UNINSTALLERSIGNCOMMAND}'
!endif

; Handle install mode, `perUser`, `perMachine` or `both`
!if "${INSTALLMODE}" == "perMachine"
  RequestExecutionLevel admin
!endif

!if "${INSTALLMODE}" == "currentUser"
  RequestExecutionLevel user
!endif

!if "${INSTALLMODE}" == "both"
  !define MULTIUSER_MUI
  !define MULTIUSER_INSTALLMODE_INSTDIR "${PRODUCTNAME}"
  !define MULTIUSER_INSTALLMODE_COMMANDLINE
  !if "${ARCH}" == "x64"
    !define MULTIUSER_USE_PROGRAMFILES64
  !else if "${ARCH}" == "arm64"
    !define MULTIUSER_USE_PROGRAMFILES64
  !endif
  !define MULTIUSER_INSTALLMODE_DEFAULT_REGISTRY_KEY "${UNINSTKEY}"
  !define MULTIUSER_INSTALLMODE_DEFAULT_REGISTRY_VALUENAME "CurrentUser"
  !define MULTIUSER_INSTALLMODEPAGE_SHOWUSERNAME
  !define MULTIUSER_INSTALLMODE_FUNCTION RestorePreviousInstallLocation
  !define MULTIUSER_EXECUTIONLEVEL Highest
  !include MultiUser.nsh
!endif

; Installer icon
!if "${INSTALLERICON}" != ""
  !define MUI_ICON "${INSTALLERICON}"
!endif

; Installer sidebar image
!if "${SIDEBARIMAGE}" != ""
  !define MUI_WELCOMEFINISHPAGE_BITMAP "${SIDEBARIMAGE}"
!endif

; Enable header images for installer and uninstaller pages when either image is configured.
!if "${HEADERIMAGE}" != ""
  !define MUI_HEADERIMAGE
!else if "${UNINSTALLERHEADERIMAGE}" != ""
  !define MUI_HEADERIMAGE
!endif

; Installer header image
!if "${HEADERIMAGE}" != ""
  !define MUI_HEADERIMAGE_BITMAP "${HEADERIMAGE}"
!endif

; Uninstaller header image
!if "${UNINSTALLERHEADERIMAGE}" != ""
  !define MUI_HEADERIMAGE_UNBITMAP "${UNINSTALLERHEADERIMAGE}"
!endif

; Uninstaller icon
!if "${UNINSTALLERICON}" != ""
  !define MUI_UNICON "${UNINSTALLERICON}"
!endif

; Define registry key to store installer language
!define MUI_LANGDLL_REGISTRY_ROOT "HKCU"
!define MUI_LANGDLL_REGISTRY_KEY "${MANUPRODUCTKEY}"
!define MUI_LANGDLL_REGISTRY_VALUENAME "Installer Language"

; ================= 安装器界面（仿 TIM 安装器） =================

Var AppStartMenuFolder

!define HERO_H_U 116
!define HERO_W_U 331

; 颜色常量：SetCtlColors 使用 0xRRGGBB，DWM 标题栏使用 0x00BBGGRR
; 主色取班底自己的主题蓝 --accent #0a84ff（apps/web/style.css），安装器与产品一个色
!define CLR_BLUE       0x0A84FF
!define CLR_CAPTION    0x00FF840A
!define CLR_WHITE      0xFFFFFF
!define CLR_DARK       0x1F2328
!define CLR_GRAY       0x8A9099
!define CLR_FIELD_BORDER 0xD9D9D9
!define CLR_BTN_OFF    0xE9E5E1
!define CLR_BTN_OFFTXT 0xB3B8BD
!define CLR_BTN_FILL   0xF7F9FC
; GDI 画刷用 COLORREF（0x00BBGGRR），与 SetCtlColors 的 0xRRGGBB 相反，单独定义
; 主按钮（立即安装/立即启动）用 CLR_BTN_GDI：墨黑 #1f2328，与图标磁贴同色系 ——
; 页面是黑白灰的极简底，一粒高饱和蓝药丸压不住场；蓝色降级为点缀（许可链接/进度条）。
!define CLR_BTN_GDI      0x0028231F
!define CLR_BLUE_GDI     0x00FF840A
!define CLR_BTN_OFF_GDI  0x00E1E5E9
; 折叠箭头字形：Segoe MDL2 Assets 图标字体（源码中为不可见的 PUA 字符）
!define CHEVRON_DOWN "" ; U+E70D ChevronDown
!define CHEVRON_UP ""   ; U+E70E ChevronUp

!define MUI_CUSTOMFUNCTION_GUIINIT OnGuiInitCustom

Var MainDialog
Var HeroBar
Var HeroIcon
Var HeroIconH
Var HeroWord
Var InstallBtn
Var InstallBtnBg
Var InstallBmpOff
Var InstallBmpOn
Var PathField
Var PathFillTop
Var PathBrdT
Var PathBrdB
Var PathBrdL
Var PathBrdR
Var BrdBtnT
Var BrdBtnB
Var BrdBtnL
Var BrdBtnR
Var BrowseBtn
Var DeskChk
Var AutoChk
Var AgreeChk
Var AgreeText
Var AgreeLink
Var CustomToggle
Var CustomOpen
Var CustomChevron
Var ChevFont
Var AgreeState
Var FinishDialog
Var FinishIcon
Var FinishTitle
Var FinishBtn
Var FinishBtnBg
Var BodyFont
Var MidFont
Var BigFont
Var ScaleX
Var ScaleY
Var DeskState
Var AutoState
Var BtnMin
Var BtnClose
Var CapFont
Var VerLabel

; ---------------- 页面 ----------------
Page custom MainPage MainPageLeave

!if "${LICENSE}" != ""
  !define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassive
  !insertmacro MUI_PAGE_LICENSE "${LICENSE}"
!endif

!if "${INSTALLMODE}" == "both"
  !define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassive
  !insertmacro MULTIUSER_PAGE_INSTALLMODE
!endif

!insertmacro MUI_PAGE_INIT
!insertmacro MUI_PAGE_FUNCTION_FULLWINDOW

!define MUI_PAGE_CUSTOMFUNCTION_SHOW InstFilesShow
!define MUI_PAGE_CUSTOMFUNCTION_LEAVE InstFilesLeave
!insertmacro MUI_PAGE_INSTFILES

Page custom FinishPage

; ---------------- 共用函数 ----------------
; 画布高度（对话框单位）：收起协议区 / 展开安装路径 / 完成页
; 2026-11-29 整体收紧（用户："页面显得有些空，产品图标和安装按钮间隙太大"）：
; 三页共用一条纵向节奏 —— 头图区(图标+字标) → 主按钮 → 底部行，段间距 ~16-20u，
; 不再让任何一段之间空出 60u+ 的白地。
; 2026-11-29 「自定义安装」移到主按钮正下方（用户："这个按钮放在立即安装按钮下面"）：
; 开关行 y 固定 150u 不随画布动；画布加高一个开关行（收起 198 / 展开 238），
; 路径区、复选框与协议行随之下移，底边距统一 10u。
; 2026-11-29 快捷方式/自启动复选框曾按用户要求改成默认显示，随后要求撤销 ——
; 维持原样：仅展开「自定义安装」时显示。
!define CANVAS_COMPACT  198
!define CANVAS_EXPANDED 238
!define ROW_Y_COMPACT   176
!define ROW_Y_EXPANDED  218

; $0 = 画布高度（对话框单位）：收紧外窗并同步页面对话框尺寸
; 无边框窗口下外窗客户区与画布 1:1 对应，不再做标题栏高度补偿，保证蓝:内容比例精确
Function ApplyCanvasHeight
  Push $0
  Push $1
  Push $2
  Push $3
  StrCpy $3 $0
  StrCpy $0 331
  Call UX
  StrCpy $2 $1
  StrCpy $0 $3
  Call UY
  StrCpy $3 $1
  System::Call 'user32::SetWindowPos(p $HWNDPARENT, p0, i0, i0, i $2, i $3, i 0x0006)'
  System::Call 'user32::SetWindowPos(p $MainDialog, p0, i0, i0, i r2, i r3, i 0x0006)'
  Pop $3
  Pop $2
  Pop $1
  Pop $0
FunctionEnd

; 按对话框单位重新定位一个控件（HDL 传句柄变量，X/Y/W/H 可传变量）
!macro PLACE_CTL HDL X Y W HH
  StrCpy $3 ${X}
  IntOp $3 $3 * $ScaleX
  IntOp $3 $3 / 1000
  StrCpy $4 ${Y}
  IntOp $4 $4 * $ScaleY
  IntOp $4 $4 / 1000
  StrCpy $6 ${W}
  IntOp $6 $6 * $ScaleX
  IntOp $6 $6 / 1000
  StrCpy $7 ${HH}
  IntOp $7 $7 * $ScaleY
  IntOp $7 $7 / 1000
  System::Call 'user32::SetWindowPos(p ${HDL}, p 0, i $3, i $4, i $6, i $7, i 0x0014)'
!macroend

; $0 = 协议行 Y（对话框单位）：整行跟随画布高度移动
; 「自定义安装」开关不在本行里：它固定在主按钮正下方，不随画布高度移动
Function LayoutBottomRow
  StrCpy $R2 $0
  !insertmacro PLACE_CTL $AgreeChk 10 $R2 10 10
  !insertmacro PLACE_CTL $AgreeText 26 $R2 40 12
  !insertmacro PLACE_CTL $AgreeLink 64 $R2 130 12
FunctionEnd

; 生成圆角矩形位图：$0 = 宽(px)，$1 = 高(px)，$2 = 底色(BGR)，$3 = 圆角直径(px)
; 输出 $4 = HBITMAP；圆角外区域填成窗口底色，避免露出黑边
Function MakeRoundBitmap
  Push $0
  Push $1
  Push $2
  Push $3
  Push $5
  Push $6
  Push $7
  Push $8
  Push $9
  System::Call 'user32::GetDC(p 0) p .r5'
  System::Call 'gdi32::CreateCompatibleDC(p $5) p .r6'
  System::Call 'gdi32::CreateCompatibleBitmap(p $5, i $0, i $1) p .r7'
  System::Call 'gdi32::SelectObject(p $6, p $7) p .r8'
  System::Call 'gdi32::CreateRoundRectRgn(i 0, i 0, i $0, i $1, i $3, i $3) p .r9'
  System::Call 'user32::GetSysColor(i 15) i .r3'
  System::Call 'gdi32::CreateSolidBrush(i $3) p .r3'
  System::Call 'gdi32::CreateRectRgn(i 0, i 0, i $0, i $1) p .r8'
  System::Call 'gdi32::FillRgn(p $6, p $8, p $3) i .r0'
  System::Call 'gdi32::DeleteObject(p $8)'
  System::Call 'gdi32::DeleteObject(p $3)'
  System::Call 'gdi32::CreateSolidBrush(i $2) p .r3'
  System::Call 'gdi32::FillRgn(p $6, p $9, p $3) i .r1'
  System::Call 'gdi32::DeleteObject(p $3)'
  System::Call 'gdi32::DeleteObject(p $9)'
  System::Call 'gdi32::SelectObject(p $6, p $8)'
  System::Call 'gdi32::DeleteDC(p $6)'
  System::Call 'user32::ReleaseDC(p 0, p $5)'
  StrCpy $4 $7
  Pop $9
  Pop $8
  Pop $7
  Pop $6
  Pop $5
  Pop $3
  Pop $2
  Pop $1
  Pop $0
FunctionEnd

; $0 = 1 表示已勾选协议：切换安装按钮的位图与文字颜色
Function SetInstallState
  ${If} $0 = 1
    SendMessage $InstallBtnBg 0x0172 0 $InstallBmpOn
    SetCtlColors $InstallBtn "${CLR_WHITE}" "${CLR_DARK}"
  ${Else}
    SendMessage $InstallBtnBg 0x0172 0 $InstallBmpOff
    SetCtlColors $InstallBtn "${CLR_BTN_OFFTXT}" "${CLR_BTN_OFF}"
  ${EndIf}
  System::Call 'user32::InvalidateRect(p $InstallBtnBg, p 0, i 1)'
  System::Call 'user32::InvalidateRect(p $InstallBtn, p 0, i 1)'
FunctionEnd

; 大图标留给任务栏/Alt-Tab；小图标清空，标题栏左上角不显示图标
Function ApplyWindowIcon
  Push $0
  Push $1
  Push $2
  System::Call 'user32::GetSystemMetrics(i 11) i .r0'
  System::Call 'user32::GetSystemMetrics(i 12) i .r1'
  System::Call 'user32::LoadImage(p 0, t "$PLUGINSDIR\app.ico", i 1, i r0, i r1, i 0x10) p .r2'
  SendMessage $HWNDPARENT ${WM_SETICON} 1 $2
  SendMessage $HWNDPARENT ${WM_SETICON} 0 0
  Pop $2
  Pop $1
  Pop $0
FunctionEnd

Function OnGuiInitCustom
  Call FixWindowStyle
  SendMessage $HWNDPARENT ${WM_SETTEXT} 0 "STR:"
  Call TintCaption
FunctionEnd

; 无边框窗口：去掉整个系统标题栏（图标与最小化/最大化/关闭改由自定义控件承担）
Function FixWindowStyle
  System::Call 'user32::GetWindowLong(p $HWNDPARENT, i -16) i .r0'
  IntOp $0 $0 & 0xFF3BFFFF ; 清除 WS_CAPTION(0x00C00000) 与 WS_THICKFRAME(0x00040000)
  System::Call 'user32::SetWindowLong(p $HWNDPARENT, i -16, i r0)'
  ; Windows 11 圆角（Win10 不支持时静默失败）
  System::Call '*(&i4 2) p .r4'
  System::Call 'dwmapi::DwmSetWindowAttribute(p $HWNDPARENT, i 33, p r4, i 4)'
  System::Free $r4
  System::Call 'user32::SetWindowPos(p $HWNDPARENT, p0, i0, i0, i0, i0, i 0x0027)'
FunctionEnd

; 标题栏染色（页面显示时重复调用，防止被重置）
Function TintCaption
  System::Call '*(&i4 ${CLR_CAPTION}) p .r4'
  System::Call 'dwmapi::DwmSetWindowAttribute(p $HWNDPARENT, i 35, p r4, i 4)'
  System::Free $r4
  System::Call 'user32::SetWindowPos(p $HWNDPARENT, p0, i0, i0, i0, i0, i 0x0027)'
FunctionEnd

; 从页面对话框（331u x 193u）实测对话框单位到像素的比例（千分比）
Function MeasureScale
  System::Alloc 16
  Pop $0
  System::Call 'user32::GetWindowRect(p $MainDialog, p $0)'
  System::Call '*$0(i .r1, i .r2, i .r3, i .r4)'
  System::Free $0
  IntOp $1 $3 - $1
  IntOp $2 $4 - $2
  IntOp $ScaleX $1 * 1000
  IntOp $ScaleX $ScaleX / 331
  IntOp $ScaleY $2 * 1000
  IntOp $ScaleY $ScaleY / 193
FunctionEnd

; $0(对话框单位) → $1(像素，横向)
Function UX
  IntOp $1 $0 * $ScaleX
  IntOp $1 $1 / 1000
FunctionEnd

; $0(对话框单位) → $1(像素，纵向)
Function UY
  IntOp $1 $0 * $ScaleY
  IntOp $1 $1 / 1000
FunctionEnd

Function CleanChrome
  ShowWindow $mui.Button.Next ${SW_HIDE}
  ShowWindow $mui.Button.Back ${SW_HIDE}
  ShowWindow $mui.Button.Cancel ${SW_HIDE}
  ShowWindow $mui.Branding.Background ${SW_HIDE}
  ShowWindow $mui.Branding.Text ${SW_HIDE}
  ShowWindow $mui.Line.Standard ${SW_HIDE}
  ; MUI 页面切换会重新显示品牌文字与按钮，直接移出窗口外（移动不会被重置）
  System::Call 'user32::SetWindowPos(p $mui.Branding.Text, p0, i -3000, i -3000, i0, i0, i 0x0005)'
  System::Call 'user32::SetWindowPos(p $mui.Branding.Background, p0, i -3000, i -3000, i0, i0, i 0x0005)'
  System::Call 'user32::SetWindowPos(p $mui.Line.Standard, p0, i -3000, i -3000, i0, i0, i 0x0005)'
  System::Call 'user32::SetWindowPos(p $mui.Button.Next, p0, i -3000, i -3000, i0, i0, i 0x0005)'
  System::Call 'user32::SetWindowPos(p $mui.Button.Back, p0, i -3000, i -3000, i0, i0, i 0x0005)'
  System::Call 'user32::SetWindowPos(p $mui.Button.Cancel, p0, i -3000, i -3000, i0, i0, i 0x0005)'
  SendMessage $HWNDPARENT ${WM_SETTEXT} 0 "STR:"
  Call TintCaption
  Call FixWindowStyle
  Call HideHeaderStrip
FunctionEnd

; MUI 头部区域控件（背景/标题/副标题/图标/分割线）位于主窗口顶部且带 SS_NOTIFY，
; 透明显示但会吞掉自定义标题栏按钮的点击，把它们全部移出屏幕。
; 页面自身控件都在内层对话框中，不受影响。
Function HideHeaderStrip
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  Push $5
  System::Alloc 16
  Pop $2
  System::Alloc 16
  Pop $3
  System::Call 'user32::GetWindowRect(p $HWNDPARENT, p r2)'
  System::Call '*$2(i .r4, i .r5)'
  System::Call 'user32::GetWindow(p $HWNDPARENT, i 5) p .r0'
HideHeaderStrip_loop:
  IntCmp $0 0 HideHeaderStrip_done
  ; 跳过对话框窗口（内层页面对话框也是主窗口顶部子控件，不能动）
  System::Call 'user32::GetClassName(p r0, t .r1, i 32)'
  StrCmp $1 "#32770" HideHeaderStrip_next 0
  System::Call 'user32::GetWindowRect(p r0, p r3)'
  System::Call '*$3(i .r1, i .r1)'
  IntOp $1 $1 - $5
  IntCmp $1 120 HideHeaderStrip_hide HideHeaderStrip_hide HideHeaderStrip_next
HideHeaderStrip_hide:
  System::Call 'user32::SetWindowPos(p r0, p0, i -3000, i -3000, i0, i0, i 0x0005)'
HideHeaderStrip_next:
  System::Call 'user32::GetWindow(p r0, i 2) p .r0'
  Goto HideHeaderStrip_loop
HideHeaderStrip_done:
  System::Free $2
  System::Free $3
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
FunctionEnd

; 从提取到临时目录的 .ico 加载指定像素尺寸的图标，结果放栈顶
Function LoadHeroIcon
  Exch $0
  Push $1
  Push $2
  StrCpy $2 $0
  System::Call 'user32::LoadImage(p 0, t "$PLUGINSDIR\app.ico", i 1, i r2, i r2, i 0x10) p .r0'
  Pop $2
  Pop $1
  Exch $0
FunctionEnd

; 自定义标题栏按钮：最小化 / 关闭（无边框窗口的系统标题栏已移除）
Function BtnMinClick
  System::Call 'user32::ShowWindow(p $HWNDPARENT, i 6)' ; SW_MINIMIZE
FunctionEnd

Function BtnCloseClick
  SendMessage $HWNDPARENT 0x0010 0 0 ; WM_CLOSE
FunctionEnd

; 蓝色头图窗口过程（System 回调）：WM_NCHITTEST 返回 HTCAPTION 交给系统原生拖动，
; 其余消息转发原窗口过程。$6/$7/$8 = 标题/图标/背景的原过程，$R9 = 回调句柄
Function HeroWndProc
  StrCpy $R0 ""
  ${If} $2 = 0x0084           ; WM_NCHITTEST
    Push 2                    ; HTCAPTION
  ${Else}
    ${If} $1 = $HeroBar
      StrCpy $5 $8
    ${ElseIf} $1 = $HeroIcon
      StrCpy $5 $7
    ${Else}
      StrCpy $5 $6
    ${EndIf}
    System::Call 'user32::CallWindowProc(p $5, p r1, i r2, p r3, p r4) p .r5'
    Push $5
  ${EndIf}
  System::Call $R9            ; 以栈顶值作为回调返回值退出
FunctionEnd

; ---------------- 1. 主页面 ----------------
Function MainPage
  ${If} $PassiveMode = 1
    Abort
  ${EndIf}
  nsDialogs::Create 1044
  Pop $MainDialog
  nsDialogs::SetRTL $(^RTL)
  Call CleanChrome
  Call MeasureScale
  StrCpy $0 ${CANVAS_COMPACT}
  Call ApplyCanvasHeight
  InitPluginsDir
  File "/oname=$PLUGINSDIR\app.ico" "${INSTALLERICON}"
  Call ApplyWindowIcon

  CreateFont $BodyFont "Microsoft YaHei UI" "-11" "400"
  CreateFont $MidFont "Microsoft YaHei UI" "-13" "700"
  CreateFont $BigFont "Microsoft YaHei UI" "-20" "700"

  ; 顶部头图区（2026-11-29 用户："这个蓝色背景去掉看看"）：整页统一浅色，
  ; 图标与产品名改深色。头图三件套（图标/字标/底条）保留 —— 它们还是无边框窗口的
  ; 拖拽区（HeroWndProc 把 WM_NCHITTEST 交给 HTCAPTION），只是不再铺色。
  ${NSD_CreateIcon} 143u 30u 44u 44u ""
  Pop $HeroIcon
  StrCpy $0 44
  Call UX
  Push $1
  Call LoadHeroIcon
  Pop $HeroIconH
  SendMessage $HeroIcon 0x0170 $HeroIconH 0
  SetCtlColors $HeroIcon "" ""
  nsDialogs::CreateControl STATIC "${WS_CHILD}|${WS_VISIBLE}|${SS_CENTER}" 0 0u 78u 331u 22u "${PRODUCTNAME}"
  Pop $HeroWord
  SendMessage $HeroWord ${WM_SETFONT} $BigFont 0
  SetCtlColors $HeroWord "${CLR_DARK}" ""

  ; 大按钮：圆角位图打底 + 文字静态控件叠加（普通 STATIC 铺色不受窗口区域裁剪，圆角只能靠位图）
  nsDialogs::CreateControl STATIC "${WS_CHILD}|${WS_VISIBLE}|${SS_BITMAP}|${SS_NOTIFY}" 0 110u 118u 111u 24u ""
  Pop $InstallBtnBg
  ${NSD_OnClick} $InstallBtnBg InstallBtnClick
  nsDialogs::CreateControl STATIC "${WS_CHILD}|${WS_VISIBLE}|${SS_CENTER}|${SS_CENTERIMAGE}|${SS_NOTIFY}" 0 114u 120u 103u 20u "立即安装"
  Pop $InstallBtn
  SendMessage $InstallBtn ${WM_SETFONT} $MidFont 0
  ${NSD_OnClick} $InstallBtn InstallBtnClick
  StrCpy $0 111
  Call UX
  StrCpy $R6 $1
  StrCpy $0 24
  Call UY
  StrCpy $R7 $1
  StrCpy $0 10
  Call UX
  StrCpy $R8 $1
  StrCpy $0 $R6
  StrCpy $1 $R7
  StrCpy $2 ${CLR_BTN_OFF_GDI}
  StrCpy $3 $R8
  Call MakeRoundBitmap
  StrCpy $InstallBmpOff $4
  StrCpy $0 $R6
  StrCpy $1 $R7
  StrCpy $2 ${CLR_BTN_GDI}
  StrCpy $3 $R8
  Call MakeRoundBitmap
  StrCpy $InstallBmpOn $4
  StrCpy $0 0
  Call SetInstallState
  StrCpy $AgreeState 0

  ; 自定义安装区域：路径框顶边 172u —— 紧贴「自定义安装」行（150..162u）下方 10u，
  ; 展开时视线从开关自然落到路径框
  ; 边框用四条 1u 灰条拼出，中间完整留给编辑控件：无重叠窗口，点击直接落到编辑框，
  ; 可正常定位光标编辑；单行 EDIT 会在控件高度内自动垂直居中文字
  ${NSD_CreateLabel} 10u 172u 270u 1u ""
  Pop $PathBrdT
  ${NSD_CreateLabel} 10u 189u 270u 1u ""
  Pop $PathBrdB
  ${NSD_CreateLabel} 10u 172u 1u 18u ""
  Pop $PathBrdL
  ${NSD_CreateLabel} 279u 172u 1u 18u ""
  Pop $PathBrdR
  ${NSD_OnClick} $PathBrdT PathBorderClick
  ${NSD_OnClick} $PathBrdB PathBorderClick
  ${NSD_OnClick} $PathBrdL PathBorderClick
  ${NSD_OnClick} $PathBrdR PathBorderClick
  ; 单行 EDIT 在此环境下顶部对齐文字（不自动垂直居中）：控件整体下移 2u 让字形落在行中间，
  ; 上方 2u 空隙用白色补条填满（与编辑框同色无缝），点击补条同样聚焦编辑框
  ${NSD_CreateLabel} 11u 173u 268u 2u ""
  Pop $PathFillTop
  ${NSD_OnClick} $PathFillTop PathBorderClick
  nsDialogs::CreateControl EDIT "${WS_CHILD}|${WS_VISIBLE}|${WS_TABSTOP}|${ES_LEFT}|${ES_AUTOHSCROLL}" 0 11u 175u 268u 14u "$INSTDIR"
  Pop $PathField
  SendMessage $PathField ${WM_SETFONT} $BodyFont 0
  SetCtlColors $PathField "${CLR_DARK}" "${CLR_WHITE}"
  StrCpy $0 5
  Call UX
  SendMessage $PathField 0x00D3 1 $1    ; EM_SETMARGINS：左填充随 DPI 缩放（EC_LEFTMARGIN）
  ; 浏览按钮：无背景文字 + 四条 1u 灰条描边
  ${NSD_CreateLabel} 284u 172u 36u 1u ""
  Pop $BrdBtnT
  ${NSD_CreateLabel} 284u 189u 36u 1u ""
  Pop $BrdBtnB
  ${NSD_CreateLabel} 284u 172u 1u 18u ""
  Pop $BrdBtnL
  ${NSD_CreateLabel} 319u 172u 1u 18u ""
  Pop $BrdBtnR
  ${NSD_OnClick} $BrdBtnT BrowseInstallDirectory
  ${NSD_OnClick} $BrdBtnB BrowseInstallDirectory
  ${NSD_OnClick} $BrdBtnL BrowseInstallDirectory
  ${NSD_OnClick} $BrdBtnR BrowseInstallDirectory
  nsDialogs::CreateControl STATIC "${WS_CHILD}|${WS_VISIBLE}|${SS_CENTER}|${SS_CENTERIMAGE}|${SS_NOTIFY}" 0 285u 173u 34u 16u "浏览"
  Pop $BrowseBtn
  SendMessage $BrowseBtn ${WM_SETFONT} $BodyFont 0
  SetCtlColors $BrowseBtn "${CLR_DARK}" "${CLR_BTN_FILL}"
  ${NSD_OnClick} $BrowseBtn BrowseInstallDirectory
  SetCtlColors $PathBrdT "${CLR_FIELD_BORDER}" "${CLR_FIELD_BORDER}"
  SetCtlColors $PathBrdB "${CLR_FIELD_BORDER}" "${CLR_FIELD_BORDER}"
  SetCtlColors $PathBrdL "${CLR_FIELD_BORDER}" "${CLR_FIELD_BORDER}"
  SetCtlColors $PathBrdR "${CLR_FIELD_BORDER}" "${CLR_FIELD_BORDER}"
  SetCtlColors $PathFillTop "${CLR_WHITE}" "${CLR_WHITE}"
  SetCtlColors $BrdBtnT "${CLR_FIELD_BORDER}" "${CLR_FIELD_BORDER}"
  SetCtlColors $BrdBtnB "${CLR_FIELD_BORDER}" "${CLR_FIELD_BORDER}"
  SetCtlColors $BrdBtnL "${CLR_FIELD_BORDER}" "${CLR_FIELD_BORDER}"
  SetCtlColors $BrdBtnR "${CLR_FIELD_BORDER}" "${CLR_FIELD_BORDER}"

  ${NSD_CreateCheckbox} 10u 198u 105u 11u "创建桌面快捷方式"
  Pop $DeskChk
  SendMessage $DeskChk ${WM_SETFONT} $BodyFont 0
  SendMessage $DeskChk ${BM_SETCHECK} ${BST_CHECKED} 0
  ${NSD_CreateCheckbox} 120u 198u 100u 11u "开机自动启动"
  Pop $AutoChk
  SendMessage $AutoChk ${WM_SETFONT} $BodyFont 0

  ; 底部协议行（初始为收起状态；「自定义安装」开关已移到主按钮正下方，不在此行）
  ${NSD_CreateCheckbox} 10u ${ROW_Y_COMPACT}u 10u 10u ""
  Pop $AgreeChk
  ${NSD_OnClick} $AgreeChk AgreeClick
  ${NSD_CreateLabel} 26u ${ROW_Y_COMPACT}u 40u 12u "阅读并同意"
  Pop $AgreeText
  SendMessage $AgreeText ${WM_SETFONT} $BodyFont 0
  SetCtlColors $AgreeText "${CLR_GRAY}" ""
  ${NSD_OnClick} $AgreeText AgreeToggle
  ${NSD_CreateLabel} 64u ${ROW_Y_COMPACT}u 130u 12u "开源许可（Apache-2.0）"
  Pop $AgreeLink
  SendMessage $AgreeLink ${WM_SETFONT} $BodyFont 0
  SetCtlColors $AgreeLink "${CLR_BLUE}" ""
  ${NSD_OnClick} $AgreeLink AgreeLinkClick

  ; 「自定义安装」开关：次级操作，居中放在主按钮（110..221u）正下方，
  ; 不再放右下角（用户："这个按钮放在立即安装按钮下面"）。
  ; y 固定 150u：展开/收起只动路径区与协议行，开关行不动；
  ; 文字框 138..180u 与箭头 181..193u 合计 138..193u，中心 165.5u 与主按钮同轴
  nsDialogs::CreateControl STATIC "${WS_CHILD}|${WS_VISIBLE}|${SS_CENTER}|${SS_NOTIFY}" 0 138u 150u 42u 12u "自定义安装"
  Pop $CustomToggle
  SendMessage $CustomToggle ${WM_SETFONT} $BodyFont 0
  SetCtlColors $CustomToggle "${CLR_DARK}" ""
  ${NSD_OnClick} $CustomToggle CustomToggleClick
  ; 折叠箭头：系统图标字体 Segoe MDL2 Assets 的 ChevronDown/Up（U+E70D/E70E），
  ; 字形比正文字体符号更宽更规整；与文字拆成两个控件以便单独指定字体
  ; y 取 150 + 2：字形小、顶部对齐，整体下移与文字视觉居中
  nsDialogs::CreateControl STATIC "${WS_CHILD}|${WS_VISIBLE}|${SS_CENTER}|${SS_NOTIFY}" 0 181u 152u 12u 12u "${CHEVRON_DOWN}"
  Pop $CustomChevron
  CreateFont $ChevFont "Segoe MDL2 Assets" "-8" "400"
  SendMessage $CustomChevron ${WM_SETFONT} $ChevFont 0
  SetCtlColors $CustomChevron "${CLR_DARK}" ""
  ${NSD_OnClick} $CustomChevron CustomToggleClick
  StrCpy $CustomOpen 0

  ShowWindow $PathField ${SW_HIDE}
  ShowWindow $PathFillTop ${SW_HIDE}
  ShowWindow $PathBrdT ${SW_HIDE}
  ShowWindow $PathBrdB ${SW_HIDE}
  ShowWindow $PathBrdL ${SW_HIDE}
  ShowWindow $PathBrdR ${SW_HIDE}
  ShowWindow $BrowseBtn ${SW_HIDE}
  ShowWindow $BrdBtnT ${SW_HIDE}
  ShowWindow $BrdBtnB ${SW_HIDE}
  ShowWindow $BrdBtnL ${SW_HIDE}
  ShowWindow $BrdBtnR ${SW_HIDE}
  ShowWindow $DeskChk ${SW_HIDE}
  ShowWindow $AutoChk ${SW_HIDE}

  ; 标题栏右侧自绘按钮：最小化 / 关闭（必须先于头图创建，nsDialogs 后创建的控件在底层）
  CreateFont $CapFont "Microsoft YaHei UI" "-13" "400"
  nsDialogs::CreateControl STATIC "${WS_CHILD}|${WS_VISIBLE}|${SS_CENTER}|${SS_CENTERIMAGE}|${SS_NOTIFY}" 0 279u 2u 24u 16u "−"
  Pop $BtnMin
  SendMessage $BtnMin ${WM_SETFONT} $CapFont 0
  SetCtlColors $BtnMin "${CLR_DARK}" ""
  ${NSD_OnClick} $BtnMin BtnMinClick
  nsDialogs::CreateControl STATIC "${WS_CHILD}|${WS_VISIBLE}|${SS_CENTER}|${SS_CENTERIMAGE}|${SS_NOTIFY}" 0 303u 2u 26u 16u "×"
  Pop $BtnClose
  SendMessage $BtnClose ${WM_SETFONT} $CapFont 0
  SetCtlColors $BtnClose "${CLR_DARK}" ""
  ${NSD_OnClick} $BtnClose BtnCloseClick

  ; 左上角版本号（2026-12-03）：让用户安装时一眼确认手上的安装包是哪个版本。
  ; 文本用 ${VERSION} 占位符，由 tauri bundle 从 tauri.conf.json 的 version 注入；
  ; 必须建在头图（HeroBar）之前，nsDialogs 后创建的控件在底层，会被头图盖住。
  nsDialogs::CreateControl STATIC "${WS_CHILD}|${WS_VISIBLE}" 0 10u 5u 80u 12u "v${VERSION}"
  Pop $VerLabel
  SendMessage $VerLabel ${WM_SETFONT} $BodyFont 0
  SetCtlColors $VerLabel "${CLR_GRAY}" ""

  ; 头图背景（最后创建，位于最底层）；高度约为收起态画布的一半。
  ; 不再铺蓝色：透明露出对话框底色，整页统一浅色。
  ${NSD_CreateLabel} 0u 0u 331u 147u ""
  Pop $HeroBar
  SetCtlColors $HeroBar "" ""

  ; 子类化蓝色头图三件套，使蓝色区域按住即可拖动无边框窗口（原过程存 $6/$7/$8）
  System::Get "(p .r1, i .r2, p .r3, p .r4) psR0"
  Pop $R9
  System::Call 'user32::SetWindowLongPtr(p $HeroIcon, i -4, p rR9) p .r7'
  System::Call 'user32::SetWindowLongPtr(p $HeroWord, i -4, p rR9) p .r6'
  System::Call 'user32::SetWindowLongPtr(p $HeroBar, i -4, p rR9) p .r8'

  nsDialogs::Show
  System::Call 'user32::DestroyIcon(p rHeroIconH)'
FunctionEnd

Function InstallBtnClick
  ${If} $AgreeState = 1
    GetDlgItem $0 $HWNDPARENT 1
    SendMessage $0 ${BM_CLICK} 0 0
  ${EndIf}
FunctionEnd

Function AgreeClick
  SendMessage $AgreeChk ${BM_GETCHECK} 0 0 $0
  ${If} $0 = ${BST_CHECKED}
    StrCpy $AgreeState 1
  ${Else}
    StrCpy $AgreeState 0
  ${EndIf}
  StrCpy $0 $AgreeState
  Call SetInstallState
FunctionEnd

; 点击“阅读并同意”文字等同于点勾选框
Function AgreeToggle
  SendMessage $AgreeChk ${BM_CLICK} 0 0
FunctionEnd

; 点“开源许可”打开仓库里的 LICENSE（班底没有在线协议页，许可是最该摆出来的那份）
Function AgreeLinkClick
  ExecShell "open" "https://github.com/shepherd-chenxs/bandi/blob/main/LICENSE"
FunctionEnd

Function CustomToggleClick
  ${If} $CustomOpen = 1
    StrCpy $CustomOpen 0
    ShowWindow $PathField ${SW_HIDE}
    ShowWindow $PathFillTop ${SW_HIDE}
    ShowWindow $PathBrdT ${SW_HIDE}
    ShowWindow $PathBrdB ${SW_HIDE}
    ShowWindow $PathBrdL ${SW_HIDE}
    ShowWindow $PathBrdR ${SW_HIDE}
    ShowWindow $BrowseBtn ${SW_HIDE}
    ShowWindow $BrdBtnT ${SW_HIDE}
    ShowWindow $BrdBtnB ${SW_HIDE}
    ShowWindow $BrdBtnL ${SW_HIDE}
    ShowWindow $BrdBtnR ${SW_HIDE}
    ShowWindow $DeskChk ${SW_HIDE}
    ShowWindow $AutoChk ${SW_HIDE}
    StrCpy $0 ${ROW_Y_COMPACT}
    Call LayoutBottomRow
    StrCpy $0 ${CANVAS_COMPACT}
    Call ApplyCanvasHeight
    SendMessage $CustomToggle ${WM_SETTEXT} 0 "STR:自定义安装"
    SendMessage $CustomChevron ${WM_SETTEXT} 0 "STR:${CHEVRON_DOWN}"
  ${Else}
    StrCpy $CustomOpen 1
    StrCpy $0 ${CANVAS_EXPANDED}
    Call ApplyCanvasHeight
    StrCpy $0 ${ROW_Y_EXPANDED}
    Call LayoutBottomRow
    ShowWindow $PathField ${SW_SHOW}
    ShowWindow $PathFillTop ${SW_SHOW}
    ShowWindow $PathBrdT ${SW_SHOW}
    ShowWindow $PathBrdB ${SW_SHOW}
    ShowWindow $PathBrdL ${SW_SHOW}
    ShowWindow $PathBrdR ${SW_SHOW}
    ShowWindow $BrowseBtn ${SW_SHOW}
    ShowWindow $BrdBtnT ${SW_SHOW}
    ShowWindow $BrdBtnB ${SW_SHOW}
    ShowWindow $BrdBtnL ${SW_SHOW}
    ShowWindow $BrdBtnR ${SW_SHOW}
    ShowWindow $DeskChk ${SW_SHOW}
    ShowWindow $AutoChk ${SW_SHOW}
    SendMessage $CustomToggle ${WM_SETTEXT} 0 "STR:默认安装"
    SendMessage $CustomChevron ${WM_SETTEXT} 0 "STR:${CHEVRON_UP}"
  ${EndIf}
FunctionEnd

; 点击路径框边框条时把焦点交给编辑框，光标放到末尾
Function PathBorderClick
  System::Call 'user32::SetFocus(p $PathField)'
  SendMessage $PathField ${EM_SETSEL} 0 -1
FunctionEnd

Function MainPageLeave
  ${NSD_GetText} $PathField $0
  ${If} $0 != ""
    StrCpy $INSTDIR $0
  ${EndIf}
  SendMessage $DeskChk ${BM_GETCHECK} 0 0 $DeskState
  SendMessage $AutoChk ${BM_GETCHECK} 0 0 $AutoState
  ; 后续页面沿用展开后的画布高度
  StrCpy $0 ${CANVAS_EXPANDED}
  Call ApplyCanvasHeight
FunctionEnd

Function BrowseInstallDirectory
  ${NSD_GetText} $PathField $0
  nsDialogs::SelectFolderDialog "选择 ${PRODUCTNAME} 的安装文件夹" $0
  Pop $1
  ${If} $1 != error
    SendMessage $PathField ${WM_SETTEXT} 0 "STR:$1"
  ${EndIf}
FunctionEnd

; ---------------- 2. 安装进度页（仿 TIM 安装器：品牌角标 + 居中大图标 + 标语 + 底部通栏进度条） ----------------
; 进度不读原生进度条（NSIS 只在每个 Section 结束时推进它，视觉上会一顿一顿），
; 由安装脚本在关键节点调用 ${PROGRESS_STEP} 指定百分比与状态文字。
!define CLR_PAGE       0xF7F8F9
!define CLR_TRACK      0xE7EAF0
!define CLR_PAGETEXT   0x1F2329
!define CLR_PAGESUB    0x8A9099
!define CLR_PAGESTATUS 0x6B7280

Var BrandFont
Var PageBg
Var PageBrandIcon
Var PageBrandName
Var PageTitle
Var PageSub
Var PageTrack
Var PageFill
Var PagePercent
Var PageStatus
Var PageBarX
Var PageBarY
Var PageBarW
Var PageBarH

; 以内层对话框为父窗口创建 STATIC；$R0 = 内层对话框句柄，结果句柄放在 $R1
!macro PAGE_STATIC STYLE TEXT
  System::Call 'user32::CreateWindowEx(i 0, t "Static", t "${TEXT}", i ${STYLE}, i $7, i $8, i $9, i $2, p $R0, p 0, p 0, p 0) p .R1'
!macroend
; 真 Button 控件变体（外层窗口子控件）：× 关闭钮用它，ID 2 = IDCANCEL，
; 点击按标准按钮路径产生 WM_COMMAND(2)，走 NSIS 的取消流程
!macro PAGE_BUTTON_TOP ID TEXT
  System::Call 'user32::CreateWindowEx(i 0, t "Button", t "${TEXT}", i 0x50008000, i $7, i $8, i $9, i $2, p $HWNDPARENT, p ${ID}, p 0, p 0) p .R1'
!macroend

; 对话框单位 → 像素：$7 = X，$8 = Y
!macro PAGE_POS XU YU
  StrCpy $0 ${XU}
  Call UX
  StrCpy $7 $1
  StrCpy $0 ${YU}
  Call UY
  StrCpy $8 $1
!macroend

; 对话框单位 → 像素：$9 = 宽，$2 = 高
!macro PAGE_SIZE WU HU
  StrCpy $0 ${WU}
  Call UX
  StrCpy $9 $1
  StrCpy $0 ${HU}
  Call UY
  StrCpy $2 $1
!macroend

; 安装脚本里的一步：${PCT} = 0..100，${TEXT} = 左下角状态文字（留空表示不改）
!macro PROGRESS_STEP PCT TEXT
  StrCpy $0 ${PCT}
  StrCpy $1 "${TEXT}"
  Call ProgressApply
!macroend

Function InstFilesShow
  Call muiPageLoadFullWindow
  Call CleanChrome

  ; MUI 已在进页前取好内层对话框与原生控件的句柄
  StrCpy $R0 $mui.InstFilesPage

  ; 以客户区宽度反推对话框单位 → 像素比例（被动模式下窗口默认只有 193u，先补齐到画布高）
  System::Alloc 16
  Pop $0
  System::Call 'user32::GetClientRect(p $HWNDPARENT, p $0)'
  System::Call '*$0(i .r1, i .r2, i .r3, i .r4)'
  System::Free $0
  IntOp $ScaleX $3 - $1
  IntOp $ScaleX $ScaleX * 1000
  IntOp $ScaleX $ScaleX / 331
  StrCpy $ScaleY $ScaleX

  StrCpy $0 ${CANVAS_EXPANDED}
  Call ApplyCanvasHeight
  StrCpy $0 331
  Call UX
  StrCpy $R6 $1
  StrCpy $0 ${CANVAS_EXPANDED}
  Call UY
  StrCpy $R7 $1
  System::Call 'user32::SetWindowPos(p $R0, p 0, i 0, i 0, i $R6, i $R7, i 0x0004)'

  InitPluginsDir
  File "/oname=$PLUGINSDIR\app.ico" "${INSTALLERICON}"

  ; MUI 自带的进度条、状态文字、日志和“显示详情”都不进入本页设计
  ShowWindow $mui.InstFilesPage.ProgressBar ${SW_HIDE}
  ShowWindow $mui.InstFilesPage.Text ${SW_HIDE}
  ShowWindow $mui.InstFilesPage.Log ${SW_HIDE}
  ShowWindow $mui.InstFilesPage.ShowLogButton ${SW_HIDE}

  CreateFont $BigFont "Microsoft YaHei UI" "-22" "400"
  CreateFont $MidFont "Microsoft YaHei UI" "-13" "700"
  CreateFont $BodyFont "Microsoft YaHei UI" "-11" "400"
  CreateFont $CapFont "Microsoft YaHei UI" "-13" "400"
  CreateFont $BrandFont "Microsoft YaHei UI" "-12" "700"

  ; 页面底色（压到最底层，不能盖住其它控件）；高度取 CANVAS_EXPANDED，勿再写死
  !insertmacro PAGE_POS 0 0
  !insertmacro PAGE_SIZE 331 ${CANVAS_EXPANDED}
  !insertmacro PAGE_STATIC 0x50000000 ""
  StrCpy $PageBg $R1
  SetCtlColors $PageBg "${CLR_PAGE}" "${CLR_PAGE}"
  System::Call 'user32::SetWindowPos(p $PageBg, p 1, i 0, i 0, i 0, i 0, i 0x0013)'

  ; 左上角品牌角标：小图标 + 产品名
  !insertmacro PAGE_POS 18 12
  !insertmacro PAGE_SIZE 13 13
  Push $9
  Call LoadHeroIcon
  Pop $R2
  !insertmacro PAGE_STATIC 0x50000003 ""
  SendMessage $R1 0x0170 $R2 0
  StrCpy $PageBrandIcon $R1
  SetCtlColors $PageBrandIcon "${CLR_PAGE}" "${CLR_PAGE}"
  !insertmacro PAGE_POS 35 14
  !insertmacro PAGE_SIZE 150 13
  !insertmacro PAGE_STATIC 0x50000000 "${PRODUCTNAME}"
  StrCpy $PageBrandName $R1
  SendMessage $PageBrandName ${WM_SETFONT} $BrandFont 0
  SetCtlColors $PageBrandName "${CLR_PAGETEXT}" "${CLR_PAGE}"

  ; 居中大图标
  !insertmacro PAGE_POS 141 30
  !insertmacro PAGE_SIZE 56 56
  Push $9
  Call LoadHeroIcon
  Pop $R2
  !insertmacro PAGE_STATIC 0x50000003 ""
  SendMessage $R1 0x0170 $R2 0
  SetCtlColors $R1 "${CLR_PAGE}" "${CLR_PAGE}"

  ; 主标语 / 副标语
  !insertmacro PAGE_POS 0 96
  !insertmacro PAGE_SIZE 331 28
  !insertmacro PAGE_STATIC 0x50000001 "正在安装班底"
  StrCpy $PageTitle $R1
  SendMessage $PageTitle ${WM_SETFONT} $BigFont 0
  SetCtlColors $PageTitle "${CLR_PAGETEXT}" "${CLR_PAGE}"

  !insertmacro PAGE_POS 0 128
  !insertmacro PAGE_SIZE 331 14
  !insertmacro PAGE_STATIC 0x50000001 "本地优先，数据不出本机"
  StrCpy $PageSub $R1
  SendMessage $PageSub ${WM_SETFONT} $BodyFont 0
  SetCtlColors $PageSub "${CLR_PAGESUB}" "${CLR_PAGE}"

  ; 进度条：轨道 + 填充（填充后建，压住轨道）
  !insertmacro PAGE_POS 10 196
  !insertmacro PAGE_SIZE 311 3
  StrCpy $PageBarX $7
  StrCpy $PageBarY $8
  StrCpy $PageBarW $9
  StrCpy $PageBarH $2
  !insertmacro PAGE_STATIC 0x50000000 ""
  StrCpy $PageTrack $R1
  SetCtlColors $PageTrack "${CLR_TRACK}" "${CLR_TRACK}"
  !insertmacro PAGE_STATIC 0x50000000 ""
  StrCpy $PageFill $R1
  SetCtlColors $PageFill "${CLR_BLUE}" "${CLR_BLUE}"
  System::Call 'user32::SetWindowPos(p $PageFill, p0, i $PageBarX, i $PageBarY, i 0, i $PageBarH, i 0x0014)'

  ; 左下角状态文字（自绘，安装脚本用 ${PROGRESS_STEP} 更新）
  !insertmacro PAGE_POS 10 206
  !insertmacro PAGE_SIZE 268 13
  !insertmacro PAGE_STATIC 0x50000000 ""
  StrCpy $PageStatus $R1
  SendMessage $PageStatus ${WM_SETFONT} $BodyFont 0
  SetCtlColors $PageStatus "${CLR_PAGESTATUS}" "${CLR_PAGE}"

  ; 右下角百分比
  !insertmacro PAGE_POS 278 206
  !insertmacro PAGE_SIZE 43 13
  !insertmacro PAGE_STATIC 0x50000002 "0%"
  StrCpy $PagePercent $R1
  SendMessage $PagePercent ${WM_SETFONT} $BodyFont 0
  SetCtlColors $PagePercent "${CLR_PAGETEXT}" "${CLR_PAGE}"

  ; 顶部关闭按钮：真 Button 控件，ID 2 = IDCANCEL，点击走安装器的取消流程
  !insertmacro PAGE_POS 303 2
  !insertmacro PAGE_SIZE 26 16
  !insertmacro PAGE_BUTTON_TOP 2 "×"
  SendMessage $R1 ${WM_SETFONT} $CapFont 0
  SetCtlColors $R1 "${CLR_PAGETEXT}" "${CLR_PAGE}"

  ; 装完后的「安装完成 + 立即启动」不在本页换脸：NSIS 在 Section 结束时会把真 Next
  ; 按钮的文字改写回「下一步」、并把它抬到覆盖层之上（2026-11-28 实测：脚本里扎好的
  ; z 序被抬掉，覆盖层永远压在页面下面）。所以改成**装完自动离开本页**（见 Section
  ; Install 末尾的 SetAutoClose），由自绘完成页 FinishPage 用同一套版式接上 ——
  ; 页面上只有一个「立即启动」，没有第二个页面，也就没有那个「关闭」。

  StrCpy $0 3
  StrCpy $1 "正在准备安装"
  Call ProgressApply
FunctionEnd

; $0 = 0..100 进度；$1 = 左下角状态文字（空字符串表示保持不变）
Function ProgressApply
  ${If} $0 > 100
    StrCpy $0 100
  ${EndIf}
  ${If} $0 < 0
    StrCpy $0 0
  ${EndIf}
  Push $2
  StrCpy $2 "$0%"
  SendMessage $PagePercent ${WM_SETTEXT} 0 "STR:$2"
  IntOp $2 $PageBarW * $0
  IntOp $2 $2 / 100
  System::Call 'user32::SetWindowPos(p $PageFill, p0, i $PageBarX, i $PageBarY, i $2, i $PageBarH, i 0x0014)'
  ${If} $1 != ""
    SendMessage $PageStatus ${WM_SETTEXT} 0 "STR:$1"
  ${EndIf}
  Pop $2
FunctionEnd

Function InstFilesLeave
FunctionEnd

; ---------------- 3. 完成页（装完自动切过来） ----------------
; 版式与进度页逐像素对齐（同一张 331x238 画布、同一套坐标）：进度条走到 100% 后
; 自动离开进度页，这一页把「正在安装班底」换成「安装完成」、并在同一位置长出
; 「立即启动」—— 切换时窗口尺寸不动，看起来就是上一页收了个尾。
;
; 页面上只有这一颗主按钮（右上角仍是最小化/关闭，那是窗口按钮）：点击启动应用
; 并关掉安装器。桌面快捷方式与开机自启**不在这里做** —— 它们在 Section Install
; 里已经落地，用户哪怕直接关窗口，装出来的东西也是完整的。
Function FinishPage
  ${If} $PassiveMode = 1
    Abort
  ${EndIf}
  nsDialogs::Create 1044
  Pop $FinishDialog
  nsDialogs::SetRTL $(^RTL)
  Call CleanChrome
  ; 画布高度与进度页相同，切页时窗口不跳
  StrCpy $0 ${CANVAS_EXPANDED}
  Call ApplyCanvasHeight
  StrCpy $0 331
  Call UX
  StrCpy $R6 $1
  StrCpy $0 ${CANVAS_EXPANDED}
  Call UY
  StrCpy $R7 $1
  System::Call 'user32::SetWindowPos(p $FinishDialog, p0, i 0, i 0, i $R6, i $R7, i 0x0006)'

  InitPluginsDir
  File "/oname=$PLUGINSDIR\app.ico" "${INSTALLERICON}"

  CreateFont $BigFont "Microsoft YaHei UI" "-22" "400"
  CreateFont $MidFont "Microsoft YaHei UI" "-13" "700"
  CreateFont $BodyFont "Microsoft YaHei UI" "-11" "400"
  CreateFont $CapFont "Microsoft YaHei UI" "-13" "400"
  CreateFont $BrandFont "Microsoft YaHei UI" "-12" "700"

  ; 底色：先建出来，等所有控件都建完再压到最底层（见 nsDialogs::Show 前那段）。
  ; 注意不是"先压到底层再建控件"——nsDialogs::CreateControl 建出来的控件会掉在
  ; 这颗底色**下面**（实测：只建完就压底，标题/图标/按钮全被底色盖住，页面一片空白）。
  ${NSD_CreateLabel} 0u 0u 331u ${CANVAS_EXPANDED}u ""
  Pop $PageBg
  SetCtlColors $PageBg "${CLR_PAGE}" "${CLR_PAGE}"

  ; 整页可拖拽：无边框窗口在完成页也要能挪动。复用主页面那个回调（$R9），
  ; HeroWndProc 按 $HeroBar 认人、旧过程放 $8，所以这里把 PageBg 登记成 HeroBar。
  StrCpy $HeroBar $PageBg
  System::Call 'user32::SetWindowLongPtr(p $PageBg, i -4, p rR9) p .r8'

  ; 左上角品牌角标（与进度页同坐标）
  ${NSD_CreateIcon} 18u 12u 13u 13u ""
  Pop $PageBrandIcon
  StrCpy $0 13
  Call UX
  Push $1
  Call LoadHeroIcon
  Pop $R2
  SendMessage $PageBrandIcon 0x0170 $R2 0
  SetCtlColors $PageBrandIcon "${CLR_PAGE}" "${CLR_PAGE}"
  ; 品牌名与进度页一样用裸 STATIC 建：${NSD_CreateLabel} 建出来的那颗在这里
  ; 不落笔（控件在、GetWindowText 有字，就是一个像素都不画），裸 CreateControl
  ; 的标题/按钮反而正常 —— 同一个页面里两种控件混用会踩这个坑。
  nsDialogs::CreateControl STATIC "${WS_CHILD}|${WS_VISIBLE}" 0 35u 14u 150u 13u "${PRODUCTNAME}"
  Pop $PageBrandName
  SendMessage $PageBrandName ${WM_SETFONT} $BrandFont 0
  SetCtlColors $PageBrandName "${CLR_PAGETEXT}" "${CLR_PAGE}"

  ; 居中大图标（与进度页同坐标同尺寸）
  ${NSD_CreateIcon} 141u 30u 56u 56u ""
  Pop $FinishIcon
  StrCpy $0 56
  Call UX
  Push $1
  Call LoadHeroIcon
  Pop $R2
  SendMessage $FinishIcon 0x0170 $R2 0
  SetCtlColors $FinishIcon "${CLR_PAGE}" "${CLR_PAGE}"

  ; 标题与副标居中（与进度页同一套 STATIC 样式：SS_CENTER）
  nsDialogs::CreateControl STATIC "${WS_CHILD}|${WS_VISIBLE}|${SS_CENTER}" 0 0u 96u 331u 28u "安装完成"
  Pop $FinishTitle
  SendMessage $FinishTitle ${WM_SETFONT} $BigFont 0
  SetCtlColors $FinishTitle "${CLR_PAGETEXT}" "${CLR_PAGE}"

  nsDialogs::CreateControl STATIC "${WS_CHILD}|${WS_VISIBLE}|${SS_CENTER}" 0 0u 128u 331u 14u "点击下方按钮完成并启动应用"
  Pop $PageSub
  SendMessage $PageSub ${WM_SETFONT} $BodyFont 0
  SetCtlColors $PageSub "${CLR_PAGESUB}" "${CLR_PAGE}"

  ; 进度条定格在 100%：与进度页最后一帧对齐
  ${NSD_CreateLabel} 10u 196u 311u 3u ""
  Pop $PageTrack
  SetCtlColors $PageTrack "${CLR_TRACK}" "${CLR_TRACK}"
  ${NSD_CreateLabel} 10u 196u 311u 3u ""
  Pop $PageFill
  SetCtlColors $PageFill "${CLR_BLUE}" "${CLR_BLUE}"

  ${NSD_CreateLabel} 10u 206u 268u 13u "感谢使用 ${PRODUCTNAME}"
  Pop $PageStatus
  SendMessage $PageStatus ${WM_SETFONT} $BodyFont 0
  SetCtlColors $PageStatus "${CLR_PAGESTATUS}" "${CLR_PAGE}"

  nsDialogs::CreateControl STATIC "${WS_CHILD}|${WS_VISIBLE}|${SS_RIGHT}" 0 278u 206u 43u 13u "100%"
  Pop $PagePercent
  SendMessage $PagePercent ${WM_SETFONT} $BodyFont 0
  SetCtlColors $PagePercent "${CLR_PAGETEXT}" "${CLR_PAGE}"

  ; 主按钮「立即启动」：圆角位图打底 + 文字叠加（与欢迎页那颗主按钮同一套做法）
  nsDialogs::CreateControl STATIC "${WS_CHILD}|${WS_VISIBLE}|${SS_BITMAP}|${SS_NOTIFY}" 0 110u 156u 111u 24u ""
  Pop $FinishBtnBg
  ${NSD_OnClick} $FinishBtnBg FinishBtnClick
  nsDialogs::CreateControl STATIC "${WS_CHILD}|${WS_VISIBLE}|${SS_CENTER}|${SS_CENTERIMAGE}|${SS_NOTIFY}" 0 114u 158u 103u 20u "立即启动"
  Pop $FinishBtn
  SendMessage $FinishBtn ${WM_SETFONT} $MidFont 0
  SetCtlColors $FinishBtn "${CLR_WHITE}" "${CLR_DARK}"
  ${NSD_OnClick} $FinishBtn FinishBtnClick
  StrCpy $0 111
  Call UX
  StrCpy $R6 $1
  StrCpy $0 24
  Call UY
  StrCpy $R7 $1
  StrCpy $0 10
  Call UX
  StrCpy $R8 $1
  StrCpy $0 $R6
  StrCpy $1 $R7
  StrCpy $2 ${CLR_BTN_GDI}
  StrCpy $3 $R8
  Call MakeRoundBitmap
  SendMessage $FinishBtnBg 0x0172 0 $4

  ; 右上角窗口按钮：最小化 / 关闭（与欢迎页同一套；这是窗口按钮，不是页面按钮）。
  ; 底色要显式写页面色：空字符串在 STATIC 上不是"透明"，会画出白块。
  nsDialogs::CreateControl STATIC "${WS_CHILD}|${WS_VISIBLE}|${SS_CENTER}|${SS_CENTERIMAGE}|${SS_NOTIFY}" 0 279u 2u 24u 16u "−"
  Pop $BtnMin
  SendMessage $BtnMin ${WM_SETFONT} $CapFont 0
  SetCtlColors $BtnMin "${CLR_DARK}" "${CLR_PAGE}"
  ${NSD_OnClick} $BtnMin BtnMinClick
  nsDialogs::CreateControl STATIC "${WS_CHILD}|${WS_VISIBLE}|${SS_CENTER}|${SS_CENTERIMAGE}|${SS_NOTIFY}" 0 303u 2u 26u 16u "×"
  Pop $BtnClose
  SendMessage $BtnClose ${WM_SETFONT} $CapFont 0
  SetCtlColors $BtnClose "${CLR_DARK}" "${CLR_PAGE}"
  ${NSD_OnClick} $BtnClose FinishCloseClick

  ; 所有控件都建完了，最后把底色压到最底层 —— 这时它下面只有对话框本身，
  ; 上面是这套控件（见本函数开头那段注释）。
  System::Call 'user32::SetWindowPos(p $PageBg, p 1, i 0, i 0, i 0, i 0, i 0x0013)'

  nsDialogs::Show
FunctionEnd

; 完成页的 ×：装都装完了，关窗口就是退安装器 —— 走"离开最后一页"那条路
; （和「立即启动」同一个出页动作，只是不拉起应用）。
; 这里不能发 WM_CLOSE、也不能 Quit：nsDialogs::Show 自己的对话框循环还没退出，
; 这两种都只会挂在那儿不生效（2026-11-29 实测点了没反应、窗口还在）。
Function FinishCloseClick
  GetDlgItem $0 $HWNDPARENT 1
  SendMessage $0 ${BM_CLICK} 0 0
FunctionEnd

; 「立即启动」：拉起应用，然后把安装器关掉。
; 关掉走真 Next 按钮（IDOK=1）—— CleanChrome 已经把它移出屏幕，BM_CLICK 照样
; 能触发出页；不能用 WM_CLOSE，那会被当成取消。
Function FinishBtnClick
  Call RunMainBinary
  GetDlgItem $0 $HWNDPARENT 1
  SendMessage $0 ${BM_CLICK} 0 0
FunctionEnd

Function WriteAutoStart
  ; 开机自启 = 注册表 Run 键拉起**桌面程序本身**（2026-12-01 改）。
  ;
  ; 之前是往 Startup 文件夹投放 .vbs（隐藏窗口）+ 带循环的 .cmd，都由 autostart.mjs 生成。
  ; 那套是为"开机只跑控制面、一个窗口都不弹"设计的；现在窗口会正常打开、按 × 收进托盘
  ; （见 src/lib.rs 的托盘那段），Windows 最标准的 Run 键就够了。
  ;
  ; 顺带消掉一个致命的误报来源：旧流程会在**安装期**执行
  ; `node.exe apps/server/src/autostart.mjs install`，等于"释放二进制后立刻拿它跑脚本"，
  ; 再往启动目录扔 VBScript —— 国产杀软对这套组合的启发式命中率极高
  ; （v1.8.0 安装包被报 Win32.Trojan.Gencirc.Zflow 就是这么来的）。
  ; 写注册表是纯数据操作，不执行任何东西。
  ;
  ; 值整体带引号：%LOCALAPPDATA% 下面可能出现中文用户名和空格。
  ; 键名固定 BANDI —— 卸载器（installer-hooks.nsh）删的是同一个名字。
  ;
  ; ⚠️ 这里**不能**用 `SetShellVarContext current`：它是全局状态，会把本函数之后
  ;    所有 $SMPROGRAMS / $DESKTOP 的解释一起改掉（默认是 all），后面建快捷方式的
  ;    位置就悄悄变了。清理旧 vbs 用 $APPDATA 拼绝对路径即可，不必动上下文。
  ${If} $AutoState = ${BST_CHECKED}
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "BANDI" '"$INSTDIR\${MAINBINARYNAME}.exe"'
  ${Else}
    ; ⚠️ 是 DeleteRegValue（删一个值），不是 DeleteRegStr —— NSIS 没有后者，
    ;    写成它 makensis 直接 `Invalid command` 中止整个打包（v1.8.1 首次发版就栽在这）。
    ;    DeleteRegKey 会连整个 Run 键一起删掉，那是把别人的自启项也带走，绝不能用。
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "BANDI"
  ${EndIf}

  ; 老版本在 Startup 里留的 vbs/cmd 一并清掉：勾了也不该有两套（vbs 会再拉起一份控制面），
  ; 不勾则状态要真的是"没有自启"。bandi-node 是已下线的节点子系统残留。
  Delete "$APPDATA\Microsoft\Windows\Start Menu\Programs\Startup\bandi-control-plane.vbs"
  Delete "$APPDATA\Microsoft\Windows\Start Menu\Programs\Startup\bandi-node.vbs"
FunctionEnd

Function RunMainBinary
  nsis_tauri_utils::RunAsUser "$INSTDIR\${MAINBINARYNAME}.exe" ""
FunctionEnd

; Uninstaller Pages
; 1. Confirm uninstall page
;
; 「要不要连数据一起删」现在就是这一页底部的**一个勾选框**（2026-11-29）；
; 勾选框下面原有一行灰字说明（"数字员工、会话……"），2026-12-02 用户要求去掉。
; 上一版是 Section 开头的 MessageBox：点过「卸载」先挨一记系统弹窗，答完才看见进度页；
; 而且弹窗不属于页面，截图里看不出有这回事，也没法回头看上一页写了什么。
;   · 默认**不勾** —— 库、令牌、插件配置比程序文件贵，误删回不来；
;   · 静默 / 被动卸载没有这一页（$UnCleanDataState 为空）→ 一律保数据；
;   · 勾了才删，删的动作仍在 NSIS_HOOK_PREUNINSTALL（installer-hooks.nsh）里，
;     问句与执行各一处，不再有两个"删数据"入口抢着说话。
;
; 只往 MUI 现成的确认页上挂控件、不自己 PageEx：页眉标题、说明文字、底部品牌条
; 都是 MUI 给的，重建一遍既容易和安装器那套自绘打架，也白丢本地化。
Var UnCleanChk
Var UnCleanDataState

!define MUI_PAGE_CUSTOMFUNCTION_SHOW un.ConfirmShow
!define MUI_PAGE_CUSTOMFUNCTION_LEAVE un.ConfirmLeave
!define MUI_PAGE_CUSTOMFUNCTION_PRE un.SkipIfPassive
!insertmacro MUI_UNPAGE_CONFIRM

; 勾选框挂在确认页的**内层对话框**（#32770）上 —— 直接挂 $HWNDPARENT
; 会被页面盖住（官方模板也是 FindWindow 取内层）。
; 「卸载目录」那一行原本是标准页面里的编辑框（控件 1000）—— 带着输入框的边框，
; 用户还点得进去。2026-12-02 用户要求"不要输入框、也不要编辑"：量完它的位置和
; 高度后把编辑框藏掉，原地放一个 STATIC 显示 $INSTDIR，看起来就是一行普通文字。
; 勾选框仍以这个编辑框的底边为基准往下排；行高也取它的高度 —— 对话框是按当前
; DPI 与字体排的版，写死 20 在 200% 缩放下只有实际字高的一半（2026-12-02 截图）。
; 拿不到编辑框时退回说明文字（1006）/96 DPI 的老值（正常页面不会走到）。
; 横向铺满客户区，勾选框的长文案不被右边界裁掉。
Function un.ConfirmShow
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  Push $5
  Push $6
  Push $7
  Push $8
  Push $9
  Push $R0
  Push $R1
  Push $R2
  Push $R3
  Push $R4
  Push $R5
  Push $R6
  Push $R7
  Push $R8
  Push $R9
  FindWindow $1 "#32770" "" $HWNDPARENT
  System::Alloc 16
  Pop $0
  ; 客户区：$6 = 宽（勾选框按整行宽建，文案再长也只是自己换行），$R0 = 高（兜底用）
  System::Call 'user32::GetClientRect(p r1, p r0)'
  System::Call '*$0(i .r2, i .r3, i .r4, i .r5)'
  IntOp $6 $4 - $2
  IntOp $R0 $5 - $3
  ; 行高与间距的兜底：96 DPI 下的老值
  StrCpy $R1 20
  StrCpy $R2 12
  ; 页面自带「卸载目录」编辑框（控件 1000）的位置，换算成内层对话框的客户坐标。
  ; 拿不到这个控件时退回说明文字（1006），不至于整页没锚点。
  System::Call 'user32::GetDlgItem(p r1, i 1000) i .r7'
  ${If} $7 == 0
    System::Call 'user32::GetWindowRect(p $mui.UnConfirmPage.Text, p r0)'
  ${Else}
    System::Call 'user32::GetWindowRect(p r7, p r0)'
  ${EndIf}
  System::Call 'user32::MapWindowPoints(p 0, p r1, p r0, i 2)'
  System::Call '*$0(i .r2, i .r3, i .r4, i .r5)'
  System::Free $0
  ; 字体跟页面一致，不另造字号 —— 这些控件是页面的一部分，不是嵌进去的另一个界面
  SendMessage $HWNDPARENT ${WM_GETFONT} 0 0 $0
  ${If} $7 != 0
    ; 行高与间距跟编辑框的版走 —— 随 DPI/字体一起变
    IntOp $R1 $5 - $3
    IntOp $R2 $R1 / 2
    ; 藏掉编辑框，原地放一行不可编辑的普通文字
    System::Call 'user32::ShowWindow(p r7, i 0)'
    ; 量一下「卸载目录:」这五个字有多宽：路径紧挨着它放，
    ; 不再保留编辑框左边那一大截空白（2026-12-02 用户要求收小间隙）
    System::Call 'gdi32::CreateCompatibleDC(p 0) p .r8'
    System::Call 'gdi32::SelectObject(p r8, p r0) p .r9'
    System::Alloc 8
    Pop $R5
    System::Call 'gdi32::GetTextExtentPoint32W(p r8, w "卸载目录:", i 5, p r15)'
    System::Call '*$R5(i .r16)'
    System::Call 'gdi32::SelectObject(p r8, p r9)'
    System::Call 'gdi32::DeleteDC(p r8)'
    System::Free $R5
    IntOp $R3 $R1 / 4        ; 标签与路径之间的间隙
    IntOp $R3 $R6 + $R3      ; 路径 x = 标签文字宽 + 间隙
    ${If} $R6 == 0           ; 量不到就退回编辑框左边（正常页面量得到）
      IntOp $R4 $R1 / 8
      IntOp $R3 $2 + $R4
    ${EndIf}
    IntOp $R4 $4 - $R3       ; 可用宽度一直铺到编辑框原来的右边界
    StrCpy $R8 $R3           ; 记一下路径起点，后面要拿它裁标签底板
    System::Call 'user32::CreateWindowEx(i 0, w "${__NSD_Label_CLASS}", w "$INSTDIR", i ${__NSD_Label_STYLE}|${SS_CENTERIMAGE}|${SS_PATHELLIPSIS}, i r13, i r3, i r14, i r11, p r1, i 0, i 0, i 0) i .s'
    Pop $R3
    ; 「卸载目录:」标签的底板原来一直铺到编辑框左边，会把路径开头一截盖住
    ; （创建顺序靠后不代表 z 序在上面）。把它的宽度裁到路径起点为止（2026-12-02）
    System::Call 'user32::GetDlgItem(p r1, i 1029) p .r17'
    ${If} $R7 != 0
      System::Alloc 16
      Pop $R9
      System::Call 'user32::GetWindowRect(p r17, p r19)'
      System::Call 'user32::MapWindowPoints(p 0, p r1, p r19, i 2)'
      System::Call '*$R9(i .r2, i .r3, i .r4, i .r15)'
      System::Free $R9
      IntOp $R9 $R8 - $2       ; 新宽度 = 路径起点 - 标签左边
      IntOp $R5 $R5 - $3       ; 高度不变
      System::Call 'user32::SetWindowPos(p r17, p 0, i r2, i r3, i r19, i r15, i 0x14)'
    ${EndIf}
    SendMessage $R3 ${WM_SETFONT} $0 1
    SetCtlColors $R3 "0x000000" ""
  ${EndIf}
  IntOp $3 $5 + $R2        ; 勾选框 y：路径行下面留一点间距
  ; 兜底：确认页比预期矮时把勾选框顶上来，
  ; 宁可少一点留白，也不能让它掉出客户区 —— 那是唯一能表达"要删数据"的地方。
  IntOp $4 $R0 - $R1
  IntOp $4 $4 - 4
  ${If} $3 > $4
    StrCpy $3 $4
  ${EndIf}
  System::Call 'user32::CreateWindowEx(i 0, w "${__NSD_CheckBox_CLASS}", w "同时清理全部用户数据（完全卸载）", i ${__NSD_CheckBox_STYLE}, i 0, i r3, i r6, i r11, p r1, i 0, i 0, i 0) i .s'
  Pop $UnCleanChk
  SendMessage $UnCleanChk ${WM_SETFONT} $0 1
  ; 每次进页都回到"不勾"，避免上一次的勾选状态跟着重进页面
  StrCpy $UnCleanDataState 0
  Pop $R9
  Pop $R8
  Pop $R7
  Pop $R6
  Pop $R5
  Pop $R4
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
  Pop $9
  Pop $8
  Pop $7
  Pop $6
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
FunctionEnd

; 勾选状态存进全局变量：翻页后控件已销毁，Section 里只能读这个值
Function un.ConfirmLeave
  SendMessage $UnCleanChk ${BM_GETCHECK} 0 0 $UnCleanDataState
FunctionEnd

; 2. Uninstalling Page
!insertmacro MUI_UNPAGE_INSTFILES

;Languages
{{#each languages}}
!insertmacro MUI_LANGUAGE "{{this}}"
{{/each}}
!insertmacro MUI_RESERVEFILE_LANGDLL
{{#each language_files}}
  !include "{{this}}"
{{/each}}

Function .onInit
  ${GetOptions} $CMDLINE "/P" $PassiveMode
  ${IfNot} ${Errors}
    StrCpy $PassiveMode 1
  ${EndIf}

  ${GetOptions} $CMDLINE "/NS" $NoShortcutMode
  ${IfNot} ${Errors}
    StrCpy $NoShortcutMode 1
  ${EndIf}

  ${GetOptions} $CMDLINE "/UPDATE" $UpdateMode
  ${IfNot} ${Errors}
    StrCpy $UpdateMode 1
  ${EndIf}

  ; 界面已去掉开始菜单选择页，使用产品名作为快捷方式文件夹
  StrCpy $AppStartMenuFolder "${PRODUCTNAME}"

  !if "${DISPLAYLANGUAGESELECTOR}" == "true"
    !insertmacro MUI_LANGDLL_DISPLAY
  !endif

  !insertmacro SetContext

  ${If} $INSTDIR == "${PLACEHOLDER_INSTALL_DIR}"
    ; Set default install location
    !if "${INSTALLMODE}" == "perMachine"
      ${If} ${RunningX64}
        !if "${ARCH}" == "x64"
          StrCpy $INSTDIR "$PROGRAMFILES64\${INSTALLDIRNAME}"
        !else if "${ARCH}" == "arm64"
          StrCpy $INSTDIR "$PROGRAMFILES64\${INSTALLDIRNAME}"
        !else
          StrCpy $INSTDIR "$PROGRAMFILES\${INSTALLDIRNAME}"
        !endif
      ${Else}
        StrCpy $INSTDIR "$PROGRAMFILES\${INSTALLDIRNAME}"
      ${EndIf}
    !else if "${INSTALLMODE}" == "currentUser"
      StrCpy $INSTDIR "$LOCALAPPDATA\${INSTALLDIRNAME}"
    !endif

    Call RestorePreviousInstallLocation
    ; 旧版把中文产品名当目录名，恢复回来时改写成英文目录
    StrLen $0 "${PRODUCTNAME}"
    StrCpy $1 $INSTDIR "" -$0
    ${If} $1 == "${PRODUCTNAME}"
      StrCpy $INSTDIR "$LOCALAPPDATA\${INSTALLDIRNAME}"
    ${EndIf}
  ${EndIf}


  !if "${INSTALLMODE}" == "both"
    !insertmacro MULTIUSER_INIT
  !endif

  ; Abort downgrades if they are disabled, in the modes that skip the reinstall page choice:
  ; silent, passive and update
  !if "${ALLOWDOWNGRADES}" == "false"
  ${If} ${Silent}
  ${OrIf} $PassiveMode = 1
  ${OrIf} $UpdateMode = 1
    ReadRegStr $R0 SHCTX "${UNINSTKEY}" "DisplayVersion"
    nsis_tauri_utils::SemverCompare "${VERSION}" $R0
    Pop $R0
    ; If downgrading
    ${If} $R0 = -1
      ${If} ${Silent}
        System::Call 'kernel32::AttachConsole(i -1)i.r0'
        ${If} $0 <> 0
          System::Call 'kernel32::GetStdHandle(i -11)i.r0'
          System::call 'kernel32::SetConsoleTextAttribute(i r0, i 0x0004)' ; set red color
          FileWrite $0 "$(silentDowngrades)"
        ${EndIf}
      ${Else}
        MessageBox MB_ICONSTOP "$(silentDowngrades)"
      ${EndIf}
      Abort
    ${EndIf}
  ${EndIf}
  !endif
FunctionEnd

Section WebView2
  !insertmacro PROGRESS_STEP 5 "正在检查运行环境"
  ; Check if Webview2 is already installed and skip this section
  ${If} ${RunningX64}
    ReadRegStr $4 HKLM "SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\${WEBVIEW2APPGUID}" "pv"
  ${Else}
    ReadRegStr $4 HKLM "SOFTWARE\Microsoft\EdgeUpdate\Clients\${WEBVIEW2APPGUID}" "pv"
  ${EndIf}
  ${If} $4 == ""
    ReadRegStr $4 HKCU "SOFTWARE\Microsoft\EdgeUpdate\Clients\${WEBVIEW2APPGUID}" "pv"
  ${EndIf}

  ${If} $4 == ""
    ; Webview2 installation
    ;
    ; Skip if updating
    ${If} $UpdateMode <> 1
      !if "${INSTALLWEBVIEW2MODE}" == "downloadBootstrapper"
        Delete "$TEMP\MicrosoftEdgeWebview2Setup.exe"
        DetailPrint "$(webview2Downloading)"
        NSISdl::download "https://go.microsoft.com/fwlink/p/?LinkId=2124703" "$TEMP\MicrosoftEdgeWebview2Setup.exe"
        Pop $0
        ${If} $0 == "success"
          DetailPrint "$(webview2DownloadSuccess)"
        ${Else}
          DetailPrint "$(webview2DownloadError)"
          Abort "$(webview2AbortError)"
        ${EndIf}
        StrCpy $6 "$TEMP\MicrosoftEdgeWebview2Setup.exe"
        Goto install_webview2
      !endif

      !if "${INSTALLWEBVIEW2MODE}" == "embedBootstrapper"
        Delete "$TEMP\MicrosoftEdgeWebview2Setup.exe"
        File "/oname=$TEMP\MicrosoftEdgeWebview2Setup.exe" "${WEBVIEW2BOOTSTRAPPERPATH}"
        DetailPrint "$(installingWebview2)"
        StrCpy $6 "$TEMP\MicrosoftEdgeWebview2Setup.exe"
        Goto install_webview2
      !endif

      !if "${INSTALLWEBVIEW2MODE}" == "offlineInstaller"
        Delete "$TEMP\MicrosoftEdgeWebView2RuntimeInstaller.exe"
        File "/oname=$TEMP\MicrosoftEdgeWebView2RuntimeInstaller.exe" "${WEBVIEW2INSTALLERPATH}"
        DetailPrint "$(installingWebview2)"
        StrCpy $6 "$TEMP\MicrosoftEdgeWebView2RuntimeInstaller.exe"
        Goto install_webview2
      !endif

      Goto webview2_done

      install_webview2:
        DetailPrint "$(installingWebview2)"
        ; $6 holds the path to the webview2 installer
        ExecWait "$6 ${WEBVIEW2INSTALLERARGS} /install" $1
        ${If} $1 = 0
          DetailPrint "$(webview2InstallSuccess)"
        ${Else}
          DetailPrint "$(webview2InstallError)"
          Abort "$(webview2AbortError)"
        ${EndIf}
      webview2_done:
    ${EndIf}
  ${Else}
    !if "${MINIMUMWEBVIEW2VERSION}" != ""
      ${VersionCompare} "${MINIMUMWEBVIEW2VERSION}" "$4" $R0
      ${If} $R0 = 1
        update_webview:
          DetailPrint "$(installingWebview2)"
          ${If} ${RunningX64}
            ReadRegStr $R1 HKLM "SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate" "path"
          ${Else}
            ReadRegStr $R1 HKLM "SOFTWARE\Microsoft\EdgeUpdate" "path"
          ${EndIf}
          ${If} $R1 == ""
            ReadRegStr $R1 HKCU "SOFTWARE\Microsoft\EdgeUpdate" "path"
          ${EndIf}
          ${If} $R1 != ""
            ; Chromium updater docs: https://source.chromium.org/chromium/chromium/src/+/main:docs/updater/user_manual.md
            ; Modified from "HKEY_LOCAL_MACHINE\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\Microsoft EdgeWebView\ModifyPath"
            ExecWait `"$R1" /install appguid=${WEBVIEW2APPGUID}&needsadmin=true` $1
            ${If} $1 = 0
              DetailPrint "$(webview2InstallSuccess)"
            ${Else}
              MessageBox MB_ICONEXCLAMATION|MB_ABORTRETRYIGNORE "$(webview2InstallError)" IDIGNORE ignore IDRETRY update_webview
              Quit
              ignore:
            ${EndIf}
          ${EndIf}
      ${EndIf}
    !endif
  ${EndIf}
  !insertmacro PROGRESS_STEP 20 "正在准备安装目录"
SectionEnd

Section Install
  SetOutPath $INSTDIR

  !ifmacrodef NSIS_HOOK_PREINSTALL
    !insertmacro NSIS_HOOK_PREINSTALL
  !endif

  !insertmacro CheckIfAppIsRunning "$INSTDIR\${MAINBINARYNAME}.exe" "${PRODUCTNAME}"

  DetailPrint "正在准备安装目录"
  !insertmacro PROGRESS_STEP 25 "正在准备安装目录"

  ; Copy main executable
  DetailPrint "正在复制程序文件"
  !insertmacro PROGRESS_STEP 35 "正在复制程序文件"
  File "${MAINBINARYSRCPATH}"

  ; Copy resources
  {{#each resources_dirs}}
    CreateDirectory "$INSTDIR\\{{this}}"
  {{/each}}
  {{#each resources}}
    File /a "/oname={{this.[1]}}" "{{no-escape @key}}"
  {{/each}}
  !insertmacro PROGRESS_STEP 72 "正在复制程序文件"

  ; Copy external binaries
  {{#each binaries}}
    File /a "/oname={{this}}" "{{no-escape @key}}"
  {{/each}}
  !insertmacro PROGRESS_STEP 82 "正在写入运行环境"

  ; Create file associations
  {{#each file_associations as |association| ~}}
    {{#each association.ext as |ext| ~}}
       !insertmacro APP_ASSOCIATE "{{ext}}" "{{or association.name ext}}" "{{association-description association.description ext}}" "$INSTDIR\${MAINBINARYNAME}.exe,0" "Open with ${PRODUCTNAME}" "$INSTDIR\${MAINBINARYNAME}.exe $\"%1$\""
    {{/each}}
  {{/each}}

  ; Register deep links
  {{#each deep_link_protocols as |protocol| ~}}
    WriteRegStr SHCTX "Software\Classes\\{{protocol}}" "URL Protocol" ""
    WriteRegStr SHCTX "Software\Classes\\{{protocol}}" "" "URL:${BUNDLEID} protocol"
    WriteRegStr SHCTX "Software\Classes\\{{protocol}}\DefaultIcon" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\",0"
    WriteRegStr SHCTX "Software\Classes\\{{protocol}}\shell\open\command" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""
  {{/each}}

  ; Create uninstaller
  !insertmacro PROGRESS_STEP 88 "正在注册组件"
  WriteUninstaller "$INSTDIR\uninstall.exe"

  ; Save $INSTDIR in registry for future installations
  WriteRegStr SHCTX "${MANUPRODUCTKEY}" "" $INSTDIR

  !if "${INSTALLMODE}" == "both"
    ; Save install mode to be selected by default for the next installation such as updating
    ; or when uninstalling
    WriteRegStr SHCTX "${UNINSTKEY}" $MultiUser.InstallMode 1
  !endif

  ; Remove old main binary if it doesn't match new main binary name
  ReadRegStr $OldMainBinaryName SHCTX "${UNINSTKEY}" "MainBinaryName"
  ${If} $OldMainBinaryName != ""
  ${AndIf} $OldMainBinaryName != "${MAINBINARYNAME}.exe"
    Delete "$INSTDIR\$OldMainBinaryName"
  ${EndIf}

  ; Save current MAINBINARYNAME for future updates
  WriteRegStr SHCTX "${UNINSTKEY}" "MainBinaryName" "${MAINBINARYNAME}.exe"

  ; Registry information for add/remove programs
  WriteRegStr SHCTX "${UNINSTKEY}" "DisplayName" "${PRODUCTNAME}"
  WriteRegStr SHCTX "${UNINSTKEY}" "DisplayIcon" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\""
  WriteRegStr SHCTX "${UNINSTKEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr SHCTX "${UNINSTKEY}" "Publisher" "${MANUFACTURER}"
  WriteRegStr SHCTX "${UNINSTKEY}" "InstallLocation" "$\"$INSTDIR$\""
  WriteRegStr SHCTX "${UNINSTKEY}" "UninstallString" "$\"$INSTDIR\uninstall.exe$\""
  WriteRegDWORD SHCTX "${UNINSTKEY}" "NoModify" "1"
  WriteRegDWORD SHCTX "${UNINSTKEY}" "NoRepair" "1"

  ${GetSize} "$INSTDIR" "/M=uninstall.exe /S=0K /G=0" $0 $1 $2
  IntOp $0 $0 + ${ESTIMATEDSIZE}
  IntFmt $0 "0x%08X" $0
  WriteRegDWORD SHCTX "${UNINSTKEY}" "EstimatedSize" "$0"

  !if "${HOMEPAGE}" != ""
    WriteRegStr SHCTX "${UNINSTKEY}" "URLInfoAbout" "${HOMEPAGE}"
    WriteRegStr SHCTX "${UNINSTKEY}" "URLUpdateInfo" "${HOMEPAGE}"
    WriteRegStr SHCTX "${UNINSTKEY}" "HelpLink" "${HOMEPAGE}"
  !endif

  ; Create start menu shortcut
  StrCpy $AppStartMenuFolder "${PRODUCTNAME}"
  !insertmacro PROGRESS_STEP 94 "正在创建快捷方式"
  Call CreateOrUpdateStartMenuShortcut

  ; Create desktop shortcut for silent and passive installers
  ; because finish page will be skipped
  ${If} $PassiveMode = 1
  ${OrIf} ${Silent}
    Call CreateOrUpdateDesktopShortcut
  ${EndIf}

  !ifmacrodef NSIS_HOOK_POSTINSTALL
    !insertmacro NSIS_HOOK_POSTINSTALL
  !endif

  !insertmacro PROGRESS_STEP 98 "正在完成收尾工作"

  ; 桌面快捷方式与开机自启在这里就落地，不再等用户在完成页点「立即启动」——
  ; 否则用户直接关窗口，装出来的东西就少了这两样。
  ; 被动/静默安装没有勾选框（$DeskState/$AutoState 是空的），跳过：被动模式由上面
  ; 那段默认建桌面快捷方式，静默模式什么都不动（更新时不覆盖用户已有的选择）。
  ${If} $PassiveMode != 1
    ${IfNot} ${Silent}
      ${If} $DeskState = ${BST_CHECKED}
        Call CreateOrUpdateDesktopShortcut
      ${EndIf}
      Call WriteAutoStart
    ${EndIf}
  ${EndIf}

  !insertmacro PROGRESS_STEP 100 "安装完成"

  ; 装完自动离开进度页：图形模式进自绘完成页（只有一个「立即启动」），
  ; 被动模式由完成页 Abort 掉直接收尾。
  ; （不在本页给 Next 按钮换脸/盖覆盖层：NSIS 在 Section 结束时会把按钮文字改回
  ;   「下一步」并把它抬到最上层，脚本里做的样式和 z 序都会被抹掉。）
  SetAutoClose true
SectionEnd

Function .onInstSuccess
  ; Check for `/R` flag only in silent and passive installers because
  ; GUI installer has a toggle for the user to (re)start the app
  ${If} $PassiveMode = 1
  ${OrIf} ${Silent}
    ${GetOptions} $CMDLINE "/R" $R0
    ${IfNot} ${Errors}
      ${GetOptions} $CMDLINE "/ARGS" $R0
      nsis_tauri_utils::RunAsUser "$INSTDIR\${MAINBINARYNAME}.exe" "$R0"
    ${EndIf}
  ${EndIf}
FunctionEnd

Function un.onInit
  !insertmacro SetContext

  !if "${INSTALLMODE}" == "both"
    !insertmacro MULTIUSER_UNINIT
  !endif

  !insertmacro MUI_UNGETLANGUAGE

  ${GetOptions} $CMDLINE "/P" $PassiveMode
  ${IfNot} ${Errors}
    StrCpy $PassiveMode 1
  ${EndIf}

  ${GetOptions} $CMDLINE "/UPDATE" $UpdateMode
  ${IfNot} ${Errors}
    StrCpy $UpdateMode 1
  ${EndIf}
FunctionEnd

Section Uninstall

  !ifmacrodef NSIS_HOOK_PREUNINSTALL
    !insertmacro NSIS_HOOK_PREUNINSTALL
  !endif

  !insertmacro CheckIfAppIsRunning "$INSTDIR\${MAINBINARYNAME}.exe" "${PRODUCTNAME}"

  ; Delete the app directory and its content from disk
  ; Copy main executable
  Delete "$INSTDIR\${MAINBINARYNAME}.exe"

  ; Delete resources
  {{#each resources}}
    Delete "$INSTDIR\\{{this.[1]}}"
  {{/each}}

  ; Delete external binaries
  {{#each binaries}}
    Delete "$INSTDIR\\{{this}}"
  {{/each}}

  ; Delete app associations
  {{#each file_associations as |association| ~}}
    {{#each association.ext as |ext| ~}}
      !insertmacro APP_UNASSOCIATE "{{ext}}" "{{or association.name ext}}"
    {{/each}}
  {{/each}}

  ; Delete deep links
  {{#each deep_link_protocols as |protocol| ~}}
    ReadRegStr $R7 SHCTX "Software\Classes\\{{protocol}}\shell\open\command" ""
    ${If} $R7 == "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""
      DeleteRegKey SHCTX "Software\Classes\\{{protocol}}"
    ${EndIf}
  {{/each}}


  ; Delete uninstaller
  Delete "$INSTDIR\uninstall.exe"

  {{#each resources_ancestors}}
  RMDir /REBOOTOK "$INSTDIR\\{{this}}"
  {{/each}}
  RMDir "$INSTDIR"

  ; Remove shortcuts if not updating
  ${If} $UpdateMode <> 1
    !insertmacro DeleteAppUserModelId

    ; Remove start menu shortcut
    StrCpy $AppStartMenuFolder "${PRODUCTNAME}"
    !insertmacro IsShortcutTarget "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    Pop $0
    ${If} $0 = 1
      !insertmacro UnpinShortcut "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk"
      Delete "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk"
      RMDir "$SMPROGRAMS\$AppStartMenuFolder"
    ${EndIf}
    !insertmacro IsShortcutTarget "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    Pop $0
    ${If} $0 = 1
      !insertmacro UnpinShortcut "$SMPROGRAMS\${PRODUCTNAME}.lnk"
      Delete "$SMPROGRAMS\${PRODUCTNAME}.lnk"
    ${EndIf}

    ; Remove desktop shortcuts
    !insertmacro IsShortcutTarget "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    Pop $0
    ${If} $0 = 1
      !insertmacro UnpinShortcut "$DESKTOP\${PRODUCTNAME}.lnk"
      Delete "$DESKTOP\${PRODUCTNAME}.lnk"
    ${EndIf}
  ${EndIf}

  ; Remove registry information for add/remove programs
  !if "${INSTALLMODE}" == "both"
    DeleteRegKey SHCTX "${UNINSTKEY}"
  !else if "${INSTALLMODE}" == "perMachine"
    DeleteRegKey HKLM "${UNINSTKEY}"
  !else
    DeleteRegKey HKCU "${UNINSTKEY}"
  !endif

  ; Removes the Autostart entry for ${PRODUCTNAME} from the HKCU Run key if it exists.
  ; This ensures the program does not launch automatically after uninstallation if it exists.
  ; If it doesn't exist, it does nothing.
  ; We do this when not updating (to preserve the registry value on updates)
  ${If} $UpdateMode <> 1
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${PRODUCTNAME}"
  ${EndIf}

  ; 完全卸载时的数据清理（$APPDATA\bandi、$PROFILE\.bandi、WebView2 用户数据目录等）
  ; 在班底的 NSIS_HOOK_PREUNINSTALL（installer-hooks.nsh）里，由确认页那个勾选框决定。

  !ifmacrodef NSIS_HOOK_POSTUNINSTALL
    !insertmacro NSIS_HOOK_POSTUNINSTALL
  !endif

  ; Auto close if passive mode or updating
  ${If} $PassiveMode = 1
  ${OrIf} $UpdateMode = 1
    SetAutoClose true
  ${EndIf}
SectionEnd

Function RestorePreviousInstallLocation
  ReadRegStr $4 SHCTX "${MANUPRODUCTKEY}" ""
  StrCmp $4 "" +2 0
    StrCpy $INSTDIR $4
FunctionEnd

Function Skip
  Abort
FunctionEnd

Function SkipIfPassive
  ${IfThen} $PassiveMode = 1  ${|} Abort ${|}
FunctionEnd
Function un.SkipIfPassive
  ${IfThen} $PassiveMode = 1  ${|} Abort ${|}
FunctionEnd

Function CreateOrUpdateStartMenuShortcut
  ; We used to use product name as MAINBINARYNAME
  ; migrate old shortcuts to target the new MAINBINARYNAME
  StrCpy $R0 0

  !insertmacro IsShortcutTarget "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk" "$INSTDIR\$OldMainBinaryName"
  Pop $0
  ${If} $0 = 1
    !insertmacro SetShortcutTarget "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    StrCpy $R0 1
  ${EndIf}

  !insertmacro IsShortcutTarget "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\$OldMainBinaryName"
  Pop $0
  ${If} $0 = 1
    !insertmacro SetShortcutTarget "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    StrCpy $R0 1
  ${EndIf}

  ${If} $R0 = 1
    Return
  ${EndIf}

  ; Skip creating shortcut if in update mode or no shortcut mode
  ; but always create if migrating from wix
  ${If} $WixMode = 0
    ${If} $UpdateMode = 1
    ${OrIf} $NoShortcutMode = 1
      Return
    ${EndIf}
  ${EndIf}

  !if "${STARTMENUFOLDER}" != ""
    CreateDirectory "$SMPROGRAMS\$AppStartMenuFolder"
    CreateShortcut "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    !insertmacro SetLnkAppUserModelId "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk"
  !else
    CreateShortcut "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    !insertmacro SetLnkAppUserModelId "$SMPROGRAMS\${PRODUCTNAME}.lnk"
  !endif
FunctionEnd

Function CreateOrUpdateDesktopShortcut
  ; We used to use product name as MAINBINARYNAME
  ; migrate old shortcuts to target the new MAINBINARYNAME
  !insertmacro IsShortcutTarget "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\$OldMainBinaryName"
  Pop $0
  ${If} $0 = 1
    !insertmacro SetShortcutTarget "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    Return
  ${EndIf}

  ; Skip creating shortcut if in update mode or no shortcut mode
  ; but always create if migrating from wix
  ${If} $WixMode = 0
    ${If} $UpdateMode = 1
    ${OrIf} $NoShortcutMode = 1
      Return
    ${EndIf}
  ${EndIf}

  CreateShortcut "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
  !insertmacro SetLnkAppUserModelId "$DESKTOP\${PRODUCTNAME}.lnk"
FunctionEnd
