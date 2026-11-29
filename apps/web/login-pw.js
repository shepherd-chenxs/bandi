/*
 * login-pw.js —— 登录页的「看一眼密码」（2026-11-29）
 *
 * 为什么只有这一件事、还要单独一个文件：
 *   全站 CSP 的 script-src 只认 'self' 加 index.html 里那几个内联脚本的哈希。
 *   登录页是服务端另渲染的一张页（apps/server/src/auth.mjs），它的内联脚本不在
 *   那份哈希里，写了也执行不了。外置成同源文件才过得了闸。
 *
 * 为什么可以没有它：
 *   这一段是**可选增强**。加载失败 / 被拦 / 旧浏览器，按钮点了没反应，但表单是
 *   原生 POST，密码照样能提交 —— 登录入口不能依赖脚本活着。
 *
 * 口径：
 *   · 闭眼 = 当前是密文（默认）；睁眼 = 当前是明文。
 *   · 切换后把焦点还给输入框 —— type 一改，Chromium 会把焦点丢到 body，
 *     不还回去的话用户得再点一次才继续打字。
 *   · 只动 type / aria / class，不碰 value，也不碰 name，提交内容完全一致。
 */
(function () {
  var pw = document.getElementById('p');
  var toggle = document.getElementById('pw-toggle');
  if (!pw || !toggle) return;

  toggle.addEventListener('click', function () {
    var show = pw.type === 'password';
    pw.type = show ? 'text' : 'password';
    toggle.classList.toggle('is-on', show);
    toggle.setAttribute('aria-pressed', show ? 'true' : 'false');
    toggle.setAttribute('aria-label', show ? '隐藏密码' : '显示密码');
    pw.focus();
  });
})();
