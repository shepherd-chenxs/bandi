/**
 * 访问闸的验收（2026-11-07 中枢登录一刀后重写）。
 *
 * 闸现在分**两层**，别混：
 *   · **机器层**（①-⑤、⑦-⑨）：令牌闸开不开只看**监听地址** ——
 *     只监听回环 → API 免鉴权（桌面版/单机；"单机不需要 token"是硬约束）；
 *     监听非回环 → **所有请求**都要令牌（服务器）；
 *     令牌两种带法都认：`X-Bandi-Token` 头（脚本/CLI）、`?token=`（首次进门当场换 bandi_sid 会话票）；
 *     bandi_token Cookie 已下线（2026-11-20 operator 下线：钥匙不进浏览器）；
 *     没带/带错：API 给 401 JSON（带 `platform: 'bandi'`），浏览器给登录页；
 *     **`isUp()` 必须把 401 认成"是班底、只是要令牌"** —— 否则启动器会把它当成"没起来"而再起一个；
 *     令牌落盘、重启不变。
 *   · **人层**（③⑥）：面板 HTML 只给**登录会话**（bandi_sid）。本地账号体系已整体退场
 *     （BANDI_HUB=off 这个选项没了），唯一的登录是中枢账号密码框（POST /hub/login）——
 *     测试把 BANDI_HUB 指到假中枢（hub-stub.mjs），不然就会去连真的 hub.yuancang.space。
 *     面板只给会话：凭令牌（头 / 未换票的 `?token=`）抓面板 HTML 仍只得到登录页，令牌管 API。
 *
 * 隔离：临时数据目录 + 临时端口 + 假中枢。
 * 跑法：node apps/server/src/smoke-auth.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { repoRoot } from './config.mjs';
import { isUp, stopRunning, sleep } from './lifecycle.mjs';
// 假中枢 + 登录帮手：造人层会话只有一条真路 —— 起个假中枢，让本机把登录表单转给它
import { startHubStub, hubLogin } from './hub-stub.mjs';

const P_LOOP = Number(process.env.SMOKE_PORT ?? 8850);
const P_OPEN = P_LOOP + 1;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bandi-auth-'));
const SERVER = path.join(repoRoot, 'apps', 'server', 'src', 'server.mjs');
const TOKEN_FILE = path.join(tmp, 'token');

let failed = 0;
const check = (label, ok, detail = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${detail ? ' — ' + detail : ''}`);
  if (!ok) failed += 1;
};

const started = [];
function start(port, extra = {}) {
  /*
   * ⚠️ **剥掉继承来的 BANDI_HOST**（2026-11-03）：run-smokes 给所有子进程钉
   * `BANDI_HOST=127.0.0.1` 当免鉴权底座，而 ⑧ 测的恰恰是"**不给** BANDI_HOST
   * = 缺省 0.0.0.0 + 自动要令牌" —— 不剥的话 ⑩ 拿到的是继承来的回环，永远测不到缺省。
   * 各形态要什么监听地址，用例自己在 extra 里显式给。
   *
   * ⚠️ BANDI_HUB **必须**显式指到假中枢（2026-11-07）：本地登录没了，中枢地址永远有值
   * （内置默认），不指就会去连真的 hub.yuancang.space —— 那不是测试该干的事。
   */
  const { BANDI_HOST: _inheritedHost, ...baseEnv } = process.env;
  const c = spawn(process.execPath, [SERVER], {
    cwd: repoRoot,
    env: { ...baseEnv, BANDI_PORT: String(port), BANDI_DATA: tmp, BANDI_DB: path.join(tmp, 'bandi.db'), BANDI_HUB: HUB.url, ...extra },
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  started.push(c);
  let log = '';
  c.stdout.on('data', (d) => (log += d));
  c.stderr.on('data', (d) => (log += d));
  return { child: c, log: () => log };
}

async function waitUp(base, ms = 15000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try {
      const r = await fetch(base + '/api/state', { signal: AbortSignal.timeout(800) });
      if (r.status === 200 || r.status === 401) return true; // 401 也算起来了（要令牌那种）
    } catch { /* 还没起 */ }
    await sleep(200);
  }
  return false;
}

