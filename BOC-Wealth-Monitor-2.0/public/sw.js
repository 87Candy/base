/* 净值观察 PWA Service Worker：静态资源缓存 + 离线可打开 */
const CACHE_NAME = 'net-value-watch-v11';
const ROOT = new URL('./', self.registration.scope);
const INDEX_URL = new URL('index.html', ROOT).href;
const CORE_ASSETS = [
  ROOT.href,
  INDEX_URL,
  new URL('manifest.json', ROOT).href,
  new URL('icons/icon-192.png', ROOT).href,
  new URL('icons/icon-512.png', ROOT).href,
  new URL('icons/apple-touch-icon.png', ROOT).href,
];

async function precache() {
  const cache = await caches.open(CACHE_NAME);
  await Promise.allSettled(CORE_ASSETS.map((url) => cache.add(url)));
  // Vite 会为 JS/CSS 附加内容哈希，安装时解析 index.html 一并缓存
  try {
    const res = await fetch(INDEX_URL, { cache: 'no-store' });
    const html = await res.text();
    const assetUrls = [...html.matchAll(/(?:src|href)="([^"]+\.(?:js|css|png|svg|woff2?))"/g)].map(
      (m) => new URL(m[1], ROOT).href,
    );
    await Promise.allSettled(assetUrls.map((url) => cache.add(url)));
  } catch {
    // 离线重复安装时忽略索引解析失败
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(precache().then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== ROOT.origin || !url.pathname.startsWith(ROOT.pathname)) return;
  // 打新页的各官网数据请求不缓存，避免返回过期的发行信息
  if (/\/(bocwm|boc-nav|bocomm|spdb)-api\//.test(url.pathname)) return;
  // 云端账号/数据库接口不经过 Service Worker 缓存（动态数据）
  if (url.pathname.includes('/.cloud/')) return;
  // 云端定时抓取的净值数据不缓存（需每次拿最新，由运行逻辑控制刷新频率）
  if (url.pathname.includes('/data/nav/')) return;
  // 非 GET 以外（POST/PATCH 等）已在上面直接放行

  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(INDEX_URL, copy));
          return res;
        })
        .catch(async () => (await caches.match(INDEX_URL)) || (await caches.match(ROOT.href))),
    );
    return;
  }

  event.respondWith(
    caches.match(req).then(
      (cached) =>
        cached ||
        fetch(req).then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(req, copy));
          }
          return res;
        }),
    ),
  );
});
