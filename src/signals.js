// signals.js
// Turns SmartSpectra metric slices into the three things the game cares about:
//   1. Is the signal trustworthy right now?
//   2. Is the player exhaling, and how firmly?
//   3. Is the player's pulse back near their own baseline?
//
// Pure module: no DOM, no SDK, no Electron. Unit tested in test/signals.test.js.

'use strict';

const DEFAULTS = Object.freeze({
    minConfidence: 50,        // SDK confidence is a percentage, 0..100
    pulseFreshMs: 6000,       // a pulse estimate older than this is ignored
    traceFreshMs: 1500,       // breathing trace older than this means "no signal"
    traceWindowMs: 8000,      // window used to normalise the breathing trace
    slopeWindowMs: 400,       // window used to decide rising vs falling
    minTraceRange: 1e-6,      // below this the trace is flat: no breathing read
    steadyDeltaBpm: 6,        // "calm" = pulse within this many BPM of baseline
    minBaselineSamples: 8,    // accepted pulse samples needed to set a baseline
});

function tsMs(ts) {
    if (ts == null) return null;
    if (typeof ts === 'number') return ts / 1000;
    if (typeof ts === 'bigint') return Number(ts) / 1000;
    if (typeof ts.toNumber === 'function') return ts.toNumber() / 1000;
    return Number(ts) / 1000;
}

