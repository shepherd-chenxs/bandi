/**
 * **仓库管家的合并权**端到端验收（2026-12-15 用户拍板："给仓库管家加个权限，合并 PR"）。
 *
 * 口径：合并**不**在任务卡 `/pr/merge` 上放开（那条口只查 CI / 冲突，会绕过审阅结论、
 * 敏感文件、改动量），而是让审阅流程的 `pr-merge` 动作节点按值班管家的 `repo.merge` 权限自动合。
 *
 * 钉住四件事：
 *   ① 值班管家有 `repo.merge`、四条闸全过 → pr-merge 真的调 GitHub 合并，卡转「待验收」；
 *   ② 同一条流程里把管家换成研发（没合并权）→ 停在「待验收」，**不合并**；
 *   ③ 结论「拿不准」或 CI 红 → 无论谁有权限都停「待验收」；
 *   ④ 运行钥匙仍不能从卡上 `/merge` 合并（没有跳过审阅的旁路）。
 *
 * 跑法：node apps/server/src/smoke-agent-merge.mjs
 * ⚠️ 同 smoke-pr-create：本机得有 git（合并后的本地收尾会跑 git）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bandi-agent-merge-'));

for (const k of Object.keys(process.env)) {
  if (k === 'GIT_CONFIG_COUNT' || /^GIT_CONFIG_(?:KEY|VALUE)_\d+$/.test(k)) delete process.env[k];
}
const emptyGitConfig = path.join(tmp, 'gitconfig-empty');
fs.writeFileSync(emptyGitConfig, '');
process.env.GIT_CONFIG_GLOBAL = emptyGitConfig;
process.env.GIT_CONFIG_SYSTEM = emptyGitConfig;

let failed = 0;
const check = (label, ok, detail = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${detail ? ' — ' + detail : ''}`);
  if (!ok) failed += 1;
};

const g = (args, cwd) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} 没成：${(r.stderr || r.stdout || '').trim()}`);
  return (r.stdout || '').trim();
};

/* 一个本地克隆当"已接入仓库"（合并后本地收尾要切分支，得真是 git 仓库） */
const bare = path.join(tmp, 'origin.git');
const work = path.join(tmp, 'work');
fs.mkdirSync(bare, { recursive: true });
fs.mkdirSync(work, { recursive: true });
g(['init', '--bare', '-q', '-b', 'main', bare]);
g(['init', '-q', '-b', 'main', work]);
fs.writeFileSync(path.join(work, 'README.md'), '# smoke\n');
g(['-c', 'user.name=smoke', '-c', 'user.email=smoke@example.invalid', 'add', '-A'], work);
g(['-c', 'user.name=smoke', '-c', 'user.email=smoke@example.invalid', 'commit', '-q', '-m', 'init'], work);
g(['remote', 'add', 'origin', bare], work);
g(['-c', 'core.hooksPath=', 'push', '-q', 'origin', 'main'], work);

/* ⚠️ BANDI_DATA / BANDI_DB / BANDI_GH_API 必须在 import 之前设好 */
const mock = await import('./fixtures/gh-mock.mjs');
const gh = await mock.startGitHubMock();
process.env.BANDI_DATA = tmp;
process.env.BANDI_DB = path.join(tmp, 'bandi.db');
process.env.BANDI_GH_API = `http://127.0.0.1:${gh.port}`;

const git = await import('./git-repos.mjs');
const store = await import('./store.mjs');
const wf = await import('./workflows.mjs');
const pr = await import('./pr-review.mjs');
const { can } = await import('./roles.mjs');

git.saveToken('ghp_smoke_agent_merge_1234');
const row = (await git.connectRepo('smoke/merge-repo', null, work)).repo;
const project = store.createProject({ name: 'merge-smoke', root: work });
const keeper = store.createPersona({ name: '冒烟仓库管家', roleKey: 'repo-keeper', cwd: work, runtime: 'codex' });
const dev = store.createPersona({ name: '冒烟研发', roleKey: 'dev', cwd: work, runtime: 'codex' });
const bindKeeper = (id) => store.updateGitRepoSettings(row.id, { keeperPersonaId: id });
bindKeeper(keeper.id);
check('仓库接进来了，值班管家绑定成功', row.fullName === 'smoke/merge-repo' && store.getGitRepo(row.id)?.keeperPersonaId === keeper.id);
check('requireGate 默认开', store.getGitRepo(row.id)?.requireGate === 1);
pr.ensurePrReviewTemplate();

