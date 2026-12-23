'use strict';

// Drop incoming frames while decoding instead of accumulating video latency.
function connect(api, paired, lost) {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', {alpha:false});
    let stream, busy = false, closed = false;
    let resolve, reject;
    const ready = new Promise((yes, no) => { resolve = yes; reject = no; });
    const unsubscribe = api.listen(async bytes => {
        if (busy || closed) return;
        busy = true;
        let bitmap;
        try {
            bitmap = await createImageBitmap(new Blob([bytes], {type:'image/jpeg'}));
            if (closed) return;
            if (!stream) {
                canvas.width = bitmap.width;
                canvas.height = bitmap.height;
                stream = canvas.captureStream(30);
            }
            ctx.drawImage(bitmap, 0, 0);
            resolve(stream);
        } catch { lost(); }
        finally { bitmap?.close(); busy = false; }
    }, lost);
    api.pair().then(url => { if (!closed && url) paired(url); }, reject);
    return {ready, close() {
        closed = true;
        unsubscribe();
        stream?.getTracks().forEach(track => track.stop());
        reject(Error('Pairing cancelled'));
    }};
}
module.exports = {connect};
