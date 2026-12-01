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
 * （把表里的 18900 临时改成 18999 —— 真实的词元驿站可能正开着）。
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

/* 一个最小的"假运行体"：认 --port，监听它，常驻。形状对齐真货的入口，只是不干活。
   **放在安装位置**（`<数据目录>/externals/tokenstation`）—— 2026-11-29 起没有"指定目录"
   这件事了：装到哪儿是推导出来的（`installedDir`），入口在就算装好。 */
const fakeDir = path.join(tmp, 'externals', 'tokenstation');
fs.mkdirSync(path.join(fakeDir, 'packages', 'standalone'), { recursive: true });
fs.writeFileSync(
  path.join(fakeDir, 'packages', 'standalone', 'cli.mjs'),
  [
    "import http from 'node:http';",
    "const i = process.argv.indexOf('--port');",
    'const port = Number(process.argv[i + 1] || 0);',
    "http.createServer((q, s) => s.end('ok')).listen(port, '127.0.0.1');",
    '',
  ].join('\n'),
);

/* 表里的端口临时改掉：**真实的词元驿站可能正开着 18900**，用它会互相干扰 */
const realPort = EXTERNALS.tokenstation.gatewayPort;
const realMin = EXTERNALS.tokenstation.manage.minNode;
EXTERNALS.tokenstation.gatewayPort = PORT;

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
} finally {
  /* 清场：先收进程，再删目录。留一个跑着的假进程会让下一次跑挂在这个端口上 */
  run.shutdownAll();
  await stopAlien().catch(() => {});
  EXTERNALS.tokenstation.gatewayPort = realPort;
  EXTERNALS.tokenstation.manage.minNode = realMin;
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch {
    /* 删不掉（Windows 上偶发占用）不算失败 */
  }
}

console.log(failed ? `\n✗ ${failed} 项没过` : '\n✓ 全部通过');
process.exitCode = failed ? 1 : 0;
