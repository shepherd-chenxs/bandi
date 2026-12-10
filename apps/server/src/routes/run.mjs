/* routes/run.mjs —— 2026-10-22 由 server.mjs 按域拆出，handler 逻辑原样搬运。
 * 主分发顺序（先匹配先赢）见 ./chain.mjs 的 CHAIN。 */

import { sendJson, fail } from '../http.mjs';
import * as store from '../store.mjs';
import * as runs from '../runs.mjs';

export async function handleRun(req, res, url) {
  const stream = /^\/api\/runs\/([^/]+)\/stream$/.exec(url.pathname);
  const abort = /^\/api\/runs\/([^/]+)\/abort$/.exec(url.pathname);
  const evidence = /^\/api\/runs\/([^/]+)\/evidence$/.exec(url.pathname);
  const summary = /^\/api\/runs\/([^/]+)\/summary$/.exec(url.pathname);

  /*
   * **耗时摘要**（2026-11-19）：与 evidence 是两件事 —— 那个答"调了什么工具"，
   * 这个答"时间花在哪"（模型往返几次、第一次出话在几秒、之后又空转多久）。
   * 排障时不想再手写 SQL 拼时间轴（实报 r-3e67b107 就拼了五轮）。
   */
  if (req.method === 'GET' && summary) {
    const sm = store.summarizeRun(decodeURIComponent(summary[1]));
    if (!sm) return fail(res, 404, 'E2036', '这次运行不存在（或已被清理）');
    return sendJson(res, 200, sm), true;
  }

  /*
   * 证据索引（2026-11-09 检修 P2）：回话正文不贴命令/输出，前端「证据」按钮点它拿
   * 一份**摘要**（工具名/目标/错误/时长），完整细节仍走 /stream 回放。
   * 只读、只回索引，不把上千条事件或大段输出怼给界面。
   */
  if (req.method === 'GET' && evidence) {
    const ev = store.compactRunEvidence(decodeURIComponent(evidence[1]));
    if (!ev) return fail(res, 404, 'E2036', '这次运行不存在（或已被清理）');
    return sendJson(res, 200, ev), true;
  }

  if (req.method === 'GET' && stream) {
    /*
     * 断线重连：浏览器**自动**带上 `Last-Event-ID`（= 它收到的最后一个 `id:`），
     * 原样交给 subscribe，只补发缺的那一段。
     * 改前是**全量重放** —— 每次重连都把那半段回话再追加一遍（用户看到重复）。
     */
    const runId = decodeURIComponent(stream[1]);
    const ok = runs.subscribe(runId, res, req.headers['last-event-id']);
    if (!ok) {
      /*
       * **孤儿运行自动收口**（2026-12-10 实报：刷新后聊天页永远停在「准备中 / 正在工作 00:00」）。
       * 内存里没有这次运行、库里也没有终止事件 —— 它不可能再推进（服务重启或进程退出）。
       * 以前只回 404，EventSource 会无限重连、界面一直假装在跑；这里按启动巡检同一口径判死
       * （落 failed + 会话状态 + 补一条 __done），下一次重连就能重放完并收尾。
       */
      store.reapStaleRun(runId);
      fail(res, 404, 'E2035', '这次运行认不出来（不存在，或它那次进程已经没了）');
    }
    return true;
  }

  if (req.method === 'POST' && abort) {
    const runId = decodeURIComponent(abort[1]);
    // **先记下"是人停的"**（要在 abort 之前写，子进程被掐时 promise 会立刻以异常收尾）
    const live = runs.getRun(runId);
    if (live) live.stoppedByUser = true;

    const run = runs.getRun(runId);
    if (!run) {
      // 内存里没有 = 那次进程已经不在了（重启过、或进程异常退出）。
      // ⚠️ **只收拾"库里还写着跑中"的**：正常跑完的运行会从内存里移除，
      //    但它状态已经是 完成/已停止 —— 再盖成「中断」就是篡改事实（踩过：
      //    人点了停止，结果状态显示"中断"，还把这一步永远留在「进行中」）。
      const row = store.getRunStatus(runId);
      if (row?.status === 'running') {
        store.finishRun(runId, { status: 'interrupted', error: '运行已不在（服务重启或进程退出）' });
        return sendJson(res, 200, { ok: true, note: '那次运行已经不在内存里了，已标记为中断' });
      }
      return sendJson(res, 200, { ok: true, note: '这次运行已经结束了' });
    }
    // 远端那次跑在**别的机器**上：这边没有子进程可掐 —— 走"下一个事件批次把话带过去"那条路
    if (run.remote) {
      runs.abortRemote(runId);
      return sendJson(res, 200, { ok: true, note: '这次跑在远端节点上，已告诉它停下' });
    }
    // requestStop = 掐子进程 + **上看门狗**：退出通知等不来（孙进程占着管道、kill 失效）
    // 就 5 秒后强制收尾，别让会话被"他还在跑上一条"永远闸死（2026-10-23 实报）
    runs.requestStop(runId);
    return sendJson(res, 200, { ok: true });
  }

  return false;
}

