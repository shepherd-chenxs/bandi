/**
 * 外部件「绿色包」安装（2026-11-29，词元驿站第一例）。
 *
 * 为什么单开一个用例：这段是"下载 → 解压 → 校验 → 记账"的手工活，错了**不报错**，
 * 只是装出来的东西跑不了（或者悄悄装到别处去了）。拿一个本地 HTTP 服务 + 自造的 zip
 * 把几条硬口径钉住：
 *
 *   ① 装成了：入口在、落在固定的安装位置（`<数据目录>/externals/tokenstation`）；
 *   ② `declared()` 认得这个位置（它不在 PATH/常见安装位置里，只查那些会把已装的当成没装）；
 *   ③ 包里缺 `requires` 的东西 → **拒装**（它的 service 会 import 那些，缺了跑起来就报错）；
 *   ④ `../` 越界路径 → 拒，且一个字节都不写出去；
 *   ⑤ 直连不通时走镜像前缀（gh-proxy 那种形状）；
 *   ⑥ 重装 = 整份替换（旧目录不残留）。
 *
 * 不联网（全程 127.0.0.1）、不碰真实数据目录（`BANDI_DATA` 指临时目录，跑完就删）。
 *
 * 跑法：node apps/server/src/smoke-externals-install.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bandi-ext-inst-'));
/* 必须在 import 之前设：config.mjs 的 dataDir 是**加载时**算的（同 smoke-data-dir 的教训） */
process.env.BANDI_DATA = tmp;
process.env.BANDI_EXTERNALS = path.join(tmp, 'externals.json');

const { declared } = await import('./externals.mjs');
const { installDist } = await import('./externals-install.mjs');

let failed = 0;
const check = (label, ok, detail = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${detail ? ' — ' + detail : ''}`);
  if (!ok) failed += 1;
};

/* ---------------------------------------------------------------- 造 zip */

/**
 * 最小 zip（stored，不压缩）——测试不该引依赖，也不该赌系统上有 `zip` 命令。
 * 我的解压器不校验 CRC，所以这里 CRC 填 0 也无所谓。
 */
function zipStored(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data } of files) {
    const nameBuf = Buffer.from(name, 'utf8');
    const body = Buffer.from(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt32LE(body.length, 18);
    lh.writeUInt32LE(body.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    const local = Buffer.concat([lh, nameBuf, body]);
    locals.push(local);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt32LE(body.length, 20);
    ch.writeUInt32LE(body.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt32LE(offset, 42);
    centrals.push(Buffer.concat([ch, nameBuf]));

    offset += local.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

const good = (mark = 'v1') => zipStored([
  { name: 'packages/standalone/cli.mjs', data: `// ${mark}` },
  { name: 'src/core/runtime.js', data: `// ${mark}` },
  { name: 'package.json', data: '{"name":"fake"}' },
]);
const incomplete = zipStored([{ name: 'packages/standalone/cli.mjs', data: '// 只有入口' }]);
const evil = zipStored([
  { name: 'packages/standalone/cli.mjs', data: '// evil' },
  { name: '../../evil.txt', data: 'escaped' },
]);

/* -------------------------------------------------------------- 本地服务 */

