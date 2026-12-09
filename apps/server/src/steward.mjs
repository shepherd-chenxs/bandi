/**
 * 系统管家「克劳德」（原名张三）的**首轮简报**（2026-12-06 起只留这一段）。
 *
 * 他已 2026-12-06 从「内置员工」并入专家库（experts.mjs 的 zhangsan 包）：
 * 他的 id / 名字 / 岗位 / 指令 / 头像 / 技能全部由专家包单点定义；首次默认添加、
 * 存量 id 迁移、启动同步、解聘都在 experts.mjs 一条链里。本文件不再 seed、不再 sync、
 * 不再锁身份 —— 一个人只由一套规矩管。
 *
 * 这里只剩两样「派活时按人取的上下文」，都是为了别处不用再写死一份字符串：
 *   · STEWARD_ID / STEWARD_INSTRUCTIONS —— 从专家包转出（dispatch / feishu / 验收用例在用）；
 *   · stewardBrief() —— 首轮注入的「这台机器现在什么样」，现取不缓存，只给克劳德。
 */
import path from 'node:path';
import { dataDir, dbPath, port, repoRoot } from './config.mjs';
import * as store from './store.mjs';
import { getExpert } from './experts.mjs';

/** 张三的 persona id —— 唯一真源在专家包，别再另写一份 */
export const STEWARD_ID = getExpert('zhangsan').id;

/** 张三的出厂指令（验收用例拿它核对身份卡的长度与措辞） */
export const STEWARD_INSTRUCTIONS = getExpert('zhangsan').instructions;

/**
 * 首轮注入的「机器现状」。
 *
 * 为什么要现取、不写死在指令里：端口、数据目录、员工数**每次启动都可能不一样**
 * （`BANDI_DATA` / `BANDI_PORT` 一改就全变），写死一份等于教他说错话。
 * 也要在他第一次开口时就在手上 —— 否则他的第一句永远是「让我先查一下」。
 */
export function stewardBrief() {
  const personas = store.listPersonas();
  const runs = store.listWorkflowRuns();
  const running = runs.filter((r) => r.status === 'doing').length;
  const base = `http://127.0.0.1:${port}`;

  return [
    '【这台机器的现状 · 服务启动那一刻取的，别凭印象猜】',
    `- 服务地址：${base}（只监听本机）`,
    `- 平台根（代码 + 技能库 skills/）：${repoRoot}`,
    `- 数据目录：${dataDir}`,
    `  · 数据库 ${dbPath}`,
    `  · 服务日志 ${path.join(dataDir, 'server.log')}（控制面写的那份，不一定存在）`,
    `- 现有数字员工 ${personas.length} 个、流程实例 ${runs.length} 条（其中 ${running} 条在跑）`,
    `- 查全局：curl -s --noproxy "*" ${base}/api/state`,
    '- 本机装了全局代理的话，调回环地址**必须**带 `--noproxy "*"`，否则会拿到 502，别误判成服务挂了。',
    '- 这几行是给你自己定位用的，除非他问，不要在回复里背出来。',
  ].join('\n');
}
