'use strict';
const http = require('node:http');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

async function openBridge(frame, disconnected) {
    const token = randomBytes(24).toString('hex');
    const page = fs.readFileSync(path.join(__dirname, 'camera.html'));
    const script = fs.readFileSync(path.join(__dirname, 'camera.js'));
    let origin, timer, closed = false;
    function close() {
        closed = true;
        clearTimeout(timer);
        server.close();
        server.closeAllConnections();
    }
    function expire(ms) {
        clearTimeout(timer);
        timer = setTimeout(() => { close(); disconnected(); }, ms);
    }
    const server = http.createServer({requestTimeout: 5000}, (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'");
        res.setHeader('Permissions-Policy', 'microphone=(), camera=(self)');
        res.setHeader('Referrer-Policy', 'no-referrer');
        const end = status => { res.writeHead(status); res.end(); };
        if (closed || 'http://' + req.headers.host !== origin) return end(403);
        if (req.method === 'GET' && ['/', '/camera.js'].includes(req.url)) {
            const html = req.url === '/';
            res.setHeader('Content-Type', html ? 'text/html; charset=utf-8' : 'text/javascript');
            return res.end(html ? page : script);
        }
        if (req.method !== 'POST' || req.headers.origin !== origin ||
            req.headers.authorization !== 'Bearer ' + token) return end(403);
        if (req.url === '/stop') {
            res.end();
            close();
            disconnected();
            return;
        }
        if (req.url !== '/frame' || req.headers['content-type'] !== 'image/jpeg') return end(400);
        const size = Number(req.headers['content-length']);
        if (!size || size > 1048576 || req.headers['transfer-encoding']) return end(413);
        const chunks = [];
        req.on('data', chunk => chunks.push(chunk));
        req.on('end', () => {
            const bytes = Buffer.concat(chunks);
            if (closed || bytes[0] !== 255 || bytes[1] !== 216) return end(400);
            expire(5000);
            frame(bytes);
            end(204);
        });
    });
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });
    origin = 'http://localhost:' + server.address().port;
    expire(120000);
    return {url: origin + '/#' + token, close};
}
module.exports = {openBridge};
