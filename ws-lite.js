// Tiny built-in WebSocket server (RFC 6455) so the game needs NO npm install: it only uses Node's own modules.
// Implements just what server.js uses: new WebSocketServer({server, maxPayload}), 'connection', ws.on('message'|'pong'|'close'|'error'),
// ws.send, ws.ping, ws.terminate, ws.close, ws.readyState, wss.clients.
const crypto = require('crypto'), { EventEmitter } = require('events');
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function frame(op, payload) {   // one allocation + one copy per frame (was: header buffer + Buffer.concat)
  const n = payload.length, hl = n < 126 ? 2 : n < 65536 ? 4 : 10, b = Buffer.allocUnsafe(hl + n);
  b[0] = 0x80 | op;   // FIN + opcode; server frames are never masked
  if (n < 126) b[1] = n; else if (n < 65536) { b[1] = 126; b.writeUInt16BE(n, 2); } else { b[1] = 127; b.writeUInt32BE(0, 2); b.writeUInt32BE(n, 6); }
  payload.copy(b, hl); return b;
}
const frameText = data => frame(1, typeof data === 'string' ? Buffer.from(data) : data);   // build a text frame ONCE, then sendFrame() it to as many sockets as needed (spectators, lobby lists)

class WS extends EventEmitter {
  constructor(sock, max, head) {
    super(); this.socket = sock; this.max = max; this.readyState = 1; this.buf = Buffer.alloc(0); this.frag = null; this._closedEmitted = false;
    sock.on('data', d => this._data(d)); sock.on('end', () => sock.end()); sock.on('close', () => this._gone());   // http sockets are half-open by default: finish closing when the peer hangs up
     sock.on('error', e => { try { this.emit('error', e); } catch (x) {} });
    if (head && head.length) this._data(head);
  }
  _data(d) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d;
    while (this.readyState === 1) {
      const b = this.buf; if (b.length < 2) return;
      const fin = !!(b[0] & 0x80), op = b[0] & 15, masked = !!(b[1] & 0x80); let len = b[1] & 127, off = 2;
      if ((b[0] & 0x70) || !masked) return this._fail(1002);   // reserved bits / unmasked client frame
      if (len === 126) { if (b.length < 4) return; len = b.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (b.length < 10) return; if (b.readUInt32BE(2)) return this._fail(1009); len = b.readUInt32BE(6); off = 10; }
      if (len > this.max) return this._fail(1009);
      if (b.length < off + 4 + len) return;
      const p = Buffer.allocUnsafe(len);
      for (let i = 0; i < len; i++) p[i] = b[off + 4 + i] ^ b[off + (i & 3)];
      this.buf = b.subarray(off + 4 + len);
      this._frame(fin, op, p);
    }
  }
  _frame(fin, op, p) {
    if (op === 8) { this.close(1000); return; }
    if (op === 9) { this._raw(frame(10, p)); return; }
    if (op === 10) { this.emit('pong', p); return; }
    if (op === 1 || op === 2) { if (this.frag) return this._fail(1002); this.frag = { op, parts: [], len: 0 }; }
    else if (op !== 0 || !this.frag) return this._fail(1002);
    const f = this.frag; f.parts.push(p); f.len += p.length;
    if (f.len > this.max) return this._fail(1009);
    if (fin) { this.frag = null; this.emit('message', f.parts.length === 1 ? f.parts[0] : Buffer.concat(f.parts), f.op === 2); }
  }
  _raw(b) { if (this.socket.writable) this.socket.write(b); }
  send(data, opts, cb) {
    if (typeof opts === 'function') { cb = opts; opts = null; }
    if (this.readyState !== 1) { if (cb) cb(new Error('WebSocket is not open')); return; }
    const text = typeof data === 'string' || (opts && opts.binary === false);
    this._raw(frame(text ? 1 : 2, typeof data === 'string' ? Buffer.from(data) : data));
    if (cb) cb();
  }
  sendFrame(fr) { if (this.readyState === 1) this._raw(fr); }   // fr comes from frameText(): the same bytes can go to many sockets without re-framing
  get bufferedAmount() { return this.socket.writableLength; }   // bytes queued for this client that its connection has not taken yet
  ping() { if (this.readyState === 1) this._raw(frame(9, Buffer.alloc(0))); }
  close(code = 1000) {
    if (this.readyState !== 1) return; this.readyState = 2;
    const c = Buffer.allocUnsafe(2); c.writeUInt16BE(code, 0); this._raw(frame(8, c));
    this.socket.end(); setTimeout(() => this.socket.destroy(), 3000).unref();
  }
  _fail(code) { this.close(code); }
  terminate() { this.readyState = 3; this.socket.destroy(); }
  _gone() { this.readyState = 3; if (this._closedEmitted) return; this._closedEmitted = true; this.emit('close'); }
}

class WebSocketServer extends EventEmitter {
  constructor(opts) {
    super(); this.clients = new Set(); this.max = (opts && opts.maxPayload) || 1048576;
    opts.server.on('upgrade', (req, sock, head) => this._upgrade(req, sock, head));
  }
  _upgrade(req, sock, head) {
    const key = req.headers['sec-websocket-key'];
    if (String(req.headers.upgrade || '').toLowerCase() !== 'websocket' || !key || req.headers['sec-websocket-version'] !== '13') {
      sock.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n'); return;
    }
    sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' +
      crypto.createHash('sha1').update(key + GUID).digest('base64') + '\r\n\r\n');
    sock.setNoDelay(true); sock.setTimeout(0);
    const ws = new WS(sock, this.max, head); this.clients.add(ws); ws.on('close', () => this.clients.delete(ws));
    this.emit('connection', ws, req);
  }
}
module.exports = { WebSocketServer, frameText };
