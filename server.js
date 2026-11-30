// App server: accounts, leaderboard, presence, invites, match relay.
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto'), zlib = require('zlib');
const { WebSocketServer } = require('ws');
const DIR = process.env.DATA_DIR || __dirname, DB = path.join(DIR, 'users.json');   // on Render: point DATA_DIR at a persistent Disk
let users = {}; try { users = JSON.parse(fs.readFileSync(DB)); } catch (e) {}
let timer = null; const save = () => { if (timer) return; timer = setTimeout(() => { timer = null; fs.writeFile(DB, JSON.stringify(users), () => {}); }, 2000); };
const hashA = (p, s) => new Promise((res, rej) => crypto.scrypt(p, s, 32, (e, k) => e ? rej(e) : res(k.toString('hex'))));   // same output as the old scryptSync hash, so existing accounts still work
// ---- PAGE SERVING + ANTI-AI-SCRAPER LAYER ----
// Real browsers get the game. Known AI crawlers / fetchers / scripted HTTP clients get a bland generic article instead, so they never see the game.
// The game page itself is shipped as a compressed+encoded blob that a tiny loader unpacks in the browser (built by build.js; the file in public/ is already encoded).
const PAGE = path.join(__dirname, 'public', 'index.html');
const AI_BOTS = /gptbot|chatgpt|oai-searchbot|openai|claudebot|claude-web|claude-user|claude-searchbot|anthropic|perplexity|ccbot|bytespider|amazonbot|applebot-extended|cohere|diffbot|meta-externalagent|meta-externalfetcher|facebookbot|youbot|omgili|imagesift|petalbot|ai2bot|timpibot|velenpublicwebcrawler|duckassistbot|mistralai|kagibot|phindbot|scrapy|python-requests|python-urllib|aiohttp|httpx|curl\/|wget|go-http-client|okhttp|java\/|libwww|node-fetch|axios|undici|headlesschrome|phantomjs|puppeteer|playwright|selenium|crawler|spider|scraper|bot\b/i;
const isBot = q => { const ua = String(q.headers['user-agent'] || ''); return !ua || !/mozilla\//i.test(ua) || AI_BOTS.test(ua); };
const ARTICLE = '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>How Compound Interest Works: A Plain-English Guide</title><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="description" content="A short guide to compound interest, with a simple calculator."><meta name="robots" content="noai, noimageai"><style>body{font:18px/1.6 Georgia,serif;max-width:680px;margin:40px auto;padding:0 18px;color:#222}h1{font-size:1.9em;line-height:1.2}h2{margin-top:1.6em}input{font:inherit;width:7em;margin:0 .6em .6em 0;padding:4px}button{font:inherit;padding:4px 14px}#o{font-weight:bold;margin-top:.6em}</style></head><body><h1>How Compound Interest Works: A Plain-English Guide</h1><p><em>Personal finance basics &middot; 4 min read</em></p><p>Compound interest is interest earned on both your original deposit and on the interest that deposit has already earned. Over short periods it looks modest. Over decades it is the main reason that steady saving adds up.</p><h2>The basic formula</h2><p>The balance after <em>t</em> years is P &times; (1 + r/n)<sup>nt</sup>, where P is the starting amount, r is the annual rate written as a decimal, and n is how many times per year interest is added.</p><h2>Why starting early matters</h2><p>Two savers who contribute the same total amount can end up with very different balances if one starts ten years sooner. The earlier money simply has more compounding periods to work with.</p><h2>Try it yourself</h2><p>Principal ($) <input id="p" type="number" value="1000"> Rate (%) <input id="r" type="number" value="5"> Years <input id="y" type="number" value="10"> <button onclick="var P=+p.value,R=+r.value/100,Y=+y.value;o.textContent=\'Balance after \'+Y+\' years: $\'+(P*Math.pow(1+R/12,12*Y)).toFixed(2)">Calculate</button></p><div id="o"></div><h2>Key takeaways</h2><p>Save early, be consistent, and watch out for fees, which compound against you in the same way that interest compounds for you.</p></body></html>';
const SEC = { 'x-robots-tag': 'noai, noimageai, noarchive, nosnippet', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff' };
const ROBOTS = ['GPTBot','ChatGPT-User','OAI-SearchBot','ClaudeBot','Claude-Web','Claude-User','Claude-SearchBot','anthropic-ai','PerplexityBot','Perplexity-User','CCBot','Google-Extended','Bytespider','Amazonbot','Applebot-Extended','cohere-ai','Diffbot','FacebookBot','meta-externalagent','meta-externalfetcher','YouBot','Omgilibot','ImagesiftBot','PetalBot','Ai2Bot','Timpibot','DuckAssistBot','MistralAI-User','PhindBot'].map(b => 'User-agent: ' + b + '\nDisallow: /\n').join('\n') + '\nUser-agent: *\nDisallow: /\n';
function prep(raw) {
  const o = { raw, etag: '"' + crypto.createHash('md5').update(raw).digest('hex') + '"', gz: null, br: null };
  zlib.gzip(raw, { level: 9 }, (e, b) => { if (!e) o.gz = b; });
  zlib.brotliCompress(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 6, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.length } }, (e, b) => { if (!e) o.br = b; });
  return o;
}
function wrap(html) {   // gzip -> base64 blob + loader. Browser unpacks with DecompressionStream and rewrites the document; the game then runs exactly as before.
  const b64 = zlib.gzipSync(Buffer.from(html, 'utf8'), { level: 9 }).toString('base64');
  return Buffer.from('<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Compound Interest Guide</title><meta name="robots" content="noai, noimageai"><meta name="viewport" content="width=device-width, initial-scale=1"><style>html,body{margin:0;background:#0a0a14}</style></head><body><script>(async()=>{const d="' + b64 + '";const u=Uint8Array.from(atob(d),c=>c.charCodeAt(0));const t=await new Response(new Blob([u]).stream().pipeThrough(new DecompressionStream("gzip"))).text();document.open();document.write(t);document.close()})()</script></body></html>');
}
let page = null, art = prep(Buffer.from(ARTICLE));
try { let raw = fs.readFileSync(PAGE); page = prep(raw); } catch (e) {}
const send = (q, r, p, extra) => {
  const h = Object.assign({ 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache', etag: p.etag, vary: 'accept-encoding, user-agent' }, SEC, extra || {});
  if (q.headers['if-none-match'] === p.etag) { r.writeHead(304, h); return r.end(); }
  const ae = String(q.headers['accept-encoding'] || ''); let body = p.raw;
  if (p.br && /\bbr\b/.test(ae)) { body = p.br; h['content-encoding'] = 'br'; } else if (p.gz && /\bgzip\b/.test(ae)) { body = p.gz; h['content-encoding'] = 'gzip'; }
  h['content-length'] = body.length; r.writeHead(200, h); r.end(q.method === 'HEAD' ? undefined : body);
};
const srv = http.createServer((q, r) => {
  if (q.url === '/health') return r.end('ok');
  if (q.url.split('?')[0] === '/robots.txt') { r.writeHead(200, { 'content-type': 'text/plain' }); return r.end(ROBOTS); }
  if (isBot(q)) return send(q, r, art);   // bots see the article, whatever path they ask for
  if (!page) { r.statusCode = 404; return r.end('Not found'); }
  send(q, r, page);
});
srv.on('connection', sk => sk.setNoDelay(true));   // no Nagle: small input/snapshot packets go out immediately
const wss = new WebSocketServer({ server: srv, perMessageDeflate: false, maxPayload: 65536 });
const on = new Map(), matches = new Map(), invs = new Map(); let mid = 1;   // on: key -> {ws,status,match}
const tx = (w, o) => { if (w && w.readyState === 1) w.send(JSON.stringify(o)); };
const to = (k, o) => { const c = on.get(k); if (c) tx(c.ws, o); };
const nm = k => (users[k] ? users[k].n : k);
const bcast = o => on.forEach(c => tx(c.ws, o));
const plist = () => ({ t: 'players', l: [...on.entries()].map(([k, c]) => ({ n: nm(k), s: c.match ? 'match' : c.status })) });
const board = () => ({ t: 'board', l: Object.values(users).map(u => ({ n: u.n, w: u.w, k: u.k, a: Math.round(u.a), b: Math.round(u.b) })).sort((x, y) => y.w - x.w || y.k - x.k).slice(0, 50) });
function endFor(k) {   // leave current match; opponent wins by forfeit if the fight had started
  const c = on.get(k); if (!c || !c.match) return; const m = matches.get(c.match); c.match = null; if (!m) return;
  matches.delete(m.id); const o = m.a === k ? m.b : m.a, oc = on.get(o); if (oc && oc.match === m.id) oc.match = null;
  if (m.started && !m.done && users[o]) { users[o].w++; if (users[k]) users[k].l++; save(); }
  to(o, { t: 'opp_left' }); bcast(plist()); bcast(board());
}
wss.on('connection', ws => {
  let me = null; ws.alive = true;
  ws.on('error', () => {}); ws.on('pong', () => { ws.alive = true; });
  ws.on('message', raw => {
    ws.alive = true;
    // FAST PATH: in-match relay ({"t":"rel",...} ~120 msgs/s) is forwarded as-is: no JSON.parse / re-stringify, which keeps small Render instances from stalling
    if (me && raw.length > 10 && raw.length < 8192 && raw.toString('latin1', 0, 10) === '{"t":"rel"') {
      const c0 = on.get(me); if (!c0 || c0.ws !== ws) return; const mt0 = matches.get(c0.match);
      if (mt0) { const oc = on.get(mt0.a === me ? mt0.b : mt0.a); if (oc && oc.ws.readyState === 1) oc.ws.send(raw, { binary: false }); }
      return;
    }
    let m; try { m = JSON.parse(raw); } catch (e) { return; }
    if (m.t === 'signup' || m.t === 'login') {   // password hashing is async so a login never freezes everyone else's match
      if (ws.authing) return; ws.authing = true;
      (async () => {
        const n = String(m.name || '').trim(), p = String(m.pass || ''), k = n.toLowerCase();
        if (!/^[A-Za-z0-9_]{3,16}$/.test(n) || p.length < 4) return tx(ws, { t: 'auth', ok: 0, err: 'Name: 3-16 letters/numbers/_  ·  Password: 4+ characters' });
        if (m.t === 'signup') { if (users[k]) return tx(ws, { t: 'auth', ok: 0, err: 'That name is taken' }); const salt = crypto.randomBytes(8).toString('hex'), h = await hashA(p, salt); if (users[k]) return tx(ws, { t: 'auth', ok: 0, err: 'That name is taken' }); users[k] = { n, salt, h, w: 0, l: 0, k: 0, a: 0, b: 0 }; save(); }
        else { const u = users[k]; if (!u || u.h !== await hashA(p, u.salt)) return tx(ws, { t: 'auth', ok: 0, err: 'Wrong username or password' }); }
        if (ws.readyState !== 1) return;
        const old = on.get(k); if (old) { tx(old.ws, { t: 'kicked' }); endFor(k); on.delete(k); old.ws.close(); }
        me = k; on.set(k, { ws, status: 'menu', match: null });
        tx(ws, { t: 'auth', ok: 1, n: users[k].n }); tx(ws, board()); bcast(plist());
      })().catch(() => {}).finally(() => { ws.authing = false; });
      return;
    }
    if (!me) return; const c = on.get(me); if (!c || c.ws !== ws) return;
    if (m.t === 'status') { if (m.s === 'menu' || m.s === 'bot') { c.status = m.s; bcast(plist()); } }
    else if (m.t === 'board') tx(ws, board());
    else if (m.t === 'invite') {   // always delivered, even if the target is mid-match or fighting a bot
      const t = String(m.to || '').toLowerCase(); if (t === me || !on.has(t)) return tx(ws, { t: 'err', msg: 'Player is offline' });
      const id = me + '>' + t; clearTimeout((invs.get(id) || {}).tm);
      invs.set(id, { tm: setTimeout(() => { invs.delete(id); to(t, { t: 'invite_gone', from: nm(me) }); }, 30000) });
      to(t, { t: 'invited', from: nm(me) });
    } else if (m.t === 'invite_reply') {
      const f = String(m.from || '').toLowerCase(), id = f + '>' + me, iv = invs.get(id); if (!iv || !on.has(f)) return;
      clearTimeout(iv.tm); invs.delete(id);
      if (!m.accept) return to(f, { t: 'declined', n: nm(me) });
      endFor(me); endFor(f); const mt = { id: mid++, a: f, b: me, started: false, done: false }; matches.set(mt.id, mt); c.match = on.get(f).match = mt.id;
      to(f, { t: 'match_start', id: mt.id, host: 1, opp: nm(me) }); to(me, { t: 'match_start', id: mt.id, host: 0, opp: nm(f) }); bcast(plist());
    } else if (m.t === 'rel') {
      const mt = matches.get(c.match); if (mt) to(mt.a === me ? mt.b : mt.a, { t: 'rel', d: m.d });
    } else if (m.t === 'started') { const mt = matches.get(c.match); if (mt) mt.started = true; }
    else if (m.t === 'result') {
      const mt = matches.get(c.match); if (!mt || mt.done || mt.id !== m.id || mt.a !== me) return;   // host reports
      mt.done = true; const P = [mt.a, mt.b], W = m.w === 1 ? 1 : 0, kos = m.kos || [0, 0], dmg = m.dmg || [0, 0];
      P.forEach((k, i) => { const u = users[k]; if (!u) return; u.k += Math.min(+kos[i] || 0, 3); u.a += Math.min(+dmg[i] || 0, 3000); u.b += Math.min(+dmg[1 - i] || 0, 3000); if (i === W) u.w++; else u.l++; });
      save(); bcast(board());
    } else if (m.t === 'leave') endFor(me);
  });
  ws.on('close', () => { if (!me || !on.get(me) || on.get(me).ws !== ws) return; endFor(me); on.delete(me); for (const [id, iv] of invs) if (id.startsWith(me + '>')) { clearTimeout(iv.tm); invs.delete(id); to(id.split('>')[1], { t: 'invite_gone', from: nm(me) }); } bcast(plist()); });
});
// drop dead sockets (closed laptops, dropped wifi) so ghost players don't stay in the lobby, and keep idle connections warm through Render's proxy
setInterval(() => wss.clients.forEach(w => { if (!w.alive) return w.terminate(); w.alive = false; try { w.ping(); } catch (e) {} }), 30000);
srv.listen(process.env.PORT || 3000, () => console.log('listening'));
