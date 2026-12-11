/**
 * 任务卡「运行结束」后状态怎么收（2026-10-17 建；2026-10-24 状态重设计；2026-11-09 P4 交付声明）。
 *
 * 落点口径（2026-10-24 定稿 / 2026-11-09 补「交付声明」，与流程步骤同一套）：
 *   · 跑完 + 回话首行/末行 `[完成]`          → **待验收**（等经办人验收结果）
 *   · 跑完 + 回话首行/末行 `[受阻] 原因`     → **已阻塞**（等人拍板；员工自己说没干成）
 *   · 跑完 + 没有标记 / 空回话 / 纯空白     → **已阻塞**（没交回可验收的结论）
 *     —— 为什么不再进「待验收」：进程正常退出（exit 0）只说明它跑完了，不说明活干成了。
 *        pt-a6841a5b/r-551f01e3 就是正常退出 + 空回话被自动推进「待验收」，
 *        等于平台替员工宣布交付、替雇主宣布验收通过（用户原话：「这是糊弄用户」）。
 *   · 人停的            → **已阻塞**（等人决定下一步）
 *   · 跑挂了            → **失败**（技术上失败，跟流程跑挂同一落点，可重跑）
 *   · **绝不回「待办」** —— 有些待办会被自动重新派活，失败一次再派一次 → 死循环
 *     （「失败」「已阻塞」都不会被自动重派：重派只认「待办」+ queuedAt）
 *   · 人已经手动改过状态（比如直接拖到「已完成」）→ **不覆盖**（卡的状态是人的指令）
 *
 * 这个收尾挂在 `runs.onRunFinish` 上（finish() 是所有运行的唯一终点），本用例直接调那个函数。
 * `run` 对象从 P4 起带 `finalText`（员工最终回话）—— 判交付声明看它第一个/最后一个非空行。
 * 跑法：node apps/server/src/smoke-task-run-sync.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bandi-task-run-'));
process.env.BANDI_DATA = tmp;
process.env.BANDI_DB = path.join(tmp, 'bandi.db');

// ⚠️ 必须在设好环境变量之后再 import（config 在模块加载时读）
const store = await import('./store.mjs');
const pt = await import('./project-tasks.mjs');
const status = await import('./store/status.mjs');

let failed = 0;
const check = (label, ok, detail = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${detail ? ' — ' + detail : ''}`);
  if (!ok) failed += 1;
};

const project = store.listProjects()[0];

/** 造一张"正在跑"的卡，并把它和某个 runId 绑上 */
function makeRunningCard(title, runId) {
  const row = store.createProjectTask({ projectId: project.id, title, status: 'doing' });
  store.updateProjectTask(row.id, { runId });
  return store.getProjectTask(row.id);
}

console.log('① 人把运行停掉 → 卡进「已阻塞」（不是待办）');
const a = makeRunningCard('人停的活', 'r-stopped');
pt.onTaskRunFinished({ id: 'r-stopped', status: 'stopped' });
const a2 = store.getProjectTask(a.id);
check('状态 = 已阻塞', a2.status === 'blocked', a2.status);
check('描述里留了收尾说明', /\n\[运行结束\]/.test(a2.description) && a2.description.includes('停'), JSON.stringify(a2.description));
check('没有回「待办」（那会被自动重新派活 → 死循环）', a2.status !== 'todo');

console.log('\n② 跑挂了 → 失败（跟流程跑挂同一落点），并带上失败原因');
const b = makeRunningCard('跑挂的活', 'r-failed');
pt.onTaskRunFinished({ id: 'r-failed', status: 'failed', error: '起不来：spawn ENOENT\nmore lines' });
const b2 = store.getProjectTask(b.id);
check('状态 = 失败', b2.status === 'failed', b2.status);
check('原因只取第一行（不把整段 stderr 灌进卡片）', b2.description.includes('spawn ENOENT') && !b2.description.includes('more lines'));

