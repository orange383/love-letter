/*!
 * 情书 Love Letter —— 极简 Service Worker
 * 只做两件事：
 *  1) 让 Android Chrome 「添加到主屏幕」后以 App 形式打开（可安装性）
 *  2) 网络不稳时，把静态壳（HTML/CSS/JS/图标）缓存兜底，打开页面不至于白屏
 * 注意：联网对战必须联网，API/SSE 请求一律不走缓存。
 */
const CACHE = 'll-shell-v1';
const SHELL = [
  '/',
  '/index.html',
  '/style.css',
  '/engine.js',
  '/client.js',
  '/qrcode.min.js',
  '/manifest.webmanifest',
  '/icon-192.png',
  '/icon-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()).catch(() => {})
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(
      keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))
    )).then(() => self.clients.claim()).catch(() => {})
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return; // 实时数据绝不缓存

  event.respondWith(
    fetch(req).then((resp) => {
      if (resp && resp.ok) {
        const copy = resp.clone();
        caches.open(CACHE).then((cache) => cache.put(req, copy)).catch(() => {});
      }
      return resp;
    }).catch(() => caches.match(req).then((hit) => hit || caches.match('/index.html')))
  );
});