/**
 * 起一条「PR审查」实例，把审阅步骤直接标成"办完了、结论是 verdict"，
 * 然后按办理人推进到合并节点（动作节点到站即开跑，异步）。
 * 与生产同一条路：startPrReview 记 sha → 审阅产出 result → 推进 → n2 执行。
 */
const runReview = async ({ repo, number, verdict }) => {
  const run = await pr.startPrReview({ repo, pr: { number }, projectId: project.id });
  const t1 = store.listWorkflowTasks(run.id)[0];
  store.updateWorkflowTask(t1.id, {
    status: 'done',
    result: JSON.stringify({ status: 'done', finalText: `看了改动\n结论：${verdict}` }),
    endedAt: new Date().toISOString(),
  });
  wf.decide(run.id, '通过');
  // 动作节点异步跑，且合并后本地收尾要起 git 进程；轮询到它离开「进行中」（最多 8 秒），
  // 落点可能是 done（合了）或 review（停了等人）—— 两种情况都是终态，别一律等 done。
  for (let i = 0; i < 80; i += 1) {
    const task = store.listWorkflowTasks(run.id).at(-1);
    if (task && task.status !== 'doing') return { run, task };
    await new Promise((r) => setTimeout(r, 100));
  }
  return { run, task: store.listWorkflowTasks(run.id).at(-1) };
};

const cardOf = (number) => store.getProjectTaskByExternalKey(project.id, `pr:${number}`);

/**
 * 生产同款路径：审阅结果由 `resultOf()` 生成（**没有 finalText**，全文只在
 * `run_events.__done` / 会话消息里），合并节点仍必须读到「结论：值得合」。
 * 2026-12-15 实报（PR #146）：合并节点只读 `result.finalText`，永远拿到空串 → 误判「拿不准」。
 */
const runReviewReal = async ({ repo, number, verdict }) => {
  const run = await pr.startPrReview({ repo, pr: { number }, projectId: project.id });
  const t1 = store.listWorkflowTasks(run.id)[0];
  const reply = `看了改动\n\n结论：${verdict}`;
  const conv = store.createConversation({ title: `审阅 ${number}`, personaId: keeper.id, projectId: project.id });
  const agentRun = store.createRun({ conversationId: conv.id, runtime: 'codex', personaId: keeper.id, taskId: t1.id, projectId: project.id });
  store.appendRunEvent(agentRun.id, 1, { type: '__done', finalText: reply });
  store.finishRun(agentRun.id, { status: 'done' });
  store.addMessage({ conversationId: conv.id, runId: agentRun.id, role: 'assistant', text: reply, personaId: keeper.id });
  store.updateWorkflowTask(t1.id, {
    status: 'done',
    conversationId: conv.id,
    agentRunId: agentRun.id,
    result: JSON.stringify(wf.resultOf({ status: 'done', finalText: reply })),
    endedAt: new Date().toISOString(),
  });
  wf.decide(run.id, '通过');
  for (let i = 0; i < 80; i += 1) {
    const task = store.listWorkflowTasks(run.id).at(-1);
    if (task && task.status !== 'doing') return { run, task };
    await new Promise((r) => setTimeout(r, 100));
  }
  return { run, task: store.listWorkflowTasks(run.id).at(-1) };
};

console.log('\n① 管家有合并权 + 四闸全过 → 审阅流程里直接合，不用人再点');
const p1 = gh.seed('smoke/merge-repo', { number: 301, title: '可以合', head: 'fix/a', base: 'main', headSha: 'sha-301' });
gh.seedChecks('smoke/merge-repo', 'sha-301', 'success');
const r1 = await runReview({ repo: 'smoke/merge-repo', number: p1.number, verdict: '值得合' });
check('假 GitHub 收到 PUT /pulls/301/merge', gh.hits(/PUT \/repos\/smoke\/merge-repo\/pulls\/301\/merge/).length === 1);
check('PR 状态变 merged', gh.pulls.get('smoke/merge-repo').find((p) => p.number === 301).state === 'merged');
check('合并节点任务办完（不是停在待验收）', r1.task?.status === 'done', String(r1.task?.status));
check('值班卡 prState=merged', cardOf(301)?.prState === 'merged', String(cardOf(301)?.prState));
check('卡没有回到「进行中」（合并只推到待验收，不碰别的列）', cardOf(301)?.status !== 'doing', String(cardOf(301)?.status));

