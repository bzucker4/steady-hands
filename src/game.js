// game.js
// The vault. A pure state machine: step(dtMs, input) -> events.
//
// Rules
//   - The dial only turns while you exhale. Inhaling does nothing; you rest.
//   - Each tumbler has a notch. The dial stops at the notch and you "listen":
//     hold calm (pulse within a few BPM of your own baseline) for holdMs and the
//     tumbler clicks. Losing calm drains the listen bar.
//   - Talking wakes the guard fast. A racing pulse (well above baseline) wakes
//     him slowly. Full alarm = caught, and the current tumbler resets.
//   - If the camera signal is not trustworthy, the game pauses. It never
//     punishes you for bad light or a lost face.
//
// No DOM, no SDK. Unit tested in test/game.test.js.

'use strict';

const RULES = Object.freeze({
    tumblers: 3,
    degPerSecAtFullExhale: 28,
    notchWidthDeg: 6,
    holdMs: 3000,
    holdDrainPerMs: 1.5,       // listen bar drains 1.5x faster than it fills
    alarmTalkPerSec: 45,       // % per second while talking
    alarmRacingPerSec: 6,      // % per second while pulse is far above baseline
    racingDeltaBpm: 15,
    alarmDecayPerSec: 4,
    minNotchGapDeg: 70,
});

// Deterministic notch positions from a seed so runs are reproducible in tests
// and a player can retry the same vault.
function notchesFor(seed, count, gap) {
    let x = (seed >>> 0) || 1;
    const rand = () => { x ^= x << 13; x >>>= 0; x ^= x >> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; };
    const out = [];
    for (let i = 0; i < count; i++) out.push(Math.round(gap + rand() * (300 - gap)));
    return out;
}

class Vault {
    constructor({ seed = 7, rules = {} } = {}) {
        this.rules = { ...RULES, ...rules };
        this.seed = seed;
        this.notches = notchesFor(seed, this.rules.tumblers, this.rules.minNotchGapDeg);
        this.restart();
    }

    restart() {
        this.tumbler = 0;
        this.dial = 0;            // degrees travelled toward the current notch
        this.hold = 0;            // ms of calm accumulated at the notch
        this.alarm = 0;           // 0..100
        this.elapsedMs = 0;
        this.state = 'playing';   // playing | paused | won
        this.caughtCount = 0;
        this.lastReason = null;
    }

    get target() { return this.notches[this.tumbler]; }
    get atNotch() { return this.state !== 'won' && this.dial >= this.target - this.rules.notchWidthDeg / 2; }

    // input: { signalOk, exhaling, exhaleStrength, steady, pulseDelta, talking }
    step(dtMs, input) {
        const events = [];
        if (this.state === 'won') return events;
        const r = this.rules;

        if (!input.signalOk) {
            if (this.state !== 'paused') events.push({ type: 'paused' });
            this.state = 'paused';
            return events;
        }
        if (this.state === 'paused') { this.state = 'playing'; events.push({ type: 'resumed' }); }

        this.elapsedMs += dtMs;
        const dt = dtMs / 1000;

        // Guard
        const racing = input.pulseDelta != null && input.pulseDelta >= r.racingDeltaBpm;
        if (input.talking) this.alarm += r.alarmTalkPerSec * dt;
        else if (racing) this.alarm += r.alarmRacingPerSec * dt;
        else this.alarm -= r.alarmDecayPerSec * dt;
        this.alarm = Math.max(0, Math.min(100, this.alarm));
        if (this.alarm >= 100) {
            this.caughtCount++;
            this.lastReason = input.talking ? 'talking' : 'racing';
            this.dial = 0;
            this.hold = 0;
            this.alarm = 40;
            events.push({ type: 'caught', reason: this.lastReason });
            return events;
        }

        if (!this.atNotch) {
            if (input.exhaling) {
                this.dial = Math.min(this.target, this.dial + r.degPerSecAtFullExhale * input.exhaleStrength * dt);
                if (this.atNotch) events.push({ type: 'notch', tumbler: this.tumbler });
            }
            return events;
        }

        // Listening at the notch.
        if (input.steady) this.hold += dtMs;
        else this.hold = Math.max(0, this.hold - dtMs * r.holdDrainPerMs);

        if (this.hold >= r.holdMs) {
            events.push({ type: 'click', tumbler: this.tumbler });
            this.tumbler++;
            this.dial = 0;
            this.hold = 0;
            if (this.tumbler >= r.tumblers) {
                this.state = 'won';
                events.push({ type: 'won', elapsedMs: this.elapsedMs, caught: this.caughtCount });
            }
        }
        return events;
    }
}

module.exports = { Vault, RULES, notchesFor };
