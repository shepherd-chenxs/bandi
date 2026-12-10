/* app.mjs —— 入口。2026-10-22 由 app.js（15537 行单文件）拆分而来：本体在 js/*.mjs（原生 ESM，无打包器）。
 * 结构：全部模块先求值（拓扑序），然后才执行这里的 boot 语句 —— 模块间 import 有环也安全。 */
import './js/shell.mjs';
import './js/ui.mjs';
import './js/state.mjs';
import './js/settings.mjs';
import './js/connectors.mjs';
import './js/machine.mjs';
import './js/listmenu.mjs';
import './js/contacts.mjs';
import './js/workflows.mjs';
import './js/projects.mjs';
import './js/flowpages.mjs';
import './js/skills.mjs';
import './js/chat.mjs';
import './js/events.mjs';
import './js/groups.mjs';
import './js/experts.mjs';
// 协作中心 2026-11-07 随协作子系统整体退场（app.mjs 的这行 import 就是「点不动」的元凶：
// 它 404 让整个模块图起不来，页面只剩静态骨架 + 全屏兜底遮罩）。
import './js/core.mjs';
import './js/misc.mjs';
// 手机端（2026-11 增量）：响应式壳（断点状态类 / 主从折叠 / 底部导航）与配对分节。
// 它们放拓扑序列末尾 —— mobile.mjs 的顶层就装监听，得等 DOM 骨架（index.html 常驻节点）就绪，
// 而脚本是 defer 的 module，此刻 body 已经解析完，安全。
import './js/mobile.mjs';

import { THEME_KEY, applyTheme, esc, normalizeTheme, readCollapsed, toast } from './js/shell.mjs';
import { api, closeHelpPop, hideTip, openCombo, post, showTip, tipAnchor, tipTimer, wireDialogHead } from './js/ui.mjs';
import { load, setNav } from './js/state.mjs';
import { openSettings } from './js/settings.mjs';
import { CRUMB_GO, commitConnJson, connEditing, repaintExtensions } from './js/connectors.mjs';
import { closeCtxMenu, hideConversationRow, openCtxMenu, removeConversationForever, wipeScopeOf } from './js/listmenu.mjs';
import { addMenu, addMenuAnchor, closeAddMenu, contactAddItems, detailSave, gitAddRepoItems, openAddMenu, renderList } from './js/contacts.mjs';
import { archiveFlowTemplate, deleteFlowTemplate, newTemplateDialog } from './js/workflows.mjs';
import { kbRepaint, kbRepaintRows, projectDialog } from './js/projects.mjs';
import { doStartFlow, flowStart, openFlowStart, syncFlowTitle } from './js/flowpages.mjs';
import { importPicked, openSkill, refreshSkillCard, renderSkAssignList, renderGitRepos, scanImport, skAssignPicked, skAssignSkill } from './js/skills.mjs';
import { addAtts, closeMentionPop, insertMention, linkPersonaId, linkPicked, mentionPop, openConversation, openDetail, renderLinkList, searchRefreshDetail, send, setBusy, setComposer, stopChatRun, updateMentionPop } from './js/chat.mjs';
import { consumeMemberCandidates, deleteSessionFromLog, memberCandidates, memberPicked, renderMemberCandidates } from './js/groups.mjs';
import { applyFormDefaults, closeDrawer, pluginMust, refreshGroup, rerenderPanel, runFormFollow } from './js/experts.mjs';
import { startEvents } from './js/events.mjs';
import { $, S } from './js/core.mjs';
import { boot, openGroupDialog, openPluginAdd, startVersionWatch } from './js/misc.mjs';
import { initTitlebar } from './js/titlebar.mjs';



// 跟随系统时，系统切了也要跟着切
window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => {
  if (S.theme === 'system') applyTheme();
});



// 2026-11-11 Phase 2：岗位改成系统内置的固定清单、详情页只读展示 —— 原来的 #roleSuggest
// 建议列表（新建对话框与员工详情共用）随「新建员工」一起撤掉，这里不再填它。



// 静态那些（index.html 里写死的 12 个）在加载时一次包完
document.querySelectorAll('dialog > form').forEach(wireDialogHead);



// 点别处 / Esc 一律收起。只装一次（不是每挂一颗「?」装一遍 —— 那会在重绘时攒下一堆）。
document.addEventListener('click', closeHelpPop);


document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeHelpPop();
});



document.addEventListener('mouseover', (e) => {
  const el = e.target.closest?.('[data-tip]');
  if (!el || el === tipAnchor) return;
  hideTip();
  tipAnchor = el;
  tipTimer = setTimeout(() => showTip(el), 100);
});


