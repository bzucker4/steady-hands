// preload.js: bundled by esbuild into dist/preload.js (sandboxed preloads
// can only require 'electron', so the SDK's preload is inlined at build time).

'use strict';

require('@smartspectra/node-sdk/preload');
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('steadyHands', {
    getApiKey: () => ipcRenderer.invoke('sh:get-api-key'),
});
