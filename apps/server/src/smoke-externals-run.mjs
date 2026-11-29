/**
 * 可托管外部件的起停（2026-11-29，词元驿站第一例）。
 *
 * 为什么单开一个用例：这段逻辑全是"进程 —— 端口 —— 账本"三者对不齐就出错的地方，
 * 而且**错了不报错**：多拉一份没人知道、杀了用户自己开的那个更是无声的破坏。所以拿
 * 一个假运行体（一个只会监听端口的 mjs）把几条硬口径直接钉住：
 *
 *   ① 开关只写账本（不顺手起停）；
 *   ② 端口已在应答就**复用**，绝不起第二份（它自己有 service.lock，硬起只会刷 EEXIST）；
 *   ③ stop **只杀班底起的那个**，用户自己开的一律不碰；
 *   ④ node 版本不够 / 起不来，给的是**能看懂的原因**，不是一句"失败"；
 *   ⑤ 开关关着时 startEnabled 一个也不拉。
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
process.env.BANDI_TOKENSTATION_DIR = '';

const { EXTERNALS, portOpen } = await import('./externals.mjs');
const run = await import('./externals-run.mjs');

const PORT = 18999;
let failed = 0;
const check = (label, ok, detail = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${detail ? ' — ' + detail : ''}`);
  if (!ok) failed += 1;
};

/* 一个最小的"假运行体"：认 --port，监听它，常驻。形状对齐真货的入口，只是不干活 */
const fakeDir = path.join(tmp, 'fake-ts');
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
  /* ------------------------------------------------------------ ① 开关只写账本 */
  console.log('① 开关');
  {
    const r = run.setEnabled('tokenstation', true);
    const book = JSON.parse(fs.readFileSync(process.env.BANDI_EXTERNALS, 'utf8'));
    check('setEnabled 落了账本', r.enabled === true && book.tokenstation?.enabled === true);
    check('写账本不会顺手把它拉起来', !(await portOpen(PORT, 200)), '端口仍未监听');
    check('不认识的 id 不认', !!run.setEnabled('magpie', true).error, 'magpie 没有 manage，不给开关');
  }

  /* ---------------------------------------------------------------- ② 起 + 幂等 */
  console.log('\n② 起一个（假运行体）');
  {
    check('先指到假目录', run.setDir('tokenstation', fakeDir).dir === fakeDir);
    const r = await run.start('tokenstation');
    check('起来了', r.running === true && !!r.pid, `pid ${r.pid}`);
    check('端口真的在应答', await portOpen(PORT, 400));

    const again = await run.start('tokenstation');
    check('再起一次 → 复用，不拉第二份', again.reused === true && again.pid === r.pid, `pid ${again.pid}`);
  }

  /* -------------------------------------------------------- ③ stop 只停自己起的 */
  console.log('\n③ 停');
  {
    const r = await run.stop('tokenstation');
    check('停掉了', r.running === false);
    check('端口松开了', !(await portOpen(PORT, 300)));

    check('起一个"用户自己开的"（占住同一个端口）', await startAlien().then(() => true));
    const s2 = await run.start('tokenstation');
    check('端口已通 → 复用，且不认作班底起的', s2.reused === true && s2.pid === null);
    const s3 = await run.stop('tokenstation');
    check('不杀别人的进程', s3.running === true && !!s3.error, s3.error ?? '');
    check('端口还在（证明没杀）', await portOpen(PORT, 300));
    await stopAlien();
  }

  /* ------------------------------------------------------------ ④ 起不来的原因 */
  console.log('\n④ 起不来时说人话');
  {
    EXTERNALS.tokenstation.manage.minNode = 99;
    const r = await run.start('tokenstation');
    check('node 版不够 → 直说要求', /要求 ≥99/.test(r.error ?? ''), r.error ?? '');
    EXTERNALS.tokenstation.manage.minNode = realMin;

    const st = (await run.states()).find((x) => x.id === 'tokenstation');
    check('失败原因留在 states 里（界面要显示）', !!st?.error);
  }

  /* -------------------------------------------------------------- ⑤ 关着就不拉 */
  console.log('\n⑤ 关着时启动不拉');
  {
    run.setEnabled('tokenstation', false);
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
