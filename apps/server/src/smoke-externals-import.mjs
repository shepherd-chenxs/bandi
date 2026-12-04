/**
 * 外部件「导入本地包」（2026-11-29）。
 *
 * 用户手里可能有一个 zip（内网分发、断网、指定某个版本），走的是
 * `POST /api/local/externals/import` → `importZipBuffer` → `installFromZip`。
 *
 * 它与「下载安装」共用解压/校验/就位那一段（本用例正是拿这一点当事）：所以这里**不重复**
 * 钉"缺 requires 就拒"之类的装配口径，只钉**导入这条路独有的四件事**：
 *
 *   ① 字节进来能装成，且落在**固定安装位置**（不是他选文件的位置）；
 *   ①' **不给 id 也能认**（页头那颗按钮就是这么调的）—— 认的是"入口在不在包里"；
 *   ② 临时 zip 落完就删（不把用户上传的东西留成垃圾，也不留成"下次启动读到它"的隐患）；
 *   ③ 不是 zip / 空文件 / 认得是 zip 但里面没有入口 → 拒，并且话说得像人话；
 *   ④ 不可托管的外部件（magpie）不给这个口 —— 它的装法在它自己的安装程序里。
 *
 * 另外把**登记**也钉一遍：这条接口在两处策略表里都得有，漏一处就是上线即 404 E4090。
 *
 * 跑法：node apps/server/src/smoke-externals-import.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bandi-ext-imp-'));
/* 必须在 import 之前设：config.mjs 的 dataDir 是**加载时**算的（同 smoke-data-dir 的教训） */
process.env.BANDI_DATA = tmp;
process.env.BANDI_EXTERNALS = path.join(tmp, 'externals.json');

const { importZipBuffer } = await import('./externals-install.mjs');
const { authorizeLocal } = await import('./security/local-policy.mjs');
const { findRoute } = await import('./security/route-policy.mjs');

let failed = 0;
const check = (label, ok, detail = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${detail ? ' — ' + detail : ''}`);
  if (!ok) failed += 1;
};

/* ---------------------------------------------------------------- 造 zip */

/** 最小 zip（stored）。理由同 smoke-externals-install：不引依赖、不赌系统上有 zip 命令 */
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

const good = (mark = 'imported') => zipStored([
  { name: 'packages/standalone/cli.mjs', data: `// ${mark}` },
  { name: 'src/core/runtime.js', data: `// ${mark}` },
]);
const target = path.join(tmp, 'externals', 'tokenstation');
const importsDir = path.join(tmp, 'externals', '.imports');

