/**
 * 系统管家「张三」的离线验收（2026-12-06 重写）。
 *
 * 2026-12-06 起张三不再有「内置员工」那一套：他是专家库里的一位（experts.mjs 的 zhangsan 包），
 * 出厂默认已添加、builtin=0、可解聘、身份/技能/部门随专家包锁定。ensure/sync/不可删/
 * 复活清理那套旧逻辑整条删掉，只剩 steward.mjs 的首轮「机器现状」简报。
 *
 * 分两段：
 *   ① 直接 import —— 目录契约、默认添加只一次（尊重解聘）、启动同步刷回出厂、
 *      老库 id 三段迁移（p-xier → p-cuilaosan → p-expert-zhangsan）、可解聘、auto 运行时、
 *      首轮注入那段「机器现状」；
 *   ② 真起一个控制面（临时数据目录）—— 接口层：出厂就在、身份锁 E2055、解聘 200，
 *      且**重启之后不会把人加回来**（解聘是用户的决定）。
 *
 * 跑法：node apps/server/src/smoke-steward.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..', '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bandi-zhangsan-'));
const tmp2 = fs.mkdtempSync(path.join(os.tmpdir(), 'bandi-zhangsan-http-'));

let failed = 0;
const check = (label, ok, detail = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${detail ? ' — ' + detail : ''}`);
  if (!ok) failed += 1;
};

/* ⚠️ 环境变量必须在 import 之前设好（store 一加载就开库） */
process.env.BANDI_DATA = tmp;
process.env.BANDI_DB = path.join(tmp, 'bandi.db');

const store = await import('./store.mjs');
const experts = await import('./experts.mjs');
const steward = await import('./steward.mjs');
const runtimes = await import('./runtimes.mjs');
const dispatch = await import('./dispatch.mjs');
const { rolePackBody } = await import('./roles/pack.mjs');

const ZH = 'p-expert-zhangsan';

/* ------------------------------------------------- ① 目录：张三就是一位标准专家 */
console.log('① 目录契约：张三在专家库里，跟其他十五位一套规矩');
check('专家目录 16 位', experts.EXPERTS.length === 16, String(experts.EXPERTS.length));
check('固定 id 跟 everyone 一样是 p-expert-<key>', experts.getExpert('zhangsan')?.id === ZH);
check('张三的 id 与 steward 转出常量一致', steward.STEWARD_ID === ZH, steward.STEWARD_ID);
check('身份锁认得出他（专家前缀判据）', experts.isExpertPersonaId(ZH) && experts.lockKindOf(ZH) === 'expert');
check('steward 岗位手册存在且非空', rolePackBody('steward').length > 0);
check('张三出厂指令 = 专家包里的那一份', steward.STEWARD_INSTRUCTIONS === experts.getExpert('zhangsan').instructions);

/* ------------------------------------------- ①a 默认添加：出厂只有贺韬（2026-12-07 改） */
console.log('\n①a 默认添加：装完默认只有贺韬；张三与其余专家一致，要手动添加');
experts.ensureDefaultExpert();
const ht0 = store.getPersona('p-expert-hetao');
check('首次 → 默认建出贺韬', ht0?.id === 'p-expert-hetao' && ht0?.name === '贺韬', JSON.stringify(ht0 && { id: ht0.id, name: ht0.name }));
check('张三不是出厂默认', !store.getPersona(ZH));

experts.hireExpert('zhangsan'); // 下面验证张三这位专家本体
const p0 = store.getPersona(ZH);
check('id / 名字 / 岗位对得上专家包', p0?.id === ZH && p0?.name === '克劳德' && p0?.role === '系统管家', JSON.stringify(p0 && { id: p0.id, name: p0.name, role: p0.role }));
check('runtime=claude（默认绑定 Claude Code）', p0?.runtime === 'claude', p0?.runtime);
check('工作目录 = 平台根（要读 skills/ 与日志）', p0?.cwd === repoRoot, p0?.cwd);
check('头像用专家包那一张 expert-zhangsan.png', p0?.avatar === 'expert-zhangsan.png', p0?.avatar);
check('职责指令不是空壳', String(p0?.instructions ?? '').length >= 60, String(p0?.instructions ?? '').length);

experts.ensureDefaultExpert();
check('再调一次 → 不重复建（贺韬 + 张三两人）', store.listPersonas().length === 2, String(store.listPersonas().length));

