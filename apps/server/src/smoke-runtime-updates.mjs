/**
 * 运行时更新（2026-12-07）的验收。
 *
 * 背景：magpie 的 Agent 页能显示「当前版本 → 最新版」并一键更新，用户要求 bandi 照做。
 * 这条冒烟**不联网、不跑真 CLI**（run-smokes 的通用约束），只钉住升级逻辑的地基：
 *   ① 版本解析：`codex-cli 0.171.0` / `2.1.329 (Claude Code)` 都要能抠出 semver；
 *   ② npm prefix 倒推：装到哪个 prefix 是「更新成功但版本没变」的病根 ——
 *      Windows 的 `<prefix>/node_modules`、POSIX 的 `<prefix>/lib/node_modules` 都要推对，
 *      且 **POSIX 路径大小写必须原样保留**（全小写会装到错的目录）；
 *   ③ 安装方式识别：原生安装器 vs npm 包，决定走 CLI 自己的 updater 还是 npm；
 *      认不出的不能硬给一条更新命令（猜错 = 装出第二份）；
 *   ④ 接线：路由与前端确实把这几条接上了；
 *   ⑤ 自带 npm：安装包把 npm 放在 node.exe 旁边，控制面必须认得出（用户机器上没 npm），
 *      默认源走 npmmirror。
 *
 * 跑法：node apps/server/src/smoke-runtime-updates.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseSemver,
  npmPrefixFrom,
  npmCliBeside,
  installKind,
  status,
  isRunning,
  startInstall,
} from './runtime-updates.mjs';
import { npmGlobalDir } from './config.mjs';
import { cmpVer } from './update.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

let failed = 0;
const check = (label, ok, detail = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed += 1;
};

console.log('\n① 版本解析（CLI 的 --version 输出不是纯 semver）');
check('codex-cli 0.171.0 → 0.171.0', parseSemver('codex-cli 0.171.0') === '0.171.0');
check('2.1.329 (Claude Code) → 2.1.329', parseSemver('2.1.329 (Claude Code)') === '2.1.329');
check('v0.174.0 → 0.174.0', parseSemver('v0.174.0') === '0.174.0');
check('没有版本号 → null（不能自己编一个）', parseSemver('no version here') === null);
check('版本比较按数字段：2.1.337 > 2.1.329', cmpVer('2.1.337', '2.1.329') > 0);
check('版本比较按数字段：0.174.0 > 0.171.0', cmpVer('0.174.0', '0.171.0') > 0);

console.log('\n② npm prefix 倒推（钉错 prefix = 更新成功但版本没变）');
const winPath = 'C:\\Users\\admin\\AppData\\Roaming\\fnm\\aliases\\default'
  + '\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe';
check(
  'Windows：<prefix>\\node_modules\\@scope\\pkg → <prefix>',
  npmPrefixFrom(winPath) === 'C:/Users/admin/AppData/Roaming/fnm/aliases/default',
);
check(
  'POSIX lib 布局：<prefix>/lib/node_modules/… → <prefix>',
  npmPrefixFrom('/usr/local/lib/node_modules/@openai/codex/bin/codex.js') === '/usr/local',
);
check(
  'POSIX 大小写原样保留（不能全小写）',
  npmPrefixFrom('/Home/User/lib/node_modules/x/y') === '/Home/User',
);
check('不是 npm 包 → null', npmPrefixFrom('/home/u/.local/share/claude/versions/2.1.3') === null);

console.log('\n③ 安装方式识别（决定用哪条更新命令）');
const claudeSelf = installKind('claude', '/Users/u/.local/bin/claude');
check(
  'claude 原生安装 → 用 claude update',
  claudeSelf?.via === 'self' && claudeSelf.command === 'claude update',
);
const claudeNpm = installKind('claude', '/usr/local/lib/node_modules/@anthropic-ai/claude-code/cli.js');
check(
  'claude npm 包 → npm install -g，且带 prefix',
  claudeNpm?.via === 'npm' && claudeNpm.pkg === '@anthropic-ai/claude-code' && claudeNpm.prefix === '/usr/local',
);
const codexSelf = installKind('codex', '/home/u/.codex/packages/standalone/releases/0.1/codex.js');
check('codex 原生安装 → 用 codex update', codexSelf?.via === 'self');
const codexNpm = installKind('codex', '/home/u/.npm-global/lib/node_modules/@openai/codex/bin/codex.js');
check('codex npm 包 → npm install -g', codexNpm?.via === 'npm' && codexNpm.pkg === '@openai/codex');
check('认不出装法 → null（不给更新按钮）', installKind('codex', '/opt/random/codex') === null);

console.log('\n④ 任务状态与接线');
check('初始是 idle，不在跑', status().state === 'idle' && isRunning() === false);
const routeSrc = read('apps/server/src/routes/runtime.mjs');
check(
  '路由接上 /api/runtimes/updates 与 status',
  routeSrc.includes("'/api/runtimes/updates'") && routeSrc.includes("'/api/runtimes/updates/status'"),
);
check('安装入口是导出函数', typeof startInstall === 'function');
const machineSrc = read('apps/web/js/machine.mjs');
check(
  '前端接上单条更新 / 全部更新 / 轮询',
  machineSrc.includes('data-rt-update') && machineSrc.includes('updateAllRt')
    && machineSrc.includes("'/api/runtimes/updates/status'"),
);
check(
  '前端接上「安装」（未安装的族有 data-rt-install 按钮，POST /api/runtimes/install）',
  machineSrc.includes('data-rt-install') && machineSrc.includes("'/api/runtimes/install'"),
);

console.log('\n⑤ 自带 npm（终端用户不可能自己装 npm）');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bandi-npm-'));
try {
  const cli = path.join(tmp, 'node_modules', 'npm', 'bin', 'npm-cli.js');
  fs.mkdirSync(path.dirname(cli), { recursive: true });
  fs.writeFileSync(cli, '// stub');
  check('node.exe 旁边的 npm-cli.js 认得出', npmCliBeside(tmp) === cli);
  check('认不出时返回 null（不乱指一个）', npmCliBeside(path.join(tmp, 'nested', 'nowhere')) === null);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
check('私有的 npm prefix 在数据目录下（npm-global）', path.basename(npmGlobalDir) === 'npm-global');
const ruSrc = read('apps/server/src/runtime-updates.mjs');
check('默认 registry 走 npmmirror（国内可达）', ruSrc.includes('registry.npmmirror.com'));
check(
  '安装时优先自带 npm 并钉私有 prefix',
  ruSrc.includes('findBundledNpm()') && ruSrc.includes('npmGlobalDir'),
);

console.log(failed ? `\n✗ ${failed} 条没过\n` : '\n✓ 全部通过\n');
process.exit(failed ? 1 : 0);