document.addEventListener('mouseout', (e) => {
  const el = e.target.closest?.('[data-tip]');
  if (!el) return;
  if (e.relatedTarget && el.contains(e.relatedTarget)) return; // 在元素内部挪不算离开
  hideTip();
});


// 键盘用户走焦点：立刻出，不等那 100ms
document.addEventListener('focusin', (e) => {
  const el = e.target.closest?.('[data-tip]');
  if (!el) return;
  hideTip();
  tipAnchor = el;
  showTip(el);
});


document.addEventListener('focusout', hideTip);


/* 滚动 / 换页 / 点下去一律立刻收起：提示是 fixed 定位、不会跟着元素走，
   留着它就是一条对不上位置、还指着别处按钮的假信息。 */
window.addEventListener('scroll', hideTip, true);


document.addEventListener('click', hideTip);



/**
 * 「取消」这一类按钮：**只负责关弹窗，不是提交**。
 *
 * 为什么必须显式标 `type="button"`（index.html 里那十几处都标了）：
 * 它排在动作区第一个，而 `<form>` 的"隐式提交"（在输入框里按回车）挑的是
 * **树序第一颗提交按钮** —— 不标 type 它就是那颗，于是粘完 API Key 顺手敲回车
 * 走的是「取消」：弹窗直接关掉、一个请求都不发，看着就是"保存不了"（2026-10-15 实测）。
 * 标了 type="button" 它退出提交按钮的行列，回车才会落到「保存」上。
 *
 * 代价是它不再自动关弹窗（`method="dialog"` 只对提交按钮生效），所以在这里补上。
 * 放在 document 上只挂一次：弹窗是随时重建的，逐个绑定既啰嗦又会漏。
 */
document.addEventListener('click', (e) => {
  const btn = e.target.closest('button[type="button"][value="cancel"]');
  const dlg = btn?.closest('dialog');
  if (!dlg) return;
  e.preventDefault();
  dlg.close('cancel');
});



// 点组件外面收起（只挂一次，组件本身是随时重建的）。
// ⚠️ `e.target.isConnected`：combo 内部的点击若恰好把所点的元素重画掉了（折叠标题就是这样
//    —— onclick 里 paint() 换掉 innerHTML），事件冒到这儿时 target 已经离场，
//    closest('.combo') 找不到祖先，会被误判成"点外面"把弹层关掉（2026-10-27 用户实报）。
// ⚠️ 点在右键操作卡（#ctxMenu / #ctxScrim）里也不算"点外面"：分支行的操作卡锚在下拉面板
//    右沿、但挂在 body 下 —— 不跳过的话，点卡的瞬间面板先被收走，卡成了孤儿（2026-11-24）。
document.addEventListener('click', (e) => {
  if (openCombo && e.target.isConnected && !e.target.closest('.combo')
      && !e.target.closest?.('#ctxMenu') && !e.target.closest?.('#ctxScrim')
      && !e.target.closest?.('.dt-portal') && !e.target.closest?.('.combo-portal')) openCombo.close(); // 日期/查询条浮层挂在 body 下，点它内部不算"点外面"
});



$('cOk').onclick = async (e) => {
  e.preventDefault();
  // 连接器弹窗只剩一个 JSON 框（2026-11-22 用户：不做界面化的字段翻译）。
  // 一次可能贴多条 —— 解析与逐条提交都在 js/connectors.mjs 的 commitConnJson 里。
  const btn = $('cOk');
  btn.disabled = true;
  try {
    const r = await commitConnJson($('connJson').value, connEditing);
    $('connDlg').close();
    // 连接器与插件已拆成两个分节（2026-11-22）：装完重画**用户当前待的那一页**
    S.pluginTab = 'installed';
    S.connTab = 'installed';
    await repaintExtensions();
    if (r.failed.length) toast(`没装成：${r.failed.join('；')}`, 'error');
    else if (r.ignored.length) toast(`装好了 ${r.ids.length} 条；这些键不认，已忽略：${r.ignored.join('、')}`);
    else toast(`已装 ${r.ids.length} 条`);
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    btn.disabled = false;
  }
};



// 一次委托，管全站所有面包屑。页面重建不用重新绑。
document.addEventListener('click', (e) => {
  const el = e.target.closest?.('[data-crumb-to]');
  if (!el) return;
  const go = CRUMB_GO[el.dataset.crumbTo];
  if (!go) return;
  e.preventDefault();
  Promise.resolve()
    .then(() => go(el.dataset.crumbArg ?? null))
    .catch((err) => toast(err?.message ?? String(err), 'error'));
});