// 用户解聘张三：标记还在，启动同步不该把人加回来
store.deletePersona(ZH);
check('解聘后张三不在', !store.getPersona(ZH));
experts.ensureDefaultExpert();
check('解聘后再启动 → 不自动加回（尊重用户决定）', !store.getPersona(ZH));

/* ------------------------------------------ ①b 启动同步：改过的身份/部门拉回出厂 */
console.log('\n①b 启动同步：名字/职责/部门刷回专家包出厂值');
experts.hireExpert('zhangsan');
store.updatePersona(ZH, { name: '小秘', instructions: '我自己的设定', department: '别的部门', runtime: 'auto' });
const synced = experts.syncHiredExperts();
const back = store.getPersona(ZH);
check('名字刷回出厂', back.name === '克劳德', back.name);
check('运行时刷回出厂绑定 claude', back.runtime === 'claude', back.runtime);
check('指令刷回出厂', back.instructions === steward.STEWARD_INSTRUCTIONS);
check('部门刷回出厂（部门随专家包固定）', back.department === '技术部', String(back.department));
check('返回了动过的人的 id', Array.isArray(synced) && synced.includes(ZH), JSON.stringify(synced));
check('岗位手册之外的技能空包就是出厂态', store.listPersonaSkillLinks(ZH).length === 0, store.listPersonaSkillLinks(ZH).map((l) => l.name).join(','));
const synced2 = experts.syncHiredExperts();
check('再跑一遍 → 幂等（空数组）', Array.isArray(synced2) && synced2.length === 0, JSON.stringify(synced2));

/* --------------------------- ①c 老库迁移：p-xier → p-cuilaosan → p-expert-zhangsan */
console.log('\n①c 老库 id 迁移：十几张表的引用一次搬齐，旧版复活的喜儿并回现任');
{
  const { db } = await import('./store/db.mjs');
  // 清场，摆出「喜儿时代」的样子
  db.prepare('DELETE FROM persona_skills WHERE personaId = ?').run(ZH);
  db.prepare('DELETE FROM conversations WHERE id IN (?,?)').run('c-mig-test', 'c-res-test');
  db.prepare('UPDATE personas SET id = \'p-xier\', name = \'喜儿\', avatar = \'p-xier.png\' WHERE id = ?').run(ZH);
  db.prepare(`INSERT INTO conversations (id, title, personaId, createdAt, updatedAt)
              VALUES ('c-mig-test', '迁移测试会话', 'p-xier', '2026-10-23T00:00:00Z', '2026-10-23T00:00:00Z')`).run();
  db.prepare(`INSERT INTO persona_skills (personaId, skillName, addedAt)
              VALUES ('p-xier', 'bandi-secretary', '2026-10-23T00:00:00Z')`).run();
  // 群已并入项目：协调人记在 projects.coordinatorPersonaId 上（原 groups.assistantPersonaId）
  db.prepare(`INSERT INTO projects (id, name, root, extraRoots, coordinatorPersonaId, createdAt, updatedAt)
              VALUES ('pj-mig-test', '迁移测试团队', ?, '[]', 'p-xier', '2026-10-23T00:00:00Z', '2026-10-23T00:00:00Z')`).run(repoRoot);

  experts.migrateLegacySteward();
  const moved = store.getPersona(ZH);
  check('旧行整行搬到标准专家 id', !!moved, JSON.stringify(moved && { id: moved.id, name: moved.name }));
  check('avatar 跟着换到 expert-zhangsan.png', moved?.avatar === 'expert-zhangsan.png', moved?.avatar);
  check('两个旧 id 都不再有行', !store.getPersona('p-xier') && !store.getPersona('p-cuilaosan'));
  check('会话归属跟着走', db.prepare("SELECT personaId FROM conversations WHERE id = 'c-mig-test'").get()?.personaId === ZH);
  check('项目协调人指向跟着走', db.prepare("SELECT coordinatorPersonaId FROM projects WHERE id = 'pj-mig-test'").get()?.coordinatorPersonaId === ZH);
  check('技能挂载跟着走', db.prepare('SELECT COUNT(*) AS n FROM persona_skills WHERE personaId = ?').get(ZH)?.n >= 1);

  // 旧版快照把 p-xier 又 seed 出来 → 引用并回现任、复活行删掉
  store.createPersona({ id: 'p-xier', name: '喜儿', instructions: '旧 seed 的手笔', runtime: 'auto' });
  db.prepare(`INSERT INTO conversations (id, title, personaId, createdAt, updatedAt)
              VALUES ('c-res-test', '和 喜儿', 'p-xier', '2026-10-27T09:06:27Z', '2026-10-27T09:06:27Z')`).run();
  experts.migrateLegacySteward();
  check('复活行删掉了', !store.getPersona('p-xier'));
  check('现任张三没被误伤', !!store.getPersona(ZH));
  check('复活期间的会话并回张三', db.prepare("SELECT personaId FROM conversations WHERE id = 'c-res-test'").get()?.personaId === ZH);
  check('再跑一次 → 幂等', (() => { experts.migrateLegacySteward(); return !!store.getPersona(ZH) && !store.getPersona('p-xier'); })());

  // 身份/部门由同步刷回出厂（老库带过来的名字是「喜儿」）
  experts.syncHiredExperts();
  check('老库搬过来之后身份也回到出厂', store.getPersona(ZH).name === '克劳德', store.getPersona(ZH).name);
}

