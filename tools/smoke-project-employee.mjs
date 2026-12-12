#!/usr/bin/env node
/**
 * 「点左栏那位数字员工，该开哪一段会话」的纯函数验收（2026-12-11 实报后加）。
 *
 * 实报：雇主正看着嘉辉，点左栏的张坤，期望看到张坤**最近的一次会话**，
 * 结果进了一段空白 —— 左栏叶子行改成"数字员工"之后，空壳（点了没说话、
 * `messageCount=0`）被排在"最近一段"前面，只要项目下躺着一只旧空壳，点谁都是空白。
 *
 * 夹具就是实报那份数据（张坤在班底：一只 08:05 的空壳 + 15:15 还在跑的那段）：
 *   ① 有内容的那段最近 → 开它，不碰空壳；
 *   ② 空壳比真会话还新 → 仍开真会话（空壳不算"最近的一次会话"）；
 *   ③ 一段都没聊过 → 复用本项目空壳（最新的那只），别的项目的空壳不借；
 *   ④ 连空壳都没有 → null（调用方新建，挂到点中的项目下）；
 *   ⑤ 只认这个人的直聊（别人的 / 群 / 工单 / 已隐藏 / 别人项目的空壳都不算）；
 *   ⑥ 会话跟项目挂钩：别的项目里有更新的真会话也不借，只开本项目那段（2026-12-12 实报）。
 *
 * 纯逻辑、无 DOM：node tools/smoke-project-employee.mjs
 */
import { pickEmployeeConversation } from '../apps/web/js/project-employee.mjs';

