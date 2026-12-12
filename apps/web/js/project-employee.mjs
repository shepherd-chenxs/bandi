/* project-employee.mjs —— 点左栏那位数字员工，右栏该开哪一段会话（纯函数，无 DOM、无 import）。
 *
 * 2026-12-11 实报（「现在是嘉辉，点击张坤，期望显示张坤最近的一次会话，结果新开了一个空白会话」）：
 * 左栏叶子行从「会话」改成「数字员工」之后，判定顺序把**空壳**排在了**最近一段**前面 ——
 * 只要这个项目下还躺着一只早先点出来的空壳（`messageCount=0`），点谁都会进那只空壳，
 * 真正最近聊过的那段反被跳过。空壳只是「别重复建空壳」的复用目标，不能盖过真会话。
 *
 * 判定顺序（后一条只在前一条没有时生效）：
 *   ① 这个人**在这个项目下**最近一段**真聊过**的直聊（有消息，或正在跑）；
 *   ② 本项目下这个人的会话都没聊过 → 复用本项目下的空壳，别再建一段；
 *   ③ 都没有 → null，调用方新建一段挂到点中的项目下。
 *
 * ① 与 ② 都必须按项目筛（2026-12-12 实报：瑞福吉项目里点嘉辉，右侧出现的是
 * 别的项目的聊天记录）。会话归属于它创建时所在的项目；同一个人在另一个项目里的
 * 历史不能被借过来 —— 否则"点项目里的员工"看到的不是这个项目的事。
 *
 * 为什么抽成模块：这里没有 DOM、没有 import，`tools/smoke-project-employee.mjs` 能直接用
 * node 跑（夹具就是实报那份数据：一段有内容的 + 一只更早的空壳），不用起服务、不用浏览器。
 */

/** 排序口径：更新时间新的在前（ISO 字符串直接比大小，和 projects.mjs 的 `pjNewer` 一致） */
const newerFirst = (a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? ''));

/** 这个人的一段直聊 —— 群会话 / 工单会话不算"他"的会话 */
const hisDirect = (c, personaId) => c?.kind === 'direct' && !c.hiddenAt && c.personaId === personaId;

/** 会话归属的项目；未归属（老数据）统一按 null 比较 */
const inProject = (c, projectId) => (c?.projectId ?? null) === (projectId ?? null);

/** 真聊过：有消息，或者正在跑（0 条消息但 status=running 是真会话，不是占位空壳） */
const talked = (c) => (c.messageCount ?? 0) > 0 || c.status === 'running';

/**
 * @param {Array} conversations `/api/state` 里那份 `S.conversations`
 * @param {{ projectId?: string|null, personaId: string }} who 点中的那一行
 * @returns {object|null} 该开的会话；null = 一段都没有，调用方新建
 */
export function pickEmployeeConversation(conversations, { projectId = null, personaId } = {}) {
  const mine = (conversations ?? []).filter((c) => hisDirect(c, personaId) && inProject(c, projectId));
  const latest = mine.filter(talked).sort(newerFirst)[0];
  if (latest) return latest;
  return mine.filter((c) => !talked(c)).sort(newerFirst)[0] ?? null;
}
