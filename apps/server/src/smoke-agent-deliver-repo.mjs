/**
 * **交付误投**的端到端验收（2026-12-15，实报 PR #144）。
 *
 * 病根两条，都在 `routes/agent-deliver.mjs`：
 *   ① `repoOf(persona)` 只看 persona.cwd —— 仓库管家跨项目代管时 cwd 还停在自己仓库，
 *      活却属于别的项目，于是 PR 开到错误仓库；
 *   ② `openPr` 固定 `includeDirty:true` 且不传 paths —— 等于 `git add -A`，把同目录里
 *      别人 11 个未提交改动一起卷走。
 *
 * 这里用**真 handler + 临时库 + 两个本地裸仓库 + 假 GitHub** 把跨项目代管真跑一遍：
 *   · 管家 cwd = repoA（脏文件留在那儿），这次运行的 project = repoB；
 *   · 交付只推 repoB 里**已提交**的那一条，PR 落在 repoB；
 *   · repoA 的脏文件、repoB 自己的脏文件都不进提交；
 *   · `includeDirty:true` 但没点名 paths → 400 拒绝（不允许全量脏文件）。
 *
 * 跑法：node apps/server/src/smoke-agent-deliver-repo.mjs
 * ⚠️ 前置条件与 `smoke-pr-create.mjs` 相同：本机得有 `git`。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bandi-deliver-repo-'));

/* 跟别的冒烟一样：清掉运行时注入的 git 配置，临时仓库不挂班底的 pre-push 闸 */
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

/** 本地裸仓库当 origin；起点 main 已推好 */
const makeRepo = (name) => {
  const bare = path.join(tmp, `${name}-bare`);
  const work = path.join(tmp, `${name}-work`);
  fs.mkdirSync(bare, { recursive: true });
  fs.mkdirSync(work, { recursive: true });
  g(['init', '--bare', '-q', '-b', 'main', bare]);
  g(['init', '-q', '-b', 'main', work]);
  fs.writeFileSync(path.join(work, 'README.md'), '# smoke\n');
  g(['-c', 'user.name=smoke', '-c', 'user.email=smoke@example.invalid', 'add', '-A'], work);
  g(['-c', 'user.name=smoke', '-c', 'user.email=smoke@example.invalid', 'commit', '-q', '-m', 'init'], work);
  g(['remote', 'add', 'origin', bare], work);
  g(['-c', 'core.hooksPath=', 'push', '-q', 'origin', 'main'], work);
  return { bare, work };
};

const repoA = makeRepo('repo-a');
const repoB = makeRepo('repo-b');

/* repoB：已经提交一条、另有未提交改动；repoA：只有未提交改动（别人的活） */
const BRANCH = 'fix/v1.0.0-smoke-deliver';
g(['checkout', '-q', '-b', BRANCH], repoB.work);
fs.writeFileSync(path.join(repoB.work, 'delivered.txt'), 'committed-v1\n');
g(['-c', 'user.name=smoke', '-c', 'user.email=smoke@example.invalid', 'add', '-A'], repoB.work);
g(['-c', 'user.name=smoke', '-c', 'user.email=smoke@example.invalid', 'commit', '-q', '-m', 'feat: delivered'], repoB.work);
fs.writeFileSync(path.join(repoB.work, 'delivered.txt'), 'local-uncommitted-v2\n');
fs.writeFileSync(path.join(repoB.work, 'repo-b-dirty.txt'), 'do not ship\n');
fs.writeFileSync(path.join(repoA.work, 'persona-cwd-dirty.txt'), 'someone else work\n');

/* ⚠️ BANDI_DATA / BANDI_DB / BANDI_GH_API 必须在 import 之前设好 */
const mock = await import('./fixtures/gh-mock.mjs');
const gh = await mock.startGitHubMock();
process.env.BANDI_DATA = tmp;
process.env.BANDI_DB = path.join(tmp, 'bandi.db');
process.env.BANDI_GH_API = `http://127.0.0.1:${gh.port}`;

const git = await import('./git-repos.mjs');
const store = await import('./store.mjs');
const { issueRunCredential } = await import('./agent-auth.mjs');
const { handleAgentDeliver } = await import('./routes/agent-deliver.mjs');

git.saveToken('ghp_smoke_deliver_repo_1234');
const rowA = (await git.connectRepo('smoke/repo-a', null, repoA.work)).repo;
const rowB = (await git.connectRepo('smoke/repo-b', null, repoB.work)).repo;
check('两个仓库都接进来了（本地目录当克隆）', rowA.localPath === repoA.work && rowB.localPath === repoB.work);

/* 管家的 cwd 停在 repoA；这次活属于 repoB 的项目 —— 正是误投那天的形态 */
const persona = store.createPersona({
  id: 'p-smoke-repo-keeper', name: '冒烟仓库管家', roleKey: 'repo-keeper', cwd: repoA.work, runtime: 'codex',
});
const projectB = store.createProject({ name: 'token-station', root: repoB.work });
const runRow = store.createRun({
  conversationId: 'c-smoke-deliver',
  runtime: 'codex',
  personaId: persona.id,
  taskId: null,
  projectId: projectB.id,
});
const cred = issueRunCredential(runRow.id, persona.id, { local: true });
check('运行钥匙发出来了', !!cred?.token);

