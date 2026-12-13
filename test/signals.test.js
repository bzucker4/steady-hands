'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { SignalTracker, median } = require('../src/signals');

// Build a metrics slice like the SDK's decoded `metrics` event.
// Timestamps are microseconds since epoch.
function slice({ startMs, ms = 1000, hz = 30, trace, pulse, conf = 90, talking } = {}) {
    const upperTrace = [];
    if (trace) {
        for (let i = 0; i < (ms * hz) / 1000; i++) {
            const t = startMs + (i * 1000) / hz;
            upperTrace.push({ timestamp: t * 1000, value: trace(t) });
        }
    }
    const m = { breathing: { upperTrace, rate: [{ value: 9, confidence: conf, timestamp: (startMs + ms) * 1000 }] } };
    if (pulse != null) m.cardio = { pulseRate: [{ value: pulse, confidence: conf, timestamp: (startMs + ms) * 1000 }] };
    if (talking != null) m.face = { talking: [{ detected: talking, timestamp: (startMs + ms) * 1000 }] };
    return m;
}

// 6-second breath: rises for 3 s (inhale), falls for 3 s (exhale).
const breath = (t) => { const p = (t % 6000) / 6000; return p < 0.5 ? p * 2 : 2 - p * 2; };

test('median', () => {
    assert.equal(median([3, 1, 2]), 2);
    assert.equal(median([4, 1, 2, 3]), 2.5);
    assert.equal(median([]), null);
});

test('no validation means no signal', () => {
    const s = new SignalTracker();
    s.ingest(slice({ startMs: 0, ms: 3000, trace: breath }));
    assert.equal(s.read(3000).signalOk, false);
    s.setValidation(true);
    assert.equal(s.read(3000).signalOk, true);
});

test('stale trace means no signal', () => {
    const s = new SignalTracker();
    s.setValidation(true);
    s.ingest(slice({ startMs: 0, ms: 3000, trace: breath }));
    assert.equal(s.read(10000).signalOk, false);
});

test('detects exhale on the falling half with default orientation', () => {
    const s = new SignalTracker();
    s.setValidation(true);
    s.ingest(slice({ startMs: 0, ms: 2000, trace: breath }));     // inhaling
    assert.equal(s.read(2000).exhaling, false);
    s.ingest(slice({ startMs: 2000, ms: 2500, trace: breath }));  // now 1.5 s into exhale
    const r = s.read(4500);
    assert.equal(r.exhaling, true);
    assert.ok(r.exhaleStrength > 0 && r.exhaleStrength <= 1);
});

test('guided calibration learns an inverted trace', () => {
    const inverted = (t) => -breath(t);
    const s = new SignalTracker();
    s.setValidation(true);
    // Guided: inhale during 0..3000, exhale during 3000..6000.
    for (let t = 0; t < 6000; t += 500) {
        s.ingest(slice({ startMs: t, ms: 500, trace: inverted }));
        s.recordGuidedPhase(t + 500 <= 3000 ? 'in' : 'out');
    }
    assert.equal(s.finishBreathCalibration(), true);
    assert.equal(s.inhaleSign, -1);
    s.ingest(slice({ startMs: 6000, ms: 1000, trace: inverted }));     // inhale again
    assert.equal(s.read(7000).exhaling, false);
    s.ingest(slice({ startMs: 7000, ms: 2500, trace: inverted }));     // exhale
    assert.equal(s.read(9500).exhaling, true);
});

test('baseline needs enough confident samples, then steadiness is relative to it', () => {
    const s = new SignalTracker({ minBaselineSamples: 5 });
    s.setValidation(true);
    s.beginPulseCalibration();
    for (let i = 0; i < 3; i++) s.ingest(slice({ startMs: i * 1000, pulse: 70 }));
    assert.equal(s.finishPulseCalibration(), false);

    s.beginPulseCalibration();
    for (let i = 0; i < 6; i++) s.ingest(slice({ startMs: i * 1000, pulse: 68 + (i % 3) }));
    // Low confidence samples are ignored, even when extreme.
    s.ingest(slice({ startMs: 6000, pulse: 150, conf: 10 }));
    assert.equal(s.finishPulseCalibration(), true);
    assert.equal(s.baselinePulse, 69);

    s.ingest(slice({ startMs: 8000, trace: breath, pulse: 73 }));
    let r = s.read(9000);
    assert.equal(r.pulseDelta, 4);
    assert.equal(r.steady, true);

    s.ingest(slice({ startMs: 9000, trace: breath, pulse: 84 }));
    r = s.read(10000);
    assert.equal(r.steady, false);
});

test('stale pulse is unknown, not steady', () => {
    const s = new SignalTracker({ minBaselineSamples: 1 });
    s.setValidation(true);
    s.beginPulseCalibration();
    s.ingest(slice({ startMs: 0, pulse: 70 }));
    s.finishPulseCalibration();
    s.ingest(slice({ startMs: 20000, trace: breath }));
    const r = s.read(21000);
    assert.equal(r.pulseKnown, false);
    assert.equal(r.steady, false);
});

test('talking is read from face metrics and expires', () => {
    const s = new SignalTracker();
    s.setValidation(true);
    s.ingest(slice({ startMs: 0, trace: breath, talking: true }));
    assert.equal(s.read(1000).talking, true);
    s.ingest(slice({ startMs: 1000, ms: 3000, trace: breath }));
    assert.equal(s.read(4000).talking, false);
});
