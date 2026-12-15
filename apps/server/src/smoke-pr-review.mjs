/**
 * PR 审阅与授权合并的离线验收（2026-10-23，docs/05-归档区/PRD-2026-10-23-PR审阅与授权合并.md）。
 *
 * 需要网络的那截（真去 GitHub 拉 PR / 调合并 API）不在这里跑 —— 这里钉的是**判据与接线**：
 * 结论解析、四条闸、敏感文件、模板形状、动作节点在引擎里的语义（不点名不阻塞、拍板钩子）。
 * 这些恰恰是最容易写错、写错了最危险的部分：闸门判错 = 垃圾 PR 被自动合。
 *
 * 跑法：node apps/server/src/smoke-pr-review.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bandi-prreview-'));
process.env.BANDI_DATA = tmp;
process.env.BANDI_DB = path.join(tmp, 'bandi.db');

// ⚠️ 必须在设好环境变量之后再 import
const store = await import('./store.mjs');
const pr = await import('./pr-review.mjs');
const wf = await import('./workflows.mjs');
const prCreate = await import('./pr-create.mjs');

let failed = 0;
const check = (label, ok, detail = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${detail ? ' — ' + detail : ''}`);
  if (!ok) failed += 1;
};

console.log('① 结论解析：三档 + 取最后一次 + 没有就按「拿不准」');
check('值得合', pr.parseVerdict('分析了一堆\n结论：值得合') === 'worth');
check('垃圾', pr.parseVerdict('结论：垃圾（广告）') === 'spam');
check('拿不准', pr.parseVerdict('结论：拿不准') === 'unsure');
check('取最后一次（模型爱先说过程）', pr.parseVerdict('结论：拿不准\n再看一遍\n结论：值得合') === 'worth');
check('没写结论 = 拿不准（不许装懂）', pr.parseVerdict('看起来还行吧') === 'unsure');
check('空文本 = 拿不准', pr.parseVerdict('') === 'unsure');

console.log('\n② 敏感文件：CI / 鉴权 / 令牌 / .env 命中，普通文件不命中');
const hits = pr.touchSensitive([
  { filename: '.github/workflows/pr.yml' },
  { filename: 'apps/server/src/auth.mjs' },
  { filename: 'docs/token.md' },
  { filename: 'tools/check-pr.mjs' },
  { filename: '.env.local' },
]);
check('CI 工作流命中', hits.includes('.github/workflows/pr.yml'));
check('auth.mjs 命中', hits.includes('apps/server/src/auth.mjs'));
check('token.md 命中（文档也算，宁可多问一句人）', hits.includes('docs/token.md'));
check('.env 命中', hits.includes('.env.local'));
check('普通代码不命中', !hits.includes('tools/check-pr.mjs'));
check('干净 PR 返回空', pr.touchSensitive([{ filename: 'README.md' }]).length === 0);

console.log('\n③ 四条闸（PRD 第六节）：缺一不过，全过才放行');
const okFiles = [{ filename: 'tools/x.mjs', additions: 10, deletions: 2 }];
const g1 = pr.evaluateGates({ verdict: 'worth', checksState: 'success', files: okFiles, additions: 10, deletions: 2 });
check('全过 → pass', g1.pass === true, JSON.stringify(g1.reasons));
check('结论不是值得合 → 不过', pr.evaluateGates({ verdict: 'unsure', checksState: 'success', files: okFiles }).pass === false);
check('没有 CI 状态 → 不过（没绿不算过）', pr.evaluateGates({ verdict: 'worth', checksState: 'none', files: okFiles }).pass === false);
check('CI 有红的 → 不过', pr.evaluateGates({ verdict: 'worth', checksState: 'failure', files: okFiles }).pass === false);
check('碰敏感文件 → 不过', pr.evaluateGates({ verdict: 'worth', checksState: 'success', files: [{ filename: '.github/workflows/pr.yml' }] }).pass === false);
const big = pr.evaluateGates({ verdict: 'worth', checksState: 'success', files: okFiles, additions: 300, deletions: 200 });
check('改动量超上限 → 不过', big.pass === false && big.reasons[0].includes('超过上限'), JSON.stringify(big.reasons));
check('原因是人话（能直接贴进卡里）', g1.pass || g1.reasons.every((r) => typeof r === 'string' && r.length > 4));

console.log('\n④ 内建模板：两个节点，合并节点是平台动作、不是聊天任务');
pr.ensurePrReviewTemplate();
const tpl = store.getWorkflowTemplate(pr.PR_REVIEW_TEMPLATE_ID);
const nodes = JSON.parse(tpl?.nodes ?? '[]');
check('模板建出来了', !!tpl);
check('出厂名是「PR审查」', tpl?.name === 'PR审查', String(tpl?.name));
check('审阅 + 合并 两个节点', nodes.length === 2, nodes.map((n) => n.name).join('/'));
check('合并节点是动作节点', nodes.find((n) => n.id === 'n2')?.action === 'pr-merge');
check('审阅节点**不点名**经办人（派给谁是仓库说了算）', nodes.find((n) => n.id === 'n1')?.personaId === undefined);
check('幂等：再 ensure 一次还是两份节点', (pr.ensurePrReviewTemplate(), JSON.parse(store.getWorkflowTemplate(pr.PR_REVIEW_TEMPLATE_ID).nodes).length === 2));

// 老库迁移：旧名 + 用户拖过的坐标 → ensure 把名字刷成出厂名，坐标原样留住
{
  const old = store.getWorkflowTemplate(pr.PR_REVIEW_TEMPLATE_ID);
  const oldNodes = JSON.parse(old.nodes).map((n) => (n.id === 'n2' ? { ...n, x: 999, y: 888 } : n));
  store.upsertWorkflowTemplate({ id: old.id, name: 'PR 审阅与合并', nodes: oldNodes, builtIn: true });
  pr.ensurePrReviewTemplate();
  const after = store.getWorkflowTemplate(pr.PR_REVIEW_TEMPLATE_ID);
  const afterNodes = JSON.parse(after.nodes);
  check('老库旧名 → 刷成「PR审查」', after.name === 'PR审查', String(after.name));
  check('刷名不覆盖用户拖过的坐标', afterNodes.find((n) => n.id === 'n2')?.x === 999, JSON.stringify(afterNodes.find((n) => n.id === 'n2')));
}

console.log('\n⑤ 引擎：动作节点没经办人**不标阻塞**（与人工节点相反）');
const tplId = 'smoke-action-tpl';
store.upsertWorkflowTemplate({
  id: tplId,
  name: '动作节点测试',
  builtIn: false,
  start: 'a1',
  nodes: [{ id: 'a1', name: '平台动作', action: 'smoke-fake', approve: 'end', reject: 'end' }],
  publishedAt: null,
});
let seenDecide = null;
wf.registerActionNode('smoke-fake', {
  run: async () => {}, // 什么也不做：这条用例只看任务状态，不跑真动作
  // 只接「通过」（跟生产里的 pr-merge 同一个形状）：驳回让引擎走默认出口
  onDecide: ({ decision }) => {
    seenDecide = decision;
    return decision === '通过';
  },
});
const run1 = wf.startWorkflow({ templateId: tplId, title: '动作节点', intent: '', autoStart: false });
let t1 = store.listWorkflowTasks(run1.id)[0];
check('动作节点到站是「待办」而不是「已阻塞」', t1?.status === 'todo', t1?.status);

console.log('\n⑥ 引擎：动作节点的「通过」是**授权执行**，不是放行下一步');
store.updateWorkflowTask(t1.id, { status: 'review' });
wf.decide(run1.id, '通过');
check('拍板钩子被调到（decision=通过）', seenDecide === '通过');
const runAfter = store.getWorkflowRun(run1.id);
check('引擎没有自己收尾（推进权交给了 handler）', runAfter.status === 'doing', runAfter.status);

const run2 = wf.startWorkflow({ templateId: tplId, title: '动作节点 2', intent: '', autoStart: false });
const t2 = store.listWorkflowTasks(run2.id)[0];
seenDecide = null;
store.updateWorkflowTask(t2.id, { status: 'review' });
wf.decide(run2.id, '驳回');
check('驳回不触发执行（handler 征询了但拒绝接手）', seenDecide === '驳回');
check('驳回走引擎默认出口 → 流程收尾', store.getWorkflowRun(run2.id).status === 'done', store.getWorkflowRun(run2.id).status);

console.log('\n⑦ 仓库值班设置：绑定 / 解绑 / 授权开关都存得住');
const repo = store.addGitRepo({ fullName: 'a/b', owner: 'a', name: 'b', localPath: tmp });
// 2026-11-20 用户："仓库管理员默认张坤、不允许改" —— 新建仓库直接写入 keeperPersonaId，autoMerge 仍默认关（0）
check('新仓库默认：管理员是张坤、不允许改；自动合并默认关；检查门槛默认开', repo.keeperPersonaId === 'p-expert-zhangkun' && !repo.autoMerge && repo.requireGate === 1);
const bound = store.updateGitRepoSettings(repo.id, { keeperPersonaId: 'p-cuilaosan', autoMerge: true });
check('绑定 + 授权存住了', bound.keeperPersonaId === 'p-cuilaosan' && bound.autoMerge === 1);
const unbound = store.updateGitRepoSettings(repo.id, { keeperPersonaId: '' });
check('解绑只动管理员，授权不动（PATCH 语义）', !unbound.keeperPersonaId && unbound.autoMerge === 1 && unbound.requireGate === 1);
const off = store.updateGitRepoSettings(repo.id, { autoMerge: false });
check('收回授权', off.autoMerge === 0);
/* 2026-11-24 仓库级检查门槛：按仓库关掉，且不动其它设置（PATCH 语义） */
const gateOff = store.updateGitRepoSettings(repo.id, { requireGate: false });
check('关检查门槛存住了，且不碰其它设置', gateOff.requireGate === 0 && gateOff.autoMerge === 0 && !gateOff.keeperPersonaId);
const gateOn = store.updateGitRepoSettings(repo.id, { requireGate: true });
check('检查门槛能再打开', gateOn.requireGate === 1);

