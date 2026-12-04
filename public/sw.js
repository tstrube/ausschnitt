// Two jobs: a friendly offline page, and showing new-page notifications
// (see src/newPageNotifier.ts).
//
// Network-wise it's deliberately minimal: everything goes to the network
// exactly as without a service worker (the app is useless without its
// server anyway, and caching dynamic pages would risk showing stale reading
// positions). It only swaps in the offline page when a page navigation
// can't reach the server, instead of the browser's own error screen -
// which, in an installed (standalone) app, has no address bar or reload
// button.
const CACHE = 'ausschnitt-offline-v2';
const OFFLINE_URL = '/offline.html';

self.addEventListener('install', event => {
    event.waitUntil(caches.open(CACHE).then(cache => cache.add(OFFLINE_URL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
    event.waitUntil(
        caches.keys()
            .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
            .then(() => self.clients.claim())
    );
});

self.addEventListener('fetch', event => {
    if (event.request.mode !== 'navigate') return;
    event.respondWith(fetch(event.request).catch(() => caches.match(OFFLINE_URL)));
});

self.addEventListener('push', event => {
    let data = {};
    try {
        data = event.data ? event.data.json() : {};
    } catch {
        // Not ours/malformed - still must show something, browsers require it.
    }
    // No tag: a notification replacing an earlier one with the same tag is
    // shown silently on iOS (no banner, no sound) - every one is its own.
    const options = {
        body: data.body || '',
        icon: '/icons/icon-192.png',
        badge: '/icons/badge-96.png',
        data
    };
    event.waitUntil((async () => {
        // The app icon's count: comics with new pages not seen yet (the
        // pages keep it current too - js/pwa.js). Installed apps only, and
        // not every platform lets a service worker set it.
        let badge = 'none sent';
        if (typeof data.badge === 'number') {
            badge = !self.navigator.setAppBadge ? 'not supported here'
                : await (data.badge > 0 ? self.navigator.setAppBadge(data.badge) : self.navigator.clearAppBadge())
                    .then(() => `set to ${data.badge}`, err => `failed (${err && err.name})`);
        }
        const shown = await self.registration.showNotification(data.title || 'Ausschnitt', options)
            .then(() => 'yes', err => `failed (${err && err.name})`);
        // Tells the server it arrived, and how showing it and the badge went
        // - there's no other way to see that from a phone (logged,
        // routes/push.ts).
        await fetch('/push/received', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ shown, badge })
        }).catch(() => {});
    })());
});

self.addEventListener('notificationclick', event => {
    event.notification.close();
    const data = event.notification.data || {};
    // No action buttons - iOS can't show them, so every platform gets the
    // same single tap, resolved server-side to the account's preference.
    // Through open.html, which shows a spinner while the reader loads.
    const url = data.comicId ? openUrl(data.comicId, data.direction) : '/';

    event.waitUntil((async () => {
        // Reuse an open Ausschnitt window rather than stacking new ones.
        const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
        for (const client of windows) {
            if (new URL(client.url).origin !== self.location.origin) continue;
            try {
                await client.focus();
                await client.navigate(url);
                return;
            } catch {
                // Not controllable by this worker - fall through to a new window.
            }
        }
        await self.clients.openWindow(url);
    })());
});

// Kept in step with newPageNotifier.ts's ntfy click URL.
function openUrl(comicId, direction) {
    const params = new URLSearchParams({ to: `/reader/${comicId}/open/notification` });
    if (direction === 'rtl') params.set('dir', 'rtl');
    return `/open.html?${params}`;
}
