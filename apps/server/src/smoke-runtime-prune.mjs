/**
 * 「已卸载的运行时自动退场」的验收（2026-12-07）。
 *
 * 背景（用户口径）：卸载 Claude Code / Codex 之后，magpie 里那两个 Agent 直接就没了，
 * 班底的运行时页却还留着两条「路径失效」的记录 —— 该借 magpie 这个体验。
 *
 * 要钉住三条：
 *   ① 文件没了 + 同族一个能用的都探测不到 → 记录自动删、绑定员工改绑 `auto`；
 *   ② 同族**还探得到能用的** → 不删（那是换了路径，heal 会接手；别把配置误删）；
 *   ③ 幂等：再跑一次没有新退场；不相关的员工不动。
 *
 * 隔离：只把 `BANDI_RUNTIMES` 指到临时文件 —— 不碰真实 data/，也不起服务。
 * 本机装没装某个族由 `detectFamily` 现探，所以两条分支都按真实环境断言（CI 与本机都成立）。
 *
 * 跑法：node apps/server/src/smoke-runtime-prune.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bandi-prune-'));
const RUNTIMES = path.join(tmp, 'runtimes.json');
const BAD = path.join(tmp, 'already-uninstalled');
const FAMILIES = ['codex', 'claude'];

fs.writeFileSync(
  RUNTIMES,
  JSON.stringify({
    devices: {
      local: {
        runtimes: Object.fromEntries(
          FAMILIES.map((f) => [
            `rt-fake-${f}`,
            { family: f, label: `Fake ${f}`, enabled: true, path: `${BAD}.${f}` },
          ]),
        ),
      },
    },
  }),
  'utf8',
);

process.env.BANDI_RUNTIMES = RUNTIMES; // 必须在动态 import 前设（config 模块加载时读它）
process.env.BANDI_NO_INSTALL_CLI = '1';

const runtimes = await import('./runtimes.mjs');

const readSaved = () => {
  try { return JSON.parse(fs.readFileSync(RUNTIMES, 'utf8')); } catch { return {}; }
};

let failed = 0;
const check = (label, ok, detail = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed += 1;
};

const usable = Object.fromEntries(FAMILIES.map((f) => [f, runtimes.detectFamily(f).some((c) => c.usable)]));
console.log(`本机可用：${FAMILIES.filter((f) => usable[f]).join(' ') || '（一个都没有）'}\n`);

const personas = [
  ...FAMILIES.map((f) => ({ id: `p-${f}`, runtime: `rt-fake-${f}` })),
  { id: 'p-other', runtime: 'rt-real-or-whatever' },
];
const updates = [];
const runPrune = () =>
  runtimes.pruneDetachedRuntimes({
    listPersonas: () => personas,
    updatePersona: (id, patch) => updates.push({ id, ...patch }),
  });

const result = runPrune();

console.log('① 判据：文件没了 + 同族探不到能用的才退场');
for (const f of FAMILIES) {
  const id = `rt-fake-${f}`;
  const removed = result.removed.some((x) => x.id === id);
  const still = !!readSaved()?.devices?.local?.runtimes?.[id];
  if (usable[f]) {
    check(`${f}：本机还探得到能用的 → 记录保留（不误删）`, !removed && still);
  } else {
    check(`${f}：本机已无该族 → 记录自动退场`, removed && !still);
  }
}

console.log('\n② 绑定员工的改绑');
for (const f of FAMILIES) {
  if (usable[f]) continue;
  check(`${f}：绑它的员工改绑 auto`, updates.some((u) => u.id === `p-${f}` && u.runtime === 'auto'));
}
check('不相关的员工不动', !updates.some((u) => u.id === 'p-other'));

console.log('\n③ 幂等');
const second = runPrune();
check('再跑一次没有新退场', second.removed.length === 0, `removed=${second.removed.length}`);

console.log(failed ? `\n✗ ${failed} 条没过\n` : '\n✓ 全部通过\n');
process.exit(failed ? 1 : 0);