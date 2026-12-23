'use strict';
const token = location.hash.slice(1);
history.replaceState(null, '', '/');
const video = document.querySelector('video');
const statusLine = document.querySelector('#status');
const start = document.querySelector('#start');
const canvas = document.createElement('canvas');
const ctx = canvas.getContext('2d', {alpha:false});
let stream, stopped = false, busy = false, last = 0;
function send(path, body) {
    return fetch(path, {method:'POST', headers:{Authorization:'Bearer ' + token},
        body, keepalive: !body, signal: AbortSignal.timeout(4000)});
}
function stop(message = 'Camera off. Start a new session in the game to reconnect.') {
    if (stopped) return;
    stopped = true;
    start.disabled = true;
    stream?.getTracks().forEach(t => t.stop());
    video.srcObject = null;
    statusLine.textContent = message;
    send('/stop').catch(() => {});
}
document.querySelector('#stop').onclick = () => stop();
addEventListener('pagehide', () => stop());
async function capture() {
    if (stopped) return;
    video.requestVideoFrameCallback(capture);
    if (busy) return;
    busy = true;
    try {
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.93));
        if (stopped) return;
        if (!blob || !(await send('/frame', blob)).ok) throw Error();
        last = Date.now();
        statusLine.textContent = 'Camera on • Sharing with Steady Hands';
    } catch { stop('Camera off. Connection lost. Restart pairing in the game.'); }
    finally { busy = false; }
}
start.disabled = !token;
start.onclick = async () => {
    start.disabled = true;
    try {
        stream = await navigator.mediaDevices.getUserMedia({audio:false, video:{
            width:{ideal:1280}, height:{ideal:720}, frameRate:{ideal:30}, facingMode:'user'}});
        if (stopped) return stream.getTracks().forEach(t => t.stop());
        stream.getVideoTracks()[0].onended = () => stop();
        video.srcObject = stream;
        last = Date.now();
        const watchdog = setInterval(() => {
            if (Date.now() - last > 5000) stop();
            if (stopped) clearInterval(watchdog);
        }, 500);
        await video.play();
        canvas.width = Math.min(video.videoWidth, 1280);
        canvas.height = Math.round(canvas.width * video.videoHeight / video.videoWidth);
        video.requestVideoFrameCallback(capture);
    } catch { stop('Camera unavailable. Check Chrome permissions and restart pairing.'); }
};