console.log('\n③ 跑完 ≠ 干完了：只认回话首行/末行的 [完成] / [受阻]');
const c = makeRunningCard('跑完的活', 'r-done');
pt.onTaskRunFinished({
  id: 'r-done',
  status: 'done',
  finalText: '[完成] 部署完成：服务已起在 127.0.0.1:3000，healthz 返回 200。',
});
const c2 = store.getProjectTask(c.id);
check('完成 + 第一行 [完成] → 待验收', c2.status === 'review', c2.status);

// 员工自己说"没干成" → 平台必须按受阻落，不能因为进程正常退出就放行
const cBlocked = makeRunningCard('被安全策略挡住的活', 'r-blocked');
pt.onTaskRunFinished({
  id: 'r-blocked',
  status: 'done',
  finalText: '[受阻] SSH 被安全策略挡住：10.0.0.8 连不上，需要你批密钥或改端口。\n\n部署命令已备好，批了我再跑。',
});
const cBlocked2 = store.getProjectTask(cBlocked.id);
check('完成 + 第一行 [受阻] → 已阻塞（不是待验收）', cBlocked2.status === 'blocked', cBlocked2.status);
check('描述里写明"员工自报受阻"（平台不替他宣布干完了）',
  /受阻/.test(cBlocked2.description) && !/等你验收/.test(cBlocked2.description), JSON.stringify(cBlocked2.description));
check('受阻原因带进卡描述（看板一眼知道卡在哪，不用翻会话）',
  /\[受阻\]）：/.test(cBlocked2.description) && cBlocked2.description.includes('SSH'), JSON.stringify(cBlocked2.description));

// P5：标记也可以放最后一行（问答题第一行留给答案）—— 原因要取末行那句，不能拿答案首行充数
const cBlockedLast = makeRunningCard('末行报受阻的活', 'r-blocked-last');
pt.onTaskRunFinished({
  id: 'r-blocked-last',
  status: 'done',
  finalText: '现状：服务器能连上，但生产库写权限没批。\n\n[受阻] 需要你批生产库写权限',
});
const cBlockedLast2 = store.getProjectTask(cBlockedLast.id);
check('完成 + 末行 [受阻] → 已阻塞', cBlockedLast2.status === 'blocked', cBlockedLast2.status);
check('末行受阻：原因取末行那句（不是答案首行）',
  /\[受阻\]）：/.test(cBlockedLast2.description) && cBlockedLast2.description.includes('生产库写权限') &&
    !cBlockedLast2.description.includes('现状：服务器能连上'), JSON.stringify(cBlockedLast2.description));

// 空回话：运行结束但一个字没交回 —— 这正是事故形态，必须如实写清楚
const cEmpty = makeRunningCard('空回话的活', 'r-empty');
pt.onTaskRunFinished({ id: 'r-empty', status: 'done', finalText: '' });
const cEmpty2 = store.getProjectTask(cEmpty.id);
check('完成 + 空回话 → 已阻塞（没交回可验收的结论）', cEmpty2.status === 'blocked', cEmpty2.status);
check('空回话的描述写明「没有交回可验收的结论」/「没有回话」',
  /(没有|没)交回可验收的结论|(没有|没)回话/.test(cEmpty2.description), JSON.stringify(cEmpty2.description));
check('空回话不再写「跑完了，等你验收」', !cEmpty2.description.includes('跑完了，等你验收'), JSON.stringify(cEmpty2.description));

// 纯空白 = 同样什么都没交回（"\n\n\n" 不是回话）
const cBlank = makeRunningCard('纯空白的活', 'r-blank');
pt.onTaskRunFinished({ id: 'r-blank', status: 'done', finalText: '\n\n\n' });
const cBlank2 = store.getProjectTask(cBlank.id);
check('完成 + 纯空白（\\n\\n\\n）→ 已阻塞', cBlank2.status === 'blocked', cBlank2.status);
check('纯空白不算 [完成]（没有回话就不进待验收）',
  !cBlank2.description.includes('跑完了，等你验收') && cBlank2.status !== 'review', JSON.stringify(cBlank2.description));