document.addEventListener('click', (e) => {
  if (!addMenu) return;
  if (e.target.closest('.add-menu')) return; // 点在菜单里
  // 点在**打开它的那颗按钮**上就不收 —— 那颗按钮的 onclick 自己会处理（以前只认 #listAction，
  // 于是从主区那颗「＋ 新建技能」打开时，同一次点击冒泡到这儿就把它关掉了）
  if (addMenuAnchor?.contains(e.target)) return;
  closeAddMenu();
});

 // 原 let flushDetailSave（详情自动保存的回调槽，跨模块读写，2026-10-22 拆分时对象化）
window.addEventListener('pagehide', () => { if (detailSave.flush) detailSave.flush({ keepalive: true }); });



/* 点别处就把「列设置」弹层收起来（点层内不关）。筛选 2026-12-05 已搬进右侧固定栏，不再有弹层 */
document.addEventListener('click', (e) => {
  if (e.target?.closest?.('.kbf')) return;
  const setPop = $('kbColsSetPop');
  if (setPop && !setPop.hidden) setPop.hidden = true;
});



/**
 * Esc = 逐级往后退（清搜索词 → 二级退一级），跟点「返回」同一条路。
 * 右侧栏的筛选一直摊着、没有"收起"这一步，所以只在二级 / 有搜索词时才接管。
 */
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  const setPop = $('kbColsSetPop');
  if (setPop && !setPop.hidden) {
    e.stopPropagation();
    setPop.hidden = true;
    $('kbColsSetBtn')?.focus();
    return;
  }
  if (!S.kbPane && !S.kbSearch) return;
  e.stopPropagation();
  if (S.kbSearch) {
    // 搜索词先清（焦点在搜索框时这一下由输入框自己吃掉，走不到这儿）
    S.kbSearch = '';
    const q = $('kbFilterSearch');
    if (q) q.value = '';
    kbRepaintRows();
  } else {
    S.kbPane = '';
    kbRepaint();
    $('kbSideFilter')?.querySelector('[data-kbf-dim]')?.focus();
  }
});



$('impScan').onclick = (e) => {
  e.preventDefault();
  const root = $('impRoot').value.trim();
  if (root) scanImport(root);
};



$('impOk').onclick = async (e) => {
  e.preventDefault();
  const dirs = [...importPicked];
  if (!dirs.length) return;
  try {
    const r = await post('/api/skills/import', { dirs });
    $('importDlg').close();
    await load();
    openSettings('skills');
    $('impHint').textContent = '';
    toast(`导入 ${r.imported.length} 个${r.skipped.length ? `，跳过 ${r.skipped.length} 个（${r.skipped.map((s) => s.name + '：' + s.reason).join('；')}）` : ''}`);
  } catch (err) { toast(err.message, 'error'); }
};



$('nSkillOk').onclick = async (e) => {
  e.preventDefault();
  const name = $('nSkillName').value.trim();
  if (!name) return toast('skill 需要个名字');
  try {
    const d = await post('/api/skills', {
      name,
      description: $('nSkillDesc').value,
      body: $('nSkillBody').value,
    });
    $('skillDlg').close();
    await load();
    await openSkill(d.skill.name);
  } catch (err) { toast(err.message, 'error'); }
};



$('skAssignSearch').oninput = renderSkAssignList;



$('skAssignOk').onclick = async (e) => {
  e.preventDefault();
  const ids = [...skAssignPicked];
  if (!ids.length) return;
  try {
    await post(`/api/skills/${encodeURIComponent(skAssignSkill)}/personas`, { personaIds: ids });
    $('skAssignDlg').close();
    // 重画「挂在哪些员工上」：技能弹窗开着就重画弹窗（2026-11-22 起点卡片开的是弹窗），
    // 从编辑页发起的才回编辑页 —— 别让挂载动作把人从弹窗里甩出去。
    if (!refreshSkillCard()) await openSkill(skAssignSkill);
  } catch (err) { toast(err.message, 'error'); }
};



$('lkSearch').oninput = renderLinkList;



$('lkOk').onclick = async (e) => {
  e.preventDefault();
  const names = [...linkPicked];
  if (!names.length) return;
  try {
    await post(`/api/personas/${encodeURIComponent(linkPersonaId)}/skills`, { names });
    $('linkSkillDlg').close();
    await searchRefreshDetail();
  } catch (err) { toast(err.message, 'error'); }
};



