importScripts('https://www.gstatic.com/firebasejs/12.13.0/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/12.13.0/firebase-messaging-compat.js');

firebase.initializeApp({
  apiKey: 'AIzaSyCjtr1wJXNQ9SPK7kwqTaZQMoBiNpUPt0g',
  authDomain: 'akaora-connect.firebaseapp.com',
  projectId: 'akaora-connect',
  storageBucket: 'akaora-connect.firebasestorage.app',
  messagingSenderId: '1048976822493',
  appId: '1:1048976822493:web:8ef85c6d6cf658b09d4b34e'
});

const firebaseMessaging = firebase.messaging();
firebaseMessaging.onBackgroundMessage((payload) => {
  // Notification payloads are displayed automatically by Firebase.
  // Data-only payloads are displayed here as a safe fallback.
  if (payload.notification) return;
  const title = payload.data?.title || 'Akaora Messenger';
  const options = {
    body: payload.data?.body || 'You have a new notification.',
    icon: './favicon.svg',
    badge: './favicon.svg',
    data: { link: payload.data?.link || (payload.data?.conversationId ? `/?chat=${encodeURIComponent(payload.data.conversationId)}` : '/') }
  };
  self.registration.showNotification(title, options);
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const link = event.notification.data?.link || '/';
  event.waitUntil(clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
    for (const client of windows) {
      if ('focus' in client) {
        client.navigate(link).catch(() => {});
        return client.focus();
      }
    }
    return clients.openWindow ? clients.openWindow(link) : undefined;
  }));
});

const CACHE = 'akaora-messenger-connected-notifications-v6';
const ASSETS = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './firebase-config.js',
  './favicon.svg',
  './manifest.webmanifest'
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(ASSETS)));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key)))));
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;
  event.respondWith(
    fetch(event.request)
      .then((response) => {
        const copy = response.clone();
        caches.open(CACHE).then((cache) => cache.put(event.request, copy));
        return response;
      })
      .catch(() => caches.match(event.request).then((hit) => hit || caches.match('./index.html')))
  );
});
