// VERSION REMINDER: every change to this project must also bump GAME_VERSION in public/index.html (search for GAME_VERSION) AND SERVER_VERSION below (keep them equal).
const SERVER_VERSION = 'V65.11';   // reported to the game page, which uses it to tell you when the deployed server is older than the page
// SUPER SMASH BHS server: serves the game page, runs the lobbies (Wi-Fi / global / private rooms / RANKED queue) and relays matches.
// Run it on one computer (node server.js, or npm start; no npm install needed), then everyone on the same Wi-Fi opens one of the addresses it prints.
// If you host it online instead (e.g. Render), players are still grouped by their network, so only people
// on the same Wi-Fi / router see each other in the LAN lobby.
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto'), zlib = require('zlib'), os = require('os');
const { WebSocketServer, frameText } = require('./ws-lite');   // built-in WebSocket server: no npm install needed
// The page is ~8 MB: read it once, hash it for ETag (returning players get a tiny 304) and serve it compressed (brotli / gzip).
// The Dockerfile runs precompress.js at BUILD time, so a fresh / cold-started instance has the compressed copies instantly (no CPU spent compressing
// 8 MB while the first players are already connecting). Without them (running locally) it falls back to compressing in the background as before.
const PAGE = path.join(__dirname, 'public', 'index.html'); let page = null;
try {
  const raw = fs.readFileSync(PAGE), mt = fs.statSync(PAGE).mtimeMs;
  page = { raw, etag: '"' + crypto.createHash('md5').update(raw).digest('hex') + '"', gz: null, br: null };
  for (const [k, ext] of [['br', '.br'], ['gz', '.gz']]) { try { const f = PAGE + ext; if (fs.statSync(f).mtimeMs >= mt - 1000) page[k] = fs.readFileSync(f); } catch (e) {} }
  if (!page.gz) zlib.gzip(raw, { level: 9 }, (e, b) => { if (!e) page.gz = b; });
  if (!page.br) zlib.brotliCompress(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 6, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.length } }, (e, b) => { if (!e) page.br = b; });
} catch (e) {}
const PUB = path.join(__dirname, 'public');
const MIME = { '.mp4': 'video/mp4', '.webm': 'video/webm', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.json': 'application/json', '.txt': 'text/plain; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.woff2': 'font/woff2' };
// event-loop stall monitor: if the server's single thread ever freezes (it would show up as ping spikes for EVERYONE) it is logged and shown on /stats
let loopDelay = null; try { loopDelay = require('perf_hooks').monitorEventLoopDelay({ resolution: 10 }); loopDelay.enable(); } catch (e) {}
const stats = () => ({ v: SERVER_VERSION, up: Math.round(process.uptime()), clients: wss.clients.size, players: on.size, matches: matches.size, rssMB: Math.round(process.memoryUsage().rss / 1048576),
  loopDelayMs: loopDelay ? { mean: +(loopDelay.mean / 1e6).toFixed(2), p99: +(loopDelay.percentile(99) / 1e6).toFixed(1), max: +(loopDelay.max / 1e6).toFixed(1) } : null });
const srv = http.createServer((q, r) => {
  const u = String(q.url || '/').split('?')[0];
  if (u === '/health') return r.end('ok');
  if (u === '/stats') { r.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }); return r.end(JSON.stringify(stats())); }
  if (u === '/favicon.ico') { r.writeHead(204, { 'cache-control': 'public, max-age=86400' }); return r.end(); }   // browsers ask for this on every visit: it used to be answered with the entire 8 MB game page
  if (u !== '/' && u !== '/index.html' && /\.[A-Za-z0-9]{1,5}$/.test(u)) {   // a real file next to the page (public/<name>): serve it; anything else with an extension is a plain 404
    let fp = ''; try { fp = path.join(PUB, decodeURIComponent(u)); } catch (e) {}
    if (fp && fp.startsWith(PUB + path.sep) && fp !== PAGE) return fs.stat(fp, (e, st) => {
      if (e || !st.isFile()) { r.statusCode = 404; return r.end('Not found'); }
      r.writeHead(200, { 'content-type': MIME[path.extname(fp).toLowerCase()] || 'application/octet-stream', 'content-length': st.size, 'cache-control': 'public, max-age=3600' });
      if (q.method === 'HEAD') return r.end(); fs.createReadStream(fp).on('error', () => r.destroy()).pipe(r);
    });
    r.statusCode = 404; return r.end('Not found');
  }
  if (!page) { r.statusCode = 404; return r.end('Put SuperSmashBHS.html in server/public/index.html'); }
  const h = { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache', etag: page.etag, vary: 'accept-encoding' };
  if (q.headers['if-none-match'] === page.etag) { r.writeHead(304, h); return r.end(); }
  const ae = String(q.headers['accept-encoding'] || ''); let body = page.raw;
  if (page.br && /\bbr\b/.test(ae)) { body = page.br; h['content-encoding'] = 'br'; } else if (page.gz && /\bgzip\b/.test(ae)) { body = page.gz; h['content-encoding'] = 'gzip'; }
  h['content-length'] = body.length; r.writeHead(200, h); r.end(q.method === 'HEAD' ? undefined : body);
});
srv.on('connection', sk => { sk.setNoDelay(true); sk.setKeepAlive(true, 10000); });   // no Nagle: small packets leave immediately; TCP keep-alive stops routers / proxies from silently dropping a quiet connection   // no Nagle: small input/snapshot packets go out immediately
const wss = new WebSocketServer({ server: srv, perMessageDeflate: false, maxPayload: 65536 });
// Only messages that carry no one-shot information may be dropped under congestion: a state snapshot with no events in it (the next one replaces it)
// and an input heartbeat with no key changes. Anything holding key presses, hits, KOs, lock-ins etc. is always delivered.
const droppable = raw => { const h = raw.toString('latin1', 0, 90); return (h.includes('"k":"s"') && h.includes('"e":[],"f"')) || (raw.length < 56 && h.includes('"k":"in"') && !h.includes('"c"') && !h.includes('"e"')); };

