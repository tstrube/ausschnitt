// Registers the service worker that makes Ausschnitt installable as an app
// (see public/sw.js). Browsers only allow this on HTTPS or localhost - over
// plain HTTP the site simply works without it.
// The app icon's badge (Home Screen apps): comics with new pages not opened
// yet, as of this page - opening a comic clears its share. Set by new-page
// notifications too (sw.js).
if ('setAppBadge' in navigator && document.documentElement.dataset.newPages !== undefined) {
    const count = Number(document.documentElement.dataset.newPages);
    (count > 0 ? navigator.setAppBadge(count) : navigator.clearAppBadge()).catch(() => {});
}

if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
        navigator.serviceWorker.register('/sw.js').catch(err => console.warn('Service worker registration failed', err));
    });
}
