/* security/local-policy.mjs —— 本机接口的**声明式授权表**（默认拒绝）。
 *
 * 起因（姊妹文档 `2026-10-31-本机接口授权-设计.md` v5）：`/api/local/*` 原来只有一道
 * 「来源必须是回环」的一刀切（`E1094`）。它既不分身份、也不分读/写/危险动作，于是：
 *   · 本机管理员在 `192.168.x.x:18787` 上被挡（正常需求做不了）；
 *   · `panel` 令牌这种不该碰本机管理的身份，只是"恰好"被同一道闸挡住了；
 *   · 每加一个本机接口就要在 handler 里再写一遍判断 —— 这就是打补丁。
 *
 * 现在把口径写成一张表：**角色管"是什么身份"，`X-Bandi-Local` 管"能不能碰这台机器"**，
 * 两条同时满足才放行；`loopback` 来源不看角色也不要秘密（单机形态零摩擦，一个字节没变）。
 *
 * 纯逻辑：不 import store、不写 SQL、不碰 DOM —— 所以可以被 smoke 用例直接穷举。
 */

/**
 * `secret` 三档（与 IAM §8.3 一致，和来源正交）：
 *   · `'never'`   —— 只读接口，任何来源都不要秘密；
 *   · `'network'` —— **只有从网络来**才要（本机终端不要）；
 *   · `'always'`  —— 任何来源都要（本项目的服务器形态用不到，留给极端部署）。
 *
 * ⚠️ 这张表只收 `/api/local/` 前缀下的接口；前缀外的例外接口必须逐条登记
 * （曾经的 `/api/restart` 就登记在这儿，2026-11-03 连接口一起删了）。
 */
export const LOCAL_POLICY = [
  // 只读状态：网络来源也放行、不要秘密 —— 反代后面的设置页要显示本机状态，
  // 要秘密就等于永远显示不出来（IAM §10.1.2 也因此只 deny 破坏性路径）。
  { method: 'GET', path: '/api/local/status', principals: ['user'], secret: 'never' },
  // 外部件现状（2026-11-04）：插件页「软件」商店条目要画"装没装、网关/面板通不通" —— 只读
  { method: 'GET', path: '/api/local/externals', principals: ['user'], secret: 'never' },
  // 最新版本（2026-12-01）：只用于卡片上的「更新」按钮；只读、不碰本机文件
  { method: 'GET', path: '/api/local/externals/updates', principals: ['user'], secret: 'never' },
  // 国内镜像开关（2026-12-01）：只写一条下载偏好
  { method: 'PUT', path: '/api/local/externals/mirror', principals: ['user'], secret: 'never' },
  /*
   * 可托管外部件的开关与起停（2026-11-29，词元驿站第一例）。
   *
   * ⚠️ 全 `never`，与下面 export/import 同一条理由（2026-11-29 实测踩到）：
   * `classifySource` 在监听 0.0.0.0 时把**桌面壳自己的 127.0.0.1 请求也判成 network**，
   * 于是 `network` 档在这几条上就是「单向门」—— 界面上点开关永远 E4097，功能等于没做。
   * 不能靠 remoteAddress 判回环：反代（同机 nginx）转来的请求也是 127.0.0.1，
   * 那正是当初改用"看监听地址"的原因。
   *
   * 放开的风险面（能拿到登录会话的人）：动的是"某个外部件随班底起不起来"，
   * 而同一批人本来就能改配置、删会话、导出快照 —— 不缺这一下。
   * 反代部署契约仍然 deny `/api/local/*`（IAM §10.1.2），那一道比秘密更硬。
   */
  { method: 'PUT', path: '/api/local/externals/enabled', principals: ['user'], secret: 'never' },
  { method: 'POST', path: '/api/local/externals/start', principals: ['user'], secret: 'never' },
  { method: 'POST', path: '/api/local/externals/stop', principals: ['user'], secret: 'never' },
  // 单点登录（2026-12-11）：只换一个管理会话 cookie 回来，密钥不出服务端 —— 与 start/stop 同一档
  { method: 'GET', path: '/api/local/externals/sso/open', principals: ['user'], secret: 'never' },
  // 进门链（2026-12-11）：系统浏览器没有班底会话票，先拿 /shell/enter 包好的链接再去 SSO 入口
  { method: 'POST', path: '/api/local/externals/sso/link', principals: ['user'], secret: 'never' },
  // 移除（2026-12-03）：删的是**程序目录**，数据目录留着 —— 与 start/stop 同一档
  { method: 'POST', path: '/api/local/externals/remove', principals: ['user'], secret: 'never' },
  // 导入本地包（2026-11-29）：body 是 zip 原始字节，id 走 query（见 routes/local.mjs 那条注释）
  { method: 'POST', path: '/api/local/externals/import', principals: ['user'], secret: 'never' },
  { method: 'GET', path: '/api/local/backups', principals: ['user'], secret: 'never' },

  /*
   * ⚠️ 导出/导入快照从 2026-11-01 起也是"网络来源不要秘密"档，
   * 用户拍板："不管从哪台机器访问，这个导入导出都要一直显示"。监听 0.0.0.0 时，
   * `classifySource` 判 ③ 把**桌面壳自己的 127.0.0.1 请求也判成 network** ——
   * 秘密闸在这里就是「单向门」：对外一开，浏览器里的导出/导入就永远 E4097。
   * 风险面（拿到登录会话的人）：
   *   · 导出只是在服务端落一份快照文件、返回路径 —— 数据**不经由这个接口离开机器**；
   *   · 导入有确认框 + 导入前自动备份兜底；能拿到管理会话的攻击者本来就能删会话、
   *     改配置，不缺这一下破坏面。
   * 反代部署契约仍然 deny /api/local/*（IAM §10.1.2），那一道比秘密更硬。
   */
  { method: 'POST', path: '/api/local/export', principals: ['user'], secret: 'never' },
  { method: 'POST', path: '/api/local/import', principals: ['user'], secret: 'never' },
  // 下面四条是历史「加入总机 / 手动加主机」接口的策略存根：handler 已随多机子系统删除
  // （2026-11-09），保留只为穷举 secret:'network' 档的安全闸（smoke-proxy-auth）。
  { method: 'POST', path: '/api/local/hosts/add', principals: ['user'], secret: 'network' },
  { method: 'POST', path: '/api/local/hosts/test', principals: ['user'], secret: 'network' },
  { method: 'POST', path: '/api/local/hosts/remove', principals: ['user'], secret: 'network' },
  { method: 'POST', path: '/api/local/probe', principals: ['user'], secret: 'network' },
];