/** 直接调 handler：只要一个能在 readBody 上吐出 JSON 的请求对象 */
const callDeliverWith = async (runCred, body) => {
  const req = Readable.from([Buffer.from(JSON.stringify(body), 'utf8')]);
  req.method = 'POST';
  req.headers = { 'x-bandi-run-token': runCred.token };
  const res = {
    code: 0,
    raw: '',
    writeHead(code) { this.code = code; },
    end(text) { this.raw = text; },
  };
  const handled = await handleAgentDeliver(req, res, new URL('http://127.0.0.1/api/agent/deliver'));
  let parsed = null;
  try { parsed = JSON.parse(res.raw); } catch { /* 非 JSON 原样带着 */ }
  return { handled, status: res.code, body: parsed, raw: res.raw };
};
const callDeliver = (body) => callDeliverWith(cred, body);

console.log('\n① 跨项目代管：按项目选仓库，不按 persona.cwd');
const first = await callDeliver({ title: 'feat: smoke cross-project deliver' });
check('交付接口接了这条请求', first.handled === true && first.status === 201, `${first.status} ${first.raw.slice(0, 160)}`);
check('PR 落在项目那个仓库（repo-b），不是管家 cwd 的 repo-a', first.body?.repo === 'smoke/repo-b' && first.body?.repoSource === 'project', JSON.stringify({ repo: first.body?.repo, src: first.body?.repoSource }));
check('假 GitHub 收到的 PR 是针对 repo-b 的', gh.hits(/POST \/repos\/smoke\/repo-b\/pulls/).length === 1 && gh.hits(/POST \/repos\/smoke\/repo-a\/pulls/).length === 0);

console.log('\n② 默认只推已提交：两边的脏文件都不许被卷走');
check('repo-b 产出的提交里有已提交的 delivered.txt', g(['show', `${BRANCH}:delivered.txt`], repoB.bare) === 'committed-v1');
check('repo-b 本地未提交的改动没进提交（推上去的是 v1）', g(['show', `${BRANCH}:delivered.txt`], repoB.bare) !== 'local-uncommitted-v2');
check('repo-b 的未跟踪脏文件没进提交', !g(['ls-tree', '-r', '--name-only', BRANCH], repoB.bare).split('\n').includes('repo-b-dirty.txt'));
check('repo-a 的脏文件没被卷走（裸仓库里没有它）', !g(['ls-tree', '-r', '--name-only', 'main'], repoA.bare).split('\n').includes('persona-cwd-dirty.txt'));
check('repo-a 的历史没被动过（仍只有 init 一条）', g(['rev-list', '--count', 'main'], repoA.bare) === '1');

console.log('\n③ includeDirty:true 但不点名 paths → 拒绝，不允许全量脏文件');
const rejected = await callDeliver({ title: 'feat: should not sweep', includeDirty: true });
check('返回 400 + E2078', rejected.status === 400 && rejected.body?.code === 'E2078', `${rejected.status} ${rejected.body?.code ?? ''}`);
check('拒绝文案说清要点名 paths', /paths/.test(rejected.body?.error ?? ''), rejected.body?.error ?? '');

/*
 * ④ 普通 1:1 会话仍按 cwd 交付。
 * 1:1 会话建出来一律兜到内置「默认项目」，那不是项目归属 —— 不能因为这次改动让普通聊天
 * 全部 400。先跑成一条自己的分支（交付只推已提交），把 cwd 指回 repo-a。
 */
console.log('\n④ 普通 1:1 会话（内置默认项目）：仍按 persona.cwd 交付');
const CHAT_BRANCH = 'fix/v1.0.0-smoke-chat';
g(['checkout', '-q', '-b', CHAT_BRANCH], repoA.work);
fs.writeFileSync(path.join(repoA.work, 'chat-delivered.txt'), 'chat work\n');
g(['-c', 'user.name=smoke', '-c', 'user.email=smoke@example.invalid', 'add', '-A'], repoA.work);
g(['-c', 'user.name=smoke', '-c', 'user.email=smoke@example.invalid', 'commit', '-q', '-m', 'feat: chat'], repoA.work);
fs.writeFileSync(path.join(repoA.work, 'persona-cwd-uncommitted.txt'), 'still dirty\n');
const conv = store.createConversation({ title: '冒烟直聊', personaId: persona.id });
const builtIn = store.listProjects().find((p) => p.builtIn);
check('1:1 会话确实兜到了内置默认项目（不是真实项目）', !!builtIn && conv.projectId === builtIn.id, String(conv.projectId));
const chatRun = store.createRun({ conversationId: conv.id, runtime: 'codex', personaId: persona.id, projectId: conv.projectId });
const chatCred = issueRunCredential(chatRun.id, persona.id, { local: true });
const chat = await callDeliverWith(chatCred, { title: 'feat: smoke chat deliver' });
check('普通聊天交付成功（没被默认项目带成 400）', chat.status === 201, `${chat.status} ${chat.raw.slice(0, 160)}`);
check('仓库按 cwd 选（repo-a），不是默认项目目录', chat.body?.repo === 'smoke/repo-a' && chat.body?.repoSource === 'cwd', JSON.stringify({ repo: chat.body?.repo, src: chat.body?.repoSource }));
check('聊天里已提交的改动推上去了，未提交的没进提交', g(['ls-tree', '-r', '--name-only', CHAT_BRANCH], repoA.bare).split('\n').includes('chat-delivered.txt') && !g(['ls-tree', '-r', '--name-only', CHAT_BRANCH], repoA.bare).split('\n').includes('persona-cwd-uncommitted.txt'));

gh.stop();
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* Windows 上删不掉就留着 */ }

console.log(`\n结论：${failed ? `有 ${failed} 项没通过` : '全通过'}`);
process.exit(failed ? 1 : 0);
