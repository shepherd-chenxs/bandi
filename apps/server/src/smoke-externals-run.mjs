/**
 * 可托管外部件的起停（2026-11-29，词元驿站第一例）。
 *
 * 为什么单开一个用例：这段逻辑全是"进程 —— 端口 —— 账本"三者对不齐就出错的地方，
 * 而且**错了不报错**：多拉一份没人知道、杀了用户自己开的那个更是无声的破坏。所以拿
 * 一个假运行体（一个只会监听端口的 mjs）把几条硬口径直接钉住：
 *
 *   ① **拨开就起**（开关 = 启用/禁用，Edge 扩展那种手感），账本同时落 `enabled:true`；
 *   ② 端口已在应答就**复用**，绝不起第二份（它自己有 service.lock，硬起只会刷 EEXIST）；
 *   ③ stop / 拨关**只杀班底起的那个**，用户自己开的一律不碰；
 *   ④ node 版本不够 / 起不来，给的是**能看懂的原因**，且开关仍算"已启用"（不是拨失败）；
 *   ⑤ 开关关着时 startEnabled 一个也不拉；
 *   ⑥ 运行时数据（账号池）与程序目录分开 —— 装/导入是整目录替换，混在一起会连账号一起换掉。
 *
 * 不启真服务、不碰真实数据目录（`BANDI_DATA` 指临时目录，跑完就删）、不占真实端口
 * （把表里的默认端口临时改成 18999 —— 真实的词元驿站可能正开着 18063）。
 *
 * 跑法：node apps/server/src/smoke-externals-run.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bandi-ext-'));
/* 必须在 import 之前设：config.mjs 的 dataDir 是**加载时**算的（同 smoke-data-dir 的教训） */
process.env.BANDI_DATA = tmp;
process.env.BANDI_EXTERNALS = path.join(tmp, 'externals.json');

const { EXTERNALS, portOpen } = await import('./externals.mjs');
const run = await import('./externals-run.mjs');

