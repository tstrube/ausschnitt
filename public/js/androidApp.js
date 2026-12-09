// The settings page's Android app link: shown on Android, except inside
// the app itself (js/pwa.js notes that).
(() => {
    const link = document.getElementById('androidApp');
    if (!link) return;
    const android = /Android/i.test(navigator.userAgent);
    let inApp = false;
    try {
        inApp = sessionStorage.getItem('ausschnitt:androidApp') === '1';
    } catch {
        // Storage blocked - show the link.
    }
    link.hidden = !android || inApp;
})();
