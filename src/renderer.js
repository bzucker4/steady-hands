// renderer.js: UI, SmartSpectra wiring, calibration and the game loop.
// Bundled by esbuild into dist/renderer.bundle.js.

'use strict';

const {
    SmartSpectraSDK, ProcessingStatus, ValidationCode, SmartSpectraErrorCode,
    breathingMetrics, cardioMetrics, MetricType,
} = require('@smartspectra/node-sdk/renderer');
const { decodeMetrics } = require('@smartspectra/node-sdk/messages');
const { SignalTracker } = require('./signals');
const { Vault } = require('./game');

const $ = (id) => document.getElementById(id);
const screens = { consent: $('screen-consent'), calibrate: $('screen-calibrate'), game: $('screen-game') };
function show(name) { for (const [k, el] of Object.entries(screens)) el.hidden = k !== name; }

// ---------------------------------------------------------------- state ---
let sdk = null;
let chromeCamera = null;
$('pair-url').onclick = () => $('pair-url').select();
let apiKey = null;          // memory only
let mode = null;            // 'camera' | 'keyboard'
const tracker = new SignalTracker();
let vault = new Vault({ seed: Math.floor(Math.random() * 1e9) });
let lastHint = 'Starting camera…';
let running = false;

const HINTS = {
    [ValidationCode.kOk]: 'Good read',
    [ValidationCode.kNoFaceFound]: 'Can\'t see your face',
    [ValidationCode.kMultipleFacesFound]: 'More than one face in view',
    [ValidationCode.kFaceNotCentered]: 'Center your face',
    [ValidationCode.kFaceSizeOutOfRange]: 'Move a little closer or farther',
    [ValidationCode.kTooDark]: 'Too dark: add some light in front of you',
    [ValidationCode.kTooBright]: 'Too bright: avoid a window behind or in front',
    [ValidationCode.kChestNotVisible]: 'Lean back so your shoulders and chest are in view',
    [ValidationCode.kCameraTuning]: 'Camera is adjusting…',
    [ValidationCode.kFrameRateTooLow]: 'Camera frame rate is too low',
    [ValidationCode.kExcessiveMotion]: 'Hold still',
    [ValidationCode.kFaceTooClose]: 'Move back a little',
    [ValidationCode.kFaceTooFar]: 'Move closer',
    [ValidationCode.kFaceTooHigh]: 'Lower your face in the frame',
    [ValidationCode.kFaceTooLow]: 'Raise your face in the frame',
    [ValidationCode.kFaceNotForward]: 'Face the camera',
};

// ----------------------------------------------------------- utilities ---
function banner(msg) { const b = $('error-banner'); b.textContent = msg || ''; b.hidden = !msg; }
let toastTimer = null;
function toast(msg, ms = 1800) {
    const t = $('toast'); t.textContent = msg; t.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}
let audio = null;
function tone(freq, ms, type = 'square', gain = 0.05) {
    try {
        audio = audio || new AudioContext();
        const o = audio.createOscillator(), g = audio.createGain();
        o.type = type; o.frequency.value = freq; g.gain.value = gain;
        o.connect(g).connect(audio.destination);
        o.start(); o.stop(audio.currentTime + ms / 1000);
    } catch { /* sound is optional */ }
}
function setCamera(on) {
    const ind = $('cam-indicator');
    ind.textContent = on ? 'Camera on' : 'Camera off';
    ind.className = 'cam ' + (on ? 'cam-on' : 'cam-off');
    $('btn-camera-off').hidden = !on;
}

// ------------------------------------------------------------- consent ---
$('agree').addEventListener('change', updateStartEnabled);
$('api-key').addEventListener('input', updateStartEnabled);
function updateStartEnabled() {
    const keyOk = !!apiKey || $('api-key').value.trim().length > 0;
    $('btn-start-camera').disabled = !($('agree').checked && keyOk);
}
window.steadyHands.getApiKey().then((k) => {
    apiKey = k;
    $('key-row').hidden = !!k;
    updateStartEnabled();
});

