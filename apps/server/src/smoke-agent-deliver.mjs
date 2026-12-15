/**
 * **交付动作**的验收（2026-11-19）。
 *
 * 病根：agent 是"发文本命令"型，一串确定性的运维流程要拆成 6 条命令 = 6 次模型往返，
 * 每次 40–60 秒；实报 r-4c85d92c 一整轮 15 分钟里 6 分钟是纯等待，命令本身只跑 6 秒。
 * 修法不是催它快点，是**平台提供动作**：一条命令做完一串，只回结论不回日志。
 *
 * 钉住四件事：
 *   ① 两条动作登记在路由表里、运行钥匙可达、带人话 call（能力清单只读这张表）；
 *   ② 权限位 `repo.deliver` 给研发与仓库管家 —— 不是人人能把东西推上去；
 *   ③ 能力清单注入文本里**真的出现**这两条（登记了但没注入 = 它还是不知道有通道）；
 *   ④ 交付**只到 PR 为止**；合并是审阅流程按仓库管家权限做的另一件事，不经交付通道。
 *
 * node apps/server/src/smoke-agent-deliver.mjs
 */
import fs from 'node:fs';
import { ROUTES } from './security/route-policy.mjs';
import { ROLES, PERMISSIONS } from './roles.mjs';
import { runCredentialBrief, capabilityRouteIds } from './capabilities.mjs';

let failed = 0;
const check = (label, ok, detail = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${detail ? ' — ' + detail : ''}`);
  if (!ok) failed += 1;
};

const byId = (id) => ROUTES.find((r) => r.id === id);
const src = fs.readFileSync(new URL('./routes/agent-deliver.mjs', import.meta.url), 'utf8');

console.log('① 两条动作登记齐全（运行钥匙可达，且带人话 call）');
for (const id of ['agent.gate', 'agent.deliver']) {
  const r = byId(id);
  check(`${id} 已登记`, !!r);
  check(`${id} 是 POST`, !!r && r.m.includes('POST'));
  check(`${id} 对运行钥匙开放`, !!r && r.run === true);
  check(`${id} 有 call 文案`, !!r && typeof r.call === 'string' && r.call.includes('/api/'));
  check(`${id} 有 note`, !!r && typeof r.note === 'string' && r.note.length > 10);
}

console.log('\n② 交付权给研发与仓库管家，合并权只给仓库管家');
check('权限表里有 repo.deliver', Object.prototype.hasOwnProperty.call(PERMISSIONS, 'repo.deliver'));
check('权限表里有 repo.merge', Object.prototype.hasOwnProperty.call(PERMISSIONS, 'repo.merge'));
const keeper = ROLES.find((r) => r.key === 'repo-keeper');
const pm = ROLES.find((r) => r.key === 'pm');
const dev = ROLES.find((r) => r.key === 'dev');
check('仓库管家有 repo.deliver', !!keeper && keeper.permissions.includes('repo.deliver'));
check('仓库管家有 repo.merge', !!keeper && keeper.permissions.includes('repo.merge'));
check('项目经理没有 repo.deliver', !!pm && !pm.permissions.includes('repo.deliver'));
check('研发工程师有 repo.deliver', !!dev && dev.permissions.includes('repo.deliver'));
check('项目经理没有 repo.merge', !!pm && !pm.permissions.includes('repo.merge'));
check('研发工程师没有 repo.merge', !!dev && !dev.permissions.includes('repo.merge'));

console.log('\n③ 能力清单覆盖这两条（按岗位/权限过滤后仍在）');
const keeperPersona = { roleKey: 'repo-keeper' };
const keeperBrief = runCredentialBrief({ persona: keeperPersona });
const keeperIds = capabilityRouteIds({ persona: keeperPersona });
check('能力清单覆盖 agent.gate', keeperIds.includes('agent.gate'));
check('能力清单覆盖 agent.deliver', keeperIds.includes('agent.deliver'));
check('仓库管家注入文本写清交付能力', /推送 → 开 PR/.test(keeperBrief) && /默认只推\*\*已提交\*\*/.test(keeperBrief), keeperBrief.slice(keeperBrief.indexOf('交付：'), keeperBrief.indexOf('交付：') + 80));
// 合并权落在审阅流程的 pr-merge 节点，不是运行钥匙可调的接口 —— 清单里不许再宣称"能合"，
// 也不许把"一定得人来"说死（仓库管家有权限时流程会自动合）。
check('清单不再把合并写成运行钥匙能力', !/合并 PR：/.test(keeperBrief) && !/合并一律要人/.test(keeperBrief));
check('清单写明合并走审阅流程或人来点', /审阅流程/.test(keeperBrief));
check('PM 清单仍带建卡通道（没把老通道挤掉）', capabilityRouteIds({ pm: true }).includes('agent.cards.batch'));

console.log('\n④ 交付只到 PR 为止；合并是仓库管家按权限单独走的另一条路');
// 交付通道自己不合并（交付动作不能顺手改主干）；合并由审阅流程的 pr-merge 节点按权限执行
check('交付通道源码不调合并', !/\.mergePull\(|mergeOne\(|pulls\/\$\{[^}]*\}\/merge/.test(src));
check('源码走的是 openPr（和界面按钮同一条路）', /git\.openPr\(/.test(src));
check('源码里带 push: true（提交/推送一起做，别让它另发一条命令）', /push:\s*true/.test(src));

console.log(`\n结论：${failed ? `有 ${failed} 项没通过` : '全通过'}`);
process.exit(failed ? 1 : 0);
