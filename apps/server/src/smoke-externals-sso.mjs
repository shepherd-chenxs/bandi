/**
 * 外部件单点登录（词元驿站）的离线验收：用一个假的管理接口钉住
 * 「换会话 → 只把 cookie 交给前端」这条链路，以及几种失败说人话。
 *
 * 不碰真库、不联网（假服务跑在 127.0.0.1 的随机端口）。跑法：
 *   node apps/server/src/smoke-externals-sso.mjs
 */
import http from 'node:http';
import { SSO_FAMILIES, mintSessionCookie } from './externals-sso.mjs';

let failed = 0;
const check = (label, ok, detail = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${detail ? ' — ' + detail : ''}`);
  if (!ok) failed += 1;
};

const server = http.createServer((req, res) => {
  if (req.method !== 'POST' || req.url !== '/api/management/session') {
    res.writeHead(404);
    return res.end();
  }
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    let key = '';
    try { key = JSON.parse(body || '{}').key ?? ''; } catch { /* 空 body */ }
    if (key === 'tks-good') {
      res.writeHead(200, {
        'content-type': 'application/json',
        'set-cookie': 'tks_sid=abc123; Path=/api/management; HttpOnly; SameSite=Strict',
      });
      return res.end('{"ok":true}');
    }
    if (key === 'tks-no-cookie') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end('{"ok":true}');
    }
    res.writeHead(401, { 'content-type': 'application/json' });
    res.end('{"error":"登录令牌不正确"}');
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

try {
  console.log('\n① 支持范围');
  check('词元驿站在名单里', SSO_FAMILIES.has('tokenstation'));
  check('别的外部件不在', !SSO_FAMILIES.has('magpie'));

  console.log('\n② 换会话：只回 cookie，不回密钥');
  const cookie = await mintSessionCookie({ port, key: 'tks-good' });
  check('cookie 名字正确', cookie.name === 'tks_sid', JSON.stringify(cookie));
  check('cookie 值正确', cookie.value === 'abc123');
  check('Path 跟着它的 Set-Cookie 走', cookie.path === '/api/management');
  check('Set-Cookie 原样带回（Path/HttpOnly）', /Path=\/api\/management/.test(cookie.header) && /HttpOnly/.test(cookie.header), cookie.header);
  check('没有换行注入', !/[\r\n]/.test(cookie.header));
  check('返回值里没有管理令牌', !JSON.stringify(cookie).includes('tks-good'));

  console.log('\n③ 失败说人话');
  const errOf = async (key) => {
    try { await mintSessionCookie({ port, key }); return ''; } catch (e) { return String(e?.message ?? e); }
  };
  check('令牌不对', /令牌不对/.test(await errOf('tks-bad')));
  check('没给会话 cookie', /没有返回登录会话/.test(await errOf('tks-no-cookie')));

  console.log('\n④ 它没起来（连不上）');
  await new Promise((r) => server.close(r));
  check('连不上时说清楚', /连不上它/.test(await errOf('tks-good')));
} finally {
  try { server.close(); } catch { /* 已经关了 */ }
}

console.log(`\n结论：${failed ? `${failed} 项没通过` : '全通过'}`);
process.exit(failed ? 1 : 0);