$('btn-start-camera').addEventListener('click', async () => {
    if (!apiKey) apiKey = $('api-key').value.trim();
    $('api-key').value = '';
    mode = 'camera';
    await startCamera();
});
$('btn-keyboard').addEventListener('click', () => { mode = 'keyboard'; startGame(); });
$('btn-camera-off').addEventListener('click', () => stopEverything('Camera stopped.'));
$('btn-calib-cancel').addEventListener('click', () => stopEverything());
$('btn-calib-retry').addEventListener('click', () => runCalibration());
$('btn-restart').addEventListener('click', () => startGame());

// ----------------------------------------------------------------- SDK ---
async function startCamera() {
    banner('');
    tracker.reset();
    show('calibrate');
    sdk = new SmartSpectraSDK({
        apiKey,
        requestedMetrics: [...breathingMetrics, ...cardioMetrics, MetricType.TALKING],
        enableTelemetry: false,
        enableAccumulatedOutput: false,
    });
    sdk.on('streamAvailable', (stream) => { $('preview').srcObject = stream; $('preview-mini').srcObject = stream; });
    sdk.on('processingStatus', (s) => {
        setCamera(!!chromeCamera || s === ProcessingStatus.kRunning || s === ProcessingStatus.kStarting);
        if (s === ProcessingStatus.kError) tracker.setValidation(false);
    });
    sdk.on('validationStatus', (code) => {
        tracker.setValidation(code === ValidationCode.kOk);
        lastHint = HINTS[code] || `Signal check ${code}`;
        const h = $('hint');
        h.textContent = lastHint;
        h.className = 'hint ' + (code === ValidationCode.kOk ? 'hint-ok' : code === ValidationCode.kCameraTuning ? 'hint-warn' : 'hint-err');
    });
    sdk.on('metrics', (buf) => {
        try { tracker.ingest(decodeMetrics(buf)); } catch (e) { console.warn('decode failed', e); }
    });
    sdk.on('error', (code, message) => {
        const friendly = {
            [SmartSpectraErrorCode.kAuthenticationFailed]: 'Presage rejected the API key. Check SMARTSPECTRA_API_KEY.',
            [SmartSpectraErrorCode.kCreditExhausted]: 'Your Presage account is out of scan credits for this period.',
            [SmartSpectraErrorCode.kNetworkError]: 'Could not reach Presage to verify the key. Check your connection.',
            [SmartSpectraErrorCode.kInputUnavailable]: 'Could not open the camera. Is another app using it?',
        }[code];
        banner(friendly || `SmartSpectra error ${code}: ${message}`);
    });
    const current = sdk;
    try {
        if ($('chrome').checked) {
            $('hint').textContent = 'Waiting for Chrome…';
            $('calib-title').textContent = 'Connect your Chromebook camera';
            $('calib-text').textContent = '';
            $('calib-detail').textContent = '';
            $('btn-calib-retry').hidden = true;
            chromeCamera = require('./chrome').connect(window.steadyHands, url => {
                $('pair-url').value = url;
                $('pair-panel').hidden = false;
            }, () => {
                if (sdk === current) stopEverything('Chrome disconnected. Start again to reconnect.');
            });
            const stream = await chromeCamera.ready;
            if (sdk !== current) return;
            $('pair-panel').hidden = true;
            $('pair-url').value = '';
            $('preview').srcObject = $('preview-mini').srcObject = stream;
            setCamera(true);
            sdk.useMediaStream(stream);
        }
        await current.start();
        if (sdk !== current) return;
        runCalibration();
    } catch (e) {
        if (sdk !== current) return;
        banner(`Could not start the camera: ${e.message || e}`);
        await stopEverything();
    }
}

async function stopEverything(note) {
    running = false;
    calibToken++;
    chromeCamera?.close();
    chromeCamera = null;
    $('pair-panel').hidden = true;
    $('pair-url').value = '';
    const s = sdk; sdk = null;
    if (s) {
        try { await s.stop(); } catch { /* already stopped */ }
        try { s.destroy(); } catch { /* ignore */ }
    }
    $('preview').srcObject = null; $('preview-mini').srcObject = null;
    setCamera(false);
    tracker.reset();
    show('consent');
    if (note) toast(note);
}

