// The settings page inside the Android app (js/pwa.js notes that): the
// app's download link shows on Android except there, and an ntfy topic
// saved there is marked as the app's, so tapping its notifications opens
// the app (routes/index.ts).
(() => {
    let inApp = false;
    try {
        inApp = sessionStorage.getItem('ausschnitt:androidApp') === '1';
    } catch {
        // Storage blocked - treated as the browser.
    }
    const link = document.getElementById('androidApp');
    if (link) link.hidden = !/Android/i.test(navigator.userAgent) || inApp;
    for (const field of document.querySelectorAll('input[name="android_app"]')) field.value = inApp ? '1' : '';
})();