/** 插件表单弹窗的提交 —— 只注册一次，弹窗里换的是 fields 和 block */
$('plgFormOk').onclick = async (e) => {
  e.preventDefault();
  const d = S.pluginFormDlg;
  if (!d) return;

  const values = {};
  $('plgFormBody').querySelectorAll('[data-field]').forEach((inp) => {
    values[inp.dataset.field] = inp.type === 'checkbox' ? (inp.checked ? '1' : '') : inp.value.trim();
  });
  applyFormDefaults(d.block, values);
  const missing = (d.block.fields ?? []).filter((f) => f.required && !values[f.key]);
  if (missing.length) return toast('这几项得填：' + missing.map((f) => f.label).join('、'));

  $('plgFormOk').disabled = true;
  try {
    const sub = d.block.submit ?? {};
    const method = (sub.method || 'POST').toUpperCase();
    pluginMust(d.plugin, method, sub.api);          // 提交前照查白名单
    const opts = { method };
    if (method !== 'GET') {
      opts.headers = { 'Content-Type': 'application/json' };
      opts.body = JSON.stringify(values);
    }
    await api(sub.api, opts);
    $('plgFormDlg').close();
    S.pluginFormDlg = null;
    // submit.follow（远程连接「添加并连接」）：存完立刻测一次连通性 —— 编辑态不测（按钮叫「保存」）
    if (!d.editing) await runFormFollow(d.plugin, d.block, values);
    await rerenderPanel();   // 宿主可能是工作台面板，也可能是设置页里的「远程连接」
  } catch (err) {
    /*
     * 直接用 `err.message`：`api()`（2026-10-21 重设计）对 4xx 已经把服务端原文拼进去了
     * （「E1051：地址不要带端口，端口填在下面那一格。」），5xx 才是「E5005：服务异常」。
     * 这里**不再自己拼一遍 detail** —— 拼了会绕开 `clipLine` 的 160 字截断，
     * 一整段 fs 报错能把 toast 撑爆。完整原文在 err.detail 和控制台里。
     */
    toast(err.message, 'error');
  } finally {
    $('plgFormOk').disabled = false;
  }
};



$('mSearch').oninput = renderMemberCandidates;
// Enter 别触发表单的隐式提交（method=dialog 会直接把弹窗关掉）——
// 现在弹窗只有在点「拉进来」/ 右上角 × 时才动（2026-11-19）
$('mSearch').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.preventDefault(); });



$('mOk').onclick = async (e) => {
  e.preventDefault();
  const threadId = $('memberDlg').dataset.thread;
  const picked = memberCandidates.filter((p) => memberPicked.has(p.id));
  if (!picked.length) return;
  const personaIds = picked.map((p) => p.id);
  try {
    /*
     * 2026-12-10：候选扩到整个专家库后，「拉进来」对**还没落地**的专家是两步：
     * 先按目录 key 创建成员工（固定 id 与目录一致，见服务端 experts.mjs），再走群加人。
     * 两步都是"把他拉进群"这一个动作的一部分 —— 失败就原地报错，用户重试即可。
     */
    for (const p of picked) {
      if (p.pendingHire) await post(`/api/experts/${encodeURIComponent(p.expertKey)}/hire`);
    }
    await post(`/api/groups/${encodeURIComponent(threadId)}/members`, { personaIds });
    /*
     * 拉完成**不关弹窗**（2026-11-19 用户：「点击拉进来，窗口不要消失，要能继续拉人。
     * 要关闭有上面的关闭按钮」）：已入群的从候选里摘掉、勾选清空，列表原地刷新，
     * 可以接着拉下一批；关闭走右上角 × 或「取消」。
     */
    consumeMemberCandidates(personaIds);
    // 刚落地的专家：目录里的 hired 标记已经过期，置空让下次打开专家库时重拉
    if (picked.some((p) => p.pendingHire)) S.experts = null;
    toast(`已拉进 ${personaIds.length} 人`);
    await refreshGroup(threadId);
  } catch (err) { toast(err.message, 'error'); }
};



// 发起群聊只填群名，群助手默认贺韬；建好后可在群设置里更换。

$('gOk').onclick = async (e) => {
  e.preventDefault();
  /*
   * 群名**本地先拦**（2026-10-20 用户截图：空名点创建，弹「E1006：服务异常」）。
   * 空名根本不用发请求 —— 服务端对空标题回的是通用错误码，界面上就成了
   * "服务异常"，人只会以为系统坏了。这里是单纯的表单没填完。
   */
  const title = $('gTitle').value.trim();
  if (!title) {
    toast('先给群起个名字');
    $('gTitle').focus();
    return;
  }
  try {
    const d = await post('/api/groups', { title, assistantPersonaId: 'p-expert-hetao' });
    $('groupDlg').close();
    await load();
    setNav('messages');
    await openConversation(d.conversation.id);
  } catch (err) { toast(err.message, 'error'); }
};



