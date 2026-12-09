import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assetUrl } from './assetUrl';

// The Docker build runs the tests without public/; bootstrap's stylesheet
// comes from node_modules, which is there.
test('adds a content hash to a served file\'s URL', () => {
    const url = assetUrl('/vendor/bootstrap/bootstrap.min.css');
    assert.match(url, /^\/vendor\/bootstrap\/bootstrap\.min\.css\?v=[0-9a-f]{10}$/);
    assert.equal(assetUrl('/vendor/bootstrap/bootstrap.min.css'), url);
});

test('leaves a path without a file unchanged', () => {
    assert.equal(assetUrl('/js/does-not-exist.js'), '/js/does-not-exist.js');
});