console.log('\n⑧ 卡片回写用到的两个抓手：meta（判新）与按键查卡（结论落点）');
store.setMetaValue('prseen:a/b#1', 'sha-1');
check('head.sha 记在 meta 里，重启不丢', store.getMetaValue('prseen:a/b#1') === 'sha-1');
check('按 externalKey 查得到卡', typeof store.getProjectTaskByExternalKey === 'function');

console.log('\n⑨ 合并的 SHA 锁：自动锁在看过的那份上，人拍板不锁（2026-10-25）');
check('自动合并带上判据看下的那个 head SHA', pr.mergeShaFor({ byHuman: false, headSha: 'sha-A' }) === 'sha-A');
check('人点「通过」不带锁：重试不该被陈旧 SHA 永久挡死', pr.mergeShaFor({ byHuman: true, headSha: 'sha-A' }) === null);
check('自动那路拿不到 SHA → 明确失败（不许静默降级成不校验地合）', (() => {
  try {
    pr.mergeShaFor({ byHuman: false, headSha: null });
    return false;
  } catch (e) {
    return /head SHA|停下等人/.test(e.message);
  }
})());
pr.rememberReviewedSha('wf-sha-case', 'sha-REVIEWED');
check('记住的是审阅时的 head（不是合并那一刻重新 fetch 到的）', pr.reviewedShaOf('wf-sha-case') === 'sha-REVIEWED');
check('没记过的实例 → null（自动合并会停下等人，不瞎合）', pr.reviewedShaOf('wf-sha-never') === null);

