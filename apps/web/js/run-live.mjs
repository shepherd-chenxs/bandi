/* run-live.mjs —— 一轮运行的**直播回话状态机**（2026-11-08 起，聊天页 / 任务卡讨论区共用）。
 *
 * 用户口径（两次实报收口）：
 *   · 「单行气泡刷日志，显示什么不重要，重要的是在动」—— 跑着的时候界面上只该有一行在刷
 *     （进度胶囊：思考片段 / 正在跑的工具 / 阶段词），不该把中间过程一段段铺出来；
 *   · 「真正的回复出来后代替这个单行日志气泡」—— 正文是**替换**那一行，不是并排/堆叠。
 *
 * 关键取舍（2026-11-09 英文运行实报后定）：
 *   模型（尤其英文工作流）会在每次工具调用之间"解说"一句，这些 text 事件在事件流里
 *   跟真正的回复**长得一模一样**，没法提前区分。所以：**text 一律不直播**，先攒着；
 *   一旦后面又来个工具事件，说明刚才那段是中间话 → 直接丢掉；到这一轮收尾
 *   （turn_end / onDone）还没被工具事件顶掉的，才是真正的回复 —— 这时才顶掉日志行、
 *   把正文落进同一颗泡里。代价是回复不逐字流出来（收尾时整段落），换来的是"整轮只有
 *   一行在动"，这是用户明确选的那一侧。
 *
 * 2026-12-11 **原生画法**（用户："界面的画法我也想使用原生的"）：
 *   回复模式 = 原生时，这一套不再是"单行胶囊 + 收尾才落正文"，改成原生 CLI 那样：
 *   · 工具调用**不折成一行**，按发生顺序落成 `$ 命令` 的浅色行（process，不是回复）；
 *   · 正文 text **到了就追加**，不再攒到收尾、也不再被后面的工具事件作废；
 *   · 不建进度胶囊；气泡底下那行「三点 + 正在工作 + 用时」仍保留（chat.mjs 画，见 2026-12-11 补）。
 *   历史里仍只落最终回复（服务端只存 finalText）；直播看的就是这轮的原始过程。
 *
 * 用法（两处对话场景都这么接，别再各写一套）：
 *   const live = createLiveAnswer({ card, host, render: renderMarkdown, onScroll, onEnterAnswer, native });
 *   onEvent:  (evt) => { live.applyEvent(evt); card.applyEvent(evt); }
 *   onText:   (chunk) => live.pushText(chunk)
 *   onDone:   () => { live.flushPending(); card.finish(status); ... }
 *   onRunError: () => { live.enterAnswer(); ... }
 */
import { CHANNEL_FAIL_RE, channelAttempt, linkText, toolSummary } from './run-progress.mjs';