/* --------------------------------------------- ①d 可解聘：store 层不再拦专家 */
console.log('\n①d 可解聘：store 层对所有员工一视同仁');
check('删张三 → 不抛错', (() => {
  try { store.deletePersona(ZH); return true; } catch (e) { return `抛错: ${e?.message ?? e}`; }
})() === true);
check('人真的删掉了', !store.getPersona(ZH));

const plain = store.createPersona({ name: '临时工', runtime: 'codex' });
check('普通员工在库（不分内置/自建）', !!store.getPersona(plain.id));
check('普通员工照旧能删', (() => {
  try { store.deletePersona(plain.id); return !store.getPersona(plain.id); } catch { return false; }
})());

/* ------------------------------------------- ①e runtime=auto 能解析出真运行时 */
console.log('\n①e runtime=auto：按"谁现在能用"挑');
check('resolveForRun(auto) 不炸', (() => {
  try { runtimes.resolveForRun('auto'); return true; } catch { return false; }
})());
check('一个可用的都没有时 → null（不是随便糊一个）', (() => {
  const usable = runtimes.publicList().some((r) => r.enabled && !r.blocked && r.pathExists);
  const got = runtimes.resolveForRun('auto');
  return usable ? !!got : got === null;
})(), JSON.stringify(runtimes.resolveForRun('auto')?.id ?? null));

/* ------------------------------------------ ①f 首轮注入：那段「机器现状」 */
console.log('\n①f 首轮注入：机器现状只在首轮、只给张三');
const brief = steward.stewardBrief();
check('含服务地址', brief.includes('127.0.0.1') || brief.includes('http://'), brief.split('\n')[1] ?? '');
check('含数据目录（现取的，不是写死的）', brief.includes(process.env.BANDI_DATA));
check('含员工数', /现有数字员工\s*\d+\s*个/.test(brief));
check('提醒了 --noproxy（否则回环会被代理吃成 502）', brief.includes('--noproxy'));
check('提醒了别把这几行背给用户', brief.includes('不要在回复里背'));

const fakeThread = { personaInstructions: '你是系统管家。' };
const t1 = dispatch.buildDirectTask(fakeThread, '在吗', true, [], [], brief);
check('首轮 → 带上了机器现状', t1.includes('这台机器的现状'));
check('首轮 → 岗位指令也在', t1.includes('你是系统管家。'));
check('首轮 → 用户原话在最后（模型先看设定再看话）', t1.trimEnd().endsWith('在吗'));
const t2 = dispatch.buildDirectTask(fakeThread, '在吗', false, [], [], brief);
check('后续轮 → 只有原话（brief 不重复灌）', t2 === '在吗');
const t3 = dispatch.buildDirectTask(fakeThread, '在吗', true, [], [], '');
check('普通员工（无 brief）→ 不掺平台信息', !t3.includes('这台机器的现状'));

/* --------------------------------------------------------------- ② 接口层 */
const PORT = Number(process.env.SMOKE_PORT ?? 8894);
const BASE = `http://127.0.0.1:${PORT}`;

