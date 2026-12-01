const SHELL_CACHE = 'hostelmania-shell-v1';
const ASSET_CACHE = 'hostelmania-assets-v1';
const SHELL_URLS = ['/', '/manifest.webmanifest', '/icons/hostelmania.svg'];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(SHELL_CACHE).then(cache => cache.addAll(SHELL_URLS)));
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(
      keys.filter(key => key.startsWith('hostelmania-') && ![SHELL_CACHE, ASSET_CACHE].includes(key)).map(key => caches.delete(key))
    ))
  );
  self.clients.claim();
});

self.addEventListener('fetch', event => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;

  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).then(response => {
      if (response.ok) {
        const copy = response.clone();
        caches.open(SHELL_CACHE).then(cache => cache.put('/', copy));
      }
      return response;
    }).catch(() => caches.match('/')));
    return;
  }

  if (!/^\/(?:assets|images|dish-images|restaurant-images|icons)\//.test(url.pathname)) return;
  event.respondWith(caches.match(request).then(cached => cached || fetch(request).then(response => {
    if (response.ok) {
      const copy = response.clone();
      caches.open(ASSET_CACHE).then(cache => cache.put(request, copy));
    }
    return response;
  })));
});

self.addEventListener('push', event => {
  let notification = { title: 'HostelMania update', body: 'There is a new update for your order.' };
  if (event.data) {
    try {
      notification = { ...notification, ...event.data.json() };
    } catch (error) {
      console.error('Could not read the push notification payload:', error);
    }
  }
  event.waitUntil(self.registration.showNotification(notification.title, {
    body: notification.body,
    icon: '/icons/hostelmania.svg',
    badge: '/icons/hostelmania.svg',
    data: { url: notification.url || '/orders' }
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || '/orders', self.location.origin).toString();
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(clients => {
    const existing = clients.find(client => new URL(client.url).origin === self.location.origin);
    return existing ? existing.navigate(target).then(() => existing.focus()) : self.clients.openWindow(target);
  }));
});
