// Run at Docker BUILD time (see Dockerfile): writes public/index.html.br and public/index.html.gz next to the page.
// server.js picks them up instantly at start-up, so a cold-started / freshly deployed instance never spends its first seconds
// compressing 8 MB while players are already connecting (on a small instance that stalled every connection = ping spikes).
const fs = require('fs'), zlib = require('zlib'), path = require('path');
const f = path.join(__dirname, 'public', 'index.html'), raw = fs.readFileSync(f);
const t0 = Date.now();
fs.writeFileSync(f + '.br', zlib.brotliCompressSync(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 10, [zlib.constants.BROTLI_PARAM_LGWIN]: 24, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.length } }));
fs.writeFileSync(f + '.gz', zlib.gzipSync(raw, { level: 9 }));
console.log('precompressed index.html: ' + raw.length + ' -> br ' + fs.statSync(f + '.br').size + ', gz ' + fs.statSync(f + '.gz').size + ' in ' + (Date.now() - t0) + ' ms');
