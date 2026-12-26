import dns from 'node:dns';
import net from 'node:net';
import https from 'node:https';
console.log('proxy env', JSON.stringify({HTTP_PROXY: process.env.HTTP_PROXY, HTTPS_PROXY: process.env.HTTPS_PROXY, http_proxy: process.env.http_proxy, https_proxy: process.env.https_proxy, NO_PROXY: process.env.NO_PROXY}));
const host = 'www.bankofchina.com';
const addrs = await dns.promises.lookup(host, { all: true });
console.log('dns', JSON.stringify(addrs));
const tryConnect = (address, family) => new Promise((resolve) => {
  const t0 = Date.now();
  const s = net.connect({ host: address, port: 443, family, timeout: 4000 });
  s.on('connect', () => { console.log('tcp ok', address, family, Date.now() - t0); s.destroy(); resolve(true); });
  s.on('timeout', () => { console.log('tcp timeout', address, family, Date.now() - t0); s.destroy(); resolve(false); });
  s.on('error', (e) => { console.log('tcp err', address, family, e.code, Date.now() - t0); resolve(false); });
});
for (const a of addrs) await tryConnect(a.address, a.family);
const get = (opts, tag) => new Promise((resolve) => {
  const req = https.get('https://www.bankofchina.com/sourcedb/srfd6_2024/', opts, (res) => {
    let n = 0; res.on('data', (c) => (n += c.length)); res.on('end', () => { console.log(tag, 'ok', res.statusCode, n); resolve(); });
  });
  req.on('error', (e) => { console.log(tag, 'err', e.code, e.message); resolve(); });
  req.setTimeout(8000, () => { console.log(tag, 'timeout'); req.destroy(); resolve(); });
});
await get({ family: 4, headers: { 'User-Agent': 'Mozilla/5.0' } }, 'https-family4');
await get({ lookup: (h, o, cb) => { dns.lookup(h, { family: 4 }, cb); }, headers: { 'User-Agent': 'Mozilla/5.0' } }, 'https-lookup4');
