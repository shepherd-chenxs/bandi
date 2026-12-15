/* skills.mjs —— 技能、从 GitHub 挑仓库（放进弹窗里）、定时任务、从本地导入、技能 → 发给数字员工（反方向挂载）。
 * 2026-10-22 由 app.js（15537 行单文件）拆出，原生 ESM、无打包器；逻辑逐字搬运。 */
import { esc, mdRender, personaCan, roleNameOf, savePlace, setRoute, toast } from './shell.mjs';
import { ICON_BRANCH, ICON_CLOUD, ICON_EDIT, ICON_FOLDER, ICON_PLAY, ICON_SYNC, ICON_TAG, ICON_TRASH, api, createCombo, createDateTimePick, cut, dtMin, failHtml, initial, openCtxMenu, post, wireDialogHead } from './ui.mjs';
import { load, setNav } from './state.mjs';
import { openSettings } from './settings.mjs';
import { setListTitle } from './flowpages.mjs';
import { breadcrumb, headRow } from './connectors.mjs';
import { confirmDo, askCheckbox } from './machine.mjs';
import { openAddMenu, closeAddMenu, addMenu, renderList, showView, skillAddItems } from './list-pane.mjs';
import { pickLocalDir, openProjectDetail, openTaskCardDialog, KB_ICON_BACK, KB_ICON_PLUS, TL_ICON_SEARCH } from './projects.mjs';
/* 手机上的选择一律走任务面板那张全屏选择页（2026-11-06 用户："参考任务面板的新建任务"） */
import { mbClosePicker, mbOpenPicker } from './chat.mjs';

import { $, S } from './core.mjs';
import { registerLayer, registerUp } from './navstack.mjs';

/* 提交卡两组文件的折叠态（模块级 —— renderGitRepos 每次刷新重建 fillChanges，
 * 状态放这儿才能跨刷新保留；false = 展开，默认全展开） */
const chgFold = { chg: false, untr: false };
/* 勾选提交（2026-10-27，用户："加选择框允许选择提交"）：记**没勾**的路径（缺省全选，
 * 新出现的文件天然勾上）；chgSelRepo 认仓库 —— 换仓库清空。 */
const chgUnsel = new Set();
let chgSelRepo = null;



/* ---------------------------------------------------------------- 技能 */

/**
 * 技能**编辑页**（自建技能的正文在这里改）。
 *
 * 2026-11-22 起它不再是"点卡片的默认去处" —— 卡片点开是弹窗（`openSkillCard`），
 * 只显示简介。这条路径只剩两个入口：新建技能创建完之后，以及弹窗里的「编辑正文」。
 * 内置技能到不了这里（弹窗不给那个按钮，正文服务端也不下发）。
 */
export async function openSkill(name) {
  const d = await api('/api/skills/' + encodeURIComponent(name));
  /* 内置技能没有正文（服务端不下发，`bodyHidden`）→ 没有可编辑的东西，
     别把人丢进一个空编辑页；直接开弹窗（含位置记忆里残留的旧 route）。 */
  if (d.skill.bodyHidden) {
    skCardName = d.skill.name;
    paintSkillCard(d.skill, d.personas ?? []);
    if (!$('skViewDlg').open) $('skViewDlg').showModal();
    return;
  }
  setRoute('skill', { name });
  S.skill = d.skill;
  showView('settings'); // 技能现在住在「设置 → 技能」里，主区还是 settingsView
  renderList();
  renderSkillEditor(d.skill, false, d.personas ?? []);
  savePlace();
}

/**
 * 技能**弹窗**（2026-11-22 用户拍板："技能页改成弹窗显示，不要显示技能的详细内容，
 * 只要显示简介就行" —— 保护 skill 的隐私）。
 *
 * 弹窗里只有：名字 / 描述 / 挂在谁身上 / 动作。**没有正文**（连折叠都没有）：
 *   · 内置技能：服务端就不下发正文（`body` 置空 + `bodyHidden`，见 routes/skill.mjs），
 *     界面上也没有编辑入口 —— 想要改它只能复制一个改名新建；
 *   · 自建技能：多一个「编辑正文」，点了才进 `openSkill` 那条编辑页。
 *
 * 不动路由：弹窗是暂态的（关掉就回到卡片墙），没必要为一层弹窗往历史里压格子。
 */
let skCardName = null; // 弹窗当前那张卡的技能名（挂载完回来重画用）

export async function openSkillCard(name) {
  const d = await api('/api/skills/' + encodeURIComponent(name));
  skCardName = d.skill.name;
  paintSkillCard(d.skill, d.personas ?? []);
  const dlg = $('skViewDlg');
  if (!dlg.open) dlg.showModal();
  return d;
}

/** 画弹窗本体（首开与"挂载后重画"共用这一份，别写两份） */
function paintSkillCard(skill, personas) {
  const builtin = !!skill.builtin;
  $('skvAvatar').textContent = initial(skill.name);
  $('skvName').textContent = skill.name;
  $('skvBuiltin').hidden = !builtin;
  $('skvDesc').textContent = (skill.description || '').trim() || '（还没写描述 —— 模型靠这一句决定什么时候用它）';
  $('skvCount').textContent = personas.length ? String(personas.length) : '';
  $('skvChips').innerHTML = personas.length
    ? personas.map((p) => `<span class="chip" style="padding:1px 10px">${esc(p.name)}</span>`).join('')
    : '<span class="dim" style="font-size:12px">还没挂给任何人</span>';
  $('skvEdit').hidden = builtin;
  $('skvDelete').hidden = builtin;

  $('skvEdit').onclick = () => {
    $('skViewDlg').close();
    openSkill(skill.name).catch((e) => toast(e.message, 'error'));
  };

  $('skvDelete').onclick = async () => {
    if (!(await confirmDo(`删掉技能「${skill.name}」？\n文件会被删除，所有挂载一并解除。`))) return;
    try {
      await api('/api/skills/' + encodeURIComponent(skill.name), { method: 'DELETE' });
      $('skViewDlg').close();
      S.skill = null;
      await load();
      openSettings('skills'); // 删完回卡片列表
    } catch (err) { toast(err.message, 'error'); }
  };

  $('skvAssign').onclick = () => openSkillAssignDialog(skill.name, personas.map((p) => p.id));
}

/** 挂载完回到弹窗重画（弹窗开着时用；关着说明是从编辑页发起的，那边自己重画） */
export function refreshSkillCard() {
  if (!skCardName || !$('skViewDlg').open) return false;
  openSkillCard(skCardName).catch((e) => toast(e.message, 'error'));
  return true;
}



/**
 * 「设置 → 技能」的主区：所有技能铺成卡片。
 *
 * 为什么列表画在**主区**而不是左栏：设置页的左栏固定是分节列表。
 * 要是点「技能」之后把左栏换成技能列表，分节列表就没了 ——
 * 想去别的节只能再点一次左下的齿轮，然后又被 `S.settingsSection` 带回技能，来回绕。
 *
 * 「＋」也在这儿（`#listAction` 那个在设置页是隐藏的，见 setNav）。
 */

/**
 * 「工作台 → 研发 → 代码托管」（2026-10-17）。
 *
 * 用户：我有很多个 git 仓库 —— 所以这里是一张**仓库清单**：
 *   连接 GitHub（fine-grained PAT）→ 从账号里挑仓库接入（克隆到数据目录）→ 数字员工在那个目录里干活。
 * 项目 / 任务卡引用仓库，不把每个仓库硬变成项目。
 *
 * 加仓库只有一个入口：清单标题上的「＋ 添加仓库」→ 选「从 GitHub 添加」或「手动接入」
 * → 各自开弹窗操作（2026-10-17）。
 *
 * 安全：只回显令牌掩码（头 2 + 18 个星号 + 尾 4）；克隆/拉取走请求头带令牌
 * （`.git/config` 里不留带令牌的 URL）。
 */
/* --------------------------------------------- 从 GitHub 挑仓库（放进弹窗里） */
/**
 * 「从 GitHub 添加」：列出**令牌能访问的仓库**，挑一个去接入。
 *
 * 这一段以前是**页面上「从 GitHub 添加」那一整块**（2026-10-17 挪进弹窗的）：
 * 它只在"要加仓库"那一刻才用得上，却常驻在页面底部 —— 平时是噪音，
 * 而且跟上面的「代码仓库」清单是**两处列表**，看着像两个东西。
 * 现在收进「＋ 添加仓库」的菜单里，页面只剩一张清单。
 *
 * `mount` 传进来是给弹窗用的（挂到弹窗的 <form> 里）；传 null 就退回页面上的旧位置。
 *
 * 行是**选中**、不是"点了就接"（2026-10-17 改的）：原来每行一颗「接入」按钮，
 * 点下去立刻开始克隆 —— 在一张几十个仓库的清单里，手一抖点错行就得等它克隆完再删。
 * 现在是"先挑、再确认"：选中哪行，弹窗底部那颗「接入」就作用于哪个。
 */
/*
 * GitHub 连接弹窗（2026-10-26 五改；2026-10-30 从 renderGitRepos 提到模块级）：
 * 连接相关的所有东西都收进来 —— 令牌表单 / 掩码 + 状态 + 断开、帮助、whoami 补字。
 * 动态建 dialog（machine.mjs openAddHostDlg 同款）：建完 wireDialogHead 包吸顶头，
 * close 即 remove —— 控件 id 每开一次都是新的，不存在重画冲绑定的老问题。
 * `st`：调用方手里有就传（代码托管页省一次请求）；不传自己查 /api/git/status
 * （添加仓库弹窗里的「点击连接」就是这么用的）。`onDone`：连接/断开成功后的刷新回调。
 * whoami 仍然**开了弹窗再问**：不挡渲染，回来只补「@login」一小段。
 */
