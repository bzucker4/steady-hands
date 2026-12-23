# Steady Hands

A vault-cracking game you play with your breath and your calm.

The dial only turns while you **breathe out**. When it reaches a notch, the tumbler only clicks once your **pulse settles back near your own resting level**. **Talking** wakes the guard. Three tumblers and the vault is open.

Built for the [Presage SmartSpectra SDK Challenge: Round Two](https://dev.to/devteam/join-the-presage-smartspectra-sdk-challenge-round-two-3000-in-prizes-across-10-winners-196j) on DEV. Category: Best Game or Interactive Experience.

## How it uses SmartSpectra

The app runs the official `@smartspectra/node-sdk` in Electron (main process + preload bridge + renderer), requesting:

| Signal | Metric | What it does in the game |
| --- | --- | --- |
| Chest breathing trace | `CHEST_BREATHING` (`breathing.upperTrace`) | The slope of the trace decides "breathing out" and how fast the dial turns |
| Pulse rate | `PULSE_RATE` (`cardio.pulseRate`) | Compared to *your own* baseline: within 6 BPM = calm, the tumbler can click. 15+ BPM above = the guard slowly wakes |
| Talking | `TALKING` (`face.talking`) | Wakes the guard fast |
| Validation status | `validationStatus` event | Anything other than `kOk` pauses the game with the SDK's hint. No penalty for bad light |

Code to look at:

- [`src/renderer.js`](src/renderer.js): SDK setup, `metrics` decoding, calibration, the game loop
- [`src/signals.js`](src/signals.js): turns metric slices into `exhaling`, `steady`, `talking`, `signalOk`
- [`src/game.js`](src/game.js): the vault rules as a pure state machine
- [`main.js`](main.js): `bindSmartSpectraIpc`, camera-only permission, API key from the environment

### Honest signals

- **Calibration only counts good frames.** Each calibration step's clock advances only while the SDK reports `kOk`, so bad light makes calibration longer instead of producing a bad baseline.
- **Your baseline, not a population number.** A 20 second still period sets your resting pulse from the median of confident samples (SDK confidence ≥ 50%). Too few confident samples = no baseline and a retry with tips.
- **Breath direction is learned.** A guided "breathe in / breathe out" step learns which way your chest trace moves when you inhale, so the dial follows your exhale on any camera setup.
- **Low-confidence and stale readings are dropped.** A pulse estimate older than 6 s is treated as unknown (not calm).
- **Bad signal pauses, never punishes.** Lost face, too dark, too much motion: the game freezes and shows the SDK's hint.

## Setup (Windows, macOS Apple Silicon, Linux x64)

Requirements: Node.js 20+ (24 LTS recommended), a webcam, and a free Presage API key from [physiology.presagetech.com](https://physiology.presagetech.com).

```bash
git clone https://github.com/bzucker4/steady-hands.git
cd steady-hands
npm install            # downloads the SDK native runtime for every platform (a few hundred MB)
```

Set your key in the shell you start the app from (it is never written to disk by the app):

```powershell
# Windows PowerShell
$env:SMARTSPECTRA_API_KEY = "your-key-here"
npm start
```

```bash
# macOS / Linux
SMARTSPECTRA_API_KEY=your-key-here npm start
```

No environment variable? The consent screen will ask you to paste a key, which is held in memory for that session only.

### How to play

1. Read the consent screen, tick the box, press **Start camera**.
2. Calibration (about 45 seconds): get a clean read, follow two "breathe in / breathe out" cues, then sit still.
3. Breathe out slowly to turn the dial. Breathing in does nothing, so rest.
4. At the notch, the centre says **LISTEN**. Stay calm until the green ring fills and the tumbler clicks.
5. Don't talk. Open all three tumblers.

**No camera, or just want to try it?** Press **Play with keyboard instead**. Hold Space = breathe out, hold R = racing pulse, hold T = talking. This mode is labelled on screen and uses no sensing.

### Tests

```bash
npm test
```

The game rules and the signal processing are pure modules tested with Node's built-in test runner using synthetic SmartSpectra metric slices (16 tests).

## Consent and data handling

- **Camera use is opt-in.** The camera starts only after you tick the consent box and press **Start camera**. A "Camera on" indicator and a **Stop camera** button stay visible while it runs.
- **Camera only, no microphone.** The Electron permission handler grants a video-only request to the app's own local page and denies everything else.
- **Local video processing.** The Presage SmartSpectra SDK processes camera frames on the device; Chromebook mode also transfers frames between Chrome and the game over localhost. According to Presage, raw video and facial imagery are not transmitted to its services. The SDK contacts Presage for authentication, model delivery and usage metering (scan credits).
- **Automatic Insights.** The SDK is configured for breathing and cardio metrics. During camera sessions, it automatically sends derived pulse, breathing and heart-rate variability measurements with request/session metadata to Presage for AI Insights; Presage uses Anthropic to process those readings. The game does not request or display AI Insights. Optional SDK telemetry is disabled (`enableTelemetry: false`), but this does not turn off automatic Insights, and Presage says Insights cannot currently be disabled. See the [SDK Insights documentation](https://presagetech.com/docs/smartspectra-sdk/llm-insights).
- **Game storage.** The game does not save recordings, readings, baselines or scores. Its session state is held in memory. This is separate from the SDK provider's off-device processing and retention.
- **Provider retention and deletion.** Presage's [SDK Privacy Policy](https://presagetech.com/legal/privacy-policy#b) describes retention of Insights requests and responses while the developer account is active and removal within 60 days of account closure, subject to the policy's exceptions. See that policy for data rights and contact information. If you do not want this processing, do not start camera mode; use keyboard mode instead (no sensing).
- **API key.** Read from `SMARTSPECTRA_API_KEY` by the main process and handed only to the app's own page, or pasted and held in memory for the session.
- **Not medical.** Pulse and breathing values are estimates used as game input. The game makes no health claims and does not diagnose anything.

### Recording a demo

For a public recording, show the dial, tumbler and game feedback without capturing the camera preview, numerical pulse delta, pairing link or API key. Turn off recorder camera and microphone overlays, crop or mask those regions, and review the exported video before sharing. A recording is separate from what the game itself retains. Do not claim live signal verification until a real, consented camera session has been tested.

## License

MIT for this project's code. The SmartSpectra SDK is licensed separately by Presage Technologies.

### Experimental Chromebook camera bridge

Desktop capture remains the default. To try ChromeOS with the Linux app installed as above:

1. Enter the Presage key **only in the game** or through its environment. Confirm your account has free scans available before starting. Normal SDK usage applies.
2. Select **Chromebook**, review consent, tick the agreement and press **Start camera**. Click the private link field to select it, copy it and paste into Chrome on the same Chromebook within two minutes. Keep the link out of recordings.
3. Press **Share camera with Steady Hands** and allow video. Keep Chrome visible beside the game. Check the preview, complete calibration, and confirm exhaling moves the dial. Watch for persistent Paused with Good read. JPEG compression and low frame rates may affect measurements.
4. Press **Stop camera** in either window. Verify the camera light goes out. Close the Chrome tab if necessary. For a fresh link, restart pairing. Uncheck Chromebook for desktop capture.

Chrome sends video-only JPEG frames through a temporary loopback HTTP listener to Electron. No relay, file storage or microphone. The pairing token is a short-lived secret. Chrome may retain browser history or camera permission. On lost frames the app disconnects after five seconds. Chrome must be able to reach Linux via localhost. If pairing fails, check that Linux is awake and use a fresh link. Do not expose the port to your network. ChromeOS forwarding and real sensor quality still require device testing.