try {
  /* ------------------------------------------------------ ① 字节进来能装成 */
  console.log('\n① 导入 → 解压 → 就位');
  const logs = [];
  const r1 = await importZipBuffer('tokenstation', good(), { fileName: 'token-station-standalone.zip', log: (s) => logs.push(s) });
  check('入口在', fs.existsSync(path.join(r1.dir, 'packages', 'standalone', 'cli.mjs')));
  check('requires 里那个文件也在', fs.existsSync(path.join(r1.dir, 'src', 'core', 'runtime.js')));
  check('装到固定位置（不是用户选文件的位置）', r1.dir === target, r1.dir);
  check('回执里写的是"导入 <文件名>"', String(r1.url).includes('token-station-standalone.zip'), r1.url);
  check('日志里有解压与文件数', logs.join('').includes('解压') && logs.join('').includes('个文件'));

  /* ------------------------------------------ ①' 不给 id 也能认出来 */
  console.log('\n①\' 不指定外部件时，从包里的入口认');
  const r2 = await importZipBuffer('auto', good(), { fileName: 'auto.zip' });
  check('认出了 tokenstation', r2.id === 'tokenstation', r2.id);
  check('回执里有中文名（页头 toast 要说得出装了谁）', r2.label === '词元驿站', r2.label);

  /* ---------------------------------------------- ② 临时 zip 不留垃圾 */
  console.log('\n② 上传的临时文件落完就删');
  const left = fs.existsSync(importsDir) ? fs.readdirSync(importsDir) : [];
  check('.imports 里没有残留', left.length === 0, left.join(' '));
  check('.staging 没留下', !fs.readdirSync(path.join(tmp, 'externals')).some((n) => n.startsWith('.staging')));

  /* ------------------------------------------- ③ 不是 zip / 空文件要说人话 */
  console.log('\n③ 包不对就当场拒');
  let err3 = '';
  try {
    await importZipBuffer('tokenstation', Buffer.from('这个不是 zip，可能是用户选错了 exe'));
  } catch (e) {
    err3 = String(e?.message ?? e);
  }
  check('拒了，并且说"这不是 zip 包"', err3.includes('不是 zip 包'), err3.split('\n')[0]);
  check('还提了一句别选 exe', err3.includes('exe'), err3);

  let err4 = '';
  try {
    await importZipBuffer('tokenstation', Buffer.alloc(0));
  } catch (e) {
    err4 = String(e?.message ?? e);
  }
  check('空文件也拒', err4.includes('空文件'), err4.split('\n')[0]);
  check('上一份还是好的（没被半路改坏）', fs.readFileSync(path.join(target, 'packages', 'standalone', 'cli.mjs'), 'utf8').includes('imported'));

  /* 认得是 zip、但里面没有班底认识的入口 —— 页头那颗按钮最可能踩到的就是这个
     （用户随手选了自己的文档 zip） */
  let err4b = '';
  try {
    await importZipBuffer('auto', zipStored([{ name: 'readme.txt', data: '不是它的包' }]));
  } catch (e) {
    err4b = String(e?.message ?? e);
  }
  check('认不出是哪个外部件就说清', err4b.includes('没有班底认识的外部件'), err4b.split('\n')[0]);

  /* --------------------------------------- ④ 不可托管的外部件不给这个口 */
  console.log('\n④ 只对可托管的那条开放');
  let err5 = '';
  try {
    await importZipBuffer('magpie', good());
  } catch (e) {
    err5 = String(e?.message ?? e);
  }
  check('magpie 被拒（它的装法在它自己的安装程序里）', err5.includes('不支持安装'), err5.split('\n')[0]);

  /* ------------------------------------------------------ ⑤ 再来一次是替换 */
  console.log('\n⑤ 再导一次是替换，不是叠加');
  const r6 = await importZipBuffer('tokenstation', good('imported-v2'), { fileName: 'v2.zip' });
  check('新内容进来了', fs.readFileSync(path.join(r6.dir, 'packages', 'standalone', 'cli.mjs'), 'utf8').includes('imported-v2'));
  check('没留下 .old- 目录', !fs.readdirSync(path.join(tmp, 'externals')).some((n) => n.includes('.old-')));

  /* ------------------------------------------------------------ ⑥ 登记 */
  console.log('\n⑥ 两处策略表都登记了（漏一处 = 上线即 404）');
  check('route-policy 里有 POST /api/local/externals/import',
    findRoute('/api/local/externals/import', 'POST')?.id === 'local.externals.import');
  const loop = (method, pathname) => authorizeLocal({
    method, pathname, source: 'loopback', principal: { kind: 'user' }, hasSecret: true,
  });
  check('local-policy 放行（本机）', loop('POST', '/api/local/externals/import').allow === true);
  /*
   * 网络来源也放行（2026-11-29 改口径）：服务监听 0.0.0.0 时，桌面壳自己的 127.0.0.1
   * 请求也被判成 network —— 要秘密就等于界面上的开关永远 E4097（导出/导入踩过的同一个坑）。
   * 与 export/import 同档，风险面写在那张表的注释里。
   */
  check('网络来源也放行（不设秘密闸，与 export/import 同档）', authorizeLocal({
    method: 'POST', pathname: '/api/local/externals/import', source: 'network',
    principal: { kind: 'user' }, hasSecret: false,
  }).allow === true);

  /* 移除是 2026-12-03 新加的（软件详情那颗按钮）—— 漏登记就是点下去回 E4090"没有这个接口"，
     第一次就踩到了：只写了 local-policy，route-policy 忘了加。 */
  console.log('\n⑦ 移除接口两处策略表都登记了（2026-12-03）');
  check('route-policy 里有 POST /api/local/externals/remove',
    findRoute('/api/local/externals/remove', 'POST')?.id === 'local.externals.remove');
  check('local-policy 放行（本机）', loop('POST', '/api/local/externals/remove').allow === true);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(`\n${failed ? `✗ ${failed} 条没过` : '✓ 全过'}\n`);
process.exit(failed ? 1 : 0);