const cleanup = async () => {
  for (const c of started) { try { c.kill(); } catch { /* 已退 */ } }
  await sleep(400);
  for (const p of [P_LOOP, P_OPEN]) { try { stopRunning(p); } catch { /* 没在跑 */ } }
};

const get = async (base, p, headers = {}) => {
  const r = await fetch(base + p, { headers, redirect: 'manual' });
  const text = await r.text();
  return { status: r.status, headers: r.headers, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })() };
};

/** POST/DELETE 也顺手包一个（写接口的用例要用） */
const send = async (base, p, { method = 'POST', body = {}, headers = {} } = {}) => {
  const r = await fetch(base + p, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: method === 'DELETE' ? undefined : JSON.stringify(body),
    redirect: 'manual',
  });
  const text = await r.text();
  return { status: r.status, headers: r.headers, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })() };
};

/* 假中枢：一个中枢账号（⑥ 的人层会话从它来） */
const HUB = await startHubStub({ deviceId: 'dev_self', accounts: { 甲: { password: '甲-pass-123' } } });

try {
  /* ---------------------------------------------- ① 回环：免鉴权 */
  console.log('① 只监听回环 → API 免鉴权（桌面版/单机那条路）');
  const a = start(P_LOOP, { BANDI_HOST: '127.0.0.1' });
  const baseA = `http://127.0.0.1:${P_LOOP}`;
  if (!(await waitUp(baseA))) throw new Error('回环那台没起来：' + a.log().slice(-400));
  check('不带令牌也能读状态', (await get(baseA, '/api/state')).status === 200);
  /* 壳的 windowUrl 靠它决定要不要自动进门（2026-11-10 晚）：回环形态不需要 */
  const pingLoop = await get(baseA, '/api/ping');
  check('/api/ping 回 authRequired=false（回环免鉴权形态）',
    pingLoop.status === 200 && pingLoop.json?.authRequired === false,
    `${pingLoop.status} ${JSON.stringify(pingLoop.json)}`);
  check('日志说清了"免鉴权"', /免鉴权/.test(a.log()), (a.log().match(/只监听回环.*/) ?? ['(没有)'])[0]);
  check('回环模式下不生成令牌文件', !fs.existsSync(TOKEN_FILE), TOKEN_FILE);
  check('isUp 认它是"起来了"', await isUp(P_LOOP));
  await cleanup();

  /* ---------------------------------------------- ② 非回环：全要令牌 */
  console.log('\n② 监听非回环 → 所有请求都要令牌');
  const b = start(P_OPEN, { BANDI_HOST: '0.0.0.0' });
  const baseB = `http://127.0.0.1:${P_OPEN}`;
  if (!(await waitUp(baseB))) throw new Error('非回环那台没起来：' + b.log().slice(-400));
  const token = fs.readFileSync(TOKEN_FILE, 'utf8').trim();
  check('令牌落盘了', token.length > 20, `${token.slice(0, 6)}…（${token.length} 字符）`);
  /* 同一个探活口在对外监听形态下要说"要进门"（壳据此走 /shell/enter） */
  const pingOpen = await get(baseB, '/api/ping');
  check('/api/ping 回 authRequired=true（对外监听）',
    pingOpen.status === 200 && pingOpen.json?.authRequired === true,
    `${pingOpen.status} ${JSON.stringify(pingOpen.json)}`);
  /*
   * ⚠️ 这一条**反过来**了（2026-10-16）：原来是"日志里打了令牌，与文件一致" ——
   * 理由当时是"自托管单操作员，打出来才找得到"。但日志的真实命运是被贴进聊天、被备份、被同步 ✗，
   * 而那枚令牌是**总机的 master 凭据**（所有节点、所有操作员共用同一枚）—— 贴一次日志 = 交出整套控制权。
   * 现在要钉住的是「**日志里没有令牌**」，同时它得说清令牌在哪儿（不然新用户找不着）。
   */
  const logText = b.log();
  check(
    '启动日志**不打**令牌（日志会被贴出去/被备份）',
    !logText.includes(token) && logText.includes('token 文件'),
    (logText.match(/访问令牌：.+/) ?? ['(没打这一行)'])[0].slice(0, 64),
  );

  console.log('\n③ 不带令牌：API 给 401、浏览器给中枢登录页');
  const noTok = await get(baseB, '/api/state');
  check('API 返回 401', noTok.status === 401, String(noTok.status));
  check('正文带 platform=bandi（给启动器认的）', noTok.json?.platform === 'bandi', JSON.stringify(noTok.json));
  check('错误码是 E4010', noTok.json?.code === 'E4010', String(noTok.json?.code));
  /*
   * 2026-11-07 改口径：本地账号体系退场，登录页只剩**一张** —— 中枢账号密码框。
   * 「登录即注册」：没有单独的注册按钮，页脚写明「提交即自动创建」（routes/hub.mjs
   * 的 mode 注释同口径），没有"零账号给建号页"的分支了。这里钉的是「给的是中枢登录页、且不泄面板」。
   *
   * 2026-11-29 登录页改版（auth.mjs 的 pageHtml）：卡片去掉、脚注措辞从「提交**就**自动创建」
   * 收到「提交**即**自动创建」。断言跟着口径走 —— 钉的仍是「这一句在页上」，不是某个措辞永久不变。
   */
  const page = await get(baseB, '/');
  check('浏览器要页面 → 200 中枢登录页（零账号也是它）', page.status === 200 && page.text.includes('action="/hub/login"'), `${page.status}`);
  check('登录页有手机号+密码输入框，注册没有独立按钮（登录即注册）',
    page.text.includes('name="username"') && page.text.includes('type="password"')
    && page.text.includes('提交即自动创建') && !page.text.includes('value="register"'));
  check('不是面板（/app.mjs 不出现在登录页）', !page.text.includes('/app.mjs'));
  /*
   * **壳不该看到登录页**（2026-11-08）：原生壳在 UA 末尾带 `BandiShell/<版本>`，
   * 它出现在这里说明**本机会话过期了**（12 小时绝对 / 30 分钟空闲），而不是"有人要登录"。
   * 壳握着 30 天的中枢会话，随时能重签一张票，所以服务端改道 /hub/expired 由壳静默重进。
   *
   * 钉三件事：① 带壳标记 → 302（不是 200 登录页）；② 落点能让壳认出来；
   * ③ 兜底页本身能开（壳没接住时不至于 401/白屏）。浏览器那条路在上面已经钉住了。
   */
  const shellUa = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/120 BandiShell/1.5.21';
  const shellPage = await get(baseB, '/', { 'user-agent': shellUa, accept: 'text/html' });
  check('壳要页面 → 302（不发登录页）', shellPage.status === 302, String(shellPage.status));
  check('改道到哪里：/hub/expired', (shellPage.headers.get('location') ?? '') === '/hub/expired', String(shellPage.headers.get('location')));
  const expiredPage = await get(baseB, '/hub/expired', { 'user-agent': shellUa, accept: 'text/html' });
  check('兜底页能开、不要求登录（200 + 正在重新连接）',
    expiredPage.status === 200 && expiredPage.text.includes('正在重新连接'),
    `${expiredPage.status}`);
  check('兜底页里没有登录表单（别在这儿把人拦下来）', !expiredPage.text.includes('action="/hub/login"'));
  /*
   * ⚠️ 静态资源**不能**吃到登录页 HTML（2026-11-02 三十三改）：/app.mjs 这类非页面请求
   * 没有 Accept: text/html，落到 401 JSON —— 回成 HTML 的话浏览器按 module 执行必然报
   * 语法错误，看起来像"文件没部署上"，比 401 难查得多。
   */
  const staticNoTok = await get(baseB, '/app.mjs');
  check('静态文件没凭据 → 401 JSON E4010（不是登录页 HTML）',
    staticNoTok.status === 401 && staticNoTok.json?.code === 'E4010' && /application\/json/.test(staticNoTok.headers.get('content-type') ?? ''),
    `${staticNoTok.status} ${staticNoTok.headers.get('content-type')}`);

  console.log('\n④ 令牌三种带法：头认 / ?token=（空库只摘不种）/ bandi_token Cookie 已不认');
  check('头 X-Bandi-Token → 200', (await get(baseB, '/api/state', { 'X-Bandi-Token': token })).status === 200);
  /*
   * 2026-11-20 operator 下线：?token= 不再换 bandi_token Cookie，而是换 bandi_sid 会话票
   * （见 guard 的 token → session 分支）。但**此刻库里还没有任何账号**（甲要到 ⑥ 才登录），
   * localKeyWho 找不到机主 → 只摘掉 token 重定向到登录页，不种任何 Cookie。
   * 等 ⑥ 有了机主，同一招就会种出 bandi_sid（⑥b 钉这个翻转）。
   */
  const q = await get(baseB, `/?token=${encodeURIComponent(token)}`);
  const qSetCookie = String(q.headers.get('set-cookie') ?? '');
  check('?token=（空库）→ 302 摘 token，不种 cookie（没机主，换不出会话）',
    q.status === 302 && !qSetCookie.includes('bandi_sid=') && !qSetCookie.includes('bandi_token='),
    `${q.status} set-cookie=${qSetCookie || '(空)'}`);
  check('重定向把令牌从地址里摘掉了', (q.headers.get('location') ?? '').includes('token') === false, String(q.headers.get('location')));
  /*
   * 钥匙不进浏览器（2026-11-20）：bandi_token Cookie 整条路删了，tokenOf 只认
   * X-Bandi-Token 头 / ?token=，不再读 Cookie —— 带它读 API 一律 401。
   */
  const legacyCookie = await get(baseB, '/api/state', { Cookie: `bandi_token=${token}` });
  check('bandi_token Cookie 已不认 → 401（钥匙不进浏览器）', legacyCookie.status === 401, `${legacyCookie.status}`);
  check('令牌错的 → 401', (await get(baseB, '/api/state', { 'X-Bandi-Token': 'wrong-token' })).status === 401);
  /*
   * bn_ 前缀曾是每节点令牌（2026-11-09 随多机子系统整体删除）：拿一枚 bn_ 假令牌来打，
   * 应与任何错令牌同等待遇 —— 401 E4010（回归钉住：识别逻辑删了，别把前缀当身份）。
   */
  const bnTok = await get(baseB, '/api/state', { 'X-Bandi-Token': 'bn_regression-dead-prefix' });
  check('bn_ 假令牌 → 401 E4010（节点令牌已删，与错令牌同罪）',
    bnTok.status === 401 && bnTok.json?.code === 'E4010', `${bnTok.status} ${bnTok.json?.code ?? ''}`);
  /*
   * 面板 HTML 只给登录会话（2026-11-20 口径依旧）：令牌虽然合成机主、能管 API，
   * 但抓首页需要 bandi_sid 会话票 —— 错令牌 / 只带 bandi_token Cookie（已不认）都
   * 拿不到会话，一律落到中枢登录页。
   */
  const badPage = await get(baseB, '/?token=wrong');
  check('错令牌 → 还是登录页，不是面板',
    badPage.status === 200 && badPage.text.includes('action="/hub/login"') && !badPage.text.includes('/app.mjs'));
  const tokPage = await get(baseB, '/', { Cookie: `bandi_token=${token}` });
  check('只带 bandi_token Cookie 抓首页 → 登录页（Cookie 钥匙已不认，没会话就是登录页）',
    tokPage.status === 200 && tokPage.text.includes('action="/hub/login"') && !tokPage.text.includes('/app.mjs'));

  console.log('\n⑤ isUp 必须把 401 认成"是班底、只是要令牌"');
  check('isUp(非回环控制面) === true', (await isUp(P_OPEN)) === true);
  check('这也是启动器不会误判的前提（否则会再起一个）', await isUp(P_OPEN));

  /*
   * ⑥ **人走中枢**（2026-11-07）：/hub/login 是唯一的登录。
   *
   * 表单提交到本机 /hub/login → 主机转给假中枢认人 → 绑本地影子用户 → 发 bandi_sid。
   * 失败（中枢拒绝）原地回登录页；成功进面板。这一节也钉住"面板 vs 登录页"的分界线：
   * 同一台服务器，有没有会话就是两种页面。
   */
  console.log('\n⑥ 人走中枢：POST /hub/login 全链（假中枢）');
  const badLogin = await hubLogin(baseB, { username: '甲', password: 'not-the-password', origin: baseB });
  check('错密码 → 401 原地回登录页（中枢的拒绝，本机不遮）',
    badLogin.status === 401 && badLogin.html.includes('action="/hub/login"'), `HTTP ${badLogin.status}`);
  const okLogin = await hubLogin(baseB, { username: '甲', password: '甲-pass-123', origin: baseB });
  check('对的账号密码 → 302 回首页 + bandi_sid',
    okLogin.status === 302 && okLogin.location === '/' && !!okLogin.sid, `HTTP ${okLogin.status}`);
  const panel = await get(baseB, '/', { Cookie: `bandi_sid=${okLogin.sid}`, Accept: 'text/html' });
  check('带着中枢会话 → 面板本体（<title>班底</title>）',
    panel.status === 200 && panel.text.includes('<title>班底</title>') && panel.text.includes('/app.mjs'), String(panel.status));
  const meHub = await get(baseB, '/api/me', { Cookie: `bandi_sid=${okLogin.sid}` });
  check('/api/me → kind=user（本地影子账号随登录自动建好）',
    meHub.json?.kind === 'user' && meHub.json?.user?.name === '甲', JSON.stringify(meHub.json ?? {}));
  const anon = await get(baseB, '/');
  check('同一台服务器，没会话就还是登录页（面板只给登录的人）',
    anon.status === 200 && anon.text.includes('action="/hub/login"') && !anon.text.includes('/app.mjs'));

  /*
   * ⑥b 2026-11-20 operator 下线：有了机主（甲刚登录建号），?token= 现在能换出 bandi_sid
   * 会话票了 —— 这是「令牌三种带法」里唯一会种 Cookie 的那条，且种的是 bandi_sid（会话），
   * 不是 bandi_token（机器钥匙）。钥匙不进浏览器，但首屏那一下可以凭钥匙当场换成会话票进门。
   */
  console.log('\n⑥b ?token= 有用户后换 bandi_sid（钥匙不进浏览器，首屏可凭钥匙换会话票）');
  const q2 = await get(baseB, `/?token=${encodeURIComponent(token)}`);
  const q2SetCookie = String(q2.headers.get('set-cookie') ?? '');
  check('?token=（有用户）→ 302 种 bandi_sid（不再是 bandi_token）',
    q2.status === 302 && q2SetCookie.includes('bandi_sid=') && !q2SetCookie.includes('bandi_token='),
    `${q2.status} set-cookie=${q2SetCookie.slice(0, 90)}`);
  check('bandi_sid Cookie HttpOnly（JS 偷不走）', /HttpOnly/i.test(q2SetCookie), q2SetCookie.slice(0, 90));
  check('重定向摘掉 token', (q2.headers.get('location') ?? '').includes('token') === false, String(q2.headers.get('location')));
  const sidFromToken = (q2SetCookie.match(/bandi_sid=([^;]*)/) ?? [])[1];
  if (sidFromToken) {
    check('凭 ?token= 换来的 bandi_sid 能读 API → 200',
      (await get(baseB, '/api/state', { Cookie: `bandi_sid=${sidFromToken}` })).status === 200);
    const panelByTok = await get(baseB, '/', { Cookie: `bandi_sid=${sidFromToken}`, Accept: 'text/html' });
    check('凭换来的会话票抓首页 → 面板（这才是"我"）',
      panelByTok.status === 200 && panelByTok.text.includes('/app.mjs'), `${panelByTok.status}`);
  } else {
    failed += 1;
    console.log('  ✗ ?token= 没换到 bandi_sid（set-cookie=' + q2SetCookie.slice(0, 90) + '）');
  }

  console.log('\n⑦ 令牌重启不变（否则每次重启都得重新登录）');
  await cleanup();
  const c2 = start(P_OPEN, { BANDI_HOST: '0.0.0.0' });
  if (!(await waitUp(baseB))) throw new Error('第二次没起来：' + c2.log().slice(-400));
  check('还是原来那个令牌', fs.readFileSync(TOKEN_FILE, 'utf8').trim() === token);
  check('旧令牌仍然能读', (await get(baseB, '/api/state', { 'X-Bandi-Token': token })).status === 200);
  check('日志标了"不是本次新建"', !/本次新生成/.test(c2.log()), (c2.log().match(/来自 .*/) ?? ['(没有)'])[0]);

  /*
   * ⑧ **缺省对外监听**（2026-11-03：不给 BANDI_HOST 就是 0.0.0.0）。
   *
   * "对外服务"这一维整个删了：监听地址是启动配置（缺省 0.0.0.0，`BANDI_HOST` 可钉具体
   * 地址），界面上没有开关、没有「重启」。这一节钉住**缺省路径**：什么都不配，起来就
   * 在听局域网 —— 于是"只看监听地址"那条规则**自动把鉴权打开** ✓，不需要用户记得设令牌。
   */
  console.log('\n⑧ 缺省对外监听：不给 BANDI_HOST = 0.0.0.0 + 自动要令牌');
  const P_LAN = P_OPEN + 1;
  const c3 = start(P_LAN, {}); // **不**给 BANDI_HOST —— 缺省就该对外听
  const baseC = `http://127.0.0.1:${P_LAN}`;
  if (!(await waitUp(baseC))) throw new Error('缺省起不来：' + c3.log().slice(-300));
  const lanNoTok = await get(baseC, '/api/state');
  check('不给 BANDI_HOST 也对外听 → 自动要令牌（401）', lanNoTok.status === 401, String(lanNoTok.status));
  check('带上令牌照旧能读', (await get(baseC, '/api/state', { 'X-Bandi-Token': token })).status === 200);
  const lanInfo = await get(baseC, '/api/lan', { 'X-Bandi-Token': token });
  check('它自己也知道现在听着局域网（boundLan）', lanInfo.json?.boundLan === true, JSON.stringify(lanInfo.json));
  check('报的监听地址是实际那个（0.0.0.0）', lanInfo.json?.host === '0.0.0.0', String(lanInfo.json?.host));
  check('并且给出了"让别的机器连这个地址"', (lanInfo.json?.urls ?? []).some((u) => /^http:\/\/\d+\.\d+\.\d+\.\d+:/.test(u)), JSON.stringify(lanInfo.json?.urls ?? []));
  check('/api/lan 响应不再有 restartNeeded（中间态的字段一起陪葬）', lanInfo.json != null && !('restartNeeded' in lanInfo.json), Object.keys(lanInfo.json ?? {}).join(','));
  /*
   * "对外"的不变量不能只在回环上验（2026-11-03 补）：鉴权开是因为**监听对外**，
   * 那就该真的从局域网地址走一遍 —— 匿名被挡、带令牌能通、配对页照开。
   * （urls 取本机真实网卡地址，本机连自己的局域网地址不需要任何外部条件。）
   */
  const lanUrl = (lanInfo.json?.urls ?? []).find((u) => u.startsWith('http://'));
  const lanAnon = await get(lanUrl, '/api/state');
  check('从局域网地址进来同样要令牌（鉴权跟来源无关，只跟"对外"有关）', lanAnon.status === 401, String(lanAnon.status));
  check('局域网地址带令牌照常能读', (await get(lanUrl, '/api/state', { 'X-Bandi-Token': token })).status === 200);
  /*
   * 匿名抓首页 = 中枢账号登录页（2026-11-07：配对页随设备令牌体系退场，手机浏览器与
   * 桌面走同一张登录页）。顺带钉住「所有 HTML 响应之前必须补种 CSRF Cookie」——
   * 那是 E4099 的病根，与页面本身叫什么无关。
   */
  const loginPage = await get(lanUrl, '/');
  check('匿名开首页 → 200 HTML 登录页', loginPage.status === 200 && /text\/html/.test(loginPage.headers.get('content-type') ?? ''), String(loginPage.status));
  check('登录页响应带着补种的 CSRF Cookie（E4099 的病根钉住）', /bandi_csrf=/.test(loginPage.headers.get('set-cookie') ?? ''), loginPage.headers.get('set-cookie') ?? '(无)');
  check('匿名 POST 写接口也被挡（对外形态下写比读更不能裸）', (await send(lanUrl, '/api/projects', { headers: {} })).status === 401, '401 才对');
  /*
   * 老客户端（旧界面 / 旧脚本）可能还在发 `allowLan`。已删的键必须**写不回配置**
   * （patch 不认它 → netmode.json 不长出这个键），接口本身照回 200 —— 状态不漂移，
   * 老调用方也不炸。
   */
  const lanLegacy = await send(baseC, '/api/lan', { method: 'POST', headers: { 'X-Bandi-Token': token, 'X-Bandi': '1' }, body: { allowLan: false } });
  /*
   * netmode.json 没人写过就不该存在 —— 存在了也要没有已删的键（patch 不认它们）。
   */
  const nmRaw = fs.existsSync(path.join(tmp, 'netmode.json'))
    ? JSON.parse(fs.readFileSync(path.join(tmp, 'netmode.json'), 'utf8'))
    : null;
  check(
    '老客户端发 allowLan → 200 且键被忽略（不写回 netmode.json）',
    lanLegacy.status === 200 && nmRaw === null || (nmRaw != null && !('allowLan' in nmRaw)),
    nmRaw === null ? '(文件都没长出来)' : JSON.stringify(nmRaw),
  );
  check('netmode.json 也不长出 restartNeeded / acceptNodes 这种已删的键',
    nmRaw === null || (!('restartNeeded' in nmRaw) && !('acceptNodes' in nmRaw)), nmRaw === null ? '(无文件)' : JSON.stringify(nmRaw));

  /*
   * ⑨ 「重启生效」整个下线（2026-11-03）；总机/分机角色随多机子系统整体删除（2026-11-09）。
   *
   * `/api/restart` 连接口一起删了 —— 谁按老文档打它，得得到明确的"没有"（E4090）。
   * 曾经的 `acceptNodes` 角色位现在谁都不认：POST 过去照回 200，但响应里不许再有
   * role / acceptNodes / allowLan / restartNeeded 这种已删字段。
   */
  console.log('\n⑨ /api/restart 已删；已删的角色位/中间态字段不再出现');
  const rs = await send(baseC, '/api/restart', { headers: { 'X-Bandi-Token': token, 'X-Bandi': '1' } });
  check('POST /api/restart → E4090（接口已删，默认拒绝）', rs.json?.code === 'E4090', JSON.stringify(rs.json));
  check('GET /api/restart 也一样是 E4090（不是只拦 POST）', (await get(baseC, '/api/restart', { 'X-Bandi-Token': token })).json?.code === 'E4090');
  const legacyRole = await send(baseC, '/api/lan', { method: 'POST', headers: { 'X-Bandi-Token': token, 'X-Bandi': '1' }, body: { acceptNodes: false } });
  check('老客户端发 acceptNodes → 200 且响应里没有 role/acceptNodes/allowLan/restartNeeded',
    legacyRole.status === 200 && legacyRole.json != null
      && !('role' in legacyRole.json) && !('acceptNodes' in legacyRole.json)
      && !('allowLan' in legacyRole.json) && !('restartNeeded' in legacyRole.json),
    Object.keys(legacyRole.json ?? {}).join(','));
  check('操作员令牌照旧能用', (await get(baseC, '/api/state', { 'X-Bandi-Token': token })).status === 200);
  const lanFinal = await get(baseC, '/api/lan', { 'X-Bandi-Token': token });
  check('监听地址纹丝不动（监听归启动配置管）', lanFinal.json?.host === '0.0.0.0', String(lanFinal.json?.host));
} catch (err) {
  console.log('\n跑挂了：' + String(err?.message ?? err));
  failed += 1;
} finally {
  await cleanup();
  try { await HUB.close(); } catch { /* 已经关了 */ }
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* 删不掉就算了 */ }
}

console.log(failed ? `\n✗ ${failed} 项没过` : '\n✓ 全部通过');
process.exit(failed ? 1 : 0);