export function createLiveAnswer({
  card = null,
  host = null,
  render = (s) => s,
  onScroll = () => {},
  onEnterAnswer = null,
  native = false,
} = {}) {
  let answerMode = false; // 真正的回复已经开始：日志行已被正文顶掉
  let pending = ''; // 工具之后的正文（可能是中间话，也可能是回复）：先攒，收尾才算数
  /*
   * **重连中那一行是临时的**（2026-12-12 用户实报："词元驿站未启动时报错，启动后 bandi
   * 恢复工作，报错一直挂在运行信息下面；期望恢复连接后报错消失，这也是主流 agent 的做法"）。
   *
   * 以前每个 error 事件都在气泡里落一行 `.bad`，通道类（`Reconnecting... 1/5 (502 …)`）
   * 也一样 —— 它们不是这一轮的结论，只是 CLI 在自救时吐的状态；恢复了它们还在，
   * 等于把一段已经过去的故障永久钉在回话里。
   *
   * 所以这类事件只维护**一个**节点：地址固定、文字随轮次更新（`连不上模型 · 正在重连 2/5 ·
   * 已等 43 秒`），**任何一条非 error 事件到了就删掉** —— 模型能出字就说明通道回来了。
   * 真收尾时（`__done`）它也走这条清理，留下的结论由 failBlock / onDone 那行负责。
   */
  let linkNode = null;
  let linkAt = 0;

  const clearLink = () => {
    linkNode?.remove?.();
    linkNode = null;
    linkAt = 0;
  };

  const paintLink = (raw) => {
    if (!host) return;
    const now = Date.now();
    if (!linkAt) linkAt = now;
    const text = linkText({ link: channelAttempt(raw), linkWaitMs: now - linkAt });
    if (!linkNode) {
      linkNode = document.createElement('div');
      linkNode.className = 'step bad link';
      appendNode(linkNode);
    }
    linkNode.textContent = text;
    linkNode.title = String(raw ?? '').slice(0, 300);
  };

  /**
   * 往泡里追加一段：原生模式泡里压着一行「三点 + 正在工作 + 用时」（chat.mjs 放的），
   * 新内容必须插到它**前面** —— 否则那一行会被顶到中间，看着像"已经干完了还在转"。
   */
  const appendNode = (d) => {
    if (!host) return;
    const w = host.querySelector?.('.working-line');
    if (w) host.insertBefore(d, w);
    else host.appendChild(d);
    onScroll();
  };

  const appendText = (chunk) => {
    if (!host || !chunk) return;
    const d = document.createElement('div');
    d.className = 'step text';
    d.innerHTML = render(chunk);
    appendNode(d);
  };

  /**
   * 原生画法里的工具行：`$ <命令>`。
   * 只取动词目标（run-progress 的 toolSummary 会把 powershell.exe 全路径剥掉），
   * 不摊工具输出 —— 那是日志，不是这一轮的回复；也不挂 title 悬浮提示。
   */
  const appendTool = (evt) => {
    if (!host) return;
    enterAnswer(); // 第一颗工具行到了：进入回复态（原生模式没有进度胶囊，主要给 bandi 路径兜底）
    // codex 把原始 item 放在 detail、claude 放在 input，两条都要认，否则只剩 $ Bash
    const s = toolSummary(evt.name, evt.input ?? evt.detail, evt.detail);
    const one = String(s.target || s.name || '工具').replace(/\s+/g, ' ').trim();
    if (!one) return;
    const d = document.createElement('div');
    d.className = 'step tool native-tool';
    d.textContent = `$ ${one.length > 300 ? one.slice(0, 300) + '…' : one}`;
    appendNode(d);
  };

  /** 真正的回复开始：日志行（进度胶囊）消失，正文落回同一颗泡 */
  const enterAnswer = () => {
    if (answerMode) return;
    answerMode = true;
    card?.el?.remove?.();
    onEnterAnswer?.();
  };

  /** 收尾时把攒下的正文当回复画出来（纯聊天 / 最后一个工具之后的正文） */
  const flushPending = () => {
    if (!pending) return;
    const t = pending;
    pending = '';
    enterAnswer();
    appendText(t);
  };

  return {
    get answerMode() {
      return answerMode;
    },
    enterAnswer,
    flushPending,
    /** 每段正文：班底模式先攒着（见文件头）；原生模式到了就落 */
    pushText(chunk) {
      if (native) {
        enterAnswer();
        appendText(chunk);
        return;
      }
      if (answerMode) {
        appendText(chunk); // 已经进入回复态（不会再回退）：后续分块继续追加
        return;
      }
      pending += chunk;
    },
    /** 每个原始事件：中间话在"又来了工具"时作废；turn_end 到了才把攒的落成回复 */
    applyEvent(evt) {
      if (!evt) return;
      /*
       * 通道类 error（重连中）只画那一条临时行，不落到回话里；
       * 别的 error 由调用方（chat.mjs / projects.mjs）落成 `.bad`。
       */
      if (evt.type === 'error') {
        const raw = String(evt.message ?? evt.text ?? '');
        if (CHANNEL_FAIL_RE.test(raw)) paintLink(raw);
        return;
      }
      clearLink(); // 只要来了别的动静，就说明通道回来了 —— 重连那行当场消失
      if (native) {
        // 原生画法：工具按顺序落行，正文不受工具影响（text 走 pushText）
        if (evt.type === 'tool' || evt.type === 'tool_call') appendTool(evt);
        return;
      }
      if (evt.type === 'tool' || evt.type === 'tool_call') {
        pending = ''; // 工具之前的正文是"中间话"，不是回复
        return;
      }
      if (!answerMode && evt.type === 'status' && evt.phase === 'turn_end') flushPending();
    },
  };
}