$('aOk').onclick = async (e) => {
  e.preventDefault();
  const threadId = $('assistantDlg').dataset.thread;
  const picked = $('aList').querySelector('input[name="assistant"]:checked');
  if (!picked) return;
  try {
    await api('/api/groups/' + encodeURIComponent(threadId), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ assistantPersonaId: picked.value }),
    });
    $('assistantDlg').close();
    await refreshGroup(threadId);
  } catch (err) { toast(err.message, 'error'); }
};



/* ---------------------------------------------------------------- 绑定 */

document.querySelectorAll('.nav-btn').forEach((b) => { b.onclick = () => setNav(b.dataset.nav); });


$('scrim').onclick = closeDrawer;



/* ------------------------------------------------ 列表项右键菜单（绑定） */
/*
 * ⚠️ 这一段**必须放在 boot 区**，不许写进 `renderList()`：列表每次 `innerHTML` 重建，
 *    写进去就会重复绑一次监听 —— 轻则同一个动作执行两遍，重则"删除"被执行两次。
 *
 * 为什么走**事件委托**：`#listBody` 是 index.html 里的常驻节点，行是每次重画的。
 * 右键只认带 `data-conv` 的行；空白处不命中 → 保留浏览器原生菜单（右键复制文字这类操作还得能用）。
 * 右键某行**不会**打开该会话：`contextmenu` 不触发 `click`，无需额外阻止。
 */
$('listBody').addEventListener('contextmenu', (e) => {
  /*
   * 工作流模板行（2026-10-29）：右键给「归档 / 删除」。
   * 归档收进左栏底下的「已归档」段、历史实例留着；删除是连实例一起清（确认框里写明）。
   * 跟会话行同一套委托 —— 这里必须留在 boot 区，写进 renderFlowList 会重复绑。
   */
  const tplRow = e.target.closest?.('[data-tpl]');
  if (tplRow) {
    const t = (S.flowTemplates ?? []).find((x) => x.id === tplRow.dataset.tpl);
    if (!t) return; // 列表刚重画、数据没跟上：宁可弹原生菜单，也不弹一个空菜单
    e.preventDefault();
    openCtxMenu(e.clientX, e.clientY, [
      t.archivedAt
        ? { label: '取消归档', run: () => archiveFlowTemplate(t, false) }
        : { label: '归档', run: () => archiveFlowTemplate(t, true) },
      {
        label: '删除',
        danger: true,
        disabled: !!t.builtIn,
        why: t.builtIn ? '内置模板删不掉 —— 不想看到它就归档收起来' : '',
        run: () => deleteFlowTemplate(t),
      },
    ]);
    return;
  }
  const row = e.target.closest?.('[data-conv]');
  if (!row) return;
  const c =
    (S.conversations ?? []).find((x) => x.id === row.dataset.conv) ??
    (S.hiddenConversations ?? []).find((x) => x.id === row.dataset.conv);
  if (!c) return; // 列表刚重画、数据还没跟上：宁可弹原生菜单，也不要弹一个空菜单
  /*
   * 群也给菜单（2026-10-20 用户要求，跟单聊同一套）：删除 / 不显示。
   * 但群这两项的含义比 1:1 重（群没有聊天记录入口、历史是所有成员共享的），
   * 所以两个动作都带二次确认，文案单独写 —— 见 `dissolveGroup` / `removeConversationForever`。
   */
  e.preventDefault();
  const running = c.status === '跑中';
  /*
   * 「已归档」列表里的行（只在 hiddenConversations 里）：它本来就被收着，
   * 再给「不显示/归档」是废话，所以只留「删除」。
   */
  const alreadyHidden = !(S.conversations ?? []).some((x) => x.id === c.id);
  if (alreadyHidden) {
    /*
     * 「已归档」里只会有两种行（见 `archivedConvs`）：已解散的群、员工已删的单聊 ——
     * 都代表"一整档历史"，删下去是全清，菜单得说实话（`wipeScopeOf` 统一判）。
     */
    const wipe = wipeScopeOf(c);
    openCtxMenu(e.clientX, e.clientY, [
      {
        label: wipe ? '删除并清空聊天记录' : '删除',
        danger: true,
        disabled: running,
        why: running ? '这段还在跑，等它跑完或先终止再删' : '',
        run: () => removeConversationForever(c),
      },
    ]);
    return;
  }
  if (c.kind === 'group') {
    /*
     * 解散的群（2026-10-20 用户定稿）：这一行代表的是"这个群的**全部历史**"，
     * 所以第一项是「删除并清空聊天记录」—— 整群连记录一起清（后端按 dissolvedAt 分派）；
     * 第二项「归档」= 收进「已归档」留着（群都没了，"不显示"的语义不成立）。
     * 没解散的群照旧：「删除」删的是**最新这一段**（群和别的段不动），「不显示」整群暂收。
     */
    const dissolved = !!c.dissolvedAt;
    openCtxMenu(e.clientX, e.clientY, [
      {
        label: dissolved ? '删除并清空聊天记录' : '删除',
        danger: true,
        disabled: running,
        why: running ? '这个群还有一段在跑，等它跑完或先终止再删' : '',
        run: () => removeConversationForever(c),
      },
      dissolved
        ? { label: '归档', run: () => hideConversationRow(c, 'archive') }
        : // 群的「不显示」与单聊**同一个动作、同一个接口**：只写 hiddenAt，
          // 成员关系、群助手、记录全都不动（用户 2026-10-20 明确：不显示≠解散）。
          { label: '不显示', run: () => hideConversationRow(c) },
    ]);
    return;
  }
  /*
   * 单聊两项：
   *   · 员工还在 → 「删除」（删这一段）+「不显示」（不占行，聊天记录里照样看得到）
   *   · 员工已删 → 「删除并清空聊天记录」（这一行 = 这个人的全部历史，只删一段就会
   *                留下"看不见的冗余"：剩下的段还在「已归档」里，而他已经没有任何入口了）
   *               +「归档」（从界面彻底收走，数据留库）
   * 两个动作走同一个接口（`/api/conversations/:id`），后端按"人还在不在"分派。
   */
  const personaGone = !(S.personas ?? []).some((p) => p.id === c.personaId);
  const wipe = wipeScopeOf(c);
  openCtxMenu(e.clientX, e.clientY, [
    {
      label: wipe ? '删除并清空聊天记录' : '删除',
      danger: true,
      disabled: running,
      why: running
        ? wipe === 'persona' ? '他还有一段在跑，等它跑完或先终止再删' : '这段还在跑，等它跑完或先终止再删'
        : '',
      run: () => removeConversationForever(c),
    },
    personaGone
      ? { label: '归档', run: () => hideConversationRow(c, 'archive') }
      : { label: '不显示', run: () => hideConversationRow(c) },
  ]);
});



