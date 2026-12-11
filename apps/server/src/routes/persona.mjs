/* routes/persona.mjs —— 2026-10-22 由 server.mjs 按域拆出，handler 逻辑原样搬运。
 * 主分发顺序（先匹配先赢）见 ./chain.mjs 的 CHAIN。 */

import { sendJson, fail, readBody } from '../http.mjs';
import { runtimeOptions, runtimesOk } from '../runtime-view.mjs';
import { repoRoot } from '../config.mjs';
import * as store from '../store.mjs';
import * as auth from '../auth.mjs';
import * as runs from '../runs.mjs';
import * as skills from '../skills.mjs';
import * as runtimes from '../runtimes.mjs';
import { personaRoots } from '../dispatch.mjs';
import { personaTasks } from '../project-tasks.mjs';
import * as experts from '../experts.mjs';
// 经验簿（2026-11-22）：口径与踩过的坑 —— 写入必过它，别在路由里直接拼 store.addPersonaNote
import * as experience from '../experience.mjs';
// 岗位与权限（2026-11-11）：岗位是内置清单，roleKey 是权限判据 —— 见 roles.mjs
import * as roles from '../roles.mjs';
// 飞书员工级配置（2026-10-29）：删员工要顺手清掉他的飞书配置并停通道。
// 清理放**路由层**而不进 store.deletePersona —— feishu 依赖 store，store 反向依赖就是环
import * as feishu from '../feishu.mjs';

const AVATAR_FILE = /^[A-Za-z0-9._-]+\.(png|jpe?g|webp)$/i;

/* 锁定话术 2026-11-22 搬到 experts.mjs 导出（routes/skill.mjs 也要用，各写一份必错） */
const { LOCK_MSG } = experts;

