/**
 * Browser in streamod: Chromium running in Docker on this VPS (linuxserver
 * chromium, Selkies), reachable only on 127.0.0.1 and shown at /browser for
 * admin users. Everything under /browser-app/ (pages and WebSockets) is
 * forwarded to the container, so the browser is protected by the streamod
 * login and needs no extra domain, SSL or port.
 *
 * Install / start it on the VPS with:  bash scripts/install-browser.sh
 */
const http = require('http');
const net = require('net');

const HOST = process.env.BROWSER_HOST || '127.0.0.1';
const PORT = parseInt(process.env.BROWSER_PORT || '3000', 10);
const PREFIX = '/browser-app/';

const isBrowserAppPath = (url = '') => url === '/browser-app' || url.startsWith(PREFIX);

async function isAdminSession(req) {
  if (!req.session || !req.session.userId) return false;
  if (req.session.user_role) return req.session.user_role === 'admin';
  try {
    const User = require('../models/User');
    const user = await User.findById(req.session.userId);
    return !!user && user.user_role === 'admin';
  } catch (e) {
    return false;
  }
}

/** Headers sent on to the container: no streamod cookies, right Host. */
function forwardHeaders(req) {
  const headers = { ...req.headers, host: `${HOST}:${PORT}` };
  delete headers.cookie;
  delete headers.authorization;
  headers['x-forwarded-proto'] = req.headers['x-forwarded-proto'] || 'https';
  headers['x-forwarded-for'] = req.socket?.remoteAddress || '';
  return headers;
}

const OFFLINE_HTML = `<!doctype html><meta charset="utf-8"><body style="background:#121212;color:#ddd;font-family:system-ui;padding:40px">
<h3>The browser is not running on this server</h3>
<p>Start it on the VPS from the streamod folder:</p>
<pre style="background:#000;padding:12px;border-radius:8px">bash scripts/install-browser.sh</pre>
<p>Then reload this page.</p></body>`;

/** Express middleware: forwards /browser-app/* (admin only). */
function middleware(req, res, next) {
  if (!isBrowserAppPath(req.url)) return next();
  isAdminSession(req).then((ok) => {
    if (!ok) return req.session && req.session.userId ? res.status(403).send('Admins only') : res.redirect('/login');
    if (req.url === '/browser-app') return res.redirect('/browser-app/');

    const upstream = http.request({ host: HOST, port: PORT, method: req.method, path: req.url, headers: forwardHeaders(req) }, (up) => {
      res.writeHead(up.statusCode || 502, up.headers);
      up.pipe(res);
    });
    upstream.on('error', () => {
      if (!res.headersSent) res.status(502).type('html').send(OFFLINE_HTML);
      else res.end();
    });
    req.pipe(upstream);
  }).catch(next);
}

/** WebSocket upgrades for /browser-app/* (the remote screen, keyboard, audio). */
function attachUpgrade(server, sessionMiddleware) {
  server.on('upgrade', (req, socket, head) => {
    if (!isBrowserAppPath(req.url)) return;
    const res = new http.ServerResponse(req);
    sessionMiddleware(req, res, async () => {
      if (!(await isAdminSession(req))) {
        socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        return socket.destroy();
      }
      const upstream = net.connect(PORT, HOST, () => {
        const headers = forwardHeaders(req);
        let raw = `${req.method} ${req.url} HTTP/1.1\r\n`;
        for (const [k, v] of Object.entries(headers)) {
          for (const value of Array.isArray(v) ? v : [v]) raw += `${k}: ${value}\r\n`;
        }
        upstream.write(raw + '\r\n');
        if (head && head.length) upstream.write(head);
        upstream.pipe(socket);
        socket.pipe(upstream);
      });
      const close = () => { upstream.destroy(); socket.destroy(); };
      upstream.on('error', close);
      socket.on('error', close);
      upstream.on('close', () => socket.destroy());
      socket.on('close', () => upstream.destroy());
    });
  });
}

/** Is the container answering? */
function status() {
  return new Promise((resolve) => {
    const r = http.request({ host: HOST, port: PORT, method: 'GET', path: PREFIX, timeout: 2500 }, (up) => {
      up.resume();
      resolve({ running: true, statusCode: up.statusCode });
    });
    r.on('timeout', () => { r.destroy(); resolve({ running: false }); });
    r.on('error', () => resolve({ running: false }));
    r.end();
  });
}

module.exports = { middleware, attachUpgrade, status, PREFIX };
