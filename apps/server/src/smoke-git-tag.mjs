/**
 * 打标签（2026-12-11）的离线验收：断言"打 tag + 推送"这条动作本身，
 * 以及流程节点取标签名的规则（说明里的 `tag:` 行 > 版本文件 > 日期）。
 *
 * 不联网：origin 用本地裸仓库；不烧模型。跑法：node apps/server/src/smoke-git-tag.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bandi-tag-'));
process.env.BANDI_DATA = tmp;
process.env.BANDI_DB = path.join(tmp, 'bandi.db');

const git = await import('./git-repos.mjs');
const { tagNameOf } = await import('./git-tag.mjs');

let failed = 0;
const check = (label, ok, detail = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${detail ? ' — ' + detail : ''}`);
  if (!ok) failed += 1;
};

const sh = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/* ---------------------------------------------------------------- 夹具：裸 origin + 克隆 */
const origin = path.join(tmp, 'origin.git');
const work = path.join(tmp, 'work');
sh(tmp, 'init', '--bare', '-q', origin);
sh(tmp, 'clone', '-q', origin, work);
sh(work, 'config', 'user.email', 'smoke@bandi.local');
sh(work, 'config', 'user.name', 'smoke');
fs.writeFileSync(path.join(work, 'a.txt'), 'hello\n');
sh(work, 'add', '.');
sh(work, 'commit', '-q', '-m', 'first');
sh(work, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
sh(work, 'checkout', '-q', '-B', 'main', 'origin/main');
const row = { id: 'r-smoke', localPath: work, defaultBranch: 'main' };

console.log('\n① 标签名门槛');
check('v1.2.3 通过', git.assertTagName('v1.2.3') === 'v1.2.3');
check('空格被拒', (() => {
  try { git.assertTagName('v1 2'); return false; } catch { return true; }
})());
check('.. 被拒', (() => {
  try { git.assertTagName('v1..2'); return false; } catch { return true; }
})());
check('空名被拒', (() => {
  try { git.assertTagName(''); return false; } catch { return true; }
})());

console.log('\n② 打标签并推送');
const one = await git.createTag(row, { name: 'v1.0.0', message: '首次发布' });
check('返回 pushed', one.pushed === true && one.already === false, JSON.stringify(one));
check('sha 是 40 位', /^[0-9a-f]{40}$/.test(one.sha), one.sha);
const remoteSha = sh(origin, 'rev-parse', 'refs/tags/v1.0.0^{commit}');
check('远端已有这个标签，指向同一个提交', remoteSha === one.sha, `${remoteSha} vs ${one.sha}`);

console.log('\n③ 幂等：同名 + 同一提交不报错');
const again = await git.createTag(row, { name: 'v1.0.0' });
check('already=true、没重推', again.already === true && again.pushed === false, JSON.stringify(again));

console.log('\n④ 同名但指向别的提交 → 明确冲突');
fs.writeFileSync(path.join(work, 'a.txt'), 'hello again\n');
sh(work, 'add', '.');
sh(work, 'commit', '-q', '-m', 'second');
let conflict = '';
try {
  await git.createTag(row, { name: 'v1.0.0' });
} catch (e) {
  conflict = String(e?.message ?? e);
}
check('拒绝并说清"已经存在"', /已经存在/.test(conflict), conflict);

console.log('\n⑤ 流程节点取标签名：说明行 > 版本文件 > 日期');
check('说明里的 tag: 行优先', tagNameOf({ detail: '发布后打标签\n tag: v9.9.9\n' }) === 'v9.9.9');
const withVer = path.join(tmp, 'with-ver');
fs.mkdirSync(withVer, { recursive: true });
fs.writeFileSync(path.join(withVer, 'package.json'), JSON.stringify({ version: '2.3.4' }));
check('读 package.json 的 version', tagNameOf({ detail: '' }, { root: withVer }) === 'v2.3.4');
check('都没有 → 日期 vYYYY.MM.DD', /^v\d{4}\.\d{2}\.\d{2}$/.test(tagNameOf({ detail: '' }, { root: path.join(tmp, 'empty') })));

console.log(`\n结论：${failed ? `${failed} 项没通过` : '全通过'}`);
process.exit(failed ? 1 : 0);