/*
 * 聊天记录抽屉里的行也能右键「删除」（2026-10-20 用户要求，单聊与群同一套）。
 *
 * 为什么也走**委托**：抽屉每次 `paintChatLogDrawer` 都会 `innerHTML` 重建，
 * 逐个绑定必然漏（跟左栏同一课）。`#drawer` 是常驻节点，挂在它上面一劳永逸。
 * 只认 `[data-log]` 行、且抽屉此时确实是「聊天记录」（群设置里没有这种行，双保险）。
 */
$('drawer').addEventListener('contextmenu', (e) => {
  const row = e.target.closest?.('[data-log]');
  if (!row || S.drawerKind !== 'log') return;
  const c = [...(S.conversations ?? []), ...(S.hiddenConversations ?? [])]
    .find((x) => x.id === row.dataset.log);
  if (!c) return;                       // 数据还没跟上：宁可弹原生菜单，也别弹空菜单
  e.preventDefault();
  const running = c.status === '跑中';
  // 整档清空（已解散的群 / 员工已删的单聊）：抽屉里删任何一段 = 全档清掉，菜单得说实话
  const wipe = wipeScopeOf(c);
  openCtxMenu(e.clientX, e.clientY, [
    {
      label: wipe ? '删除并清空聊天记录' : '删除',
      danger: true,
      disabled: running,
      why: running
        ? wipe === 'persona' ? '他还有一段在跑，等它跑完或先终止再删' : '这段还在跑，等它跑完或先终止再删'
        : '',
      run: () => deleteSessionFromLog(c),
    },
  ]);
});



// 点菜单外面收起。用 `mousedown` 而不是 `click`：项自己的 click 里已经先关了，
// 用 click 会跟它抢顺序（有时先关、有时后关，表现为"点了一下什么都没发生"）
// 蒙层 #ctxScrim 要跳过：它自己在 click 里关（mousedown 就关的话，紧跟着的 click
// 会落到蒙层下面那一层页面上，等于"关弹窗顺手点开了底下那一条"）。
// 边缘容差 8px（2026-11-24 用户实报"点边框卡就没了"）：卡带 24px 大投影，看着的
// "卡边"比真实边框大一圈，瞄边框的手常落在边框外 1~3px 的影子里 —— 影子一圈内的
// 点击不算"点外面"，不然卡像被点穿了一样消失。
document.addEventListener('mousedown', (e) => {
  if (e.target.closest?.('#ctxScrim')) return;
  if (e.target.closest?.('#ctxMenu')) return;
  const m = document.getElementById('ctxMenu');
  if (m && !m.hidden) {
    const r = m.getBoundingClientRect();
    const { clientX: x, clientY: y } = e;
    if (x >= r.left - 8 && x <= r.right + 8 && y >= r.top - 8 && y <= r.bottom + 8) return;
  }
  closeCtxMenu();
});