/* ---- which "Wi-Fi" is this player on? ----
   Devices on one Wi-Fi share a router, so they either reach this server from private addresses (server on your own LAN: everyone is "local")
   or from the same public address (server hosted online: group by that address; IPv6 by its /64 prefix). */
const PRIV4 = /^(10\.|127\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/;
function v6prefix(ip) { const [h, t = ''] = ip.split('::'), a = h ? h.split(':') : [], b = t ? t.split(':') : []; const full = ip.includes('::') ? [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill('0'), ...b] : a; return full.slice(0, 4).map(x => x.padStart(4, '0')).join(':'); }
function netOf(req) {
  let ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || (req.socket && req.socket.remoteAddress) || '';
  ip = ip.replace(/%.*$/, '').replace(/^::ffff:/i, '').toLowerCase();
  if (!ip || ip === '::1' || ip === '::' || PRIV4.test(ip) || /^f[cd]/.test(ip) || /^fe80/.test(ip)) return 'local';
  return ip.includes(':') ? 'v6:' + v6prefix(ip) : ip;
}
const cleanName = n => String(n == null ? '' : n).replace(/[^A-Za-z0-9_ \-]/g, '').replace(/ {2,}/g, ' ').trim().slice(0, 16);   // custom names: letters, numbers, _ - and spaces

/* ---- players online: every open game page keeps one tiny 'pres' socket; the count is pushed to all of them when it changes ---- */
let presTm = null, presLast = -1;
const presCount = () => { let n = 0; wss.clients.forEach(w => { if (w.pres && w.readyState === 1) n++; }); return n; };
function presPush() { presTm = null; const n = presCount(); if (n === presLast) return; presLast = n; const msg = JSON.stringify({ t: 'online', n }); wss.clients.forEach(w => { if (w.pres && w.readyState === 1) w.send(msg); }); }
const presChanged = () => { if (!presTm) presTm = setTimeout(presPush, 400); };   // batch bursts of joins / leaves into one broadcast
const on = new Map(), matches = new Map(), invs = new Map(); let mid = 1;
const rpairs = new Map(), rkLast = new Map(); let rpid = 1;   // ranked: pairs (one pair = two games), and who each account fought last (uid -> uid)   // on: key -> {ws, n, g, status, match}; key = group|name
const key = (g, n) => g + '|' + String(n || '').trim().toLowerCase();
const tx = (w, o) => { if (w && w.readyState === 1) w.send(JSON.stringify(o)); };
const to = (k, o) => { const c = on.get(k); if (c) tx(c.ws, o); };
const bcastNow = g => {
  if (g === 'ranked') { const n = [...on.values()].filter(c => c.g === g && c.rk && c.rk.q && !c.match).length; const msg = JSON.stringify({ t: 'rkcount', n }); on.forEach(c => { if (c.g === g && c.ws.readyState === 1) c.ws.send(msg); }); return; }   // the ranked queue is anonymous: nobody sees who is queued, nobody can be invited
  const l = [], to2 = []; for (const c of on.values()) if (c.g === g) { l.push({ n: c.n, s: c.match ? 'match' : c.spec ? 'spec' : c.status }); to2.push(c); }
  const fr = frameText(JSON.stringify({ t: 'players', l }));   // serialized and framed ONCE (it used to be re-stringified for every player: with 100+ players that stalled the whole server)
  // players inside a live match / spectating are skipped: their socket carries the match, and a big lobby list landing in the middle of a fight was a lag spike.
  // They get the fresh list the moment the match ends (endFor() broadcasts again).
  for (const c of to2) if (!c.match && !c.spec) c.ws.sendFrame(fr);
};
const bq = new Map();   // group -> pending broadcast timer: a burst of joins / leaves / status changes becomes ONE update
const bcast = g => { if (g === 'ranked') return bcastNow(g); if (bq.has(g)) return; bq.set(g, setTimeout(() => { bq.delete(g); bcastNow(g); }, 120)); };
/* ---- SPECTATORS: anyone in the same lobby can watch a live 1v1 (not ranked). A spectator is sent exactly what the host streams to the guest
   (host snapshots, taunts) plus the match's GO message, so it sees the host's screen. Spectators send nothing into the match. ---- */
const MAX_SPECS = 4;
function specCount(mt) { const n = mt.specs ? mt.specs.size : 0; to(mt.a, { t: 'specn', n }); to(mt.b, { t: 'specn', n }); }
function specLeave(c) { if (!c || !c.spec) return; const mt = matches.get(c.spec); c.spec = null; if (c.status === 'spec') c.status = 'menu'; if (mt && mt.specs) { mt.specs.delete(c.k); specCount(mt); } }
function endSpecs(mt) { if (!mt || !mt.specs) return; for (const k of mt.specs) { const sc = on.get(k); if (sc) { sc.spec = null; sc.status = 'menu'; tx(sc.ws, { t: 'spec_end' }); } } mt.specs.clear(); }
function endFor(k) {   // leave current match; the opponent is told
  const c = on.get(k); if (!c || !c.match) return; const m = matches.get(c.match); c.match = null; rkEnd(c); if (!m) return;
  matches.delete(m.id); endSpecs(m); const o = m.a === k ? m.b : m.a, oc = on.get(o); if (oc && oc.match === m.id) oc.match = null;
  to(o, { t: 'opp_left' }); bcast(c.g);
}

/* ---- RANKED: a queue with no names shown. Pairs are made by closest Elo (the allowed gap widens the longer you wait, so nobody waits forever),
   never the player you fought last, and every pair plays TWO games with the sides swapped (the game-1 host is random, game 2 flips it). ---- */
function rkEnd(c) {   // c leaves / loses the ranked pair it is in
  if (!c || !c.rp) return; const p = rpairs.get(c.rp); c.rp = null; if (!p) return; rpairs.delete(p.id);
  const o = on.get(p.a === c.k ? p.b : p.a); if (o && o.rp === p.id) o.rp = null;
}
function rkGame(p) {   // start game p.game of a ranked pair (a fresh relay match each time)
  const ca = on.get(p.a), cb = on.get(p.b); if (!ca || !cb) { rpairs.delete(p.id); if (ca) ca.rp = null; if (cb) cb.rp = null; return; }
  const h = p.game === 1 ? p.h1 : (p.h1 === p.a ? p.b : p.a), ch = on.get(h), cg = on.get(h === p.a ? p.b : p.a);
  const mt = { id: mid++, a: ch.k, b: cg.k }; matches.set(mt.id, mt); ch.match = cg.match = mt.id; ca.rk.q = cb.rk.q = false;   // once paired, nobody is in the queue any more: pressing QUEUE again is the only way back in
  const st = (me, o, host) => ({ t: 'match_start', id: mt.id, host, opp: o.n, rk: 1, game: p.game, ouid: o.rk.uid, oelo: o.rk.elo });
  tx(ch.ws, st(ch, cg, 1)); tx(cg.ws, st(cg, ch, 0));
}
function rkPair() {
  const q = [...on.values()].filter(c => c.g === 'ranked' && c.rk && c.rk.q && !c.match), now = Date.now(); let made = false;
  for (;;) {
    let best = null;
    for (let i = 0; i < q.length; i++) for (let j = i + 1; j < q.length; j++) {
      const a = q[i], b = q[j]; if (a.match || b.match) continue;
      if (rkLast.get(a.rk.uid) === b.rk.uid || rkLast.get(b.rk.uid) === a.rk.uid || a.rk.last === b.rk.uid || b.rk.last === a.rk.uid) continue;   // never the same opponent twice in a row
      const wait = (now - Math.min(a.rk.since, b.rk.since)) / 1000, d = Math.abs(a.rk.elo - b.rk.elo);
      if (d > 150 + wait * 50) continue;   // starts at 150 Elo apart, +50 per second of waiting
      if (!best || d < best.d) best = { a, b, d };
    }
    if (!best) break;
    const { a, b } = best, p = { id: rpid++, a: a.k, b: b.k, h1: Math.random() < .5 ? a.k : b.k, game: 1, ready: {} };
    rpairs.set(p.id, p); a.rp = b.rp = p.id; rkLast.set(a.rk.uid, b.rk.uid); rkLast.set(b.rk.uid, a.rk.uid);
    if (rkLast.size > 4000) rkLast.delete(rkLast.keys().next().value);
    rkGame(p); made = true;
  }
  if (made) bcast('ranked');
}
setInterval(rkPair, 1500);   // the allowed Elo gap grows with waiting time, so look again every moment
wss.on('connection', (ws, req) => {
  let me = null; let g = netOf(req); ws.alive = true;
  ws.on('error', () => {}); ws.on('pong', () => { ws.alive = true; });
  ws.on('message', raw => {
    ws.alive = true;
    // FAST PATH: in-match relay ({"t":"rel",...} ~120 msgs/s) is forwarded as-is: no JSON.parse / re-stringify, which keeps small instances from stalling
    if (me && raw.length > 10 && raw.length < 8192 && raw.toString('latin1', 0, 10) === '{"t":"rel"') {
      const c0 = on.get(me); if (!c0 || c0.ws !== ws) return; const mt0 = matches.get(c0.match);
      if (mt0) {
        const oc = on.get(mt0.a === me ? mt0.b : mt0.a), nsp = me === mt0.a && mt0.specs ? mt0.specs.size : 0;
        if (me === mt0.a && raw.toString('latin1', 0, 40).includes('"k":"go"')) mt0.go = raw.toString();   // remember the match's GO message so a late spectator can start from it
        if ((oc && oc.ws.readyState === 1) || nsp) {
          let fr = null, drop = null;   // framed once for everybody; "droppable" (state-only snapshot / bare heartbeat) is worked out once, and only if some link is backed up
          const give = w => { if (w.readyState !== 1) return; if (w.bufferedAmount > 24576) { if (drop === null) drop = droppable(raw); if (drop) return; } w.sendFrame(fr || (fr = frameText(raw))); };   // a backed-up link gets no stale updates piled on top (they would arrive late, all at once = lag spike)
          if (nsp) for (const sk of mt0.specs) { const sc = on.get(sk); if (sc) give(sc.ws); }
          if (oc) give(oc.ws);
        }
      }
      return;
    }
    let m; try { m = JSON.parse(raw); } catch (e) { return; }
    if (!m || typeof m.t !== 'string') return;
    if (m.t === 'ping') return tx(ws, { t: 'pong', ts: m.ts, v: SERVER_VERSION });   // lets the game page measure its own round trip to this server
    if (m.t === 'pres') { if (!ws.pres) { ws.pres = true; tx(ws, { t: 'online', n: presCount() }); presChanged(); } return; }   // a game page announcing itself
    if (m.t === 'lan' || m.t === 'global') {   // join the Wi-Fi lobby, a private room, or the one GLOBAL lobby (its own group: it can never collide with a room code)
      if (me) return;
      const glob = m.t === 'global'; if (glob) g = 'global';
      else if (typeof m.room === 'string') { const rc = m.room.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12); if (rc.length < 3) return tx(ws, { t: 'lan', ok: 0, err: 'Room code: 3-12 letters or numbers' }); g = 'room:' + rc; }   // room code: lobby is keyed by the code instead of the network
      const base = cleanName(m.name);
      if (!base) return tx(ws, { t: 'lan', ok: 0, err: 'Pick a name: letters, numbers and spaces (1-16)' });
      if ([...on.values()].filter(c => c.g === g).length >= (glob ? 150 : 32)) return tx(ws, { t: 'lan', ok: 0, err: glob ? 'The global lobby is full, try again in a minute' : 'This lobby is full' });
      let n = base, i = 2; while (on.has(key(g, n)) && i < 100) n = base.slice(0, 14) + i++;
      if (on.has(key(g, n))) return tx(ws, { t: 'lan', ok: 0, err: 'That name is taken, try another' });
      me = key(g, n); on.set(me, { ws, n, g, k: me, status: 'menu', match: null });
      tx(ws, { t: 'lan', ok: 1, n }); bcast(g); return;
    }
    if (m.t === 'ranked') {   // join the RANKED queue (account name + Firebase uid + current Elo come from the game page)
      if (me) return; g = 'ranked';
      const base = cleanName(m.name), uid = String(m.uid || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
      if (!base || uid.length < 6) return tx(ws, { t: 'lan', ok: 0, err: 'Log in to play ranked' });
      for (const [k0, c0] of on) if (c0.g === 'ranked' && c0.rk && c0.rk.uid === uid) {   // same account again (reload, second tab): the newest connection replaces an idle old one
        if (c0.match) return tx(ws, { t: 'lan', ok: 0, err: 'This account is already in a ranked match' });
        on.delete(k0); try { c0.ws.terminate(); } catch (e) {}
      }
      if ([...on.values()].filter(c => c.g === g).length >= 150) return tx(ws, { t: 'lan', ok: 0, err: 'The ranked queue is full, try again in a minute' });
      let n = base, i = 2; while (on.has(key(g, n)) && i < 100) n = base.slice(0, 14) + i++;
      me = key(g, n); on.set(me, { ws, n, g, k: me, status: 'menu', match: null, rp: null, rk: { uid, elo: Math.max(0, Math.min(9999, m.elo | 0)), last: String(m.last || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64), since: Date.now(), q: true } });
      tx(ws, { t: 'lan', ok: 1, n }); bcast(g); rkPair(); return;
    }
    if (!me) return; const c = on.get(me); if (!c || c.ws !== ws) return;
    if (m.t === 'status') { if (g !== 'ranked' && !c.spec && (m.s === 'menu' || m.s === 'bot')) { c.status = m.s; bcast(g); } }
    else if (m.t === 'spec') {   // watch somebody's live 1v1
      if (g === 'ranked') return tx(ws, { t: 'err', msg: "Ranked matches can't be spectated" });
      if (c.match) return tx(ws, { t: 'err', msg: 'Finish your own match first' });
      const tc = on.get(key(g, m.to)), mt = tc && tc.match && matches.get(tc.match);
      if (!mt) return tx(ws, { t: 'err', msg: 'That match is over' });
      if (!mt.go) return tx(ws, { t: 'err', msg: 'They are still picking characters. Try again in a moment.' });
      mt.specs = mt.specs || new Set();
      if (mt.specs.size >= MAX_SPECS && !mt.specs.has(me)) return tx(ws, { t: 'err', msg: 'Spectator seats are full (' + MAX_SPECS + ')' });
      specLeave(c); mt.specs.add(me); c.spec = mt.id; c.status = 'spec';
      const ca = on.get(mt.a), cb = on.get(mt.b);
      tx(ws, { t: 'spec_start', id: mt.id, a: ca ? ca.n : '?', b: cb ? cb.n : '?', relay: mt.go });
      specCount(mt); bcast(g);
    } else if (m.t === 'spec_leave') { specLeave(c); bcast(g); }
    else if (m.t === 'invite') {   // always delivered, even if the target is mid-match or fighting a bot
      if (g === 'ranked') return tx(ws, { t: 'err', msg: 'No invites in ranked' });
      const t = key(g, m.to); if (t === me || !on.has(t)) return tx(ws, { t: 'err', msg: 'Player is offline' });
      const id = me + '>' + t; clearTimeout((invs.get(id) || {}).tm);
      invs.set(id, { tm: setTimeout(() => { invs.delete(id); to(t, { t: 'invite_gone', from: c.n }); }, 30000) });
      to(t, { t: 'invited', from: c.n });
    } else if (m.t === 'invite_reply') {
      const f = key(g, m.from), id = f + '>' + me, iv = invs.get(id); if (!iv || !on.has(f)) return;
      clearTimeout(iv.tm); invs.delete(id);
      if (!m.accept) return to(f, { t: 'declined', n: c.n });
      specLeave(c); endFor(me); endFor(f); const mt = { id: mid++, a: f, b: me }; matches.set(mt.id, mt); c.match = on.get(f).match = mt.id;
      to(f, { t: 'match_start', id: mt.id, host: 1, opp: c.n }); to(me, { t: 'match_start', id: mt.id, host: 0, opp: on.get(f).n }); bcast(g);
    } else if (m.t === 'rel') {
      const mt = matches.get(c.match); if (mt) to(mt.a === me ? mt.b : mt.a, { t: 'rel', d: m.d });
    } else if (m.t === 'rk2') {   // ranked: this player is ready for game 2; when BOTH are, the sides swap and the next game starts
      const p = rpairs.get(c.rp); if (!p || p.game !== 1) return; p.ready[me] = 1;
      if (p.ready[p.a] && p.ready[p.b]) {
        const ca = on.get(p.a), cb = on.get(p.b); if (!ca || !cb) return;
        matches.delete(ca.match); ca.match = cb.match = null; p.game = 2; rkGame(p);
      }
    } else if (m.t === 'leave') endFor(me);
    // 'started' / 'result' / 'ping': nothing to record, LAN matches don't touch any leaderboard
  });
  ws.on('close', () => {
    if (ws.pres) { ws.pres = false; presChanged(); }
    if (!me || !on.get(me) || on.get(me).ws !== ws) return;
    const c = on.get(me); specLeave(c); endFor(me); on.delete(me);
    for (const [id, iv] of invs) if (id.startsWith(me + '>')) { clearTimeout(iv.tm); invs.delete(id); to(id.split('>')[1], { t: 'invite_gone', from: c.n }); }
    bcast(g);
  });
});
// drop dead sockets (closed laptops, dropped wifi) so ghost players don't stay in the lobby, and keep idle connections warm through proxies
// a socket is only dropped after 3 missed checks in a row (~90s): background tabs and brief wifi hiccups no longer get people kicked mid-match
setInterval(() => wss.clients.forEach(w => { if (w.alive) w.miss = 0; else if (++w.miss >= 3) return w.terminate(); w.alive = false; try { w.ping(); } catch (e) {} }), 30000);
// one bad packet or a stray error must never take the whole server (and every match on it) down
process.on('uncaughtException', e => console.error('uncaughtException', e && e.stack || e));
process.on('unhandledRejection', e => console.error('unhandledRejection', e && e.stack || e));
const PORT = process.env.PORT || 3000;
srv.listen(PORT, () => {
  console.log('SUPER SMASH BHS listening on port ' + PORT);
  const ips = []; for (const l of Object.values(os.networkInterfaces())) for (const i of l || []) if ((i.family === 'IPv4' || i.family === 4) && !i.internal) ips.push(i.address);
  if (ips.length) { console.log('LAN play: everyone on the same Wi-Fi opens one of these in their browser:'); ips.forEach(a => console.log('   http://' + a + ':' + PORT)); }
});
