/**
 * 专家库的验收（2026-10-22）。
 *
 * 只走**接口层**：目录在哪、雇了会发生什么、解聘删的是什么留的是什么、
 * 乱来的 key 会不会被好言相送 —— 这些都是人踩接口时才暴露的，函数层的幂等
 * 逻辑顺带在断言里覆盖（重复 hire 不重建）。
 *
 * 隔离：临时数据目录 + 独立端口，不碰 data/ 里的真账。
 * 跑法：node apps/server/src/smoke-experts.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..', '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bandi-experts-'));

let failed = 0;
const check = (label, ok, detail = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${detail ? ' — ' + detail : ''}`);
  if (!ok) failed += 1;
};

const PORT = Number(process.env.SMOKE_PORT ?? 8798);
const BASE = `http://127.0.0.1:${PORT}`;

const child = spawn(process.execPath, [path.join(repoRoot, 'apps', 'server', 'src', 'server.mjs')], {
  cwd: repoRoot,
  env: { ...process.env, BANDI_HOST: '127.0.0.1', BANDI_PORT: String(PORT), BANDI_DATA: tmp, BANDI_DB: path.join(tmp, 'bandi.db') },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
child.stdout.on('data', (b) => { serverLog += b.toString(); });
child.stderr.on('data', (b) => { serverLog += b.toString(); });

const req = async (p, opt = {}) => {
  const r = await fetch(BASE + p, { ...opt, headers: { 'Content-Type': 'application/json', ...(opt.headers ?? {}) } });
  const text = await r.text();
  let b = null;
  try {
    b = JSON.parse(text);
  } catch {
    /* 非 JSON */
  }
  return { status: r.status, b };
};