// --------------------------------------------------------- calibration ---
// Three steps. The clock for each step only advances while the signal is good,
// so bad light extends calibration instead of producing a bad baseline.
let calibToken = 0;
function runCalibration() {
    const token = ++calibToken;
    const title = $('calib-title'), text = $('calib-text'), bar = $('calib-bar'), detail = $('calib-detail');
    $('btn-calib-retry').hidden = true;
    tracker.reset();

    const BREATH = [['in', 4000], ['out', 6000], ['in', 4000], ['out', 6000]];
    const READY_MS = 3000, STILL_MS = 20000, MAX_STILL_MS = 45000;
    let step = 'ready', goodMs = 0, phaseIdx = 0, phaseMs = 0, stillMs = 0, last = performance.now(), sampleAcc = 0;
    let cue = document.querySelector('.breath-cue');
    if (!cue) { cue = document.createElement('div'); cue.className = 'breath-cue'; text.after(cue); }
    cue.textContent = '';

    function frame(now) {
        if (token !== calibToken) return;
        const dt = Math.min(100, now - last); last = now;
        const r = tracker.read(Date.now());
        if (step === 'ready') {
            title.textContent = 'Getting a clean read';
            text.textContent = 'Sit about an arm\'s length back, face the camera, shoulders in view.';
            goodMs = r.signalOk ? goodMs + dt : 0;
            bar.style.width = `${(goodMs / READY_MS) * 100}%`;
            detail.textContent = r.signalOk ? 'Hold that.' : lastHint;
            if (goodMs >= READY_MS) { step = 'breath'; tracker.beginPulseCalibration(); }
        } else if (step === 'breath') {
            title.textContent = 'Follow the cue';
            text.textContent = 'This teaches the game what your breathing looks like on camera.';
            const [phase, len] = BREATH[phaseIdx];
            cue.textContent = phase === 'in' ? 'Breathe in…' : 'Breathe out…';
            if (r.signalOk) {
                phaseMs += dt; sampleAcc += dt;
                // Skip the first 800 ms of each phase: people take a moment to switch.
                if (phaseMs > 800 && sampleAcc >= 200) { tracker.recordGuidedPhase(phase); sampleAcc = 0; }
            }
            detail.textContent = r.signalOk ? '' : `Paused: ${lastHint}`;
            const total = BREATH.reduce((a, [, l]) => a + l, 0);
            const done = BREATH.slice(0, phaseIdx).reduce((a, [, l]) => a + l, 0) + phaseMs;
            bar.style.width = `${(done / total) * 100}%`;
            if (phaseMs >= len) {
                phaseIdx++; phaseMs = 0;
                if (phaseIdx >= BREATH.length) {
                    const learned = tracker.finishBreathCalibration();
                    console.log('[steady-hands] breath orientation learned:', learned, 'inhaleSign', tracker.inhaleSign);
                    cue.textContent = '';
                    step = 'still';
                }
            }
        } else if (step === 'still') {
            title.textContent = 'Finding your resting level';
            text.textContent = 'Breathe normally and stay still. The game compares you only to you.';
            if (r.signalOk) stillMs += dt;
            bar.style.width = `${Math.min(1, stillMs / STILL_MS) * 100}%`;
            detail.textContent = r.signalOk
                ? `Good pulse readings so far: ${tracker.baselineSamples.length}`
                : `Paused: ${lastHint}`;
            if (stillMs >= STILL_MS) {
                const enough = tracker.baselineSamples.length >= tracker.opt.minBaselineSamples;
                if (enough || stillMs >= MAX_STILL_MS) {
                    if (tracker.finishPulseCalibration()) {
                        startGame();
                        return;
                    }
                    title.textContent = 'Not enough clean readings';
                    text.textContent = 'Try softer, even light on your face, sit still, and keep one face in view.';
                    detail.textContent = `Only ${tracker.baselineSamples.length} confident pulse readings.`;
                    $('btn-calib-retry').hidden = false;
                    return;
                }
            }
        }
        requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
}

// ---------------------------------------------------------------- game ---
const keys = { space: false, r: false, t: false };
window.addEventListener('keydown', (e) => {
    if (mode !== 'keyboard') return;
    if (e.code === 'Space') { keys.space = true; e.preventDefault(); }
    if (e.code === 'KeyR') keys.r = true;
    if (e.code === 'KeyT') keys.t = true;
});
window.addEventListener('keyup', (e) => {
    if (e.code === 'Space') keys.space = false;
    if (e.code === 'KeyR') keys.r = false;
    if (e.code === 'KeyT') keys.t = false;
});

function readInput() {
    if (mode === 'keyboard') {
        return { signalOk: true, exhaling: keys.space, exhaleStrength: keys.space ? 0.8 : 0,
            steady: !keys.r, pulseDelta: keys.r ? 20 : 0, pulseKnown: true, talking: keys.t };
    }
    return tracker.read(Date.now());
}

function renderTumblers() {
    const el = $('hud-tumblers'); el.innerHTML = '';
    for (let i = 0; i < vault.rules.tumblers; i++) {
        const p = document.createElement('div');
        p.className = 'pip' + (i < vault.tumbler ? ' done' : i === vault.tumbler ? ' active' : '');
        el.appendChild(p);
    }
}

let loopToken = 0;
function startGame() {
    show('game');
    vault = new Vault({ seed: Math.floor(Math.random() * 1e9) });
    renderTumblers();
    $('hud-mode').textContent = mode === 'keyboard' ? 'Keyboard mode: no camera, no sensing.' : '';
    $('hud-help').textContent = mode === 'keyboard'
        ? 'Hold Space = breathe out. Hold R = racing pulse. Hold T = talking.'
        : 'Breathe out slowly to turn the dial. At the notch, settle and wait for the click. Don\'t talk.';
    document.querySelector('.mini-preview').hidden = mode === 'keyboard';
    running = true;
    const token = ++loopToken;
    let last = performance.now();
    function loop(now) {
        if (!running || token !== loopToken) return;
        const dt = Math.min(100, now - last); last = now;
        const input = readInput();
        for (const ev of vault.step(dt, input)) onEvent(ev);
        updateHud(input);
        draw(input);
        if (vault.state !== 'won') requestAnimationFrame(loop);
    }
    requestAnimationFrame(loop);
}

function onEvent(ev) {
    if (ev.type === 'notch') { tone(220, 80, 'sine', 0.06); }
    if (ev.type === 'click') { tone(1200, 40); setTimeout(() => tone(900, 50), 60); renderTumblers(); toast(`Tumbler ${ev.tumbler + 1} clicked`); }
    if (ev.type === 'caught') {
        tone(140, 400, 'sawtooth', 0.04);
        toast(ev.reason === 'talking' ? 'The guard heard you talking. Tumbler reset.' : 'Your pulse gave you away. Tumbler reset.', 2600);
    }
    if (ev.type === 'won') {
        renderTumblers();
        const secs = Math.round(ev.elapsedMs / 1000);
        toast(`Vault open in ${secs}s${ev.caught ? `, caught ${ev.caught}x` : ''}.`, 6000);
    }
}

function updateHud(input) {
    $('hud-breath').textContent = !input.signalOk ? 'paused' : input.exhaling ? 'breathing out' : 'resting / in';
    if (mode === 'keyboard') {
        $('hud-calm').textContent = input.steady ? 'calm' : 'racing';
        $('hud-calm-detail').textContent = '';
    } else if (!input.pulseKnown) {
        $('hud-calm').textContent = 'reading…';
        $('hud-calm-detail').textContent = 'Waiting for a confident pulse estimate.';
    } else {
        const d = Math.round(input.pulseDelta);
        $('hud-calm').textContent = input.steady ? 'calm' : d >= vault.rules.racingDeltaBpm ? 'racing' : 'settling';
        $('hud-calm-detail').textContent = d <= 0 ? 'At or below your resting level' : `${d} above your resting level`;
    }
    $('hud-alarm').style.width = `${vault.alarm}%`;
}

// ---------------------------------------------------------------- draw ---
const cv = $('vault'), ctx = cv.getContext('2d');
let glow = 0;
function draw(input) {
    const W = cv.width, H = cv.height, cx = W / 2, cy = H / 2 + 10, R = 230;
    ctx.clearRect(0, 0, W, H);
    glow += ((input.exhaling ? input.exhaleStrength : 0) - glow) * 0.12;

    // Alarm vignette
    if (vault.alarm > 0) {
        const g = ctx.createRadialGradient(cx, cy, R * 0.6, cx, cy, W * 0.75);
        g.addColorStop(0, 'rgba(239,107,107,0)');
        g.addColorStop(1, `rgba(239,107,107,${(vault.alarm / 100) * 0.45})`);
        ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    }
    // Door
    ctx.beginPath(); ctx.arc(cx, cy, R + 30, 0, Math.PI * 2);
    ctx.fillStyle = '#211b2c'; ctx.fill();
    ctx.lineWidth = 6; ctx.strokeStyle = '#3a3048'; ctx.stroke();
    // Breath ring
    ctx.beginPath(); ctx.arc(cx, cy, R + 14, 0, Math.PI * 2);
    ctx.lineWidth = 6 + glow * 10;
    ctx.strokeStyle = `rgba(216,182,106,${0.15 + glow * 0.7})`; ctx.stroke();

    // Dial face rotates by the dial value; notch mark sits at (target) on the dial.
    const rot = (-vault.dial * Math.PI) / 180;
    ctx.save(); ctx.translate(cx, cy); ctx.rotate(rot);
    ctx.beginPath(); ctx.arc(0, 0, R, 0, Math.PI * 2); ctx.fillStyle = '#2b2337'; ctx.fill();
    for (let i = 0; i < 72; i++) {
        const a = (i / 72) * Math.PI * 2, long = i % 6 === 0;
        ctx.beginPath();
        ctx.moveTo(Math.sin(a) * (R - (long ? 26 : 14)), -Math.cos(a) * (R - (long ? 26 : 14)));
        ctx.lineTo(Math.sin(a) * (R - 4), -Math.cos(a) * (R - 4));
        ctx.lineWidth = long ? 3 : 1.5; ctx.strokeStyle = long ? '#d8b66a' : '#6d6080'; ctx.stroke();
    }
    if (vault.state !== 'won') {
        const na = (vault.target * Math.PI) / 180;
        ctx.beginPath(); ctx.arc(Math.sin(na) * (R - 44), -Math.cos(na) * (R - 44), 9, 0, Math.PI * 2);
        ctx.fillStyle = vault.atNotch ? '#6fd3a0' : '#d8b66a'; ctx.fill();
    }
    ctx.restore();

    // Fixed pointer at 12 o'clock
    ctx.beginPath(); ctx.moveTo(cx, cy - R - 26); ctx.lineTo(cx - 12, cy - R - 48); ctx.lineTo(cx + 12, cy - R - 48); ctx.closePath();
    ctx.fillStyle = '#e9e4f0'; ctx.fill();

    // Hub + listen ring
    ctx.beginPath(); ctx.arc(cx, cy, 70, 0, Math.PI * 2); ctx.fillStyle = '#17131f'; ctx.fill();
    if (vault.atNotch && vault.state !== 'won') {
        ctx.beginPath(); ctx.arc(cx, cy, 58, -Math.PI / 2, -Math.PI / 2 + (vault.hold / vault.rules.holdMs) * Math.PI * 2);
        ctx.lineWidth = 10; ctx.strokeStyle = '#6fd3a0'; ctx.stroke();
    }
    ctx.fillStyle = '#e9e4f0'; ctx.font = '600 16px Segoe UI, system-ui'; ctx.textAlign = 'center';
    const label = vault.state === 'won' ? ''
        : !input.signalOk ? 'PAUSED'
        : vault.atNotch ? (input.steady ? 'LISTEN…' : 'SETTLE')
        : input.exhaling ? 'TURNING' : 'BREATHE OUT';
    ctx.fillText(label, cx, cy + 6);

    // Paused overlay
    if (!input.signalOk && vault.state !== 'won') {
        ctx.fillStyle = 'rgba(13,11,18,.72)'; ctx.fillRect(0, H - 64, W, 64);
        ctx.fillStyle = '#f0b45a'; ctx.font = '15px Segoe UI, system-ui';
        ctx.fillText(`Paused, no penalty: ${lastHint}`, cx, H - 26);
    }
    if (vault.state === 'won') {
        ctx.fillStyle = 'rgba(13,11,18,.6)'; ctx.fillRect(0, 0, W, H);
        ctx.fillStyle = '#d8b66a'; ctx.font = '700 40px Segoe UI, system-ui';
        ctx.fillText('THE VAULT IS OPEN', cx, cy - 10);
        ctx.fillStyle = '#e9e4f0'; ctx.font = '16px Segoe UI, system-ui';
        ctx.fillText(mode === 'camera' ? 'Restart vault to play again, or Stop camera to finish.' : 'Press Restart vault to play again.', cx, cy + 26);
    }
}

show('consent');
setCamera(false);