console.log('\n⑩ PR 交付流程：模板形状 + 动作节点到站真的会跑（2026-10-25）');
prCreate.ensurePrDeliveryTemplate();
const delivery = store.getWorkflowTemplate(prCreate.PR_DELIVERY_TEMPLATE_ID);
const deliveryNodes = JSON.parse(delivery?.nodes ?? '[]');
check('模板建出来了', !!delivery);
check(
  '四个节点：开发完成 / 建 PR / 审阅 / 合并',
  deliveryNodes.map((n) => n.name).join('/') === '开发完成/建 PR/审阅/合并',
  deliveryNodes.map((n) => n.name).join('/'),
);
check(
  '建 PR 与合并都是平台动作（不是聊天任务）',
  deliveryNodes.find((n) => n.id === 'n2')?.action === 'pr-create' &&
    deliveryNodes.find((n) => n.id === 'n4')?.action === 'pr-merge',
);
check('审阅节点**不点名**（派给仓库绑的管理员）', deliveryNodes.find((n) => n.id === 'n3')?.personaId === undefined);
check('审阅节点与「PR 审阅」模板共用同一份提示词', deliveryNodes.find((n) => n.id === 'n3')?.detail === pr.REVIEW_DETAIL);
check('第一次建出来就发布（工作台里点得开）', !!delivery.publishedAt, String(delivery.publishedAt));
check(
  '幂等：再 ensure 一次还是四个节点',
  (prCreate.ensurePrDeliveryTemplate(), JSON.parse(store.getWorkflowTemplate(prCreate.PR_DELIVERY_TEMPLATE_ID).nodes).length === 4),
);

