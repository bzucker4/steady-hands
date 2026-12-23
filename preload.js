// preload.js: bundled by esbuild into dist/preload.js (sandboxed preloads
// can only require 'electron', so the SDK's preload is inlined at build time).

'use strict';

require('@smartspectra/node-sdk/preload');
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('steadyHands', {
    getApiKey: () => ipcRenderer.invoke('sh:get-api-key'),
    pair: () => ipcRenderer.invoke("sh:pair"),
    listen: (frame, lost) => {
        const receive = (_, bytes) => frame(bytes);
        const disconnect = () => lost();
        ipcRenderer.on("sh:frame", receive);
        ipcRenderer.on("sh:lost", disconnect);
        return () => {
            ipcRenderer.removeListener("sh:frame", receive);
            ipcRenderer.removeListener("sh:lost", disconnect);
            ipcRenderer.send("sh:unpair");
        };
    },
});
