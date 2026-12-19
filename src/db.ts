import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';
import { Bookmark, Comic, ComicRow, Direction, Page, Panel, ReaderComic, ReadingDirection, SelectorFingerprint, UserComic } from './types';
import { DB_PATH, imagesDirForComic } from './paths';
import { comicUrlKey } from './utils/comicUrl';
import { Schedule, formatDays, parseDays, parseTime } from './utils/schedule';

let db: Database.Database;

function initDb(): void {
    const dir = path.dirname(DB_PATH);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

    db = new Database(DB_PATH);
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');

    db.exec(`
        -- Shared comic cache: the comic itself and its downloaded pages and
        -- panels, deduped by URL across accounts. Per-account state lives in
        -- comic_subscriptions, user_ignored_pages, bookmark_history and
        -- bookmarks.
        CREATE TABLE IF NOT EXISTS comics (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            url TEXT,
            title TEXT,
            selector_image TEXT,
            selector_next TEXT,
            selector_back TEXT,
            selector_first TEXT,
            selector_latest TEXT,
            -- LRU signal for disk-cap eviction (see evictOverCapIfNeeded):
            -- bumped whenever anyone reads a panel. NULL sorts as least
            -- recently used.
            cache_last_accessed_at TEXT DEFAULT NULL,
            -- New-page detection (src/newPageNotifier.ts): what the comic's
            -- "Latest" link pointed at last check, and when that ran.
            latest_signature TEXT DEFAULT NULL,
            latest_checked_at INTEGER DEFAULT NULL,
            -- Panel order within a page: 'ltr' or 'rtl' (manga). Shared,
            -- like the panels themselves (see setComicReadingDirection).
            reading_direction TEXT NOT NULL DEFAULT 'ltr'
        );

        CREATE TABLE IF NOT EXISTS pages (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            comic_id INTEGER,
            original_url TEXT,
            prev_id INTEGER,
            next_id INTEGER,
            page_order INTEGER,
            -- sha256 of the downloaded image - lets a homepage-anchored tip
            -- (fetch.ts's checkHomepageForNewPage) detect a new strip by
            -- content. NULL when unknown.
            image_hash TEXT DEFAULT NULL
        );

        CREATE TABLE IF NOT EXISTS panels (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            page_id INTEGER,
            panel_number INTEGER,
            image_path TEXT,
            -- Where the panel sat on its page, so the reading direction can
            -- reorder it without the image. NULL for panels stored before
            -- boxes were kept.
            box_left INTEGER DEFAULT NULL,
            box_top INTEGER DEFAULT NULL,
            box_width INTEGER DEFAULT NULL,
            box_height INTEGER DEFAULT NULL
        );

        -- "Resume history": resume points Save Resume Point replaced (see
        -- keepReplacedResumePoint). source is no longer told apart: older
        -- rows have 'auto' (the replaced position) or 'user' (the saved one,
        -- no longer added); new rows 'user'.
        CREATE TABLE IF NOT EXISTS bookmark_history (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            comic_id INTEGER,
            user_id INTEGER,
            page_id INTEGER,
            panel_id INTEGER,
            created_at TEXT DEFAULT (datetime('now')),
            source TEXT DEFAULT 'user'
        );

        CREATE TABLE IF NOT EXISTS settings (
            key TEXT PRIMARY KEY,
            value TEXT
        );

        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT UNIQUE NOT NULL,
            password_hash TEXT,
            is_admin INTEGER DEFAULT 0,
            has_seen_intro INTEGER DEFAULT 0,
            created_at TEXT DEFAULT (datetime('now')),
            -- Tapping a new-page notification opens the first page that is
            -- new since the comic was last opened ('new'), the resume point
            -- ('resume'), or the newest page ('latest').
            notification_target TEXT DEFAULT 'new',
            -- Default new-page check schedule (utils/schedule.ts): ISO
            -- weekdays ("1,3,5", empty = never) and a time of day, in the
            -- server's time zone.
            notify_days TEXT NOT NULL DEFAULT '1,2,3,4,5,6,7',
            notify_time TEXT NOT NULL DEFAULT '08:00',
            -- ntfy topic URL notifications also go to (utils/ntfy.ts; NULL =
            -- none), its optional access token, and the address the app was
            -- used from when it was set - what a tap on one opens.
            ntfy_url TEXT DEFAULT NULL,
            ntfy_token TEXT DEFAULT NULL,
            ntfy_origin TEXT DEFAULT NULL,
            -- The account opened the Android app (android/) since ntfy was
            -- set: a tap on an ntfy notification opens the app (1) rather
            -- than the browser (0).
            ntfy_android_app INTEGER NOT NULL DEFAULT 0,
            -- ntfy turned on (1) or off (0) - off keeps the topic saved.
            ntfy_enabled INTEGER NOT NULL DEFAULT 1,
            -- Several comics new in the same check: one notification for
            -- all of them (1) or one each (0).
            notify_combine INTEGER NOT NULL DEFAULT 1
        );

        CREATE TABLE IF NOT EXISTS sessions (
            sid TEXT PRIMARY KEY,
            session_json TEXT NOT NULL,
            expires_at INTEGER NOT NULL
        );

        -- One row per (account, comic): subscribing shares the comic's cache,
        -- this holds everything that's that account's own. NULL in
        -- reading_mode/hide_scroll_nav/notification_target means "use the
        -- default" (global setting or the account's own).
        CREATE TABLE IF NOT EXISTS comic_subscriptions (
            user_id INTEGER,
            comic_id INTEGER,
            last_read_page INTEGER DEFAULT NULL,
            last_read_panel INTEGER DEFAULT NULL,
            reading_mode TEXT DEFAULT NULL,
            start_at_first_panel INTEGER DEFAULT 0,
            hide_scroll_nav INTEGER DEFAULT NULL,
            notify_new_pages INTEGER DEFAULT 1,
            notification_target TEXT DEFAULT NULL,
            -- This comic's own check schedule, both NULL for the account's.
            notify_days TEXT DEFAULT NULL,
            notify_time TEXT DEFAULT NULL,
            -- When this account's schedule last ran for this comic, and the
            -- comic's "Latest" it was last told about (newPageNotifier.ts).
            notify_checked_at INTEGER DEFAULT NULL,
            notified_signature TEXT DEFAULT NULL,
            -- The comic's "Latest" right before the first notification this
            -- account got since it last opened the comic - the page the new
            -- ones follow ('new' notification target). NULL once opened.
            new_after_signature TEXT DEFAULT NULL,
            PRIMARY KEY (user_id, comic_id)
        );

        CREATE TABLE IF NOT EXISTS user_ignored_pages (
            user_id INTEGER,
            page_id INTEGER,
            ignored_at TEXT DEFAULT (datetime('now')),
            PRIMARY KEY (user_id, page_id)
        );

        CREATE TABLE IF NOT EXISTS bookmarks (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER,
            comic_id INTEGER,
            page_id INTEGER,
            panel_id INTEGER,
            name TEXT NOT NULL,
            created_at TEXT DEFAULT (datetime('now'))
        );

        -- One row per device/browser that turned on new-page notifications
        -- (see src/newPageNotifier.ts). origin is the address the app was
        -- opened from when subscribing - used as the push "contact" (VAPID
        -- subject), which push services require to be a real https URL.
        CREATE TABLE IF NOT EXISTS push_subscriptions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL,
            endpoint TEXT NOT NULL UNIQUE,
            p256dh TEXT NOT NULL,
            auth TEXT NOT NULL,
            origin TEXT NOT NULL,
            created_at TEXT DEFAULT (datetime('now'))
        );
    `);
}