/**
 * `req.bandiAuth` → 策略表里的身份名。
 * 认不出来的（revoked / 空）一律 `'anonymous'` —— 落进"不在 principals 里"，默认拒绝。
 *
 * 2026-11-20 起只有一种能动的身份：`user`（人）。本机钥匙在 guard 里已经合成成机主
 * 本人，所以这里不再有 `operator` / `admin` 两个名字 —— 那两个名字曾经指同一件事。
 */
export function principalKind(auth) {
  if (!auth) return 'anonymous';
  if (auth.kind === 'user') return 'user';
  return 'anonymous';
}

/** 精确匹配（目前这一组全是固定路径，没有 `:id`；真出现了就在这儿加 RegExp 行） */
function rowFor(method, pathname) {
  const m = String(method ?? '').toUpperCase();
  return LOCAL_POLICY.find((r) => r.method === m && r.path === pathname) ?? null;
}

const deny = (code, status, message, hint) => ({ allow: false, code, status, message, hint });

/**
 * 判定。返回 `{ allow: true }` 或 `{ allow: false, code, status, message, hint }`。
 *
 * 顺序（IAM §8.4）：**登记 → 身份 → 位置/秘密**。
 * 反过来判会把"没登记"说成"你身份不够"，排查时变成猜。
 *
 * @param {{method:string, pathname:string, source:'loopback'|'network',
 *          principal:{kind:string, admin?:boolean, scope?:Set}|null,
 *          hasSecret:boolean}} ctx
 */
export function authorizeLocal({ method, pathname, source, principal, hasSecret }) {
  const row = rowFor(method, pathname);
  if (!row) {
    return deny('E4090', 404, '本机接口未在策略表登记（默认拒绝）', '这是代码问题：新加本机接口要先在 security/local-policy.mjs 登记');
  }

  // 物理在本机：不看角色、也不要秘密（与改造前行为完全一致）
  if (source === 'loopback') return { allow: true };

  const kind = principalKind(principal);
  if (!row.principals.includes(kind)) {
    return deny(
      'E4091',
      403,
      '当前身份不能做本机管理动作（需要登录账号）',
      kind === 'anonymous'
        ? '先登录，或带上本机钥匙（数据目录 token 文件）。'
        : '本机管理动作只对登录账号开放。',
    );
  }

  const needSecret = row.secret === 'always' || (row.secret === 'network' && source === 'network');
  if (needSecret && !hasSecret) {
    return deny(
      'E4097',
      403,
      '这个动作需要 X-Bandi-Local（服务器形态请在本机终端用 CLI 执行）',
      '值在数据目录的 local_secret 文件里；`bandi data export` 会自动带上。',
    );
  }

  return { allow: true };
}

/** 表里登记过的路径（smoke 覆盖检查用：`routes/local.mjs` 的字面量必须都在这里面） */
export function registeredPaths() {
  return LOCAL_POLICY.map((r) => r.path);
}