function median(values) {
    if (values.length === 0) return null;
    const s = [...values].sort((a, b) => a - b);
    const mid = Math.floor(s.length / 2);
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

class SignalTracker {
    constructor(options = {}) {
        this.opt = { ...DEFAULTS, ...options };
        this.reset();
    }

    reset() {
        this.trace = [];            // { t, v } chest breathing trace, sample time in ms
        this.pulse = null;          // { t, v } latest accepted pulse
        this.breathingRate = null;  // latest breathing rate (breaths/min)
        this.talking = false;
        this.talkingAt = null;
        this.validationOk = false;
        this.lastSampleAt = null;   // sample clock (ms) of newest trace point
        // Calibration
        this.baselineSamples = [];
        this.baselinePulse = null;
        // +1 if the trace rises while inhaling, -1 if it falls. Learned in calibration.
        this.inhaleSign = 1;
        this._phaseSlopes = { in: [], out: [] };
        this.rejectedPulse = 0;
    }

    setValidation(ok) {
        this.validationOk = !!ok;
    }

    // Feed one decoded `metrics` event (a windowed slice, not cumulative).
    ingest(metrics) {
        const br = metrics?.breathing;
        for (const m of br?.upperTrace ?? []) {
            const t = tsMs(m.timestamp);
            if (t == null || typeof m.value !== 'number') continue;
            this.trace.push({ t, v: m.value });
            if (this.lastSampleAt == null || t > this.lastSampleAt) this.lastSampleAt = t;
        }
        const rates = br?.rate ?? [];
        if (rates.length) {
            const last = rates[rates.length - 1];
            if (typeof last.value === 'number' && (last.confidence ?? 100) >= this.opt.minConfidence) {
                this.breathingRate = last.value;
            }
        }
        for (const p of metrics?.cardio?.pulseRate ?? []) {
            const t = tsMs(p.timestamp);
            if (t == null || typeof p.value !== 'number') continue;
            const conf = p.confidence ?? 0;
            if (conf < this.opt.minConfidence || p.value < 35 || p.value > 200) {
                this.rejectedPulse++;
                continue;
            }
            if (!this.pulse || t >= this.pulse.t) this.pulse = { t, v: p.value };
            if (this._calibratingPulse) this.baselineSamples.push(p.value);
        }
        const talk = metrics?.face?.talking ?? [];
        if (talk.length) {
            const last = talk[talk.length - 1];
            this.talking = !!last.detected;
            this.talkingAt = tsMs(last.timestamp);
        }
        // Keep only the window we need.
        if (this.lastSampleAt != null) {
            const cutoff = this.lastSampleAt - this.opt.traceWindowMs;
            while (this.trace.length && this.trace[0].t < cutoff) this.trace.shift();
        }
    }

    // ---- calibration -------------------------------------------------------

    beginPulseCalibration() {
        this.baselineSamples = [];
        this.baselinePulse = null;
        this._calibratingPulse = true;
    }

    // Returns true if a baseline was set; false if there were too few good samples.
    finishPulseCalibration() {
        this._calibratingPulse = false;
        if (this.baselineSamples.length < this.opt.minBaselineSamples) return false;
        this.baselinePulse = median(this.baselineSamples);
        return true;
    }

    // During the guided "breathe in / breathe out" step the UI calls this
    // repeatedly with the phase the player is being asked to do.
    recordGuidedPhase(phase) {
        const s = this._slope();
        if (s == null) return;
        this._phaseSlopes[phase === 'in' ? 'in' : 'out'].push(s);
    }

    // Decide which direction of the trace means "inhale". Returns true when the
    // guided data was clear enough to learn from; otherwise keeps the default.
    finishBreathCalibration() {
        const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
        const inS = mean(this._phaseSlopes.in);
        const outS = mean(this._phaseSlopes.out);
        this._phaseSlopes = { in: [], out: [] };
        if (inS === outS || Math.sign(inS) === Math.sign(outS)) return false;
        this.inhaleSign = inS > outS ? 1 : -1;
        return true;
    }

    // ---- live readings -----------------------------------------------------

    // Slope of the trace over the last slopeWindowMs, normalised by the
    // range of the whole window so it is unitless (roughly -1..1 per second).
    _slope() {
        if (this.trace.length < 3) return null;
        const end = this.trace[this.trace.length - 1];
        const startT = end.t - this.opt.slopeWindowMs;
        let first = null;
        for (const p of this.trace) { if (p.t >= startT) { first = p; break; } }
        if (!first || first === end || end.t === first.t) return null;
        let lo = Infinity, hi = -Infinity;
        for (const p of this.trace) { if (p.v < lo) lo = p.v; if (p.v > hi) hi = p.v; }
        const range = hi - lo;
        if (range < this.opt.minTraceRange) return 0;
        return ((end.v - first.v) / range) / ((end.t - first.t) / 1000);
    }

    // now: same clock as sample timestamps (ms). Caller passes the latest
    // sample time plus wall-clock drift, or simply Date.now() when timestamps
    // are epoch-based (they are, per the SDK docs).
    read(now) {
        const o = this.opt;
        const traceFresh = this.lastSampleAt != null && now - this.lastSampleAt <= o.traceFreshMs;
        const signalOk = this.validationOk && traceFresh;
        const slope = this._slope();
        // Exhale = trace moving opposite to the inhale direction.
        const exhaleSlope = slope == null ? 0 : -slope * this.inhaleSign;
        const exhaling = signalOk && exhaleSlope > 0.15;
        const exhaleStrength = exhaling ? Math.min(1, exhaleSlope / 1.2) : 0;

        const pulseFresh = this.pulse != null && now - this.pulse.t <= o.pulseFreshMs;
        const pulse = pulseFresh ? this.pulse.v : null;
        const delta = pulse != null && this.baselinePulse != null ? pulse - this.baselinePulse : null;
        const steady = delta != null && delta <= o.steadyDeltaBpm;

        const talking = signalOk && this.talking && this.talkingAt != null && now - this.talkingAt <= 2000;

        return {
            signalOk,
            exhaling,
            exhaleStrength,
            pulse,
            baselinePulse: this.baselinePulse,
            pulseDelta: delta,
            pulseKnown: delta != null,
            steady,
            talking,
            breathingRate: this.breathingRate,
        };
    }
}

module.exports = { SignalTracker, DEFAULTS, median, tsMs };
