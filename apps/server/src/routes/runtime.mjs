/* routes/runtime.mjs —— 2026-10-22 由 server.mjs 按域拆出，handler 逻辑原样搬运。
 * 主分发顺序（先匹配先赢）见 ./chain.mjs 的 CHAIN。 */

import path from 'node:path';
import { sendJson, fail, readBody } from '../http.mjs';
import { withExternals } from '../runtime-view.mjs';
import { SERVER } from '../server-state.mjs';
import { port, host, hostSource, writeListenHost, normalizeListenHost } from '../config.mjs';
import * as netmode from '../netmode.mjs';
import * as runtimes from '../runtimes.mjs';
import * as store from '../store.mjs';
import * as runtimeUpdates from '../runtime-updates.mjs';
import * as cliModels from '../cli-models.mjs';
import * as lanAnnounce from '../lan-announce.mjs';
// 网络周界闸（security/ipallow.mjs）的名单校验与归一化 —— 写库前把脏数据挡住
import { normalizeIpList, normalizeDomain, clientIpOf, ipAllowed } from '../security/ipallow.mjs';

export async function handleRuntime(req, res, url) {
  const devices = /^\/api\/devices$/.exec(url.pathname);
  const oneDevice = /^\/api\/devices\/([^/]+)$/.exec(url.pathname);
  const renameDevice = /^\/api\/devices\/([^/]+)\/rename$/.exec(url.pathname);
  const addOne = /^\/api\/devices\/([^/]+)\/runtimes$/.exec(url.pathname);
  const oneRuntime = /^\/api\/devices\/([^/]+)\/runtimes\/([^/]+)$/.exec(url.pathname);
  const modelsOne = /^\/api\/runtimes\/([^/]+)\/models$/.exec(url.pathname);
  const updatesList = url.pathname === '/api/runtimes/updates';
  const updatesStatus = url.pathname === '/api/runtimes/updates/status';
  const installOne = url.pathname === '/api/runtimes/install';

  /**
   * 运行时更新（2026-12-07，用户拍板放开「只识别不代装」的红线）。
   *
   *   GET  /api/runtimes/updates         检查所有已接入的 CLI：当前版本 / 最新版 / 怎么更新
   *   POST /api/runtimes/updates         body { ids: [] } 或 { all: true } → 后台开装
   *   GET  /api/runtimes/updates/status  更新任务的进度（前端轮询）
   *
   * 为什么 POST 走 202 + 轮询：一次 npm 安装几十秒，HTTP 请求挂着等不合适
   * （与班底自身的 /api/update/* 同一个范式）。
   */
  if (updatesStatus && req.method === 'GET') {
    return sendJson(res, 200, runtimeUpdates.status());
  }
  if (updatesList && req.method === 'GET') {
    const force = url.searchParams.get('force') === '1';
    return sendJson(res, 200, await runtimeUpdates.checkAll({ force }));
  }
  if (updatesList && req.method === 'POST') {
    const body = await readBody(req);
    const st = await runtimeUpdates.startUpdate({ ids: body?.ids ?? null, all: body?.all === true });
    return sendJson(res, 202, st);
  }
  /* 安装（2026-12-07）：用户点「安装」才跑 npm install -g；装完自动探测并接入。
     同样后台跑、用 /api/runtimes/updates/status 轮询（更新与安装共用一个任务单例）。 */
  if (installOne && req.method === 'POST') {
    const body = await readBody(req);
    return sendJson(res, 202, await runtimeUpdates.startInstall({ family: String(body?.family ?? '') }));
  }

  /** 这个运行时能用哪些模型 —— 每个族各找各的源头；查不到就如实说（见 cli-models.mjs） */
  if (req.method === 'GET' && modelsOne) {
    const rt = runtimes.resolveForRun(decodeURIComponent(modelsOne[1]));
    if (!rt) return fail(res, 404, 'E2021', '没有这个运行时');
    return sendJson(res, 200, await cliModels.forRuntime(rt));
  }

  /** 可添加的协议族（「添加运行时」里那三个选项） */
  if (req.method === 'GET' && url.pathname === '/api/runtime-families') {
    return sendJson(res, 200, { families: runtimes.publicFamilies() });
  }

  /**
   * 检测一个**还没建**的路径行不行（跑一次 `--version`）。
   *
   * 留在契约里、当前无 UI 消费（「按路径接入」弹窗已撤）：见 docs/01-迭代版本包/产品决策.md「2026-11-04 不代装运行时」。
   * 会先过一遍 `resolveCliPath` —— 用户填目录时把它解析成里面的可执行文件，
   * 并把解析结果回给前端（让人看见实际用的是哪个文件）。
   */
  if (req.method === 'POST' && url.pathname === '/api/runtimes/test') {
    const body = await readBody(req);
    if (!runtimes.FAMILIES[body.family]) {
      return fail(res, 400, 'E1018', `不支持这个协议族：${body.family}`);
    }
    const given = String(body.path ?? '').trim();
    if (!given) return fail(res, 400, 'E1019', '先填一个安装目录或可执行文件路径');
    const resolved = runtimes.resolveCliPath(body.family, given);
    const r = await runtimes.probePath(body.family, resolved);
    return sendJson(res, 200, {
      ok: !!r.ok,
      version: r.version ?? null,
      error: r.error ?? null,
      path: resolved,
    });
  }

  /**
   * 探测这台机器上装了哪些 agent CLI，顺带跑一次 `--version` 拿版本号。
   *
   * **靠按钮点，不做定时扫描** —— 这是"我换机器了 / 我刚装了个 CLI"才需要的事。
   * 找路径是纯本地 stat（几毫秒）；版本号要 spawn 进程（每族约 0.2 秒），
   * 所以只探**第一个能用的候选**，不是把每个候选都跑一遍。
   */
  if (req.method === 'GET' && url.pathname === '/api/runtimes/detect') {
    const families = runtimes.detectAll();
    await Promise.all(
      families.map(async (f) => {
        const first = f.candidates.find((c) => c.usable);
        if (!first) return;
        const r = await runtimes.probePath(f.id, first.path);
        f.version = r.ok ? r.version ?? null : null;
        f.versionError = r.ok ? null : r.error ?? null;
      }),
    );
    return sendJson(res, 200, { families });
  }

  /**
   * 这台机器的**形态**（2026-10-16 起；2026-11-03 起"对外服务"这一维整个删除）。
   *
   *   · 监听地址 —— **永远对外**（`BANDI_HOST` 可覆盖，缺省 `0.0.0.0`），是启动配置的事，
   *     界面上没有开关、没有「重启」。曾经管这个的 `allowLan` 键与 `/api/restart` 已删。
   *
   * 多机节点的角色位（`acceptNodes`，总机/分机）已随多机节点子系统于 2026-11-09 删除。
   *
   * 真值存在数据目录的 `netmode.json` 里（`netmode.mjs`）。
   */
  if (url.pathname === '/api/lan') {
    if (req.method === 'POST') {
      const body = await readBody(req);
      /*
       * **监听地址**（2026-11-04 用户：界面上那句"监听由启动配置决定，界面不改"
       * 是实现时自作主张加的口径，不是他的设计。要做成 1Panel 那样：面板里能改、
       * 重启生效、升级重装都不丢）。
       *
       * 值存数据目录的 `config.json`（`writeListenHost`）—— **不是** systemd 单元、
       * 也不是部署参数：单元每次安装都会被 `deploy/install.sh` 重新生成，11-04 的
       * 事故就是三次升级把 `0.0.0.0` 写回 `127.0.0.1`，局域网访问全断。
       *
       * `BANDI_HOST` 环境变量钉着时直接拒 —— 那不是"界面不给改"，是这个进程
       * **真的在听它**，写了也白写；先去掉变量（或 `bandi reset-host`）再改。
       */
      if (typeof body?.listenHost === 'string') {
        if (hostSource === 'env') {
          return fail(res, 400, 'E1053', `监听地址被启动参数钉着（BANDI_HOST=${process.env.BANDI_HOST}）—— 界面改不动它。去掉那个变量（或 bandi reset-host）再改。`);
        }
        const want = normalizeListenHost(body.listenHost);
        if (!want) {
          return fail(res, 400, 'E1054', '监听地址写不对：给 0.0.0.0（所有网卡）/ 127.0.0.1（只听本机）/ 具体 IPv4');
        }
        writeListenHost(want);
        console.log(`[网络] 监听地址 → ${want}（重启控制面后生效）`);
        return sendJson(res, 200, { ok: true, listenHost: want, needRestart: want !== SERVER.boundHost });
      }
      const patch = {};
      /*
       * 远程连接总闸（2026-11-08）：「这台机器 → 允许同账号设备连接」。
       * 关 = 非本机来源一律 403（E3005，guardNetwork 最先拦），本机直连不受影响。
       * **立即生效、不重启** —— 它是请求入口的运行期判定，不碰 `listen()` 的 bind 地址
       * （bind 仍由 listenHost / BANDI_HOST 管，那是另一回事，界面不再暴露）。
       */
      if (typeof body?.remoteAccess === 'boolean') patch.remoteAccess = body.remoteAccess;
      /*
       * 网络周界（2026-11-03，安全页「网络访问」卡）：授权 IP 白名单 + 域名绑定。
       * 名单**先整体校验再入库**（一条写错就整份不存 —— 存一半等于让人以为防住了）；
       * 域名归一化到纯主机名，空串 = 清除绑定。
       */
      if (Array.isArray(body?.whitelistIps)) {
        const { ips, bad } = normalizeIpList(body.whitelistIps);
        if (bad.length) return fail(res, 400, 'E1052', `授权 IP 里有写不对的：${bad.join('、')}（每行一个 IP 或网段，如 192.168.5.9 / 192.168.5.0/24）`);
        patch.whitelistIps = ips;
      }
      if (typeof body?.whitelistEnabled === 'boolean') patch.whitelistEnabled = body.whitelistEnabled;
      if (typeof body?.boundDomain === 'string') patch.boundDomain = normalizeDomain(body.boundDomain);
      /*
       * **开启白名单时自动把你当前的 IP 加进名单**（防锁死）：界面保存的瞬间，
       * 你的浏览器就来自某个 IP —— 它不在名单里的话，保存成功 = 你自己立刻 403。
       * 本机直连本来就放行（127.0.0.1），这条主要救的是从局域网/公网管理服务器的场景。
       */
      let addedMyIp = null;
      if (patch.whitelistEnabled === true) {
        const list = patch.whitelistIps ?? netmode.readNetMode().whitelistIps;
        const mine = clientIpOf(req);
        if (mine && !ipAllowed(mine, list)) {
          patch.whitelistIps = [...list, mine];
          addedMyIp = mine;
        }
      }
      if (Object.keys(patch).length) netmode.writeNetMode(patch);
      const now = netmode.readNetMode();
      if (typeof patch.whitelistEnabled === 'boolean') {
        console.log(`[网络] 授权 IP 白名单：${patch.whitelistEnabled ? '开' : '关'}（${now.whitelistIps.length} 条${addedMyIp ? `，已自动加入你的 IP ${addedMyIp}` : ''}）`);
      }
      if (typeof patch.remoteAccess === 'boolean') {
        console.log(`[网络] 远程连接总闸：${patch.remoteAccess ? '开（别的设备可以连）' : '关（只允许本机访问）'}（立即生效）`);
      }
      if (patch.boundDomain !== undefined && patch.boundDomain !== '') {
        console.log(`[网络] 域名绑定：${patch.boundDomain}（仅本机直连与该域名可访问）`);
      }
      /*
       * UDP 应答器已下线（lan-announce.mjs 只剩状态存根）；sync 照调保形状，
       * 让"状态里报的端口"跟当前进程对得上。
       */
      lanAnnounce.sync({ ...now, boundHost: SERVER.boundHost, httpPort: port });
      if (addedMyIp) return sendJson(res, 200, { ok: true, addedYourIp: addedMyIp });
    }
    const nm = netmode.readNetMode();
    const boundLan = !netmode.isLoopback(SERVER.boundHost); // 实际听着非回环吗（BANDI_HOST=127.0.0.1 调试时才是 false）
    return sendJson(res, 200, {
      // 远程连接总闸（2026-11-08）：界面上「允许同账号设备连接」开关直读这一位
      remoteAccess: nm.remoteAccess,
      // 网络周界（2026-11-03，安全页「网络访问」卡）。yourIp：界面提示"你会被自动加进名单"用
      whitelistEnabled: nm.whitelistEnabled,
      whitelistIps: nm.whitelistIps,
      boundDomain: nm.boundDomain,
      yourIp: clientIpOf(req),
      host: SERVER.boundHost, // **实际**听着的
      /*
       * 监听地址的完整状态（2026-11-04，界面「监听地址」卡直接用这一块）：
       *   · `host`     这个进程**现在**听的（`SERVER.boundHost`，重启后才变）；
       *   · `wanted`   配置要它听的（config.json / BANDI_HOST / 缺省）；
       *   · `source`   谁定的：env（界面不能改）/ config（界面改过）/ default；
       *   · `needRestart` 改了还没重启 —— 界面据此提示"重启生效"。
       */
      listen: {
        host: SERVER.boundHost,
        wanted: host,
        source: hostSource,
        editable: hostSource !== 'env',
        port,
        needRestart: host !== SERVER.boundHost,
      },
      boundLan,
      port,
      // 摆给用户看"让别的机器连这个地址"（也是加入命令里该用的地址）
      urls: netmode.lanUrls(port),
      discovery: lanAnnounce.state(),
    });
  }

  /*
   * 已卸载的运行时自动退场（2026-12-07，借 magpie 的体验）：打开运行时页先清一遍。
   * 纯 stat（没失效记录就不起进程），两条同时成立才删 —— 文件没了 + 同族探不到能用的；
   * 详见 runtimes.pruneDetachedRuntimes。放在列表前：用户卸完 CLI 再打开这页，那两条
   * 记录"直接没了"，而不是留着「路径失效」。
   */
  if (req.method === 'GET' && (devices || oneDevice)) {
    try {
      runtimes.pruneDetachedRuntimes({
        listPersonas: () => store.listPersonas(),
        updatePersona: (id, patch) => store.updatePersona(id, patch),
      });
    } catch { /* 退场失败不该挡着列表；下次打开再试 */ }
  }

  if (req.method === 'GET' && devices) {
    return sendJson(res, 200, { devices: await Promise.all(runtimes.publicDevices().map(withExternals)) });
  }

  if (req.method === 'GET' && oneDevice) {
    const d = runtimes.publicDeviceById(decodeURIComponent(oneDevice[1]));
    return d ? sendJson(res, 200, { device: await withExternals(d) }) : fail(res, 404, 'E2037', '没有这台设备');
  }

  /**
   * 给一台机器起名（「重命名机器」）。
   *
   * 改的是**机器名**，不动**主机名** —— 主机名是那台机器自报的事实，改不了也不该改。
   * 存在 `runtimes.json`；传空字符串就恢复默认（回主机名）。
   * body：`{ label }`。
   */
  if (req.method === 'POST' && renameDevice) {
    const did = decodeURIComponent(renameDevice[1]);
    const body = await readBody(req);
    const d = runtimes.renameDevice(did, body?.label ?? '');
    if (!d) return fail(res, 404, 'E2037', '没有这台设备');
    console.log(`[设备] 改名：${d.label}${d.renamed ? '' : '（恢复主机名）'}`);
    return sendJson(res, 200, { device: d });
  }

  // 加一个运行时实例
  if (req.method === 'POST' && addOne) {
    const did = decodeURIComponent(addOne[1]);
    const body = await readBody(req);
    const r = runtimes.addRuntime(did, body);
    if (r.error) return fail(res, 400, 'E1020', r.error);
    return sendJson(res, 201, { runtime: r.runtime, device: runtimes.publicDeviceById(did) });
  }

  /* PATCH 只服务列表页那颗启停开关（还有自愈测试改路径）。原来的详情页 2026-11-16 撤了 ——
     它用的 PUT（保存）/ DELETE（删运行时）/ POST .../probe（检测）三条一并清掉，
     CLI 详情不再可进，路径靠「识别本机运行时」自动探。 */
  if (req.method === 'PATCH' && oneRuntime) {
    const did = decodeURIComponent(oneRuntime[1]);
    const rid = decodeURIComponent(oneRuntime[2]);
    const body = await readBody(req);
    const next = runtimes.saveRuntime(did, rid, body);
    // 三种结果要分得开：没这个运行时（404）/ 给的值不合法（400）/ 改好了（200）
    if (!next) return fail(res, 404, 'E2022', '没有这个运行时');
    if (next.error) return fail(res, 400, 'E1021', next.error);
    return sendJson(res, 200, { runtime: next, device: runtimes.publicDeviceById(did) });
  }

  return false;
}

/** 插件市场：装 / 卸 / 启停 */