// 说了"已改好"但没写标记：平台不知道这算不算交回结论 → 不许替员工猜成待验收
const cNoMark = makeRunningCard('没写标记的活', 'r-nomark');
pt.onTaskRunFinished({ id: 'r-nomark', status: 'done', finalText: '已改好，但 Next: 还要等部署审批。' });
const cNoMark2 = store.getProjectTask(cNoMark.id);
check('完成 + 没有标记（哪怕写了「已改好」）→ 已阻塞', cNoMark2.status === 'blocked', cNoMark2.status);
check('没标记的描述如实写「没有交回可验收的结论」',
  /(没有|没)交回可验收的结论/.test(cNoMark2.description), JSON.stringify(cNoMark2.description));
check('没标记的描述也不再出现「跑完了，等你验收」',
  !cNoMark2.description.includes('跑完了，等你验收'), JSON.stringify(cNoMark2.description));

// P5（2026-11-09）：问答题的第一行要留给答案，交付标记放**最后一行** —— 两处都认。
const cLastLine = makeRunningCard('标记在最后一行的活', 'r-last-line');
pt.onTaskRunFinished({ id: 'r-last-line', status: 'done', finalText: '权限归平台，不归员工。\n\n依据：…\n\n[完成]' });
const cLastLine2 = store.getProjectTask(cLastLine.id);
check('标记放最后一行 → 待验收（问答类交付）', cLastLine2.status === 'review', cLastLine2.status);

// 正文里提到 [完成]（标记后面跟正文，不是整行）不算
const cMidLine = makeRunningCard('标记在正文中间的活', 'r-mid-line');
pt.onTaskRunFinished({ id: 'r-mid-line', status: 'done', finalText: '部署做了一半。\n[完成] 这句是正文里顺手写的\n还没做完，等你拍板' });
const cMidLine2 = store.getProjectTask(cMidLine.id);
check('标记混在正文行里（[完成]+正文）→ 不算交付', cMidLine2.status === 'blocked', cMidLine2.status);

// 2026-11-12 实报（pt-aebb66e2）：标记**单独成行**、后面还列明细 → 算交付
const cDoneLine = makeRunningCard('完成标记单独一行的活', 'r-done-line');
pt.onTaskRunFinished({
  id: 'r-done-line',
  status: 'done',
  finalText: 'Backend healthy, login flow works.\n\n[完成]\n\n- 修 SQL：19 值→20 列不匹配，已改用显式列名\n- 执行结果：菜单 120/1060-1064 与 role_menu 授权已进库',
});
const cDoneLine2 = store.getProjectTask(cDoneLine.id);
check('完成标记单独一行（后面还有明细）→ 待验收', cDoneLine2.status === 'review', cDoneLine2.status);

console.log('\n④ 人已经手动改过 → 不许覆盖（卡的状态是人的指令）');
const d = makeRunningCard('人已经拖走的活', 'r-moved');
store.updateProjectTask(d.id, { status: 'done' });
pt.onTaskRunFinished({ id: 'r-moved', status: 'stopped' });
check('还是「已完成」', store.getProjectTask(d.id).status === 'done', store.getProjectTask(d.id).status);

console.log('\n⑤ 对不上的 runId / 已经收过尾的卡 → 什么都不做');
pt.onTaskRunFinished({ id: 'r-不存在', status: 'stopped' });
pt.onTaskRunFinished({ id: 'r-done', status: 'done', finalText: '[完成] 再声明一次' }); // 第二次
check('未知 run 不炸', true);
// 卡已经是「待验收」，第二次收尾必须直接返回 —— 描述里的 [运行结束] 不能被堆成两段
const finishMarks = (store.getProjectTask(c.id).description.match(/\[运行结束\]/g) ?? []).length;
check('重复收尾不会把描述越堆越长', finishMarks === 1, String(finishMarks));

