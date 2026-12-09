// Settings page's "New-page notifications" control: turns Web Push on/off for
// this device and keeps the server's copy of the subscription current.
(() => {
    const toggleBtn = document.getElementById('notifyToggle');
    const testBtn = document.getElementById('notifyTest');
    const status = document.getElementById('notifyStatus');
    if (!toggleBtn) return;
    // An ntfy topic is set (settings.pug): "Send test" works for it even
    // where this browser can't do push itself.
    const ntfyOn = testBtn.dataset.ntfy === 'on';

    function unsupported(message) {
        toggleBtn.hidden = true;
        testBtn.hidden = !ntfyOn;
        status.textContent = message;
    }

    // Tests every way this account is notified (Web Push and ntfy).
    testBtn.addEventListener('click', async () => {
        try {
            const result = await postJson('/push/test');
            if (!result.sent) showToast('No notification could be sent.', { type: 'error' });
        } catch {
            showToast("Couldn't send a test notification.", { type: 'error' });
        }
    });

    const isIos = /iPad|iPhone|iPod/.test(navigator.userAgent)
        || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const installed = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

    if (!window.isSecureContext) {
        unsupported('Needs HTTPS - see the manual.');
        return;
    }
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
        // iOS only offers push to apps added to the Home Screen.
        unsupported(isIos && !installed
            ? 'On iPhone/iPad, add Ausschnitt to your Home Screen first and turn them on from there.'
            : "This browser doesn't support them.");
        return;
    }

    function postJson(url, body) {
        return fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body || {})
        }).then(res => {
            if (!res.ok) throw new Error(`Request failed: ${res.status}`);
            return res.json();
        });
    }

    function keyToBytes(base64Url) {
        const base64 = (base64Url + '='.repeat((4 - base64Url.length % 4) % 4)).replace(/-/g, '+').replace(/_/g, '/');
        return Uint8Array.from(atob(base64), c => c.charCodeAt(0));
    }

    function sameKey(buffer, bytes) {
        if (!buffer) return false;
        const a = new Uint8Array(buffer);
        return a.length === bytes.length && a.every((v, i) => v === bytes[i]);
    }

    let subscription = null;

    function render() {
        toggleBtn.hidden = false;
        toggleBtn.textContent = subscription ? 'Turn off' : 'Turn on';
        testBtn.hidden = !subscription && !ntfyOn;
        status.textContent = subscription ? 'On for this device'
            : Notification.permission === 'denied' ? 'Blocked in this browser’s settings'
            : 'Off for this device';
        toggleBtn.disabled = !subscription && Notification.permission === 'denied';
    }

    async function getServerKey() {
        const res = await fetch('/push/key');
        return keyToBytes((await res.json()).publicKey);
    }

    async function init() {
        const registration = await navigator.serviceWorker.ready;
        subscription = await registration.pushManager.getSubscription();
        if (subscription) {
            // A subscription made against different server keys (e.g. the
            // server's data was reset) can never receive anything - renew it.
            const key = await getServerKey();
            if (!sameKey(subscription.options.applicationServerKey, key)) {
                await subscription.unsubscribe();
                subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
            }
            await postJson('/push/subscribe', { subscription: subscription.toJSON() });
        }
        render();
    }

    // A browser without its push service fails the subscription with an
    // AbortError - Brave keeps it off until "Use Google services for push
    // messaging" is turned on.
    function subscribeError(err) {
        if (err && err.name === 'AbortError') {
            return navigator.brave
                ? 'Brave’s push service is off: turn on “Use Google services for push messaging” in Brave’s Privacy and security settings, then try again.'
                : 'This browser’s push service isn’t available.';
        }
        return "Couldn't change notification settings.";
    }

    // The browser's answer when it didn't allow notifications: blocked for
    // this site, or no decision at all - the prompt was dismissed, or the
    // browser didn't show one (inside the Android app, Brave asks the app,
    // which shows Android's own prompt).
    function permissionError(permission) {
        if (permission === 'denied') {
            return 'Notifications are blocked for this site - allow them in the browser’s site settings (Notifications), then try again.';
        }
        let inApp = false;
        try {
            inApp = sessionStorage.getItem('ausschnitt:androidApp') === '1';
        } catch { /* storage unavailable */ }
        if (inApp) {
            // The browser only lets the app answer for this site once it has linked the app to it.
            // It does that when the app opens, but remembers the link until the browser restarts,
            // so after a reinstall the link is missing and the request is refused without a prompt.
            return 'The browser hasn’t linked this app to the site yet. Force-stop the browser (Android settings → Apps → the browser → Force stop), then open Ausschnitt again and turn notifications on.';
        }
        return navigator.brave
            ? 'Brave didn’t ask for permission ("' + permission + '"). Check Brave’s site settings for notifications, and that Brave itself may send notifications in Android’s settings.'
            : 'The browser didn’t give permission ("' + permission + '") - try again, or allow notifications for this site in its settings.';
    }

    toggleBtn.addEventListener('click', async () => {
        toggleBtn.disabled = true;
        try {
            if (subscription) {
                await postJson('/push/unsubscribe', { endpoint: subscription.endpoint });
                await subscription.unsubscribe();
                subscription = null;
            } else {
                // Must run straight from the click - browsers only show the
                // permission prompt in response to a user gesture.
                const permission = await Notification.requestPermission();
                if (permission === 'granted') {
                    const registration = await navigator.serviceWorker.ready;
                    subscription = await registration.pushManager.subscribe({
                        userVisibleOnly: true,
                        applicationServerKey: await getServerKey()
                    });
                    await postJson('/push/subscribe', { subscription: subscription.toJSON() });
                } else {
                    showToast(permissionError(permission), { type: 'error', duration: 10000 });
                }
            }
        } catch (err) {
            console.error(err);
            showToast(subscribeError(err), { type: 'error', duration: 10000 });
        }
        toggleBtn.disabled = false;
        render();
    });

    init().catch(err => {
        console.error(err);
        unsupported("Couldn't check notification status.");
    });
})();
