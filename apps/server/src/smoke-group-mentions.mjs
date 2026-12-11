/**
 * 群里 @ 多人自动排队的验收（2026-10-24）。
 *
 * 用户口径：项目经理在群里 @ 几个人安排活，被 @ 的数字员工就该一个个干起来 ——
 * 不用人在旁边一条条手动派。会话一次只跑一个（同时跑会在同一份代码上打架），
 * 所以是**排队**：第一个当场派，前一个收尾后下一个自动接上。
 *
 * 这里钉住五件事：
 *   ① 一条消息 @ 两人 → 第一个当场起 run，响应里带回排队名单；
 *   ② 第一个跑完，第二个**自动**起 run（收尾钩子补派），不用任何人再发消息；
 *   ③ 触发消息只落一条（不会给每个人复制一份），两个人的回复都在群里；
 *   ④ 排队的人在补派那一刻才算上下文 —— 他能看到前面那个人已经回进群里的东西；
 *   ⑤ 老规则不回退：@ 一个人照旧单人跑；没 @ 照旧归项目协调人。
 *
 * 用 fixtures/fake-agent.js 当运行时（不烧 token、不依赖真 CLI）。
 * 隔离：临时数据目录 + 临时端口 + 临时工作目录。
 * 跑法：node apps/server/src/smoke-group-mentions.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..', '..');
const FAKE = path.join(here, 'fixtures', 'fake-agent.js');
const PORT = Number(process.env.SMOKE_PORT ?? 8815);
const BASE = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bandi-group-mentions-'));
const workDir = path.join(tmp, 'work');
fs.mkdirSync(workDir, { recursive: true });

let failed = 0;
const check = (label, ok, detail = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${detail ? ' — ' + detail : ''}`);
  if (!ok) failed += 1;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const server = spawn(process.execPath, [path.join(here, 'server.mjs')], {
  cwd: repoRoot,
  env: {
    ...process.env,
    BANDI_DATA: tmp,
    BANDI_DB: path.join(tmp, 'bandi.db'),
    BANDI_PORT: String(PORT),
    BANDI_HOST: '127.0.0.1',
    BANDI_FAKE_ECHO: 'full', // 假 CLI 回显整个任务 —— 断言排队者的 prompt 上下文要看到全文
  },
  stdio: ['ignore', 'pipe', 'pipe'],
  windowsHide: true,
});
let slog = '';
server.stdout.on('data', (c) => (slog += c));
server.stderr.on('data', (c) => (slog += c));

async function waitUp(ms = 30000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try {
      const r = await fetch(BASE + '/api/state', { signal: AbortSignal.timeout(800) });
      if (r.ok) return true;
    } catch { /* 还没起 */ }
    await sleep(200);
  }
  return false;
}

