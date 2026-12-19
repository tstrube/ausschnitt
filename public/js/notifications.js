// Settings page's notification rows: "Browser notifications" turns Web Push
// on/off for this device and keeps the server's copy of the subscription
// current; each row's "Send test" tests that one alone.
(() => {
    const toggleBtn = document.getElementById('notifyToggle');
    const testBtn = document.getElementById('notifyTest');
    const status = document.getElementById('notifyStatus');
    if (!toggleBtn) return;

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

    async function sendTest(url, body, sentMessage, failedMessage) {
        try {
            const result = await postJson(url, body);
            if (result.sent) showToast(sentMessage, { duration: 3000 });
            else showToast(failedMessage, { type: 'error' });
        } catch {
            showToast("Couldn't send a test notification.", { type: 'error' });
        }
    }

    const ntfyTestBtn = document.getElementById('ntfyTest');
    if (ntfyTestBtn) {
        ntfyTestBtn.addEventListener('click', () => sendTest('/settings/ntfy/test', null,
            'Test sent to your ntfy topic.', 'The ntfy server didn’t take the test - check the topic and token.'));
    }

    function unsupported(message) {
        toggleBtn.hidden = true;
        testBtn.hidden = true;
        status.textContent = message;
    }

    testBtn.addEventListener('click', () => sendTest('/push/test', { endpoint: subscription && subscription.endpoint },
        'Test sent to this device.', 'The browser’s push service didn’t take the test - try turning notifications off and on.'));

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
        testBtn.hidden = !subscription;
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
    // browser didn't show one.
    function permissionError(permission) {
        let inApp = false;
        try {
            inApp = sessionStorage.getItem('ausschnitt:androidApp') === '1';
        } catch { /* storage unavailable */ }
        if (inApp) {
            // Inside the Android app the browser asks the app instead of the user, but only
            // once Google's servers have confirmed, via /.well-known/assetlinks.json, that the
            // app belongs to this site. A server they can't reach is refused without a prompt.
            return 'The browser didn’t allow notifications in the app ("' + permission + '"). It only does once Google’s servers have confirmed the app belongs to this site, which needs a server reachable from the internet. Otherwise use ntfy notifications below. If the server is reachable, check that notifications are on for the Ausschnitt app in Android’s settings.';
        }
        if (permission === 'denied') {
            return 'Notifications are blocked for this site - allow them in the browser’s site settings (Notifications), then try again.';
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
