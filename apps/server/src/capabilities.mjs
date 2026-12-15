/**
 * **能力清单**：平台「能做什么」的唯一事实源（2026-11-19；2026-12-06 改成「人话清单 + 发现口」）。
 *
 * 由来（实报 r-3e67b107）：注入给模型的台账句写着「要查全部卡用运行钥匙调
 * GET /api/tasks」—— 那段话是手写的，没给基址、没给请求头，而运行说明里又只提了
 * 钥匙变量名。模型信了这句话，连试 6 次命令都找不到入口，45.6 秒里 34 秒花在这上面；
 * 最后它把第一轮就已经想对的答案原样说了第二遍。
 *
 * 所以这里立两条规矩，改动这层时别破：
 *
 *   ① **能力清单锚在真源上** —— 能调什么 = `security/route-policy.mjs` 里 `run: true`
 *      的条目。下面每组挂 `ids`：组里任一条路由被撤，这组就不发；新增路由没进任何组，
 *      `smoke-persona-contract` 会红。不写"说了做不到"的话。
 *   ② **凡写"可以调 X"，必须同时给"怎么调"** —— 基址变量 + 请求头 +（2026-12-06 起）
 *      发现口 `GET /api/routes/runtime?k=`。宁可少写，也不写半句。
 *
 * 2026-12-06 为什么不再逐条列 `call`：14 条路径每轮全量注入，大部分能力这轮用不上，
 * 纯烧 token。改成「人话清单 + 一个发现口」后，清单仍按岗位/权限过滤，真到要调时
 * 现查 call / note —— 清单负责"有什么"，发现口负责"怎么调"。
 *
 * 反例留档：`- 你的任务台账：当前没有未完的卡（要查全部卡用运行钥匙调 GET /api/tasks）`
 * 就是第 ② 条的反面教材 —— 它没有出现在这里，而是被删掉了；台账句只讲状态，不讲路径。
 */
import { ROUTES } from './security/route-policy.mjs';
import { can } from './roles.mjs';

/** 平台基址：运行态注入到子进程环境里（runs.mjs 的 agentEnv），不是配置文件 */
export const CONTROL_URL_ENV = 'BANDI_CONTROL_URL';
/** 每轮现发的运行钥匙（收尾吊销），同样走环境变量 */
export const RUN_TOKEN_ENV = 'BANDI_RUN_TOKEN';
/** 调平台接口时带这个头 */
export const RUN_TOKEN_HEADER = 'X-Bandi-Run-Token';

/**
 * 运行钥匙能调的接口。**只读 route-policy**，这里不新增任何路径 ——
 * 新增一条能力 = 在 ROUTES 里加 `run: true` + `call`，两处不会再漂。
 */
export function runTokenCalls() {
  return ROUTES.filter((r) => r.run && r.call).map((r) => ({
    id: r.id,
    call: r.call,
    // note 是给人看的注释，可能很长；取前 40 字够模型判断"这条能不能满足我"
    note: briefNote(r.note),
  }));
}

/**
 * note → 一行用途。路线上的 note 是**给维护者看的**（为什么开这条、谁在用），
 * 直接把第一句搬给模型会出现"运行钥匙可读 × 4"这种零信息。
 *
 * 取法：括号里的正文优先（写 note 的人把真用途写在括号里，例如「（秘书台账：全部任务卡）」），
 * 前缀是"运行钥匙可读/可达"这类废话时尤其如此；否则取第一个分句。
 */
function briefNote(note) {
  const s = String(note ?? '').trim();
  if (!s) return '';
  const clip = (t) => (t.length > 40 ? `${t.slice(0, 40)}…` : t);
  const m = s.match(/^(.*?)[（(]([^）)]+)[）)]/);
  if (m && m[1].trim().length <= 10) return clip(m[2].trim());
  return clip((m ? m[1] : s).split(/[；;。]/)[0].trim());
}

/* 发现口自己也是 run 路由（见 route-policy 的 routes.runtime）；清单不重复列它。 */
const DISCOVERY_ID = 'routes.runtime';

/** run:true + call 的 id 集 —— 能力清单的唯一真源。 */
const RUN_IDS = new Set(ROUTES.filter((r) => r.run && r.call).map((r) => r.id));

/*
 * 人话能力清单：每组的 `ids` 都必须是 run:true 的路由（见 capGroups 的过滤）。
 * 文案是给人看的，id 是给机器对账的 —— 两边一起改，别只改文案。
 */