console.log('\n② 同一个仓库换成研发当管家（没有 repo.merge）→ 停在待验收，不合并');
bindKeeper(dev.id);
const p2 = gh.seed('smoke/merge-repo', { number: 302, title: '没权合', head: 'fix/b', base: 'main', headSha: 'sha-302' });
gh.seedChecks('smoke/merge-repo', 'sha-302', 'success');
const r2 = await runReview({ repo: 'smoke/merge-repo', number: p2.number, verdict: '值得合' });
check('没有调合并接口（假 GitHub 一次 PUT 都没有）', gh.hits(/PUT \/repos\/smoke\/merge-repo\/pulls\/302\/merge/).length === 0);
check('PR 仍是 open', gh.pulls.get('smoke/merge-repo').find((p) => p.number === 302).state === 'open');
check('合并节点停在「待验收」等人', r2.task?.status === 'review', String(r2.task?.status));

console.log('\n③ 结论「拿不准」或 CI 红 → 有权限也不合');
bindKeeper(keeper.id);
const p3 = gh.seed('smoke/merge-repo', { number: 303, title: '拿不准', head: 'fix/c', base: 'main', headSha: 'sha-303' });
gh.seedChecks('smoke/merge-repo', 'sha-303', 'success');
const r3 = await runReview({ repo: 'smoke/merge-repo', number: p3.number, verdict: '拿不准' });
check('拿不准 → 不合', gh.pulls.get('smoke/merge-repo').find((p) => p.number === 303).state === 'open' && r3.task?.status === 'review');

const p4 = gh.seed('smoke/merge-repo', { number: 304, title: 'CI 红', head: 'fix/d', base: 'main', headSha: 'sha-304' });
gh.seedChecks('smoke/merge-repo', 'sha-304', 'failure');
const r4 = await runReview({ repo: 'smoke/merge-repo', number: p4.number, verdict: '值得合' });
check('CI 红 → 不合', gh.pulls.get('smoke/merge-repo').find((p) => p.number === 304).state === 'open' && r4.task?.status === 'review');

console.log('\n④ 没有旁路：运行钥匙仍不能在卡上 /merge');
check('仓库管家确有 repo.merge（权限在，但只用于审阅流程）', can(keeper, 'repo.merge') === true);
check('研发没有 repo.merge', can(dev, 'repo.merge') === false);
const src = fs.readFileSync(new URL('./routes/git.mjs', import.meta.url), 'utf8');
check('卡上 /merge 对运行钥匙一律 403（不按权限放行）', /prOf\[2\] === '\/merge' && req\.bandiAuth\?\.kind === 'run'\) \{\s*\n\s*return fail\(res, 403, 'E4034'/.test(src));

console.log('\n⑤ 真实 resultOf 路径：result 里没有 finalText，结论仍要读得出来（2026-12-15 实报 PR #146）');
const p5 = gh.seed('smoke/merge-repo', { number: 305, title: '真实审阅形状', head: 'fix/e', base: 'main', headSha: 'sha-305' });
gh.seedChecks('smoke/merge-repo', 'sha-305', 'success');
const r5 = await runReviewReal({ repo: 'smoke/merge-repo', number: p5.number, verdict: '值得合' });
const r5Result = JSON.parse(store.listWorkflowTasks(r5.run.id)[0].result ?? '{}');
check('前置：result 里确实没有 finalText（resultOf 的约定）', !('finalText' in r5Result), JSON.stringify(Object.keys(r5Result)));
check('假 GitHub 收到 PUT /pulls/305/merge', gh.hits(/PUT \/repos\/smoke\/merge-repo\/pulls\/305\/merge/).length === 1);
check('PR 状态变 merged', gh.pulls.get('smoke/merge-repo').find((p) => p.number === 305).state === 'merged');
check('合并节点任务办完（不是停在待验收）', r5.task?.status === 'done', String(r5.task?.status));

console.log(`\n${failed ? `✗ ${failed} 项没过` : '✓ 全部通过'}`);
process.exit(failed ? 1 : 0);