const PORT = 18999;
let failed = 0;
const check = (label, ok, detail = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${detail ? ' — ' + detail : ''}`);
  if (!ok) failed += 1;
};

/* 一个最小的"假运行体"：**端口由它自己决定、自己记账**（对齐真货 —— 它启动时把实际
   监听端口写回 settings.json），班底只读不指定。形状对齐真货的入口，只是不干活。
   **放在安装位置**（`<数据目录>/externals/tokenstation`）—— 2026-11-29 起没有"指定目录"
   这件事了：装到哪儿是推导出来的（`installedDir`），入口在就算装好。 */
const fakeDir = path.join(tmp, 'externals', 'tokenstation');
fs.mkdirSync(path.join(fakeDir, 'packages', 'standalone'), { recursive: true });
fs.writeFileSync(
  path.join(fakeDir, 'packages', 'standalone', 'cli.mjs'),
  [
    "import fs from 'node:fs';",
    "import path from 'node:path';",
    "import http from 'node:http';",
    "const i = process.argv.indexOf('--data-dir');",
    "const dir = process.argv[i + 1];",
    "fs.mkdirSync(dir, { recursive: true });",
    /* 留证据：班底到底给了哪些参数（要钉住"绝不出现 --port"这条） */
    "fs.writeFileSync(path.join(dir, 'argv.json'), JSON.stringify(process.argv.slice(2)));",
    "const file = path.join(dir, 'settings.json');",
    "const read = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; } };",
    "const port = Number(read().standalonePort) || Number(process.env.BANDI_SMOKE_PORT) || 18063;",
    /* 真货"冲突时自动选择可用端口"：这里同样往上找一个能听的号，然后记账 */
    "const listen = (p, tries = 0) => {",
    "  const server = http.createServer((q, s) => s.end('ok'));",
    "  server.once('error', (e) => {",
    "    if (e.code === 'EADDRINUSE' && tries < 20) return setTimeout(() => listen(p + 1, tries + 1), 30);",
    "    process.exit(1);",
    "  });",
    "  server.listen(p, '127.0.0.1', () => {",
    /* 真货也是这么记账的：settings.update({ standalonePort: listener.port }) */
    "    fs.writeFileSync(file, JSON.stringify({ ...read(), standalonePort: p }));",
    "  });",
    "};",
    "listen(port);",
    '',
  ].join('\n'),
);

/* 表里的默认端口临时改掉：**真实的词元驿站可能正开着 18063**，用它会互相干扰 */
const realDefaultPort = EXTERNALS.tokenstation.manage.defaultPort;
const realMin = EXTERNALS.tokenstation.manage.minNode;
EXTERNALS.tokenstation.manage.defaultPort = PORT;
process.env.BANDI_SMOKE_PORT = String(PORT);   // 假运行体的初始值，等价于"它自己的默认"

/** 一个"用户自己开的"服务，用来验证班底不会去杀别人的东西 */
let alien = null;
const startAlien = () =>
  new Promise((resolve) => {
    alien = http.createServer((q, s) => s.end('alien')).listen(PORT, '127.0.0.1', resolve);
  });
const stopAlien = () =>
  new Promise((resolve) => {
    if (!alien) return resolve();
    alien.close(() => {
      alien = null;
      resolve();
    });
  });

try {
  /* -------------------------------------------------- ① 拨开 = 起 + 落账本 */
  console.log('① 拨开就起');
  {
    const r = await run.setEnabled('tokenstation', true);
    const book = JSON.parse(fs.readFileSync(process.env.BANDI_EXTERNALS, 'utf8'));
    check('一次调用就起来了', r.enabled === true && r.running === true, `pid ${r.pid ?? '?'}`);
    check('账本也落了 true', book.tokenstation?.enabled === true);
    check('端口真的在应答', await portOpen(PORT, 400));
    /*
     * 核心口径（2026-12-01 用户："不要指定端口"）：班底**不许**替它决定端口。
     * 端口由它自己定、自己写回 settings，班底只读 —— 反过来会把用户自己配的
     * 端口盖掉，运行时就连不上了（那次事故）。
     */
    const argv = JSON.parse(fs.readFileSync(path.join(run.dataDirOf('tokenstation'), 'argv.json'), 'utf8'));
    check('启动参数里没有 --port', !argv.includes('--port'), argv.join(' '));
    check('但给了 --data-dir', argv.includes('--data-dir'), argv.join(' '));
    check('端口是从它自己的 settings 读出来的',
      (await run.states()).find((x) => x.id === 'tokenstation')?.gatewayPort === PORT);
    check('不认识的 id 不认', !!(await run.setEnabled('magpie', true)).error, 'magpie 没有 manage，不给开关');
    /*
     * 数据目录与程序目录**必须是两个**（2026-11-29 改）：安装/导入是整目录替换，
     * 账号池、通道要是躺在程序目录里，换一个版本的包就等于把它们一起抹了。
     * 钉死这条，防止谁"顺手"把 dataDirOf 改回 path.join(..., id)。
     */
    check('运行时数据与程序目录分开', run.dataDirOf('tokenstation') === path.join(tmp, 'externals', 'tokenstation-data'),
      run.dataDirOf('tokenstation'));
  }

  /* ---------------------------------------------------------------- ② 起 + 幂等 */
  console.log('\n② 再拨一次 → 复用，不拉第二份');
  {
    check('入口就在安装位置（没有账本目录、没有源码探测，纯看文件）',
      (await run.states()).find((x) => x.id === 'tokenstation')?.dir === fakeDir);
    const before = (await run.states()).find((x) => x.id === 'tokenstation');
    const again = await run.setEnabled('tokenstation', true);
    check('还是一次一份', again.running === true);
    const after = (await run.states()).find((x) => x.id === 'tokenstation');
    check('pid 没变（没重起）', before?.pid === after?.pid && !!after?.pid, `${before?.pid} → ${after?.pid}`);
  }

  /* ------------------------------------------------------ ③ 拨关 = 收掉自己的 */
  console.log('\n③ 拨关');
  {
    const r = await run.setEnabled('tokenstation', false);
    check('拨关就停', r.enabled === false && r.running === false);
    check('端口松开了', !(await portOpen(PORT, 300)));
  }

  /* ---------------------------------------------- ④ 别人起的：拨关也不动它 */
  console.log('\n④ 不是班底起的，拨关也不杀');
  {
    check('起一个"用户自己开的"（占住同一个端口）', await startAlien().then(() => true));
    const s1 = await run.setEnabled('tokenstation', true);
    check('端口已通 → 算在跑', s1.running === true);
    const st = (await run.states()).find((x) => x.id === 'tokenstation');
    check('但不认作班底起的（pid 为空）', st?.running === true && st?.pid === null);
    const s2 = await run.setEnabled('tokenstation', false);
    check('拨关不杀别人的进程', s2.enabled === false && s2.running === true && !!s2.error, s2.error ?? '');
    check('端口还在（证明没杀）', await portOpen(PORT, 300));
    await stopAlien();
  }

  /* ------------------------------------------------------------ ⑤ 起不来的原因 */
  console.log('\n⑤ 起不来时说人话（开关仍算已启用）');
  {
    EXTERNALS.tokenstation.manage.minNode = 99;
    const r = await run.setEnabled('tokenstation', true);
    check('node 版不够 → 直说要求', /要求 ≥99/.test(r.error ?? ''), r.error ?? '');
    check('起不来不等于没启用', r.enabled === true && r.running === false);
    EXTERNALS.tokenstation.manage.minNode = realMin;

    const st = (await run.states()).find((x) => x.id === 'tokenstation');
    check('失败原因留在 states 里（界面要显示）', !!st?.error);
    await run.setEnabled('tokenstation', false);
  }

  /* -------------------------------------------------------------- ⑥ 关着就不拉 */
  console.log('\n⑥ 关着时启动不拉');
  {
    check('先确认是关着的', (await run.states()).find((x) => x.id === 'tokenstation')?.enabled === false);
    const r = await run.startEnabled();
    check('startEnabled 一个都没动', r.length === 0, `拉了 ${r.length} 个`);
    check('端口仍是空的', !(await portOpen(PORT, 200)));
  }
  /* ------------------------------------------ ⑦ 它自己换端口，班底要跟得上 */
  /*
   * 这是"不指定端口"最大的风险点，也是当初钉端口的唯一理由：
   * 端口不是我们定的，班底还能不能知道它落在哪？
   * 能：端口记在**它自己的 settings** 里，班底每次现读（`gatewayPortOf` + `{ fresh: true }`）。
   * 这里模拟用户真会做的事 —— 在它自己的界面里把端口改了。
   */
  console.log('\n⑦ 它在自己的设置里换了端口，班底跟得上');
  {
    const file = path.join(run.dataDirOf('tokenstation'), 'settings.json');
    const s = JSON.parse(fs.readFileSync(file, 'utf8'));
    s.standalonePort = PORT + 1;
    fs.writeFileSync(file, JSON.stringify(s, null, 2));
    const r = await run.setEnabled('tokenstation', true);
    check('起在它设置里的那个端口', r.running === true && r.port === PORT + 1, `落在 ${r.port}`);
    const st = (await run.states()).find((x) => x.id === 'tokenstation');
    check('states 报的是实际端口，不是我们猜的', st?.gatewayPort === PORT + 1 && st?.running === true,
      `报 ${st?.gatewayPort}`);
    check('新端口真的在应答', await portOpen(PORT + 1, 400));
    await run.setEnabled('tokenstation', false);
    check('收掉后新端口也松开了', !(await portOpen(PORT + 1, 300)));
  }
  /* ------------------------------- ⑧ 清掉班底以前钉进去的端口（一次性迁移） */
  /*
   * 2026-11-30 → 12-01 那一版用 `--port 18900` 拉起，它把 18900 持久化进了 settings。
   * 光"不传 --port"回不到默认值 —— 它会优先用那个 savedPort。所以见到**恰好是我们
   * 钉过的那个数**就删掉；删完回落到它自己的默认端口。
   */
  console.log('\n⑧ 清掉班底以前钉进去的端口');
  {
    /* 不能用真实的 18900 做这个用例 —— 本机那份词元驿站**可能真就开着 18900**，
       start 会判定"端口已通 → 复用"，这个用例就测不到迁移了（第一次就是这么失败的）。 */
    const PINNED = PORT + 2;
    const realPinned = EXTERNALS.tokenstation.manage.legacyPinnedPort;
    EXTERNALS.tokenstation.manage.legacyPinnedPort = PINNED;
    const file = path.join(run.dataDirOf('tokenstation'), 'settings.json');
    const s = JSON.parse(fs.readFileSync(file, 'utf8'));
    s.standalonePort = PINNED;
    fs.writeFileSync(file, JSON.stringify(s, null, 2));
    const r = await run.setEnabled('tokenstation', true);
    check('回落到默认端口', r.running === true && r.port === PORT, `落在 ${r.port}`);
    const after = JSON.parse(fs.readFileSync(file, 'utf8'));
    check('settings 里那个数已经不在', after.standalonePort !== PINNED, `现在是 ${after.standalonePort}`);
    await run.setEnabled('tokenstation', false);
    EXTERNALS.tokenstation.manage.legacyPinnedPort = realPinned;
  }
} finally {
  /* 清场：先收进程，再删目录。留一个跑着的假进程会让下一次跑挂在这个端口上 */
  run.shutdownAll();
  await stopAlien().catch(() => {});
  EXTERNALS.tokenstation.manage.defaultPort = realDefaultPort;
  EXTERNALS.tokenstation.manage.minNode = realMin;
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch {
    /* 删不掉（Windows 上偶发占用）不算失败 */
  }
}

console.log(failed ? `\n✗ ${failed} 项没过` : '\n✓ 全部通过');
process.exitCode = failed ? 1 : 0;
