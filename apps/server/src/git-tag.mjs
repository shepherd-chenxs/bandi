/**
 * 打标签动作节点（2026-12-11）：把「合并之后打 tag」从手工操作变成流程里可显式安排的一步。
 *
 * 为什么是**动作节点**而不是派给某个员工：打标签是平台自己执行 git（本地 tag + push），
 * 派给 agent 只是多一层转述，而且 agent 环境里的 GIT_* 是清过的（见 workflows.mjs 动作节点那段）。
 *
 * 标签名从哪来（动作节点不派活，「这一步干什么」就是它的配置面）：
 *   · 说明里写一行 `tag: v1.2.3` —— 明确指定，优先；
 *   · 没写 → 项目根 package.json / version.json 的 version → `v<version>`；
 *   · 都没有 → 日期 `vYYYY.MM.DD`。
 * 目标提交默认 HEAD：合并后 settleAfterMerge 已把工作区切回 base 并拉过，HEAD 就是刚合进去的提交。
 */
import fs from 'node:fs';
import path from 'node:path';
import * as store from './store.mjs';
import * as git from './git-repos.mjs';
import { registerActionNode, finishActionTask } from './workflows.mjs';

/** 节点说明里的 `tag:` 行（纯函数，冒烟直接钉） */
export function tagOfDetail(detail) {
  const m = /^\s*tag\s*[:：]\s*(\S+)\s*$/im.exec(String(detail ?? ''));
  return m ? m[1] : '';
}

/** 项目根的版本号：package.json / version.json（读不到就 null） */
export function versionOfRoot(root) {
  for (const rel of ['package.json', 'version.json', path.join('apps', 'desktop', 'version.json')]) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8'));
      const v = String(j?.version ?? '').trim();
      if (/^\d+\.\d+\.\d+$/.test(v)) return v;
    } catch {
      /* 换下一个位置 */
    }
  }
  return null;
}

/** 标签名：说明里的 tag: 行 > 版本文件 > 日期 */
export function tagNameOf(node, { root = null, at = new Date() } = {}) {
  const explicit = tagOfDetail(node?.detail);
  if (explicit) return explicit;
  const v = root ? versionOfRoot(root) : null;
  if (v) return `v${v}`;
  const p = (n) => String(n).padStart(2, '0');
  return `v${at.getFullYear()}.${p(at.getMonth() + 1)}.${p(at.getDate())}`;
}

async function runTagNode({ runId, task, node }) {
  const run = store.getWorkflowRun(runId);
  if (!run?.projectId) throw new Error('这条流程没挂项目 —— 打标签要在项目的仓库里做（发起流程时选一个项目）');
  const project = store.getProject(run.projectId);
  if (!project) throw new Error('这条流程挂的项目已经不在了 —— 找不到要打标签的仓库');

  const found = git.repoForCwd(project.root);
  if (!found) throw new Error(`项目目录不在任何已接入的仓库里：${project.root} —— 去「工作台 → 研发 → 代码托管」把它接进来`);
  const row = store.getGitRepoByFullName(found.fullName);
  if (!row) throw new Error(`仓库 ${found.fullName} 已经不在清单里了 —— 去「工作台 → 研发 → 代码托管」重新接一次`);
  if (!row.localPath) throw new Error(`仓库 ${row.fullName} 没有本地目录 —— 先接入/克隆一份再跑`);

  const tag = tagNameOf(node, { root: project.root });
  const out = await git.createTag(row, { name: tag, message: `bandi 流程「${run.title}」` });
  finishActionTask(runId, task, {
    ok: true,
    result: {
      state: 'done',
      summary: out.already ? `标签 ${out.tag} 已存在（指向同一个提交），不用重复打` : `已打标签 ${out.tag} 并推送`,
      artifacts: [],
      error: null,
    },
    note: out.already
      ? `标签 ${out.tag} 已经指向 ${out.sha.slice(0, 8)}，这一步按已完成收尾`
      : `已打标签 ${out.tag}（${out.sha.slice(0, 8)}）并推到远端`,
  });
}

registerActionNode('git-tag', { run: runTagNode });