async function req(method, p, body) {
  const r = await fetch(BASE + p, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Bandi': '1' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}

const getConv = async (id) => (await req('GET', `/api/conversations/${id}`)).body;

/** 等会话里出现第 N 次 run（排队补派就是第 2 次凭空出现）；超时返回 null */
async function waitSecondRun(convId, ms = 15000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const d = await getConv(convId);
    if ((d.runs ?? []).length >= 2) return d;
    await sleep(120);
  }
  return null;
}

/** 等会话里所有 run 都跑完（fake-agent 很快；上限 30 秒） */
async function waitAllDone(convId, ms = 30000) {
  const until = Date.now() + ms;
  let d = await getConv(convId);
  while (Date.now() < until) {
    d = await getConv(convId);
    if ((d.runs ?? []).length > 0 && (d.runs ?? []).every((x) => x.status !== 'running')) return d;
    await sleep(150);
  }
  return d;
}

try {
  if (!(await waitUp())) throw new Error('控制面没起来：' + slog.slice(-600));

  const addRt = await req('POST', '/api/devices/local/runtimes', { family: 'codex', label: '假 CLI', path: FAKE });
  check('接上假运行时', addRt.status === 201 && !!addRt.body.runtime?.id, `${addRt.status}`);

  const mk = async (name) => (await req('POST', '/api/personas', {
    name, runtime: addRt.body.runtime.id, sandbox: 'danger-full-access', cwd: workDir, instructions: `你是${name}。`,
  })).body.persona;
  const daliang = await mk('贺韬');
  const shen = await mk('沈丹青');
  const jia = await mk('嘉辉');

  const g = await req('POST', '/api/projects', {
    name: '派活验收项目', root: workDir,
    coordinatorPersonaId: daliang.id, memberPersonaIds: [shen.id, jia.id],
  });
  check('建项目团队拿到第一段会话', g.status === 201 && !!g.body.conversation?.id, `${g.status}`);
  const convId = g.body.conversation.id;

  console.log('\n① 一条消息 @ 两人：第一个当场派，第二个进队列');
  const send1 = await req('POST', `/api/conversations/${convId}/messages`, { text: '@沈丹青 做A：落一版首页 @嘉辉 做B：修列表样式' });
  check('消息发出 → 202', send1.status === 202, `${send1.status} ${JSON.stringify(send1.body)}`);
  check('第一个开跑的是沈丹青', send1.body.personaName === '沈丹青', send1.body.personaName);
  check('响应带回排队名单（嘉辉）', Array.isArray(send1.body.queued) && send1.body.queued.join() === '嘉辉',
    JSON.stringify(send1.body.queued));
  check('此刻会话里有且只有一次 run', ((await getConv(convId)).runs ?? []).filter((r) => r.status === 'running').length === 1);

  console.log('\n② 会话一次只跑一个：排队期间再发消息照样 409');
  const busy = await req('POST', `/api/conversations/${convId}/messages`, { text: '插一句' });
  check('排队期间插话 → 409', busy.status === 409, String(busy.status));

  console.log('\n③ 沈丹青跑完，嘉辉自动接上（收尾钩子补派，没人再发消息）');
  // fake-agent 快到两次 run 会在两次轮询之间全跑完 —— 别赌"跑中"窗口，
  // 按"第二次 run 出现得多快"判：节拍兜底是 30 秒一跳，10 秒内出现只可能来自收尾钩子。
  const both = await waitSecondRun(convId, 10000);
  check('收尾钩子立刻补派了下一个（不等 30 秒节拍）', !!both,
    both ? `第二次 run 已出现（${(both.runs ?? []).length} 次）` : '10 秒内没出现第二次 run');
  const done = await waitAllDone(convId);
  const runs = done.runs ?? [];
  check('一共两次 run', runs.length === 2, String(runs.length));
  check('两次都是不同的人、都跑完',
    runs.filter((r) => r.status === 'done').length === 2 &&
    new Set(runs.map((r) => r.personaId)).size === 2,
    JSON.stringify(runs.map((r) => ({ p: r.personaId, s: r.status }))));
  const jiaRun = runs.find((r) => r.personaId === jia.id);
  const shenRun = runs.find((r) => r.personaId === shen.id);
  check('第二个跑的是嘉辉', !!jiaRun, JSON.stringify(runs.map((r) => r.personaId)));
  const gapMs = jiaRun && shenRun ? Date.parse(jiaRun.startedAt) - Date.parse(shenRun.endedAt) : NaN;
  check('嘉辉紧跟沈丹青收尾起跑（间隔 < 10 秒，不是节拍兜底的 30 秒）', Number.isFinite(gapMs) && gapMs >= 0 && gapMs < 10000,
    `间隔 ${gapMs}ms`);

  console.log('\n④ 触发消息只落一条；嘉辉的 prompt 带上了沈丹青已回进群里的东西');
  const msgs = done.messages ?? [];
  check('原话只落一条（没给每个人复制一份）', msgs.filter((m) => m.role === 'user' && m.text.includes('做A')).length === 1);
  const replies = msgs.filter((m) => m.role === 'assistant');
  check('两个人都回了话', replies.length === 2, String(replies.length));
  const jiaReply = replies.find((m) => m.personaId === jia.id)?.text ?? '';
  check('嘉辉是首轮：带身份与群名注入', jiaReply.includes('你在一个项目群里'), jiaReply.slice(0, 80));
  check('嘉辉的 prompt 里有他的那份活', jiaReply.includes('做B'), jiaReply.slice(0, 120));
  check('嘉辉看得到沈丹青的回复（水位线在补派那一刻才算）', jiaReply.includes('做A'), jiaReply.slice(0, 160));
  /*
   * 群成员名单（2026-11-21 用户实报：普通成员感知不到"我在哪个群、群里还有谁"，
   * 被问"看一下咱们小组的成员"只能反问雇主）。首轮回显里必须有一份**每轮都带**的
   * 名单 —— 三个人都在、标出群助手；数据源是群级真源，不是建会话快照。
   * 名单行是**可原样转述的数据**：不含「你自己」这类第二人称标注（实报：模型把
   * 「贺韬（项目经理，你自己）」原样抄进回话）；"哪条是我"由单独的说明行交代。
   */
  /* 回显整段压成一行，按「上面名单里」锚点把名单数据行与身份说明行切开再各自断言 */
  const rosterSeg = (jiaReply.split('群成员（都能直接 @ 到）：')[1] ?? '').split('上面名单里')[0];
  check('嘉辉的 prompt 带群成员名单（含群助手标记，名单行不含身份标注）',
    /群成员（都能直接 @ 到）：/.test(jiaReply) && ['贺韬', '沈丹青', '嘉辉'].every((n) => rosterSeg.includes(n)) &&
      /群助手/.test(rosterSeg) && !/你自己/.test(rosterSeg),
    rosterSeg.slice(0, 130));
  check('身份说明单独成行（「嘉辉」是你自己，别抄进回话）',
    /上面名单里「嘉辉」是你自己/.test(jiaReply) && /别抄进回话/.test(jiaReply), '身份说明行在回显里');

  console.log('\n⑤ 老规则不回退：@ 一个人照旧；没 @ 照旧归项目协调人');
  const single = await req('POST', `/api/conversations/${convId}/messages`, { text: '@嘉辉 单独补一句文案' });
  check('@ 一个人 → 当场派、没有排队', single.status === 202 && (single.body.queued ?? []).length === 0,
    `${single.status} ${JSON.stringify(single.body.queued)}`);
  await waitAllDone(convId);
  const noAt = await req('POST', `/api/conversations/${convId}/messages`, { text: '在吗' });
  check('没 @ → 协调人（贺韬）接', noAt.status === 202 && noAt.body.personaName === '贺韬',
    `${noAt.status} ${noAt.body.personaName}`);
  await waitAllDone(convId);

  console.log('\n⑥ 会话级权限覆盖（2026-11-14 团队会话输入框的权限下拉）：覆盖团队 → 每个成员的 spawn 都按它走');
  // 盖成「仅可查看」（codex blocked 档）→ 任务里会注入权限提醒 —— 假 agent 全文回显任务，
  // 所以回话里断言到提醒 = 覆盖真的穿到了 spawn（而不是只存进库）。
  const setSb = await req('PUT', `/api/conversations/${convId}`, { sandbox: 'read-only' });
  check('团队会话设「仅可查看」→ 会话存下覆盖', setSb.status === 200 && setSb.body.conversation?.sandbox === 'read-only',
    JSON.stringify({ s: setSb.status, sb: setSb.body.conversation?.sandbox }));
  const ov = await req('POST', `/api/conversations/${convId}/messages`, { text: '@嘉辉 只读档下跑一轮' });
  check('覆盖中派活 → 202', ov.status === 202, String(ov.status));
  const ovDone = await waitAllDone(convId);
  const ovReply = (ovDone.messages ?? []).filter((m) => m.role === 'assistant' && m.personaId === jia.id).at(-1)?.text ?? '';
  check('覆盖穿到了 spawn：回话里带权限提醒（read-only 是 blocked 档）',
    ovReply.includes('权限档是「read-only」'), ovReply.slice(-140));

  // 提权到完全权限（非 blocked）→ 任务里注入**正向的权限更新**注脚：续接的会话里躺着
  // 上一轮的"权限不足"提醒，员工照旧账自报"跑不动命令"（2026-11-14 李俊实报）——
  // 得把话说破。assert「权限更新」出现（本轮首次出现，历史里没有这个短语，不受污染）。
  const elev = await req('PUT', `/api/conversations/${convId}`, { sandbox: 'danger-full-access' });
  check('团队会话改设「完全权限」→ 覆盖更新', elev.status === 200 && elev.body.conversation?.sandbox === 'danger-full-access',
    JSON.stringify({ sb: elev.body.conversation?.sandbox }));
  const beforeElev = slog.length;
  const e0 = await req('POST', `/api/conversations/${convId}/messages`, { text: '@嘉辉 完全权限下再跑一轮' });
  check('提权后派活 → 202', e0.status === 202, String(e0.status));
  await waitAllDone(convId);
  const eReply = (await getConv(convId)).messages.filter((m) => m.role === 'assistant' && m.personaId === jia.id).at(-1)?.text ?? '';
  check('提权轮注入「权限更新」注脚（不是 blocked 档的权限提醒）',
    eReply.includes('权限更新') && eReply.includes('danger-full-access'), eReply.slice(-160));
  check('提权轮不在 blocked 档（服务端不打 [权限] 警告）', !slog.slice(beforeElev).includes('[权限]'), slog.slice(beforeElev).slice(-120));

  // 收回（选回「跟随员工默认」）→ 回到员工默认（danger-full-access，不在 blocked 里）。
  // ⚠️ 断言不能用"回话里没有提醒字样"：假 agent 全文回显**群历史**，上一轮的提醒已经
  // 落进历史、会被原样引用 —— 历史是污染源。改看服务端 spawn 时打的 [权限] 警告
  // （blocked 档才打）：收回后这一轮的日志增量里不该再有它。
  const clear = await req('PUT', `/api/conversations/${convId}`, { sandbox: null });
  check('选回「跟随员工默认」→ 覆盖清掉', clear.status === 200 && clear.body.conversation?.sandbox == null,
    JSON.stringify({ sb: clear.body.conversation?.sandbox }));
  const beforeBack = slog.length;
  const back = await req('POST', `/api/conversations/${convId}/messages`, { text: '@嘉辉 默认档下跑一轮' });
  check('收回后派活 → 202', back.status === 202, String(back.status));
  await waitAllDone(convId);
  check('收回后 spawn 不再是 blocked 档（服务端不再打 [权限] 警告）',
    !slog.slice(beforeBack).includes('[权限]'), slog.slice(beforeBack).slice(-120));
} catch (err) {
  console.log('\n跑挂了：' + String(err?.message ?? err) + '\n' + slog.slice(-800));
  failed += 1;
} finally {
  try { server.kill(); } catch { /* 已退 */ }
  await sleep(600);
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* 删不掉就算了 */ }
}

console.log(failed ? `\n✗ ${failed} 项没过` : '\n✓ 全部通过');
process.exit(failed ? 1 : 0);
