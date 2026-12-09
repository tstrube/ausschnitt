import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assetUrl } from './assetUrl';

test('adds a content hash to a public file\'s URL', () => {
    const url = assetUrl('/js/pwa.js');
    assert.match(url, /^\/js\/pwa\.js\?v=[0-9a-f]{10}$/);
    assert.equal(assetUrl('/js/pwa.js'), url);
});

test('hashes the bootstrap stylesheet from its package', () => {
    assert.match(assetUrl('/vendor/bootstrap/bootstrap.min.css'), /^\/vendor\/bootstrap\/bootstrap\.min\.css\?v=[0-9a-f]{10}$/);
});

test('leaves a path without a file unchanged', () => {
    assert.equal(assetUrl('/js/does-not-exist.js'), '/js/does-not-exist.js');
});