let failed = 0;
const check = (label, ok, detail = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${detail ? ' — ' + detail : ''}`);
  if (!ok) failed += 1;
};

const PROJ = 'pj-f36e344b';      // 班底
const OTHER = 'pj-a8290cd7';     // 宝螺
const ZK = 'p-expert-zhangkun';  // 张坤
const JH = 'p-expert-jiahui';    // 嘉辉

/** 会话行的形状与 `/api/state` 一致（只留判定读到的字段） */
const conv = (id, o = {}) => ({
  id,
  kind: 'direct',
  personaId: ZK,
  projectId: PROJ,
  hiddenAt: null,
  status: 'done',
  messageCount: 0,
  updatedAt: '2026-12-11T00:00:00.000Z',
  ...o,
});

/* 实报那份数据（取自 /api/state）：空壳比有内容的都早 */
const live = [
  conv('c-096313ac', { messageCount: 5, status: 'running', updatedAt: '2026-12-11T15:15:07.811Z' }),
  conv('c-704ed122', { messageCount: 4, status: 'stopped', updatedAt: '2026-12-11T12:57:07.803Z' }),
  conv('c-10d66d7c', { messageCount: 2, updatedAt: '2026-12-11T11:31:48.732Z' }),
  conv('c-fe2f8ae4', { messageCount: 0, status: 'pending', updatedAt: '2026-12-11T08:05:30.051Z' }),
  conv('c-cc890013', { messageCount: 10, updatedAt: '2026-12-11T06:26:45.181Z' }),
  conv('c-c54d5976', { personaId: JH, messageCount: 2, updatedAt: '2026-12-11T13:00:23.193Z' }),
  conv('c-72fbe66e', { kind: 'group', personaId: '', messageCount: 55, updatedAt: '2026-12-11T10:04:14.887Z' }),
  conv('c-3ef44741', { kind: 'exec', personaId: JH, messageCount: 4, updatedAt: '2026-12-11T09:55:59.799Z' }),
].sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))); // 接口就是倒序给的

/** 改一条的副本，方便造"更早/更新"的夹具 */
const withAt = (list, id, updatedAt) => list.map((c) => (c.id === id ? { ...c, updatedAt } : c));

/* ---------------------------------------------- ① 实报：有内容的那段最近 */
console.log('\n① 实报那份数据：张坤在班底，点他 → 有内容且最新的 c-096313ac（不是空壳 c-fe2f8ae4）');

const p1 = pickEmployeeConversation(live, { projectId: PROJ, personaId: ZK });
check('开到 c-096313ac', p1?.id === 'c-096313ac', p1?.id);
check('不是那只空壳', p1?.id !== 'c-fe2f8ae4', p1?.id);
check('不是嘉辉的会话', p1?.personaId === ZK, p1?.personaId);

/* ---------------------------------------------- ② 空壳比真会话还新 */
console.log('\n② 空壳比真会话还新（刚点出来没说话）：仍开真会话，空壳不许盖过它');

const shellNewer = withAt(live, 'c-fe2f8ae4', '2026-12-11T16:30:00.000Z');
const p2 = pickEmployeeConversation(shellNewer, { projectId: PROJ, personaId: ZK });
check('开到 c-096313ac（空壳是 16:30 也不选）', p2?.id === 'c-096313ac', p2?.id);

/* ---------------------------------------------- ③ 一段都没聊过 → 复用本项目空壳 */
console.log('\n③ 一段都没聊过：复用**本项目**的空壳（有多只取最新的），别的项目的空壳不借');

const onlyShells = [
  conv('c-new-shell', { messageCount: 0, updatedAt: '2026-12-11T14:30:00.000Z' }),
  conv('c-old-shell', { messageCount: 0, updatedAt: '2026-12-11T08:05:30.051Z' }),
  conv('c-other-proj-shell', { projectId: OTHER, messageCount: 0, updatedAt: '2026-12-11T15:00:00.000Z' }),
];
const p3 = pickEmployeeConversation(onlyShells, { projectId: PROJ, personaId: ZK });
check('取本项目最新的空壳 c-new-shell', p3?.id === 'c-new-shell', p3?.id);
const p3b = pickEmployeeConversation(onlyShells, { projectId: OTHER, personaId: ZK });
check('点宝螺那一行 → 取宝螺的空壳 c-other-proj-shell', p3b?.id === 'c-other-proj-shell', p3b?.id);

/* ---------------------------------------------- ④ 连空壳都没有 → null */
console.log('\n④ 项目下没有这个人的空壳：返回 null（调用方新建，挂到点中的项目下）');

const p4 = pickEmployeeConversation([conv('c-other-proj-shell', { projectId: OTHER })], { projectId: PROJ, personaId: ZK });
check('另一个项目只有空壳 → null（不在别的项目里开空白）', p4 === null, String(p4));
check('空列表 → null', pickEmployeeConversation([], { projectId: PROJ, personaId: ZK }) === null);
check('会话清单缺失 → null（不炸）', pickEmployeeConversation(undefined, { projectId: PROJ, personaId: ZK }) === null);

/* ---------------------------------------------- ⑤ 只认这个人的直聊 */
console.log('\n⑤ 别人的 / 群 / 工单 / 已隐藏 / 0 条但正在跑 —— 判定边界');

const mixed = [
  conv('c-jiahui', { personaId: JH, messageCount: 9, updatedAt: '2026-12-11T15:40:00.000Z' }),
  conv('c-group', { kind: 'group', personaId: '', messageCount: 55, updatedAt: '2026-12-11T15:30:00.000Z' }),
  conv('c-exec', { kind: 'exec', personaId: ZK, messageCount: 4, updatedAt: '2026-12-11T15:20:00.000Z' }),
  conv('c-hidden', { hiddenAt: '2026-12-11T15:10:00.000Z', messageCount: 3, updatedAt: '2026-12-11T15:10:00.000Z' }),
  conv('c-running-shell', { messageCount: 0, status: 'running', updatedAt: '2026-12-11T15:05:00.000Z' }),
  conv('c-shell', { messageCount: 0, updatedAt: '2026-12-11T08:05:30.051Z' }),
];
const p5 = pickEmployeeConversation(mixed, { projectId: PROJ, personaId: ZK });
check('别人的 9 条 / 群 55 条 / 工单 / 已隐藏 都不算', p5?.id === 'c-running-shell', p5?.id);
check('0 条但 status=running 算真会话（正在跑的不是空壳）', p5?.status === 'running', p5?.status);

/* ---------------------------------------------- ⑥ 会话跟项目挂钩 */
console.log('\n⑥ 同一个人在别的项目里有更新的会话：不借，只开本项目那段');

const crossProject = [
  conv('c-other-newer', { projectId: OTHER, messageCount: 7, updatedAt: '2026-12-12T09:00:00.000Z' }),
  conv('c-here-older', { projectId: PROJ, messageCount: 3, updatedAt: '2026-12-11T09:00:00.000Z' }),
];
const p6 = pickEmployeeConversation(crossProject, { projectId: PROJ, personaId: ZK });
check('开本项目那段 c-here-older，不串到别的项目', p6?.id === 'c-here-older', p6?.id);
const p6b = pickEmployeeConversation(crossProject, { projectId: OTHER, personaId: ZK });
check('点别的项目那一行 → 开那个项目那段', p6b?.id === 'c-other-newer', p6b?.id);
const p6c = pickEmployeeConversation(
  [conv('c-other-only', { projectId: OTHER, messageCount: 7 })],
  { projectId: PROJ, personaId: ZK },
);
check('本项目一段都没有 → null（不借别的项目，调用方在本项目新建）', p6c === null, String(p6c));

/* ---------------------------------------------- ⑦ 排序不改调用方的数组 */
console.log('\n⑦ 纯函数：不改入参数组的顺序');

const before = live.map((c) => c.id).join(',');
pickEmployeeConversation(live, { projectId: PROJ, personaId: ZK });
check('S.conversations 的顺序没被动过', live.map((c) => c.id).join(',') === before);

console.log(failed === 0 ? '\n全过' : `\n${failed} 项未过`);
process.exit(failed === 0 ? 0 : 1);