console.log('\n⑥ 空回话的显示口径（2026-11-11 实报：空白气泡 + 会话还写着「完成」）');
check('完成 + 空回话 → 会话状态落「已阻塞」', status.conversationStatusFor('done', '') === 'blocked', status.conversationStatusFor('done', ''));
check('完成 + 纯空白（\\n\\n\\n）→ 会话状态落「已阻塞」', status.conversationStatusFor('done', '\n\n\n') === 'blocked');
check('完成 + 有回话 → 仍是「完成」', status.conversationStatusFor('done', '好了') === 'done');
check('人停的 / 失败的 → 原样（不改成阻塞）', status.conversationStatusFor('stopped', '') === 'stopped' && status.conversationStatusFor('failed', '') === 'failed');
check('空回话占位文案带「没有回话」', String(status.EMPTY_REPLY_TEXT).includes('没有回话'));

console.log('\n⑦ 被时间上限掐的：说清"跑了多久就收了"，别写成"没交回结论"（2026-11-19 实报 pt-a0d785d8）');
const cBudget = makeRunningCard('到点上收的活', 'r-budget');
pt.onTaskRunFinished({
  id: 'r-budget',
  status: 'done',
  finalText: 'Let me look at the dispatch module.\n\n（这一轮有 2 分钟没有进展（进程没动静了），我先停在这儿 —— 回一句「继续」，我接着原来的会话往下做，之前做的不用重来。）',
  usageRecord: { limitHit: 'idle', idleMs: 120000, toolCalls: 33 },
});
const cBudget2 = store.getProjectTask(cBudget.id);
check('状态仍是已阻塞（不许自己跳待验收）', cBudget2.status === 'blocked', cBudget2.status);
check('说明写了多久没动静（不是"跑太久"）', /有 2 分钟没有任何进展就收了/.test(cBudget2.description), JSON.stringify(cBudget2.description.slice(-130)));
check('说明不许说成"活太长被砍"', !/跑了 2 分钟/.test(cBudget2.description), JSON.stringify(cBudget2.description.slice(-130)));
check('说明给了下一步（再派一次 / 回一句「继续」）', /再派一次/.test(cBudget2.description), JSON.stringify(cBudget2.description.slice(-60)));
check('不再写"没有交回可验收的结论"（那不是实情）',
  !/没有交回可验收的结论/.test(cBudget2.description), JSON.stringify(cBudget2.description.slice(-80)));

/*
 * ⑧ 2026-11-19 实报（用户截图）：卡第二次到「已阻塞」，回执与第一次**逐字相同** —— 唤醒 PM 的
 * silent 消息一模一样，模型判定"平台把上一条重发了"，回一句"我上次已处理"就收工：卡明明还挂
 * 「已阻塞」，PM 却对雇主说"已重新开跑，在等他补交证据"。
 * 修法：每条回执带本轮指纹（第 N 轮 / 起跑→收尾 / 时长 / runId），两轮字面必须不同。
 */
console.log('\n⑧ 第二次到同一状态：回执必须带本轮指纹（不许和上一条逐字一样）');
const pmPersona = store.createPersona({ name: '回执测试PM', role: '项目经理', roleKey: 'pm' });
const roundCard = store.createProjectTask({
  projectId: project.id,
  title: '回执轮次的卡',
  status: 'blocked',
  creatorConvId: null,
});
// 一卡一会话（exec 会话，execScope = task:<卡id>）—— 轮次就是在这里数出来的
const execConv = store.ensureExecConversation({
  personaId: pmPersona.id,
  scope: `task:${roundCard.id}`,
  title: '任务 · 回执轮次',
  projectId: project.id,
});
const run1 = store.createRun({ conversationId: execConv.id, runtime: 'codex', personaId: pmPersona.id });
store.finishRun(run1.id, { status: 'done' });
const run2 = store.createRun({ conversationId: execConv.id, runtime: 'codex', personaId: pmPersona.id });
store.finishRun(run2.id, { status: 'done' });

