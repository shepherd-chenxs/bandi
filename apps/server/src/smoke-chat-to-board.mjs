/*
 * 聊天派活与看板关系的验收（2026-12-10 口径）：
 *   · 聊天会话**不投影成任务行** —— 项目看板 / 全局面板 / 员工详情的「任务」都收不到
 *     （用户："这里不要显示聊天口头派活，不然成聊天记录了"）；任务入口只收正式的活：
 *     流程、手工卡、仓库值班、PM 建的卡；
 *   · PUT 也不再认 onBoard（会话级「上板」开关 2026-10-24 就删了）；
 *   · 2026-11-16 起「立成卡」整条链路撤了（入口 / 接口 / 业务逻辑）。
 *   曾有一段时间员工详情照收聊天行（2026-10-24 ~ 2026-12-10），现已一并收掉。
 *
 * 用 fixtures/fake-agent.js 当运行时；隔离：临时数据目录 + 临时端口 + 临时项目目录。
 * 跑法：node apps/server/src/smoke-chat-to-board.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..', '..');
const FAKE = path.join(here, 'fixtures', 'fake-agent.js');
const PORT = Number(process.env.SMOKE_PORT ?? 8818);
const BASE = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bandi-chat-board-'));
const projRoot = path.join(tmp, 'proj');
fs.mkdirSync(projRoot, { recursive: true });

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
    BANDI_FAKE_ECHO: 'full',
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

/** 等会话里所有 run 跑完（fake-agent 很快；上限 30 秒） */
async function waitAllDone(convId, ms = 30000) {
  const until = Date.now() + ms;
  let d = (await req('GET', `/api/conversations/${convId}`)).body;
  while (Date.now() < until) {
    d = (await req('GET', `/api/conversations/${convId}`)).body;
    if ((d.runs ?? []).length > 0 && (d.runs ?? []).every((x) => x.status !== 'running')) return d;
    await sleep(150);
  }
  return d;
}

async function talk(convId, text) {
  const r = await req('POST', `/api/conversations/${convId}/messages`, { text });
  if (r.status !== 202) return r;
  await waitAllDone(convId);
  return r;
}

/** 看板（项目 / 全局）里聊天行 / 手工卡各几条 */
const boardSources = async (p) => {
  const b = (await req('GET', p)).body;
  const rows = b?.rows ?? [];
  return { chat: rows.filter((r) => r.source === 'chat').length, manual: rows.filter((r) => r.source === 'manual').length };
};

try {
  if (!(await waitUp())) throw new Error('控制面没起来：' + slog.slice(-600));

  const addRt = await req('POST', '/api/devices/local/runtimes', { family: 'codex', label: '假 CLI', path: FAKE });
  check('接上假运行时', addRt.status === 201 && !!addRt.body.runtime?.id, `${addRt.status}`);
  const rtId = addRt.body.runtime?.id;

  const project = (await req('POST', '/api/projects', { name: '上板验收项目', root: projRoot })).body.project;
  const dev = (await req('POST', '/api/personas', {
    name: '嘉辉', runtime: rtId, sandbox: 'danger-full-access', cwd: projRoot, instructions: '你是嘉辉。',
  })).body.persona;

  const conv = (await req('POST', '/api/conversations', { personaId: dev.id })).body.conversation.id;
  await talk(conv, '把首页那句文案改掉');

  console.log('\n⓪ 交付标记不给雇主看（P5：假 CLI 回话带 [完成] 前缀，落库要剥掉）');
  const convMsgs = (await req('GET', `/api/conversations/${conv}`)).body.messages ?? [];
  const asstMsgs = convMsgs.filter((m) => m.role === 'assistant');
  check('assistant 回话存在', asstMsgs.length > 0, String(asstMsgs.length));
  check('首行 [完成] 已从雇主可见回话里剥掉',
    asstMsgs.length > 0 && asstMsgs.every((m) => !String(m.text ?? '').trimStart().startsWith('[完成]')),
    JSON.stringify(asstMsgs.map((m) => String(m.text ?? '').slice(0, 24))));
  check('回话正文还在（FAKE-OK 没被一起剥掉）', asstMsgs.some((m) => String(m.text ?? '').includes('FAKE-OK')));

  console.log('\n① 聊天派活哪都不进（看板 / 员工详情都没有任务行）');
  check('项目看板没有聊天行', (await boardSources(`/api/projects/${project.id}/tasks`)).chat === 0);
  check('全局面板没有聊天行', (await boardSources('/api/tasks')).chat === 0);
  const mine = (await req('GET', `/api/personas/${dev.id}/tasks`)).body;
  check('员工详情也不收聊天行（不然"任务"页就成了聊天记录）', (mine.rows ?? []).filter((r) => r.source === 'chat').length === 0);
  const put = await req('PUT', `/api/conversations/${conv}`, { onBoard: true });
  check('onBoard 开关已删（PUT 不认它 → E1037）', put.status === 400 && put.body.code === 'E1037', `${put.status} ${put.body.code}`);
  check('空改体同样被拒（E1037）', (await req('PUT', `/api/conversations/${conv}`, {})).body.code === 'E1037');

} catch (e) {
  check('冒烟跑完', false, String(e?.stack ?? e));
} finally {
  server.kill();
}

console.log(failed ? `\n✗ ${failed} 处没过` : '\n✓ 全过');
process.exit(failed ? 1 : 0);