/*
 * 引擎回归：**中间的动作节点过去永远停在「待办」**。
 * 原来 goto 只看 `assigneePersonaId`，而动作节点故意没有经办人；`retryPendingSteps`
 * 也只捞"有经办人"的。于是真实全自动在"审阅 → 合并"这一步断路，只有人点/用例手动 start 才动。
 * 这两条用例就是钉住 2026-10-25 的修复。
 */
store.upsertWorkflowTemplate({
  id: 'smoke-auto-tpl',
  name: '到站自动开跑',
  start: 'a1',
  nodes: [
    { id: 'a1', name: '聊天', approve: 'a2', reject: 'end' },
    { id: 'a2', name: '平台动作', action: 'smoke-auto', approve: 'end', reject: 'end' },
  ],
});
let autoRuns = 0;
wf.registerActionNode('smoke-auto', { run: async () => { autoRuns += 1; } });
const autoRun = wf.startWorkflow({ templateId: 'smoke-auto-tpl', title: '到站自动开跑', autoStart: false });
const autoFirst = store.listWorkflowTasks(autoRun.id)[0];
store.updateWorkflowTask(autoFirst.id, { status: 'review' });
wf.decide(autoRun.id, '通过');
await new Promise((r) => setTimeout(r, 50));
check('流程走到动作节点 → 自己开跑（不再永远停在待办）', autoRuns === 1, `runs=${autoRuns}`);
check('动作节点任务进入「进行中」', store.listWorkflowTasks(autoRun.id).at(-1)?.status === 'doing');

// 节拍那一路：起始就是动作节点、autoStart=false 时，仍要能补跑
store.upsertWorkflowTemplate({
  id: 'smoke-pending-tpl',
  name: '待办动作',
  start: 'a1',
  nodes: [{ id: 'a1', name: '平台动作', action: 'smoke-auto', approve: 'end', reject: 'end' }],
});
const pendingRun = wf.startWorkflow({ templateId: 'smoke-pending-tpl', title: '待办动作', autoStart: false });
const picked = wf.retryPendingSteps();
await new Promise((r) => setTimeout(r, 50)); // handler 是异步调的（见 startCurrentStep 的动作节点分支）
check('30 秒节拍也会捡起没有经办人的动作节点', picked.includes('平台动作') && autoRuns === 2, JSON.stringify({ picked, runs: autoRuns }));
check('那个动作任务已经进入「进行中」', store.listWorkflowTasks(pendingRun.id).at(-1)?.status === 'doing');

console.log('\n⑪ 合并授权按岗位（2026-12-15 用户拍板：仓库管家有合并权）');
const { can } = await import('./roles.mjs');
check('仓库管家有 repo.merge', can({ roleKey: 'repo-keeper' }, 'repo.merge') === true);
check('研发工程师没有 repo.merge', can({ roleKey: 'dev' }, 'repo.merge') === false);
check('项目经理没有 repo.merge', can({ roleKey: 'pm' }, 'repo.merge') === false);
check('没绑管家、也没开 autoMerge → 不合（can(null) 为假）', can(null, 'repo.merge') === false);
/* 仓库关了检查门槛（requireGate=0）时，checks=none 不再当"没绿"拦住；pending / failure 照拦 */
check('检查门槛关掉：none 可过', pr.evaluateGates({ verdict: 'worth', checksState: 'none', files: okFiles, requireGate: false }).pass === true);
check('检查门槛关掉：pending 仍拦', pr.evaluateGates({ verdict: 'worth', checksState: 'pending', files: okFiles, requireGate: false }).pass === false);
check('检查门槛关掉：failure 仍拦', pr.evaluateGates({ verdict: 'worth', checksState: 'failure', files: okFiles, requireGate: false }).pass === false);
check('默认（不传 requireGate）仍按"没绿不算过"', pr.evaluateGates({ verdict: 'worth', checksState: 'none', files: okFiles }).pass === false);

console.log(`\n${failed ? `✗ ${failed} 项没过` : '✓ 全部通过'}`);
process.exit(failed ? 1 : 0);
