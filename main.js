// main.js: Electron main process for Steady Hands.
//
// - Hosts the SmartSpectra SDK on the main side via bindSmartSpectraIpc.
// - Reads the API key from the SMARTSPECTRA_API_KEY environment variable and
//   hands it to our own page only. The key is never written to disk by this app.
// - Grants camera access (video only, no microphone) to our bundled page only.

'use strict';

const path = require('path');
const { app, BrowserWindow, session, ipcMain } = require('electron');

if (app.isPackaged && !process.env.SMARTSPECTRA_CAPI_PATH) {
    const LIB = { darwin: 'libsmartspectra_capi.dylib', win32: 'smartspectra_capi.dll', linux: 'libsmartspectra_capi.so' }[process.platform];
    if (LIB) process.env.SMARTSPECTRA_CAPI_PATH = path.join(process.resourcesPath, 'smartspectra', LIB);
}

const { bindSmartSpectraIpc } = require('@smartspectra/node-sdk/main');

const PAGE = path.join(__dirname, 'index.html');
let win = null;

function createWindow() {
    win = new BrowserWindow({
        width: 1180,
        height: 800,
        minWidth: 960,
        minHeight: 680,
        backgroundColor: '#0d0b12',
        title: 'Steady Hands',
        webPreferences: {
            preload: path.join(__dirname, 'dist', 'preload.js'),
            contextIsolation: true,
            sandbox: true,
            nodeIntegration: false,
        },
    });
    bindSmartSpectraIpc(win);
    win.webContents.on("did-start-navigation", closeBridge);
    win.webContents.on("render-process-gone", closeBridge);
    win.on("closed", closeBridge);
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (e) => e.preventDefault());
    win.setMenuBarVisibility(false);
    win.loadFile(PAGE);
    if (process.env.STEADY_HANDS_DEVTOOLS === '1') win.webContents.openDevTools({ mode: 'detach' });
}

ipcMain.handle('sh:get-api-key', (event) => {
    // Only answer our own window, loaded from our own file.
    if (!win || event.sender !== win.webContents) return null;
    if (!event.senderFrame || !event.senderFrame.url.startsWith('file://')) return null;
    const key = (process.env.SMARTSPECTRA_API_KEY || '').trim();
    return key || null;
});

app.whenReady().then(() => {
    session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
        const url = (details && details.requestingUrl) || (wc && wc.getURL()) || '';
        const types = (details && details.mediaTypes) || [];
        const cameraOnly = types.length === 1 && types[0] === 'video';
        callback(permission === 'media' && cameraOnly && url.startsWith('file://'));
    });
    createWindow();
    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

const { openBridge } = require('./bridge');
let bridge;
let generation = 0;
function closeBridge() {
    generation++;
    bridge?.close();
    bridge = null;
}
ipcMain.handle('sh:pair', async event => {
    const wc = win?.webContents;
    if (!wc || event.sender !== wc || event.senderFrame !== wc.mainFrame ||
        wc.getURL() !== require('node:url').pathToFileURL(PAGE).href) throw Error('Invalid sender');
    closeBridge();
    const id = generation;
    const session = await openBridge(
        bytes => wc.send('sh:frame', bytes),
        () => { if (id === generation) { closeBridge(); wc.send('sh:lost'); } }
    );
    if (generation !== id) { session.close(); return null; }
    bridge = session;
    return session.url;
});
ipcMain.on('sh:unpair', event => {
    if (event.sender === win?.webContents) closeBridge();
});
