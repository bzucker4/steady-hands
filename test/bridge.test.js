'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {openBridge} = require('../bridge');

async function setup(t) {
    const frames = [];
    const bridge = await openBridge(data => frames.push(data), () => frames.push('lost'));
    t.after(bridge.close);
    const url = new URL(bridge.url);
    const headers = {Origin:url.origin, Authorization:'Bearer ' + url.hash.slice(1), 'Content-Type':'image/jpeg'};
    const post = (extra = {}, body = Buffer.from([255,216,255,217]), path = '/frame') =>
        fetch(url.origin + path, {method:'POST', headers:{...headers,...extra}, body});
    return {url, frames, post, bridge};
}
test('page never supplies the secret and rejects unpaired or cross-origin senders', async t => {
    const {url, frames, post} = await setup(t);
    const page = await fetch(url);
    assert.equal(page.headers.get('cache-control'), 'no-store');
    assert.ok(!(await page.text()).includes(url.hash.slice(1)));
    assert.equal((await post({Authorization:'Bearer wrong'})).status, 403);
    assert.equal((await post({Origin:'https://example.org'})).status, 403);
    assert.equal(frames.length, 0);
});
test('bounds frames and releases listener on browser stop', async t => {
    const {url, frames, post} = await setup(t);
    assert.equal((await post({}, 'invalid')).status, 400);
    assert.equal((await post({}, Buffer.alloc(1048577))).status, 413);
    assert.equal((await post()).status, 204);
    assert.equal(frames.length, 1);
    await post({}, '', '/stop');
    assert.equal(frames[1], 'lost');
    await assert.rejects(fetch(url));
});
