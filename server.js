// Relay server. No dependencies: Node 20+.
//   npm start            -> http://localhost:3000
// Without WhatsApp credentials it runs in demo mode: outbound messages are simulated and you can
// send yourself "customer" messages from the inbox. With WA_TOKEN and WA_PHONE_NUMBER_ID set it is live.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dispatch, UserError } from './public/lib/core.js';
import { seed } from './public/lib/seed.js';
import * as wa from './src/whatsapp.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.ico': 'image/x-icon' };

export function loadEnvFile(file = path.join(ROOT, '.env')) {
  try { for (const line of fs.readFileSync(file, 'utf8').split('\n')) { const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/); if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, ''); } } catch {}
}

export function createServer({ env = process.env, dataFile = env.DATA_FILE || path.join(ROOT, 'data', 'relay.json'), simDelay = 1 } = {}) {
  const live = wa.isLive(env);
  const simulator = !live || env.SIMULATOR === '1';
  let state;
  try { state = JSON.parse(fs.readFileSync(dataFile, 'utf8')); } catch { state = seed(); }

  let timer = null;
  const persist = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      try { fs.mkdirSync(path.dirname(dataFile), { recursive: true }); fs.writeFileSync(dataFile + '.tmp', JSON.stringify(state)); fs.renameSync(dataFile + '.tmp', dataFile); }
      catch (e) { console.error('Could not save data:', e.message); }
    }, 100);
  };
  const clients = new Set();
  const notify = () => { for (const res of clients) res.write(`event: change\ndata: ${state.version}\n\n`); };
  const act = (type, payload, now = Date.now()) => { const r = dispatch(state, type, payload, now); persist(); notify(); deliver(r.effects); return r.result; };

  function deliver(effects) {
    for (const e of effects) {
      if (live) {
        wa.send(e, env).then(r => r.ok ? act('sent', { messageId: e.messageId, waId: r.waId }) : act('status', { messageId: e.messageId, status: 'failed', error: r.error }));
      } else {
        // demo: walk the message through sent -> delivered -> read
        setTimeout(() => act('sent', { messageId: e.messageId, waId: 'wamid.sim.' + e.messageId }), 400 * simDelay);
        setTimeout(() => act('status', { messageId: e.messageId, status: 'delivered' }), 1200 * simDelay);
        setTimeout(() => act('status', { messageId: e.messageId, status: 'read' }), 3500 * simDelay);
      }
    }
  }

  const json = (res, code, data) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(data)); };
  const readBody = req => new Promise((ok, bad) => { const chunks = []; let n = 0; req.on('data', c => { n += c.length; if (n > 2e6) { bad(new UserError('Request too large')); req.destroy(); } else chunks.push(c); }); req.on('end', () => ok(Buffer.concat(chunks).toString('utf8'))); req.on('error', bad); });
  const authorized = req => {
    if (!env.APP_PASSWORD) return true;
    const [scheme, val] = String(req.headers.authorization || '').split(' ');
    if (scheme !== 'Basic' || !val) return false;
    const pass = Buffer.from(val, 'base64').toString().split(':').slice(1).join(':');
    return pass === env.APP_PASSWORD;
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    try {
      // ---- WhatsApp webhook (Meta calls this; no app password) ----
      if (url.pathname === '/webhook') {
        if (req.method === 'GET') {
          const ok = env.WA_VERIFY_TOKEN && url.searchParams.get('hub.mode') === 'subscribe' && url.searchParams.get('hub.verify_token') === env.WA_VERIFY_TOKEN;
          res.writeHead(ok ? 200 : 403, { 'Content-Type': 'text/plain' });
          return res.end(ok ? url.searchParams.get('hub.challenge') : 'Verification failed');
        }
        if (req.method === 'POST') {
          const raw = await readBody(req);
          if (!wa.verifySignature(raw, req.headers['x-hub-signature-256'], env.WA_APP_SECRET)) return json(res, 401, { error: 'Bad signature' });
          let body; try { body = JSON.parse(raw); } catch { return json(res, 400, { error: 'Invalid JSON' }); }
          const { messages, statuses } = wa.parseWebhook(body);
          for (const m of messages) { try { act('inbound', m); } catch (e) { console.error('Skipped inbound message:', e.message); } }
          for (const s of statuses) act('status', s);
          return json(res, 200, { ok: true, messages: messages.length, statuses: statuses.length });
        }
      }

      if (url.pathname === '/health') return json(res, 200, { ok: true, mode: live ? 'live' : 'demo', contacts: state.contacts.length });

      if (!authorized(req)) { res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Relay"', 'Content-Type': 'text/plain' }); return res.end('Password required'); }

      // ---- app API ----
      if (url.pathname === '/api/state' && req.method === 'GET') return json(res, 200, { mode: live ? 'live' : 'demo', simulator, state });
      if (url.pathname === '/api/action' && req.method === 'POST') {
        let p; try { p = JSON.parse(await readBody(req) || '{}'); } catch { return json(res, 400, { error: 'Invalid JSON' }); }
        if (['sent', 'status'].includes(p.type)) return json(res, 403, { error: 'Delivery updates only come from WhatsApp.' });
        if (p.type === 'inbound' && !simulator) return json(res, 403, { error: 'The customer simulator is off in live mode.' });
        if (p.type === 'reset') { if (live) return json(res, 403, { error: 'Reset is only available in demo mode.' }); state = seed(); persist(); notify(); return json(res, 200, { ok: true, version: state.version }); }
        const result = act(p.type, p.payload);
        return json(res, 200, { ok: true, result, version: state.version });
      }
      if (url.pathname === '/api/events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
        res.write(`event: change\ndata: ${state.version}\n\n`);
        clients.add(res);
        const ping = setInterval(() => res.write(': ping\n\n'), 25e3);
        req.on('close', () => { clearInterval(ping); clients.delete(res); });
        return;
      }
      if (url.pathname.startsWith('/api/')) return json(res, 404, { error: 'No such endpoint' });

      // ---- static files ----
      if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'Method not allowed' });
      const file = path.join(PUBLIC, path.normalize(decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname)));
      if (!file.startsWith(PUBLIC + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return json(res, 404, { error: 'Not found' });
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
      fs.createReadStream(file).pipe(res);
    } catch (e) {
      if (e instanceof UserError) return json(res, 400, { error: e.message });
      console.error(e);
      if (!res.headersSent) json(res, 500, { error: 'Something went wrong on the server.' });
    }
  });
  server.on('close', () => { clearTimeout(timer); for (const c of clients) c.end(); });
  return { server, get state() { return state; }, live, flush: () => new Promise(r => setTimeout(r, 150)) };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  loadEnvFile();
  const port = +process.env.PORT || 3000;
  const app = createServer();
  app.server.listen(port, () => {
    console.log(`Relay is running on http://localhost:${port}`);
    console.log(app.live ? 'Mode: live (WhatsApp Cloud API). Webhook URL: https://<your-domain>/webhook' : 'Mode: demo (no WhatsApp credentials; messages are simulated)');
  });
}