// --- Settings (global key/value) ---

export function getSetting(key: string): string | null {
    const row = db.prepare(`SELECT value FROM settings WHERE key = ?`).get(key) as { value: string } | undefined;
    return row?.value ?? null;
}

export function setSetting(key: string, value: string): void {
    db.prepare(`
        INSERT INTO settings (key, value) VALUES (?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(key, value);
}

export function isMultiUser(): boolean {
    return getSetting('multi_user_enabled') === 'true';
}

// --- Users ---

export interface User {
    id: number;
    username: string;
    password_hash: string | null;
    is_admin: boolean;
    has_seen_intro: boolean;
    /** Where tapping a new-page notification takes this account. */
    notification_target: NotificationTarget;
    /** Default new-page check schedule; comics may have their own. */
    notify_schedule: Schedule;
    /** ntfy topic new-page notifications also go to; null for none. */
    ntfy: NtfySettings | null;
    /** Several comics new at once: one notification for all of them. */
    notify_combine: boolean;
}

export interface NtfySettings {
    url: string;
    token: string | null;
    origin: string;
    /** A tap opens the Android app rather than the browser. */
    androidApp: boolean;
    /** Notifications go to the topic; off keeps it saved. */
    enabled: boolean;
}

export type NotificationTarget = 'resume' | 'latest' | 'new';

export function parseNotificationTarget(raw: unknown): NotificationTarget | null {
    return raw === 'resume' || raw === 'latest' || raw === 'new' ? raw : null;
}

interface UserRow {
    id: number;
    username: string;
    password_hash: string | null;
    is_admin: number;
    has_seen_intro: number;
    notification_target: string | null;
    notify_days: string;
    notify_time: string;
    ntfy_url: string | null;
    ntfy_token: string | null;
    ntfy_origin: string | null;
    ntfy_android_app: number;
    ntfy_enabled: number;
    notify_combine: number;
}

function mapUserRow(row: UserRow): User {
    return {
        id: row.id,
        username: row.username,
        password_hash: row.password_hash,
        is_admin: !!row.is_admin,
        has_seen_intro: !!row.has_seen_intro,
        notification_target: parseNotificationTarget(row.notification_target) ?? 'new',
        notify_schedule: { days: parseDays(row.notify_days), time: parseTime(row.notify_time) ?? DEFAULT_NOTIFY_TIME },
        ntfy: row.ntfy_url && row.ntfy_origin ? { url: row.ntfy_url, token: row.ntfy_token, origin: row.ntfy_origin, androidApp: row.ntfy_android_app === 1, enabled: row.ntfy_enabled !== 0 } : null,
        notify_combine: row.notify_combine !== 0
    };
}

export function setUserNotifyCombine(id: number, combine: boolean): void {
    db.prepare(`UPDATE users SET notify_combine = ? WHERE id = ?`).run(combine ? 1 : 0, id);
}

export function setUserNtfy(id: number, ntfy: NtfySettings | null): void {
    db.prepare(`UPDATE users SET ntfy_url = ?, ntfy_token = ?, ntfy_origin = ?, ntfy_android_app = ?, ntfy_enabled = ? WHERE id = ?`)
        .run(ntfy?.url ?? null, ntfy?.token ?? null, ntfy?.origin ?? null, ntfy?.androidApp ? 1 : 0, ntfy?.enabled === false ? 0 : 1, id);
}

export function setUserNtfyEnabled(id: number, enabled: boolean): void {
    db.prepare(`UPDATE users SET ntfy_enabled = ? WHERE id = ?`).run(enabled ? 1 : 0, id);
}

export function setUserNtfyAndroidApp(id: number): void {
    db.prepare(`UPDATE users SET ntfy_android_app = 1 WHERE id = ? AND ntfy_url IS NOT NULL`).run(id);
}

export const DEFAULT_NOTIFY_TIME = '08:00';

export function setUserNotifySchedule(id: number, schedule: Schedule): void {
    db.prepare(`UPDATE users SET notify_days = ?, notify_time = ? WHERE id = ?`).run(formatDays(schedule.days), schedule.time, id);
}

export function setUserNotificationTarget(id: number, target: NotificationTarget): void {
    db.prepare(`UPDATE users SET notification_target = ? WHERE id = ?`).run(target, id);
}

// Whether any account exists yet - the setup wizard's own gate (see
// src/middleware/auth.ts): everything redirects to /setup until this is true.
export function hasAnyUser(): boolean {
    const row = db.prepare(`SELECT 1 FROM users LIMIT 1`).get();
    return !!row;
}

export function createUser(username: string, passwordHash: string | null, isAdmin: boolean): number {
    const result = db.prepare(`
        INSERT INTO users (username, password_hash, is_admin, notification_target) VALUES (?, ?, ?, 'new')
    `).run(username, passwordHash, isAdmin ? 1 : 0);
    return result.lastInsertRowid as number;
}

export function getUserById(id: number): User | null {
    const row = db.prepare(`SELECT * FROM users WHERE id = ?`).get(id) as UserRow | undefined;
    return row ? mapUserRow(row) : null;
}

export function getUserByUsername(username: string): User | null {
    const row = db.prepare(`SELECT * FROM users WHERE username = ?`).get(username) as UserRow | undefined;
    return row ? mapUserRow(row) : null;
}

export function listUsers(): User[] {
    const rows = db.prepare(`SELECT * FROM users ORDER BY id`).all() as UserRow[];
    return rows.map(mapUserRow);
}

// Removes the account and everything that's only its own; a comic it was
// the last subscriber of goes too (see removeUserFromComic).
export function deleteUser(id: number): void {
    for (const comic of getComicsForUser(id)) {
        removeUserFromComic(id, comic.id);
    }
    db.prepare(`DELETE FROM push_subscriptions WHERE user_id = ?`).run(id);
    db.prepare(`DELETE FROM users WHERE id = ?`).run(id);
}

export function setUserPassword(id: number, passwordHash: string | null): void {
    db.prepare(`UPDATE users SET password_hash = ? WHERE id = ?`).run(passwordHash, id);
}

export function markIntroSeen(id: number): void {
    db.prepare(`UPDATE users SET has_seen_intro = 1 WHERE id = ?`).run(id);
}

// --- Sessions (express-session store backing - see src/utils/sessionStore.ts) ---

export function getSessionRow(sid: string): { session_json: string; expires_at: number } | null {
    const row = db.prepare(`SELECT session_json, expires_at FROM sessions WHERE sid = ?`).get(sid) as { session_json: string; expires_at: number } | undefined;
    return row ?? null;
}

export function setSessionRow(sid: string, sessionJson: string, expiresAt: number): void {
    db.prepare(`
        INSERT INTO sessions (sid, session_json, expires_at) VALUES (?, ?, ?)
        ON CONFLICT(sid) DO UPDATE SET session_json = excluded.session_json, expires_at = excluded.expires_at
    `).run(sid, sessionJson, expiresAt);
}

export function destroySessionRow(sid: string): void {
    db.prepare(`DELETE FROM sessions WHERE sid = ?`).run(sid);
}

export function pruneExpiredSessions(): void {
    db.prepare(`DELETE FROM sessions WHERE expires_at < ?`).run(Date.now());
}

export type ReadingMode = 'paged' | 'scroll';
// Endless scroll unless the global setting explicitly says paged - so a
// fresh install (setting never saved) starts in scroll mode.
export function getDefaultReadingMode(): ReadingMode {
    return getSetting('default_reading_mode') === 'paged' ? 'paged' : 'scroll';
}

// The comic's own reading mode if set, otherwise the global default.
export function getEffectiveReadingMode(userComic: Pick<UserComic, 'reading_mode'>): ReadingMode {
    if (userComic.reading_mode === 'paged' || userComic.reading_mode === 'scroll') return userComic.reading_mode;
    return getDefaultReadingMode();
}

// Whether endless scroll hides its bottom First/Latest bar. Shown unless the
// global setting explicitly says hide.
export function getDefaultHideScrollNav(): boolean {
    return getSetting('default_hide_scroll_nav') === 'true';
}

export function getEffectiveHideScrollNav(userComic: Pick<UserComic, 'hide_scroll_nav'>): boolean {
    if (userComic.hide_scroll_nav !== null) return userComic.hide_scroll_nav;
    return getDefaultHideScrollNav();
}

function hideScrollNavFromDb(value: number | null): boolean | null {
    return value === null ? null : !!value;
}

initDb();

// --- Comic CRUD ---

function parseSelector(value: string | null): SelectorFingerprint | null {
    return value ? JSON.parse(value) as SelectorFingerprint : null;
}

function mapComicRow(row: ComicRow): Comic {
    return {
        id: row.id,
        url: row.url,
        title: row.title,
        selector_image: parseSelector(row.selector_image),
        selector_next: parseSelector(row.selector_next),
        selector_back: parseSelector(row.selector_back),
        selector_first: parseSelector(row.selector_first),
        selector_latest: parseSelector(row.selector_latest),
        reading_direction: row.reading_direction === 'rtl' ? 'rtl' : 'ltr'
    };
}

// Comics are shared, deduped by URL - if another account already added this
// exact URL, this just subscribes the new user to the existing comic (and
// its already-downloaded cache) instead of creating a duplicate. Only a
// genuinely new URL creates a new row.
// An existing comic with the same URL (comicUrlKey) keeps its title,
// selectors and reading direction; the account just subscribes to it.
export function insertComic(url: string, title: string, readingDirection: ReadingDirection, userId: number): number {
    const existing = getComicByUrl(url);
    const comicId = existing
        ? existing.id
        : (db.prepare(`INSERT INTO comics (url, title, reading_direction) VALUES (?, ?, ?)`).run(url, title, readingDirection).lastInsertRowid as number);

    db.prepare(`INSERT OR IGNORE INTO comic_subscriptions (user_id, comic_id) VALUES (?, ?)`).run(userId, comicId);
    return comicId;
}

// A comic added with its selectors, stored together once Select Elements
// is done (routes/select.ts). If another account set the same comic up in
// the meantime, its selectors stay and this account just subscribes.
export function addComic(
    url: string,
    title: string,
    readingDirection: ReadingDirection,
    userId: number,
    selectors: Partial<Record<typeof SELECTOR_COLUMNS[number], SelectorFingerprint>>
): number {
    return db.transaction(() => {
        const alreadySetUp = !!getComicByUrl(url)?.selector_image;
        const comicId = insertComic(url, title, readingDirection, userId);
        if (!alreadySetUp) updateComicSelectors(comicId, selectors);
        return comicId;
    })();
}

export function getComic(id: number): Comic | null {
    const row = db.prepare(`SELECT * FROM comics WHERE id = ?`).get(id) as ComicRow | undefined;
    return row ? mapComicRow(row) : null;
}

// The comic whose URL is the same comic as `url` (comicUrlKey), however
// either was written.
export function getComicByUrl(url: string): Comic | null {
    const key = comicUrlKey(url);
    const row = (db.prepare(`SELECT * FROM comics ORDER BY id`).all() as ComicRow[])
        .find(r => comicUrlKey(r.url) === key);
    return row ? mapComicRow(row) : null;
}

// All comics, regardless of who's subscribed - only for genuinely global
// operations. Anything a user sees or acts on goes through getComicsForUser.
function getComics(): Comic[] {
    const rows = db.prepare(`SELECT * FROM comics`).all() as ComicRow[];
    return rows.map(mapComicRow);
}

// Titles compare alphabetically, ignoring case and accents, with numbers
// by value ("Vol 9" before "Vol 10").
const titleCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

// Sorted by title, so every list of the user's comics shows them in the
// same order.
export function getComicsForUser(userId: number): Comic[] {
    const rows = db.prepare(`
        SELECT comics.* FROM comics
        JOIN comic_subscriptions ON comic_subscriptions.comic_id = comics.id
        WHERE comic_subscriptions.user_id = ?
    `).all(userId) as ComicRow[];
    return rows.map(mapComicRow).sort((a, b) => titleCollator.compare(a.title, b.title) || a.id - b.id);
}

export function isUserSubscribed(userId: number, comicId: number): boolean {
    return !!db.prepare(`
        SELECT 1 FROM comic_subscriptions WHERE user_id = ? AND comic_id = ?
    `).get(userId, comicId);
}

function getComicSubscriberCount(comicId: number): number {
    const row = db.prepare(`
        SELECT COUNT(*) as count FROM comic_subscriptions WHERE comic_id = ?
    `).get(comicId) as { count: number };
    return row.count;
}

// Unsubscribes one user from a comic, dropping their own state for it. The
// comic and its pages/panels are shared cache other accounts may still be
// reading, so they're only wiped once the last subscriber leaves - in
// single-user mode, immediately.
export function removeUserFromComic(userId: number, comicId: number): void {
    db.prepare(`DELETE FROM comic_subscriptions WHERE user_id = ? AND comic_id = ?`).run(userId, comicId);
    db.prepare(`DELETE FROM bookmarks WHERE user_id = ? AND comic_id = ?`).run(userId, comicId);
    db.prepare(`DELETE FROM bookmark_history WHERE user_id = ? AND comic_id = ?`).run(userId, comicId);
    db.prepare(`
        DELETE FROM user_ignored_pages
        WHERE user_id = ? AND page_id IN (SELECT id FROM pages WHERE comic_id = ?)
    `).run(userId, comicId);
    if (getComicSubscriberCount(comicId) === 0) {
        deleteComic(comicId);
    }
}

// A comic's shared fields (title/url/selectors) merged with one user's
// reading state - the shape ReaderCache and the reader routes work with.
// Null if this user isn't subscribed.
export function getReaderComic(userId: number, comicId: number): ReaderComic | null {
    const row = db.prepare(`
        SELECT
            comics.id, comics.url, comics.title,
            comics.selector_image, comics.selector_next, comics.selector_back,
            comics.selector_first, comics.selector_latest, comics.reading_direction,
            comic_subscriptions.last_read_page, comic_subscriptions.last_read_panel,
            comic_subscriptions.reading_mode, comic_subscriptions.start_at_first_panel,
            comic_subscriptions.hide_scroll_nav
        FROM comics
        JOIN comic_subscriptions ON comic_subscriptions.comic_id = comics.id
        WHERE comics.id = ? AND comic_subscriptions.user_id = ?
    `).get(comicId, userId) as (ComicRow & { last_read_page: number | null; last_read_panel: number | null; reading_mode: string | null; start_at_first_panel: number; hide_scroll_nav: number | null }) | undefined;
    if (!row) return null;

    return {
        ...mapComicRow(row),
        last_read_page: row.last_read_page,
        last_read_panel: row.last_read_panel,
        reading_mode: row.reading_mode,
        start_at_first_panel: !!row.start_at_first_panel,
        hide_scroll_nav: hideScrollNavFromDb(row.hide_scroll_nav)
    };
}

export function getUserComic(userId: number, comicId: number): UserComic | null {
    const row = db.prepare(`
        SELECT * FROM comic_subscriptions WHERE user_id = ? AND comic_id = ?
    `).get(userId, comicId) as { user_id: number; comic_id: number; last_read_page: number | null; last_read_panel: number | null; reading_mode: string | null; start_at_first_panel: number; hide_scroll_nav: number | null; notify_new_pages: number; notification_target: string | null; notify_days: string | null; notify_time: string | null } | undefined;
    if (!row) return null;

    return {
        user_id: row.user_id,
        comic_id: row.comic_id,
        last_read_page: row.last_read_page,
        last_read_panel: row.last_read_panel,
        reading_mode: row.reading_mode,
        start_at_first_panel: !!row.start_at_first_panel,
        hide_scroll_nav: hideScrollNavFromDb(row.hide_scroll_nav),
        notify_new_pages: !!row.notify_new_pages,
        notification_target: parseNotificationTarget(row.notification_target),
        notify_schedule: subscriptionSchedule(row.notify_days, row.notify_time)
    };
}

// A comic's own schedule, or null for the account's.
function subscriptionSchedule(days: string | null, time: string | null): Schedule | null {
    const parsed = parseTime(time);
    return days === null || !parsed ? null : { days: parseDays(days), time: parsed };
}

// The comic's own choice if set, otherwise the account's default.
export function getEffectiveNotificationTarget(user: Pick<User, 'notification_target'>, userComic: Pick<UserComic, 'notification_target'>): NotificationTarget {
    return userComic.notification_target ?? user.notification_target;
}

export function updateUserComicSettings(userId: number, comicId: number, data: { reading_mode: string | null; start_at_first_panel: boolean; hide_scroll_nav: boolean | null; notify_new_pages: boolean; notification_target: NotificationTarget | null; notify_schedule: Schedule | null }): void {
    db.prepare(`
        UPDATE comic_subscriptions
        SET reading_mode = ?, start_at_first_panel = ?, hide_scroll_nav = ?, notify_new_pages = ?, notification_target = ?,
            notify_days = ?, notify_time = ?
        WHERE user_id = ? AND comic_id = ?
    `).run(
        data.reading_mode || null, data.start_at_first_panel ? 1 : 0, data.hide_scroll_nav === null ? null : data.hide_scroll_nav ? 1 : 0,
        data.notify_new_pages ? 1 : 0, data.notification_target,
        data.notify_schedule ? formatDays(data.notify_schedule.days) : null, data.notify_schedule?.time ?? null,
        userId, comicId
    );
}

const SELECTOR_COLUMNS = ['selector_image', 'selector_next', 'selector_back', 'selector_first', 'selector_latest'] as const;

// `selectors` comes straight from the client, so only known columns are
// written.
export function updateComicSelectors(
    comicId: number,
    selectors: Partial<Record<typeof SELECTOR_COLUMNS[number], SelectorFingerprint>>
): void {
    const updates: string[] = [];
    const values: (string | number | null)[] = [];

    for (const column of SELECTOR_COLUMNS) {
        if (!(column in selectors)) continue;
        const value = selectors[column];
        updates.push(`${column} = ?`);
        values.push(value ? JSON.stringify(value) : null);
    }

    if (updates.length === 0) return;

    values.push(comicId);
    db.prepare(`UPDATE comics SET ${updates.join(', ')} WHERE id = ?`).run(...values);
}

export function updateLastRead(userId: number, comicId: number, pageId: number | null, panelId: number | null): void {
    db.prepare(`
        UPDATE comic_subscriptions
        SET last_read_page = ?, last_read_panel = ?
        WHERE user_id = ? AND comic_id = ?
    `).run(pageId, panelId, userId, comicId);
}

export type BookmarkSource = 'user' | 'auto';

export interface BookmarkHistoryEntry {
    id: number;
    comic_id: number;
    user_id: number;
    page_id: number;
    panel_id: number;
    created_at: string;
    source: BookmarkSource;
}

// Resume points "Save Resume Point" replaced, for finding your spot again
// when re-reading (see keepReplacedResumePoint in routes/reader.ts). Not a
// record of every page read. Capped at MAX_BOOKMARK_HISTORY per user and comic, oldest
// dropped first.
export const MAX_BOOKMARK_HISTORY = 10;

export function addBookmarkHistoryEntry(userId: number, comicId: number, pageId: number, panelId: number, source: BookmarkSource = 'user'): void {
    // Millisecond ISO timestamp - the column default only has seconds.
    db.prepare(`
        INSERT INTO bookmark_history (comic_id, user_id, page_id, panel_id, created_at, source) VALUES (?, ?, ?, ?, ?, ?)
    `).run(comicId, userId, pageId, panelId, new Date().toISOString(), source);

    db.prepare(`
        DELETE FROM bookmark_history
        WHERE comic_id = ? AND user_id = ? AND id NOT IN (
            SELECT id FROM bookmark_history WHERE comic_id = ? AND user_id = ? ORDER BY created_at DESC, id DESC LIMIT ?
        )
    `).run(comicId, userId, comicId, userId, MAX_BOOKMARK_HISTORY);
}

export function deleteBookmarkHistoryEntry(userId: number, comicId: number, id: number): void {
    db.prepare(`DELETE FROM bookmark_history WHERE id = ? AND comic_id = ? AND user_id = ?`).run(id, comicId, userId);
}

// The reader's own history panel - the full list is on the comic's
// settings page.
export function getRecentBookmarkHistory(userId: number, comicId: number, limit: number): BookmarkHistoryEntry[] {
    return db.prepare(`
        SELECT * FROM bookmark_history WHERE comic_id = ? AND user_id = ? ORDER BY created_at DESC, id DESC LIMIT ?
    `).all(comicId, userId, limit) as BookmarkHistoryEntry[];
}

export interface Paginated<T> {
    entries: T[];
    total: number;
}

export function getBookmarkHistoryPage(userId: number, comicId: number, page: number, pageSize: number): Paginated<BookmarkHistoryEntry> {
    const total = (db.prepare(`
        SELECT COUNT(*) as count FROM bookmark_history WHERE comic_id = ? AND user_id = ?
    `).get(comicId, userId) as { count: number }).count;
    const entries = db.prepare(`
        SELECT * FROM bookmark_history WHERE comic_id = ? AND user_id = ? ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?
    `).all(comicId, userId, pageSize, (page - 1) * pageSize) as BookmarkHistoryEntry[];
    return { entries, total };
}

export function getBookmarkHistoryEntry(userId: number, comicId: number, historyId: number): BookmarkHistoryEntry | null {
    return db.prepare(`
        SELECT * FROM bookmark_history WHERE id = ? AND comic_id = ? AND user_id = ?
    `).get(historyId, comicId, userId) as BookmarkHistoryEntry ?? null;
}

function deleteComic(id: number): void {
    clearComicPages(id);
    db.prepare(`DELETE FROM bookmarks WHERE comic_id = ?`).run(id);
    db.prepare(`DELETE FROM comics WHERE id = ?`).run(id);
}

// Deletes every crawled page/panel for a comic and their image files, but
// keeps the comic row itself (title/url/selectors) - used by "Clear" and by
// deleteComic. Each comic's images live in their own folder, so this is one
// recursive delete of that folder, including any file the database doesn't
// reference.
export function clearComicPages(id: number): void {
    db.prepare(`DELETE FROM user_ignored_pages WHERE page_id IN (SELECT id FROM pages WHERE comic_id = ?)`).run(id);
    db.prepare(`DELETE FROM panels WHERE page_id IN (SELECT id FROM pages WHERE comic_id = ?)`).run(id);
    db.prepare(`DELETE FROM pages WHERE comic_id = ?`).run(id);
    db.prepare(`DELETE FROM bookmark_history WHERE comic_id = ?`).run(id);
    // Reading position only - the per-comic settings survive a cache wipe.
    db.prepare(`UPDATE comic_subscriptions SET last_read_page = NULL, last_read_panel = NULL WHERE comic_id = ?`).run(id);

    const dir = imagesDirForComic(id);
    try {
        fs.rmSync(dir, { recursive: true, force: true });
    } catch (err) {
        console.warn(`Failed to remove image folder for comic ${id}: ${dir}`, err);
    }
}

export function clearAllComicsPages(): void {
    for (const comic of getComics()) {
        clearComicPages(comic.id);
    }
}

// Total size of every file in a comic's image folder.
export function getComicDiskUsageBytes(id: number): number {
    const dir = imagesDirForComic(id);
    let total = 0;

    const walk = (current: string) => {
        let entries: fs.Dirent[];
        try {
            entries = fs.readdirSync(current, { withFileTypes: true });
        } catch {
            return;
        }
        for (const entry of entries) {
            const entryPath = path.join(current, entry.name);
            if (entry.isDirectory()) walk(entryPath);
            else {
                try {
                    total += fs.statSync(entryPath).size;
                } catch {
                    // File may have been removed concurrently - skip it.
                }
            }
        }
    };
    walk(dir);
    return total;
}

// --- Page CRUD ---

// Never links next_id/prev_id: page_order is only an insertion/sort index,
// and a First/Latest insertion can land next to a page thousands of strips
// away. Callers set the one link a crawl confirmed via setPageLinkVerified.
export function insertPage(comic_id: number, original_url: string, direction: Direction, ref_page_id: number | null = null, image_hash: string | null = null): number {
    const page_order = getInsertOrder(comic_id, direction, ref_page_id);

    const stmt = db.prepare(`
        INSERT INTO pages (
            comic_id, original_url, page_order, image_hash
        ) VALUES (?, ?, ?, ?)
    `);
    const result = stmt.run(
        comic_id,
        original_url,
        page_order,
        image_hash
    );

    return result.lastInsertRowid as number;
}

function getInsertOrder(
    comicId: number,
    direction: Direction,
    refPageId: number | null = null
): number {
    if (direction === 'first') {
        const row = db.prepare(`SELECT MIN(page_order) as min FROM pages WHERE comic_id = ?`).get(comicId) as { min: number } | undefined;
        return (row?.min ?? 0) - 1;
    }

    if (direction === 'latest') {
        const row = db.prepare(`SELECT MAX(page_order) as max FROM pages WHERE comic_id = ?`).get(comicId) as { max: number } | undefined;
        return (row?.max ?? -1) + 1;
    }

    if (!refPageId) throw new Error(`refPageId required for position "${direction}"`);
    const refPage = getPage(refPageId);
    if (!refPage) throw new Error('Reference page not found');

    const baseOrder = refPage.page_order;

    // Shift pages to make space
    const shiftStart = direction === 'back' ? baseOrder : baseOrder + 1;
    db.prepare(`
        UPDATE pages
        SET page_order = page_order + 1
        WHERE comic_id = ? AND page_order >= ?
    `).run(comicId, shiftStart);

    return direction === 'back' ? baseOrder : baseOrder + 1;
}

export function setPageLinkVerified(
    sourceId: number,
    targetId: number,
    direction: Direction
) {
    if (direction === 'next') {
        db.prepare(`
            UPDATE pages
            SET next_id = ?
            WHERE id = ?
        `).run(targetId, sourceId);

        db.prepare(`
            UPDATE pages
            SET prev_id = ?
            WHERE id = ?
        `).run(sourceId, targetId);
    } else if (direction === 'back') {
        db.prepare(`
            UPDATE pages
            SET prev_id = ?
            WHERE id = ?
        `).run(targetId, sourceId);

        db.prepare(`
            UPDATE pages
            SET next_id = ?
            WHERE id = ?
        `).run(sourceId, targetId);
    }
}

export function getPage(pageId: number): Page | null {
    return db.prepare(`SELECT * FROM pages WHERE id = ?`).get(pageId) as Page ?? null;
}

// Scoped by comic_id - two different comics can register overlapping or
// identical URLs (the same site added twice, two comics sharing a domain),
// and one comic's navigation must never see another comic's pages.
export function getPageByUrl(comicId: number, originalUrl: string): Page | null {
    return db.prepare(`SELECT * FROM pages WHERE comic_id = ? AND original_url = ?`).get(comicId, originalUrl) as Page ?? null;
}

// Ignoring a page never deletes it - navigation just steps over it (see
// ReaderCache.firstNonIgnoredPage). Per account and always reversible.
// Once every subscriber ignores it, only its panel files go
// (releasePageImages).
export function isPageIgnoredByUser(userId: number, pageId: number): boolean {
    return !!db.prepare(`SELECT 1 FROM user_ignored_pages WHERE user_id = ? AND page_id = ?`).get(userId, pageId);
}

export function setUserPageIgnored(userId: number, pageId: number, ignored: boolean): void {
    if (ignored) {
        db.prepare(`INSERT OR IGNORE INTO user_ignored_pages (user_id, page_id) VALUES (?, ?)`).run(userId, pageId);
    } else {
        db.prepare(`DELETE FROM user_ignored_pages WHERE user_id = ? AND page_id = ?`).run(userId, pageId);
    }
}

// Whether every subscriber of the page's comic has ignored it - nobody's
// reading would show it.
export function isPageIgnoredByAllSubscribers(pageId: number): boolean {
    return !db.prepare(`
        SELECT 1 FROM comic_subscriptions cs
        JOIN pages p ON p.comic_id = cs.comic_id
        WHERE p.id = ? AND NOT EXISTS (
            SELECT 1 FROM user_ignored_pages u WHERE u.user_id = cs.user_id AND u.page_id = p.id
        )
    `).get(pageId);
}

export function getIgnoredPages(userId: number, comicId: number): (Page & { ignored_at: string })[] {
    return db.prepare(`
        SELECT pages.*, user_ignored_pages.ignored_at FROM user_ignored_pages
        JOIN pages ON pages.id = user_ignored_pages.page_id
        WHERE user_ignored_pages.user_id = ? AND pages.comic_id = ?
        ORDER BY user_ignored_pages.ignored_at DESC, pages.id DESC
    `).all(userId, comicId) as (Page & { ignored_at: string })[];
}

// --- Panel CRUD ---

export function insertPanel(data: {
    page_id: number;
    panel_number: number;
    image_path: string;
    box: PanelBox;
}): number {
    const stmt = db.prepare(`
        INSERT INTO panels (page_id, panel_number, image_path, box_left, box_top, box_width, box_height)
        VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    const { left, top, width, height } = data.box;
    const result = stmt.run(data.page_id, data.panel_number, data.image_path, left, top, width, height);
    return result.lastInsertRowid as number;
}

export function getPanels(pageId: number): Panel[] {
    return db.prepare(`
        SELECT * FROM panels
        WHERE page_id = ?
        ORDER BY panel_number ASC
    `).all(pageId) as Panel[];
}

// Deletes a page's panel image files but keeps its panel rows (image_path
// NULL), so resume points, history, bookmarks and the reader's Undo still
// point at real panels; setPanelImages fills them in again.
export function releasePageImages(pageId: number): void {
    const panels = getPanels(pageId);
    db.prepare(`UPDATE panels SET image_path = NULL WHERE page_id = ?`).run(pageId);
    for (const panel of panels) {
        if (!panel.image_path) continue;
        try {
            fs.unlinkSync(panel.image_path);
        } catch (err) {
            console.warn(`Failed to remove panel image ${panel.image_path}`, err);
        }
    }
}

// A released page's freshly split images, onto its existing panel rows in
// order - the same image splits the same way, so every panel keeps its id.
// If the count differs, extra rows go and missing ones are added.
export function setPanelImages(pageId: number, images: { path: string; box: PanelBox }[]): void {
    db.transaction(() => {
        const panels = getPanels(pageId);
        images.forEach(({ path: imagePath, box }, index) => {
            if (index < panels.length) {
                db.prepare(`UPDATE panels SET image_path = ?, panel_number = ?, box_left = ?, box_top = ?, box_width = ?, box_height = ? WHERE id = ?`)
                    .run(imagePath, index, box.left, box.top, box.width, box.height, panels[index].id);
            } else {
                insertPanel({ page_id: pageId, panel_number: index, image_path: imagePath, box });
            }
        });
        for (const extra of panels.slice(images.length)) {
            db.prepare(`DELETE FROM panels WHERE id = ?`).run(extra.id);
        }
    })();
}

export interface PanelBox {
    left: number;
    top: number;
    width: number;
    height: number;
}

export function setComicReadingDirection(comicId: number, direction: ReadingDirection): void {
    db.prepare(`UPDATE comics SET reading_direction = ? WHERE id = ?`).run(direction, comicId);
}

// Every stored page of a comic, with its panels in their current order.
export function getComicPagesWithPanels(comicId: number): { page: Page; panels: Panel[] }[] {
    return (db.prepare(`SELECT * FROM pages WHERE comic_id = ?`).all(comicId) as Page[])
        .map(page => ({ page, panels: getPanels(page.id) }));
}

// Renumbers a page's panels to the given order of their ids.
export function setPanelOrder(panelIds: number[]): void {
    db.transaction(() => {
        panelIds.forEach((id, index) => db.prepare(`UPDATE panels SET panel_number = ? WHERE id = ?`).run(index, id));
    })();
}

export function getPanelById(panelId: number): Panel | null {
    return db.prepare(`SELECT * FROM panels WHERE id = ?`).get(panelId) as Panel ?? null;
}

// --- Named bookmarks (see Bookmark in types.ts) ---

export function createBookmark(userId: number, comicId: number, pageId: number, panelId: number, name: string): number {
    const result = db.prepare(`
        INSERT INTO bookmarks (user_id, comic_id, page_id, panel_id, name) VALUES (?, ?, ?, ?, ?)
    `).run(userId, comicId, pageId, panelId, name);
    return result.lastInsertRowid as number;
}

// The reader's own 🔖 panel - the full cross-comic list is on /bookmarks.
export function getBookmarksForComic(userId: number, comicId: number): Bookmark[] {
    return db.prepare(`
        SELECT * FROM bookmarks WHERE user_id = ? AND comic_id = ? ORDER BY created_at DESC, id DESC
    `).all(userId, comicId) as Bookmark[];
}

// Every bookmark this user has, across every comic - the manager page.
export function getBookmarksPageForUser(userId: number, page: number, pageSize: number): Paginated<Bookmark & { comic_title: string; comic_reading_direction: string }> {
    const total = (db.prepare(`SELECT COUNT(*) as count FROM bookmarks WHERE user_id = ?`).get(userId) as { count: number }).count;
    const entries = db.prepare(`
        SELECT bookmarks.*, comics.title as comic_title, comics.reading_direction as comic_reading_direction FROM bookmarks
        JOIN comics ON comics.id = bookmarks.comic_id
        WHERE bookmarks.user_id = ?
        ORDER BY bookmarks.created_at DESC, bookmarks.id DESC
        LIMIT ? OFFSET ?
    `).all(userId, pageSize, (page - 1) * pageSize) as (Bookmark & { comic_title: string; comic_reading_direction: string })[];
    return { entries, total };
}

export function getBookmark(userId: number, id: number): Bookmark | null {
    return db.prepare(`SELECT * FROM bookmarks WHERE id = ? AND user_id = ?`).get(id, userId) as Bookmark ?? null;
}

export function renameBookmark(userId: number, id: number, name: string): void {
    db.prepare(`UPDATE bookmarks SET name = ? WHERE id = ? AND user_id = ?`).run(name, id, userId);
}

export function deleteBookmark(userId: number, id: number): void {
    db.prepare(`DELETE FROM bookmarks WHERE id = ? AND user_id = ?`).run(id, userId);
}

// --- Disk-usage cap & LRU eviction ---

export function getTotalDiskUsageBytes(): number {
    return getComics().reduce((sum, comic) => sum + getComicDiskUsageBytes(comic.id), 0);
}

// Bumped whenever any user views a panel of this comic - the LRU signal
// for disk-cap eviction (see getLeastRecentlyAccessedComic).
export function touchComicCacheAccess(comicId: number): void {
    db.prepare(`UPDATE comics SET cache_last_accessed_at = ? WHERE id = ?`).run(new Date().toISOString(), comicId);
}

// Least-recently-read comic, excluding ones already handled in the current
// eviction pass (see evictOverCapIfNeeded). Never-read comics come first.
export function getLeastRecentlyAccessedComic(excludeIds: number[] = []): Comic | null {
    const placeholders = excludeIds.map(() => '?').join(',');
    const row = db.prepare(`
        SELECT * FROM comics
        ${excludeIds.length ? `WHERE id NOT IN (${placeholders})` : ''}
        ORDER BY (cache_last_accessed_at IS NULL) DESC, cache_last_accessed_at ASC
        LIMIT 1
    `).get(...excludeIds) as ComicRow | undefined;
    return row ? mapComicRow(row) : null;
}

// --- New-page notifications (see src/newPageNotifier.ts) ---

export interface PushSubscriptionRow {
    id: number;
    user_id: number;
    endpoint: string;
    p256dh: string;
    auth: string;
    origin: string;
}

// Upsert by endpoint - a browser re-reports the same subscription on every
// visit (public/js/notifications.js), and a device that switched accounts
// moves over to the new one.
export function savePushSubscription(userId: number, sub: { endpoint: string; p256dh: string; auth: string; origin: string }): void {
    db.prepare(`
        INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, origin) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, origin = excluded.origin
    `).run(userId, sub.endpoint, sub.p256dh, sub.auth, sub.origin);
}

export function deletePushSubscription(userId: number, endpoint: string): void {
    db.prepare(`DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?`).run(userId, endpoint);
}

export function getPushSubscriptionsForUser(userId: number): PushSubscriptionRow[] {
    return db.prepare(`SELECT * FROM push_subscriptions WHERE user_id = ?`).all(userId) as PushSubscriptionRow[];
}

// Every (account, comic) a scheduled new-page check could be due for: the
// account hasn't muted the comic AND has a device with notifications turned
// on or an ntfy topic that's on, and the comic can be crawled. With nobody opted in, the checker never
// contacts any comic site.
export interface ScheduledCheck {
    user_id: number;
    comic: Comic & { latest_signature: string | null; latest_checked_at: number | null };
    schedule: Schedule;
    notify_checked_at: number | null;
    notified_signature: string | null;
}

export function getScheduledChecks(): ScheduledCheck[] {
    const rows = db.prepare(`
        SELECT comics.*,
            comic_subscriptions.user_id AS sub_user_id,
            comic_subscriptions.notify_days AS sub_notify_days, comic_subscriptions.notify_time AS sub_notify_time,
            comic_subscriptions.notify_checked_at, comic_subscriptions.notified_signature,
            users.notify_days AS user_notify_days, users.notify_time AS user_notify_time
        FROM comic_subscriptions
        JOIN comics ON comics.id = comic_subscriptions.comic_id
        JOIN users ON users.id = comic_subscriptions.user_id
        WHERE comic_subscriptions.notify_new_pages = 1
          AND comics.selector_image IS NOT NULL AND comics.selector_latest IS NOT NULL
          AND ((users.ntfy_url IS NOT NULL AND users.ntfy_enabled = 1)
               OR EXISTS (SELECT 1 FROM push_subscriptions WHERE push_subscriptions.user_id = comic_subscriptions.user_id))
    `).all() as (ComicRow & {
        latest_signature: string | null; latest_checked_at: number | null;
        sub_user_id: number; sub_notify_days: string | null; sub_notify_time: string | null;
        notify_checked_at: number | null; notified_signature: string | null;
        user_notify_days: string; user_notify_time: string;
    })[];
    return rows.map(row => ({
        user_id: row.sub_user_id,
        comic: { ...mapComicRow(row), latest_signature: row.latest_signature, latest_checked_at: row.latest_checked_at },
        schedule: subscriptionSchedule(row.sub_notify_days, row.sub_notify_time)
            ?? { days: parseDays(row.user_notify_days), time: parseTime(row.user_notify_time) ?? DEFAULT_NOTIFY_TIME },
        notify_checked_at: row.notify_checked_at,
        notified_signature: row.notified_signature
    }));
}

export function setComicLatestCheck(comicId: number, signature: string | null, checkedAt: number): void {
    db.prepare(`
        UPDATE comics SET latest_signature = COALESCE(?, latest_signature), latest_checked_at = ? WHERE id = ?
    `).run(signature, checkedAt, comicId);
}

// Where this account's new pages of a comic start (see new_after_signature):
// set with the first notification since it last saw a new page, kept
// through later ones, cleared once one is on screen (clearNewPagesIfSeen).
export function markNewPagesAfter(userId: number, comicId: number, signature: string): void {
    db.prepare(`
        UPDATE comic_subscriptions SET new_after_signature = COALESCE(new_after_signature, ?)
        WHERE user_id = ? AND comic_id = ?
    `).run(signature, userId, comicId);
}

export function getNewPagesAfter(userId: number, comicId: number): string | null {
    const row = db.prepare(`
        SELECT new_after_signature FROM comic_subscriptions WHERE user_id = ? AND comic_id = ?
    `).get(userId, comicId) as { new_after_signature: string | null } | undefined;
    return row?.new_after_signature ?? null;
}

// The comics this account has new pages in that it hasn't opened since -
// the home page's "New" badges.
export function getComicIdsWithNewPages(userId: number): Set<number> {
    return new Set((db.prepare(`
        SELECT comic_id FROM comic_subscriptions WHERE user_id = ? AND new_after_signature IS NOT NULL
    `).all(userId) as { comic_id: number }[]).map(r => r.comic_id));
}

export function clearNewPagesAfter(userId: number, comicId: number): void {
    db.prepare(`
        UPDATE comic_subscriptions SET new_after_signature = NULL WHERE user_id = ? AND comic_id = ?
    `).run(userId, comicId);
}

// The reader showed `pageId`: once that's one of the new pages - after the
// page they start after - they're seen and the "New" marker goes. Just
// opening the comic isn't enough: the app reloading its last page at the
// resume point mustn't swallow the news. Where the marker's page isn't
// stored (a homepage signature), the newest stored page counts.
export function clearNewPagesIfSeen(userId: number, comicId: number, pageId: number): void {
    const after = getNewPagesAfter(userId, comicId);
    if (!after) return;
    const page = getPage(pageId);
    if (!page) return;
    const mark = after.startsWith('home:') ? null : getPageByUrl(comicId, after);
    const newest = db.prepare(`SELECT MAX(page_order) AS max FROM pages WHERE comic_id = ?`).get(comicId) as { max: number };
    if (mark ? page.page_order > mark.page_order : page.page_order >= newest.max) clearNewPagesAfter(userId, comicId);
}

// A scheduled check ran for this account and comic; `signature` is the
// "Latest" it now knows about (unchanged when null).
export function setScheduledCheck(userId: number, comicId: number, checkedAt: number, signature: string | null): void {
    db.prepare(`
        UPDATE comic_subscriptions SET notify_checked_at = ?, notified_signature = COALESCE(?, notified_signature)
        WHERE user_id = ? AND comic_id = ?
    `).run(checkedAt, signature, userId, comicId);
}

// Newest stored pages first - the new-page check resolves "Latest" from
// the first of these that isn't the comic's own (moving-target) homepage.
export function getRecentPages(comicId: number, limit: number): Page[] {
    return db.prepare(`
        SELECT * FROM pages WHERE comic_id = ? ORDER BY page_order DESC LIMIT ?
    `).all(comicId, limit) as Page[];
}