const startServer = () => {
  const child = spawn(process.execPath, [path.join(repoRoot, 'apps', 'server', 'src', 'server.mjs')], {
    cwd: repoRoot,
    env: { ...process.env, BANDI_HOST: '127.0.0.1', BANDI_PORT: String(PORT), BANDI_DATA: tmp2, BANDI_DB: path.join(tmp2, 'bandi.db') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (b) => { log += b.toString(); });
  child.stderr.on('data', (b) => { log += b.toString(); });
  return { child, log: () => log };
};

const req = async (p, opt = {}) => {
  const r = await fetch(BASE + p, { ...opt, headers: { 'Content-Type': 'application/json', ...(opt.headers ?? {}) } });
  const text = await r.text();
  let b = null;
  try { b = JSON.parse(text); } catch { /* 非 JSON */ }
  return { status: r.status, b };
};

const waitUp = async (srv) => {
  for (let i = 0; i < 40; i++) {
    try { if ((await fetch(BASE + '/api/state')).ok) return true; } catch { /* 还没起 */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
};

let srv = null;
try {
  srv = startServer();
  let up = await waitUp(srv);
  check('控制面起来了', up);
  if (!up) console.log(srv.log().split('\n').slice(-15).join('\n'));

  if (up) {
    console.log('\n② 接口层：出厂默认是贺韬、身份锁死、解聘 200，且重启不复活');
    const HT = 'p-expert-hetao';
    const HTA = experts.getExpert('hetao');
    const st = await req('/api/state');
    const bornHttp = (st.b?.personas ?? []).find((p) => p.id === HT);
    check('全新一套库里，默认员工一装好就在', !!bornHttp, JSON.stringify((st.b?.personas ?? []).map((p) => p.name)));
    check('出厂就是贺韬', bornHttp?.name === '贺韬', bornHttp?.name);
    check('人的总数就是 1（没多建几个）', (st.b?.personas ?? []).length === 1);

    /* 身份锁（E2055）：名字/岗位/指令/部门一律拒改 —— 改身份只能改专家包 */
    const ren = await req(`/api/personas/${HT}`, {
      method: 'PUT',
      body: JSON.stringify({ name: '老贺（改过）', instructions: '自定义' }),
    });
    check('改名/改指令 → 403 E2055', ren.status === 403 && ren.b?.code === 'E2055', `${ren.status} ${ren.b?.code ?? ''}`);
    const dep = await req(`/api/personas/${HT}`, {
      method: 'PUT',
      body: JSON.stringify({ name: '贺韬', instructions: HTA.instructions, department: '别的部门', runtime: 'auto' }),
    });
    check('改部门 → 403 E2055（部门随专家包固定）', dep.status === 403 && dep.b?.code === 'E2055', `${dep.status} ${dep.b?.code ?? ''}`);
    const ren2 = await req(`/api/personas/${HT}`, {
      method: 'PUT',
      body: JSON.stringify({ name: '贺韬', instructions: HTA.instructions, runtime: 'auto' }),
    });
    check('身份没变、只顺手带 runtime → 200（锁判的是"值真的变了"）', ren2.status === 200, `${ren2.status} ${ren2.b?.code ?? ''}`);
    check('存完还是 auto', ren2.b?.persona?.runtime === 'auto', ren2.b?.persona?.runtime);

    // 普通员工：照常能建能删
    const made = await req('/api/personas', { method: 'POST', body: JSON.stringify({ name: '临时员工' }) });
    check('普通员工能建', made.status === 201, JSON.stringify(made.b?.code));
    const delPlain = await req(`/api/personas/${encodeURIComponent(made.b?.persona?.id ?? '')}`, { method: 'DELETE' });
    check('普通员工能删', delPlain.status === 200, String(delPlain.status));
    check('删完只剩贺韬一个人', (await req('/api/state')).b.personas.map((p) => p.id).join(',') === HT);

    // 解聘贺韬（专家域同一条 fire 语义，走 DELETE 也畅通）
    const del = await req(`/api/personas/${HT}`, { method: 'DELETE' });
    check('解聘贺韬 → 200', del.status === 200, `${del.status} ${del.b?.code ?? ''}`);
    check('解聘完通讯录空了', (await req('/api/state')).b.personas.length === 0);

    // 重启同一个数据目录：标记还在，不许把人加回来
    srv.child.kill();
    await new Promise((r) => setTimeout(r, 400));
    srv = startServer();
    const up2 = await waitUp(srv);
    check('重启后控制面又起来了', up2);
    if (up2) {
      const st2 = await req('/api/state');
      check('重启不会把解聘的人加回来', (st2.b?.personas ?? []).length === 0, JSON.stringify((st2.b?.personas ?? []).map((p) => p.id)));
    }
  }
} finally {
  if (srv) {
    srv.child.kill();
    await new Promise((r) => setTimeout(r, 300));
  }
  for (const d of [tmp, tmp2]) {
    try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* 删不掉就算了 */ }
  }
}

console.log(`\n结论：${failed ? `有 ${failed} 项没通过` : '全通过'}`);
process.exit(failed ? 1 : 0);
