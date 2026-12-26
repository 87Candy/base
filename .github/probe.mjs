const URL_ = 'https://www.bankofchina.com/sourcedb/srfd6_2024/';
const dump = (tag, err) => {
  console.log(tag, err && err.name, err && err.message);
  let c = err && err.cause; let d = 0;
  while (c && d < 4) { console.log('   cause', c.code || c.name, c.message, c.errno || '', c.syscall || ''); c = c.cause; d++; }
};
try {
  const res = await fetch(URL_, { headers: { 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15' } });
  console.log('fetch1', res.status, (await res.text()).length);
} catch (e) { dump('fetch1 fail', e); }
import dns from 'node:dns';
dns.setDefaultResultOrder('ipv4first');
try {
  const res = await fetch(URL_, { headers: { 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15', Accept: 'text/html', 'Accept-Language': 'zh-CN,zh;q=0.9' } });
  console.log('fetch2', res.status, (await res.text()).length);
} catch (e) { dump('fetch2 fail', e); }
import https from 'node:https';
await new Promise((resolve) => {
  const req = https.get(URL_, { headers: { 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15' }, timeout: 20000 }, (res) => {
    let n = 0; res.on('data', (c) => (n += c.length)); res.on('end', () => { console.log('https.get', res.statusCode, n); resolve(); });
  });
  req.on('timeout', () => { console.log('https.get timeout'); req.destroy(); resolve(); });
  req.on('error', (e) => { console.log('https.get err', e.code, e.message); resolve(); });
});
