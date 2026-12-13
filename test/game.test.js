'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Vault, notchesFor } = require('../src/game');

const calmExhale = { signalOk: true, exhaling: true, exhaleStrength: 1, steady: true, pulseDelta: 0, talking: false };
const calmRest   = { ...calmExhale, exhaling: false, exhaleStrength: 0 };

function run(v, input, ms, dt = 50) {
    const events = [];
    for (let t = 0; t < ms; t += dt) events.push(...v.step(dt, input));
    return events;
}

test('notches are deterministic and spaced from zero', () => {
    assert.deepEqual(notchesFor(7, 3, 70), notchesFor(7, 3, 70));
    for (const n of notchesFor(123, 5, 70)) assert.ok(n >= 70 && n <= 300);
});

test('dial does not move while inhaling or resting', () => {
    const v = new Vault();
    run(v, calmRest, 5000);
    assert.equal(v.dial, 0);
});

test('dial turns only on exhale and stops at the notch', () => {
    const v = new Vault();
    const ev = run(v, calmExhale, 20000);
    assert.equal(v.dial <= v.notches[0], true);
    assert.ok(ev.some((e) => e.type === 'notch' && e.tumbler === 0));
});

test('calm hold at the notch clicks the tumbler; agitation drains it', () => {
    const v = new Vault({ rules: { tumblers: 1 } });
    run(v, calmExhale, 20000);           // reach notch and hold calm
    assert.equal(v.state, 'won');

    const w = new Vault({ rules: { tumblers: 1 } });
    run(w, { ...calmExhale, steady: false }, 20000);
    assert.equal(w.state, 'playing');
    assert.equal(w.hold, 0);
});

test('bad signal pauses without penalty', () => {
    const v = new Vault();
    run(v, calmExhale, 2000);
    const dial = v.dial, alarm = v.alarm;
    const ev = run(v, { ...calmExhale, signalOk: false, talking: true }, 5000);
    assert.equal(v.state, 'paused');
    assert.equal(v.dial, dial);
    assert.equal(v.alarm, alarm);
    assert.equal(ev.filter((e) => e.type === 'paused').length, 1);
    run(v, calmExhale, 100);
    assert.equal(v.state, 'playing');
});

test('talking gets you caught and resets the tumbler', () => {
    const v = new Vault();
    run(v, calmExhale, 2000);
    assert.ok(v.dial > 0);
    const ev = run(v, { ...calmRest, talking: true }, 3000);
    const caught = ev.find((e) => e.type === 'caught');
    assert.ok(caught);
    assert.equal(caught.reason, 'talking');
    assert.equal(v.caughtCount >= 1, true);
});

test('a racing pulse raises the alarm slowly; calm lets it decay', () => {
    const v = new Vault();
    run(v, { ...calmRest, pulseDelta: 20, steady: false }, 5000);
    const raised = v.alarm;
    assert.ok(raised > 20 && raised < 100);
    run(v, calmRest, 5000);
    assert.ok(v.alarm < raised);
});

test('full vault opens with three clicks', () => {
    const v = new Vault();
    const ev = run(v, calmExhale, 120000);
    assert.equal(ev.filter((e) => e.type === 'click').length, 3);
    assert.equal(v.state, 'won');
});