export async function openGitConnDlg(st = null, onDone = null) {
  if (!st) {
    try {
      st = await api('/api/git/status');
    } catch {
      st = { connected: false };
    }
  }
  const refresh = async () => {
    await onDone?.();
  };
  const dlg = document.createElement('dialog');
    dlg.className = 'gr-conn-dlg';
    const form = document.createElement('form');
    form.method = 'dialog';
    form.innerHTML = `
      <b>GitHub 访问令牌（PAT）</b>
      <div class="gr-dlg-body">
        ${
          st.connected
            ? `<div class="gr-dlg-row">
                 <input class="locked" value="${esc(st.hint || '******')}" readonly
                        aria-label="已保存的令牌，只显示头 2 位和尾 4 位" />
                 <button type="button" class="mini auto" id="gitDisconnect"
                         title="断开 GitHub（已接入的仓库记录和本地克隆都保留）">断开连接</button>
               </div>
               <div class="gr-dlg-row">
                 <span class="gr-dlg-status"><b style="color:var(--ok)">已连接</b><span id="gitWho">${
                   st.login ? ` —— @${esc(st.login)}` : ''
                 }</span></span>
               </div>`
            : `<div class="gr-dlg-row">
                 <div class="plg-pw">
                   <input id="gitToken" type="password" placeholder="粘贴Fine-grained personal access tokens" autocomplete="off" />
                   <button type="button" class="plg-eye" id="gitTokenEye" title="显示 / 隐藏令牌"><svg class="ic-eye" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6z"></path><circle cx="12" cy="12" r="2.6"></circle></svg><svg class="ic-eye-off" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 8a10.645 10.645 0 0 0 20 0"></path><path d="m15 18-.722-3.25"></path><path d="m20 15-1.726-2.05"></path><path d="m4 15 1.726-2.05"></path><path d="m9 18 .722-3.25"></path></svg></button>
                 </div>
                 <button type="button" class="primary" id="gitConnect">保存令牌</button>
               </div>`
        }
        ${/* 怎么拿令牌直接铺开（2026-10-26 六改，用户："把怎么拿令牌显示出来"），不再藏帮助按钮里 */ ''}
        <div class="gr-dlg-help">${GIT_TOKEN_HELP}</div>
      </div>`;
    dlg.append(form);
    document.body.append(dlg);
    wireDialogHead(form); // 动态建的弹窗自己包一次吸顶头（标题 + ×）
    dlg.addEventListener('close', () => dlg.remove());

    if (st.connected) {
      api('/api/git/whoami')
        .then((w) => {
          const el = form.querySelector('#gitWho');
          if (!el) return;
          if (w?.login) el.textContent = ` —— @${w.login}`;
          else if (w?.error) el.textContent = ' · 连接状态没验上（网络没通）';
        })
        .catch(() => {
          const el = form.querySelector('#gitWho');
          if (el) el.textContent = ' · 连接状态没验上（网络没通）';
        });
    }

    /* 令牌框的小眼睛（2026-11-20 用户："这里的眼睛怎么没了"）：跟插件表单的 .plg-eye 同一套，
       点一下在密码/明文之间切。 */
    form.querySelector('#gitTokenEye')?.addEventListener('click', (e) => {
      const inp = form.querySelector('#gitToken');
      const show = inp.type === 'password';
      inp.type = show ? 'text' : 'password';
      e.currentTarget.classList.toggle('on', show);
    });

    form.querySelector('#gitConnect')?.addEventListener('click', async () => {
      const token = form.querySelector('#gitToken').value.trim();
      if (!token) return toast('先把令牌粘进来');
      const btn = form.querySelector('#gitConnect');
      btn.disabled = true;
      btn.textContent = '验证中…';
      try {
        const r = await api('/api/git/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token }),
        });
        toast(`已连接：@${r.login}`);
        dlg.close();
        await refresh();
      } catch (err) {
        btn.disabled = false;
        btn.textContent = '保存令牌';
        toast(err.message, 'error');
      }
    });
    form.querySelector('#gitDisconnect')?.addEventListener('click', async () => {
      if (!(await confirmDo('断开 GitHub？已接入的仓库记录和本地克隆都保留。'))) return;
      try {
        await api('/api/git/token', { method: 'DELETE' });
        dlg.close();
        await refresh();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
    dlg.showModal();
  }

export async function mountGitAvailPicker(mount, onDone, onSelect = null) {
  const box = mount ?? $('gitAvail');
  if (!box) return;
  box.innerHTML = '<div class="sk-blank">拉取中…</div>';

  let available = [];
  try {
    available = (await api('/api/git/available')).repos ?? [];
  } catch (e) {
    /*
     * 错误码从话里摘掉（2026-10-30 用户："文案改成：还没连接 GitHub（…）"）：
     * 「还没连接」本来就是一句完整的人话，前缀「拉不到仓库清单」+ 「E1063：」纯属噪音；
     * 别的错（网络/权限）保留一句来源说明，否则不知道是哪儿出的问题。
     */
    const msg = String(e?.message ?? e).replace(/^E\d{4}：/, '');
    if (/还没连接 GitHub/.test(msg)) {
      /* 未连接（2026-10-30 用户："改成：GitHub 未连接，点击连接"）：文案本身可点，
         点了直接开 GitHub 连接弹窗，连上后原地重拉清单 —— 不用关弹窗绕去代码托管页。 */
      box.innerHTML =
        '<div class="empty" style="padding:12px 4px"><a href="#" id="gitConnLink" class="git-conn-link">GitHub 未配置访问令牌，去配置</a></div>';
      box.querySelector('#gitConnLink').onclick = async (e2) => {
        e2.preventDefault();
        await openGitConnDlg(null, () => mountGitAvailPicker(box, onDone, onSelect));
      };
    } else {
      box.innerHTML = `<div class="empty" style="padding:12px 4px">拉不到仓库清单：${esc(msg)}</div>`;
    }
    return;
  }

  /*
   * `selected` 是**当前选中的仓库全名**（不是按钮）：清单会因为搜索被重绘，
   * 选中态放在 DOM 的 class 上会被 `innerHTML =` 冲掉 —— 存成字符串再拿它重画。
   */
  let selected = null;

  const draw = (q = '') => {
    const kw = q.trim().toLowerCase();
    const list = available.filter((r) => !kw || r.fullName.toLowerCase().includes(kw));
    // 选中的那个被搜没了就别再留着（否则底部按钮会作用在一个看不见的仓库上）
    if (selected && !list.some((r) => r.fullName === selected)) selected = null;
    /* 行改**单行**（2026-10-30 用户："这个界面改成参考图（IDEA 克隆仓库）这种"）：
       名字 + 徽标挤一行，描述不再铺两行 —— IDEA 的清单就是一列名字，选中高亮就够。 */
    box.innerHTML = list.length
      ? list
          .map(
            (r) => `<div class="sk-row pickable${r.connected ? ' done' : ''}${
              r.fullName === selected ? ' on' : ''
            }" data-git-pick="${esc(r.fullName)}" role="button" tabindex="0" title="${esc(r.description || '')}">
              <b class="gp-name">${esc(r.fullName)}</b>
              ${r.isPrivate ? '<span class="pill">私有</span>' : ''}
              ${r.canWrite === false ? '<span class="pill" title="能克隆，推代码会被拒（token 没给它写权限）">只读</span>' : ''}
              ${r.connected ? '<span class="pill" title="已经接进来了 —— 在「代码仓库」清单里">已接入</span>' : ''}
            </div>`,
          )
          .join('')
      : '<div class="sk-blank">没有匹配的仓库</div>';

    // 已接入的行不参与选择：再接一次只会得到"这个仓库已经接入了"
    box.querySelectorAll('.sk-row.pickable:not(.done)').forEach((el) => {
      const pick = () => {
        selected = el.dataset.gitPick;
        box.querySelectorAll('.sk-row.on').forEach((x) => x.classList.remove('on'));
        el.classList.add('on');
        onSelect?.(selected);
      };
      el.onclick = (e) => {
        e.preventDefault();
        pick();
      };
      el.onkeydown = (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          pick();
        }
      };
    });
    onSelect?.(selected);
  };
  draw();
  // 搜索框是清单的**兄弟**节点（弹窗里、页面上都是），所以从公共父节点上找，别用 $('gitFilter')
  const filter = box.parentElement?.querySelector('#gitFilter');
  if (filter) filter.oninput = () => draw(filter.value);
}



/**
 * 「添加仓库」弹窗（2026-10-30 用户："这个界面改成参考图（IDEA 克隆仓库）这种"）。
 *
 * 版式对齐 IDEA 的「克隆仓库」：**左边来源、右边清单、底部目录行、右下动作** ——
 *   · 左侧两块来源：GitHub（@帐号 / 无帐户）、本地代码托管（只记路径不联网）；
 *   · 右边跟着来源换内容：GitHub = 搜索框 + 仓库单行清单；本地 = 名字 + 目录；
 *   · 底部「目录」行（IDEA 同款）：GitHub 来源下，留空 = 克隆到平台数据目录，
 *     填了 = 用这个目录里现成的克隆（不再像原来那样弹第二层问"克隆还是本地"）。
 */
export async function openGitPickDialog(onDone) {
  const dlg = document.createElement('dialog');
  dlg.id = 'gitPickDlg';
  let st = null;
  try {
    st = await api('/api/git/status');
  } catch {
    /* 状态拿不到就当未连接，左侧照样画 */
  }
  /* 默认克隆基目录（2026-10-30 用户定稿，IDEA 同款）：「目录」格初始显示它，
     URL 里认出项目名后拼在后面；拿不到就空着 —— 留空仍走服务端的默认。 */
  let baseDir = '';
  try {
    baseDir = (await api('/api/git/repos-dir'))?.dir ?? '';
  } catch {
    /* 服务端旧版没这条 —— 目录格留空，行为退回"留空=数据目录" */
  }
  dlg.innerHTML = `
    <form method="dialog">
      <b>添加仓库</b>
      <div class="gp-wrap">
        <aside class="gp-side">
          <div class="gp-src on" data-src="gh">
            <span class="gp-ic">${ICON_CLOUD}</span>
            <span class="gp-src-t"><b>GitHub</b><em>${st?.connected ? (st.login ? `@${esc(st.login)}` : '已连接') : '无帐户'}</em></span>
          </div>
          <div class="gp-src" data-src="url">
            <span class="gp-ic">${ICON_BRANCH}</span>
            <span class="gp-src-t"><b>仓库 URL</b><em>粘贴地址直接克隆</em></span>
          </div>
          <div class="gp-src" data-src="local">
            <span class="gp-ic">${ICON_FOLDER}</span>
            <span class="gp-src-t"><b>本地代码托管</b><em>只记路径，不联网</em></span>
          </div>
        </aside>
        <div class="gp-main">
          <div id="gpGhPane">
            <input id="gitFilter" placeholder="搜仓库名…" />
            <div id="gitAvail" class="git-avail-box"><div class="sk-blank">拉取中…</div></div>
            <div class="gp-field" title="目录 = 默认目录 + 选中仓库的名字；也可以自己改或点「选择」">
              <label class="gp-lb">目录</label>
              <div class="row-with-btn">
                <input id="gitPickDir" autocomplete="off" spellcheck="false" />
                <button type="button" id="gitGhDirPick">选择</button>
              </div>
            </div>
          </div>
          <div id="gpUrlPane" hidden>
            <div class="gp-field">
              <label class="gp-lb">URL</label>
              <input id="gitUrlInput" autocomplete="off" spellcheck="false" />
            </div>
            <div class="gp-field" title="目录 = 默认目录 + 从 URL 认出的项目名；也可以点「选择」自己定">
              <label class="gp-lb">目录</label>
              <div class="row-with-btn">
                <input id="gitUrlDir" autocomplete="off" spellcheck="false" />
                <button type="button" id="gitUrlDirPick">选择</button>
              </div>
            </div>
            <div class="gp-note">github.com 的地址按 GitHub 仓库接入（有 PR / 合并）；其它站的地址照常克隆，只是不出 GitHub 那套 PR。</div>
          </div>
          <div id="gpLocalPane" hidden>
            <div class="gp-field">
              <label class="gp-lb">本地目录（代码所在的位置）</label>
              <div class="row-with-btn">
                <input id="gitManualPath2" placeholder="例如：D:\\我的项目\\my-app" autocomplete="off" spellcheck="false" />
                <button type="button" id="gitLocalPick2">选择</button>
              </div>
            </div>
            <div class="gp-note">平台只记路径：不复制代码、不联网查元数据。提交、推送、切分支照常；没有 GitHub 身份就不出 PR / 合并。</div>
          </div>
        </div>
      </div>
      <div class="dlg-actions">
        <button type="button" value="cancel">取消</button>
        <button class="primary" type="button" id="gitPickOk" disabled>接入</button>
      </div>
    </form>`;
  document.body.append(dlg);
  wireDialogHead(dlg.querySelector('form'));
  dlg.addEventListener('close', () => dlg.remove());
  dlg.showModal();

  /*
   * 从弹窗里接完一个仓库就**把弹窗一起关掉**回到页面看清单 ——
   * 不停在弹窗里：弹窗里那张列表不会自己重绘，留着会显示"还没接入"的旧状态。
   */
  const done = async () => {
    dlg.close();
    await onDone();
  };

  const okBtn = $('gitPickOk');
  let src = 'gh';          // 当前来源：gh = 从 GitHub 挑；url = 粘贴地址；local = 本地代码托管
  let picked = null;       // GitHub 来源下选中的仓库全名

  /*
   * 目录自动拼（2026-10-30 用户定稿，IDEA 同款）：
   *   URL 空着 → 目录格显示**默认基目录**；URL 里认出项目名 → 拼上去（基目录 + 项目名）；
   *   用户**改过目录**或点过「选择」→ 认用户的，不再自动覆盖（每个来源各记各的）。
   */
  const dirTouched = { gh: false, url: false };
  const joinDir = (name) => {
    if (!baseDir) return '';
    const sep = baseDir.includes('\\') || /^[A-Za-z]:/.test(baseDir) ? '\\' : '/';
    return baseDir.endsWith('\\') || baseDir.endsWith('/') ? baseDir + name : baseDir + sep + name;
  };
  /* 从 URL 里认项目名：取最后一段、去掉 .git；认不出（还没粘全）返回 null */
  const projectNameOf = (raw) => {
    const s = String(raw ?? '').trim();
    if (!s) return null;
    const last = s.replace(/\.git\/?$/i, '').split(/[/:]/).filter(Boolean).pop();
    return /^[\w.-]+$/.test(last ?? '') ? last : null;
  };
  const syncDir = (pane) => {
    if (dirTouched[pane]) return;
    const input = pane === 'gh' ? $('gitPickDir') : $('gitUrlDir');
    if (!input) return;
    const name = pane === 'gh'
      ? (picked ? picked.split('/').pop() : null)
      : projectNameOf($('gitUrlInput').value);
    input.value = joinDir(name ?? '');
  };

  /* 来源切换：右侧换面板，按钮跟来源算可用性 */
  const setSrc = (next) => {
    src = next;
    dlg.querySelectorAll('.gp-src').forEach((el) => el.classList.toggle('on', el.dataset.src === src));
    $('gpGhPane').hidden = src !== 'gh';
    $('gpUrlPane').hidden = src !== 'url';
    $('gpLocalPane').hidden = src !== 'local';
    syncOk();
  };
  const syncOk = () => {
    if (src === 'gh') {
      okBtn.disabled = !picked;
      okBtn.textContent = picked ? `接入 ${picked}` : '接入';
    } else if (src === 'url') {
      okBtn.disabled = !$('gitUrlInput').value.trim();
      okBtn.textContent = '接入';
    } else {
      const ok = $('gitManualPath2').value.trim();
      okBtn.disabled = !ok;
      okBtn.textContent = '接入';
    }
  };
  dlg.querySelectorAll('.gp-src').forEach((el) => {
    el.onclick = () => setSrc(el.dataset.src);
  });

  /* 统一提交：两种来源最后都是同一条 POST —— 服务端按名字形状自己分流（owner/name = GitHub） */
  okBtn.onclick = async (e) => {
    e.preventDefault();
    const btn = okBtn;
    let body;
    let label;
    if (src === 'gh') {
      if (!picked) return;
      const dir = $('gitPickDir').value.trim();
      /* 目录 = 基目录本身（还没拼上项目名，比如没选中就点不了；防御一下）→ 当作没填，走服务端默认 */
      const ghDir = dir && dir !== baseDir ? dir : '';
      body = { fullName: picked, ...(ghDir ? { localPath: ghDir } : {}) };
      label = picked;
    } else if (src === 'url') {
      const remoteUrl = $('gitUrlInput').value.trim();
      if (!remoteUrl) return toast('URL 不能空', 'error');
      const dir = $('gitUrlDir').value.trim();
      const urlDir = dir && dir !== baseDir ? dir : '';
      body = { remoteUrl, ...(urlDir ? { localPath: urlDir } : {}) };
      label = remoteUrl; // 名字服务端从 URL 反推，toast 用它返回的 fullName
    } else {
      const localPath = $('gitManualPath2').value.trim();
      if (!localPath) return toast('本地目录不能空 —— 托管的代码就在这个目录里', 'error');
      /* 名字不让用户起了（2026-10-30 用户要求"去掉，用默认名，做到统一"）：
         跟 URL 来源一个套路 —— 自动认，取目录路径的最后一段（去尾分隔符）当仓库名 */
      const fullName = localPath.replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean).pop() || '';
      if (!fullName) return toast('认不出这个路径的目录名，换一个正常写法的路径', 'error');
      body = { fullName, localPath };
      label = fullName;
    }
    btn.disabled = true;
    btn.textContent = '接入中…';
    try {
      const r = await api('/api/git/repos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      dlg.close();
      await onDone();
      toast(`${r.repo.fullName || label} 已接入（${r.note}）\n${r.repo.localPath}${r.warning ? '\n\n⚠️ ' + r.warning : ''}`);
    } catch (err) {
      btn.disabled = false;
      toast(err.message, 'error');
    }
  };

  /* 本地 / URL 两个来源的「选择」：原生目录对话框（桌面壳提供），同一个目录选择器 */
  const wireDirPick = (btnId, inputId) => {
    $(btnId).onclick = async () => {
      const input = $(inputId);
      const btn = $(btnId);
      btn.disabled = true;
      btn.textContent = '…';
      try {
        const p = await pickLocalDir({ title: '选择代码所在的本地目录', startPath: input.value.trim() });
        if (p) input.value = p;
      } catch (e2) {
        toast(e2.message, 'error');
      } finally {
        btn.disabled = false;
        btn.textContent = '选择';
      }
      syncOk();
    };
  };
  wireDirPick('gitUrlDirPick', 'gitUrlDir');
  wireDirPick('gitLocalPick2', 'gitManualPath2');
  wireDirPick('gitGhDirPick', 'gitPickDir');
  /* 用户亲手改了目录或点过「选择」→ 这个来源的目录不再自动拼 */
  $('gitUrlDir').addEventListener('input', () => { dirTouched.url = true; syncOk(); });
  $('gitPickDir').addEventListener('input', () => { dirTouched.gh = true; syncOk(); });
  $('gitUrlDirPick').addEventListener('click', () => { dirTouched.url = true; });
  $('gitGhDirPick').addEventListener('click', () => { dirTouched.gh = true; });
  /* URL 每次变化都重算目录（除非用户已接管目录格） */
  $('gitUrlInput').addEventListener('input', () => { syncDir('url'); syncOk(); });
  $('gitManualPath2').addEventListener('input', syncOk);
  syncDir('gh');
  syncDir('url');

  await mountGitAvailPicker(dlg.querySelector('#gitAvail'), done, (fullName) => {
    picked = fullName;
    syncDir('gh');
    // 弹窗可能已经关了（接完一个就关）—— 关了就别再去摸按钮
    if (!dlg.isConnected) return;
    syncOk();
  });
}



/* 「怎么拿令牌」—— 一段分步骤的说明，就挂在「GitHub 连接」标题旁那颗「?」上。
 *
 * 为什么只在「?」里、不在输入框下面也贴一份（2026-10-17）：原来表单下面确实贴着一份，
 * 但那等于**同一段话在页面上出现两次**（而且连上之后表单没了、只剩「?」，两处还在时才显得多余）。
 * 「?」在**连上与没连上时都在** —— 而"给下一个仓库补授权""令牌 90 天到期要换"
 * 恰恰是**连着的时候**才要照着做，所以放在「?」里是覆盖面更全的那一处。 */
export const GIT_TOKEN_HELP = `
  <div class="gr-help-title">令牌获取步骤</div>
  <ol class="gr-help-steps">
    <li>在 GitHub 中创建：Settings → Developer settings → Personal access tokens → <b>Fine-grained tokens</b></li>
    <li>点击 Add permissions，勾选 Contents 和 Pull requests 权限：
      <ul class="gr-help-perms">
        <li><b>Contents: Read and write</b><span>用于克隆仓库、推送分支及合并</span></li>
        <li><b>Pull requests: Read and write</b><span>用于在平台内创建 Pull Request</span></li>
      </ul>
    </li>
    <li>Repository access：选择需要接入的仓库</li>
  </ol>
  <p class="gr-help-foot">令牌仅保存在本机数据目录，不写入日志。
  <a class="help-link" href="https://github.com/settings/personal-access-tokens"
     target="_blank" rel="noreferrer">前往 GitHub 创建 →</a></p>`;



/**
 * 「工作台 → 研发 → 代码托管」整页（2026-10-26 二改）。
 *
 * 为什么要有这个入口函数：这页原来**借设置页的壳**（渲染进 settingsView、走 openSettings('code')），
 * 点工作台磁贴的结果是整页切到「设置」，左栏一列设置分节、当前页在左栏没有对应项 ——
 * 用户看到的第一反应就是"我点错了吗"。现在它跟项目/看板一样是**工作台下的整页**：
 * 左栏收起（整页版式），页头面包屑写「工作台 › 代码托管」。
 */
export async function openCodeRepoPage() {
  setRoute('codeRepos');
  /* 离开设置的分节状态（同 openRemotePage）：不然再点「设置」会被 S.settingsSection 送回这页 */
  S.settingsSection = 'prefs';
  S.plugin = null;          // 离开插件面板（三者共用 #pluginView，位置记忆得分清是谁）
  S.projectList = false;
  S.projectId = null;
  S.boardAll = false;
  showView('plugin');
  /* 主从版式（2026-10-26 三改）：跟「远程连接」同一套 —— 左栏放仓库列表。
     setNav('plugins') 会把 no-list 打开（宫格是整页），这里摘掉，
     列表由 renderGitRepos 画（面包屑、左栏「＋」也在那儿摆）。 */
  document.body.classList.remove('no-list');
  await renderGitRepos($('pluginView'));
}



/* ------------------------------------------------------------------ 历史卡的状态
 *
 * 为什么在**模块顶层**、不在 renderGitRepos 里（2026-11-20 用户实拍"历史渲染不出来"）：
 * 历史那几个函数（logGraphRows / renderLogGraph / fillLog）全嵌在 renderGitRepos 体内，
 * 而 renderGitRepos 在函数体**前段**（`if (sel)` 那段）就调 fillLog(sel) —— 此时函数体还没
 * 执行到后面的 `const/let`，闭包里读到的就是暂时性死区：
 *   `Uncaught (in promise) ReferenceError: Cannot access 'logRepoId' before initialization`
 * 表现是历史卡永远停在「读提交记录…」（async 函数在第一个 await 之前就抛，没人接住）。
 * 放模块顶层既躲开死区，也让「加载更多」的档位在页面重画（提交/推送后 refresh）之间保住。
 */
const LOG_ROW_H = 26;        // 26px 一行（Git Graph / GitLens 同档）：再密字会挤，再疏树就散
const LOG_LANE_W = 18;       // 18px 一列：再宽分叉弧就被拉平成斜线，两条线看着像平行直线
const LOG_LANE_MAX = 7;      // 超过 7 条 lane 开始压缩，整块最宽约 126px
/*
 * 历史一次拉多少（2026-11-20 用户："为啥在 idea 上展示这么多，bandi 只展示一部分"）：
 * 原来写死 50 条，IDEA 的 Log 是几百上千条一路滚下来的 —— 首屏 500，底部「加载更多」逐档 +500，
 * 到 2000 封顶（再多一张 SVG 画几千条线会拖慢整页，那才该上虚拟滚动）。
 */
const LOG_PAGE = 500;
const LOG_PAGE_MAX = 2000;
let logRepoId = null;        // 当前 limit 是给哪个仓库的
let logLimit = LOG_PAGE;

/**
 * 代码托管页。
 *
 * 2026-10-26 二改：**参数化 root，宿主从设置页换成工作台**。
 * 原来它借设置页的壳（`settingsView`），点工作台的「代码托管」磁贴整页切到「设置」——
 * 左栏变成设置分节列表、当前页在左栏没有对应项，用户看着像"点错了地方"
 * （用户原话："点击远程连接怎么跑到这里来了"，远程连接同病同修）。
 * 现在它是**工作台下的整页**：左栏收起、页头面包屑写「工作台 › 代码托管」。
 * 传入 root 的调用方负责 showView / 左栏，这里只管画。
 */
export async function renderGitRepos(root = $('pluginView')) {
  const view = root;
  view.innerHTML = '<div class="empty" style="padding:24px 4px">取代码托管状态…</div>';

  let st;
  try {
    st = await api('/api/git/status');
  } catch (e) {
    view.innerHTML = `<div class="empty" style="padding:24px 4px">取不到：${esc(e.message)}</div>`;
    return;
  }
  const repos = st.repos ?? [];

  /*
   * 主从版式（2026-10-26 三改，跟「远程连接」同一天定成一套）：
   * 左栏 = 仓库登记表（标准行结构，选中记 `S.gitSel`），右栏 = GitHub 连接 + 选中仓库的详情。
   * 原来的整页表格版（两段白卡 + 横向大表）是借设置页当宿主那阵子的旧观感 ——
   * 跟工作台其它子页（项目 / 远程连接）不是一个版式，5 颗行内按钮挤一列也重。
   * 现在动作收进详情标题行右侧（同 ssh 详情），仓库信息一行一条（.info-row）。
   */
  if (!repos.some((r) => r.id === S.gitSel)) S.gitSel = repos.length ? repos[0].id : null;
  const sel = repos.find((r) => r.id === S.gitSel) ?? null;

  /*
   * GitHub 连接 + 仓库搜索（2026-10-29 六改，用户："固定在底部，这里换成搜索框"）：
   *   · 连接状态按钮从清单顶上挪进**底部固定条 #listFoot** —— 跟消息/工作流的「已归档」
   *     同一个位置语义：低频、跨清单的入口钉在页底永远看得见；
   *   · 原位换成搜索框（全站共用的 #search，S.filter 已由 app.mjs 的输入委托维护），
   *     按仓库名 / 本地路径过滤，只重画行、不动输入框。
   * 注意：renderList 的 plugins 分支对本页整栏让位 ——
   * 不然键入一次 #search，renderList 就把 #listFoot 清一次，按钮闪没。
   */
  const searchBox = $('search').closest('.list-search');
  searchBox?.classList.remove('hidden');
  if (searchBox) $('search').placeholder = '搜仓库名 / 路径';
  // 进页清掉上个栏留下的旧关键词 —— **只在进页那一次**清（S.pluginSearchFor 记着上次画的是谁）：
  // 本函数每次选中仓库 / 刷新状态都会重跑，无条件清的话选个仓库搜索词就没了（原来就是这么丢的）。
  if (S.pluginSearchFor !== 'codeRepos') {
    S.pluginSearchFor = 'codeRepos';
    if (S.filter) { S.filter = ''; $('search').value = ''; }
  }

  const foot = $('listFoot');
  if (foot) {
    /*
     * GitHub 账号入口只关 PR / 合并的事（2026-11-20 改形态，学 IDEA）：
     * 以前未连接时这儿常驻一条「GitHub 未连接 · 点击连接」，用户会读成
     * "没连上，那我提交/推送是不是也不能用" —— 文案怎么改都在解释，不如不放。
     * 现在：已连接才显示账号（点开可断开）；未连接什么都不显示，入口只留在
     * 真正需要它的地方（PR 区、从账号添加仓库）。
     */
    foot.innerHTML = st.connected
      ? `
    <div class="gr-side">
      <button type="button" class="gr-side-btn" id="gitConnOpen"
              title="GitHub 账号设置：令牌、断开">
        <span class="gr-dot ok"></span>
        <span class="gr-side-btn-label">GitHub${st.login ? ` · @${esc(st.login)}` : ''}</span>
      </button>
    </div>`
      : '';
    foot.querySelector('#gitConnOpen')?.addEventListener('click', () => openGitConnDlg(st, refresh));
  }

  // 左栏：面包屑照主从页的规矩画在列表顶上（renderPluginMaster 同款）
  setListTitle([{ label: '工作台', to: 'workbench' }, { label: '代码托管' }]);
  $('listAction').classList.remove('hidden');
  $('listAction').title = '添加仓库';
  const paintRows = () => {
    // 已经切走了就别画（#search 的 oninput 还挂着这一页 —— 不加这道闸，去消息页打字
    // 会把仓库行画进会话列表里）
    if (S.route?.view !== 'codeRepos') return;
    const q = String(S.filter ?? '').trim().toLowerCase();
    const hit = (r) =>
      !q || String(r.fullName).toLowerCase().includes(q) || String(r.localPath ?? '').toLowerCase().includes(q);
    const shown = repos.filter(hit);
    const emptyHTML = repos.length
      ? (q
          ? `<div class="empty" style="padding:32px 12px">没有匹配「${esc(S.filter.trim())}」的仓库</div>`
          : '')
      : '<div class="empty" style="padding:32px 12px">还没有仓库，点左上角「＋」添加</div>';
    $('listBody').innerHTML =
      shown
        .map(
          (r) => `<div class="item${sel && r.id === sel.id ? ' active' : ''}" data-git-sel="${esc(r.id)}">
            <div class="who">
              <div class="line1"><b>${esc(r.fullName)}</b>${
                r.localPathExists === false ? '<span class="pill" style="color:var(--warn)" title="本地目录被改名或挪走了 —— 仓库身份不受影响">目录找不到</span>' : ''
              }</div>
              <div class="line2" title="${esc(r.localPath)}">${esc(r.localPath)}</div>
            </div>
          </div>`,
        )
        .join('') + emptyHTML;
    $('listBody').querySelectorAll('[data-git-sel]').forEach((el) => {
      el.onclick = () => {
        S.gitSel = el.dataset.gitSel;
        renderGitRepos(root).catch((e) => toast(e.message, 'error'));
      };
      /* 右键 = 仓库的快捷菜单（2026-11-20 用户："右键显示删除，右上角的设置按钮去掉"）：
         低频、破坏性的动作从详情页标题行搬到这里，首屏不再挂齿轮。 */
      el.oncontextmenu = (e) => {
        e.preventDefault();
        const repo = repos.find((r) => r.id === el.dataset.gitSel);
        if (!repo) return;
        openCtxMenu(e.clientX, e.clientY, [
          // 目录改名/挪位置后重新指一下（身份不变）；正常时也能用，换台机器接着干
          { label: '重新定位目录', run: () => relocate(repo) },
          { label: '取消托管', danger: true, run: () => removeRepo(repo) },
        ]);
      };
    });
  };
  paintRows();
  // 搜索框只重画行（输入框在 listBody 外面，怎么画都不失焦）；S.filter 由 app.mjs 的委托维护，
  // 这里用 oninput 赋值而不是 addEventListener —— renderGitRepos 每次选中仓库都会重跑，别叠监听
  const sb = $('search');
  if (sb) sb.oninput = paintRows;

  const keeperName = (id) => (S.personas ?? []).find((p) => p.id === id)?.name ?? '';

  /*
   * 选中仓库的详情（2026-10-27 二改：PR 独立成一级区域）。
   * 用户："把 PR 作为一个区域进行展示，然后有那些 PR 待合并；现在有提交和推送，建 PR 或许也不用一个按钮了"。
   * 所以导航条只剩「仓库名 + 私有标记 + 路径」，动作按状态落在各区域里：
   *   · 提交区：有改动才亮；
   *   · 「拉取请求」区：待合并的 PR 都在这儿（含合并按钮）；当前分支还没 PR 时那儿出现「建 PR」；
   *   · 低频的「从清单移除」在左栏仓库行的右键菜单里（破坏性动作不放在首屏）。
   */
  /*
   * 这个仓库有没有 GitHub 身份（2026-11-20 修正判据）：
   * 原来拿「名字长得像 owner/name」当证据 —— 手动接入的克隆名字就是目录名（`bandi`），
   * 明明 origin 指着 github.com，却被判成本地仓库，PR / 合并整块不画。
   * 现在用服务端从 origin 解出来的 ghRef（owner/name），全文名只当展示用。
   */
  const ghLinked = /^[\w.-]+\/[\w.-]+$/.test(sel?.ghRef || '');

  const repoDetail = sel
    ? `<div class="plg-detail-head fixed-head">
         <b>${esc(sel.fullName)}</b>${sel.isPrivate ? '<span class="pill">私有</span>' : ''}
         <!-- 当前本地分支（2026-11-22 用户："这两个位置换一下"；"分支管理改成点击打开
              下拉框的方式操作"）：pill 变成下拉开关 —— 内容（本地/远程/标签 + 新建分支/
              更新项目）挂在下面的 .gr-branch-drop 浮层里，「分支管理」tab 退场；
              值在 fillChanges 里用同一次 /changes 的 state.branch 补上，切分支后重画跟上。 -->
         <button type="button" class="gr-head-branch" id="grHeadBranchBtn" title="分支管理：切分支 / 远程 / 标签">
           <i class="gr-head-br-ic" aria-hidden="true">${ICON_BRANCH}</i><b id="grHeadBranch"></b>
           <span class="gr-head-caret" aria-hidden="true">▾</span>
         </button>
         ${
           sel.localPathExists === false
             ? `<span class="pill" style="color:var(--warn)" title="本地目录被改名或挪走了 —— 仓库身份不受影响，重新指一下就行">本地目录找不到</span>
                <button type="button" class="mini" id="grRelocate">重新定位</button>`
             : ''
         }
         <!-- 导航条上原来挂的是分支 pill，2026-11-20 用户："这个去掉，换成本地目录"；
              2026-11-22 与分支换位 —— 目录退到行尾（margin-left:auto 顶右沿）。 -->
         <span class="gr-head-path" title="${esc(sel.localPath || '')}">${esc(sel.localPath || '')}</span>
         <!-- 分支管理下拉：绝对定位在头部之下；数据由 fillBranchTab 填（refresh 顺手刷新） -->
         <div id="grBranchDrop" class="gr-branch-drop plg-hidden">
           <!-- 动作区（2026-11-22 用户："做成这种效果"，指 JetBrains 分支弹窗）：
                动作行左对齐铺满（图标 + 文字），分隔线隔开下面的分支树 -->
           <div class="gr-drop-actions">
             <button type="button" class="gr-drop-act" id="grBranchSync" title="git pull：拉取上游新提交">
               <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/></svg>
               <span>更新项目…</span>
             </button>
             <button type="button" class="gr-drop-act" id="grBranchNew">
               <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14"/><path d="M5 12h14"/></svg>
               <span>新建分支…</span>
             </button>
             <button type="button" class="gr-drop-act" id="grBranchTag" title="给当前提交打 annotated 标签并推到远端">
               <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M20.59 13.41 11 3.83A2 2 0 0 0 9.59 3H5a2 2 0 0 0-2 2v4.59A2 2 0 0 0 3.59 11l9.58 9.59a2 2 0 0 0 2.83 0l4.59-4.59a2 2 0 0 0 0-2.83z"/><circle cx="7.5" cy="7.5" r="1.5"/></svg>
               <span>打标签…</span>
             </button>
           </div>
           <div class="gr-drop-sep"></div>
           <div id="grBranchList" class="gr-br-list"><div class="sk-blank">正在读分支…</div></div>
         </div>
       </div>
       <!-- 工具栏（2026-11-20，用户："顶部做成工具栏，像 tab 一样，点了显示对应区域"）：
            纵向堆四块时一次只能看一块，还要一路滚；现在分段，默认落在「提交 / 推送」。 -->
       <nav class="gr-tabs" id="grTabs" aria-label="仓库视图">
         <button type="button" data-gr-tab-btn="commit">提交 / 推送</button>
         <button type="button" data-gr-tab-btn="pr">PR管理</button>
         <button type="button" data-gr-tab-btn="log">历史</button>
       </nav>
       <div class="plg-sec" data-gr-tab="commit">
         <div class="plg-sec-head"><label class="plg-sec-title">提交</label><span class="dim" id="grChgHead"></span></div>
         <section class="fx"><div id="grChanges"><div class="sk-blank">读工作区…</div></div></section>
       </div>
       <!--
         推送独立成一块（2026-10-29 三改，用户："推送单独作为一个卡片"）。
         推和交是两件事：未推提交挤在「提交」卡里，会让人以为推送要跟着提交走。
         版式对齐「合并请求」：动作（推送）钉在分节标题行右侧。
       -->
       <div class="plg-sec" data-gr-tab="commit">
         <div class="plg-sec-head">
           <label class="plg-sec-title">推送</label>
           <button type="button" class="mini auto" id="grPushNow">推送</button>
         </div>
         <section class="fx"><div id="grPush"><div class="sk-blank">读推送状态…</div></div></section>
       </div>
      <!--
        PR 区只跟「这个仓库有没有 GitHub 地址」和「账号连没连」有关（2026-11-20 改形态）：
        · 有 GitHub 地址 + 已连接 → 正常画建 PR / 合并那几张卡
        · 有 GitHub 地址 + 没连接 → 区域照画，里面只放一个「连接」行动按钮 ——
          这不是错误状态，是"PR 功能还没启用"，点一下就能用
        · 没有 GitHub 地址 → 代码在本机管，提交 / 推送 / 分支照常，不出 PR 卡
      -->
      ${ghLinked ? (st.connected ? `<div class="plg-sec" data-gr-tab="pr">
        <div class="plg-sec-head">
          <label class="plg-sec-title">合并请求</label><span class="dim" id="grPullsHead"></span>
          <button type="button" class="mini auto gr-pulls-refresh" id="grPullsRefresh" title="从 GitHub 重新取一次">刷新</button>
          <!-- 建 PR 从待建卡挪到标题行（2026-11-23 用户："这个按钮放右上角刷新右边是不是更好"）：
               和「推送」「立即巡检」同一档位置；卡片只留"为什么不能建"的解释。 -->
          <button type="button" class="mini auto primary" id="grPrCreate" disabled>建 PR</button>
        </div>
        <!-- 卡片自己滚：说明 + 提交清单是同一块内容，共用外层滚动条，不再给清单套一层（2026-11-23 用户） -->
        <section class="fx gr-pulls-card"><div id="grPulls"><div class="sk-blank">取 PR…</div></div></section>
      </div>
      <div class="plg-sec" data-gr-tab="pr">
        <div class="plg-sec-head">
          <label class="plg-sec-title">PR 列表</label><span class="dim" id="grReviewHead"></span>
          <button type="button" class="mini auto" id="grReviewRefresh" title="从 GitHub 重新取一次">刷新</button>
        </div>
        <section class="fx"><div id="grReview"><div class="sk-blank">取 PR…</div></div></section>
      </div>` : `<div class="plg-sec" data-gr-tab="pr">
        <div class="plg-sec-head"><label class="plg-sec-title">合并请求</label></div>
        <section class="fx"><div class="gr-pr-off">
          <button type="button" class="primary" id="grPrConnect">配置 GitHub 访问令牌（PAT）</button>
        </div></section>
      </div>`) : `<div class="plg-sec" data-gr-tab="pr">
        <div class="plg-sec-head"><label class="plg-sec-title">合并请求</label></div>
        <section class="fx"><div class="sk-blank">这个仓库没有 GitHub 地址 —— 代码在本机管理，
          提交、推送、切分支都照常。要接 GitHub 上的 PR，用「＋」从账号里加仓库。</div></section>
      </div>`}
       ${ghLinked && st.connected ? `
       <!-- PR巡检（2026-11-20 用户："自动合并不该藏在设置里，它就是 PR 这条链上的配置"；
            2026-12-11 标题由「PR自动化」改为「PR巡检」）：
            管理员 / 巡检节拍 / 自动合并是「发现 → 审 → 合」三段，收在同一区里。
            但 autoMerge 不是巡检任务的字段 —— 巡检关掉、流程建 PR 时它照样生效，
            所以这里是"同组配置"，不是"从属关系"。
            2026-11-20 用户："没有连接 github 账号时不要显示这个" —— 整块跟着账号连接状态走，
            没连（或仓库根本不是 GitHub 仓库）就不画，只剩上面那张「配置 GitHub 访问令牌」卡。 -->
       <div class="plg-sec" data-gr-tab="pr">
         <div class="plg-sec-head">
           <label class="plg-sec-title">PR巡检</label>
           <button type="button" class="mini auto primary" id="grPatrolRun">立即巡检</button>
         </div>
         <section class="fx" id="grPatrolBody">
           <div class="info-row"><span>管理员</span><b>${esc(keeperName(sel.keeperPersonaId || 'p-expert-zhangkun') || '张坤')}</b></div>
           <div class="info-row"><span>巡检节拍</span><b class="gr-patrol-cell">
             <div class="gr-patrol-combo" id="grPatrolSel"
                  title="到点自动拉这个仓库的 open PR / issue，写成看板上的值班卡"></div>
           </b></div>
           <!-- 自动合并 / 上次巡检 对调（2026-11-23 用户："这两行换一下位置"）：
                自动合并是常设开关，跟上面管理员 / 节拍同属配置；上次巡检只是一次结果，沉到末尾。 -->
           <div class="info-row"><span>自动合并</span><b>
             <label class="switch sm" title="开：管理员审阅通过且四道闸全过的 PR 直接合并；关：停在「待验收」，等你点「通过」">
               <input type="checkbox" data-automerge ${sel.autoMerge ? 'checked' : ''} aria-label="自动合并" /><span></span>
             </label>
           </b></div>
           <!-- 检查门槛（2026-11-24）：按仓库决定「检查还没起来」要不要灰掉合并按钮。
                没配 CI 的仓库一条 check-run 都不会有，gate 恒为「未开始」，开着这关就永远合不了。
                默认开（既有仓库行为不变），只在没 CI 的仓库上关掉。 -->
           <div class="info-row"><span>检查门槛</span><b>
             <label class="switch sm" title="开：合并前等 GitHub 检查通过（没检查就拦）；关：仓库没配 CI 时用，检查「未开始」不再拦合并">
               <input type="checkbox" data-requiregate ${sel.requireGate !== 0 ? 'checked' : ''} aria-label="检查门槛" /><span></span>
             </label>
           </b></div>
           <div class="info-row"><span>上次巡检</span><b id="grPatrolLast" class="gr-patrol-last"></b></div>
         </section>
       </div>` : ''}
       <div class="plg-sec" data-gr-tab="log">
         <div class="plg-sec-head"><label class="plg-sec-title">历史</label></div>
         <section class="fx"><div id="grLog"><div class="sk-blank">读提交记录…</div></div></section>
       </div>`
    : `<div class="wip">${
        repos.length
          ? '左边选一个仓库'
          : '还没有仓库。点左上角「＋」添加：连了 GitHub 就从账号里挑，没连就手动接一个本地已有的克隆。'
      }</div>`;

  view.innerHTML = `<div class="detail-body"><div class="plg-detail">${repoDetail}</div></div>`;

  const refresh = () => renderGitRepos(root);   // 重画回**同一个宿主**（设置页 / 工作台各画各的）

  /*
   * 重新定位本地目录（2026-11-20 用户："如果我本地仓库改个名字是不是就找不到了？这显然不合理的吧"）。
   * 身份（ghRef / remoteUrl）不跟路径走：改名、挪位置之后重选一下目录就行 ——
   * GitHub 关联、PR、管理员这些配置一条都不用重配。
   * 后端会核对 .git 与 origin，选成别的仓库直接拒绝（见 git-repos.mjs 的 relocateRepo）。
   */
  const relocate = async (repo) => {
    try {
      const picked = await pickLocalDir({ title: `重新定位「${repo.fullName}」的本地目录`, startPath: repo.localPath || '' });
      if (!picked) return;
      const r = await api(`/api/git/repos/${encodeURIComponent(repo.id)}/relocate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ localPath: picked }),
      });
      toast(`「${r.repo.fullName}」已指到 ${r.repo.localPath}`);
      await refresh();
    } catch (e) {
      toast(e.message ?? String(e), 'error');
    }
  };
  $('grRelocate')?.addEventListener('click', () => sel && relocate(sel));

  /*
   * 就地刷新（2026-11-20 用户："点击提交、推送之后页面会闪……框大小不要变"）：
   * 老做法 await refresh() 会整页重建，骨架屏「读工作区…/读推送状态…」闪一下、卡片高度跟着跳。
   * 这里只重取数据、重画这两块的内容，页面结构和滚动位置都不动；
   * 刷新前的高度记一笔，内容变短（提交完工作区干净、推送完已同步）就补 min-height ——
   * 空态照常显示在原来的框里，框不缩。keepDraft 用于推送：正在写的提交说明别被刷掉。
   */
  const softRefresh = async ({ keepDraft = false } = {}) => {
    if (!sel) return;
    const keepFrame = (id) => {
      const f = $(id)?.closest('.fx');
      if (!f) return null;
      f.style.minHeight = '';
      return { f, h: f.offsetHeight };
    };
    const chg = keepFrame('grChanges');
    const push = keepFrame('grPush');
    const draft = $('grCommitMsg')?.value ?? '';
    await fillChanges(sel);
    for (const k of [chg, push]) {
      if (k?.f.isConnected && k.h && k.f.offsetHeight < k.h) k.f.style.minHeight = `${k.h}px`;
    }
    const mi = $('grCommitMsg');
    if (keepDraft && mi && draft && !mi.value) mi.value = draft;
    // 另外三块不在当前 tab 上也顺手刷新一下，切过去时不会看到旧数据
    fillBranchTab(sel);
    fillLog(sel);
    if (ghLinked && st.connected) fillPulls(sel);
  };

  /*
   * 工具栏切页（2026-11-20）：四块内容都常驻 DOM，切 tab 只改显隐 ——
   * 不重拉数据、不重建节点，所以「提交」卡里正在写的说明切走再切回不会丢。
   * 当前 tab 记内存态 S.gitTab，换仓库时保留在同一块。
   */
  const GR_TABS = ['commit', 'pr', 'log'];
  const showTab = (t) => {
    const cur = GR_TABS.includes(t) ? t : 'commit';
    S.gitTab = cur;
    view.querySelectorAll('[data-gr-tab-btn]').forEach((b) => {
      b.classList.toggle('on', b.dataset.grTabBtn === cur);
    });
    view.querySelectorAll('[data-gr-tab]').forEach((el) => {
      el.classList.toggle('on', el.dataset.grTab === cur);
    });
  };
  view.querySelectorAll('[data-gr-tab-btn]').forEach((b) => {
    b.addEventListener('click', () => showTab(b.dataset.grTabBtn));
  });
  showTab(S.gitTab);

  /*
   * 分支下拉（2026-11-22 用户："分支管理改成点击打开下拉框的方式操作"）：
     点击头部 pill 开合；开时顺手 fillBranchTab 刷一遍数据，点外面 / Esc 收起；
     切完分支 refresh() 整页重画，浮层自然消失，不用专门收。 */
  const grDrop = $('grBranchDrop');
  const grPill = $('grHeadBranchBtn');
  const closeGrDrop = () => {
    grDrop?.classList.add('plg-hidden');
    document.removeEventListener('pointerdown', grDropOutside, true);
    document.removeEventListener('keydown', grDropEsc, true);
  };
  const grDropOutside = (e) => {
    if (!grDrop || grDrop.contains(e.target) || grPill?.contains(e.target)) return;
    /*
     * 右键操作卡（#ctxMenu）是**级联第二层**：卡挂在 body 下、锚在下拉面板右沿，
     * 但不属于面板 DOM。不跳过的话，点卡会把第一层下拉先收走 —— 卡成了孤儿
     * （2026-11-24 用户两图实报：面板没了、卡孤零零悬着）。
     * 桌面没有蒙层（.ctx-scrim 桌面 display:none），点卡边框影子落到底层页面上，
     * 所以除了 closest("#ctxMenu")（点卡本体；手机上还有 #ctxScrim 蒙层可点），
     * 还要跟 app.mjs 同口径的"卡矩形 ±8px"容差 —— 手落在影子里不算点外面。
     */
    if (e.target.closest?.('#ctxMenu') || e.target.closest?.('#ctxScrim')) return;
    const m = document.getElementById('ctxMenu');
    if (m && !m.hidden) {
      const r = m.getBoundingClientRect();
      if (e.clientX >= r.left - 8 && e.clientX <= r.right + 8
        && e.clientY >= r.top - 8 && e.clientY <= r.bottom + 8) return;
    }
    closeGrDrop();
  };
  const grDropEsc = (e) => {
    if (e.key === 'Escape') closeGrDrop();
  };
  grPill?.addEventListener('click', () => {
    if (!grDrop) return;
    const show = grDrop.classList.contains('plg-hidden');
    grDrop.classList.toggle('plg-hidden', !show);
    if (show) {
      fillBranchTab(sel);
      // 锚到分支 pill 正下方（2026-11-22 用户："窗口应该显示在当前分支下面"）：
      // pill 的横向位置现算，超出导航条右沿就往回收，别探出窗口
      const headW = grDrop.parentElement?.clientWidth ?? 800;
      grDrop.style.left = Math.max(12, Math.min(grPill.offsetLeft, headW - grDrop.offsetWidth - 16)) + 'px';
      grDrop.style.right = 'auto';
      document.addEventListener('pointerdown', grDropOutside, true);
      document.addEventListener('keydown', grDropEsc, true);
    } else {
      closeGrDrop();
    }
  });

  /*
   * 顶部常驻动作（2026-11-20，用户："入口分散、要多点几步，基础功能尽量傻瓜式"）：
   * 更新 / 提交 / 推送 / 建 PR 原来只有点开分支下拉才找得到 —— 现在标题行直接点。
   * 分支下拉里的同名项走这同一份实现，不养两条。
   */
  const runOp = async (op) => {
    if (!sel) return false;
    const apiRepo = (p) => `/api/git/repos/${encodeURIComponent(sel.id)}${p}`;
    if (op === 'sync') {
      try {
        await api(apiRepo('/sync'), { method: 'POST' });
        toast('已拉取最新');
        await refresh();
        return true;
      } catch (e) { toast(e.message, 'error'); return false; }
    }
    if (op === 'push') {
      try {
        toast('推送中…');
        const r = await post(apiRepo('/push'), {});
        toast(`已推送 ${r.pushed}`);
        await softRefresh({ keepDraft: true });
        return true;
      } catch (e) { toast(e.message, 'error'); return false; }
    }
    if (op === 'commit') {
      let st = null;
      try { st = (await api(apiRepo('/changes'))).state; } catch { /* 读不到按干净处理 */ }
      if (!st?.dirtyCount) {
        toast(st?.canShip ? '工作区是干净的 —— 有没推的提交，点「推送」就行' : '工作区是干净的，没有可提交的改动');
        return false;
      }
      const inp = document.getElementById('grCommitMsg');
      if (!inp?.isConnected) { toast('改动卡不在页面上（工作区刚变干净？）'); return false; }
      inp.scrollIntoView({ block: 'center' });
      inp.focus();
      return true;
    }
    if (op === 'pr') {
      // 没连账号时，这一下就是"启用 PR 功能"的入口：先弹账号框，连完原地重画（2026-11-20 改形态）
      if (!st.connected) { openGitConnDlg(st, refresh); return false; }
      openRepoPrDialog(sel, refresh);
      return true;
    }
    return false;
  };

  /*
   * 「添加仓库」：入口在**左栏顶上的「＋」**（主从页的规矩，同 renderPluginMaster 的
   * add 表单）。一个入口两条路：点＋ → 选「手动接入」或「从 GitHub 添加」→ 各自开弹窗。
   * 点击处理在 app.mjs 的 listAction 全局分发里（按 S.route?.view === 'codeRepos' 认）——
   * 不能绑在页面元素上：页面重画会把它冲掉，而全局那颗「＋」一直在左栏。
   */

  /*
   * 值班设置：**改了就存**，不弹确认（可逆、影响面单仓库）。
   * 存失败才整页重绘 —— 成功时重绘会把刚选的项闪一下，人以为没存上。
   */
  const saveRepoSettings = async (id, patch) => {
    try {
      await post(`/api/git/repos/${encodeURIComponent(id)}/settings`, patch);
      toast('已保存');
    } catch (err) {
      toast(err.message, 'error');
      await refresh(); // 失败要把界面拉回真实值，别让假状态留在屏幕上
    }
  };
  const paintKeeperBtns = (repoId, kid) => {
    document.querySelectorAll('.gr-keeper-btn[data-k-cur]').forEach((b) => {
      b.dataset.kCur = kid ?? '';
      b.innerHTML = kid ? esc(keeperName(kid) || '未设置') : '<span class="dim">未设置</span>';
    });
    const repo = repos.find((r) => r.id === repoId);
    if (repo) repo.keeperPersonaId = kid || null;
  };
  const patrolPresets = () => (st.patrolPresets?.length ? st.patrolPresets : [{ id: 'off', label: '关闭' }]);
  /* 「上次巡检」只显示时间（2026-11-20 用户："这个文案去掉，这个属性只要显示时间就行了"）：
     没跑过就空着，不再写「还没配节拍」「还没跑过」这类引导话术。
     时间同样走 `dtMin`（2026-12-04：这儿的 lastRunAt 也是 UTC，切字符串会慢 8 小时）。 */
  const patrolLastText = (p) => (p?.lastRunAt ? dtMin(p.lastRunAt) : '');
  const paintPatrolLast = (repo) => {
    const el = $('grPatrolLast');
    if (!el) return;
    const text = patrolLastText(repo.patrol);
    el.textContent = text;
    el.title = text;
  };
  /*
   * 从清单移除（2026-11-20 用户："右键显示删除，右上角的设置按钮去掉"）：
   * 确认后只删记录，本地克隆目录不动。入口在左栏仓库行的右键菜单里。
   */
  const removeRepo = async (repo) => {
    if (!(await confirmDo('该操作将移除该仓库在本平台的托管记录，但不会删除你的本地仓库。是否确认取消托管？'))) return;
    try {
      const r = await api(`/api/git/repos/${encodeURIComponent(repo.id)}`, { method: 'DELETE' });
      toast(`已移除。本地目录还在：${r.keptPath}`);
      await refresh();
    } catch (e) {
      toast(e.message, 'error');
    }
  };

  /*
   * PR巡检折叠区（2026-11-20 用户："把这个功能移动到 PR 里，区域标题就叫 PR巡检"）：
   * 原来在仓库设置弹窗里，现在搬到 PR tab —— 平时只露「节拍 + 上次结果 + 立即巡检」一行，
   * 点「节拍」才展开下拉。背后仍是定时任务里那条 pr-scan，不是第二套调度。
   */
  const patrolMount = $('grPatrolSel');
  if (patrolMount) {
    const buildItems = () => {
      const cur = sel.patrol ?? { preset: 'off' };
      const items = patrolPresets().map((x) => ({ id: x.id, label: x.label }));
      if (cur.preset === 'custom') items.push({ id: 'custom', label: `自定义（${cur.text || '当前节拍'}）` });
      return items;
    };
    paintPatrolLast(sel);
    /* 自动合并（2026-11-20 从仓库设置搬来）：跟巡检是「发现 → 审 → 合」同一条链看。
       管理员固定张坤、不给改（2026-11-20 用户要求），所以这一块只剩一个开关。 */
    const autoMergeBox = view.querySelector('[data-gr-tab="pr"] [data-automerge]');
    if (autoMergeBox) {
      autoMergeBox.onchange = (e) => {
        sel.autoMerge = e.currentTarget.checked ? 1 : 0;
        saveRepoSettings(sel.id, { autoMerge: e.currentTarget.checked });
      };
    }
    /* 检查门槛（2026-11-24）：跟 autoMerge 一样改了就存，同属这张仓库设置单。
       存失败 saveRepoSettings 会整页重绘拉回真实值，不留假状态。 */
    const gateBox = view.querySelector('[data-gr-tab="pr"] [data-requiregate]');
    if (gateBox) {
      gateBox.onchange = (e) => {
        sel.requireGate = e.currentTarget.checked ? 1 : 0;
        saveRepoSettings(sel.id, { requireGate: e.currentTarget.checked });
      };
    }
    let saving = false;
    const combo = createCombo({
      mount: patrolMount,
      items: buildItems(),
      value: (sel.patrol ?? { preset: 'off' }).preset ?? 'off',
      onChange: async (preset) => {
        if (preset === 'custom' || saving) return; // 「自定义」只是现状展示，不是可选的档
        saving = true;
        patrolMount.classList.add('is-saving');
        try {
          const r = await post(`/api/git/repos/${encodeURIComponent(sel.id)}/patrol`, { preset });
          sel.patrol = r.patrol;
          combo.setItems(buildItems());
          combo.setValue(r.patrol?.preset ?? preset);
          toast('已保存');
          paintPatrolLast(sel);
          /* 不 refresh()：整页重画会闪一下。这里已经就地换了值、重画了「上次巡检」，
             节拍只影响这一行和后台那条定时任务，没有别处需要刷新。 */
        } catch (err) {
          toast(err.message, 'error');
          combo.setValue(sel.patrol?.preset ?? 'off');
        } finally {
          saving = false;
          patrolMount.classList.remove('is-saving');
        }
      },
    });
    const runBtn = $('grPatrolRun');
    if (runBtn) {
      runBtn.onclick = async () => {
        if (runBtn.disabled) return;
        runBtn.disabled = true;
        runBtn.classList.add('busy');
        try {
          const r = await post(`/api/git/repos/${encodeURIComponent(sel.id)}/patrol/run`, {});
          toast(r.ok ? `巡检跑完了：${r.summary ?? '完成'}` : `这次没跑成：${r.error ?? '没有原因'}`);
          // 上一次结果记在对应任务上：重新取一次，那行才不是旧的
          const st2 = await api('/api/git/status');
          const fresh = (st2.repos ?? []).find((x) => x.id === sel.id);
          if (fresh) sel.patrol = fresh.patrol;
          paintPatrolLast(sel);
        } catch (err) {
          toast(err.message, 'error');
        } finally {
          runBtn.disabled = false;
          runBtn.classList.remove('busy');
        }
      };
    }
  }

  /*
   * 管理员弹窗（keeperDlg，2026-10-23）：搜索过滤、**点哪行选哪行、选完即关**——
   * 没有确认按钮，选错再点一次就行，比「选中 + 确定」少一步。
   * 「不值班（不审阅）」只在没搜索时出现在首行（它是清空入口，不是搜索结果）。
   */
  let keeperRepoId = null;
  let keeperCur = '';
  const renderKeeperList = () => {
    const q = ($('kSearch').value || '').trim().toLowerCase();
    const rows = (S.personas ?? []).filter((p) => !q || p.name.toLowerCase().includes(q));
    const row = (kid, name, em, picked) => `
      <button type="button" class="k-row${picked ? ' on' : ''}" data-kid="${esc(kid)}">
        <span>${esc(name)}</span>${em ? `<em>${esc(em)}</em>` : ''}${picked ? '<span class="k-ok">✓</span>' : ''}
      </button>`;
    $('kList').innerHTML = [
      q ? '' : row('', '不值班（不审阅）', '', !keeperCur),
      ...rows.map((p) => row(p.id, p.name, `${p.runtime ?? ''}${p.sandbox ? ` · ${p.sandbox}` : ''}`, keeperCur === p.id)),
    ].filter(Boolean).join('') || '<div class="dim" style="padding:10px 2px">没找到</div>';
    $('kList').querySelectorAll('.k-row').forEach((b) => {
      b.onclick = async () => {
        $('keeperDlg').close();
        if (b.dataset.kid !== keeperCur) {
          keeperCur = b.dataset.kid;
          // 设置弹窗还开着的话就地改标签（refresh 只重画页面，弹窗是挂在 body 上的）
          paintKeeperBtns(keeperRepoId, keeperCur);
          await saveRepoSettings(keeperRepoId, { keeperPersonaId: b.dataset.kid });
          await refresh();
        }
      };
    });
  };
  const openKeeperDlg = (repoId, curId) => {
    keeperRepoId = repoId;
    keeperCur = curId ?? '';
    $('kSearch').value = '';
    renderKeeperList();
    $('kSearch').oninput = renderKeeperList;
    $('keeperDlg').showModal();
  };
  // 页面里的入口没了（2026-10-27 收进齿轮弹窗），弹窗自己绑 —— 这里只留一个兜底，
  // 万一以后又往页面上放 keeper 按钮，照旧能用。
  view.querySelectorAll('[data-git-keeper-pick]').forEach((el) => {
    el.onclick = () => openKeeperDlg(el.dataset.gitKeeperPick, el.dataset.kCur ?? '');
  });

  /*
   * IDE 式一站式（2026-10-27）：分支 pill +「改动」卡 +「拉取请求」区 +「历史」卡。
   * 前三块里 改动/历史 吃的全是**本地 git**（/changes /branches /log /diff 不联网），点下去就该有反应；
   * PR 区要连 GitHub，单独异步拉，谁先回来谁先补上。异步回来时页面可能已经切走或重画 ——
   * 一律先看节点还连不连着 DOM（建 PR 弹窗 paintState 同款防抖）。
   */
  if (sel) {
    /* 先发历史：它只跑一次 `git log`，是全屏里最轻的一块，先出画面；
       改动要 `git status -uall` 扫整个工作区（本机实测十几次串行 git 调用 ≈ 1s），
       跟着发就会把 git 进程队列和磁盘抢满，历史要排到后面才回。 */
    fillLog(sel);
    fillChanges(sel);
    fillBranchTab(sel);
    // PR 要调 GitHub API：没地址、或账号没连，都别去请求（没连时那格放的是「连接」按钮）
    if (ghLinked && st.connected) fillPulls(sel);
    // PR 区未连接时的那个「配置 GitHub 访问令牌」按钮：连完原地重画，PR 卡就出现了
    $('grPrConnect')?.addEventListener('click', () => openGitConnDlg(st, refresh));
    // PR 区右上那颗「刷新」：只重取 PR（合并/建 PR 之外，比如在 GitHub 上手动关了 PR 时用）
    $('grPullsRefresh')?.addEventListener('click', () => {
      fillPulls(sel).catch((e) => toast(e.message, 'error'));
    });
    $('grReviewRefresh')?.addEventListener('click', () => {
      fillPulls(sel).catch((e) => toast(e.message, 'error'));
    });
  }

  /* ---------------------------------------------------------------- 拉取请求区（2026-10-27） */

  /**
   * PR 区：待合并的 PR 都摆在这儿，合并按钮跟着行走。
   *
   * 为什么从"弹窗下半屏"搬出来（用户："把 PR 作为一个区域进行展示，然后有那些 PR 待合并"）：
   * 人关心的是"我的改动进 main 了没"，这件事不该藏在点开「建 PR」之后才看得见；
   * 而且建与合本来就该在同一张清单上 —— 建完立刻在下面出现，合完立刻消失。
   *
   * 行上的三个状态各有来源：
   *   · 草稿 / 冲突 / 落后 base → GitHub 的 `draft` / `mergeable` / `mergeable_state`；
   *   · gate → 服务端按 headSha 查 check-runs 归约成的 `checks.state`（main 有分支保护，不绿合不了）；
   *   · 关联任务卡 → taskId（建 PR 那条链会回写）。
   */
  async function fillPulls(repo) {
    const box = $('grPulls');
    const reviewBox = $('grReview');
    const head = $('grPullsHead');
    const reviewHead = $('grReviewHead');
    if (!box) return;
    let prs = [];
    let state = null;
    /* 标题行的「建 PR」跟着状态亮灭（2026-11-23 用户："放右上角刷新右边"）：
       位置固定在标题行，卡片只说为什么还不能建 —— 按钮不再跟着卡片内容跑。 */
    let canCreate = false;
    let createWhy = '读不到本地仓库状态';
    const syncCreateBtn = () => {
      const b = $('grPrCreate');
      if (!b?.isConnected) return;
      b.disabled = !canCreate;
    };
    try {
      const d = await api(`/api/git/repos/${encodeURIComponent(repo.id)}/prs`);
      prs = d.prs ?? [];
    } catch (e) {
      // 错误码不重复摆一遍（2026-11-20 用户："提示太冗余了"）：message 已带「E1079：」前缀，
      // 前面再拼一次只会读成两截报错。
      const msg = `<div class="sk-blank">PR获取失败：${esc(String(e.message ?? e).replace(/^E\d{4}：/, ''))}</div>`;
      createWhy = 'PR 获取失败，点刷新重试';
      syncCreateBtn();
      if (box.isConnected) box.innerHTML = msg;
      if (reviewBox?.isConnected) reviewBox.innerHTML = msg;
      return;
    }
    try {
      /* fetch=1：先拉远端再算 ahead（2026-12-10），PR 在 GitHub 合并后本地 origin/main 不会自己动，
         不拉就一直显示旧「领先 N」。合并后这里应回到「领先 0 / 与 main 一致」。 */
      state = (await api(`/api/git/repos/${encodeURIComponent(repo.id)}/changes?fetch=1`)).state;
    } catch {
      /* 读不到本地状态就不画 CTA，PR 列表照常显示 */
    }
    if (!box.isConnected) return;

    const base = state?.base || repo.defaultBranch || 'main';
    const cur = state?.branch || '';
    /* 当前分支的 PR 要分「开着的」和「已了结的」：
       · openMine：还有待合的 PR → 给「已有 PR」提示，不亮建 PR；
       · terminalMine：这条分支的 PR 已合并/已关闭 → 显式终态，绝不再落到「还没有 PR」 */
    const openMine = prs.find((p) => p.headRef && p.headRef === cur && (p.state ?? 'open') === 'open');
    const terminalMine = prs.find((p) => p.headRef && p.headRef === cur && (p.state === 'merged' || p.state === 'closed'));
    const mine = openMine;
    if (openMine) createWhy = '当前分支已经有 PR —— 去下面「PR 列表」看';

    /*
     * 提交清单只摆**还没进 PR** 的提交（2026-12-10 用户："只显示没有建PR的提交，
     * 已经建PR的提交不显示"）。`ahead` 是"分支比 base 多几条"的 git 事实 —— 已经随
     * 旧 PR 合进 base 的提交，在本地引用没刷新、或合并不是快进时照样算在 ahead 里，
     * 摆到「合并请求」卡上就像"还没提"。这里按 PR 覆盖范围剔掉：
     *   · 这条分支自己的 PR → 覆盖到它的 headSha 为止（清单新→旧，从那个 sha 起往后都算）；
     *   · 别的分支提的 PR（tmp/pr-xxx 这类工作流）→ 只认提交号完全相同的那个。
     * 只影响展示，不动 ahead —— "领先 N" 仍是分支事实。
     */
    const aheadList = state?.aheadCommits ?? [];
    const inPr = new Set();
    for (const p of prs) {
      if (!p?.headSha) continue;
      const i = aheadList.findIndex((c) => p.headSha.startsWith(c.sha));
      if (i < 0) continue;
      if (p.headRef && p.headRef === cur) for (const c of aheadList.slice(i)) inPr.add(c.sha);
      else inPr.add(aheadList[i].sha);
    }
    const pendingCommits = aheadList.filter((c) => !inPr.has(c.sha));

    /*
     * gate 一句话（2026-10-30 用户："检查改成状态。有未开始、进行中、未通过"）：
     * 未通过时操作区多一颗「处理」—— 点开就是建卡修复弹窗（选人 → 确定），见 openGateDlg。
     */
    const checkPill = (p) => {
      const c = p.checks;
      const s = c?.state;
      /*
       * 有冲突优先说（2026-10-30 用户看着 PR #49 的 GitHub 页问"卡住了吗"）：
       * 分支和 base 有冲突时 GitHub **根本不启动**必需检查 —— 那两条 gate 会一直挂在
       * "进行中/未开始"，看着像跑不动。这里直说"有冲突"，别让人误以为在等检查。
       */
      if (p.mergeable === false || p.mergeableState === 'dirty') {
        return '<span class="gr-pr-check bad" title="这条分支和 base 有冲突 —— GitHub 不会启动必需检查，先把 base 合进分支、解掉冲突再推">有冲突</span>';
      }
      if (s === 'success') return '<span class="gr-pr-check ok" title="检查全绿">已通过</span>';
      if (s === 'failure') return '<span class="gr-pr-check bad" title="自动检查没过 —— 操作区那颗「处理」可以建卡去修">未通过</span>';
      if (s === 'pending') return '<span class="gr-pr-check wait" title="还在跑">进行中</span>';
      /*
       * `none` = 这条 head 上**还没有任何检查结果**（刚建 PR、workflow 还没起，或仓库没配 CI）。
       * 不能当"可以合"：main 有分支保护，没检查一样会被 GitHub 拒 —— 见 blockReason。
       */
      /* 关掉检查门槛的仓库（没配 CI）：none 永远不会有 gate 起来，写"未开始"像卡住了。
         改成"无检查"——如实说这仓库没跑检查，跟亮着的合并按钮不矛盾。 */
      if (s === 'none') return repo.requireGate === 0
        ? '<span class="gr-pr-check none" title="这个仓库没配 CI 检查，检查门槛已关 —— 由 GitHub 自己判能不能合">无检查</span>'
        : '<span class="gr-pr-check none" title="这条提交上还没有检查结果 —— 刚建的 PR 等 gate 起来">未开始</span>';
      return `<button type="button" class="gr-pr-check none" data-pr-gate="${p.number}"
                title="没查到检查状态（网络/权限）—— 点开看明细">未知</button>`;
    };
    /* 合并为什么按不了：返回 null = 能合
     * requireGate（2026-11-24）：按仓库决定「检查还没起来」拦不拦。默认 1 = 拦（既有行为不变）；
     * 没配 CI 的仓库关掉后，none 不再拦 —— GitHub 说 mergeable 就能合，让按钮亮起来。
     * 真实失败（failure）/ 在跑（pending）/ 冲突 / 草稿照旧拦，跟这开关无关。 */
    const requireGate = repo.requireGate !== 0;
    const blockReason = (p) => {
      if (p.draft) return '草稿不能合 —— 先去 GitHub 上标为可审阅';
      if (p.mergeable === false || p.mergeableState === 'dirty') return '有冲突，合不了 —— 先把 base 合进分支或在本地解决';
      if (p.mergeableState === 'behind') return '分支落后 base —— 先合并 base 再合（或等 GitHub 自动更新）';
      if (p.mergeableState === 'blocked') return '被分支保护规则挡着';
      if (p.checks?.state === 'pending') return '检查还在跑，等 gate 绿了再合';
      if (p.checks?.state === 'failure') return '检查没过（gate 红了），合并会被 GitHub 拒绝';
      /*
       * 2026-10-30 用户实报（#48 刚建完就出现在「合并」区）：`none` 不是"能合"，是"检查还没起来"。
       * 刚建的 PR 会先落在这一档（gate 起跑前有几秒到几十秒），归进「审核」等它；
       * 没配 CI 的仓库同理 —— 那本来就该去 GitHub 上看着合，不该在「可以合」里假装就绪。
       * 2026-11-24 起这条按仓库可关：requireGate=0 的仓库跳过，交给 GitHub 自己判。
       */
      /*
       * base 分支没有保护（baseProtected === false，2026-12-15 token-station PR #1 实报）：
       * GitHub 自己都允许合，这条「检查还没起来」不该把合并按钮永久灰掉 —— 没配 CI 的仓库
       * checks 恒为 none，开着检查门槛就再也合不了。查不到（null/undefined）照旧保守拦。
       */
      if (requireGate && p.checks?.state === 'none' && p.baseProtected !== false) return '这条提交上还没有检查结果 —— 等 gate 起来（刚建的 PR 一般几十秒）';
      if (p.checks?.state === 'unknown') return null; // 没拿到检查状态不拦 —— 由 GitHub 自己判，失败原话带回
      return null;
    };

    /*
     * PR 清单用**表格**（2026-10-30 用户："做成表格的方式，人多了会有很多个 PR"）。
     * 一行一条、四列（PR / 作者 / 检查 / 合并），表头吸顶、条数多了表内滚动 ——
     * 不再一条一张卡把页面撑得老长；列宽固定，扫一眼就能对齐着比。
     * 「分支」列 2026-11-20 撤掉（用户："分支这一栏不要了，直接放到 PR 下面"）：
     * refs 挪进 PR 格、标题下一行，既不占一整列，也不会被截断看不清。
     */
    /*
     * 已经建卡在处理（2026-12-11 用户："现在已经建卡处理，期望状态是处理中，处理按钮不显示"）：
     * 判定在服务端（`taskHandling`）—— 巡检写的「待审」值班卡不算有人修，
     * 人手点「处理」建的那张卡没到终态才算。
     * 状态列**跟着卡的状态走**，别拿「处理中」一概而论（2026-12-11 用户实报：
     * "状态是处理中，任务卡的状态是待验收，这不是有问题吗"）：
     *   · 卡在待办 / 进行中 → 处理中；卡在待验收 → 待验收（和卡一模一样）；
     *   · 检查已经全绿 → 还是说「已通过」，不拿卡的状态盖住事实。
     * 有卡期间「处理」收起来，免得同一条 PR 重复建卡；卡失败/取消后才放出来重来一次。
     */
    const handlingOf = (p) => p.taskHandling === true;
    const rowHtml = (p) => {
      const why = blockReason(p);
      const isMine = p.headRef && p.headRef === cur;
      const isTerminal = p.state === 'merged' || p.state === 'closed';
      const handling = handlingOf(p);
      const cardReview = String(p.taskStatus ?? '') === 'review';
      return `<div class="gr-pr-tr">
          <div class="gr-pr-c1">
            <div class="gr-pr-title"><b>#${p.number}</b> <a class="gr-pr-title-link" href="${esc(p.url)}"
                  target="_blank" rel="noreferrer" title="在 GitHub 上打开这个 PR">${esc(p.title)}</a>
              ${p.draft ? '<span class="pill">草稿</span>' : ''}
              ${isMine ? '<span class="pill">当前分支</span>' : ''}
              ${p.state === 'merged' ? '<span class="pill ok">已合并</span>' : ''}
              ${p.state === 'closed' ? '<span class="pill bad">已关闭</span>' : ''}
              ${/* 已关联卡 = 能点的（2026-10-29 用户："既然关联了任务卡，要能跳转过去"）*/ ''}
              ${p.taskId ? `<button type="button" class="pill gr-pr-task" data-pr-task="${esc(p.taskId)}"
                    title="打开关联的任务卡">已关联卡</button>` : ''}
              ${p.mergeableState === 'dirty' ? '<span class="pill bad">有冲突</span>' : ''}
            </div>
            <div class="gr-pr-refs" title="${esc(p.headRef || '?')} → ${esc(p.baseRef || '?')}">${esc(p.headRef || '?')} → ${esc(p.baseRef || '?')}</div>
          </div>
          <div class="gr-pr-who">${esc(p.author || '?')}</div>
          <div class="gr-pr-c4">${isTerminal
            ? (p.state === 'merged' ? '<span class="gr-pr-check ok">已合并</span>' : '<span class="gr-pr-check bad">已关闭</span>')
            : handling && p.checks?.state !== 'success'
              ? (cardReview
                  ? '<span class="gr-pr-check none" title="关联的任务卡在待验收 —— 去卡片里验收或退回；检查全绿后这里会变成已通过">待验收</span>'
                  : '<span class="gr-pr-check wait" title="已经建卡在处理 —— 卡到终态（完成 / 取消 / 失败）后这里回到检查状态">处理中</span>')
              : checkPill(p)}</div>
          <div class="gr-pr-c5">
            <!-- 合并按钮钉在最后一列（2026-10-29 用户："按钮放右边"）；
                 检查未通过时左边多一颗「处理」（2026-10-30 用户："加一个处理按钮，点击建卡修复"）——
                 走同一个 data-pr-gate：点开建卡弹窗（选处理人 → 确定建卡）。
                 已经有卡在修（handling）就不给这颗钮：一个人正在修，再点只会多建一张卡。 -->
            ${isTerminal
              ? '<span class="gr-pr-done-tag">已了结</span>'
              : `${p.checks?.state === 'failure' && !handling
                  ? `<button type="button" class="mini auto" data-pr-gate="${p.number}" title="检查没过 —— 选个处理人，建一张任务卡去修">处理</button>`
                  : ''}
            <button type="button" class="mini auto ${why ? '' : 'primary'}" data-pr-merge="${p.number}"
                    ${why ? `disabled title="${esc(why)}"` : ''}>合并</button>`}
          </div>
        </div>`;
    };
    const tableHead = `<div class="gr-pr-tr gr-pr-th">
        <span>PR</span><span>作者</span><span>状态</span><span>操作</span>
      </div>`;

    /*
     * 2026-10-30 定稿（用户："再加一个通过状态，是不是合并区就可以去掉了"）：
     * 不再按"能不能合"分卡 —— 状态列自己会说（未开始/进行中/未通过/已通过），
     * 合并按钮在能合的行上自己亮。原「审核」「合并」两块合成一张「PR 列表」表。
     */
    /* 提交全部铺在「合并请求」卡片上，不再包一层 <ul> 当独立区块（2026-11-23 用户：
       "清单直接放到外层卡片上。不要自己单独做一个区"）。每条就是卡片里的一行，
       和上面的说明文字同属一个滚动容器（.gr-pulls-card）；建 PR 弹窗里那张清单另算。 */
    const renderCommitList = () => {
      if (!pendingCommits.length) return '';
      return pendingCommits.map((c) => `<div class="gr-pr-commit"><code>${esc(c.sha)}</code><span title="${esc(c.subject)}">${esc(c.subject)}</span></div>`).join('');
    };

    const aheadCount = Number(state?.ahead ?? 0);

    /*
     * 当前分支还没有 PR 时给一行说明；按钮本身钉在「合并请求」标题行（2026-11-23 用户：
     * "这个按钮放右上角刷新右边是不是更好"）。卡片只解释现在为什么不能建、要先做什么。
     *
     * 门槛只有一条（2026-10-29 用户："提交和建 PR 一起，说不清也不好控制"）：**有领先 base 的提交**。
     * 建 PR 只推已提交的东西，不再顺手提交脏文件 —— 提交是「提交」那一栏的事。
     * 所以：有提交且已推送 → 标题行的按钮亮起（脏文件只是明说"不会进这条 PR"）；
     *       没提交只有脏文件 → 引导先提交。
     */
    let cta = '';
    if (terminalMine && !mine) {
      /*
       * 当前分支的 PR 已经了结（2026-12-10 实报）：以前这里会落到「还没有 PR + 领先 N」，
       * 让人以为没建过 PR、没合并。现在：已关闭仍明说；**已合并不再补说明**——
       * 下面 PR 列表里那条自己写着「已合并」，同一件事说两遍是废话（2026-12-11 用户圈掉）。
       *
       * 合并之后又冒出新提交时，那些提交还没进 base，右上角「建 PR」得能亮：
       * 已推送就直接建；没推的情况弹窗里有现成告警，这里不重复。
       */
      const toBase = terminalMine.baseRef || base;
      const isMerged = terminalMine.state === 'merged';
      const pendingN = pendingCommits.length;
      if (isMerged) {
        if (pendingN > 0) canCreate = true;
        cta = renderCommitList();
      } else {
        createWhy = `当前分支的 PR #${terminalMine.number} 已关闭（未合并），要重做请从最新 ${toBase} 拉新分支`;
        cta =
          `<div class="gr-pr-cta dim">当前分支 <b>${esc(cur)}</b> 的 PR <b>#${terminalMine.number}</b> ` +
          `已关闭（未合并）—— 如要重做，请从最新 base 拉一条新分支。</div>${renderCommitList()}`;
      }
    } else if (!mine) {
      if (cur && cur !== base) {
        const ahead = state?.ahead;
        if ((ahead ?? 0) > 0) {
          /*
           * 没推送时不亮标题行的按钮（2026-10-30 用户："还没有推送，要这个建PR按钮干啥？"）——
           * 建出来也是被服务端"先推送"顶回来，白点一下。推送是「推送」卡的事，推完再亮。
           * 文案只说一件事（2026-10-30 用户："去掉这两条，没有啥用"）：去推送，推完能建。
           */
          const unpushed = Number(state?.unpushed ?? 0);
          if (unpushed > 0 || !state?.upstream) {
            createWhy = !state?.upstream
              ? '当前分支还没设上游，先在「推送」卡推送'
              : '当前分支有未推送的提交，先在「推送」卡推送';
            cta = `<div class="gr-pr-cta">当前分支 <b>${esc(cur)}</b> 还没有 PR —— 先去上面「推送」卡推送，推完右上角「建 PR」就能点。</div>${renderCommitList()}`;
          } else {
            const n = ahead === null ? '' : `（领先 ${esc(base)} ${ahead} 个提交）`;
            const extra = state?.dirtyCount
              ? `；未提交的 ${state.dirtyCount} 个改动不会进这条 PR`
              : '';
            canCreate = true;
            cta = `<div class="gr-pr-cta">当前分支 <b>${esc(cur)}</b> 还没有 PR${state?.dirtyCount ? `；未提交的 ${state.dirtyCount} 个改动不会进这条 PR` : ''}</div>${renderCommitList()}`;
          }
        } else if (state?.dirtyCount) {
          createWhy = '当前分支有未提交改动，先在「提交」里提交';
          cta = `<div class="gr-pr-cta">当前分支 <b>${esc(cur)}</b> 有 ${state.dirtyCount} 个未提交改动 —— 先在「提交」里提交，提交完右上角「建 PR」就能点。</div>`;
        } else {
          createWhy = '当前分支和 base 没有差异，没有可建的 PR';
          cta = `<div class="gr-pr-cta dim">当前分支 <b>${esc(cur)}</b> 和 base（${esc(base)}）没有差异 —— 没有可建的 PR。</div>`;
        }
      } else if (cur === base && (state?.ahead ?? 0) > 0) {
        /*
         * 人在 base 上提交了但推不上去（2026-10-29 用户实报："手动提交了但不能推送，没看到建 PR 的按钮"）：
         * 后端接得住 —— 建 PR 会从当前 HEAD 拉一条新分支推上去（base 不动）。
         * 只在 base 上「有脏改动、没提交」时不亮标题行的按钮：PR 里没东西可装，先去「提交」。
         */
        canCreate = true;
        const dirtyHint = state?.dirtyCount
          ? `另外还有 ${state.dirtyCount} 个改动没提交，建 PR 时不会带上。`
          : '';
        cta = `<div class="gr-pr-cta">当前就在主干 <b>${esc(base)}</b> 上 —— 直接推主干多半会被保护拒收。${dirtyHint}点右上角「建 PR」，系统会从当前 HEAD 拉一条新分支推上去。</div>${renderCommitList()}`;
      } else if (cur === base && state?.dirtyCount) {
        createWhy = '在 base 上有未提交改动，先在「提交」里提交';
        cta = `<div class="gr-pr-cta">当前就在 base（<b>${esc(base)}</b>）上，有 ${state.dirtyCount} 个未提交改动 —— 先在「提交」里提交，提交完右上角「建 PR」就能点。</div>`;
      }
    }
    syncCreateBtn();

    /* PR 列表套上表头；空态给一句话（不再是"一个 PR 一张卡"） */
    const listHtml = (prsIn, emptyText) =>
      prsIn.length
        ? `<div class="gr-pr-table">${tableHead}${prsIn.map(rowHtml).join('')}</div>`
        : `<div class="sk-blank">${emptyText}</div>`;
    /* 两张卡各管一段：合并请求 = 待建 CTA；PR 列表 = 全部 PR（能不能合看状态列 + 合并按钮） */
    // count 放到「合并请求」标题后面的 span 里，不再在 group 卡片里重复
    if (head?.isConnected) {
      const parts = [];
      if (aheadCount > 0) parts.push(`领先 ${aheadCount}`);
      else if (terminalMine && terminalMine.state === 'merged') parts.push(`与 ${base} 一致`);
      if (prs.length > 0) parts.push(`${prs.length} 条 PR`);
      head.textContent = parts.join(' · ');
    }
    /* 说明和提交行直接铺进卡片，不套 group / ul（2026-11-23 用户："清单直接放到外层卡片上。
       不要自己单独做一个区"）；领先条数已在标题后面，card 里不再有组头。 */
    if (reviewHead?.isConnected) reviewHead.textContent = prs.length ? `${prs.length} 条 PR` : '暂无';
    box.innerHTML =
      cta ||
      /* 空态只报事实，不指路（2026-11-23 用户圈了「—— 点右上角「建 PR」开第一条」："——以及后面的说明去掉"）。
         按钮本就钉在标题行右侧，空态再指一遍是废话；prs 两种状态都收掉，换仓库也一致。 */
      `<div class="sk-blank">${prs.length ? '当前分支没有待建的 PR' : '没有进行中的 PR'}</div>`;
    if (reviewBox?.isConnected) {
      reviewBox.innerHTML = listHtml(prs, '还没有 PR');
    }

    /*
     * 绑定：「建 PR」是标题行常驻节点，fillPulls 会被刷新反复调用 —— 用 onclick 覆盖，别叠加监听；
     * 「刷新」在 renderGitRepos 里绑；行上的动作（gate 明细 / 合并）在两块卡里都有，
     * 用同一个 scope 列表跑一遍 —— 漏绑就是"点了没反应"。
     */
    const createBtn = $('grPrCreate');
    if (createBtn?.isConnected) createBtn.onclick = () => openRepoPrDialog(repo, refresh);
    const scopes = [box, reviewBox].filter((el) => el?.isConnected);
    scopes.forEach((scope) => {
      scope.querySelectorAll('[data-pr-gate]').forEach((b) => {
        b.onclick = () => {
          const one = prs.find((x) => x.number === Number(b.dataset.prGate));
          if (one) openGateDlg(repo, one);
        };
      });
      // 「已关联卡」：就手看一眼 → 开弹窗（人本来在代码托管页，整页跳走反而丢位置）
      scope.querySelectorAll('[data-pr-task]').forEach((b) => {
        b.onclick = () => openTaskCardDialog(b.dataset.prTask).catch((e) => toast(e.message, 'error'));
      });
    });
    scopes.forEach((scope) => scope.querySelectorAll('[data-pr-merge]').forEach((b) => {
      b.onclick = async () => {
        const n = Number(b.dataset.prMerge);
        const one = prs.find((x) => x.number === n);
        const why = one ? blockReason(one) : null;
        if (why) return toast(why, 'error');
        /*
         * 「合完删源分支」做成一个勾，不默认勾上：分支是别人可能还在用的东西。
         * 服务端只删 `bandi/` 开头的 —— 勾上也不会误删人自己开的分支。
         */
        const ask = await askCheckbox({
          title: `合并 PR #${n}？`,
          body: `${one?.title ?? ''}\n\n这一步会在 GitHub 上真的合进去，合完不能撤销。`,
          check: { label: '合完删掉源分支（只删平台建的 bandi/ 分支，别的删不动）', checked: false },
          ok: '合并',
        });
        if (!ask.ok) return;
        b.disabled = true;
        b.textContent = '合并中…';
        try {
          const r = await post(`/api/git/repos/${encodeURIComponent(repo.id)}/prs/${n}/merge`, {
            method: 'merge',
            deleteBranch: ask.checked,
          });
          toast(r.merged ? `PR #${n} 已合并${r.branchDeleted ? `，源分支 ${r.branchDeleted} 也删了` : ''}${r.note ? `\n${r.note}` : ''}` : r.note ?? '没合');
          // 合并会触发本地收尾（切回 base、删本地分支），整页重画才跟得上
          await refresh();
        } catch (e) {
          b.disabled = false;
          b.textContent = '合并';
          toast(e.message, 'error');
        }
      };
    }));
  }

  /* ---------------- 检查没过 → 选处理人，建任务卡去修 ----------------
   *
   * 2026-10-29 一路收敛到这一版（用户三次原话）：
   *   "作为用户，代码不是我写的……我只要一个按钮，点了 agent 帮我去修"；
   *   "这些去掉，这些都不是我关心的。这里放一个处理人，选择之后点击确定，就开始修复"；
   *   "这一步是建任务卡修复"。
   * 所以弹窗只剩三样：**结果标题、处理人、确定**。
   * 技术细节（runs / job / step）、修复指引、重跑按钮全部撤掉 —— 那些是工程师看的，
   * 真要查去 GitHub 更快。确定 = 服务端建一张任务卡派给这个人（卡在看板上可追、可改人、留痕）。
   *
   * 2026-11-20 用户："选人处理这个框太丑了，借鉴拉人这个窗口去做" ——
   * 原生下拉换成「拉人进群」那套：搜索框（姓名 / 岗位）+ 成员卡片单选列表。
   */
  function openGateDlg(repo, pr) {
    document.getElementById('repoGateDlg')?.close();
    const dlg = document.createElement('dialog');
    dlg.id = 'repoGateDlg';
    dlg.className = 'gr-gate-dlg';

    /* 处理人排序：研发 → 测试 → 运维 → 其它，能修代码的排最上面（默认就选它）。
       2026-11-11 起岗位固定，按 roleKey 排，不再匹配 role 文本。 */
    const rank = (p) => {
      const k = String(p?.roleKey ?? '');
      return k === 'dev' ? 0 : k === 'test' ? 1 : k === 'ops' ? 2 : 3;
    };
    const people = [...(S.personas ?? [])].sort((a, b) => rank(a) - rank(b));
    let gatePick = people[0]?.id ?? '';

    /* 搜索按姓名 + 岗位过滤（跟 #mSearch 同一个拼法）；重画时选中态跟着 gatePick 走 */
    const paintPeople = () => {
      const q = ($('gateSearch')?.value || '').trim().toLowerCase();
      const rows = people.filter((p) => !q || `${p.name}${roleNameOf(p)}`.toLowerCase().includes(q));
      $('gateList').innerHTML = rows.length
        ? rows
            .map(
              (p) => `<label class="member">
                <input type="radio" name="gateWho" value="${esc(p.id)}" ${p.id === gatePick ? 'checked' : ''} />
                <span>${esc(p.name)}</span><em>${esc(roleNameOf(p) || '—')}</em>
              </label>`,
            )
            .join('')
        : '<div class="dim" style="padding:10px 2px">没找到</div>';
      $('gateList').querySelectorAll('input[name="gateWho"]').forEach((el) => {
        el.onchange = () => { gatePick = el.value; };
      });
    };

    dlg.innerHTML = `
      <form method="dialog">
        <b>检查没过 · #${pr.number}</b>
        <div class="gr-meta gr-gate-refs">${esc(pr.headRef ?? '?')} → ${esc(pr.baseRef ?? '?')}</div>
        <div id="gateBody">
          <div class="dim gr-gate-intro">确定后建一张任务卡交给他（只建卡、不开对话）；修好会把改动推上去，检查自动重跑。</div>
          <input id="gateSearch" placeholder="搜索姓名 / 岗位" autocomplete="off" />
          <div id="gateList" class="members"></div>
        </div>
        <div class="dlg-actions">
          <button type="button" value="cancel">关闭</button>
          <button class="primary" id="gateGo" ${people.length ? '' : 'disabled'}>确定</button>
        </div>
      </form>`;
    document.body.append(dlg);
    wireDialogHead(dlg.querySelector('form'));
    dlg.addEventListener('close', () => dlg.remove());
    paintPeople();
    $('gateSearch').oninput = paintPeople;
    /* 搜索框里回车别触发隐式提交 —— 这里一提交就直接建卡了（同 #mSearch 的处理） */
    $('gateSearch').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.preventDefault(); });
    dlg.showModal();
    $('gateSearch').focus();

    const body = $('gateBody');
    const go = $('gateGo');
    let handoff = null;

    /** 「去看卡片」：跳到那个项目的看板 —— 卡在那儿，开不开工看板上说了算（2026-10-29 用户定稿：不开对话） */
    const goWatch = () => {
      if (!handoff?.projectId) return;
      dlg.close();
      openProjectDetail(handoff.projectId).catch((err) => toast(err.message, 'error'));
    };

    go?.addEventListener('click', async (e) => {
      e.preventDefault();
      if (handoff) return goWatch();   // 已经建完了，这颗钮改叫「去看进展」
      const personaId = $('gateList')?.querySelector('input[name="gateWho"]:checked')?.value ?? null;
      if (!personaId) return toast('先选一个人');
      go.disabled = true;
      go.textContent = '建卡中…';
      try {
        handoff = await post(`/api/git/repos/${encodeURIComponent(repo.id)}/prs/${pr.number}/fix`, { personaId });
        if (body?.isConnected) {
          body.innerHTML = `<div class="gr-gate-done">任务卡已建：<b>修 PR #${pr.number} 的自动检查</b>，交给 <b>${esc(handoff.personaName)}</b> 了。</div>`;
        }
        go.disabled = false;
        go.textContent = handoff.projectId ? '去看卡片' : '知道了';
        if (!handoff.projectId) go.onclick = () => dlg.close();
        toast(`任务卡已建，交给 ${handoff.personaName}`);
        // 行上的徽标随后会被这轮修复改写（推上去 → 检查重跑），刷一次列表让状态跟上
        renderGitRepos().catch(() => {});
      } catch (err) {
        /* 失败原因就地显示（toast 会飘走），按钮恢复可再点 */
        go.disabled = false;
        go.textContent = '确定';
        body?.querySelector('.gr-gate-err')?.remove();
        body?.insertAdjacentHTML('beforeend', `<div class="gr-gate-err">没建起来：${esc(err.message)}</div>`);
      }
    });
  }


  /* porcelain 的 X 列 → 展示用的一类：增 / 删 / 改 / 移（未跟踪算增） */
  const chgKind = (xy) => {
    const s = String(xy ?? '');
    if (s === '??') return 'add';
    if (s[0] === 'R' || s[1] === 'R' || s[0] === 'C' || s[1] === 'C') return 'ren';
    if (s[0] === 'A' || s[1] === 'A') return 'add';
    if (s[0] === 'D' || s[1] === 'D') return 'del';
    return 'mod';
  };
  const chgBadge = (xy) => ({ add: '增', del: '删', ren: '移', mod: '改' })[chgKind(xy)];

  /* unified diff 上色：+/− 行与 @@ 行各给一色，文件头降灰；超长截短（人看个大概，全文去 git） */
  const diffHtml = (text) => {
    const lines = String(text ?? '').split('\n');
    const MAX = 1200;
    const body = lines
      .slice(0, MAX)
      .map((ln) => {
        const cls = /^@@/.test(ln) ? 'hunk' : /^\+/.test(ln) ? 'add' : /^-/.test(ln) ? 'del' : /^(diff |index |--- |\+\+\+ )/.test(ln) ? 'meta' : '';
        return `<span class="${cls}">${esc(ln) || ' '}</span>`;
      })
      .join('\n');
    return `<pre class="gr-diff-pre">${body}${lines.length > MAX ? `\n…（后面还有 ${lines.length - MAX} 行）` : ''}</pre>`;
  };

  /*
   * 把 `前缀/名字` 的分支收进「前缀」文件夹（IDE 分支树同款，2026-10-27 用户指着截图要的）：
   * bandi/x、bandi/y → 可折叠文件夹「bandi」装着 x、y；无前缀的（main）直接排在组里。
   * 文件夹的折叠键带 keyPrefix，本地/远程同名前缀（都有 bandi/）互不串门。
   * 排序：文件夹在前（按名），无前缀的在后（按名）。
   * 每片叶子（含无前缀的）都带分支图标 —— IDEA 里文件夹装的是分支，不是普通条目。
   *
   * `keep: true` 时不排序、按传入顺序输出（「最近」用：IDEA 的最近是"当前分支打头 + 最近切过的顺序"，
   * 排序会把这个含义弄丢）。叶子上的 badge（↗1/↙2）、hint（origin/main）和 menu（行尾那颗 `›`）
   * 都要原样带过去 —— 漏一个，下拉里就少一样东西，而且不报错。
   */
  const folderize = (items, keyPrefix, { keep = false } = {}) => {
    const leafOf = (it, label, sub = false) => ({
      id: it.id,
      label,
      ...(sub ? { sub: true } : {}),
      icon: ICON_BRANCH,
      cls: 'br',
      ...(it.badge ? { badge: it.badge } : {}),
      ...(it.hint ? { hint: it.hint } : {}),
      // 2026-10-30：行尾的二级菜单箭头。这里不带上，分支行就只剩名字 —— 箭头会静默消失。
      ...(it.menu ? { menu: true } : {}),
    });
    const folders = new Map();
    const plain = [];
    const seen = []; // 首见顺序：'f:<folder>' 或 'p:<id>'
    for (const it of items) {
      const i = it.name.indexOf('/');
      if (i > 0 && i < it.name.length - 1) {
        const k = it.name.slice(0, i);
        if (!folders.has(k)) {
          folders.set(k, []);
          seen.push(`f:${k}`);
        }
        folders.get(k).push(leafOf(it, it.name.slice(i + 1), true));
      } else {
        plain.push(leafOf(it, it.name));
        seen.push(`p:${it.id}`);
      }
    }
    if (keep) {
      const out = [];
      const emitted = new Set();
      for (const key of seen) {
        if (key.startsWith('f:')) {
          const k = key.slice(2);
          if (emitted.has(k)) continue;
          emitted.add(k);
          out.push({ folder: k, foldKey: `${keyPrefix}/${k}` });
          out.push(...folders.get(k));
        } else {
          const id = key.slice(2);
          out.push(plain.find((p) => p.id === id));
        }
      }
      return out;
    }
    const out = [];
    for (const [k, list] of [...folders.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      out.push({ folder: k, foldKey: `${keyPrefix}/${k}` });
      out.push(...list.sort((a, b) => a.label.localeCompare(b.label)));
    }
    out.push(...plain.sort((a, b) => a.label.localeCompare(b.label)));
    return out;
  };

  /*
   * 分支清单 → 下拉条目（2026-10-27，参照 IDE 的分支弹窗）：
   * 顶部只剩两个操作（更新项目=同步、新建分支 —— 提交/推送在顶部动作栏，不重复），
   * 下面分组：最近（当前分支打头 + reflog 派生）/ 本地 / 远程 / 标签，三组都按 `/` 前缀分文件夹。
   *
   * 2026-10-27 二改（用户指 IDEA 截图："改成 idea 这种"）：
   *   · 每行右边写**上游**（`origin/main`）—— 吃服务端 listBranches 的 localUpstreams；
   *   · 分支名后面跟 **↑N / ↓N**（git 的 upstream track，当前分支的 ↑1 就是"未推送"）；
   *   · 「最近」也分文件夹（feat → frontend-esm-split），顺序按"当前分支打头、然后最近切过的顺序"。
   *
   * 十三改（用户指 IDEA 截图："补充图标和缩进"）：操作条目各配语义图标
   * （同步/提交/推送/分支），分支叶子统一分支图标，标签用标签图标 —— 图标是灰的，
   * 名字才是主角；文件夹叶子的缩进由 sub: true（folderize）+ .combo-item.sub 管。
   * 标签 id 带 `tag:` 前缀，防止和同名分支混淆；切标签会进游离 HEAD，确认框里说清。
   * 旧的「拉取更新」（纯 fetch）被「更新项目」（pull）取代 —— 两个"拉"并存只会让人选错。
   */
  const branchMeta = (b, name) => {
    const u = b.localUpstreams?.[name];
    if (!u?.upstream) return {};
    // 2026-10-27 用户："不要数字，箭头颜色使用绿色"——只留箭头（↑/↓），个数不写在这里
    //（个数在提交卡「N 个提交还没推送」里已经有了；多写一遍反而吵）。
    const arrows = `${u.ahead ? '↑' : ''}${u.behind ? '↓' : ''}`;
    return { ...(arrows ? { badge: arrows } : {}), hint: `${u.upstream}${u.gone ? '（gone）' : ''}` };
  };
  /*
   * 分支管理列表的分组（2026-11-20 用户："看着好混乱，没有主次"）：
   * - 去掉了「最近」组：它和「本地分支」前几条完全重复，一屏里同样两行出现两次，是混乱主因。
   * - 远程分支 / 标签默认收起：本地分支才是天天用的，远程几十条铺开只会淹掉主线。
   */
  const branchGroupItems = (b) => [
    { header: '本地分支', foldable: true },
    ...folderize((b.local ?? []).map((n) => ({ id: n, name: n, menu: true, ...branchMeta(b, n) })), '本地'),
    ...(b.remote?.length
      ? [
          { header: '远程分支', foldable: true },
          ...folderize((b.remote ?? []).map((n) => ({ id: n, name: n.replace(/^origin\//, ''), menu: true })), '远程'),
        ]
      : []),
    ...(b.tags?.length
      ? [
          { header: '标签', foldable: true },
          ...b.tags.map((n) => ({ id: `tag:${n}`, label: n, icon: ICON_TAG, cls: 'br' })),
        ]
      : []),
  ];

  async function fillChanges(repo) {
    const box = $('grChanges');
    let state = null;
    try {
      state = (await api(`/api/git/repos/${encodeURIComponent(repo.id)}/changes`)).state;
    } catch (e) {
      if (box?.isConnected) box.innerHTML = `<div class="sk-blank">读不到工作区：${esc(e.message)}</div>`;
      return;
    }
    if (!box?.isConnected) return;

    const dirty = state.dirty ?? [];
    const head = $('grChgHead');
    if (head?.isConnected) head.textContent = dirty.length ? `${dirty.length} 个未提交` : '';
    /* 标题行右上角的当前本地分支：跟提交卡吃同一份 /changes，切分支后整页重画会自动刷新；
       读不到分支（游离 HEAD）就写「游离 HEAD」，别留一片空白让人以为没读到。 */
    const hb = $('grHeadBranch');
    if (hb?.isConnected) hb.textContent = state.branch || '游离 HEAD';

    /*
     * 推送卡（2026-10-29 三改，用户："推送单独作为一个卡片"）：
     * 独立成一块，不再长在「提交」卡屁股上 —— 交是交、推是推。
     * 未推提交逐条摆出来（历史卡同款行：sha + 说明 + 作者·时间），按钮在分节标题行右侧。
     * 三种形态：有未推 / 没推过（无上游，首次推会设上游）/ 齐平（没得推，按钮收起来）。
     * 上游有新的（unpulled）单独一行 —— 动作在「分支管理」tab 的「更新项目」里。
     */
    const fillPushCard = () => {
      const pbox = $('grPush');
      if (!pbox?.isConnected) return;
      const up = state.upstream;
      const n = Number(state.unpushed ?? 0);
      const list = state.unpushedCommits ?? [];
      const down = Number(state.unpulled ?? 0);
      const pbtn = $('grPushNow');
      if (pbtn) {
        pbtn.classList.toggle('hidden', n === 0 && !!up);   // 齐平就没得推（`.mini.hidden` 才有 display:none）
        pbtn.disabled = false;
        pbtn.textContent = '推送';
        pbtn.title = up ? '把本地提交推到上游' : '这条分支还没推过 —— 推送会顺手把上游设成同名分支';
        /* 用 onclick 赋值而非 addEventListener：这块每次刷新都重画，赋值天然幂等，不会叠绑定 */
        pbtn.onclick = async () => {
          pbtn.disabled = true;
          pbtn.textContent = '推送中…';
          try {
            const r = await post(`/api/git/repos/${encodeURIComponent(repo.id)}/push`, {});
            toast(`已推送 ${r.pushed}`);
            await softRefresh({ keepDraft: true });
          } catch (err) {
            pbtn.disabled = false;
            pbtn.textContent = '推送';
            toast(err.message, 'error');
          }
        };
      }
      const behind = down > 0
        ? `<div class="sk-blank">上游还有 ${down} 个新提交 —— 到「分支管理」里点「更新项目」拉下来</div>`
        : '';
      const row = (c) => `<div class="gr-log-row" title="${esc(c.sha)} ${esc(c.subject)}">
          <span class="gr-log-sha">${esc(c.sha)}</span>
          <span class="gr-log-sub">${esc(c.subject)}</span>
          <span class="gr-log-who">${esc(c.author)} · ${esc(String(c.date ?? '').slice(5, 16))}</span>
        </div>`;
      if (n > 0 && list.length) {
        pbox.innerHTML = behind + list.map(row).join('')
          + (n > list.length ? `<div class="gr-log-row"><span class="dim">…另有 ${n - list.length} 个</span></div>` : '');
      } else if (n > 0) {
        pbox.innerHTML = behind + `<div class="sk-blank">当前分支有 <b>${n}</b> 个提交还没推送</div>`;
      } else if (!up) {
        pbox.innerHTML = behind + '<div class="sk-blank">这条分支还没有上游（还没推过，或远端分支已删）</div>';
      } else {
        pbox.innerHTML = `<div class="sk-blank">本地和上游 <b>${esc(up)}</b> 一致 —— 都同步完了</div>`;
      }
    };

    if (!dirty.length) {
      box.innerHTML = '<div class="sk-blank">工作区是干净的 —— 没有未提交的改动</div>';
      fillPushCard();
      return;
    }
    /* 两组折叠（2026-10-27，用户指 VS Code 源代码管理截图："加两个可以折叠的标题"）：
       「更改」= 已跟踪文件的改动；「未版本管理的文件」= porcelain 的 ?? 。空组不画。 */
    if (chgSelRepo !== repo.id) { chgSelRepo = repo.id; chgUnsel.clear(); }   // 换仓库：勾选态清零
    const tracked = dirty.filter((f) => String(f.status) !== '??');
    const untracked = dirty.filter((f) => String(f.status) === '??');
    const rowHtml = (f) => `<div class="gr-chg-row" data-chg-path="${esc(f.path)}">
          <input type="checkbox" class="gr-chg-sel" data-chg-sel="${esc(f.path)}" ${chgUnsel.has(f.path) ? '' : 'checked'} aria-label="选择 ${esc(f.path)}" />
          <span class="gr-chg-x gr-x-${chgKind(f.status)}">${esc(chgBadge(f.status))}</span>
          <span class="gr-chg-path" title="${esc(f.path)}">${esc(f.path)}</span>
        </div>
        <div class="gr-diff" hidden></div>`;
    const groupHtml = (key, label, items) =>
      items.length
        ? `<div class="gr-chg-group${chgFold[key] ? ' folded' : ''}">
        <div class="gr-chg-group-head" data-fold-head="${key}">
          <button type="button" class="gr-chg-fold-btn" tabindex="-1" aria-label="折叠/展开">
            <span class="gr-chev" aria-hidden="true"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 6.5 8 10l3.5-3.5"/></svg></span>
          </button>
          <input type="checkbox" class="gr-chg-all" data-chg-all="${key}" aria-label="全选${esc(label)}" />
          <span class="gr-chg-label">${esc(label)}</span>
          <span class="gr-chg-cnt">${items.length} 个文件</span>
        </div>
        <div class="gr-chg-group-body"${chgFold[key] ? ' hidden' : ''}>${items.map(rowHtml).join('')}</div>
      </div>`
        : '';
    /*
     * 主分支提示（2026-10-29 用户："main 不应该直接提交 —— 提交时就该检查，在 main 上就提示新建分支"）。
     * 站在 base 上时把"会先建一条分支"摆到提交说明上面，名字预填服务端的建议名、可改。
     * 服务端也挡（不传名字它自己建一条）—— 这里是让"提交到哪儿"显式可见，不是唯一防线。
     */
    const onBase = !!state.onBase;
    /*
     * 主分支提示压成**一行**（2026-10-30 用户："这个提示不要放这里，改变原来的布局了"）：
     * 原来是 提示段 + 输入框 + 命名说明 三层叠一大块，把右侧提交栏撑变形。
     * 现在只留「新分支 ＋ 输入框」一行，解释全收进悬停 title —— 不占版面，规矩也不丢。
     */
    const branchRow = onBase
      ? `<div class="gr-commit-base">
          <span class="gr-cb-tip" title="你在主分支 ${esc(state.base)} 上 —— 主分支不收本地提交，这次会先建一条分支，改动落在它上面。命名：<type>/v<版本>-<短描述>，type 用 feat / fix / chore / docs / refactor / test / perf（服务端按这条校验）">新分支</span>
          <input id="grCommitBranch" value="${esc(state.suggest ?? '')}" autocomplete="off" spellcheck="false" aria-label="新分支名" placeholder="例如：fix/v1.4.1-pr-gate-smoke" />
        </div>`
      : '';
    box.innerHTML = `
      <div class="gr-chg-split">
        <div class="gr-chg-list">${groupHtml('chg', '更改', tracked) + groupHtml('untr', '未版本管理的文件', untracked)}</div>
        <div class="gr-commit-side">
          ${branchRow}
          <textarea id="grCommitMsg" placeholder="提交说明（Ctrl+Enter 提交）" rows="9"></textarea>
          <div class="gr-commit-acts">
            <button type="button" class="btn-sm gr-suggest" id="grSuggestBtn"
                    title="按勾选的改动生成一行说明（不满意就改，或再点一次）">生成说明</button>
            <button type="button" class="primary" id="grCommitBtn">${onBase ? '建分支并提交' : '提交'}</button>
          </div>
        </div>
      </div>`;
    fillPushCard();

    /* 组头选择框 = 三态全选（全勾 / 全不勾 / 半选）；行选择框记进 chgUnsel。
       状态以 DOM 为准算，别自己记账 —— 刷新后重画，勾选只存「没勾」的那一半。 */
    const syncGroupBox = (key) => {
      const g = box.querySelector(`[data-chg-all="${key}"]`)?.closest('.gr-chg-group');
      if (!g) return;
      const boxes = [...g.querySelectorAll('.gr-chg-sel')];
      const cb = g.querySelector('.gr-chg-all');
      const off = boxes.filter((b) => !b.checked).length;
      cb.checked = off === 0;
      cb.indeterminate = off > 0 && off < boxes.length;
    };
    box.querySelectorAll('.gr-chg-group').forEach((g) => {
      const key = g.querySelector('[data-chg-all]')?.dataset.chgAll;
      if (key) syncGroupBox(key);
    });
    box.addEventListener('change', (e) => {
      const sel = e.target.closest('.gr-chg-sel');
      if (sel) {
        if (sel.checked) chgUnsel.delete(sel.dataset.chgSel);
        else chgUnsel.add(sel.dataset.chgSel);
        syncGroupBox(sel.closest('.gr-chg-group')?.querySelector('[data-chg-all]')?.dataset.chgAll);
        return;
      }
      const all = e.target.closest('.gr-chg-all');
      if (all) {
        const g = all.closest('.gr-chg-group');
        g.querySelectorAll('.gr-chg-sel').forEach((b) => {
          b.checked = all.checked;
          if (all.checked) chgUnsel.delete(b.dataset.chgSel);
          else chgUnsel.add(b.dataset.chgSel);
        });
        all.indeterminate = false;
      }
    });

    /* 组标题折叠/展开：状态写回模块级 chgFold，刷新后不丢；点选择框不算折叠 */
    box.querySelectorAll('[data-fold-head]').forEach((h) => {
      h.onclick = (e) => {
        if (e.target.closest('input')) return;
        const key = h.dataset.foldHead;
        chgFold[key] = !chgFold[key];
        const g = h.closest('.gr-chg-group');
        g.classList.toggle('folded', chgFold[key]);
        g.querySelector('.gr-chg-group-body').hidden = chgFold[key];
      };
    });

    /* 行点击开/收 diff：diff 懒取（点开才拉一次），收起不销毁、再点不再拉 */
    box.querySelectorAll('.gr-chg-row').forEach((row) => {
      row.onclick = async (e) => {
        if (e.target.closest('.gr-chg-sel')) return;   // 勾选框自己管自己，别顺手把 diff 拉开
        const dbox = row.nextElementSibling;
        if (!dbox) return;
        if (!dbox.hidden) {
          dbox.hidden = true;
          return;
        }
        dbox.hidden = false;
        dbox.innerHTML = '<div class="sk-blank">读 diff…</div>';
        try {
          const d = await api(`/api/git/repos/${encodeURIComponent(repo.id)}/diff?path=${encodeURIComponent(row.dataset.chgPath)}`);
          if (dbox.isConnected && !dbox.hidden) dbox.innerHTML = diffHtml(d.diff);
        } catch (err) {
          if (dbox.isConnected) dbox.innerHTML = `<div class="sk-blank">${esc(err.message)}</div>`;
        }
      };
    });

    /* 生成说明（2026-10-29）：一句话的活不开对话 —— 服务端只读 git、模型只负责措辞，
       拿回来填进框里，人再改再提。框里已经有字就先问一句，别把人写了一半的话冲掉。 */
    const suggestBtn = $('grSuggestBtn');
    // 自己取框（别借下面那个 msgInput）—— 它在后面才声明，这里先用会踩 TDZ
    const msgBox = $('grCommitMsg');
    if (suggestBtn && msgBox) {
      suggestBtn.onclick = async () => {
        const rows = [...($('grChanges')?.querySelectorAll('.gr-chg-row') ?? [])];
        if (!rows.length) return toast('没有可提交的改动', 'error');
        const checked = rows.map((r) => r.dataset.chgPath).filter((p) => !chgUnsel.has(p));
        if (!checked.length) return toast('先勾选要提交的文件', 'error');
        if ((msgBox.value ?? '').trim() && !(await confirmDo('框里已经有说明了，用新生成的覆盖掉？', { ok: '覆盖' }))) return;
        // 跟提交同口径：全勾就不传 paths（服务端按整片工作区算），否则只算勾选的
        const payload = checked.length < rows.length ? { paths: checked } : {};
        const label = suggestBtn.textContent;
        suggestBtn.disabled = true;
        suggestBtn.textContent = '生成中…';
        try {
          const r = await post(`/api/git/repos/${encodeURIComponent(repo.id)}/suggest-commit`, payload);
          msgBox.value = r.message ?? '';
          msgBox.focus();
          if (r.source === 'rule') toast(`模型没参与，这是按改动推的草稿：${r.note ?? ''}`, 'error');
        } catch (e) {
          toast(e.message, 'error');
        } finally {
          suggestBtn.disabled = false;
          suggestBtn.textContent = label;
        }
      };
    }

    /* 提交（不建 PR）：回车或按钮都行；服务端拦疑似凭据时弹一次危险确认，带 allowSecrets 重发。
       推送在分支下拉的「推送…」里 —— 提交和推送分两步，跟 git 的语义一致（IDE 也分开）。 */
    const commitBtn = $('grCommitBtn');
    const msgInput = $('grCommitMsg');
    const doCommit = async (allowSecrets = false) => {
      const msg = (msgInput?.value ?? '').trim();
      if (!msg) return toast('先写一句提交说明', 'error');
      // 勾选提交：没勾的不带；全勾就不传 paths（整提，服务端原路径）
      const rows = [...($('grChanges')?.querySelectorAll('.gr-chg-row') ?? [])];
      const checked = rows.map((r) => r.dataset.chgPath).filter((p) => !chgUnsel.has(p));
      if (rows.length && !checked.length) return toast('先勾选要提交的文件', 'error');
      const payload = { message: msg, allowSecrets };
      if (rows.length && checked.length < rows.length) payload.paths = checked;
      if (onBase) {
        const bn = ($('grCommitBranch')?.value ?? '').trim();
        if (!bn) return toast('给这条分支起个名字 —— 主分支不收本地提交', 'error');
        payload.branch = bn;
      }
      commitBtn.disabled = true;
      try {
        const r = await post(`/api/git/repos/${encodeURIComponent(repo.id)}/commit`, payload);
        const moved = r.autoBranch ? `（从 ${r.autoBranch.from} 新建）` : '';
        toast(`已提交 ${(r.committed?.sha ?? '').slice(0, 7)} 到 ${r.branch}${moved}（${r.files} 个文件）`);
        await softRefresh();
      } catch (e) {
        commitBtn.disabled = false;
        // 凭据闸 v2：只有"内容扫出密钥"那档灰区才弹危险确认（报错里带「显式确认放行」才弹）；
        // .env 本体/私钥那档直接拦死、没有口令通道 —— 弹窗只会误导人去确认一个不该确认的东西。
        if (!allowSecrets && /显式确认放行/.test(String(e.message ?? e))) {
          if (await confirmDo(String(e.message ?? e), { ok: '就是要提交', danger: true })) await doCommit(true);
        } else {
          toast(e.message, 'error');
        }
      }
    };
    if (commitBtn && msgInput) {
      commitBtn.onclick = () => doCommit();
      msgInput.onkeydown = (e) => {
        // textarea：Enter 换行，Ctrl/⌘+Enter 才提交
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          doCommit();
        }
      };
    }
  }

  async function onBranchPick(repo, id, fallbackBranch, combo) {
    const apiRepo = (p) => `/api/git/repos/${encodeURIComponent(repo.id)}${p}`;

    /* ---- 顶部操作区（IDE 式：更新项目 / 新建分支）---- */
    /* 这两个动作与顶部常驻按钮共用 runOp（2026-11-20），改一处两边一起变 */
    if (id === '__op-sync__') {
      if (!(await runOp('sync'))) combo.setValue(fallbackBranch);
      return;
    }
    if (id === '__op-new__') {
      combo.setValue(fallbackBranch);
      openBranchNewDlg(repo);
      return;
    }

    /* ---- 切分支 / 标签 ---- */
    const isTag = String(id).startsWith('tag:');
    const target = isTag ? String(id).slice(4) : String(id).replace(/^origin\//, '');
    if (!target) return;
    // 确认前现读一次本地状态（不联网、秒回）—— pill 上那份可能已经旧了
    let st = null;
    try {
      st = (await api(apiRepo('/changes'))).state;
    } catch { /* 读不到就按没有状态处理，下面的文案照走 */ }
    const cur = st?.branch ?? fallbackBranch ?? '';
    if (!isTag && target === cur) {
      combo.setValue(cur);
      return;
    }
    const dirty = Number(st?.dirtyCount ?? 0);
    const ahead = Number(st?.ahead ?? 0);
    const isRemote = !isTag && String(id).startsWith('origin/');
    const lines = [
      `当前分支：${cur || '游离 HEAD（不在任何分支上）'}`,
      isTag
        ? `会切到标签：${target}（游离 HEAD —— 不在任何分支上，提交/推送会停用，切回任意分支即恢复）`
        : `会切到：${target}${isRemote ? '（远程分支 —— 本地没有时会在本地建一条同名分支并跟踪它）' : ''}`,
      '',
    ];
    if (ahead > 0) lines.push(`⚠️ 当前分支有 ${ahead} 个提交还没在 base 上 —— 提交不会丢，但切走后工作区里看不到它们。`);
    if (dirty > 0) lines.push(`本地有 ${dirty} 个未提交改动：服务端不会动工作区（会拒绝切换）。`);
    if (!(await confirmDo(lines.join('\n'), { ok: '切换', danger: ahead > 0 }))) {
      combo.setValue(cur);
      return;
    }
    try {
      const r = await post(apiRepo('/checkout'), { branch: target });
      toast(r.switched === false ? r.note || `已在 ${r.branch}` : `已切到 ${r.branch}`);
      await refresh();
    } catch (e) {
      toast(e.message, 'error');
      combo.setValue(cur);
    }
  }

  /*
   * 分支管理 tab（2026-11-20 用户："这个移动到管理分支tab"）：
   * 数据源、行内容、点击行为都沿用原来下拉里那套（branchGroupItems / onBranchPick / openBranchMenu），
   * 只是从浮层搬进常驻区域 —— 分支多的时候不用先点开下拉再滚动。
   * 下拉里已经没有列表，所以 onBranchPick 收不到 combo，这里给个哑的（它只在操作项里调 setValue）。
   */
  async function fillBranchTab(repo) {
    const box = $('grBranchList');
    if (!box) return;
    const apiRepo = (p) => `/api/git/repos/${encodeURIComponent(repo.id)}${p}`;
    let b = null;
    let st = null;
    try {
      b = await api(apiRepo('/branches'));
    } catch (e) {
      if (box.isConnected) box.innerHTML = `<div class="sk-blank">读不到分支：${esc(e.message)}</div>`;
      return;
    }
    // 当前分支要从 changes 里拿；读不到就当游离 HEAD，列表照画
    try {
      st = (await api(apiRepo('/changes'))).state;
    } catch { /* 同上 */ }
    if (!box.isConnected) return;

    const cur = st?.branch ?? '';
    // 远程 / 标签默认收起：本地分支才是天天用的，远程几十条铺开会淹掉主线
    const folded = new Set(['远程分支', '标签']);
    let group = '';
    const rows = [];
    for (const it of branchGroupItems(b)) {
      if (it.header) {
        group = it.header;
        const off = it.foldable && folded.has(group);
        rows.push(
          `<div class="gr-br-head${it.foldable ? ' foldable' : ''}${off ? ' off' : ''}" data-gr-head="${esc(group)}">` +
            (it.foldable ? '<span class="gr-br-caret" aria-hidden="true">›</span>' : '') +
            `<span>${esc(group)}</span>` +
            `</div>`,
        );
        continue;
      }
      const hide = folded.has(group) ? ' hide' : '';
      // 2026-11-20 用户："不要这个" —— 不画文件夹标题行（chore/ 这种），分支直接平铺。
      // 名字用全名（chore/xxx），前缀没丢，也就不需要缩进。
      if (it.folder) continue;
      const label = it.id.startsWith('origin/')
        ? it.id.slice('origin/'.length)
        : it.id.startsWith('tag:')
          ? it.label
          : it.id;
      const on = it.id === cur;
      rows.push(
        `<button type="button" class="gr-br-row${on ? ' on' : ''}${hide}"` +
          ` data-br-id="${esc(it.id)}" data-gr-of="${esc(group)}" title="${esc(it.hint || label)}">` +
          `<span class="gr-br-mark">${on ? '<span class="gr-br-dot" title="当前分支" aria-label="当前分支"></span>' : ''}</span>` +
          // 空图标不占格子（2026-11-22 用户："点跟分支的间隙小一些"）：flex 的 gap 会给
          // 每个兄弟都算一份，空 span 白吃一个 8px 间隙，圆点和分支名之间就空了一截
          (it.icon ? `<span class="gr-br-ic">${it.icon}</span>` : '') +
          `<span class="gr-br-name">${esc(label)}</span>` +
          (it.hint ? `<span class="gr-br-hint">${esc(it.hint)}</span>` : '') +
          (it.badge ? `<span class="gr-br-badge">${esc(it.badge)}</span>` : '') +
          (it.menu ? '<span class="gr-br-more" aria-hidden="true">›</span>' : '') +
          `</button>`,
      );
    }
    box.innerHTML = rows.join('') || '<div class="sk-blank">没有分支</div>';

    const noCombo = { setValue: () => {} };
    box.onclick = (e) => {
      // 分组标题（远程 / 标签）可点开收起
      const hd = e.target.closest('[data-gr-head].foldable');
      if (hd) {
        const g = hd.dataset.grHead;
        const off = !folded.has(g);
        if (off) folded.add(g);
        else folded.delete(g);
        hd.classList.toggle('off', off);
        box.querySelectorAll('[data-gr-of]').forEach((n) => {
          if (n.dataset.grOf === g) n.classList.toggle('hide', off);
        });
        return;
      }
      const row = e.target.closest('[data-br-id]');
      if (!row || !box.contains(row)) return;
      const id = row.dataset.brId;
      // 整行都是操作卡的点击区（2026-11-22 用户："点击区为整行"，原先行尾 › 才开菜单）：
      // 点行任意位置弹出操作卡，锚在行右端；切换 / 删除等都走卡。
      const remote = id.startsWith('origin/');
      const name = remote ? id.slice('origin/'.length) : id;
      const r = row.getBoundingClientRect();
      // 操作卡弹到浮层外面、且**贴住**面板（2026-11-22 用户："再往右一些，显示在窗口外面"、
      // "选项卡贴住窗口，不要有间隙"）：锚挂面板右沿（含边框），卡左缘与面板右缘齐平 ——
      // 在外面但不留缝。右边放不下时 openCtxMenu 会自己往左翻（只好盖回面板，总比出屏好）。
      const dr = row.closest('.gr-branch-drop')?.getBoundingClientRect();
      openBranchMenu(repo, { x: dr ? dr.right : r.right, y: r.top }, { name, remote, cur: id === cur ? name : '' }, {
        checkout: () => onBranchPick(repo, id, cur, noCombo),
      });
    };

    const nb = $('grBranchNew');
    if (nb) nb.onclick = () => openBranchNewDlg(repo);
    const tb = $('grBranchTag');
    if (tb) tb.onclick = () => openTagDlg(repo);
    const sb = $('grBranchSync');
    if (sb) sb.onclick = () => runOp('sync');
  }


  function openBranchNewDlg(repo) {
    document.getElementById('grBranchNewDlg')?.close();
    const dlg = document.createElement('dialog');
    dlg.id = 'grBranchNewDlg';
    dlg.innerHTML = `
      <form method="dialog">
        <b>新建分支</b>
        <label>分支名（从当前所在位置拉出）：<code>&lt;type&gt;/v&lt;版本&gt;-&lt;短描述&gt;</code></label>
        <input id="grNewBranchName" placeholder="例如：feat/v1.5.0-search、fix/v1.4.1-pr-gate-smoke" autocomplete="off" />
        <div class="gr-cb-hint">type 只能是 feat / fix / chore / docs / refactor / test / perf；版本写 x.y.z；短描述用小写英文、数字、点或横线。</div>
        <div class="dlg-actions">
          <button type="button" value="cancel">取消</button>
          <button class="primary" id="grNewBranchGo">建并切过去</button>
        </div>
      </form>`;
    document.body.append(dlg);
    wireDialogHead(dlg.querySelector('form'));
    dlg.addEventListener('close', () => dlg.remove());
    dlg.showModal();
    const inp = $('grNewBranchName');
    inp.focus();
    const go = $('grNewBranchGo');
    go.onclick = async (e) => {
      e.preventDefault();
      const name = (inp.value ?? '').trim();
      if (!name) return toast('先起个分支名', 'error');
      go.disabled = true;
      try {
        const r = await post(`/api/git/repos/${encodeURIComponent(repo.id)}/branch`, { name });
        toast(`已建并切到 ${r.created}`);
        dlg.close();
        await refresh();
      } catch (err) {
        go.disabled = false;
        toast(err.message, 'error');
      }
    };
  }

  /**
   * 打标签（2026-12-11）：给**当前所在位置**打 annotated tag 并推到远端。
   * 「提交/推送/建 PR」各有自己的入口，发布点也一样不该藏在流程里 —— 单独一个按钮。
   * 合并之后打 tag：合并收尾会把工作区切回 base，这时当前提交就是刚合进去的那个。
   */
  function openTagDlg(repo) {
    document.getElementById('grTagDlg')?.close();
    const dlg = document.createElement('dialog');
    dlg.id = 'grTagDlg';
    dlg.innerHTML = `
      <form method="dialog">
        <b>打标签</b>
        <label>标签名</label>
        <input id="grNewTagName" autocomplete="off" />
        <label>说明</label>
        <input id="grNewTagMsg" autocomplete="off" />
        <div class="gr-cb-hint">会推到远端。合并之后打 tag：先切回 base 分支（合并收尾会自动切回去）。</div>
        <div class="dlg-actions">
          <button type="button" value="cancel">取消</button>
          <button class="primary" id="grNewTagGo">打标签并推送</button>
        </div>
      </form>`;
    document.body.append(dlg);
    wireDialogHead(dlg.querySelector('form'));
    dlg.addEventListener('close', () => dlg.remove());
    dlg.showModal();
    const inp = $('grNewTagName');
    inp.focus();
    inp.select();
    const msg = $('grNewTagMsg');
    const go = $('grNewTagGo');
    go.onclick = async (e) => {
      e.preventDefault();
      const name = (inp.value ?? '').trim();
      if (!name) return toast('先起个标签名', 'error');
      go.disabled = true;
      try {
        const r = await post(`/api/git/repos/${encodeURIComponent(repo.id)}/tags`, {
          name,
          message: (msg.value ?? '').trim() || null,
        });
        toast(r?.already ? `标签 ${r.tag} 已存在，不用重复打` : `已打标签 ${r?.tag ?? name} 并推送`);
        dlg.close();
        await refresh();
      } catch (err) {
        go.disabled = false;
        toast(err.message, 'error');
      }
    };
  }

  /**
   * 与 base 比较：从分支行尾那颗 `›` 的二级菜单进来。
   * 文件清单点一行懒取该文件 diff，收起不销毁、再点不再拉。
   */
  function openBranchCompareDlg(repo, branch) {
    document.getElementById('grBrCmpDlg')?.close();
    const apiRepo = (p) => `/api/git/repos/${encodeURIComponent(repo.id)}${p}`;
    const kindOf = (st) => ({ A: 'add', D: 'del', R: 'ren' })[st] || 'mod';
    const badgeOf = (st) => ({ A: '增', D: '删', R: '移', C: '拷', T: '型' })[st] || '改';
    const dlg = document.createElement('dialog');
    dlg.id = 'grBrCmpDlg';
    dlg.style.width = '720px';
    dlg.innerHTML = `
      <form method="dialog">
        <b>与 base 比较 · ${esc(branch)}</b>
        <div id="grBrCmpBody"><div class="sk-blank">对比中…</div></div>
        <div class="dlg-actions"><button type="button" value="cancel">关闭</button></div>
      </form>`;
    document.body.append(dlg);
    wireDialogHead(dlg.querySelector('form'));
    dlg.addEventListener('close', () => dlg.remove());
    dlg.showModal();
    const body = $('grBrCmpBody');

    (async () => {
      let cmp;
      try {
        cmp = await api(apiRepo(`/branch-diff?branch=${encodeURIComponent(branch)}`));
      } catch (e) {
        body.innerHTML = `<div class="sk-blank">对比没成：${esc(e.message)}</div>`;
        return;
      }
      if (!body.isConnected) return; // 弹窗已关
      const rows = (cmp.files ?? [])
        .map(
          (f) => `<div class="gr-chg-row gr-br-file" data-cmp-file="${esc(f.path)}">
            <span class="gr-chg-x gr-x-${kindOf(f.status)}">${esc(badgeOf(f.status))}</span>
            <span class="gr-chg-path" title="${esc(f.path)}">${esc(f.path)}${
              f.from ? ` <span class="dim">← ${esc(f.from)}</span>` : ''
            }</span>
          </div>
          <div class="gr-diff" hidden></div>`,
        )
        .join('');
      const head = `<div class="gr-meta" style="margin:2px 0 10px">
          <b>${esc(cmp.branch)}</b> 与 base <b>${esc(cmp.base)}</b> 比较（base...分支）${
            cmp.shortstat ? ` ｜ ${esc(cmp.shortstat)}` : ''
          }
        </div>`;
      body.innerHTML =
        head +
        (rows
          ? `<div class="gr-br-cmp">${rows}</div>`
          : '<div class="sk-blank">没有差异 —— 这条分支和 base 一样</div>');
      body.querySelectorAll('[data-cmp-file]').forEach((row) => {
        row.onclick = async () => {
          const box = row.nextElementSibling;
          if (!box) return;
          if (!box.hidden) {
            box.hidden = true;
            return;
          }
          box.hidden = false;
          box.innerHTML = '<div class="sk-blank">读 diff…</div>';
          try {
            const d = await api(
              apiRepo(
                `/branch-diff/file?branch=${encodeURIComponent(branch)}&path=${encodeURIComponent(row.dataset.cmpFile)}`,
              ),
            );
            if (box.isConnected && !box.hidden) box.innerHTML = diffHtml(d.diff);
          } catch (e) {
            if (box.isConnected) box.innerHTML = `<div class="sk-blank">${esc(e.message)}</div>`;
          }
        };
      });
    })();
  }

  /** 删一条分支（分支行尾 `›` 菜单里的动作）：确认里把"为什么可能被拒"说清，失败原话带回 */
  async function deleteBranchByMenu(repo, name, remote) {
    const base = repos.find((r) => r.id === repo.id)?.defaultBranch || 'main';
    const ok = await confirmDo(
      `删${remote ? '远端' : '本地'}分支 ${name}？\n\n` +
        (remote
          ? `还有开着的 PR、或还有没合并进 base 的提交，服务端会拒绝。`
          : `必须已经合并进 base（${base}），不然服务端会拒绝 —— 平台不靠删分支丢代码。`),
      { ok: '删除', danger: true },
    );
    if (!ok) return;
    try {
      await post(`/api/git/repos/${encodeURIComponent(repo.id)}/branch-delete`, { branch: name, remote });
      toast(`已删${remote ? '远端' : '本地'}分支 ${name}`);
      await refresh();
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  /**
   * 分支的二级菜单（2026-10-30 用户："加个小箭头，点击展示二级菜单，就是 IDEA 的这种效果"）。
   * 里面只放"对这条分支做的事"：签出（第一位，当前分支不给）、比较（base 自己不用比）、
   * 删除（当前 / base 不给；远端只给平台建的分支）。
   * 一个能点的都没有就不弹 —— 空白菜单比没有菜单更让人困惑。
   */
  function openBranchMenu(repo, pos, { name, remote, cur }, { checkout } = {}) {
    const base = repos.find((r) => r.id === repo.id)?.defaultBranch || 'main';
    const isBase = name === base;
    const isCur = !remote && name === cur;
    // 与 service 端同一条判据：老前缀 bandi/ 或新规范 <type>/<短描述>
    const isPlatform =
      /^bandi\//.test(name) || /^(feat|fix|chore|docs|refactor|test|perf)\/[a-z0-9][a-z0-9.-]*$/.test(name);
    const items = [];
    if (checkout && !isCur) {
      items.push({ label: remote ? '签出…' : '签出', run: checkout });
    }
    if (!isBase) items.push({ label: '与 base 比较…', run: () => openBranchCompareDlg(repo, name) });
    if (!remote && !isCur && !isBase) {
      items.push({ label: '删除分支…', danger: true, run: () => deleteBranchByMenu(repo, name, false) });
    }
    if (remote && isPlatform) {
      items.push({ label: '删除远端分支…', danger: true, run: () => deleteBranchByMenu(repo, name, true) });
    }
    if (!items.length) return; // 一个动作都没有就不弹 —— 空白菜单更让人困惑
    openCtxMenu(pos.x, pos.y, items);
  }

  /*
   * 历史图形树（2026-11-20 用户："我想要 idea 的那个图形树效果"）。
   *
   * 按 gitk / IDEA Log 的 lane 思路排线：每条 lane 记着「下一个该出现的提交」，
   * 扫到某条提交时它落在哪条 lane，就画节点；父提交接上同一 lane，额外的父
   * （merge 的第二父）另起一条 lane。多个 lane 同时等一个提交就是分支汇合，
   * 这一行把它们连到节点上。后端 %P/%D 已经给齐，前端只负责几何。
   *
   * 行高与 lane 宽必须和 CSS 里的 #grLog .gr-log-row 对齐（26px），否则上下行
   * 的竖线接不上 —— 树会一节一节断开。
   *
   * 三个常量的**声明在模块顶层**（不在这里）：这些函数都嵌在 renderGitRepos 里，
   * 而 renderGitRepos 的函数体在 fillLog 被调用之后才执行到本行 —— 声明放这儿就是
   * 暂时性死区（2026-11-20 实报"历史渲染不出来"：`Cannot access 'logRepoId' before
   * initialization`，整段日志卡在「读提交记录…」）。凡是 `await` 之前就会用到的
   * 常量/状态，一律放模块顶层。
   */

  function logGraphRows(commits) {
    const rows = [];
    const lanes = [];
    /*
     * 颜色跟着**分支**走，不跟着列号走（2026-11-20，对齐 IDEA）。
     *
     * 按列号取色看着没问题，直到某一列收束：它被下一条分支复用时，颜色就"换主人"了 ——
     * 同一条分支往下走几行突然由绿变蓝。IDEA 的口径是一条分支一个色，一路到底。
     * 所以颜色号挂在 lane 上一起走：出生时领一个，第一父继承本列时颜色原样跟着，
     * 收束时和 lanes 一起清空。
     *
     * 领色规则是"当前**没被占**的最左色号"（不是自增取模）：自增取模时，1 号色和 9 号色
     * 隔着 8 次出生，却可能在屏幕上同时活着 —— 两条线一个颜色，等于没上色（实测 354 行里
     * 撞了 20 行）。8 色全占满才退回自增（那时必然撞色，无解，除非扩色板）。
     */
    const LANE_PALETTE = 8;
    const laneColors = [];
    /* 第二父的「挂起出线」（2026-11-22 第三轮茬修复）：第二父不占 lane，出线挂在这里，
       等它的提交节点出现时一条大弧线直接画过去（render 里的 recv 段） */
    const pending = [];
    let cursor = LANE_PALETTE - 1;
    const takeColor = () => {
      const used = new Set();
      for (const c of laneColors) {
        if (c == null) continue;
        used.add(((c % LANE_PALETTE) + LANE_PALETTE) % LANE_PALETTE);
      }
      // 从上次用过的下一个色号开始找 --- 只取"最左空位"会让整棵树永远只有 0/1/2 三个色
      for (let k = 1; k <= LANE_PALETTE; k += 1) {
        const i = (cursor + k) % LANE_PALETTE;
        if (!used.has(i)) { cursor = i; return i; }
      }
      cursor = (cursor + 1) % LANE_PALETTE;
      return cursor;   // 满员兜底：8 列全占着，只能撞色
    };
    const trim = (arr) => {
      let last = arr.length - 1;
      while (last >= 0 && arr[last] == null) last -= 1;
      return arr.slice(0, last + 1);
    };
    commits.forEach((c, index) => {
      const key = c.full || c.sha;
      let lane = lanes.indexOf(key);
      let born = false;
      if (lane < 0) {
        /* 新分支（某个 ref 的顶端）第一次出现：优先复用左侧已收束的空列。
           以前直接 push 到末尾，空列留在中间，分支就"隔着一列空白"从右边冒出来。

           颜色沿用 merge 点引出它时挂的那条 pending 弧线的色（2026-11-23 借鉴 IDEA
           2024.2："重要分支行固定在左侧、保持指定颜色"）—— 原来这里无条件 takeColor()
           另领一个，结果分叉弧线一个色、分支节点往下又一个色，看着像同条线中途换色。
           pending 在 merge 行就已 record 好色，这里直接复用，一路到底不换。 */
        lane = lanes.indexOf(null);
        const incoming = pending.find((pe) => pe.target === key);
        const newColor = incoming ? incoming.color : takeColor();
        if (lane < 0) { lane = lanes.length; lanes.push(key); laneColors.push(newColor); }
        else { lanes[lane] = key; laneColors[lane] = newColor; }
        born = true;
      }
      const start = trim(lanes.slice());
      const startColors = trim(laneColors.slice());
      // 已有别的 lane 也在等这条提交（多分支指向同一 commit）→ 本行汇入节点
      const joins = [];
      for (let i = 0; i < start.length; i += 1) {
        if (i !== lane && start[i] === key) joins.push(i);
      }
      for (const i of joins) { lanes[i] = null; laneColors[i] = null; }
      /* 节点颜色要**在这里**取定：根提交（没有父）下面会把本列清空，
         等到 rows.push 时再读就成了 null（第一版就踩了，末行节点变默认色）。 */
      const laneColor = laneColors[lane];
      /* 第二父出线（2026-11-22 用户："这个茬处理一下"，第三轮）：
         原来第二父不在等待列时**新占一条 lane**，出线变成「跳到新列 → 竖线等几行 →
         弯回父提交节点」的三段 S 形（f41163f/b78a5b1 的茬就是它）。现在改成
         **pending 出线**：不占列，挂起等父提交的节点出现时，一条大弧线直接从
         合并节点画过去（Git Graph 同款）—— 中间不再有等待竖线和回弯。 */
      const parents = Array.isArray(c.parents) ? c.parents : [];
      const parentLanes = [];
      if (parents.length) {
        lanes[lane] = parents[0];
        parentLanes.push(lane);
        for (const p of parents.slice(1)) {
          const pl = lanes.indexOf(p);
          if (pl >= 0) parentLanes.push(pl);   // 已有 lane 在等它 → 出线一跳弯过去（原逻辑）
          else pending.push({ fromRow: index, fromLane: lane, color: takeColor(), target: p });
        }
      } else {
        lanes[lane] = null;
        laneColors[lane] = null;
      }
      /* 挂着的 pending 出线，目标提交在本行出现 → 收下（画线用，render 里连大弧线） */
      const recv = pending.filter((pe) => pe.target === key);
      for (const pe of recv) pending.splice(pending.indexOf(pe), 1);
      rows.push({
        commit: c,
        lane,
        laneColor,                     // 本行节点的颜色（born 时刚领的、或继承来的）
        born,
        /* 这一行的**合并出线**（斜着弯到下一行的那几条）落在了哪些列。
           下一行据此知道「这一列是从节点斜着过来的，头顶没有竖直段」——
           否则会补一截从行顶到圆点的竖线，悬在点上成一撮断头茬（用户："这个冒头的茬不太美观"）。 */
        diagInto: parentLanes.filter((pl) => pl !== lane),
        start,
        startColors,                   // 与 start 同长：入线仍用**旧分支**的颜色
        end: trim(lanes.slice()),
        endColors: trim(laneColors.slice()),   // 与 end 同长：出线弯到的那列用**它的**颜色
        joins,
        parentLanes,
        recv,                          // 本行收束的 pending 出线（跨行大弧线画到节点）
        last: index === commits.length - 1,
      });
    });
    return rows;
  }

  /* `%D` 的一串 ref 拆成胶囊：HEAD -> main / tag: v1 / origin/main / feat/x */
  function logRef(raw) {
    let s = String(raw ?? '').trim();
    if (!s) return null;
    if (s === 'HEAD') return { kind: 'head', name: 'HEAD' };
    let head = false;
    if (s.startsWith('HEAD -> ')) { head = true; s = s.slice(8); }
    if (s.startsWith('origin/HEAD -> ')) s = s.slice(14);
    if (s.startsWith('tag: ')) return { kind: 'tag', name: s.slice(5) };
    if (s === 'stash' || s.startsWith('stash@')) return { kind: 'ref', name: 'stash' };
    return { kind: head ? 'head' : (s.includes('/') ? 'remote' : 'branch'), name: s };
  }

  /*
   * 画树：所有线画在**一整块覆盖层 SVG** 里（不是每行一个 svg）。
   *
   * 为什么必须是一块（2026-11-20 二改，用户贴 Git Graph 截图："bandi 也要这个效果"）：
   * 分行画时，分叉曲线只能在**本行 26px 内**收完 —— 而它本该从本行节点一路弯到
   * 下一行节点的 (X(pl), H+cy)，跨了 1.5 行。跨行那半截要么画不出来、要么靠 overflow
   * 硬溢出（还会被下一行的底盖掉），拐点就成了个小弯钩，跟 Git Graph 顺下来的弧线不是一回事。
   * 整块 SVG 一次画完，曲线天然连续。
   *
   * 层叠：SVG 绝对定位盖在行之上（z-index 2，pointer-events: none）——
   * hover 底色在下面、线在上面才是对的；反过来行底色会把跨行曲线切掉。
   * 圆点必须画在**所有线之后**，否则线会从点上穿过去。
   */
  function renderLogGraph(commits) {
    const rows = logGraphRows(commits);
    const width = Math.max(1, ...rows.map((r) => Math.max(r.start.length, r.end.length)));
    const laneW = width > LOG_LANE_MAX
      ? Math.max(14, Math.floor((LOG_LANE_MAX * LOG_LANE_W) / width))
      : LOG_LANE_W;
    const H = LOG_ROW_H;
    const cy = H / 2;
    const gw = Math.max(width * laneW, laneW);
    const totalH = rows.length * H;
    /* 参数是**颜色号**（不是列号）：列会被复用、颜色不会 —— 见 logGraphRows 的 laneColors。
       颜色号可能很大（只增不减），取模时先补正再 +1（`-1 % 8` 是 -1，不补会拼出 --gr-lane-0）。 */
    const color = (ci) => `var(--gr-lane-${((((Number(ci) || 0) % 8) + 8) % 8) + 1})`;
    const X = (i) => i * laneW + laneW / 2;
    const lines = [];
    const dots = [];
    const items = [];

    rows.forEach((r, ri) => {
      const c = r.commit;
      const key = c.full || c.sha;
      const top = ri * H;
      const cx = X(r.lane);
      /* 本行节点是被上一行的合并出线**斜着**送过来的（不是竖直续下来的）——
         见 logGraphRows 里 diagInto 的注释。 */
      const prev = ri > 0 ? rows[ri - 1] : null;
      const arrivedDiag = !!(prev && Array.isArray(prev.diagInto) && prev.diagInto.includes(r.lane));
      /* 参数是颜色号：入线用**原分支**的颜色（startColors 是与 start 同长的快照），
         出线弯到的那一列用**那一列**的颜色（endColors），弯过去才不换色。 */
      const p = (d, ci) => lines.push(`<path d="${d}" stroke="${color(ci)}"/>`);

      /* 入口：每一列在本行上半截怎么走 */
      for (let i = 0; i < r.start.length; i += 1) {
        const s = r.start[i];
        if (s == null) continue;
        const ci = r.startColors[i];
        if (i === r.lane) {
          /* born = 这条 lane 是本行才出现的（分支顶端）：上一行同位置没有线，
             再画「从行顶到节点」的入口线就成了半空断下来的断头线，跳过。
             diagInto = 上一行的合并出线是**斜着**弯到本行节点中心的，头顶本来就没有竖线，
             再补一截就又冒出个茬（2026-11-20 用户："这个冒头的茬不太美观"）。 */
          if (!r.born && !arrivedDiag) p(`M${X(i)} ${top}V${top + cy}`, ci);
        } else if (s === key) {
          /* 别的 lane 也在等这条提交（多分支指向同一 commit）：从行顶弯进本行节点 */
          p(`M${X(i)} ${top}C${X(i)} ${top + cy * 0.62} ${cx} ${top + cy * 0.62} ${cx} ${top + cy}`, ci);
        } else {
          p(`M${X(i)} ${top}V${top + H}`, ci);   // 别的分支贯穿本行
        }
      }
      /* 出线：父提交那一列从节点往下走；跨列时一路弯到**下一行的节点**（H + cy）。
         控制点收紧（0.55 → 0.32，2026-11-22 用户："这个茬处理一下"）：曲线贴着源竖线
         走到接近行底才弯出去，跨过中间等待竖线的交叉点下移——不再横穿行中部
         在节点右侧留出一截斜茬。 */
      if (ri < rows.length - 1) {
        for (const pl of r.parentLanes) {
          if (pl === r.lane) p(`M${cx} ${top + cy}V${top + H}`, r.laneColor);
          else {
            p(`M${cx} ${top + cy}C${cx} ${top + cy + H * 0.32} ${X(pl)} ${top + H + cy - H * 0.32} ${X(pl)} ${top + H + cy}`, r.endColors[pl] ?? r.laneColor);
          }
        }
      }
      /* 第二父 pending 出线收束：从合并节点一条大弧线跨行画到本行节点
         （弧线跨多少行都行 —— 整块 SVG，不再有中间等待竖线和回弯的 S 形茬） */
      for (const pe of r.recv ?? []) {
        const x0 = X(pe.fromLane);
        const y0 = pe.fromRow * H + cy;
        const x1 = cx;
        const y1 = top + cy;
        const ym = (y0 + y1) / 2;
        lines.push(`<path d="M${x0} ${y0}C${x0} ${ym} ${x1} ${ym} ${x1} ${y1}" stroke="${color(pe.color)}"/>`);
      }

      /* refs：去重、HEAD 排最前、最多挂三颗 —— 再多就把提交说明挤没了 */
      const refs = [];
      const seen = new Set();
      for (const raw of String(c.refs ?? '').split(',')) {
        const ref = logRef(raw);
        if (!ref || seen.has(ref.name)) continue;
        seen.add(ref.name);
        refs.push(ref);
      }
      refs.sort((a, b) => (a.kind === 'head' ? -1 : b.kind === 'head' ? 1 : 0));
      const shown = refs.slice(0, 3);
      const chips = shown
        .map((ref) => `<span class="gr-ref gr-ref-${ref.kind}" title="${esc(ref.name)}">${esc(ref.name)}</span>`)
        .join('')
        + (refs.length > shown.length ? `<span class="gr-ref gr-ref-more">+${refs.length - shown.length}</span>` : '');
      const isHead = refs.some((ref) => ref.kind === 'head');

      /* 节点：普通提交实心，**合并提交空心**（Git Graph / IDEA 同一个约定）——
         一眼能看出"这条提交把两条线收成一条"，不然只能靠数线。 */
      const isMerge = (c.parents || []).length > 1;
      if (isHead) {
        dots.push(`<circle cx="${cx}" cy="${top + cy}" r="7.5" fill="none" stroke="${color(r.laneColor)}" stroke-width="1.4" opacity=".45"/>`);
      }
      dots.push(isMerge
        ? `<circle cx="${cx}" cy="${top + cy}" r="4" fill="var(--panel)" stroke="${color(r.laneColor)}" stroke-width="2.2"/>`
        : `<circle cx="${cx}" cy="${top + cy}" r="4.4" fill="${color(r.laneColor)}" stroke="var(--panel)" stroke-width="2"/>`);

      /* 图形列只留**占位宽**（宽高由覆盖层 SVG 画），文字各列按固定宽度对齐：
         sha 62 / 说明弹性 / 胶囊紧随说明 / 作者 108 / 日期 78 右对齐 —— Git Graph 的列形。 */
      items.push(`<div class="gr-log-row" title="${esc(c.sha)} ${esc(c.subject)}">
        <span class="gr-log-graph" style="width:${gw}px"></span>
        <span class="gr-log-sha">${esc(c.sha)}</span>
        <span class="gr-log-sub">${esc(c.subject)}</span>
        ${chips ? `<span class="gr-log-refs">${chips}</span>` : ''}
        <span class="gr-log-gap"></span>
        <span class="gr-log-who">${esc(c.author)}</span>
        <span class="gr-log-date">${esc(String(c.date ?? '').slice(5, 16))}</span>
      </div>`);
    });

    return `<div class="gr-log-wrap">
      <svg class="gr-log-lines" width="${gw}" height="${totalH}" viewBox="0 0 ${gw} ${totalH}" aria-hidden="true">${lines.join('')}${dots.join('')}</svg>
      <div class="gr-log-rows">${items.join('')}</div>
    </div>`;
  }

  /* 历史的翻页状态与常量在模块顶层（见文件前部"历史卡的状态"一段）——
     放在这里会被 fillLog 提前访问到，就是暂时性死区。 */

  async function fillLog(repo) {
    const box = $('grLog');
    if (!box) return;
    // 换仓库回到首档：上一个仓库"已经加载到 900 条"不该套到新仓库上
    if (logRepoId !== repo.id) { logRepoId = repo.id; logLimit = LOG_PAGE; }
    try {
      const d = await api(`/api/git/repos/${encodeURIComponent(repo.id)}/log?limit=${logLimit}`);
      if (!box.isConnected) return;
      if (!d.commits?.length) {
        box.innerHTML = `<div class="sk-blank">${esc(d.note || '还没有提交')}</div>`;
        return;
      }
      /* more 由服务端多拉一条算出来 —— 不确定就不摆按钮，点了没反应比没有按钮更糟 */
      const hasMore = d.more && logLimit < LOG_PAGE_MAX;
      box.innerHTML = renderLogGraph(d.commits)
        + (hasMore ? `<div class="gr-log-more"><button type="button" class="mini" id="grLogMore">加载更多（已显示 ${d.commits.length} 条）</button></div>` : '');
      const more = box.querySelector('#grLogMore');
      if (more) {
        more.onclick = () => {
          if (more.disabled) return;          // 连点两下别变成 +600
          more.disabled = true;
          logLimit = Math.min(logLimit + LOG_PAGE, LOG_PAGE_MAX);
          fillLog(repo);
        };
      }
    } catch (e) {
      if (box.isConnected) box.innerHTML = `<div class="sk-blank">读不到提交记录：${esc(e.message)}</div>`;
    }
  }

  // 「从 GitHub 添加」那张清单已经收进弹窗了（openGitPickDialog），页面上不再常驻一块。
}



/* ---------------------------------------------------------------- 建 PR / 合并 PR（2026-10-25） */

/**
 * 「建 PR」弹窗（2026-10-25；2026-10-27 瘦成纯表单）：把本地改动收成一个提交、推一条新分支、开一个 PR。
 *
 * 原来这颗弹窗下半屏还列着"开着的 PR"顺带让人合并 —— 2026-10-27 用户要求 PR 独立成区域后，
 * 那半屏搬去了详情页的「拉取请求」区（建完立刻在下面出现，合完立刻消失），所以这里只剩表单。
 *
 * 为什么提交这一步必须由平台做、不给员工挂个"会建 PR 的技能"（2026-10-25 用户问过有没有现成的）：
 *   · 令牌只在服务端 —— `agentEnv()` 把 `GIT_*`/`GH_TOKEN` 全清了（2026-10-17 事故后的规矩），
 *     让员工拿 `gh`/MCP 建 PR 等于把凭据发回去，还绕开合并四闸与 `tools/check-pr.mjs`；
 *   · 推上去收不回来 —— 所以这里三道闸摆在界面上：只往**新分支**提（不碰 base）、
 *     看着像凭据的文件先拦一次（`.env` / 私钥 / `*token*`，`.env.example` 那类放过）、
 *     推不上去**绝不强推**（远端同名分支多半是别人的活）。
 *   沿用上游技能的**交互**（收尾分支先确认 base、别默认强推），不是它的实现。
 *
 * 状态显示只读本地 git（`/changes` 不联网），点开就该有反应；建完 `onDone` 让宿主整页重画。
 */
export function openRepoPrDialog(repo, onDone) {
  /*
   * 这颗弹窗里的控件全靠 id 定位（`$('prTitle')` 这种）。同一个仓库连点两次「建 PR」
   * 会留下面板里第一颗还没关的弹窗，那份 id 也还在 DOM 里 —— id 查询只回第一个，
   * 人就会在**看不见的那一份**上敲字。所以开窗前先把旧的收掉。
   */
  document.getElementById('repoPrDlg')?.close();
  const dlg = document.createElement('dialog');
  dlg.id = 'repoPrDlg';
  /* 尺寸全交给 style.css 的 dialog#repoPrDlg（660 × min(720px, 92vh) 定高）：
     这里再写 inline 宽高的话会压过那条规则，两边改一处忘一处。 */
  /*
   * 2026-11-24 重排（用户圈图连提三条）：
   *   · 目录地址不摆了（页面顶部已经选着仓库，没必要在弹窗里重复一遍）；
   *   · 「自动填充」从标题行挪到底部动作条，紧挨「建 PR」左边；
   *   · 底部「关闭」删掉 —— 右上角 wireDialogHead 造的 × 已经是关闭入口。
   * 内容仍是「先写什么 → 再往哪推」：标题、描述在前，base 在后；推送与建 PR 拆开。
   * 控件 id（prTitle/prBody/prBase/prFillBtn/prSubmit）不变；草稿开关按用户要求去掉，
   * 建出来就是正式 PR（`draft:false` 写死）。行为契约不变：
   * 「建 PR」不标 type="button"（回车即提交），其余钮必须标。
   */
  dlg.innerHTML = `
    <form method="dialog">
      <b>新建PR</b>

      <div id="prState"><div class="sk-blank">读工作区…</div></div>

      <div id="prForm" hidden>
        <label>PR 标题</label>
        <input id="prTitle" placeholder="一句话说清这个 PR 干了什么" autocomplete="off" />
        <label>PR 描述</label>
        <textarea id="prBody" rows="3" placeholder="改了什么 + 怎么验的；没跑过验证就写「未验证」—— 别写「安全」「已修复」"></textarea>
        <label>合进哪个分支</label>
        <input id="prBase" autocomplete="off" />
      </div>

      <div class="dlg-actions">
        <button type="button" class="btn-sm" id="prFillBtn" title="按这条分支领先 base 的提交，自动填标题和描述">自动填充</button>
        <button class="primary" id="prSubmit" disabled>建 PR</button>
      </div>
    </form>`;
  document.body.append(dlg);
  wireDialogHead(dlg.querySelector('form'));
  dlg.addEventListener('close', () => dlg.remove());
  dlg.showModal();

  /*
   * 「推送并建 PR」是这颗弹窗唯一的动作按钮（不标 type="button"）：
   * 人敲完标题按回车就该走推送 —— 这是 `app.mjs:115-130` 那套约定的另一半，
   * 也是为什么「换一个」「自动填充」这些**必须**标 type="button"（否则回车会点到它们身上）。
   * handler 里 preventDefault，不然 `method="dialog"` 会把窗关掉、失败后就看不到原因了。
   */
  const setErr = (msg) => {
    const box = $('prErrPop');
    if (box) box.textContent = msg;
  };

  /* ---------------- 上半屏：本地工作区（不联网，点下去就该有反应） ---------------- */
  let state = null;
  const paintState = () => {
    const box = $('prState');
    // 异步回来时弹窗可能已经被关掉（节点都没了）—— 摸下去只会抛一个和真实问题无关的错
    if (!box || !state) return;
    if (!state.hasRemote) {
      box.innerHTML = `<div class="sk-blank">这个目录没有 origin —— 手动接入的本地克隆要先把 origin 指回 GitHub，不然推不上去。</div>`;
      $('prSubmit').disabled = true;
      return;
    }
    if (state.detached) {
      box.innerHTML = `<div class="sk-blank">当前不在任何分支上（detached HEAD）—— 先在那个目录 <code>git checkout</code> 回一个分支再来。</div>`;
      $('prSubmit').disabled = true;
      return;
    }
    /* 2026-11-24：四枚状态 chip 和提交清单都已撤掉，这里只留挡住建 PR 的告警；
       分支/base/推送状态分别由页面标题选择器、下方输入框、「提交 / 推送」卡承载。 */
    box.innerHTML = `
      ${state.canPr ? '' : '<div class="pr-warn">当前分支没有领先 base 的提交 —— 没有东西可以进 PR：先在「提交」里提交，再来建。</div>'}
      ${state.canPr && !state.canPrNow ? '<div class="pr-warn">这条分支还有没推送的提交 —— 建不了 PR。先关掉这个窗，在「提交」卡的推送区点「推送」，推完再回来。</div>' : ''}`;
    const form = $('prForm');
    form.hidden = !state.canPrNow;
    $('prSubmit').disabled = !state.canPrNow;
    if (!$('prBase').value) $('prBase').value = state.base ?? '';
  };

  api(`/api/git/repos/${encodeURIComponent(repo.id)}/changes`)
    .then((d) => {
      state = d.state;
      paintState();
    })
    .catch((e) => {
      const box = $('prState');
      if (!box) return; // 弹窗已关
      box.innerHTML = `<div class="sk-blank">读不到工作区：${esc(e.message)}</div>`;
    });

  /* 自动填充（2026-10-29）：标题、描述一起填。框里已经有字就先问一句；
     填完焦点落在标题上，人顺着往下检查——自动填的是草稿，不是结论。 */
  $('prFillBtn')?.addEventListener('click', async (e) => {
    e.preventDefault();
    const btn = $('prFillBtn');
    if (!btn || btn.disabled) return;
    if ((($('prTitle').value ?? '').trim() || ($('prBody').value ?? '').trim())
      && !(await confirmDo('标题或描述已经有字了，用自动填充的覆盖掉？', { ok: '覆盖' }))) return;
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = '填充中…';
    try {
      const r = await post(`/api/git/repos/${encodeURIComponent(repo.id)}/suggest-pr`, {});
      if (!r || (!r.title && !r.body)) { toast('没有可填的东西：工作区干净、分支也不领先 base', 'error'); return; }
      if (r.title) $('prTitle').value = r.title;
      if (r.body) $('prBody').value = r.body;
      if (r.source === 'rule') toast(`模型没参与，这是按提交记录推的摘要草稿，发送前过一遍：${r.note ?? ''}`);
      $('prTitle').focus();
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      if ($('prFillBtn')) { btn.disabled = false; btn.textContent = label; }
    }
  });

  /* ---------------- 提交（唯一的提交按钮；下半屏的 PR 列表 2026-10-27 已搬去详情页 PR 区） ---------------- */
  $('prSubmit')?.addEventListener('click', async (e) => {
    e.preventDefault();
    const title = $('prTitle').value.trim();
    if (!title) return toast('标题写一句 —— PR 标题是别人（和三个月后的你）唯一会看到的那句话');
    const btn = $('prSubmit');
    btn.disabled = true;
    btn.textContent = '建 PR 中…';
    try {
      const r = await api(`/api/git/repos/${encodeURIComponent(repo.id)}/prs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title,
          body: $('prBody').value,
          base: $('prBase').value.trim() || null,
          draft: false,
        }),
      });
      toast(r.created ? `PR #${r.pr.number} 建好了：${r.pr.url}` : `这个分支已经有一个 open PR：#${r.pr.number}（没新建）`);
      /*
       * 建完就关窗 + 整页重画（2026-10-27）：PR 现在常驻在详情的「拉取请求」区，
       * 新 PR 应该立刻出现在那张清单上；留着一颗停在「建 PR 中…」的弹窗只会让人以为卡死。
       */
      dlg.close();
      if (onDone) await onDone();
    } catch (err) {
      btn.disabled = false;
      btn.textContent = '建 PR';
      // 失败原话摆在这一屏上（不弹走了事）：这一步多半是"权限没勾"或"分支撞名"，人要照着改
      setErr(String(err.message ?? err));
      toast(err.message, 'error');
    }
  });

  // 失败原因就近显示（不在页面上乱弹）：在提交按钮上面补一小段红字
  const errWrap = document.createElement('div');
  errWrap.id = 'prErrPop';
  errWrap.className = 'counter left';
  errWrap.style.color = 'var(--bad)';
  dlg.querySelector('.dlg-actions')?.before(errWrap);
}



/* ---------------------------------------------------------------- 定时任务 */

/**
 * 定时任务页（2026-10-17，入口在**工作台** —— 跟项目/任务看板/流程并列）。
 *
 * 以前挂在「设置」里，但它不是"配置"，是"让谁到点去干活"：跟看板同一类东西。
 * 放在设置里还有个副作用 —— 人得先想到"去设置找"，才找得到。
 */

/* ------------------------------------------------------------ 定时任务 · 查询条件 */

/*
 * 定时任务页的查询条件（2026-12-05 用户："加搜索条件，你设计一下"）。
 *
 * 跟任务列表那排是**同一套外观和手感**（`.tl-q` + createCombo，见 projects.mjs 那一节），
 * 但值是各自一份（`S.schQuery`）：两张表能查的维度不一样 —— 任务查状态 / 执行人，
 * 定时任务该查的是**启停 / 归属项目 / 上次结果**（这一页最常被问的就是"哪几条没跑成"）。
 *
 * 从项目主页进来时 `openSchedules({ projectId })` 把它灌进 `project` 这一格：
 * 原来页面上另有一枚「只看：X ×」胶囊，跟这里的项目下拉是同一件事做两遍 —— 2026-12-05 撤掉，
 * 只留一个筛子（两个都留着，清了一个另一个还在偷偷过滤，人只会觉得"数据丢了"）。
 */
function schQueryState() {
  if (!S.schQuery) S.schQuery = { q: '', status: '', project: '', result: '' };
  return S.schQuery;
}

/** 有没有在查（「清除」的显隐、空态用哪句话都按它） */
function schQueryActive() {
  const q = schQueryState();
  return !!(String(q.q ?? '').trim() || q.status || q.project || q.result);
}

/**
 * 选项从**当前这批任务**现取（跟任务列表同一条纪律）：项目随数据长，写死表迟早漏。
 * 三档即使 0 条也列出来并带张数 —— "上次失败 0"本身就是答案，比不显示更让人放心。
 * 「未归属」永远排最后（按条数排会让顺序随数据飘）。
 */
function schQueryOptions(jobs, projectNameOf) {
  let on = 0;
  let off = 0;
  const projs = new Map(); // id -> { name, count }
  let ok = 0;
  let fail = 0;
  let never = 0;
  for (const j of jobs) {
    if (j.enabled) on += 1; else off += 1;
    const pid = String(j.config?.projectId ?? '');
    const cur = projs.get(pid);
    if (cur) cur.count += 1;
    else projs.set(pid, { name: pid ? (projectNameOf(pid) || '（未命名项目）') : '未归属', count: 1 });
    if (!j.lastStatus) never += 1;
    else if (j.lastStatus === 'ok') ok += 1;
    else fail += 1;
  }
  const projects = [...projs]
    .map(([id, o]) => ({ id, name: o.name, count: o.count }))
    .sort((a, b) => {
      if (!a.id !== !b.id) return a.id ? -1 : 1; // 未归属垫底
      return a.name.localeCompare(b.name, 'zh');
    });
  return {
    statuses: [
      { id: 'on', name: '已启用', count: on },
      { id: 'off', name: '已停用', count: off },
    ],
    projects,
    results: [
      { id: 'ok', name: '上次成功', count: ok },
      { id: 'fail', name: '上次失败', count: fail },
      { id: 'never', name: '还没跑过', count: never },
    ],
  };
}

/** 记着的值若已不在选项里（那条任务删了 / 换了库）就当没设 —— 否则会画出一个不存在的勾 */
function schQuerySanitize(opts) {
  const q = schQueryState();
  if (q.status && !opts.statuses.some((o) => o.id === q.status)) q.status = '';
  if (q.project && !opts.projects.some((o) => o.id === q.project)) q.project = '';
  if (q.result && !opts.results.some((o) => o.id === q.result)) q.result = '';
}

/**
 * 按条件过一遍任务：**不同条件之间是"且"**。
 * 关键词认任务名、交代的话（`lead` 里含"交给谁 / 在哪个项目"）、动作名、项目名 ——
 * 卡片上看得见的都该搜得到；把节拍也算进去会搜出"行里根本没写的东西"，反而让人猜。
 */
function schQueryRows(jobs, opts, actionLabelOf, projectNameOf) {
  const q = schQueryState();
  const kw = String(q.q ?? '').trim().toLowerCase();
  const status = opts.statuses.some((o) => o.id === q.status) ? q.status : '';
  const project = opts.projects.some((o) => o.id === q.project) ? q.project : '';
  const result = opts.results.some((o) => o.id === q.result) ? q.result : '';
  return jobs.filter((j) => {
    if (status === 'on' && !j.enabled) return false;
    if (status === 'off' && j.enabled) return false;
    if (project && String(j.config?.projectId ?? '') !== project) return false;
    if (result === 'ok' && j.lastStatus !== 'ok') return false;
    if (result === 'fail' && (!j.lastStatus || j.lastStatus === 'ok')) return false;
    if (result === 'never' && j.lastStatus) return false;
    if (kw) {
      const hay = [j.name, j.lead, actionLabelOf(j.action), projectNameOf(j.config?.projectId)]
        .map((x) => String(x ?? ''))
        .join('\n')
        .toLowerCase();
      if (!hay.includes(kw)) return false;
    }
    return true;
  });
}

/*
 * 定时任务页的上一层 = 工作台宫格。页内那颗 ‹ 与**系统返回键**共用这一个函数
 * （navstack.mjs 的 registerUp，2026-11-11）：两处若各写一份，早晚会漂成两个去处。
 */
const schBackToWorkbench = () => setNav('plugins');
registerUp('schedules', schBackToWorkbench);
/* 其余两处下钻（2026-11-11）：代码托管回宫格（面包屑 工作台 › 代码托管 同款）；
   技能详情回「设置 › 技能」清单（编辑器页头面包屑 to:'skills' 同一个去处）。 */
registerUp('codeRepos', () => setNav('plugins'));
registerUp('skill', () => void openSettings('skills'));

/**
 * 定时任务页。
 *
 * `projectId` 是从哪儿点进来的上下文（2026-12-04 起）：项目主页的「定时任务」卡跳过来时
 * 要能一眼看到"这个项目自己的几条"，落在全量清单里让他自己去找等于没跳。
 * 2026-12-05 起它写成页头查询条里的「项目」那一格（不再是页内一枚独立胶囊），
 * 归属字段本来就存在（`config.projectId`，team-task 必填、别的动作可空）——
 * 纯前端内存过滤，改一下那个下拉就回到全量。
 * **未关联任何项目的任务只在「未归属」这一项里**（任何项目都筛不到它，这是刻意的）。
 * `projectName` 参数已不用（查询条自己按 `S.projects` 查名字），保留是为了不惊动调用方。
 */
export async function openSchedules({ projectId = null, projectName = null } = {}) {
  setRoute('schedules');
  // 它是工作台里的页面，不是插件也不是某个项目的看板 —— 清掉那几条路，
  // 否则刷新时会被它们抢走（项目列表 / 全局面板各自都有"恢复位置"的优先级）
  S.plugin = null;
  S.projectList = false;
  S.projectId = null;
  S.boardAll = false;
  /*
   * 查询条件在这里**只初始化一次**（2026-12-05）：从项目主页进来时把它的项目灌进
   * 「项目」那一格，从宫格进来就是空的（全量）。页面内部的刷新（跑一次、拨开关）不重置 ——
   * 那些是重画 renderSchedules，读的是同一份 `S.schQuery`。
   */
  S.schQuery = { q: '', status: '', project: projectId ?? '', result: '' };
  savePlace();
  $('pluginView').classList.remove('kb-page'); // 列表页按普通长页面滚
  // 玻璃顶栏（body.no-list .detail-head）是整页视图的底座：宫格进来时多半已经带着，
  // 刷新恢复这条路不一定 —— 自己补上，别让顶栏掉回列表页那种面包屑形态
  document.body.classList.add('no-list');
  showView('plugin');
  await renderSchedules();
}



/**
 * 定时任务列表。
 *
 * 一屏只回答三个问题：**有哪些任务、多久跑一次、上次跑成没跑成。**
 * 节拍（间隔）与开关都在这张卡上，不在代码里 —— 所以"什么时候巡检 PR"是配置项，不是发版项。
 *
 * 结果那一行必须显示**原话**（成功是结论，失败是原因）：定时任务最怕的就是"它好像没跑"，
 * 而人无从判断。真话写在行上，比藏在日志里强。
 */
export async function renderSchedules() {
  const view = $('pluginView');
  view.innerHTML = '<div class="empty" style="padding:24px 4px">读取中…</div>';
  let data;
  try {
    data = await api('/api/schedules');
  } catch (e) {
    view.innerHTML = `<div class="empty" style="padding:24px 4px">取不到：${esc(e.message)}</div>`;
    return;
  }
  const allJobs = data.jobs ?? [];
  /*
   * 项目名（2026-12-05）：卡上要能一眼看出"这条挂在哪个项目"——
   * 原来只有 `lead` 那句描述里夹着项目名，扫一串卡片时看不见。
   * 项目清单一般已随应用加载过（S.projects），没有才拉一次；拉不到就退回不显示名字。
   */
  if (!(S.projects ?? []).length) {
    try {
      S.projects = (await api('/api/projects')).projects ?? [];
    } catch { /* 拿不到就不显示项目名，不影响这一页 */ }
  }
  const projectNameOf = (id) => (S.projects ?? []).find((p) => p.id === id)?.name ?? '';
  /*
   * 查询条件（2026-12-05，用户："加搜索条件"）。
   * 选项从**全量**现取（项目下拉要能看见所有项目，哪怕当前筛在一个项目里）；
   * 记着的值若已不存在（那条任务删了）先当没设 —— 否则会画出一个不存在的勾。
   */
  const qOpts = schQueryOptions(allJobs, projectNameOf);
  schQuerySanitize(qOpts);
  // 列表里要写清"它到底要干什么、在哪个项目里干" —— 那句话由**动作自己**拼好下发（`lead`），
  // 卡片不再按字段名猜（加第二个通用动作时那段 if 就得重写）。
  const actionOf = (id) => (data.actions ?? []).find((a) => a.id === id);
  /* 上次执行时间是 UTC 存的（`nowIso()`），必须过 `dtMin` 换成本机时区 ——
     2026-12-04 用户实报「慢了 8 小时」，就是这里原来直接切字符串切出了 UTC 钟点。 */
  const when = (iso) => dtMin(iso) || '还没跑过';

  const resultOf = (j) => {
    if (!j.lastStatus) return '<span class="dim">还没跑过</span>';
    if (j.lastStatus === 'ok') return `<span style="color:var(--ok)">✓</span> ${esc(j.lastSummary || '完成')}`;
    return `<span style="color:var(--bad)">✗</span> ${esc(j.lastError || '失败了（没有原因）')}`;
  };

  const card = (j) => {
    // 「交给数字员工」/「交给流程」这类任务，卡上最该看到的是**它到底要干什么**，不是动作名 ——
    // 五条任务都写着「交给数字员工」等于没写。所以服务端把这句话拼好（动作自己的 describe），
    // 这里照抄；老数据没有 lead 就不写这一行。
    const lead = String(j.lead ?? '').trim();
    /* 卡片形态（2026-10-20 用户要求"做成卡片"）：整行横条改成一格一格的卡。
       结构：第一行 名字+状态 → 第二行 要干什么+节拍 → 第三行 上次结果（原话）→ 底部动作。
       margin-top:auto 把动作压到卡底，多张卡并排时按钮齐平。 */
    return `
    <article class="sch-card" data-sch-card="${esc(j.id)}">
      <div class="sch-card-top">
        <b>${esc(j.name)}</b>
        <span class="pill">${esc(actionOf(j.action)?.label ?? j.action)}</span>
        ${j.config?.projectId && projectNameOf(j.config.projectId) ? `<span class="pill" title="关联项目：${esc(projectNameOf(j.config.projectId))}">${esc(projectNameOf(j.config.projectId))}</span>` : ''}
        ${j.ownedByRepo ? `<span class="pill" title="节拍跟着仓库走：工作台 › 代码托管 › 仓库设置">随仓库</span>` : ''}
        ${(j.repeat === 'once' && j.lastStatus === 'ok') ? '<span class="pill" style="color:var(--ok)">已完成</span>' : ''}
        ${j.running ? '<span class="pill" style="color:var(--warn)">在跑</span>' : ''}
        <!-- 动作在**右上角**（2026-10-20 用户照参考截图要求）：启停开关在最右，跟名字同一行。
             三颗动作是**图标按钮**（同日用户："这三个改成图标按钮"）：文字版三块边框比任务名还重，
             图标 + 提示就够；删除那颗常态红，危险操作不用 hover 才认得出。
             提示走自建 data-tip（2026-10-20 用户："提示框改成圆角"）：原生 title 的方角改不了，
             aria-label 留着给读屏 —— 两个一起写会冒双重提示 -->
        <div class="sch-acts">
          <button class="sch-ic" data-sch-run="${esc(j.id)}" data-tip="立即执行" aria-label="立即执行">${ICON_PLAY}</button>
          <button class="sch-ic" data-sch-edit="${esc(j.id)}" data-tip="编辑" aria-label="编辑">${ICON_EDIT}</button>
          <button class="sch-ic danger" data-sch-del="${esc(j.id)}" data-tip="删除" aria-label="删除">${ICON_TRASH}</button>
          <!-- 启停是**开关**不是按钮：开关本身就是状态，卡上不再多挂「已停用」胶囊。
               提示**只说当前状态**（2026-10-20 用户定）：写成「点击后怎样」会被读成现状，
               状态 + 动作混在一起也嫌长。点了会怎样，开关本身就是答案 -->
          <label class="switch sm" data-tip="${j.enabled ? '已启用（到点就跑）' : '已停用（到点也不跑）'}">
            <input type="checkbox" data-sch-toggle="${esc(j.id)}" ${j.enabled ? 'checked' : ''} /><span></span>
          </label>
        </div>
      </div>
      ${lead ? `<div class="sch-desc">${esc(lead)}</div>` : ''}
      ${
        j.ownedByRepo
          ? `<div class="sch-desc dim">这条巡检跟着仓库「${esc(j.ownedByRepo)}」走 —— 节拍在「工作台 › 代码托管 › 仓库设置」里改</div>`
          : ''
      }
      ${
        /* 结果原话独占一行（2026-10-20 用户："上次执行时间放右下角"）：
           原来时间和结果拼在底行右侧，结果一长整行被占满、时间就吊在中间。
           拆开后底行只剩「节拍（左）+ 上次时间（右）」，两个都短，一行放得下 */
        j.lastStatus ? `<div class="sch-result">${resultOf(j)}</div>` : ''
      }
      <!-- 底行：定时方式在左下角，上次执行时间在**右下角** -->
      <div class="sch-foot">
        <span class="sch-when">${esc(j.text ?? `每 ${j.everyMinutes} 分钟`)}</span>
        <span class="sch-last">${j.lastRunAt ? `上次 ${esc(when(j.lastRunAt))}` : '还没跑过'}</span>
      </div>
    </article>`;
  };

  /*
   * 窄屏导航栏照**任务看板**的（2026-11-06 用户："顶部导航栏修改一下，对标任务面板的"）：
   * 三槽 —— 左 ‹ 返回工作台 / 居中「定时任务」/ 右 ＋ 新建。面包屑（工作台 › 定时任务）
   * 与胶囊「＋ 新建任务」撤掉：进 App 不进网页，这是看板定稿的规矩（projects.mjs §21）。
   * 桌面（>900）一行不动，照旧 headRow + 面包屑。
   */
  const narrowHead = document.body.classList.contains('mb-narrow')
    ? `<div class="detail-head kb-l-head">
        <button type="button" class="kb-l-navbtn back" data-sch-back aria-label="返回工作台">${KB_ICON_BACK}</button>
        <h1 class="kb-l-navtitle">定时任务</h1>
        <button type="button" class="kb-l-navbtn add" id="schNew" aria-label="新建任务">${KB_ICON_PLUS}</button>
      </div>`
    : headRow(
        breadcrumb([{ label: '工作台', to: 'workbench' }, { label: '定时任务' }]),
        '<button class="primary" id="schNew">＋ 新建任务</button>',
      );
  /*
   * 页头下面就是**查询条**（2026-12-05 用户："加搜索条件，你设计一下"）。
   * 原来这里是一行「任务 4 个」，现在它的位置让给查询条 —— 张数没有丢，
   * 挪到这一排的最右端（"共 4 个"，查了就是"显示 2 / 共 4 个"），
   * 与任务列表的脚注同一条口径：**两头都报**，查过之后人得知道筛掉了多少。
   *
   * 卡片区单独包一层 #schList：打字/换下拉只重画它（和右边那行计数），
   * 查询条自己不重画 —— 整条重写会把焦点、光标、下拉展开态一起炸掉（同 tasks 列表的教训）。
   */
  view.innerHTML = `
    ${narrowHead}
    <div class="detail-body">
      <div class="tl-q sch-q" data-sch-q>
        <div class="tl-q-kw">${TL_ICON_SEARCH}
          <input type="search" data-sch-q-kw autocomplete="off" spellcheck="false"
                 aria-label="搜索定时任务" placeholder="搜索任务、交代的话、项目…"
                 value="${esc(schQueryState().q)}" />
        </div>
        <div class="tl-q-sel" data-sch-q-sel="status"></div>
        <div class="tl-q-sel" data-sch-q-sel="project"></div>
        <div class="tl-q-sel" data-sch-q-sel="result"></div>
        <button type="button" class="tl-q-clear" data-sch-q-clear hidden>清除</button>
        <span class="sch-q-note" data-sch-q-note></span>
      </div>
      <div id="schList"></div>
    </div>`;

  /* ---------------- 列表重画（查询条之外的整块） ----------------
   * 卡片上的动作一律 onclick 赋值：卡片会被反复重画，addEventListener 会越积越多。
   */
  const paintCards = (shown) => {
    const list = view.querySelector('#schList');
    if (!list) return;
    if (shown.length) {
      list.innerHTML = `<div class="sch-grid">${shown.map(card).join('')}</div>`;
    } else if (!allJobs.length) {
      /* 一条都没有：只说没有（2026-11-03 用户：原版把四种动作全讲一遍，"太啰嗦"） */
      list.innerHTML = '<div class="sk-blank">还没有定时任务。</div>';
    } else {
      // 有任务但被条件筛空了：必须给出"是筛掉的、不是丢了"和一条退路
      list.innerHTML = `<div class="sk-blank">没有符合条件的定时任务。
        <button type="button" class="mini auto" data-sch-q-clear>清除条件</button></div>`;
    }

    // 搜索框旁边的「清除」+ 空态里那颗，同一个动作
    const clearAll = () => {
      const q = schQueryState();
      q.q = '';
      q.status = '';
      q.project = '';
      q.result = '';
      const input = view.querySelector('[data-sch-q-kw]');
      if (input) input.value = '';
      combos.forEach((c) => c.setValue(''));
      paint();
      input?.focus();
    };
    view.querySelectorAll('[data-sch-q-clear]').forEach((el) => { el.onclick = clearAll; });

    view.querySelectorAll('[data-sch-run]').forEach((el) => {
      el.onclick = async () => {
        const id = el.dataset.schRun;
        if (el.disabled) return; // 按钮变图标后没有「跑中…」文案了，连点两下要自己挡
        el.disabled = true;
        /* 图标按钮没有字可改：在跑的时候让三角换成一圈转的环（.busy 那条 CSS），
           这是「点了、在跑、别急」的唯一可见反馈 —— 少了它，慢任务点下去像没反应 */
        el.classList.add('busy');
        try {
          const r = await api(`/api/schedules/${encodeURIComponent(id)}/run`, { method: 'POST' });
          await renderSchedules(); // 成功就整页重画，busy 态跟着节点一起没了
          toast(r.ok ? `跑完了：${r.summary ?? '完成'}` : `这次没跑成：${r.error ?? '没有原因'}`);
        } catch (e) {
          el.disabled = false;
          el.classList.remove('busy');
          toast(e.message, 'error');
        }
      };
    });
    view.querySelectorAll('[data-sch-edit]').forEach((el) => {
      el.onclick = () => scheduleDialog(shown.find((j) => j.id === el.dataset.schEdit) ?? null);
    });
    /* 启停开关：点下去就存（不确认），失败要把开关拨回去 —— 否则界面说的和库里存的是两回事 */
    view.querySelectorAll('[data-sch-toggle]').forEach((el) => {
      el.onchange = async () => {
        const j = shown.find((x) => x.id === el.dataset.schToggle);
        if (!j) return;
        try {
          await api(`/api/schedules/${encodeURIComponent(j.id)}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ enabled: el.checked }),
          });
          await renderSchedules();
        } catch (e) {
          el.checked = !el.checked; // 拨回去
          toast(e.message, 'error');
        }
      };
    });
    view.querySelectorAll('[data-sch-del]').forEach((el) => {
      el.onclick = async () => {
        if (!(await confirmDo('删掉这个定时任务？（已经写在看板上的卡不会删）'))) return;
        try {
          await api(`/api/schedules/${encodeURIComponent(el.dataset.schDel)}`, { method: 'DELETE' });
          await renderSchedules();
        } catch (e) {
          toast(e.message, 'error');
        }
      };
    });

    /*
     * 手机：点卡片进详情（2026-11-06 用户拍板）。卡上那三颗图标在 ≤600 的 CSS 里已经藏了，
     * 动作全搬进详情页；开关是例外 —— 高频、二元、改完就想立刻看见，留在卡上。
     * 桌面（>600）不接这条路：那块仍是 hover 显形的三颗图标，鼠标流程没变。
     */
    if (window.matchMedia('(max-width: 600px)').matches) {
      view.querySelectorAll('[data-sch-card]').forEach((el) => {
        el.addEventListener('click', (e) => {
          if (e.target.closest('.switch, .sch-ic')) return;   // 拨开关 / 桌面残留的图标不吃这一下
          const j = shown.find((x) => x.id === el.dataset.schCard);
          if (j) schOpenJobDetail(j, { actions: data.actions ?? [] });
        });
      });
    }
  };

  const paint = () => {
    const shown = schQueryRows(allJobs, qOpts, (id) => actionOf(id)?.label ?? id, projectNameOf);
    paintCards(shown);
    const note = view.querySelector('[data-sch-q-note]');
    if (note) note.textContent = schQueryActive() ? `显示 ${shown.length} / 共 ${allJobs.length} 个` : `共 ${allJobs.length} 个`;
    const clearBtn = view.querySelector('[data-sch-q-clear]');
    if (clearBtn) clearBtn.hidden = !schQueryActive();
  };

  /* 三个下拉：全站那套 createCombo（原生 <select> 的浮层高度不可控）。
   * 每颗第一项「全部…」= 清掉这一维 —— 没有它就只能靠「清除」把四个条件一起抹掉。 */
  const combos = [];
  const input = view.querySelector('[data-sch-q-kw]');
  const defs = [
    { key: 'status', field: 'status', all: '全部状态', items: qOpts.statuses, search: false },
    { key: 'project', field: 'project', all: '全部项目', items: qOpts.projects, search: true },
    { key: 'result', field: 'result', all: '全部结果', items: qOpts.results, search: false },
  ];
  for (const d of defs) {
    const host = view.querySelector(`[data-sch-q-sel="${d.key}"]`);
    if (!host) continue;
    combos.push(
      createCombo({
        mount: host,
        items: [
          { id: '', label: d.all },
          // 张数写在右边：选之前就知道这一选会剩几条（"上次失败 1"这种一眼就是问题）
          ...d.items.map((o) => ({ id: o.id, label: o.name, hint: String(o.count) })),
        ],
        value: schQueryState()[d.field] ?? '',
        search: d.search,
        placeholder: d.search ? '搜索项目…' : '搜…',
        onChange: (id) => {
          schQueryState()[d.field] = id || '';
          paint();
        },
      }),
    );
  }
  input?.addEventListener('input', () => {
    schQueryState().q = input.value;
    paint();
  });

  // 返回只有一层含义（与看板同一口径）：定时任务 → 工作台
  view.querySelector('[data-sch-back]')?.addEventListener('click', schBackToWorkbench);
  /* 新建时把查询条里选着的项目带上（2026-12-05）：这一页正筛在某个项目上，
     在这儿建的任务自然也属于它 —— 不带的话，人得自己回弹窗里再选一次，忘了就挂成全局的。 */
  $('schNew')?.addEventListener('click', () => {
    const pid = schQueryState().project;
    scheduleDialog(null, pid ? { projectId: pid } : {});
  });
  paint();

}



/**
 * 「重复」右边那块动态字段（对齐 WorkBuddy 定时任务的弹窗）：
 * 不是竖着堆「标签 + 控件」，而是**横排的框** —— 每个框自带前缀（「时间：」「日期：」），
 * 跟原生控件拼在同一个边框里。间隔 → 间隔分钟；单次 → 日期时间；每天 → 时间；
 * 每周/每双周 → 星期 + 时间；每月 → 日期 + 时间；每年 → 月份 + 日期 + 时间。
 */
export function schRepeatBody(mode, job, min) {
  /*
   * ⚠️ 用 `<span>` 而不是 `<label>`：这些框里现在装的是 `.combo` 组件，而 label 会把
   * 「框内任意位置」的点击**转发给框里的第一个控件** —— 点下拉里的某一项时，
   * 转发的那一下会把刚收起的浮层又打开一次（看着像"选了又弹回去"）。span 没有这个行为。
   */
  const box = (k, inner) => `<span class="dlg-box"><span class="dlg-box-k">${k}</span>${inner}</span>`;
  const time = /^([01]\d|2[0-3]):[0-5]\d$/.test(job?.atTime ?? '') ? job.atTime : '09:00';
  const timeBox = box('时间：', `<input id="schAt" type="time" value="${esc(time)}" />`);
  if (mode === 'interval') {
    return box('间隔：', `<input id="schEvery" type="number" min="${min}" step="1" value="${job?.everyMinutes ?? 30}" /><span class="dlg-box-u">分钟</span>`);
  }
  if (mode === 'once') {
    let v = '';
    const ts = Date.parse(job?.runAt ?? '');
    if (Number.isFinite(ts)) {
      const d = new Date(ts);
      const p = (n) => String(n).padStart(2, '0');
      v = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
    }
    /* 原生 datetime-local 换成自建选择器（2026-10-20 用户："跑到弹窗外面了"）：
       那个日历是浏览器画的、位置改不了。值仍走同名 hidden input ——
       保存那段代码（$('schRunAt').value）一行都不用动，取值格式也一样。 */
    return box('时间：', `<input id="schRunAt" type="hidden" value="${esc(v)}" /><span class="dlg-combo" id="schDtMount"></span>`);
  }
  if (mode === 'daily') return timeBox;
  const wd = Number.isInteger(job?.weekday) ? job.weekday : 1;
  if (mode === 'weekly' || mode === 'biweekly') {
    // 下拉只留挂载点，控件由 mountSchRepeatCombos() 装（全站 .combo 公共组件）
    return box('星期：', '<span class="dlg-combo" id="schWdMount"></span>') + timeBox;
  }
  const dom = Number.isInteger(job?.dayOfMonth) ? job.dayOfMonth : 1;
  const domBox = box('日期：', `<input id="schDom" type="number" min="1" max="31" step="1" value="${dom}" /><span class="dlg-box-u">号</span>`);
  if (mode === 'monthly') return domBox + timeBox;
  const mo = Number.isInteger(job?.month) ? job.month : 1;
  const moBox = box('月份：', '<span class="dlg-combo" id="schMoMount"></span>');
  return moBox + domBox + timeBox;
}



/**
 * 重复那一排里的两个下拉（星期 / 月份）—— 同样是 `.combo` 公共组件。
 * 它们在弹窗**最下面**，一律 `up`（往上弹），否则开出来就被窗口底边切掉。
 * 返回 `{ wd, mo }`，读值走它们；当前模式没有的那颗是 null。
 */
export function mountSchRepeatCombos(mode, job) {
  const wdMount = $('schWdMount');
  const moMount = $('schMoMount');
  const dtMount = $('schDtMount'); // 「单次」的日期时间（自建选择器，见 createDateTimePick）
  const out = { wd: null, mo: null };
  if (wdMount) {
    const cur = String(Number.isInteger(job?.weekday) ? job.weekday : 1);
    out.wd = createCombo({
      mount: wdMount,
      items: '日一二三四五六'.split('').map((c, i) => ({ id: String(i), label: `星期${c}` })),
      value: cur,
    });
    out.wd.el.classList.add('up');
  }
  if (moMount) {
    const cur = String(Number.isInteger(job?.month) ? job.month : 1);
    out.mo = createCombo({
      mount: moMount,
      items: Array.from({ length: 12 }, (_, i) => ({ id: String(i + 1), label: `${i + 1} 月` })),
      value: cur,
    });
    out.mo.el.classList.add('up');
  }
  if (dtMount) {
    const dt = createDateTimePick({
      mount: dtMount,
      value: $('schRunAt')?.value ?? '',
      // 值写回同名 hidden input —— 保存那段照旧读 $('schRunAt').value，一行不用改
      onChange: (v) => {
        const h = $('schRunAt');
        if (h) h.value = v;
      },
    });
    // 这颗在弹窗右下角：往下开会顶出底边（.up 往上弹）、往左对齐会探出右边（.right 右缘对齐）
    dt.el.classList.add('up', 'right');
  }
  return out;
}



/* ------------------------------------------------ 手机上：重复方式 / 星期 / 月份走底部抽屉

   2026-11-06 用户："新建定时任务的定时器，不要使用下拉，改成使用抽屉。"

   手机那一版（≤600）的重复区不再有 `.combo`：
     · 重复方式 = 一行菜单（值在右、尾巴一颗 ›），点开底部抽屉选 7 种；
     · 星期 / 月份 同一种行 + 同一种抽屉（它们本来就是"一组短选项"）；
     · 间隔 / 日期 / 时间 仍是输入框，但排成同一行语汇（标签在左、值靠右）。
   值的出口没变：仍是 `{ wd, mo }` 两个 `{ value() }`，保存那段一行不用改。 */

/** 手机版重复区：一行一条，标签在左、值靠右（与「交给谁」同一语汇） */
export function schRepeatBodyPhone(mode, job, min) {
  const time = /^([01]\d|2[0-3]):[0-5]\d$/.test(job?.atTime ?? '') ? job.atTime : '09:00';
  const row = (label, inner) => `<div class="sch-pick sch-pick-static"><span class="sch-pick-k">${label}</span>${inner}</div>`;
  /* 「时间」这一行不再用原生 <input type="time">（2026-11-06 用户："每天时，时间的选择方式
     是系统自带的，不好看"）：原生控件在 Android 上弹的是**系统时钟盘** —— 圆角 / 字号 /
     配色 / 遮罩全由系统定，跟这张工作纸是两套皮，还压在页脚主按钮上面，"取消 / 完成"
     根本不在纸里。改成和「重复 / 星期 / 月份」同一个语汇：一行菜单（值靠右 + ›），
     点开是底部抽屉里的时:分转轮。值仍落在同名 hidden input #schAt 上 ——
     保存那段（`$('schAt').value`）一行不用改。

     单次（2026-11-06 二改）也用它 —— 见下面 once 那一支。 */
  const timeRowOf = (t) =>
    `<input id="schAt" type="hidden" value="${esc(t)}" />` +
    `<button type="button" class="sch-pick" id="schTimeRow">
        <span class="sch-pick-k">时间</span>
        <span class="sch-pick-v is-time" id="schTimeVal">${esc(t)}</span><i class="sch-pick-chev" aria-hidden="true"></i>
      </button>`;
  const timeRow = timeRowOf(time);
  if (mode === 'interval') {
    return row(
      '间隔',
      `<input id="schEvery" class="sch-pick-in" type="number" min="${min}" step="1" value="${job?.everyMinutes ?? 30}" /><span class="sch-pick-u">分钟</span>`,
    );
  }
  if (mode === 'once') {
    /* 「单次」原来是**一个**自建日历浮层（.combo + .dt-pop，日期格子 + 两个原生 <select>
       选时分）。2026-11-06 用户："重复方式为单次时，时间也不好看，跟其他的统一"：
       那两个 select 在手机上弹的又是系统滚轮 —— 同一张纸上两套滚轮。
       现在拆成**两行**，与「每月」（日期 + 时间）完全同构：
         · 日期 → 一行菜单，点开抽屉里的月历（点某一天就收）；
         · 时间 → 就是上面那颗时:分转轮。
       值仍拼回 `#schRunAt`（`YYYY-MM-DDTHH:MM`，与 datetime-local 同格式），
       保存那段（`Date.parse($('schRunAt').value)`）一行不用改。 */
    let v = '';
    const ts = Date.parse(job?.runAt ?? '');
    if (Number.isFinite(ts)) {
      const d = new Date(ts);
      const p = (n) => String(n).padStart(2, '0');
      v = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
    }
    const dstr = /^\d{4}-\d{2}-\d{2}$/.test(v.slice(0, 10)) ? v.slice(0, 10) : schTodayStr();
    const tstr = /^([01]\d|2[0-3]):[0-5]\d$/.test(v.slice(11, 16)) ? v.slice(11, 16) : '09:00';
    return (
      `<input id="schRunAt" type="hidden" value="${esc(`${dstr}T${tstr}`)}" />` +
      `<button type="button" class="sch-pick" id="schDateRow">
        <span class="sch-pick-k">日期</span>
        <span class="sch-pick-v" id="schDateVal">${esc(schFmtDate(dstr))}</span><i class="sch-pick-chev" aria-hidden="true"></i>
      </button>` +
      timeRowOf(tstr)
    );
  }
  if (mode === 'daily') return timeRow;
  if (mode === 'weekly' || mode === 'biweekly') {
    return `<button type="button" class="sch-pick" id="schWdRow">
        <span class="sch-pick-k">星期</span>
        <span class="sch-pick-v" id="schWdVal"></span><i class="sch-pick-chev" aria-hidden="true"></i>
      </button>${timeRow}`;
  }
  const dom = Number.isInteger(job?.dayOfMonth) ? job.dayOfMonth : 1;
  const domRow = row(
    '日期',
    `<input id="schDom" class="sch-pick-in" type="number" min="1" max="31" step="1" value="${dom}" /><span class="sch-pick-u">号</span>`,
  );
  if (mode === 'monthly') return domRow + timeRow;
  return `<button type="button" class="sch-pick" id="schMoRow">
      <span class="sch-pick-k">月份</span>
      <span class="sch-pick-v" id="schMoVal"></span><i class="sch-pick-chev" aria-hidden="true"></i>
    </button>${domRow}${timeRow}`;
}

/**
 * 手机版重复区的接线：星期 / 月份 / 日期 / 时间 → 底部抽屉。
 * 返回 `{ wd, mo }`（`{ value() }`），当前模式没有的那颗是 null。
 *
 * 「单次」是**两行一个值**：日期行 + 时间行分别持有自己那段，任一处改动都拼回
 * `#schRunAt`（`YYYY-MM-DDTHH:MM`）—— 保存那段只认这一个 input，不用知道拆成了两行。
 */
export function mountSchRepeatPicks(mode, job) {
  const out = { wd: null, mo: null };
  const runInput = $('schRunAt');
  const once = Boolean($('schDateRow'));
  let dstr = once ? (runInput?.value ?? '').slice(0, 10) || schTodayStr() : '';
  const commitRunAt = () => {
    if (!runInput) return;
    const tv = $('schAt')?.value ?? '09:00';
    runInput.value = `${dstr}T${tv}`;
  };
  const timeRow = $('schTimeRow');
  if (timeRow) {
    let v = $('schAt')?.value ?? '09:00';
    const paint = () => {
      const el = $('schTimeVal');
      if (el) el.textContent = v;
    };
    paint();
    timeRow.onclick = () =>
      schOpenTimeSheet({
        value: v,
        onPick: (nv) => {
          v = nv;
          const h = $('schAt');
          if (h) h.value = nv;   // 值的唯一出口：保存那段照旧读它
          paint();
          commitRunAt();         // 单次：时分是 runAt 的后半段
        },
      });
  }
  const dateRow = $('schDateRow');
  if (dateRow) {
    const paint = () => {
      const el = $('schDateVal');
      if (el) el.textContent = schFmtDate(dstr);
    };
    paint();
    dateRow.onclick = () =>
      schOpenDateSheet({
        value: dstr,
        onPick: (nv) => {
          dstr = nv;
          paint();
          commitRunAt();         // 单次：年月日是 runAt 的前半段
        },
      });
  }
  const wdRow = $('schWdRow');
  if (wdRow) {
    let v = String(Number.isInteger(job?.weekday) ? job.weekday : 1);
    const items = '日一二三四五六'.split('').map((c, i) => ({ id: String(i), label: `星期${c}` }));
    const paint = () => {
      const el = $('schWdVal');
      if (el) el.textContent = items.find((x) => x.id === v)?.label ?? '';
    };
    paint();
    wdRow.onclick = () => schOpenSheet({ title: '星期几', items, value: v, onPick: (nv) => { v = nv; paint(); } });
    out.wd = { value: () => v };
  }
  const moRow = $('schMoRow');
  if (moRow) {
    let v = String(Number.isInteger(job?.month) ? job.month : 1);
    const items = Array.from({ length: 12 }, (_, i) => ({ id: String(i + 1), label: `${i + 1} 月` }));
    const paint = () => {
      const el = $('schMoVal');
      if (el) el.textContent = items.find((x) => x.id === v)?.label ?? '';
    };
    paint();
    moRow.onclick = () => schOpenSheet({ title: '几月', items, value: v, onPick: (nv) => { v = nv; paint(); } });
    out.mo = { value: () => v };
  }
  // 「单次」不再有自建日历浮层（那是桌面的那颗 .combo + .dt-pop，见 mountSchRepeatCombos）
  return out;
}



/** 这几种字段是下拉，值由 .combo 组件持有（不是 DOM 里的原生 <select>） */
export const SCH_COMBO_TYPES = ['repo', 'project', 'persona', 'group', 'flow'];

/**
 * 一个选择字段的选项清单。第一项永远是「留空」那一档 —— 它的文案由动作自己给
 * （`empty`：全部 / 自动 / 选一个人 / 选一个群 / 选一条流程），"可留空"才不是一句空话。
 * 桌面下拉（.combo）与手机选择页（mbOpenPicker）共用这一份，不许各造一套。
 *
 * `group`（2026-11-11 执行方式改版；2026-11-11 起判据换成岗位权限）只列**群助手能承接
 * 团队协作卡**的群 —— 与任务面板团队协作同一份判据（`personaCan(a, 'team.coordinate')`，
 * 现在是项目经理岗）；一个都没有时给一行说明，跟流程那条"还没有已发布的流程"同一个口径。
 */
export function schComboItems(f, repos, projects, personas, flows, groups) {
  if (f.type === 'repo') return [{ id: '', label: f.empty ?? '全部' }, ...(repos ?? []).map((r) => ({ id: r.fullName, label: r.fullName }))];
  if (f.type === 'project') return [{ id: '', label: f.empty ?? '自动' }, ...(projects ?? []).map((p) => ({ id: p.id, label: p.name }))];
  if (f.type === 'flow') {
    // 一条都没发布时给一行**说明**（禁用不住的下拉会像"坏了"）：去「工作台 › 流程编排」里发布
    return (flows ?? []).length
      ? [{ id: '', label: f.empty ?? '选一条流程' }, ...(flows ?? []).map((x) => ({ id: x.id, label: x.name }))]
      : [{ id: '', label: '还没有已发布的流程' }];
  }
  if (f.type === 'group') {
    // 团队 = 项目（2026-12-11）：`S.teams` 里每一项的 id 就是项目 id，assistantPersonaId 是协调人
    const ok = (teams ?? [])
      .map((g) => ({ g, a: (personas ?? []).find((p) => p.id === (g.coordinatorPersonaId ?? g.assistantPersonaId)) }))
      .filter(({ g, a }) => a && personaCan(a, 'team.coordinate') && !g.dissolvedAt)
      .map(({ g, a }) => ({ id: g.id, label: `${g.title}（协调人 ${a.name}）` }));
    return ok.length
      ? [{ id: '', label: f.empty ?? '选一个项目团队' }, ...ok]
      : [{ id: '', label: '还没有协调人能承接团队协作的项目' }];
  }
  return [{ id: '', label: f.empty ?? '选一个人' }, ...(personas ?? []).map((p) => ({ id: p.id, label: p.name }))];
}



/**
 * 照**动作自己声明的字段**渲染参数区 —— 这里不写死任何动作的字段名。
 * 现在支持的字段类型：repo（已接入仓库）/ project（项目）/ persona（数字员工）/ number / text / textarea。
 * 「留空 = 不传这个参数」，由动作自己兜默认值（PR 巡检留空就是"所有仓库、自动对项目"）。
 *
 * 布局照「元舱的新建自动化」（2026-10-17 用户要求）：**左边输入、右边配置** ——
 *   · 左 = 要写的东西：textarea / 单行 text（做什么、名字这一类）；
 *   · 右 = 要选的东西：下拉 / 数字（交给谁、在哪个项目、保留几份这一类）。
 * 所以这里返回 `{ left, right }` 两段 HTML，弹窗把各自塞进左右两栏。
 *
 * 三个下拉只吐一个**挂载点**（`.sch-cfg`）：全站下拉统一用 `.combo` 公共组件
 * （原生 select 的弹出层不可控、也塞不进搜索框），而组件是 DOM 实例，拼不进 HTML 串。
 * 真正的控件由 mountSchConfigCombos() 在写进 DOM 之后装上去。
 */
export function schConfigFields(action, cfg) {
  const left = [];
  const right = [];
  for (const f of action?.fields ?? []) {
    const v = cfg?.[f.key];
    const key = esc(f.key);
    if (SCH_COMBO_TYPES.includes(f.type)) {
      // 选人**不给自动兜底**（写「选一个人」再拦必填）：定时派活悄悄落到某个默认员工身上，
      // 比报错难查得多 —— 半夜跑了、那个人不对、结果也没人看。
      // 必填的下拉（人 / 流程）也不加"（可留空 = …）"：那是句假话。
      // 提示文案动作自己可以改（`hint`）：仓库/项目那种"可留空"的默认说法不一定贴切。
      const hint =
        f.hint != null
          ? esc(f.hint)
          : f.required
            ? ''
            : `（可留空 = ${esc(f.empty ?? (f.type === 'repo' ? '全部' : '自动'))}）`;
      right.push(`<label>${esc(f.label)}${hint}</label><div class="sch-cfg" data-cfg="${key}"></div>`);
      continue;
    }
    if (f.type === 'number') {
      right.push(`<label>${esc(f.label)}</label>
        <div class="dlg-box" style="max-width:none">
          <input data-cfg="${key}" type="number" ${f.min != null ? `min="${f.min}"` : ''} ${f.max != null ? `max="${f.max}"` : ''} step="1" value="${esc(v ?? f.def ?? '')}" />
          ${f.suffix ? `<span class="dlg-box-u">${esc(f.suffix)}</span>` : ''}
        </div>`);
      continue;
    }
    // 自由文字：定时任务的主输入区，放**左边**。rows 由动作自己声明（4 行起，CSS 会再撑高）。
    if (f.type === 'textarea') {
      left.push(`<label>${esc(f.label)}</label>
        <textarea data-cfg="${key}" rows="${Number(f.rows) || 3}" placeholder="${esc(f.placeholder ?? '')}">${esc(v ?? '')}</textarea>`);
      continue;
    }
    left.push(`<label>${esc(f.label)}</label><input data-cfg="${key}" value="${esc(v ?? '')}" />`);
  }
  return { left: left.join(''), right: right.join('') };
}



/**
 * 把参数区里的下拉装成 `.combo`（全站公共组件）。
 * 返回 `Map<字段key, combo>` —— 读值也走这张表：原生控件没了，DOM 上读不到值。
 *
 * `flows` 只装**已发布**的流程模板（定时任务只跑已发布的，跟看板建卡同一口径）。
 */
export function mountSchConfigCombos(action, cfg, repos, projects, personas, flows, groups) {
  const map = new Map();
  for (const f of action?.fields ?? []) {
    if (!SCH_COMBO_TYPES.includes(f.type)) continue;
    // ⚠️ 只找挂载点 `.sch-cfg`：`[data-cfg]` 也挂在输入框上，直接选会选错元素
    const mount = document.querySelector(`#schFields .sch-cfg[data-cfg="${f.key}"]`);
    if (!mount) continue;
    const items = schComboItems(f, repos, projects, personas, flows, groups);
    map.set(
      f.key,
      createCombo({
        mount,
        items,
        value: String(cfg?.[f.key] ?? ''),
        // 仓库可能有几十个，给个搜索框；人 / 群 / 项目一般几个，不用
        search: f.type === 'repo' && items.length > 12,
        placeholder: f.type === 'repo' ? '找仓库…' : '搜…',
      }),
    );
  }
  return map;
}



/* ------------------------------------------------ 手机上：一行菜单 + 全屏选择页

   2026-11-06 用户口径："做法下拉框改成选项按钮，交给谁做成一行菜单，右边加个箭头，
   点击跳转到新页面进行选择（参考任务面板的新建任务）。管理项目也改成到新页面选择。"

   为什么手机上不留下拉：弹窗本来就是满屏一张纸，浮层要么被底边切、要么躲在键盘后面；
   而"选一个人 / 选一个项目"本来就是**一页清单**的事（任务面板的新建任务已经这么做了，
   chat.mjs 的 mbPicker）。于是窄屏（≤600）把四个下拉换成「一行菜单 + ›」，
   点开就推到那张全屏选择页，选完回填到行尾。

   值仍然收在 Map<key, { value() }> 里 —— readSchConfig 一行都不用改。 */

/** 手机上参数区的 HTML：下拉 → 一行菜单，其余（textarea / 单行 / 数字）照旧 */
export function schConfigFieldsPhone(action, cfg) {
  const left = [];
  const right = [];
  for (const f of action?.fields ?? []) {
    const key = esc(f.key);
    const v = cfg?.[f.key];
    if (SCH_COMBO_TYPES.includes(f.type)) {
      // 行尾的值先空着：拿到 items 才知道该写什么（mountSchConfigPicks 里填）
      right.push(`<button type="button" class="sch-pick" data-pick="${key}">
          <span class="sch-pick-k">${esc(f.label)}</span>
          <span class="sch-pick-v is-off" data-pick-val="${key}"></span>
          <i class="sch-pick-chev" aria-hidden="true"></i>
        </button>`);
      continue;
    }
    if (f.type === 'number') {
      right.push(`<label>${esc(f.label)}</label>
        <div class="dlg-box" style="max-width:none">
          <input data-cfg="${key}" type="number" ${f.min != null ? `min="${f.min}"` : ''} ${f.max != null ? `max="${f.max}"` : ''} step="1" value="${esc(v ?? f.def ?? '')}" />
          ${f.suffix ? `<span class="dlg-box-u">${esc(f.suffix)}</span>` : ''}
        </div>`);
      continue;
    }
    if (f.type === 'textarea') {
      left.push(`<label>${esc(f.label)}</label>
        <textarea data-cfg="${key}" rows="${Number(f.rows) || 3}" placeholder="${esc(f.placeholder ?? '')}">${esc(v ?? '')}</textarea>`);
      continue;
    }
    left.push(`<label>${esc(f.label)}</label><input data-cfg="${key}" value="${esc(v ?? '')}" />`);
  }
  return { left: left.join(''), right: right.join('') };
}

/**
 * 把「一行菜单」接上全屏选择页。
 * `root` 是弹窗本身：行是在 `#schRightFields` 里现画的，得从弹窗这层找（`document` 也能找，
 * 但弹窗关掉之前它可能同时存在两份，闭包里锁死本弹窗这一份更稳）。
 */
export function mountSchConfigPicks(action, cfg, repos, projects, personas, flows, groups, root) {
  const map = new Map();
  for (const f of action?.fields ?? []) {
    if (!SCH_COMBO_TYPES.includes(f.type)) continue;
    const items = schComboItems(f, repos, projects, personas, flows, groups);
    const blank = items[0]?.label ?? '未选择';
    let v = String(cfg?.[f.key] ?? '');
    const row = root?.querySelector(`.sch-pick[data-pick="${f.key}"]`);
    const valEl = row?.querySelector('.sch-pick-v');
    const paint = () => {
      if (!valEl) return;
      const it = items.find((x) => x.id === v);
      // 留空那一档也是"一个值"（全部 / 自动），只是颜色弱一档
      valEl.textContent = it ? it.label : blank;
      valEl.classList.toggle('is-off', !v);
    };
    paint();
    if (row) {
      row.onclick = () => {
        mbOpenPicker({
          // 弹窗是 top layer：选择页必须挂进它里面，否则整页被弹窗盖住（见 mbOpenPicker 注释）
          host: root?.closest('dialog') ?? null,
          title: f.label,
          items,
          value: v,
          search: items.length > 12 || f.type === 'persona',
          searchPlaceholder:
            f.type === 'repo'
              ? '搜仓库…'
              : f.type === 'project'
                ? '搜项目名…'
                : f.type === 'flow'
                  ? '搜流程名…'
                  : f.type === 'group'
                    ? '搜群名…'
                    : '搜名字或岗位…',
          onPick: (nv) => {
            v = nv;
            paint();
          },
        });
      };
    }
    map.set(f.key, { value: () => v });
  }
  return map;
}



/**
 * 从参数区收集 config：空值不传（让动作用自己的默认），数字字段转成数字。
 * 下拉读 `combos`（组件持有值），其余读 DOM。
 */
export function readSchConfig(fields, combos) {
  const out = {};
  for (const f of fields ?? []) {
    if (combos?.has(f.key)) {
      const v = combos.get(f.key).value();
      if (v !== '' && v != null) out[f.key] = v;
      continue;
    }
    const el = document.querySelector(`#schFields [data-cfg="${f.key}"]`);
    if (!el) continue;
    const raw = el.value;
    if (raw === '' || raw == null) continue;
    out[f.key] = f.type === 'number' ? Math.round(Number(raw)) : raw;
  }
  return out;
}



/* ------------------------------------------------ 定时任务的新建 / 编辑（手机全屏页）

   2026-11-06 用户："定时任务点击添加按钮，现在是打开抽屉操作的，改成跳转到一个新的页面。
   对标任务面板的做法。"

   于是窄屏（≤600）不再用 `showModal()` 的 dialog，改成与 tasks 的 `.kb-new` 同一套覆盖层：
   滑入、压一格历史、‹ / 硬件返回退格。为什么不继续用 dialog：

     · 视觉上 dialog 满屏也还是"弹层"——没有页头、没有转场，返回键的行为也和页面不一致；
     · dialog 在浏览器 **top layer**，里面的选择页必须 appendChild 进弹窗（见 mbOpenPicker 的
       `host`）；整页是一层普通覆盖层，选择页照旧挂在 body 上、靠 z-index 就压得住，少一层嵌套；
     · 页头 / 页脚 / 滚动区直接复用 `.kb-new-*` 那套（顶栏玻璃底、页脚贴键盘），零新语汇。

   历史铁律与 kb-new / mbPicker 一字不差：**先 history.back()，画面等 popstate 收**。
   反过来先摘画面再 back()，那条 popstate 到时 class 已经没了，mobile.mjs 会把它当
   "退到根页"再压一格回去 —— 用户要按两次返回才出得去列表。 */
let schPageEl = null;
let schPageClosing = false;   // 已经在退格（防连点退两格）
let schPageAbandon = false;   // 用户确认放弃 → 下一次 popstate 直接收画面
let schPageDirty = null;      // 草稿判据（开页时按当时的快照定），null = 没判据

/** 草稿快照：名字 + 参数区里所有输入值（下拉是按钮行，不参与 —— 它选完就画在行尾） */
function schSnapshot() {
  const inputs = [...document.querySelectorAll('#schFields #schName, #schFields [data-cfg]')].map((el) => String(el.value ?? ''));
  return inputs.join('\u0001');
}

/* ------------------------------------------------ 底部抽屉（选一小组值）

   2026-11-06 用户："新建定时任务的定时器，不要使用下拉，改成使用抽屉。"

   为什么在这张页上抽屉比下拉对：
     · 重复方式、星期几、月份都是一组**短选项**（7 / 7 / 12 条），下拉只露出标题、
       点开才看见有什么；抽屉一次把整组摊在拇指够得着的下半屏，选中的那条打勾；
     · 下拉浮层是 absolute、长在按钮旁边，页面在键盘上方时它经常被底边切掉
       （前一轮"看着混乱"里就有它一份）；抽屉是 fixed，永远贴底、永远完整。

   历史与页面同一条铁律（见下）：**先 back()，画面等 popstate 收**，
   并且页面的 popstate / Esc 都要给 `.sch-sheet-open` 放行 —— 否则按一次返回
   会顺手把整张新建页也收掉（草稿全丢）。

   抽屉只有**一个** DOM（一个历史格、一条关闭路径），内容按需换：
     · 清单：一组短选项，点一条就收（重复方式 / 星期 / 月份）；
     · 转轮：时:分两列滚轮 + 取消/完成（「时间」那一行，2026-11-06 见 schOpenTimeSheet）。 */
let schSheetEl = null;
let schSheetClosing = false;
let schSheetOnPick = null;   // 清单：点一条后回调
let schSheetOnOk = null;     // 转轮：按「完成」后回调

function schEnsureSheet() {
  if (schSheetEl) return schSheetEl;
  const el = document.createElement('div');
  el.className = 'sch-sheet';
  el.id = 'schSheet';
  el.hidden = true;
  el.innerHTML = `
    <div class="sch-sheet-mask" data-sch-sheet-close></div>
    <div class="sch-sheet-panel" role="dialog" aria-modal="true" aria-labelledby="schSheetTitle">
      <div class="sch-sheet-title" id="schSheetTitle"></div>
      <div class="sch-sheet-body" id="schSheetBody"></div>
    </div>`;
  document.body.append(el);
  el.addEventListener('click', (e) => {
    // 「完成」先收画面再回调：回调里可能立刻 toast / 重画，留着浮层会挡在新画面顶上
    if (e.target.closest('[data-sch-sheet-ok]')) {
      const fn = schSheetOnOk;
      schCloseSheet();
      fn?.();
      return;
    }
    if (e.target.closest('[data-sch-sheet-close]')) { schCloseSheet(); return; }
    const row = e.target.closest('[data-sch-sheet-pick]');
    if (!row) return;
    const v = row.dataset.schSheetPick;
    const fn = schSheetOnPick;
    schCloseSheet();
    fn?.(v);
  });
  schSheetEl = el;
  return el;
}

/**
 * 撑开抽屉：换标题、换内容，返回内容容器（转轮要往里装）。
 * `onOk` 只给自带 `[data-sch-sheet-ok]` 的内容（转轮那种"选好再确认"），
 * 清单是点一条就收，不需要它。
 */
function schShowSheet({ title, body, onOk = null }) {
  const el = schEnsureSheet();
  $('schSheetTitle').textContent = title;
  $('schSheetBody').innerHTML = body;
  schSheetOnPick = null;
  schSheetOnOk = onOk;
  schSheetClosing = false;
  document.body.classList.add('sch-sheet-open');
  el.hidden = false;
  // 从 display:none 出来要**先量一次**再滑入：转轮要按像素把当前值滚到中线，
  // 没有布局就量不到 scrollHeight（会停在 00:00）。
  void el.offsetHeight;
  el.classList.remove('in');
  requestAnimationFrame(() => {
    if (el.hidden) return;
    el.classList.add('in');
  });
  if (!history.state?.schSheet) history.pushState({ schSheet: true }, '');
  return $('schSheetBody');
}

/** 开抽屉（清单）：一组 `{ id, label }`，当前值打勾，选完回调 */
function schOpenSheet({ title, items, value, onPick }) {
  schShowSheet({
    title,
    body: `<div class="sch-sheet-list" role="listbox">${(items ?? [])
      .map(
        (it) => `<button type="button" class="sch-sheet-item${String(it.id) === String(value) ? ' on' : ''}"
        role="option" aria-selected="${String(it.id) === String(value)}"
        data-sch-sheet-pick="${esc(String(it.id))}">
        <span class="sch-sheet-lab">${esc(it.label)}</span><i class="sch-sheet-check" aria-hidden="true"></i>
      </button>`,
      )
      .join('')}</div>
      <button type="button" class="sch-sheet-cancel" data-sch-sheet-close>取消</button>`,
  });
  schSheetOnPick = onPick ?? null;
}

/* ------------------------------------------------ 时间转轮（时 : 分）

   2026-11-06 用户："每天时，时间的选择方式是系统自带的，不好看。"

   为什么不是修原生控件：`<input type="time">` 在 Android 上弹的是**系统时钟盘** ——
   圆角 / 字号 / 配色 / 遮罩全由系统定，跟这张工作纸是两套皮；它还压在页脚主按钮上，
   "取消 / 完成"根本不在这张纸里。抽屉式转轮是同一套语汇：贴底、整页宽、中线上一条
   高亮槽，取消 / 完成就在拇指底下。

   值仍是 `HH:MM`（与原生 input 的 value 同格式），出口是 `onPick(v)`。 */
const SCH_WHEEL_I = 40;   // 一格高（px）。⚠️ 必须与 mobile.css 的 --sch-wheel-i 同值

/**
 * 一列滚轮：滚停在哪一格就是哪个值。
 * `start` 是格号（不是值），`fmt(i)` 给文案。
 */
function schWheelCol(el, count, start, fmt) {
  el.innerHTML = Array.from({ length: count }, (_, i) =>
    `<button type="button" class="sch-wheel-i" data-v="${i}" role="option">${fmt(i)}</button>`).join('');
  let idx = Math.max(0, Math.min(count - 1, Number(start) || 0));
  const items = [...el.children];
  const paint = () =>
    items.forEach((it, i) => {
      it.classList.toggle('on', i === idx);
      it.setAttribute('aria-selected', i === idx ? 'true' : 'false');
    });
  const place = (smooth) => {
    const top = idx * SCH_WHEEL_I;
    if (smooth && typeof el.scrollTo === 'function') el.scrollTo({ top, behavior: 'smooth' });
    else el.scrollTop = top;
    paint();
  };
  // 滚动里每帧算一次"最靠近中线的那格"：列表一屏就被手指拖过去，不必等 scrollend
  let raf = 0;
  el.addEventListener('scroll', () => {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      const n = Math.max(0, Math.min(count - 1, Math.round(el.scrollTop / SCH_WHEEL_I)));
      if (n === idx) return;
      idx = n;
      paint();
    });
  }, { passive: true });
  // 点某一格 = 滚到那一格（看得见的值都能直接点，不必拖到它）
  el.addEventListener('click', (e) => {
    const b = e.target.closest('[data-v]');
    if (!b) return;
    idx = Number(b.dataset.v);
    place(true);
  });
  return { jump: () => place(false), value: () => idx };
}

/** 开抽屉（时间转轮）：value = 'HH:MM'，确认后 onPick('HH:MM') */
function schOpenTimeSheet({ value, onPick }) {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(value ?? ''));
  const pad = (n) => String(n).padStart(2, '0');
  const hh = m ? Number(m[1]) : 9;
  const mm = m ? Number(m[2]) : 0;
  let hour = null;
  let min = null;
  const body = schShowSheet({
    title: '时间',
    body: `<div class="sch-time">
        <div class="sch-time-band" aria-hidden="true"></div>
        <div class="sch-time-col" id="schHourCol" role="listbox" aria-label="小时"></div>
        <span class="sch-time-colon" aria-hidden="true">:</span>
        <div class="sch-time-col" id="schMinCol" role="listbox" aria-label="分钟"></div>
      </div>
      <div class="sch-sheet-foot">
        <button type="button" class="sch-sheet-btn" data-sch-sheet-close>取消</button>
        <button type="button" class="sch-sheet-btn is-primary" data-sch-sheet-ok>完成</button>
      </div>`,
    onOk: () => onPick?.(`${pad(hour.value())}:${pad(min.value())}`),
  });
  hour = schWheelCol(body.querySelector('#schHourCol'), 24, hh, (i) => pad(i));
  min = schWheelCol(body.querySelector('#schMinCol'), 60, mm, (i) => pad(i));
  // 只在开页这一刻跳位（instant）：带平滑滚动会在抽屉滑入的同时动，看着像没对齐
  hour.jump();
  min.jump();
}

/* ------------------------------------------------ 日期抽屉（单次：选哪一天）

   2026-11-06 用户："重复方式为单次时，时间也不好看，你重新设计一下，跟其他的统一。"

   「单次」原来是**一个**自建日历浮层：日历格子 + 两个原生 `<select>` 选时分。
   两个病：① 那两个 select 在 Android 上弹系统滚轮，跟刚做的转轮是两套；
   ② 浮层长在行下面，手机上一高就被底边切。

   拆成两行以后，日期这半就是**一页月历**：抽屉贴底、整月摊开、点某一天即收
   （与「星期几 / 几月」那种"点一条就收"同一个动作），时分交给另一行的时间转轮。
   值出口是 `onPick('YYYY-MM-DD')`。 */
function schTodayStr() {
  const n = new Date();
  const p = (x) => String(x).padStart(2, '0');
  return `${n.getFullYear()}-${p(n.getMonth() + 1)}-${p(n.getDate())}`;
}

/** 'YYYY-MM-DD' → 「11月7日 周五」（不是今年才带年份：跨年任务一眼看得出年份） */
function schFmtDate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s ?? ''));
  if (!m) return '选日期';
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const wd = '日一二三四五六'[d.getDay()];
  const year = d.getFullYear() === new Date().getFullYear() ? '' : `${d.getFullYear()}年`;
  return `${year}${d.getMonth() + 1}月${d.getDate()}日 周${wd}`;
}

/** 开抽屉（日期）：value = 'YYYY-MM-DD'，点某一天即回填 */
function schOpenDateSheet({ value, onPick }) {
  const pad = (n) => String(n).padStart(2, '0');
  const m0 = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value ?? ''));
  const picked = m0 ? { y: Number(m0[1]), m: Number(m0[2]), d: Number(m0[3]) } : null;
  const fallback = picked ?? (() => {
    const n = new Date();
    return { y: n.getFullYear(), m: n.getMonth() + 1, d: n.getDate() };
  })();
  // 翻页不等于改值：看的是哪个月，跟已选的那一天分开记
  let view = { y: fallback.y, m: fallback.m };
  const body = schShowSheet({
    title: '日期',
    body: `<div class="sch-date">
        <div class="sch-date-head">
          <button type="button" class="sch-date-nav" data-dnav="-1" aria-label="上个月"><i></i></button>
          <span class="sch-date-title" id="schDateTitle"></span>
          <button type="button" class="sch-date-nav is-next" data-dnav="1" aria-label="下个月"><i></i></button>
        </div>
        <div class="sch-date-week">${'一二三四五六日'.split('').map((c) => `<span>${c}</span>`).join('')}</div>
        <div class="sch-date-grid" id="schDateGrid"></div>
      </div>
      <button type="button" class="sch-sheet-cancel" data-sch-sheet-close>取消</button>`,
  });
  const paint = () => {
    $('schDateTitle').textContent = `${view.y} 年 ${view.m} 月`;
    const lead = (new Date(view.y, view.m - 1, 1).getDay() + 6) % 7;   // 表头周一起头（与日历浮层一致）
    const days = new Date(view.y, view.m, 0).getDate();
    const now = schTodayStr();
    const cells = [];
    // 前导空位也占格（.is-out），否则 1 号会跑到别的星期列上
    for (let i = 0; i < lead; i += 1) cells.push('<span class="sch-date-cell is-out"></span>');
    for (let d = 1; d <= days; d += 1) {
      const iso = `${view.y}-${pad(view.m)}-${pad(d)}`;
      const on = picked && picked.y === view.y && picked.m === view.m && picked.d === d;
      const cls = `sch-date-cell${on ? ' on' : ''}${iso === now ? ' is-today' : ''}`;
      cells.push(`<button type="button" class="${cls}" data-sch-sheet-pick="${iso}"
        aria-pressed="${Boolean(on)}" aria-label="${view.y}年${view.m}月${d}日 星期${'日一二三四五六'[new Date(view.y, view.m - 1, d).getDay()]}">
        <span>${d}</span></button>`);
    }
    $('schDateGrid').innerHTML = cells.join('');
  };
  paint();
  body.querySelectorAll('[data-dnav]').forEach((b) => {
    b.onclick = () => {
      const d = new Date(view.y, view.m - 1 + Number(b.dataset.dnav), 1); // 越年/越月交给 Date 自己进位
      view = { y: d.getFullYear(), m: d.getMonth() + 1 };
      paint();
    };
  });
  // 点某一天走抽屉那条公共出口（[data-sch-sheet-pick] → 收抽屉 → 回调），跟清单同一条路
  schSheetOnPick = (nv) => onPick?.(nv);
}

/** 收抽屉。`alreadyPopped` = 这格历史已经被浏览器退掉了（popstate 进来的） */
function schCloseSheet(alreadyPopped = false) {
  const el = schSheetEl;
  if (!el || el.hidden) return;
  if (!alreadyPopped && history.state?.schSheet) {
    if (schSheetClosing) return;
    schSheetClosing = true;
    history.back();
    return;
  }
  schSheetClosing = false;
  schSheetOnPick = null;
  schSheetOnOk = null;
  document.body.classList.remove('sch-sheet-open');
  el.classList.remove('in');
  el.hidden = true;
}

/** 首次开页才建 DOM（桌面永远走不到这里） */
function schEnsurePage() {
  if (schPageEl) return schPageEl;
  const el = document.createElement('div');
  // 外框与顶栏 / 页脚全借 `.kb-new` 那套（同一种"从右滑进来的工作纸"）
  el.className = 'kb-new sch-page';
  el.id = 'schPage';
  el.hidden = true;
  el.innerHTML = `
    <div class="detail-head kb-new-bar">
      <button type="button" class="kb-l-navbtn back" data-sch-page-back aria-label="返回">${KB_ICON_BACK}</button>
      <h1 class="kb-new-bartitle" id="schPageTitle">新建定时任务</h1>
      <button type="button" class="kb-new-navlink" id="schPageAct" hidden></button>
    </div>
    <div class="kb-new-body" id="schPageBody"></div>
    <div class="kb-new-foot"><button type="button" class="kb-new-submit" id="schOk">创建</button></div>`;
  document.body.append(el);
  el.querySelector('[data-sch-page-back]').addEventListener('click', () => { schTryClose(); });
  schPageEl = el;
  return el;
}

/** 开页：换标题 / 塞表单 / 滑入 / 压一格历史
 *  `actLabel` + `onAct`：右上角那颗文字按钮（详情页的「编辑」）；表单页不传 = 隐藏
 */
function schOpenPage({ title, bodyHtml, submitLabel, actLabel, onAct }) {
  const el = schEnsurePage();
  $('schPageTitle').textContent = title;
  $('schPageBody').innerHTML = `<form id="schForm">${bodyHtml}</form>`;
  const ok = $('schOk');
  /* 详情页不传 submitLabel = 页脚不放主按钮（动作收进右上角 ⋯ 菜单，2026-11-06 用户口径） */
  el.querySelector('.kb-new-foot').style.display = submitLabel ? '' : 'none';
  ok.textContent = submitLabel;
  ok.disabled = false;
  ok.removeAttribute('aria-disabled');
  const act = $('schPageAct');
  const bar = el.querySelector('.kb-new-bar');
  if (actLabel) {
    act.textContent = actLabel;
    act.hidden = false;
    act.onclick = (e) => onAct?.(e);   // 详情页的 ⋯ 菜单要按事件.target 找锚点按钮定位
    bar.classList.add('has-act');
  } else {
    act.hidden = true;
    act.textContent = '';
    act.onclick = null;
    bar.classList.remove('has-act');
  }
  schPageAbandon = false;
  schPageClosing = false;
  document.body.classList.add('sch-page-open');
  el.hidden = false;
  // 滑入分两帧：隐藏 → 可见那一帧浏览器会跳过 transition（与 #mbPicker / .kb-new 同因）
  el.classList.remove('kb-new-in');
  requestAnimationFrame(() => {
    if (el.hidden) return;   // 这一帧里又被收起来了（连点返回）—— 别把它滑回来
    el.classList.add('kb-new-in');
  });
  if (!history.state?.schPage) history.pushState({ schPage: true }, '');
  return el;
}

/** ‹ / 硬件返回 / Esc 的公共出口：填过东西才问一句，空表直接退 */
async function schTryClose() {
  closeAddMenu();               // ⋯ 下拉还开着就一起收 —— 页面退了别留一张浮在原地的菜单
  if (!schPageEl || schPageEl.hidden || schPageClosing) return;
  // 抽屉开着时这一下是收抽屉，不是退页（抽屉自己压了一格历史）
  if (document.body.classList.contains('sch-sheet-open')) { schCloseSheet(); return; }
  const dirty = typeof schPageDirty === 'function' ? schPageDirty() : false;
  if (!dirty) { schClosePage(); return; }
  const ok = await confirmDo('写过的东西不会保留。', { title: '放弃这次填写？', ok: '放弃' });
  if (!ok) return;            // 「继续填写」/ 点蒙层：留在原页，已填的一个不丢
  schPageAbandon = true;
  schClosePage();
}

/**
 * 收页。`alreadyPopped` = 这格历史已经被浏览器退掉了（popstate 进来的），只收画面不再退格。
 * ⚠️ 顺序：**先 back()，画面留到 popstate 再收**（见本节顶上的历史铁律）。
 */
function schClosePage(alreadyPopped = false) {
  const el = schPageEl;
  if (!el || el.hidden) return;
  if (!alreadyPopped && history.state?.schPage) {
    if (schPageClosing) return;
    schPageClosing = true;
    history.back();
    return;
  }
  schPageClosing = false;
  schPageAbandon = false;
  schPageDirty = null;
  document.body.classList.remove('sch-page-open');
  el.classList.remove('kb-new-in');
  el.hidden = true;
  $('schPageBody').innerHTML = '';   // 表单连同监听一起作废，下次开页重画
  // 抽屉 / 选择页还开着（保存成功时理论上压不到，防御一下）→ 一起收，别留空层盖住列表
  if (document.body.classList.contains('sch-sheet-open')) schCloseSheet(true);
  if (document.body.classList.contains('mb-picker-open')) mbClosePicker();
}

/* 返回键的层级（navstack.mjs，2026-11-11）：抽屉在新建/编辑页之上（66 > 65）。 */
registerLayer({
  name: 'sch-page',
  level: 65,
  cell: 'schPage',
  active: () => document.body.classList.contains('sch-page-open'),
  close: () => schClosePage(true),
});
registerLayer({
  name: 'sch-sheet',
  level: 66,
  cell: 'schSheet',
  active: () => document.body.classList.contains('sch-sheet-open'),
  close: () => schCloseSheet(true),
});

/*
 * 返回手势 / 返回键：这一格是这张页自己压的。三条与 kb-new 完全同因：
 *   ① 收画面推到下一拍 —— mobile.mjs 的 popstate 先注册，当场摘 class 会让它把这次返回
 *      当成"退到根页"再压一格回去；
 *   ② 有草稿：浏览器已经把画面退走了 —— 先补一格把画面钉住，再问要不要放弃；
 *   ③ 选择页盖在上面时这一格是**它**的（chat.mjs 自己收），这里一律放行。
 */
window.addEventListener('popstate', () => {
  if (document.body.classList.contains('mb-picker-open')) return;
  // 底部抽屉压在自己上面：那一格是它的（下面那条监听收）
  if (document.body.classList.contains('sch-sheet-open')) return;
  if (!document.body.classList.contains('sch-page-open')) return;
  setTimeout(() => {
    if (!document.body.classList.contains('sch-page-open')) return;
    const dirty = typeof schPageDirty === 'function' ? schPageDirty() : false;
    if (schPageAbandon || !dirty) { schClosePage(true); return; }
    if (!history.state?.schPage) history.pushState({ schPage: true }, '');
    schPageClosing = false;
    schTryClose();
  }, 0);
});

// 抽屉自己那一格：退回来了 = 收抽屉（与 tc-sheet / mbPicker 同一套时序）
window.addEventListener('popstate', () => {
  if (!document.body.classList.contains('sch-sheet-open')) return;
  setTimeout(() => {
    if (document.body.classList.contains('sch-sheet-open')) schCloseSheet(true);
  }, 0);
});

// Esc：选择页 / 抽屉 / 确认框开着时让它们自己吃（外接键盘与桌面缩窗口才有这一路）
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (!document.body.classList.contains('sch-page-open')) return;
  if (document.body.classList.contains('mb-picker-open')) return;
  if (document.querySelector('dialog[open]')) return;
  e.preventDefault();
  if (document.body.classList.contains('sch-sheet-open')) { schCloseSheet(); return; }
  schTryClose();
});

/**
 * 手机：任务详情页（2026-11-06 用户拍板"点进去打开详情页进行操作"）。
 *
 * 列表回答"有哪些、多久跑、上次成没成"，详情回答"它怎么配的、怎么动它" —— iOS 里
 * "列表 → 详情"的默认分工。动作（编辑 / 删除 / 立即执行）收在右上角 ⋯ 的**下拉菜单**里
 * （2026-11-06 用户两轮口径：先"显示三个点，点击显示：编辑、删除、立即执行"，随后
 * "不要使用抽屉，在上面显示选项卡，参考通讯录里的那个添加按钮"—— 于是从 sch-sheet 抽屉
 * 换成通讯录「＋」那套 openAddMenu 下拉）。顺序照用户口径，删除虽在中间但红字足以认出；
 * 页脚主按钮与红字行随之撤掉，详情页回归纯信息。
 *
 * 外壳复用 `.sch-page`（新建/编辑那张纸）：同一套历史格、返回键、滑入动画。所以在详情页
 * 点「编辑」不用"先收页再开页" —— scheduleDialog 会**复用同一个元素**重画成表单，
 * 历史里仍是同一格（schOpenPage 见 state 已存在就不再 push），返回键不会连退两层。
 */
export function schOpenJobDetail(job, meta = {}) {
  const actions = meta.actions ?? [];
  // 同上（列表卡那处）：UTC 存的时间要换本机时区再显示，别切字符串
  const whenStr = (iso) => dtMin(iso) || '—';

  const bodyOf = (j, running = false) => {
    const lead = String(j.lead ?? '').trim();
    const ok = j.lastStatus === 'ok';
    const res = j.lastStatus
      ? `${ok ? '<span class="sch-dt-ok">✓</span>' : '<span class="sch-dt-bad">✗</span>'} ${esc((ok ? j.lastSummary : j.lastError) || (ok ? '完成' : '失败了（没有原因）'))}`
      : '<span class="dim">还没跑过</span>';
    return `
      <div class="sch-dt">
        <div class="sch-dt-head">
          <span class="pill">${esc(actions.find((a) => a.id === j.action)?.label ?? j.action)}</span>
          ${running ? '<span class="pill" style="color:var(--warn)">在跑</span>' : ''}
        </div>
        ${
          lead
            ? `<div class="sch-dt-card"><div class="sch-dt-block">
                 <div class="sch-dt-k">要做什么</div>
                 <div class="sch-dt-txt">${esc(lead)}</div>
               </div></div>`
            : ''
        }
        <div class="sch-dt-card">
          <div class="sch-dt-row"><span class="sch-dt-k">重复</span><span class="sch-dt-v">${esc(j.text ?? `每 ${j.everyMinutes} 分钟`)}</span></div>
          <div class="sch-dt-row"><span class="sch-dt-k">状态</span><span class="sch-dt-v">${j.enabled ? '已启用' : '已停用'}</span></div>
          <div class="sch-dt-row"><span class="sch-dt-k">上次执行</span><span class="sch-dt-v">${j.lastRunAt ? esc(whenStr(j.lastRunAt)) : '还没跑过'}</span></div>
        </div>
        <div class="sch-dt-card">
          <div class="sch-dt-block"><div class="sch-dt-k">上次结果</div><div class="sch-dt-txt">${res}</div></div>
        </div>
      </div>`;
  };

  const paint = (j, running = false) => {
    $('schPageBody').innerHTML = bodyOf(j, running);
  };

  /** 立即执行：跑完重取一份任务只重画详情，列表在背后一起刷 */
  const runNow = async () => {
    paint(job, true);
    try {
      const r = await api(`/api/schedules/${encodeURIComponent(job.id)}/run`, { method: 'POST' });
      const fresh = (await api('/api/schedules').catch(() => null))?.jobs?.find((x) => x.id === job.id) ?? job;
      paint(fresh);
      await renderSchedules();
      toast(r.ok ? `跑完了：${r.summary ?? '完成'}` : `这次没跑成：${r.error ?? '没有原因'}`);
    } catch (e) {
      paint(job);
      toast(e.message, 'error');
    }
  };

  const deleteJob = async (j) => {
    const yes = await confirmDo('删掉之后不会再跑，历史记录也一起没了。', { title: '删除这个任务？', ok: '删除' });
    if (!yes) return;
    try {
      await api(`/api/schedules/${encodeURIComponent(j.id)}`, { method: 'DELETE' });
      schClosePage();          // 先退格（popstate 收画面），再刷列表
      await renderSchedules();
      toast('已删除');
    } catch (e) {
      toast(e.message, 'error');
    }
  };

  /**
   * ⋯ 菜单：**下拉**，从按钮正下方长出来（2026-11-06 用户："不要使用抽屉，在上面显示选项卡，
   * 参考通讯录里的那个添加按钮打选项卡"）。复用通讯录「＋」那套 openAddMenu —— 挂 body +
   * position:fixed 按视口坐标摆，绕开玻璃导航栏的合成层裁剪（那次的实机报障，别再踩）。
   * 顺序照用户口径：编辑 / 删除 / 立即执行，删除红字。再点一次 ⋯ 或点菜单外都收起。
   */
  const openMenu = (e) => {
    if (addMenu) { closeAddMenu(); return; }   // 再点一次 ⋯ = 收起（toggle，不是重开）
    const m = openAddMenu(
      [
        { label: '编辑', icon: ICON_EDIT, run: () => scheduleDialog(job) },
        { label: '删除', icon: ICON_TRASH, danger: true, run: () => deleteJob(job) },
        { label: '立即执行', icon: ICON_PLAY, run: () => runNow() },
      ],
      e?.currentTarget ?? $('schPageAct'),
      { below: true, outsideClose: true, width: 184 },   // 只有三条短菜单，268 太空（2026-11-06 用户："卡有点宽"）
    );
    /* 详情页是 z-index 90 的整页覆盖层（.kb-new 那套），菜单要盖在它上面 */
    if (m) m.style.zIndex = 96;
  };

  schOpenPage({ title: job.name, bodyHtml: bodyOf(job), actLabel: '⋯', onAct: openMenu });
  // 详情页没有草稿：随便退
  schPageDirty = () => false;
}

/**
 * 新建 / 编辑一个定时任务。
 *
 * **这个表单不认识任何具体动作**：动作清单、名字默认值、参数区全部来自注册表的声明。
 * 所以 PR 巡检的「仓库 / 项目」只是它自己的两个参数，不是写死的下拉；
 * 备份动作只有「保留份数」，换个动作这两行就没了。
 *
 * 两种外壳（2026-11-06）：窄屏 = 整页 `.sch-page`（上面那套），桌面 = 原来的 `.sch-dlg` 弹窗。
 * 表单内容与接线只有一份，差别只在"装在哪、怎么关"。
 */
export async function scheduleDialog(job, opts = {}) {
  let meta;
  try {
    meta = await api('/api/schedules');
  } catch (e) {
    return toast(e.message, 'error');
  }
  const repos = (await api('/api/git/repos').catch(() => ({ repos: [] }))).repos ?? [];
  const projects = (S.projects ?? []).length ? S.projects : (S.projects = (await api('/api/projects').catch(() => ({ projects: [] }))).projects ?? []);
  /*
   * 预填（2026-12-05）：项目主页「为本项目建一个定时任务」进来时带上 `opts.projectId`，
   * 参数区里的「项目」就默认是它 —— 从那页点的按钮，建完当然该落在那页的项目里。
   * 只当默认值用：人可以在弹窗里改成别的项目（或换成不需要项目的动作），
   * 服务端那边照旧按动作自己的必填规则校验（team-task 必填、其余可空）。
   */
  const cfg = job?.config ?? (opts.projectId ? { projectId: opts.projectId } : {});
  /*
   * 流程模板：只装**已发布**的（定时任务只跑已发布的，跟看板建卡同一口径）。
   * 走轻量清单而不是 `/api/workflows`：后者连带 100 条实例视图，只为一份名字不值。
   * 拿不到就当没有（下拉会说"还没有已发布的流程"）。
   */
  const allFlows = (await api('/api/workflows/templates').catch(() => ({ templates: [] }))).templates ?? [];
  const flows = allFlows.filter((t) => t.publishedAt);
  /*
   * 编辑老任务时它选的那条**可能已经下架**：照样列出来（名字后面标「未发布」），
   * 否则下拉会显示一串内部 id —— 人只会以为"坏了"。真去保存时服务端会拦下并说清原因。
   * 被**归档**的（2026-10-29 起）与下架是两回事：归档顺带清了 publishedAt，但栏上写「已归档」
   * 才说得清该去哪儿找它（工作台 › 工作流 › 底下那段）。
   */
  if (cfg.templateId && !flows.some((t) => t.id === cfg.templateId)) {
    const stale = allFlows.find((t) => t.id === cfg.templateId);
    if (stale) flows.push({ ...stale, name: `${stale.name}（${stale.archivedAt ? '已归档' : '未发布'}）` });
  }
  const min = meta.minMinutes ?? 5;
  const repeat0 = job?.repeat ?? 'interval';
  let curAction = (meta.actions ?? []).find((a) => a.id === (job?.action ?? meta.actions?.[0]?.id)) ?? null;

  const REPEAT_ITEMS = [
    { id: 'interval', label: '间隔' },
    { id: 'once', label: '单次' },
    { id: 'daily', label: '每天' },
    { id: 'weekly', label: '每周' },
    { id: 'biweekly', label: '每双周' },
    { id: 'monthly', label: '每月' },
    { id: 'yearly', label: '每年' },
  ];

  /*
   * 两种形态（2026-11-06，用户两轮口径："做法下拉框改成选项按钮，交给谁做成一行菜单，
   * 右边加个箭头，点进去选（参考任务面板的新建任务）；管理项目也改成到新页面选择"，
   * 随后："点击添加按钮，现在是打开抽屉操作的，改成跳转到一个新的页面。对标任务面板的做法"）：
   *
   *   · 桌面（>600）照旧「左输入、右配置」两栏弹窗（2026-10-17 用户截图要求）：
   *     左 = 名字 + 输入区（textarea 撑满），右 = 做法下拉（.combo）+ 参数 + 重复 + 启用；
   *   · 手机（≤600）**整页**（`.sch-page`，与任务面板的新建任务是同一种工作纸）：
   *     竖着排，做法是一排选项按钮（就 4 种，下拉纯属多一次点击），
   *     选人 / 选项目 / 选仓库 / 选流程是「一行菜单 + ›」，点开推到全屏选择页。
   *     下拉浮层在满屏纸里没有活路：要么被底边切，要么躲在键盘后面。
   */
  const phone = window.matchMedia('(max-width: 600px)').matches;
  const fieldsOf = (action) => (phone ? schConfigFieldsPhone(action, cfg) : schConfigFields(action, cfg));
  /*
   * 「执行方式」（2026-11-11 从「做法」改来，对齐任务面板的三选一）：
   *   · kind = 'mode' 的三种 —— 指派人 / 团队协作 / 流程任务 —— 占主位；
   *   · kind = 'system' 的内置动作（PR 巡检 / 备份）收进「系统动作」一组：
   *     选它们的人少，别在第一屏跟三种执行方式抢地方。
   */
  const acts = meta.actions ?? [];
  const modeItems = acts.filter((a) => a.kind !== 'system').map((a) => ({ id: a.id, label: a.label }));
  const sysItems = acts.filter((a) => a.kind === 'system').map((a) => ({ id: a.id, label: a.label }));
  const nameInput = `<input id="schName" value="${esc(job?.name ?? curAction?.defaultName ?? '定时任务')}" placeholder="给它起个名字" />`;
  const repeatBodyOf = (mode) => (phone ? schRepeatBodyPhone(mode, job, min) : schRepeatBody(mode, job, min));
  /* 重复区：桌面是「重复」下拉 + 右侧参数框；手机是一行菜单（点开底部抽屉选方式） */
  const repeatRow = phone
    ? `
          <button type="button" class="sch-pick" id="schRepeatRow" aria-haspopup="dialog">
            <span class="sch-pick-k">重复</span>
            <span class="sch-pick-v" id="schRepeatVal">${esc(REPEAT_ITEMS.find((x) => x.id === repeat0)?.label ?? '间隔')}</span>
            <i class="sch-pick-chev" aria-hidden="true"></i>
          </button>
          <div id="schRepeatBody">${repeatBodyOf(repeat0)}</div>
          <label class="check sch-enable">
            <input id="schEnabled" type="checkbox" ${job ? (job.enabled ? 'checked' : '') : 'checked'} />
            <span>启用（到点就跑）</span>
          </label>`
    : `
          <div class="dlg-row">
            <span class="dlg-box"><span class="dlg-box-k">重复：</span><span class="dlg-combo" id="schRepeatMount"></span></span>
            <span class="dlg-row-rest" id="schRepeatBody">${repeatBodyOf(repeat0)}</span>
          </div>
          <label class="check sch-enable">
            <input id="schEnabled" type="checkbox" ${job ? (job.enabled ? 'checked' : '') : 'checked'} />
            <span>启用（到点就跑）</span>
          </label>`;
  const actions = `
      <div class="dlg-actions">
        <span class="dim" style="flex:1;font-size:12px;align-self:center">保存后就生效，到点自动跑；列表里可以随时停用、改时间或改内容。</span>
        <button type="button" value="cancel">取消</button>
        <button class="primary" id="schOk" value="ok">${job ? '保存' : '创建'}</button>
      </div>`;
  const f0 = fieldsOf(curAction);
  /* 手机：表单内容只到「启用」为止 —— 标题在页头，主按钮在页脚（贴键盘上沿） */
  const phoneBody = `
      <div class="sch-m" id="schFields">
        <!-- 执行方式：三种方式一排按钮，内置系统动作（PR 巡检 / 备份）收进下面一排小的。
             换一种执行方式，下面的参数跟着换 -->
        <label>执行方式</label>
        <div class="sch-seg three" id="schActionSeg" role="radiogroup" aria-label="执行方式"></div>
        ${sysItems.length ? '<div class="sch-seg sch-seg-sys" id="schSysSeg" role="radiogroup" aria-label="系统动作"></div>' : ''}
        <label for="schName">名字</label>
        ${nameInput}
        <div id="schLeftFields">${f0.left}</div>
        <div id="schRightFields">${f0.right}</div>
        <label>重复与时间</label>
        ${repeatRow}`;
  const desktopForm = `
    <form method="dialog">
      <b>${job ? '编辑定时任务' : '新建定时任务'}</b>
      <div class="dim" id="schActionHint" style="font-size:12px;margin:2px 0 2px">${esc(curAction?.hint ?? '')}</div>
      <div class="sch-cols" id="schFields">
        <div class="sch-left">
          <label>名字</label>
          ${nameInput}
          <div class="sch-left-fields" id="schLeftFields">${f0.left}</div>
        </div>
        <div class="sch-right" id="schRight">
          <!-- 「执行方式」（2026-11-11 从「做法」改来，对齐任务面板三选一）：绝大多数任务
               就是「指派人 / 团队协作 / 流程任务」，内置动作（PR 巡检 / 备份）收进
               「系统动作」一组。下拉用全站 .combo 组件。 -->
          <label>执行方式</label>
          <span id="schActionMount" title="换一种执行方式"></span>
          <div id="schRightFields">${f0.right}</div>
          <label>重复与时间</label>
          ${repeatRow}
        </div>
      </div>
      ${actions}
    </form>`;

  /* 外壳只有两种：整页 / 弹窗。里面的表单、接线、读值全部共用一份。 */
  let dlg = null;
  let root;
  let closeForm;
  if (phone) {
    root = schOpenPage({
      title: job ? '编辑定时任务' : '新建定时任务',
      bodyHtml: phoneBody,
      submitLabel: job ? '保存' : '创建',
    });
    // 草稿判据按开页时的快照定：名字和参数区一个字都没动过，返回就别问
    const snap = schSnapshot();
    schPageDirty = () => schSnapshot() !== snap;
    closeForm = () => schClosePage();
  } else {
    /* 清场：手机页还开着（窗口从窄拉宽等边缘态）就先收掉 —— 两份同 id 的表单共存时，
       applyAction / $('schOk') 这些全局查找会命中先出现的那份，屏幕上这页"点了没反应"。
       再清 sch-dlg 尸体：close 事件在个别内核/壳上**不派发**（实测裸 <dialog> 也不派），
       光靠 `close → remove` 会留尸体，下一个弹窗的全局查找照样指错。 */
    schPageEl && !schPageEl.hidden && schClosePage(true);
    document.querySelectorAll('dialog.sch-dlg').forEach((d) => d.remove());
    dlg = document.createElement('dialog');
    dlg.className = 'sch-dlg';
    dlg.innerHTML = desktopForm;
    document.body.append(dlg);
    wireDialogHead(dlg.querySelector('form'));
    // 收尸双保险：close 事件在个别内核/壳上**不派发**（实测裸 <dialog> 也不派），
    // 光挂 `close → remove` 会留下一具带全套 id 的尸体 —— 跟手机整页（或下一颗弹窗）
    // 同开时，applyAction / $('schOk') 这些全局查找就会命中尸体，屏幕上这页"点了没反应"。
    // 改盯 **open 属性**本身：× / 取消 / Esc / closeForm 哪条路关的都躲不过属性翻转，
    // MutationObserver 不依赖事件派发，哪个壳上都作数。remove 幂等，多路触发无妨。
    new MutationObserver(() => {
      if (!dlg.open) dlg.remove();
    }).observe(dlg, { attributes: true, attributeFilter: ['open'] });
    dlg.addEventListener('close', () => dlg.remove());
    root = dlg;
    // 同步 remove：保存路径不等任何事件
    closeForm = () => {
      dlg.close();
      dlg.remove();
    };
  }

  // 参数区里的选择（仓库 / 项目 / 选人 / 选团队 / 流程）：桌面是 .combo 下拉，手机是一行菜单 + 选择页。
  // 两边都收在 Map<key, {value()}> 里 —— 读值那段（readSchConfig）不知道这一层差别。
  const teams = S.teams ?? [];
  const mountFields = (action) =>
    phone
      ? mountSchConfigPicks(action, cfg, repos, projects, S.personas ?? [], flows, teams, root)
      : mountSchConfigCombos(action, cfg, repos, projects, S.personas ?? [], flows, teams);
  let cfgCombos = mountFields(curAction);
  let repeatCombos = phone ? mountSchRepeatPicks(repeat0, job) : mountSchRepeatCombos(repeat0, job);

  /** 换动作 → 参数跟着换（桌面下拉与手机选项按钮共用这一份，别写两遍） */
  const applyAction = (id) => {
    const prevDefault = curAction?.defaultName;
    curAction = (meta.actions ?? []).find((a) => a.id === id) ?? null;
    /* hint 只剩桌面弹窗这一个节点（2026-11-06 用户："去掉文案"，手机整页不放说明） */
    const hintEl = $('schActionHint');
    if (hintEl) hintEl.textContent = curAction?.hint ?? '';
    // 名字还是上一个动作的默认名（人没改过）→ 跟着换；改过就尊重人
    const nameEl = $('schName');
    if (!nameEl.value.trim() || nameEl.value.trim() === prevDefault) nameEl.value = curAction?.defaultName ?? '';
    const f1 = fieldsOf(curAction);
    $('schLeftFields').innerHTML = f1.left;
    $('schRightFields').innerHTML = f1.right;
    cfgCombos = mountFields(curAction);
  };

  // 「执行方式」：桌面是下拉（系统动作一组收在下面）；手机是两排选项按钮（当前那颗 .on）
  let actionCombo = null;
  if (phone) {
    const seg = $('schActionSeg');
    const sysSeg = $('schSysSeg');
    const btnOf = (a) => `<button type="button" class="sch-seg-btn${a.id === curAction?.id ? ' on' : ''}"
            role="radio" aria-checked="${a.id === curAction?.id}" data-act="${esc(a.id)}">${esc(a.label)}</button>`;
    const paintSeg = () => {
      seg.innerHTML = modeItems.map(btnOf).join('');
      // 系统动作那排随选中态一起重画（编辑 PR 巡检时 .on 落在这排）
      if (sysSeg) sysSeg.innerHTML = sysItems.map(btnOf).join('');
    };
    paintSeg();
    const onAct = (e) => {
      const btn = e.target.closest('[data-act]');
      if (!btn || btn.dataset.act === curAction?.id) return;
      applyAction(btn.dataset.act);
      paintSeg();   // 重画是因为 applyAction 可能把名字也换了；选中态跟着当前动作走
    };
    seg.onclick = onAct;
    if (sysSeg) sysSeg.onclick = onAct;
  } else {
    actionCombo = createCombo({
      mount: $('schActionMount'),
      // 分组标题（{header}）只在无搜索的下拉里显示 —— 这颗没有搜索，正好
      items: [...modeItems, ...(sysItems.length ? [{ header: '系统动作' }, ...sysItems] : [])],
      value: curAction?.id ?? '',
      onChange: applyAction,
    });
    actionCombo.el.classList.add('sch-mode');
  }

  /*
   * 「重复」：换方式 → 下面那块字段跟着换（间隔给分钟数，单次给日期时间，每天给几点…）。
   * 桌面继续用 `.combo` 下拉；手机是一行菜单 + **底部抽屉**（2026-11-06 用户：
   * "定时器不要用下拉，改成使用抽屉"）。两边都只改 `repeatMode`，保存时读它。
   */
  let repeatMode = repeat0;
  let repeatCombo = null;
  const setRepeatMode = (mode) => {
    repeatMode = mode;
    $('schRepeatBody').innerHTML = repeatBodyOf(mode);
    repeatCombos = phone ? mountSchRepeatPicks(mode, job) : mountSchRepeatCombos(mode, job);
  };
  if (phone) {
    $('schRepeatRow').onclick = () =>
      schOpenSheet({
        title: '重复方式',
        items: REPEAT_ITEMS,
        value: repeatMode,
        onPick: (mode) => {
          const el = $('schRepeatVal');
          if (el) el.textContent = REPEAT_ITEMS.find((x) => x.id === mode)?.label ?? '';
          setRepeatMode(mode);
        },
      });
  } else {
    repeatCombo = createCombo({
      mount: $('schRepeatMount'),
      items: REPEAT_ITEMS,
      value: repeat0,
      onChange: setRepeatMode,
    });
    // 这一排在弹窗最下面，**往上弹**，否则开出来就被窗口底边切掉
    repeatCombo.el.classList.add('up');
  }

  $('schOk').onclick = async (e) => {
    e.preventDefault();
    const name = $('schName').value.trim();
    if (!name) return toast('给它起个名字');
    const repeat = phone ? repeatMode : repeatCombo.value();
    const config = readSchConfig(curAction?.fields, cfgCombos);
    // 动作自己声明了必填（`required`）的，先在这儿拦一道 —— 服务端还会再拦一次，
    // 这里拦是为了"别让人填完时间才发现上面空着"，不用等一次往返。
    for (const f of curAction?.fields ?? []) {
      if (f.required && !String(config[f.key] ?? '').trim()) return toast(f.requiredText ?? `「${f.label}」还没填`);
    }
    const body = {
      name,
      action: phone ? (curAction?.id ?? '') : actionCombo.value(),
      repeat,
      enabled: $('schEnabled').checked,
      config,
    };
    if (repeat === 'interval') {
      const everyMinutes = Math.round(Number($('schEvery').value));
      if (!Number.isFinite(everyMinutes) || everyMinutes < min) return toast(`间隔至少要 ${min} 分钟`);
      body.everyMinutes = everyMinutes;
    } else if (repeat === 'once') {
      const v = $('schRunAt').value;
      const t = Date.parse(v);
      if (!v || !Number.isFinite(t)) return toast('给一个有效的日期时间');
      body.runAt = new Date(t).toISOString();
    } else {
      body.atTime = $('schAt').value;
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(body.atTime)) return toast('时间要写成 HH:MM（比如 09:00）');
      if (repeat === 'weekly' || repeat === 'biweekly') body.weekday = Number(repeatCombos.wd.value());
      if (repeat === 'monthly' || repeat === 'yearly') body.dayOfMonth = Math.round(Number($('schDom').value));
      if (repeat === 'yearly') body.month = Number(repeatCombos.mo.value());
    }
    try {
      await api(job ? `/api/schedules/${encodeURIComponent(job.id)}` : '/api/schedules', {
        method: job ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      /*
       * 摘掉草稿判据再关：内容还填着，直接 back() 会被自己的 popstate 当成
       * "有草稿按返回"，补一格历史又弹「放弃这次填写？」——跟 kb-new 提交前
       * 先清空标题是同一个坑（那里清字段，这里摘判据，语义一样：这次关闭是自愿的）。
       */
      schPageDirty = null;
      closeForm();
      await renderSchedules();
    } catch (err) {
      toast(err.message, 'error');
    }
  };
  if (dlg) {
    dlg.showModal();
    // 桌面弹窗直接开写；手机上不抢焦点（一进来就顶起键盘，做法那排按钮和选择行全被挤出视野）
    setTimeout(() => $('schName').focus(), 50);
  }
}



/* 技能卡片墙的搜索词（2026-10-26 用户要求："加个搜索" —— 28 个技能靠滚找不着）。
   **不放进 S**：它只对这一页有意义，重进就清空；放全局状态里会被位置记忆之类的序列化
   顺手带走，也没人需要它跨页活着。 */
let skQ = '';

/**
 * 技能按搜索词过滤：命中**技能名 / 描述**任一处即留（不区分大小写）。
 * 正文（SKILL.md 的 Markdown）**不参与** —— 28 份方法论里"流程""代码"遍地都是，
 * 搜出来一大片命中，那不叫搜索。而且 2026-11-22 起正文根本不进界面（技能弹窗只有简介），
 * 更没法拿它搜。
 */
function skillMatches(s, q) {
  return `${s.name}\n${s.description ?? ''}`.toLowerCase().includes(q);
}

export function renderSkillCards() {
  S.skill = null;
  skQ = ''; // 每次进这一页都从"看全部"开始，别把上次的词带进来
  showView('settings');
  const rows = S.skills ?? [];
  $('settingsView').innerHTML = `
    ${headRow('<b>技能</b>', `<div class="sk-search"><input id="skSearch" type="search" autocomplete="off" spellcheck="false" placeholder="搜技能名 / 描述" /></div>`)}
    <div class="detail-body">
      <section class="fx">
        <div class="fx-head">
          <label>全部技能 <span class="count" id="skCount">${rows.length}</span></label>
          <button class="btn-sm" id="skNew">＋ 新建技能</button>
        </div>
        <div id="skGrid"></div>
      </section>
    </div>`;
  $('skNew').onclick = (e) => openAddMenu(skillAddItems(), e.currentTarget);
  // 搜索：**只重画卡片墙**（#skGrid 与计数），不整页 innerHTML —— 整页重画输入框会失焦，
  // 打一个字框就瞎了、没法连着输（专家库那条踩过同一个坑）。
  $('skSearch').oninput = () => {
    skQ = $('skSearch').value;
    paintSkillGrid();
  };
  paintSkillGrid();
}

/** 技能卡片墙本体：读 S.skills 现画（首屏和搜索共用这一份）。筛选时计数显示「命中 / 总数」。 */
function paintSkillGrid() {
  const rows = S.skills ?? [];
  const q = skQ.trim().toLowerCase();
  const list = q ? rows.filter((s) => skillMatches(s, q)) : rows;
  $('skCount').textContent = q ? `${list.length} / ${rows.length}` : String(rows.length);
  $('skGrid').innerHTML = !rows.length
    ? '<div class="dim" style="padding:14px 16px">还没有技能 —— 点右上角「＋ 新建技能」，或从本地导入一个 SKILL.md。</div>'
    : list.length
      ? `<div class="sk-grid">${list
          .map(
            (s) => `<div class="sk-card${s.builtin ? ' builtin' : ''}" data-sk="${esc(s.name)}">
                    <div class="sk-head">
                      <div class="avatar skill">${esc(initial(s.name))}</div>
                      <div class="who">
                        <b>${esc(s.name)}${s.builtin ? '<em class="tag-dim" title="内置技能：只允许用，不许改（不能编辑、不能删、不能覆盖导入）">内置</em>' : ''}</b>
                      </div>
                    </div>
                    <div class="sub">${esc((s.description || '').trim() || '（还没写描述 —— 模型靠这一句决定什么时候用它）')}</div>
                  </div>`,
          )
          .join('')}</div>`
      : `<div class="empty" style="padding:36px 12px">没有匹配「${esc(skQ.trim())}」的技能 —— 试试技能名或描述里的词。</div>`;
  $('skGrid').querySelectorAll('[data-sk]').forEach((el) => {
    // 2026-11-22 起点卡片开**弹窗**（只看简介），不再跳编辑页
    el.onclick = () => openSkillCard(el.dataset.sk).catch((e) => toast(e.message, 'error'));
  });
}



/* ＋ 的选择改成了浮层菜单（见 openAddMenu / skillAddItems） */

/** 新建：弹窗填三个字段 */
export function newSkill() {
  $('nSkillName').value = '';
  $('nSkillDesc').value = '';
  $('nSkillBody').value = '';
  $('skillDlg').showModal();
  setTimeout(() => $('nSkillName').focus(), 30);
}



/* ---------------------------------------------------------- 从本地导入 */

export let importFound = [];


export const importPicked = new Set();



export function renderImportList() {
  if (!importFound.length) {
    $('impList').innerHTML = '<div class="dim" style="padding:12px 2px">没扫到 SKILL.md</div>';
    return;
  }
  $('impList').innerHTML = importFound
    .map(
      (s, i) => `<label class="member">
        <input type="checkbox" value="${i}" ${importPicked.has(s.dir) ? 'checked' : ''} ${s.alreadyInPool ? 'disabled' : ''} />
        <span>${esc(s.name)}${s.alreadyInPool ? '<em class="tag-inline">库里已有</em>' : ''}</span>
        <em title="${esc(s.dir)}">${esc(cut(s.dir, 34))}</em>
      </label>`,
    )
    .join('');
  $('impList').querySelectorAll('input[type=checkbox]').forEach((el) => {
    el.onchange = () => {
      const s = importFound[Number(el.value)];
      if (el.checked) importPicked.add(s.dir);
      else importPicked.delete(s.dir);
    };
  });
}



export async function scanImport(root) {
  $('impHint').textContent = '扫描中…';
  try {
    const d = await post('/api/skills/discover', { root });
    importFound = d.found;
    importPicked.clear();
    for (const s of importFound) if (!s.alreadyInPool) importPicked.add(s.dir);
    const fresh = importFound.filter((s) => !s.alreadyInPool).length;
    $('impHint').textContent = `扫到 ${importFound.length} 个，其中 ${fresh} 个还没进库（已默认勾上）。`;
    renderImportList();
  } catch (err) {
    $('impHint').textContent = '';
    $('impList').innerHTML = `<div class="dim" style="padding:12px 2px">${failHtml(err)}</div>`;
  }
}



export function openImportDialog() {
  $('impRoot').value = S.repoRoot || '';
  $('impList').innerHTML = '';
  $('importDlg').showModal();
  scanImport($('impRoot').value);
}



export function renderSkillEditor(skill, isNew, linkedPersonas) {
  const filePath = `${S.skillsRoot || 'skills'}\\${skill.name}\\SKILL.md`;
  /* 内置技能 = 只读态（2026-10-22 用户拍板）：字段照常看得全，但改不了、删不了。
     闸真正在服务端（PUT/DELETE/覆盖导入都会 403），这里只是不摆按钮 —— 两边都要有。 */
  const ro = !!skill.builtin;
  // 左栏只写「设置」；页头是面包屑「设置 › 技能 › 名字」（2026-10-20 用户要求：
  // 点进详情页后顶部要面包屑），名字/描述/文件路径都在正文 hero 里，页头不重复。
  // 布局照**员工详情页**：hero（头像 + 名字 + 一句话 + 操作按钮）+ 分组卡片 + 左标签右内容。
  // 保存/删除从底部搬到了 hero 右侧的 .hero-actions —— 跟员工详情同一个位置（用户要求）。
  $('settingsView').innerHTML = `
    ${headRow(breadcrumb([{ label: '技能', to: 'skills' }, { label: skill.name }]))}
    <div class="detail-body">
      <div class="p-head">
        <div class="avatar">${esc(initial(skill.name))}</div>
        <div class="p-head-main">
          <h2>${esc(skill.name)}</h2>
          <div class="p-desc">${esc((skill.description || '').trim() || '（还没写描述 —— 模型靠这一句决定什么时候用它）')}</div>
          <div class="p-meta">
            <span class="pill">${
              linkedPersonas.length ? `${linkedPersonas.length} 个员工在用` : '还没挂给任何人'
            }</span>
            ${ro ? '<span class="pill builtin">内置 · 只读</span>' : ''}
          </div>
          <div class="dim" style="font-size:11.5px;margin-top:2px">${esc(filePath)}</div>
        </div>
        <div class="hero-actions">
          ${
            ro
              ? /* 只读态不摆「保存 / 删除」—— 闸在服务端，这里只是别给按不动的按钮 */ ''
              : '<button id="sSave">保存</button>\n          <button class="danger" id="sDelete">删除</button>'
          }
        </div>
      </div>

      <div class="group-title">内容</div>
      <div class="group">
        <div class="form-row">
          <div class="row-label">名字</div>
          <input value="${esc(skill.name)}" readonly />
        </div>
        <div class="form-row top">
          <div class="row-label" title="决定「什么时候该用它」—— 模型先看这一句">描述</div>
          <div>
            <textarea id="sDesc" style="height:76px" ${ro ? 'readonly' : ''}>${esc(skill.description)}</textarea>
            <div class="dim" style="font-size:11.5px;margin-top:6px">
              只存一行：敲了回车会被并成空格（它要进 SKILL.md 的 description 字段，也要在列表里显示成一行）。
            </div>
          </div>
        </div>
        <div class="form-row top">
          <div class="row-label" title="什么时候用、做什么、做完长什么样。别写长 —— 贵在少而准">正文（Markdown）</div>
          <div>
            <!-- 预览/编辑（2026-10-22 用户实报："这里还是 markdown 格式"）：跟人物详情页
                 「职责与身份设定」同一套框 —— markdown 写少读多，默认预览；编辑才出源码。
                 只读技能（内置）不给切段，只预览（textarea 也 readonly）。 -->
            <div class="instr-wrap">
              <div class="instr-head">
                <div class="counter" id="sBodyCount"></div>
                ${ro ? '' : `<div class="seg seg-sm" id="sBodySeg">
                  <button type="button" data-m="view" class="on">预览</button>
                  <button type="button" data-m="edit">编辑</button>
                </div>`}
              </div>
              <div id="sBodyView" class="md-view"></div>
              <textarea id="sBody" hidden ${ro ? 'readonly' : ''}>${esc(skill.body)}</textarea>
            </div>
          </div>
        </div>
      </div>

      <div class="fx-head" style="margin-top:22px">
        <div class="group-title" style="margin:0">挂载</div>
        <button class="btn-sm" id="sAssign">＋ 添加到数字员工</button>
      </div>
      <div class="group">
        <div class="form-row top">
          <div class="row-label">挂在哪些员工上</div>
          <div>
            <div class="chips">
              ${linkedPersonas.length
                ? linkedPersonas.map((p) => `<span class="chip" style="padding:1px 10px">${esc(p.name)}</span>`).join('')
                : '<span class="dim" style="font-size:12px">还没挂给任何人</span>'}
            </div>
          </div>
        </div>
      </div>
    </div>`;

  /*
   * 正文预览/编辑（2026-10-22）：跟人物详情页「职责与身份设定」同一套做法。
   *   · 预览渲染的是 textarea **现值**（当前草稿）—— 编辑一半切过去看到的就是刚写的，
   *     切回编辑一个字不少；
   *   · 编辑态随内容撑高（fitSBody），内层不出滚动条，滚动只留外层页面一条；
   *   · 只读技能（内置）：没有 #sBodySeg，监听带 ?. 兜底，停在预览。
   */
  const sBodyEl = $('sBody');
  const sBodyViewEl = $('sBodyView');
  const fitSBody = () => {
    if (!sBodyEl || sBodyEl.hidden) return;
    sBodyEl.style.height = 'auto';
    sBodyEl.style.height = `${sBodyEl.scrollHeight}px`;
  };
  const syncSBodyCount = () => {
    const c = $('sBodyCount');
    if (c) c.textContent = (sBodyEl?.value ?? '').trim().length + ' 字';
  };
  const renderSBodyView = () => {
    const val = sBodyEl?.value ?? '';
    sBodyViewEl.innerHTML = val.trim() ? mdRender(val) : '<div class="md-empty">还没写正文。</div>';
  };
  const setSBodyMode = (m) => {
    if (m === 'edit' && ro) return; // 内置技能只读，切不过去
    sBodyViewEl.hidden = m === 'edit';
    sBodyEl.hidden = m !== 'edit';
    if (m === 'edit') {
      fitSBody();
      sBodyEl.focus();
    } else {
      renderSBodyView();
    }
    $('sBodySeg')?.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.m === m));
  };
  $('sBodySeg')?.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-m]');
    if (b) setSBodyMode(b.dataset.m);
  });
  sBodyEl?.addEventListener('input', () => {
    syncSBodyCount();
    fitSBody();
  });
  syncSBodyCount();
  renderSBodyView();

  if ($('sSave')) $('sSave').onclick = async () => {
    try {
      await api('/api/skills/' + encodeURIComponent(skill.name), {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ description: $('sDesc').value, body: $('sBody').value }),
      });
      await load();
      await openSkill(skill.name);
    } catch (err) { toast(err.message, 'error'); }
  };

  if ($('sDelete')) $('sDelete').onclick = async () => {
    if (!(await confirmDo(`删掉技能「${skill.name}」？\n文件会被删除，所有挂载一并解除。`))) return;
    try {
      await api('/api/skills/' + encodeURIComponent(skill.name), { method: 'DELETE' });
      S.skill = null;
      await load();
      openSettings('skills'); // 删完回卡片列表
    } catch (err) { toast(err.message, 'error'); }
  };


  $('sAssign').onclick = () => openSkillAssignDialog(skill.name, linkedPersonas.map((p) => p.id));
}