// 滚动必须**capture**：列表在 #listBody 内滚，scroll 不冒泡到 window，
// 不 capture 的话菜单会钉在原地、跟着列表"到处跑"
window.addEventListener('scroll', closeCtxMenu, true);


window.addEventListener('blur', closeCtxMenu);


window.addEventListener('resize', closeCtxMenu);


// 键盘可达（P1-4）：上下键在**可用**项之间轮转；Esc 收起；
// Enter / Space 由 <button> 原生负责，不用自己接
$('ctxMenu').addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { e.preventDefault(); closeCtxMenu(); return; }
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  e.preventDefault();
  const items = [...$('ctxMenu').querySelectorAll('.ctx-item:not([disabled])')];
  if (!items.length) return;
  const at = items.indexOf(document.activeElement);
  const next = e.key === 'ArrowDown' ? (at + 1) % items.length : (at - 1 + items.length) % items.length;
  items[at === -1 ? 0 : next]?.focus();
});



/**
 * 发起流程弹窗的确认。
 *
 * ⚠️ **必须在这儿绑（全局），不能放进 renderWorkbenchGrid**：
 * 那个函数只有渲染工作台时才跑，而"进流程页 / 在流程页刷新"根本不经过工作台 ——
 * 于是按钮没绑上，点它只会**提交表单把弹窗关掉**，什么都不发生、也不报错
 * （用户实报：点发起左边一点变化没有）。这是从"编排入口搬进工作台"那次留下的。
 */
$('fsOk').onclick = (e) => {
  e.preventDefault();
  doStartFlow();
};


// 流程名称：想法变了就跟着预填（用户自己动过名字之后就不再覆盖）
$('fsIntent').addEventListener('input', () => syncFlowTitle());


$('fsTitle').addEventListener('input', () => {
  flowStart.titleTouched = !!$('fsTitle').value.trim();
});



document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  // 右键菜单优先：它压在最上面，Esc 先收它（抽屉开着时两层一起收也无害）
  closeCtxMenu();
  if (S.drawerOpen) closeDrawer();
});


// （下拉的"点别处收起"由公共组件的 click 监听统一处理）
$('search').addEventListener('input', (e) => { S.filter = e.target.value; renderList(); });

/*
 * 搜索框的两个附件（2026-11-02 二十八改）：
 *   · 清空 ×：只做"清框 + 重画"，过滤状态仍归 S.filter 那份单一真相；
 *   · Ctrl/⌘+K：聚焦搜索。框被收起来的页面（工作台/专家库/我的）不抢这个键 ——
 *     否则按下去只看见页面纹丝不动，像快捷键坏了。
 */
$('searchClear')?.addEventListener('click', () => {
  const si = $('search');
  si.value = '';
  S.filter = '';
  renderList();
  si.focus();
});
document.addEventListener('keydown', (e) => {
  if (!(e.key === 'k' || e.key === 'K') || !(e.ctrlKey || e.metaKey)) return;
  const si = $('search');
  if (!si || si.closest('.list-search')?.classList.contains('hidden')) return;
  e.preventDefault();
  si.focus();
  si.select();
});


$('listAction').onclick = () =>
  S.nav === 'contacts' ? openAddMenu(contactAddItems())
  // 代码托管（2026-10-26 三改主从版式）：＋ = 添加仓库（从 GitHub 挑 / 手动接入）。
  // 必须按 route 认，抢在 plugins 分支前面 —— 否则会掉进 openPluginAdd()（那是插件 manifest 的添加表单）。
  : S.route?.view === 'codeRepos' ? openAddMenu(gitAddRepoItems(() => renderGitRepos($('pluginView'))))
  // 工作台：项目页的 ＋ = 新建项目；插件页的 ＋ = 插件 manifest 里的添加表单
  : S.nav === 'plugins' ? (S.projectList ? projectDialog() : openPluginAdd())
  // 项目（2026-12-05 升成一级栏）：列表态 = 新建项目；看板态（no-list）那颗 ＋ 是隐藏的
  : S.nav === 'projects' ? projectDialog()
  // 工作流两种模式：编排模板（＋ = 新建模板）/ 看发起记录（＋ = 发起一条）
  : S.nav === 'workflows' ? (S.flowMode === 'run' ? openFlowStart(S.flowTemplate) : newTemplateDialog())
  : openGroupDialog();


