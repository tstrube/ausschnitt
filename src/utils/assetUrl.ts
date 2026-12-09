import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { BOOTSTRAP_CSS_DIR, PUBLIC_DIR } from '../paths';

// Scripts and stylesheets are served at fixed paths, and a cache in front of
// the app - a reverse proxy's asset cache, the browser's - may keep serving
// an old copy for hours after an update, whatever Cache-Control says. Views
// link them through assetUrl (app.locals.asset): the path plus a hash of the
// file's content, so every version of a file has its own URL.
const BOOTSTRAP_PREFIX = '/vendor/bootstrap/';
const urls = new Map<string, { mtimeMs: number; url: string }>();

export function assetUrl(urlPath: string): string {
    const file = urlPath.startsWith(BOOTSTRAP_PREFIX)
        ? path.join(BOOTSTRAP_CSS_DIR, urlPath.slice(BOOTSTRAP_PREFIX.length))
        : path.join(PUBLIC_DIR, urlPath);
    let mtimeMs: number;
    try {
        mtimeMs = fs.statSync(file).mtimeMs;
    } catch {
        return urlPath;
    }
    const known = urls.get(urlPath);
    if (known && known.mtimeMs === mtimeMs) return known.url;
    const hash = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 10);
    const url = `${urlPath}?v=${hash}`;
    urls.set(urlPath, { mtimeMs, url });
    return url;
}
