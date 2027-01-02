// Davomat Nazorati — Network-First Service Worker (v3)
// Eski v1/v2 keshlarini avtomatik tozalaydi va doim serverdan yangi versiyani oladi;
// faqat internet uzilgandagina oflayn zaxira keshidan foydalanadi.

const CACHE_NAME = 'davomat-nazorati-v4.6';
const SHELL_ASSETS = [
  './',
  './styles.css',
  './payroll.js',
  './realtime.js',
  './app.js',
  './icon.svg',
  './manifest.json',
];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS)).catch(() => {})
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);

  // Supabase API, Vercel /api/* va config.js hech qachon keshlanmaydi
  if (
    url.origin !== self.location.origin ||
    url.pathname.startsWith('/api/') ||
    url.pathname.endsWith('/config.js')
  ) {
    return;
  }

  // Network-First: avval tarmoqdan yangi faylni oladi, muvaffaqiyatsiz bo'lsagina keshdan beradi
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.status === 200 && res.type === 'basic') {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, clone)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(req).then((cached) => cached || caches.match('./')))
  );
});