// 2026-11-11 Phase 2：新建员工整段撤掉（岗位固定、只能从专家库雇佣），
// 原来的「创建并进入对话」提交（pOk）随 personaDlg 一起删。



// ⚠️ 按**按钮自己的状态**判断走哪条路（stopping = 正在跑，点它是"停止生成"）。
//    别去依赖 S.running 那类会滞后于界面的状态：这个仓库里踩过 ——
//    依赖外部状态判断，结果按钮点不动，看着像"点了没反应"。
$('send').onclick = () =>
  ($('send').classList.contains('stopping') ? stopChatRun() : send()).catch((e) => toast(e.message, 'error'));



$('input').addEventListener('input', updateMentionPop);


$('input').addEventListener('click', updateMentionPop);


$('input').addEventListener('blur', () => setTimeout(closeMentionPop, 150));


/* 「＋」菜单（2026-11-16 起只剩上传文件）：桌面朝上弹小卡片，手机端（mobile.css）
   是贴底抽屉，蒙层是菜单自己的 ::before —— 伪元素不是事件目标，点蒙层时 target
   就是 #attachMenu 本体，按"点本体"收起。 */
$('attach').onclick = (e) => {
  e.stopPropagation();
  const m = $('attachMenu');
  m.hidden = !m.hidden;
};
$('attFile').onclick = () => { $('attachMenu').hidden = true; $('filePick').click(); };
document.addEventListener('click', (e) => {
  const m = $('attachMenu');
  if (!m) return;
  if (e.target === m || !e.target.closest?.('.att-wrap')) m.hidden = true;
});

/* 附件（2026-10-23）：菜单里选文件、Ctrl+V 直接贴图 —— 都是 addAtts 的两个入口 */
$('filePick').addEventListener('change', () => { addAtts($('filePick').files); $('filePick').value = ''; });
$('input').addEventListener('paste', (e) => {
  const files = [...(e.clipboardData?.files ?? [])];
  if (files.length) {
    // 贴的是文件（截图、复制的图片文件）就收下来，别让 <img> 的二进制糊进文本框
    e.preventDefault();
    addAtts(files);
  }
});


$('input').addEventListener('keydown', (e) => {
  /* 输入法选词/上屏的那个回车不是"发送"（2026-12-04 补，与任务卡评论区同一条规矩）：
     Chrome 给 isComposing，旧内核给 keyCode 229。必须放在**最前面** ——
     下面选人列表那条分支也抢回车，正在拼字时更不该被它截走。 */
  if (e.isComposing || e.keyCode === 229) return;
  // 选人列表开着的时候，上下键和回车归它用
  if (mentionPop.open) {
    const n = mentionPop.matches.length;
    if (e.key === 'ArrowDown') { e.preventDefault(); mentionPop.index = (mentionPop.index + 1) % n; updateMentionPop(); return; }
    if (e.key === 'ArrowUp') { e.preventDefault(); mentionPop.index = (mentionPop.index - 1 + n) % n; updateMentionPop(); return; }
    if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); insertMention(mentionPop.index); return; }
    if (e.key === 'Escape') { e.preventDefault(); closeMentionPop(); return; }
  }
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send().catch((x) => toast(x.message, 'error')); }
});



setBusy(false);


// 主题要在首屏渲染前定下来，否则会闪一下深色再变浅色
// 手机形态砍掉「跟随系统」（2026-11-17）：存着的 system 在手机上按浅色落地，不写回，
// 桌面宽屏读到同一个 system 仍走跟随系统 —— 两种形态互不污染。
try { S.theme = normalizeTheme(localStorage.getItem(THEME_KEY) || 'system'); }
catch { S.theme = 'system'; }


S.secCollapsed = readCollapsed();


setComposer(false);

   // 还没选会话，输入区先收起
applyTheme();

// 自绘标题栏（2026-11-28）：桌面壳里接上最小化/最大化/关闭三颗按钮。
// 显示与否由 <head> 的内联脚本定的 html.tb-shell 管（抢首帧），这里只负责接线；
// 浏览器 / PWA / Android 壳里 initTitlebar 直接返回，一个节点都不动。
initTitlebar();

boot();

// 版本号看「我的」页页脚 / 设置里的版本行（js/settings.mjs，数据来自服务端 hello.version）；
// 窗口标题栏 2026-11-24 起定名「BANDI」、不带版本（见 apps/desktop/src/lib.rs 的 window_title），
// 前端这里没有要填的东西。


// 全局事件流（SSE）：后台有人往任何会话说话，开着的窗口和左栏立刻跟上（见 js/events.mjs）
startEvents();


startVersionWatch();

// 启动完成的路标：index.html 里的看门狗拿它判"这张模块图活着"（见那里的注释）
window.__appBooted = true;