try {
  let up = false;
  for (let i = 0; i < 40; i++) {
    try {
      if ((await fetch(BASE + '/api/state')).ok) {
        up = true;
        break;
      }
    } catch {
      /* 还没起 */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  check('控制面起来了', up);
  if (!up) console.log(serverLog.split('\n').slice(-15).join('\n'));

  if (up) {
    /* ------------------------------- ① 目录：十六位，只有贺韬默认已添加 */
    console.log('\n① 目录：出厂十六位（张三 + 秘书 + 技术轨八 + 内容轨六），只有贺韬默认已添加');
    const d0 = await req('/api/experts');
    check('GET /api/experts → 200', d0.status === 200, String(d0.status));
    const list0 = d0.b?.experts ?? [];
    check('目录就是 16 位', list0.length === 16, list0.map((x) => x.key).join(','));
    check('张三排第一（2026-12-06 收编进专家库）', list0[0]?.key === 'zhangsan', list0.map((x) => x.key).join(','));
    check('技术轨八位紧随其后（按用户口径排）', ['hetao', 'lijun', 'architect', 'ui', 'jiahui', 'guoshuai', 'machao', 'qa'].every((k, i) => list0[i + 1]?.key === k), list0.map((x) => x.key).join(','));
    check('喜儿跟在杜衡后面（2026-10-25 挪位）', list0[9]?.key === 'xier', list0.map((x) => x.key).join(','));
    check('账号运营（季风）已撤出目录（改派系统管家）', !list0.some((x) => x.key === 'operator'), list0.map((x) => x.key).join(','));
    check('除贺韬外全都是未雇佣', list0.filter((x) => x.key !== 'hetao').every((x) => x.hired === false && x.hiredPersona === null));
    const ht = list0.find((x) => x.key === 'hetao');
    check('贺韬默认已添加（装完就有人能说话）', ht?.hired === true && ht?.hiredPersona?.id === 'p-expert-hetao', JSON.stringify(ht?.hiredPersona));
    check('固定 id（解聘再雇佣靠它接旧会话）', list0.every((x) => x.id === `p-expert-${x.key}`), list0.map((x) => x.id).join(','));
    check('每人都有名字 / 岗位 / 一句话简介', list0.every((x) => x.name && x.role && x.intro));
    /*
     * 头像资源（2026-12-06）：专家卡片和雇出来的员工都按 expert-<key>.png 拼路径
     * （前端 experts.mjs、后端 expertAvatarFile 同一约定）。目录里少了任何一张，
     * 静态路由读不到 → 前端 onerror 退成字母头像，看着就是"头像没了"。
     * 今天把张三收进专家库时只改了库里的名字、没补这张图，这条断言专门堵这个漏。
     */
    const missingAvatars = list0.filter((x) => !fs.existsSync(path.join(repoRoot, 'apps', 'web', 'avatars', `expert-${x.key}.png`))).map((x) => x.key);
    check('每位专家的 expert-<key>.png 头像都在 avatars/ 里', missingAvatars.length === 0, missingAvatars.join(','));
    /*
     * 岗位手册（2026-11-22）：方法论从技能库搬到 roles/packs/，每个专家都必须有手册（界面详情卡要展示）。
     * 通用技能标签仍要带 description；**允许为空**（UI / 系统管家只有手册，不挂通用技能）。
     */
    check('每人都有岗位手册（name + description），技能标签带 description（可为空）',
      list0.every((x) => !!x.playbook?.name && !!x.playbook?.description && Array.isArray(x.skills) && x.skills.every((s) => s.name && s.description)));
    const seed = (await req('/api/state')).b.personas;
    check('出厂员工只有贺韬一个（专家目录 ≠ 员工）', seed.length === 1 && seed[0].id === 'p-expert-hetao', seed.map((p) => p.id).join(','));

    /* ------------------------------- ② 雇佣 jiahui：人进来、技能挂好 */
    console.log('\n② 雇佣：变成数字员工、技能开箱即挂');
    const h = await req('/api/experts/jiahui/hire', { method: 'POST' });
    check('第一次雇佣 → 201', h.status === 201, `${h.status} ${JSON.stringify(h.b?.code)}`);
    check('id 是固定那个', h.b?.persona?.id === 'p-expert-jiahui', h.b?.persona?.id);
    check('不再返回 builtin 字段（员工不分内置/自建）', !!h.b?.persona && !('builtin' in h.b.persona));
    check('岗位写上了', !!h.b?.persona?.role, h.b?.persona?.role);
    check('出厂默认部门写上了（技术轨 → 技术部）', h.b?.persona?.department === '技术部', String(h.b?.persona?.department));
    check('职责指令不是空壳', String(h.b?.persona?.instructions ?? '').length >= 60);
    check('runtime = auto', h.b?.persona?.runtime === 'auto', h.b?.persona?.runtime);
    check('cwd = 平台根', h.b?.persona?.cwd === repoRoot, h.b?.persona?.cwd);

    /* 部门随专家包固定（2026-12-06）：改部门 / 清空都进 E2055 身份锁 ——
       雇佣后部门是专家包快照，不再允许面板改；名字照旧锁死。 */
    const pj = await req('/api/personas/p-expert-jiahui');
    const base = pj.b?.persona ?? {};
    const same = (over) => JSON.stringify({ name: base.name, role: base.role, instructions: base.instructions, ...over });
    const dep = await req('/api/personas/p-expert-jiahui', { method: 'PUT', body: same({ department: '项目一组' }) });
    check('雇佣专家改部门 → 403 E2055（部门随专家包固定）', dep.status === 403 && dep.b?.code === 'E2055', `${dep.status} ${dep.b?.code}`);
    const depClear = await req('/api/personas/p-expert-jiahui', { method: 'PUT', body: same({ department: '' }) });
    check('清空部门也 403 E2055（同上）', depClear.status === 403 && depClear.b?.code === 'E2055', `${depClear.status} ${depClear.b?.code}`);
    const badName = await req('/api/personas/p-expert-jiahui', { method: 'PUT', body: same({ name: base.name + '2' }) });
    check('名字仍锁死（E2055 不放行）', badName.status === 403 && badName.b?.code === 'E2055', `${badName.status} ${badName.b?.code}`);

    const st = await req('/api/state');
    check('他进了通讯录', (st.b?.personas ?? []).some((p) => p.id === 'p-expert-jiahui'));
    const d1 = await req('/api/experts');
    const dev1 = (d1.b?.experts ?? []).find((x) => x.key === 'jiahui');
    check('目录里 hired:true', dev1?.hired === true);
    check('hiredPersona 给了改名前的名字和 id', dev1?.hiredPersona?.id === 'p-expert-jiahui' && !!dev1?.hiredPersona?.name, JSON.stringify(dev1?.hiredPersona));

    // 技能：直接查库（persona_skills 是唯一真源），少绕一层接口
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(path.join(tmp, 'bandi.db'), { readOnly: true });
    const linked = db.prepare('SELECT skillName FROM persona_skills WHERE personaId = ?').all('p-expert-jiahui').map((r) => r.skillName);
    db.close();
    check('岗位包不再进技能挂载', !linked.includes('bandi-expert-dev'), linked.join(',') || '(空)');
    check('通用技能四项都挂上了', ['bandi-repo', 'test-driven-development', 'systematic-debugging', 'verification-before-completion'].every((s) => linked.includes(s)), linked.join(','));
    check('没挂目录之外的技能', linked.every((s) => dev1.skills.some((x) => x.name === s)), linked.join(','));

    /* ------------------------------- ③ 幂等：重复雇佣不报错不重复建 */
    console.log('\n③ 幂等：重复雇佣 → 200、不重建');
    const before = (await req('/api/state')).b.personas.length;
    const h2 = await req('/api/experts/jiahui/hire', { method: 'POST' });
    check('重复雇佣 → 200（不是报错）', h2.status === 200, String(h2.status));
    check('返回的还是同一个人', h2.b?.persona?.id === 'p-expert-jiahui');
    check('人数没变', (await req('/api/state')).b.personas.length === before, `${before}`);
    const h3 = await req('/api/experts/jiahui/hire', { method: 'POST' });
    check('连按三次也一样', h3.status === 200 && h3.b?.persona?.id === 'p-expert-jiahui');

    /* ------------------------------- ④ 解聘：人走、会话留 */
    console.log('\n④ 解聘：人从通讯录走、聊天记录留、目录退回未雇佣');
    const conv = await req('/api/conversations', { method: 'POST', body: JSON.stringify({ personaId: 'p-expert-jiahui', title: '和 嘉辉' }) });
    check('雇佣后能开会话（他就是个普通员工）', conv.status === 201, JSON.stringify(conv.b?.code));
    const convId = conv.b?.conversation?.id;
    const f = await req('/api/experts/jiahui/fire', { method: 'POST' });
    check('解聘 → 200 {removed:true}', f.status === 200 && f.b?.removed === true, JSON.stringify(f.b));
    check('人从通讯录没了', !(await req('/api/state')).b.personas.some((p) => p.id === 'p-expert-jiahui'));
    const d2 = await req('/api/experts');
    check('目录退回 hired:false', (d2.b?.experts ?? []).find((x) => x.key === 'jiahui')?.hired === false);
    const convAfter = await req(`/api/conversations/${encodeURIComponent(convId)}`);
    check('会话保留（解聘 ≠ 清聊天记录）', convAfter.status === 200, String(convAfter.status));

    /* ------------------------------- ⑤ 再雇佣：同一 id，旧会话接上 */
    console.log('\n⑤ 再雇佣：同一个 id、旧会话自动接上');
    const h4 = await req('/api/experts/jiahui/hire', { method: 'POST' });
    check('再雇佣 → 201', h4.status === 201, String(h4.status));
    check('还是同一个 id', h4.b?.persona?.id === 'p-expert-jiahui');
    const convAgain = await req(`/api/conversations/${encodeURIComponent(convId)}`);
    check('旧会话还在（按 personaId 归人，人回来了就接上）', convAgain.status === 200, String(convAgain.status));
    // 收尾解掉，别把状态带进后面的用例
    await req('/api/experts/jiahui/fire', { method: 'POST' });

    /* ------------------------------- ⑥ 乱来的 key：404 + 专家域错误码 */
    console.log('\n⑥ 未知 key：404 + E2051，hire / fire 都拦');
    const bad1 = await req('/api/experts/nope/hire', { method: 'POST' });
    check('hire 未知 key → 404', bad1.status === 404, String(bad1.status));
    check('错误码 E2051（专家域专用，全仓没撞号）', bad1.b?.code === 'E2051', bad1.b?.code);
    check('提示是中文、说得清', String(bad1.b?.error ?? '').includes('专家库'), bad1.b?.error);
    const bad2 = await req('/api/experts/nope/fire', { method: 'POST' });
    check('fire 未知 key → 404 + E2051', bad2.status === 404 && bad2.b?.code === 'E2051', `${bad2.status} ${bad2.b?.code}`);
    const bad3 = await req('/api/experts/jiahui/hire', { method: 'GET' });
    // v2.8：hire 只登记了 POST —— GET 在认证之前就 404 E4090（默认拒绝；handler 里的 405 E2052 成不可达兜底）
    check('方法不对 → 404 E4090（GET 没登记，默认拒绝）', bad3.status === 404 && bad3.b?.code === 'E4090', `${bad3.status} ${bad3.b?.code}`);

    /* ------------------------------- ⑦ 解聘没雇佣的：不炸 */
    console.log('\n⑦ 解聘没雇佣的：removed:false，不报错');
    const f2 = await req('/api/experts/guoshuai/fire', { method: 'POST' });
    check('没雇佣就解聘 → 200 {removed:false}', f2.status === 200 && f2.b?.removed === false, JSON.stringify(f2.b));
    const f3 = await req('/api/experts/guoshuai/fire', { method: 'POST' });
    check('连解两次也一样', f3.status === 200 && f3.b?.removed === false);

    /* ------------------------------- ⑧ 全家桶：十六位都能雇能解 */
    console.log('\n⑧ 十六位各雇一轮再全解：目录行为一致');
    const ALL_KEYS = ['hetao', 'lijun', 'architect', 'ui', 'jiahui', 'guoshuai', 'machao', 'qa', 'xier', 'zhangkun', 'editor', 'copywriter', 'analyst', 'director', 'tianluo', 'zhangsan'];
    for (const k of ALL_KEYS) {
      const r = await req(`/api/experts/${k}/hire`, { method: 'POST' });
      const want = k === 'hetao' ? 200 : 201; // 贺韬出厂已在通讯录
      check(`雇佣 ${k} → ${want}`, r.status === want && r.b?.persona?.id === `p-expert-${k}`, `${r.status}`);
    }
    const nAfter = (await req('/api/state')).b.personas.filter((p) => p.id.startsWith('p-expert-'));
    check('十六位都在通讯录', nAfter.length === 16, String(nAfter.length));
    // 出厂部门三档（2026-12-06 专家包口径）：技术部 9 / 项目部 2 / 内容部 5
    // （2026-12-09 用户纠正：仓库管家张坤归技术部）
    const deptOf = (d) => nAfter.filter((p) => p.department === d).length;
    check('出厂部门齐：技术部 9 / 项目部 2 / 内容部 5', deptOf('技术部') === 9 && deptOf('项目部') === 2 && deptOf('内容部') === 5, JSON.stringify(nAfter.map((p) => `${p.id}:${p.department}`)));
    for (const k of ALL_KEYS) {
      const r = await req(`/api/experts/${k}/fire`, { method: 'POST' });
      check(`解聘 ${k} → removed:true`, r.status === 200 && r.b?.removed === true);
    }
    const d3 = await req('/api/experts');
    check('目录全部退回未雇佣', (d3.b?.experts ?? []).every((x) => x.hired === false));
    const afterFire = (await req('/api/state')).b.personas;
    check('通讯录清空（贺韬也可解聘，不自动加回）', afterFire.length === 0, afterFire.map((p) => p.id).join(','));

    /* ------------------------------- ⑨ 群助手保护：还是群助手时不许解聘 */
    console.log('\n⑨ 群助手保护：解聘被 409 E2053 拦下、人还在；群解散后畅通');
    await req('/api/experts/jiahui/hire', { method: 'POST' });
    // 走建群的正路：建群时直接指定他当群助手（前端「发起群聊」就是这个接口）
    const grp = await req('/api/groups', {
      method: 'POST',
      body: JSON.stringify({ title: '开发群', assistantPersonaId: 'p-expert-jiahui' }),
    });
    check('建群 + 指定他为群助手 → 201', grp.status === 201, JSON.stringify(grp.b?.code));
    const gid = grp.b?.group?.id ?? grp.b?.group?.groupId;

    const blocked = await req('/api/experts/jiahui/fire', { method: 'POST' });
    check('还是群助手就解聘 → 409（不是 500）', blocked.status === 409, `${blocked.status} ${blocked.b?.code ?? ''}`);
    check('错误码 E2053（E2051/E2052 之后顺位，全仓无撞号）', blocked.b?.code === 'E2053', blocked.b?.code);
    check('提示说清了要先换掉群助手', String(blocked.b?.error ?? '').includes('群助手'), blocked.b?.error);
    check('带回群名单（控制台/详情用）', Array.isArray(blocked.b?.groups) && blocked.b.groups.some((g) => g.id === gid), JSON.stringify(blocked.b?.groups));
    check('人还在通讯录（没被删半截）', (await req('/api/state')).b.personas.some((p) => p.id === 'p-expert-jiahui'));
    check('目录里他还是 hired:true', (await req('/api/experts')).b.experts.find((x) => x.key === 'jiahui')?.hired === true);

    // 出路二选一：解散群（不抹记录）。解散后再来解聘，畅通
    const dz = await req(`/api/groups/${encodeURIComponent(gid)}`, { method: 'DELETE' });
    check('解散群 → 200', dz.status === 200, String(dz.status));
    const f4 = await req('/api/experts/jiahui/fire', { method: 'POST' });
    check('群没了 → 解聘畅通（removed:true）', f4.status === 200 && f4.b?.removed === true, JSON.stringify(f4.b));
    check('这次人真的从通讯录没了', !(await req('/api/state')).b.personas.some((p) => p.id === 'p-expert-jiahui'));
    check('目录退回 hired:false', (await req('/api/experts')).b.experts.find((x) => x.key === 'jiahui')?.hired === false);
  }
} finally {
  child.kill();
  await new Promise((r) => setTimeout(r, 300));
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch {
    /* 临时目录，删不掉就算了 */
  }
}

console.log(`\n结论：${failed ? `有 ${failed} 项没通过` : '全通过'}`);
process.exit(failed ? 1 : 0);