const why = '跑完了，但没有交回可验收的结论（没写 [完成]，也没写 [受阻]）—— 卡停在「已阻塞」';
const text1 = pt.cardReceiptText({
  task: { ...roundCard, conversationId: execConv.id, runId: run1.id },
  personaName: '贺韬',
  why,
});
const text2 = pt.cardReceiptText({
  task: { ...roundCard, conversationId: execConv.id, runId: run2.id },
  personaName: '贺韬',
  why,
});
check('第一轮回执带「第 1 轮」', /【卡片回执 · 第 1 轮】/.test(text1), text1.slice(0, 60));
check('第二轮回执带「第 2 轮」', /【卡片回执 · 第 2 轮】/.test(text2), text2.slice(0, 60));
check('两轮回执不是同一段字（这是这次的病根）', text1 !== text2);
check('带本轮的 runId（能对上台账）', text1.includes(run1.id) && text2.includes(run2.id));
check('带起跑 → 收尾时刻', /\d\d:\d\d → \d\d:\d\d/.test(text2), text2.match(/（这一轮[^）]*）/)?.[0] ?? '');
check('第二轮明说"不是重发"', /不是上一条回执的重发/.test(text2));
// 待验收是好事，措辞不能照抄"又停在这里"（2026-11-19 实跑：报「待验收」写成"又停在这里"像又出事了）
const textReview = pt.cardReceiptText({
  task: { ...roundCard, status: 'review', conversationId: execConv.id, runId: run2.id },
  personaName: '贺韬',
  why: '跑完了，员工回报完成（[完成]），等你验收',
});
check('待验收态写"交回的结果"，不写"又停在这里"',
  /交回的结果/.test(textReview) && !/又停在这里/.test(textReview), textReview.match(/⚠️[^：]*/)?.[0] ?? '');
check('第一轮不说"重发"（没跑过第二轮，别添乱）', !/重发/.test(text1));
check('群卡（一卡一会话不成立）不瞎数轮次', (() => {
  const t = pt.cardReceiptText({
    task: { ...roundCard, conversationId: null, runId: run1.id },
    personaName: '贺韬',
    why,
  });
  return /【卡片回执】/.test(t) && !/第 \d+ 轮/.test(t);
})());

/*
 * ⑨ 2026-12-10 实报：嘉辉做完、卡已经是「待验收」，群里却没有「@贺韬 请验收」。
 * 病根：那一轮不是 `startProjectTask` 起的（退回后经队列/续跑进来），卡的 `runId` 是空的 →
 * 收尾钩子按 runId 找不到卡，整段 return（既不补交代，也不发回执）。
 * 兜底：用运行所在工单会话的 execScope（`task:<卡id>`）反查。
 */
console.log('\n⑨ runId 没落到卡上：靠工单会话的 execScope 反查，照样补交代');
const orphanCard = store.createProjectTask({ projectId: project.id, title: '没绑 runId 的卡', status: 'review' });
store.updateProjectTask(orphanCard.id, { statusAt: new Date().toISOString() });
const orphanConv = store.ensureExecConversation({
  personaId: pmPersona.id,
  scope: `task:${orphanCard.id}`,
  title: '任务 · 没绑 runId 的卡',
  projectId: project.id,
});
pt.onTaskRunFinished({
  id: 'r-orphan-run',
  status: 'done',
  finalText: '',
  conversationId: orphanConv.id,
  startedAt: new Date(Date.now() - 60000).toISOString(),
}, { notify: false });
const orphanAfter = store.getProjectTask(orphanCard.id);
check('按会话反查到卡，状态仍是「待验收」', orphanAfter.status === 'review', orphanAfter.status);
check('补上了「[运行结束]」交代', /\[运行结束\]/.test(orphanAfter.description ?? ''), JSON.stringify((orphanAfter.description ?? '').slice(-40)));

try {
  fs.rmSync(tmp, { recursive: true, force: true });
} catch {
  /* 删不掉就算了 */
}
console.log(`\n结论：${failed ? `有 ${failed} 项没通过` : '全通过'}`);
process.exit(failed ? 1 : 0);