/** 员工详情与配置 */
export async function handlePersona(req, res, url) {
  const one = /^\/api\/personas\/([^/]+)$/.exec(url.pathname);
  const open = /^\/api\/personas\/([^/]+)\/open$/.exec(url.pathname);
  const skillsAll = /^\/api\/personas\/([^/]+)\/skills$/.exec(url.pathname);
  const skillOne = /^\/api\/personas\/([^/]+)\/skills\/([^/]+)$/.exec(url.pathname);
  const runtimeSkills = /^\/api\/personas\/([^/]+)\/runtime-skills$/.exec(url.pathname);
  const personaTasksOf = /^\/api\/personas\/([^/]+)\/tasks$/.exec(url.pathname);
  // 经验簿（2026-11-22，缺口①）：这个人的口径与踩过的坑
  const notesOf = /^\/api\/personas\/([^/]+)\/notes$/.exec(url.pathname);
  const noteOne = /^\/api\/personas\/([^/]+)\/notes\/([^/]+)$/.exec(url.pathname);
  // 长期记忆的事实层（2026-11-23，缺口①补完）：平台从跑通轮次里抽出的命令/常改文件
  const factsOf = /^\/api\/personas\/([^/]+)\/facts$/.exec(url.pathname);
  const factOne = /^\/api\/personas\/([^/]+)\/facts\/([^/]+)$/.exec(url.pathname);

  // 删员工：级联清关系数据；是他的群助手就先拦下（换人再删）
  // （one 的正则到行尾为止，所以只可能命中 /api/personas/<id> 这一种路径）
  if (req.method === 'DELETE' && one) {
    const id = decodeURIComponent(one[1]);
    const persona = store.getPersona(id);
    if (!persona) return fail(res, 404, 'E2005', '员工不存在');

    const asAssistant = store.projectsWhereCoordinator(id);
    if (asAssistant.length) {
      return fail(
        res,
        400,
        'E1038',
        `「${persona.name}」是群「${asAssistant.map((g) => g.title).join('、')}」的群助手，删了他群里就没人接话了。先在群设置里把群助手换成别人，再删。`,
      );
    }

    const r = store.deletePersona(id);
    // 人没了，他的飞书应用（专属 bot 的长连接 + 白名单 + 凭据）没有存在的意义 —— 顺手清掉。
    // removePersona 幂等且不抛：没配过飞书的员工走这里也什么都不动
    try {
      feishu.removePersona(id);
    } catch (e) {
      console.warn(`[飞书] 清理员工 ${id} 的飞书配置失败（不影响删除）：${e?.message ?? e}`);
    }
    // 只回结果。别再塞整份员工/会话列表 —— 前端会 load() 重拉，塞了就是白传几 KB
    return sendJson(res, 200, { ...r });
  }

  // 关联技能（多选）
  if (req.method === 'POST' && skillsAll) {
    const id = decodeURIComponent(skillsAll[1]);
    if (!store.getPersona(id)) return fail(res, 404, 'E2006', '员工不存在');
    // 技能锁定（2026-10-23，2026-10-22 扩到内置员工）：被锁员工的技能不能增加 —— 想定制就另建
    const lockKind = experts.lockKindOf(id);
    if (lockKind) {
      return fail(res, 403, 'E2054', `${LOCK_MSG[lockKind].skills}，不能添加 —— ${LOCK_MSG[lockKind].hint}`);
    }
    const body = await readBody(req);
    const names = (Array.isArray(body.names) ? body.names : []).map(String);
    const known = new Set(skills.listSkills().map((s) => s.name));
    const added = [];
    const skipped = [];
    for (const n of names) {
      if (!known.has(n)) { skipped.push(n); continue; }
      store.linkPersonaSkill(id, n);
      added.push(n);
    }
    return sendJson(res, 200, { added, skipped, skills: store.listPersonaSkillLinks(id) });
  }

  // 解除关联
  if (req.method === 'DELETE' && skillOne) {
    const id = decodeURIComponent(skillOne[1]);
    const name = decodeURIComponent(skillOne[2]);
    if (!store.getPersona(id)) return fail(res, 404, 'E2006', '员工不存在');
    // 技能锁定（2026-10-23，2026-10-22 扩到内置员工）：被锁员工的技能不能解绑 —— 组合是出厂定义的一部分
    const lockKind = experts.lockKindOf(id);
    if (lockKind) {
      return fail(res, 403, 'E2054', `${LOCK_MSG[lockKind].skills}，不能解绑「${name}」—— ${LOCK_MSG[lockKind].hint}`);
    }
    const removed = store.unlinkPersonaSkill(id, name);
    return sendJson(res, 200, { removed: removed > 0, skills: store.listPersonaSkillLinks(id) });
  }

  // 暂停/恢复某个技能（留着分配关系，只是不注入 prompt）
  if (req.method === 'PATCH' && skillOne) {
    const id = decodeURIComponent(skillOne[1]);
    const name = decodeURIComponent(skillOne[2]);
    if (!store.getPersona(id)) return fail(res, 404, 'E2006', '员工不存在');
    // 技能锁定（2026-10-23，2026-10-22 扩到内置员工）：被锁员工的技能不能停用 —— 半残的出厂员工比没有更难排查
    const lockKind = experts.lockKindOf(id);
    if (lockKind) {
      return fail(res, 403, 'E2054', `${LOCK_MSG[lockKind].skills}，不能停用「${name}」`);
    }
    const body = await readBody(req);
    const changed = store.setPersonaSkillEnabled(id, name, body.enabled !== false);
    return sendJson(res, 200, { changed: changed > 0, skills: store.listPersonaSkillLinks(id) });
  }

  // 该员工所在的运行时自带哪些技能（只发现，不改 CLI 的文件）
  if (req.method === 'GET' && runtimeSkills) {
    const id = decodeURIComponent(runtimeSkills[1]);
    const persona = store.getPersona(id);
    if (!persona) return fail(res, 404, 'E2007', '员工不存在');
    const rt = runtimes.resolveForRun(persona.runtime);
    const dirs = skills.runtimeSkillDirs(rt?.family ?? '');
    const found = dirs.flatMap((d) =>
      skills.discoverSkills(d, { maxDepth: 3 }).map((s) => ({
        name: s.name,
        description: s.description ?? '',
        dir: d,
      })),
    );
    return sendJson(res, 200, {
      runtime: persona.runtime,
      family: rt?.family ?? '',
      dirs,
      found,
    });
  }

  if (req.method === 'GET' && one) {
    const id = decodeURIComponent(one[1]);
    const persona = store.getPersona(id);
    if (!persona) return fail(res, 404, 'E2008', '员工不存在');
    return sendJson(res, 200, {
      // busy 要跟 /api/state 一致：通讯录的绿点看的是那边的 busy，
      // 详情里那个「空闲」徽标看的是这里 —— 这边不带的话详情永远显示"空闲"（用户实报：绿点+空闲，自相矛盾）
      persona: { ...persona, busy: !!store.activeRunForPersona(id) },
      runtimes: runtimeOptions(),
      platformRoot: repoRoot,
      roots: personaRoots(persona.cwd, persona.rootDirs),
      skills: store.listPersonaSkillLinks(id),
      allSkills: skills.listSkills().map((s) => ({ name: s.name, description: s.description })),
      runs: store.listRunsForPersona(id),
    });
  }

  // 这个人的任务（员工详情 → 任务）：跟任务看板**同一批行**，服务端按执行人筛一遍。
  // 单独一条路由而不是塞进上面那个 GET /api/personas/:id：那个是"配置"（打开就要），
  // 这个要扫全部会话与流程，重得多 —— 前端并行取，取不到也不该把整页拖黑。
  if (req.method === 'GET' && personaTasksOf) {
    const persona = store.getPersona(decodeURIComponent(personaTasksOf[1]));
    if (!persona) return fail(res, 404, 'E2008', '员工不存在');
    return sendJson(res, 200, personaTasks(persona));
  }

  /*
   * 经验簿（2026-11-22，缺口①）：GET 看他记住了什么 / POST 记一条口径 / DELETE 删一条。
   *
   * **写入口径极窄**，这是故意的：
   *   · 只收 kind='repo'（团队口径）与 'pitfall'（踩过的坑），第三类一律 400；
   *   · 不收批量 —— 一次灌十条等于又造了一个垃圾上下文，而这块的配额只有 6+5 条进上下文；
   *   · 正文上限在 store 里（300 字）：超过 300 字那不是一条口径，是一份文档，该进 docs/。
   * `source` 由服务端定：接口来的都是 'manual'（平台自动记的那批由 experience.harvest 写，
   * 不从这里进）。这样"谁说的"永远分得清。
   */
  if (notesOf) {
    const persona = store.getPersona(decodeURIComponent(notesOf[1]));
    if (!persona) return fail(res, 404, 'E2008', '员工不存在');

    if (req.method === 'GET') {
      const notes = store.listPersonaNotes(persona.id, { limit: 200 });
      return sendJson(res, 200, {
        persona: { id: persona.id, name: persona.name },
        notes,
        limit: store.MAX_NOTES_PER_PERSONA,
      });
    }

    if (req.method === 'POST') {
      const body = await readBody(req);
      const text = String(body.text ?? body.note ?? '').trim();
      if (!text) return fail(res, 400, 'E2027', '记什么？正文不能为空（一句话说清这条口径）');
      const kind = String(body.kind ?? 'repo').trim() || 'repo';
      try {
        const { note, merged } = experience.remember({ personaId: persona.id, kind, text, source: 'manual' });
        return sendJson(res, merged ? 200 : 201, { note, merged });
      } catch (e) {
        return fail(res, 400, 'E2027', e?.message ?? '经验簿写不进去');
      }
    }

    if (req.method === 'DELETE') {
      // ?all=1 才是"整个忘掉"，要显式写 —— 免得一个手滑把攒了半年的口径清空
      if (url.searchParams.get('all') !== '1') {
        return fail(res, 400, 'E2040', '删一条用 DELETE /api/personas/:id/notes/:noteId；清空要显式加 ?all=1');
      }
      const removed = store.deletePersonaNotes(persona.id);
      return sendJson(res, 200, { removed });
    }
  }

  if (req.method === 'DELETE' && noteOne) {
    const persona = store.getPersona(decodeURIComponent(noteOne[1]));
    if (!persona) return fail(res, 404, 'E2008', '员工不存在');
    const noteId = decodeURIComponent(noteOne[2]);
    const note = store.getPersonaNote(noteId);
    // 不跨人删：只能删自己名下那条（id 撞上也得对得上人）
    if (!note || note.personaId !== persona.id) return fail(res, 404, 'E2040', '经验簿里没有这一条');
    store.deletePersonaNote(noteId);
    return sendJson(res, 200, { removed: 1, id: noteId });
  }

  /*
   * 长期记忆的事实层（2026-11-23，缺口①补完）：GET 看平台记下了什么 / DELETE 删一条或清空。
   *
   * 这里**没有 POST**：事实只从跑通那一轮的 run_events 里抽（experience.harvestFacts），
   * 人给的东西属于"口径"，走上面 notes 的入口。分开是为了让"谁说的"永远分得清 ——
   * 两条路要是混成一个接口，过半年就没人知道某条到底是谁记的。
   */
  if (factsOf) {
    const persona = store.getPersona(decodeURIComponent(factsOf[1]));
    if (!persona) return fail(res, 404, 'E2008', '员工不存在');

    if (req.method === 'GET') {
      const facts = store.listPersonaFacts(persona.id, { limit: store.MAX_FACTS_PER_PERSONA });
      return sendJson(res, 200, {
        persona: { id: persona.id, name: persona.name },
        facts,
        limit: store.MAX_FACTS_PER_PERSONA,
      });
    }

    if (req.method === 'DELETE') {
      if (url.searchParams.get('all') !== '1') {
        return fail(res, 400, 'E2041', '删一条用 DELETE /api/personas/:id/facts/:factId；清空要显式加 ?all=1');
      }
      const removed = store.deletePersonaFacts(persona.id);
      return sendJson(res, 200, { removed });
    }
  }

  if (req.method === 'DELETE' && factOne) {
    const persona = store.getPersona(decodeURIComponent(factOne[1]));
    if (!persona) return fail(res, 404, 'E2008', '员工不存在');
    const factId = decodeURIComponent(factOne[2]);
    const fact = store.getPersonaFact(factId);
    // 不跨人删：只能删自己名下那条
    if (!fact || fact.personaId !== persona.id) return fail(res, 404, 'E2041', '长期记忆里没有这一条');
    store.deletePersonaFact(factId);
    return sendJson(res, 200, { removed: 1, id: factId });
  }

  if ((req.method === 'PUT' || req.method === 'PATCH') && one) {
    const id = decodeURIComponent(one[1]);
    const before = store.getPersona(id);
    if (!before) return fail(res, 404, 'E2009', '员工不存在');
    const body = await readBody(req);
    /*
     * 岗位 key（2026-11-11）：权限只认它。这里只收**内置清单里的 key** ——
     * 自由写一个 key 就是自造权限，必须挡在路由层（store 层只存值，不判合法性）。
     */
    const roleKeyInput = body.roleKey === undefined ? undefined : String(body.roleKey ?? '').trim() || null;
    if (roleKeyInput && !roles.isRoleKey(roleKeyInput)) {
      return fail(res, 400, 'E1014', `岗位不在内置清单里：「${roleKeyInput}」—— 岗位是系统内置的，只能从清单里选`);
    }
    /*
     * **字段级闸**：改员工的「模型」或「运行时」= 改**模型路由**，那是五类管理动作之一
     * （设计 §6.3 第 15 条 / 决策 A 规则 1）。面板令牌能改名字、职责、技能、权限，
     * 但**改不了这两项** —— 否则一台被翻的瘦客户端能把活悄悄导到别的机器/别的模型上。
     *
     * 为什么落在这里而不是 auth.mjs 那张表里：要判的是 **body 里的字段**，而 `readBody`
     * 只有 handler 里有（`auth.mjs` 只看得到方法与路径）。
     *
     * ⚠️ 判的是"**值真的变了**"，不是"body 里带了这个键"：界面保存时会把整份表单发上来
     * （名字、职责、技能……带着没改过的 model），只按键存在就拦会把"改名字"也挡掉 ✗。
     */
    if (
      !auth.mayManage(req) &&
      (('model' in body && String(body.model ?? '') !== String(before.model ?? '')) ||
        ('runtime' in body && String(body.runtime ?? '') !== String(before.runtime ?? '')))
    ) {
      return fail(res, 403, 'E4032', '面板权限不能改员工的「模型」与「运行时」—— 那是总机上的模型路由，请到总机上改');
    }
    /*
     * 技能锁定的兜底（2026-10-23，2026-10-22 扩到内置员工）：员工编辑表单本身不带 skills
     * （挂载是独立动作），这个键只可能来自绕过界面的直接调用 —— 被锁员工一律拒掉，
     * 别让 setPersonaSkills 从这条缝里把出厂清单整表换掉。判"带了这个键"就行：正常流量根本不发它。
     */
    const lockKind = experts.lockKindOf(id);
    if (lockKind && Array.isArray(body.skills)) {
      return fail(res, 403, 'E2054', `${LOCK_MSG[lockKind].skills}，不能改 —— ${LOCK_MSG[lockKind].hint}`);
    }
    /*
     * 身份锁定（2026-10-23，2026-10-22 扩到内置员工）：被锁员工的**名字 / 岗位 / 职责与身份设定**
     * 只读（E2055）。⚠️ 照上面 E4032 的先例判"**值真的变了**"，不是键存在 —— 详情页自动保存会把
     * 整份表单发上来，只看键会把"改个运行时"也拦掉。岗位按服务端同一套归一（trim / 空即 null）
     * 再比，不然"没改岗位"也会因为归一差异误判成变了。
     */
    if (lockKind) {
      const role = body.role === undefined ? before.role : String(body.role ?? '').trim() || null;
      const roleKey = roleKeyInput === undefined ? before.roleKey : roleKeyInput;
      const dept = body.department === undefined ? before.department : String(body.department ?? '').trim() || null;
      if (
        String(body.name ?? '').trim() !== String(before.name ?? '') ||
        (role ?? null) !== (before.role ?? null) ||
        (roleKey ?? null) !== (before.roleKey ?? null) ||
        (dept ?? null) !== (before.department ?? null) ||
        String(body.instructions ?? '') !== String(before.instructions ?? '')
      ) {
        return fail(res, 403, 'E2055', `${LOCK_MSG[lockKind].identity}，不能改 —— ${LOCK_MSG[lockKind].hint}`);
      }
    }
    /*
     * **不允许调岗**（2026-11-11 用户拍板）：岗位固定之后岗位就是权限 —— 让人随手把
     * 「项目经理」改成「研发工程师」，他手上的建卡权、群助手资格会当场消失，那个群的
     * 团队协作卡就没人接了。换岗的口径是**解聘后重新雇佣**，不是改字段。
     * 判"值真的变了"（同 E2055/E4032 的先例）：详情页自动保存会把整份表单发上来。
     * 上面那条是身份锁（管被锁的员工）；这条管所有人（含以后可能出现的自建员工）。
     */
    {
      const role = body.role === undefined ? before.role : String(body.role ?? '').trim() || null;
      const roleKey = roleKeyInput === undefined ? before.roleKey : roleKeyInput;
      if ((role ?? null) !== (before.role ?? null) || (roleKey ?? null) !== (before.roleKey ?? null)) {
        return fail(res, 403, 'E2055', '岗位不能改 —— 岗位固定、权限跟着岗位走；要换岗请解聘后重新雇佣');
      }
    }
    /*
     * **部门锁定（2026-12-06 用户拍板）：极客思想，部门是专家包设定的组织归属，
     * 不允许任何人（含自建员工）编辑。同步由 syncHiredExperts 启动时把已雇员工
     * 的 department 刷回专家包出厂值。
     */
    {
      const dept = body.department === undefined ? before.department : String(body.department ?? '').trim() || null;
      if ((dept ?? null) !== (before.department ?? null)) {
        return fail(res, 403, 'E2055', '部门不能改 —— 部门由系统专家包设定，不允许用户编辑');
      }
    }
    const name = String(body.name ?? '').trim();
    if (!name) return fail(res, 400, 'E1011', '名字不能空');
    if (body.avatar !== undefined && body.avatar !== null && body.avatar !== '' && !AVATAR_FILE.test(String(body.avatar))) {
      return fail(res, 400, 'E1013', '头像只能是 png/jpg/webp 文件名，不接受路径或其它格式');
    }
    const runtime = runtimesOk(body.runtime) ? body.runtime : undefined;
    // 模型名不再对着账本校验（账本已下架）；见 POST /api/personas 那段说明

    const persona = store.updatePersona(id, {
      name,
      // undefined = 这次没带这个字段；空串 = 显式清掉岗位
      role: body.role === undefined ? undefined : String(body.role ?? '').trim() || null,
      // 岗位 key（2026-11-11）：没带就不动（store 层在只改 role 文本时按旧文本映射一次，过渡期）
      roleKey: roleKeyInput,
      // 部门（2026-12-06 锁死）：部门是专家包设定的，上面身份锁 + 全员锁已拦，
      // 这里正常写入就是原值；自建员工没部门字段。
      department: body.department === undefined ? undefined : String(body.department ?? '').trim() || null,
      instructions: String(body.instructions ?? ''),
      runtime,
      sandbox: body.sandbox ? String(body.sandbox) : undefined,
      cwd: body.cwd ? String(body.cwd) : undefined,
      model: body.model === undefined ? undefined : String(body.model || '') || null,
      rootDirs: Array.isArray(body.rootDirs) ? body.rootDirs.map(String).filter((s) => s.trim()) : undefined,
      avatar: body.avatar === undefined ? undefined : (body.avatar ? String(body.avatar) : null),
      // 并发数（2026-10-24）：不传不动；传数字由 store 钳到 [1, 20]；传 null/空 = 恢复默认（6）
      maxParallel: body.maxParallel === undefined ? undefined : (body.maxParallel === null ? null : Number(body.maxParallel)),
    });

    if (Array.isArray(body.skills)) store.setPersonaSkills(id, body.skills);
    return sendJson(res, 200, { persona });
  }

  // 点一个员工就进他的对话：有就复用，没有就现开一段
  if (req.method === 'POST' && open) {
    const personaId = decodeURIComponent(open[1]);
    const conversation = store.ensureConversationForPersona(personaId);
    if (!conversation) return fail(res, 404, 'E2010', '员工不存在');
    return sendJson(res, 200, { conversation });
  }

  return false;
}

/** 群的加人 / 踢人 / 改名 / 新开会话 */
