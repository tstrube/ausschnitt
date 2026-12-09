// Registers the service worker that makes Ausschnitt installable as an app
// (see public/sw.js). Browsers only allow this on HTTPS or localhost - over
// plain HTTP the site simply works without it.
// The app icon's badge (Home Screen apps): comics with new pages not seen
// yet. Set by new-page notifications (sw.js), by every page as rendered,
// and again whenever the app comes back to the foreground - iOS resumes it
// on the page it left, without reloading. The comic list reloads then if
// its "New" buttons are out of date.
(() => {
    const root = document.documentElement;
    const setBadge = count => {
        if (!('setAppBadge' in navigator)) return;
        (count > 0 ? navigator.setAppBadge(count) : navigator.clearAppBadge()).catch(() => {});
    };
    if (root.dataset.newPages !== undefined) setBadge(Number(root.dataset.newPages));

    async function refresh() {
        try {
            const res = await fetch('/new-pages');
            if (!res.ok) return;
            const { comicIds } = await res.json();
            setBadge(comicIds.length);
            if (root.dataset.newComics !== undefined && comicIds.join(',') !== root.dataset.newComics) location.reload();
        } catch {
            // Offline - the next return tries again.
        }
    }
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') refresh();
    });
    window.addEventListener('pageshow', event => {
        if (event.persisted) refresh();
    });
})();

// The Android app (android/) opens the server with ?app=android. Its visit
// stays one browser tab, so sessionStorage keeps the mark for every page
// after - not localStorage, which the browser shares with its own tabs.
try {
    if (new URLSearchParams(location.search).get('app') === 'android') sessionStorage.setItem('ausschnitt:androidApp', '1');
} catch {
    // Storage blocked - the app's pages then offer the app too.
}

if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
        navigator.serviceWorker.register('/sw.js').catch(err => console.warn('Service worker registration failed', err));
    });
}