let payload = { '/good.zip': good(), '/v2.zip': good('v2'), '/incomplete.zip': incomplete, '/evil.zip': evil };
let hits = [];
const server = http.createServer((q, s) => {
  hits.push(q.url);
  /*
   * 镜像前缀：真货是 `https://gh-proxy.com/<原 URL>` 那种形状，所以请求行里会出现
   * 第二个 `http://`。这里不去解析它，凡是走过 `/mirror/` 的一律当"镜像有货"。
   */
  const buf = q.url.includes('/mirror/') ? good('via-mirror') : payload[q.url];
  if (!buf) {
    s.writeHead(404);
    return s.end('no');
  }
  s.writeHead(200, { 'content-length': buf.length, 'content-type': 'application/zip' });
  return s.end(buf);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

/* 装这件事现在**不写账本**（开关才写）—— 所以这里读不到文件是正常的，返回空对象 */
const bookOf = () => {
  try {
    return JSON.parse(fs.readFileSync(process.env.BANDI_EXTERNALS, 'utf8'));
  } catch {
    return {};
  }
};
const target = path.join(tmp, 'externals', 'tokenstation');

try {
  /* ------------------------------------------------------ ① 装成了 */
  console.log('\n① 下载 → 解压 → 就位');
  const logs = [];
  const r1 = await installDist('tokenstation', { url: `${base}/good.zip`, requires: ['src/core/runtime.js'] }, {
    log: (s) => logs.push(s),
  });
  check('入口在', fs.existsSync(path.join(r1.dir, 'packages', 'standalone', 'cli.mjs')));
  check('requires 里那个文件也在', fs.existsSync(path.join(r1.dir, 'src', 'core', 'runtime.js')));
  check('装到了数据目录下（固定位置，不是候选位置）', r1.dir === target, r1.dir);
  check('账本只留开关，不再记目录（2026-11-29）', bookOf().tokenstation?.dir === undefined,
    JSON.stringify(bookOf().tokenstation ?? null));
  check('暂存的 zip / 目录都清干净了', !fs.readdirSync(path.join(tmp, 'externals')).some((n) => n.startsWith('.staging')));
  check('日志里说了下载和解压', logs.join('').includes('解压') && logs.join('').includes('个文件'));

  /* ------------------------------------------ ② declared 认得装的那份 */
  console.log('\n② 已装的要能认出来');
  const d = (await declared()).find((x) => x.id === 'tokenstation');
  check('installed 为真', d?.installed === true);
  check('where 指的是装的那份', d?.where === target, d?.where);

  /* ----------------------------------- ③ 缺 requires → 拒装，旧的不动 */
  console.log('\n③ 包里缺东西就不装');
  let err3 = '';
  try {
    await installDist('tokenstation', { url: `${base}/incomplete.zip`, requires: ['src/core/runtime.js'] });
  } catch (e) {
    err3 = String(e?.message ?? e);
  }
  check('拒了，并且说清缺什么', err3.includes('src/core/runtime.js'), err3.split('\n')[0]);
  check('上一份还是好的（没被半成品覆盖）', fs.readFileSync(path.join(target, 'packages', 'standalone', 'cli.mjs'), 'utf8').includes('v1'));

  /* --------------------------------------------- ④ 越界路径 → 拒 */
  console.log('\n④ 包里的 ../ 不认');
  let err4 = '';
  try {
    await installDist('tokenstation', { url: `${base}/evil.zip` });
  } catch (e) {
    err4 = String(e?.message ?? e);
  }
  check('拒了', err4.includes('不老实路径'), err4.split('\n')[0]);
  check('目标目录里没多出东西', !fs.existsSync(path.join(target, 'evil.txt')) && !fs.existsSync(path.join(tmp, 'evil.txt')));

  /* -------------------------------------------------- ⑤ 镜像回退 */
  console.log('\n⑤ 直连不通就走镜像');
  hits = [];
  const r5 = await installDist('tokenstation', {
    url: `${base}/missing.zip`,
    mirrors: [`${base}/mirror`],
    requires: ['src/core/runtime.js'],
  });
  check('装成了', fs.existsSync(path.join(r5.dir, 'packages', 'standalone', 'cli.mjs')));
  check('先直连、再走镜像', hits[0].endsWith('/missing.zip') && hits[1].includes('/mirror/'), hits.join(' → '));
  check('报出来源是镜像那条', r5.url.includes('/mirror/'), r5.url);

  /* ------------------------------------------ ⑥ 重装 = 整份替换 */
  console.log('\n⑥ 再装一次是替换，不是叠加');
  fs.writeFileSync(path.join(target, 'stale.txt'), '上一版的残留');
  const r6 = await installDist('tokenstation', { url: `${base}/v2.zip`, requires: ['src/core/runtime.js'] });
  check('新内容进来了', fs.readFileSync(path.join(r6.dir, 'packages', 'standalone', 'cli.mjs'), 'utf8').includes('v2'));
  check('旧版本的残留没了', !fs.existsSync(path.join(target, 'stale.txt')));
  check('没留下 .old- 目录', !fs.readdirSync(path.join(tmp, 'externals')).some((n) => n.includes('.old-')));

  /* ------------------------------------- ⑦ 本地文件也能装（发 Release 之前） */
  console.log('\n⑦ 本地包不走 HTTP');
  const localZip = path.join(tmp, 'local.zip');
  fs.writeFileSync(localZip, good('local'));
  const r7 = await installDist('tokenstation', { url: localZip, requires: ['src/core/runtime.js'] });
  check('装上了', fs.readFileSync(path.join(r7.dir, 'packages', 'standalone', 'cli.mjs'), 'utf8').includes('local'));
  check('报的是本地来源', r7.url.startsWith('本地 '), r7.url);
} finally {
  await new Promise((r) => server.close(r));
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(`\n${failed ? `✗ ${failed} 条没过` : '✓ 全过'}\n`);
process.exit(failed ? 1 : 0);