const COMMON_CAPS = [
  {
    ids: ['state.read', 'projects.list', 'tasks.list', 'persona.tasks'],
    text: '查台账（花名册人 / 谁在忙 / 会话 / 项目 / 全部任务卡 / 单人手上的活）',
  },
  { ids: ['runtimes.list'], text: '查运行时状态（机器名 / 版本 / 分机模式）' },
  { ids: ['persona.notes'], text: '查某个员工记住的口径与踩过的坑（经验簿）' },
  { ids: ['persona.facts'], text: '查某个员工跑通轮次里抽出的验证命令 / 常改文件（事实层）' },
  { ids: ['card.patch'], text: '改**自己建的 / 自己当群助手那张**卡（状态 / 重跑 / 取消 / 改派）' },
  { ids: ['card.pr'], text: '干完活把 PR 挂到卡上（关联 / 刷新 / 建 PR；合并一律走审阅流程或人来点）' },
  { ids: ['agent.gate'], text: '跑全量闸门（过没过 + 挂了哪几项 + 日志路径）' },
  { ids: ['agent.files'], text: '把本地文件发进聊天' },
];

/* 建卡权按岗位：只有 PM（card.create）拿得到，所以不进 COMMON。 */
const PM_CAPS = [
  {
    ids: ['agent.cards', 'agent.cards.batch'],
    text: '建卡立项（把拆出来的活立成任务卡；项目可省略，群派活默认用群关联项目）',
  },
  {
    ids: ['agent.cards.batch'],
    text: '补卡（补记已经发生的活：同接口带 backfill + 状态码，补记不重跑）',
  },
];

/* 交付权按权限：研发工程师与仓库管家（repo.deliver）拿得到。 */
const REPO_CAPS = [
  {
    ids: ['agent.deliver'],
    text: '交付：推送 → 开 PR（一条命令，别自己拼 git）。默认只推**已提交**；要带未提交改动必须 includeDirty:true + paths 点名。仓库按这次活的项目选，不按工作目录',
  },
];

/**
 * 这一份 brief 会发哪些组：先按岗位/权限挑，再按 route-policy 的 run:true 过滤。
 * 过滤是兜底：路由被撤时宁可不发，也不发"说了做不到"的文案；漏覆盖由冒烟兜。
 */
function capGroups({ pm = false, persona = null } = {}) {
  const groups = [
    ...COMMON_CAPS,
    ...(pm ? PM_CAPS : []),
    ...(persona && can(persona, 'repo.deliver') ? REPO_CAPS : []),
  ];
  return groups.filter((g) => g.ids.every((id) => RUN_IDS.has(id)));
}

/** 给冒烟/审计用：这份 brief 实际覆盖了哪些 run 路由 id（发现口除外，按 id 去重）。 */
export function capabilityRouteIds(opts = {}) {
  return [...new Set(capGroups(opts).flatMap((g) => g.ids))];
}

/**
 * 运行钥匙的说明块（2026-12-06 重构：从全量 API 路径 → 能力清单 + 发现口）。
 *
 * 保留的三条硬信息：钥匙每轮现发、别抄历史旧值、错误码含义
 * （贺韬抄旧钥匙 → 每轮 401 E2056，判断成"通道没恢复"）。
 */
export function runCredentialBrief({ pm = false, persona = null } = {}) {
  const caps = capGroups({ pm, persona });
  const discoveryReady = RUN_IDS.has(DISCOVERY_ID);

  const lines = [
    `【平台接口 · 运行钥匙】基址在环境变量 \`${CONTROL_URL_ENV}\`，钥匙在 \`${RUN_TOKEN_ENV}\`（这次运行现发、收尾作废、每轮都换）。`,
    `调的时候现场取这两个变量（别抄历史命令里的旧值），请求头 \`${RUN_TOKEN_HEADER}\`。`,
    `两个变量**已经注入你的进程**，不必先 echo 验证、直接拼进命令；取到空值基本都是 shell 语法不对（PowerShell 要 \`$env:NAME\`，bash/curl 是 \`$NAME\`）。`,
    `\`401 E2056\` = 旧/错钥匙（重取一次重试，不是权限问题）；\`403 E4034\` = 这个接口不归运行钥匙管（没开 run:true，路径猜错也报它）；` +
      `\`404 E4090\` = 路径没登记。路径不对先查下面的发现口，**别去改 route-policy 登记**。`,
    ``,
    `**你的能力清单**（下面这些能调，之外的一律不存在，别猜路径）：`,
    ...caps.map((c) => `  - ${c.text}`),
    ``,
    discoveryReady
      ? `路径不确定时，用运行钥匙查 \`GET /api/routes/runtime?k=<关键词>\`（回 call / note，只列你能调的；这个口本身也归运行钥匙）。`
      : `路径不确定时，先问雇主 —— 当前运行钥匙没开路径查询口（别猜，也别去改权限清单）。`,
    `调 API 用 Invoke-RestMethod 拼上面两个环境变量（Linux / macOS 用 curl）；历史命令里的请求体可参考，但钥匙别抄旧值 —— 每次现场取。`,
  ];
  return lines.join('\n');
}