/* ------------------------------------ 技能 → 发给数字员工（反方向挂载） */

/**
 * 把一个**技能**发给若干个数字员工。
 *
 * 跟员工详情里的「关联技能」是**同一件事的反方向**（那张表的两个视角）：
 *   · 员工详情：给这个人挑几个技能
 *   · 这里：  把这个技能发给几个人
 * 两边落的是同一张表 persona_skills，所以页面上的名单天然一致 ——
 * 别把"方向"当成两套数据去做。
 *
 * 已经挂上的那些**列出来但点不动**（locked + 「已挂载」标签）：看得见现状，
 * 又不会让人重复点一遍；要解除去员工详情（那边才有 × 的入口）。
 */
export let skAssignSkill = null;


export let skAssignLinked = [];


export const skAssignPicked = new Set();



export function renderSkAssignList() {
  const q = ($('skAssignSearch').value || '').trim().toLowerCase();
  // 被锁员工不进名单：专家包雇来的（p-expert-*），技能随出厂定义固定，列出来也点不了
  // （服务端同判据：experts.lockKindOf）。2026-12-07 起员工不再分内置 / 自建。
  const rows = (S.personas ?? [])
    .filter((p) => !String(p.id || '').startsWith('p-expert-'))
    .filter((p) => !q || p.name.toLowerCase().includes(q));
  $('skAssignList').innerHTML = rows.length
    ? rows
        .map((p) => {
          const has = skAssignLinked.includes(p.id);
          return `<label class="member${has ? ' locked' : ''}">
            <input type="checkbox" value="${esc(p.id)}" ${has ? 'checked disabled' : skAssignPicked.has(p.id) ? 'checked' : ''} />
            <span>${esc(p.name)}${has ? '<em class="tag-inline">已挂载</em>' : ''}</span>
          </label>`;
        })
        .join('')
    : '<div class="dim" style="padding:10px 2px">没找到</div>';
  $('skAssignList').querySelectorAll('input:not([disabled])').forEach((el) => {
    el.onchange = () => {
      if (el.checked) skAssignPicked.add(el.value);
      else skAssignPicked.delete(el.value);
      paintSkAssignOk();
    };
  });
}



/** 底栏那颗按钮上的数字就是"这一次要加几个"（已在位的那些不算） */
export function paintSkAssignOk() {
  const n = skAssignPicked.size;
  const btn = $('skAssignOk');
  btn.textContent = n ? `添加（${n}）` : '添加';
  btn.disabled = !n;
}



export function openSkillAssignDialog(skillName, linkedIds) {
  skAssignSkill = skillName;
  skAssignLinked = linkedIds;
  skAssignPicked.clear();
  $('skAssignName').textContent = skillName;
  $('skAssignSearch').value = '';
  renderSkAssignList();
  paintSkAssignOk();
  $('skAssignDlg').showModal();
  setTimeout(() => $('skAssignSearch').focus(), 30);
}
