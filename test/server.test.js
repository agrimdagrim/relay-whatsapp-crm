import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../server.js';

const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'relay-')), 'data.json');
const listen = s => new Promise(r => s.listen(0, '127.0.0.1', () => r('http://127.0.0.1:' + s.address().port)));
const post = (url, type, payload, headers = {}) => fetch(url + '/api/action', { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ type, payload }) });
const wait = ms => new Promise(r => setTimeout(r, ms));

test('demo mode: UI loads, actions work, simulated delivery reaches read, data is saved', async t => {
  const file = tmp();
  const app = createServer({ env: {}, dataFile: file, simDelay: 0.02 });
  const url = await listen(app.server); t.after(() => app.server.close());
  const html = await (await fetch(url + '/')).text();
  assert.match(html, /<title>Relay/);
  assert.equal((await fetch(url + '/lib/core.js')).status, 200);
  assert.equal((await fetch(url + '/../server.js')).status, 404);
  const st = await (await fetch(url + '/api/state')).json();
  assert.equal(st.mode, 'demo');
  assert.equal(st.simulator, true);

  const r = await (await post(url, 'inbound', { from: '+44 7700 900123', text: 'what are your prices', name: 'Tom' })).json();
  assert.ok(r.ok);
  const c = app.state.contacts.find(x => x.phone === '447700900123');
  const sent = await (await post(url, 'send', { contactId: c.id, text: 'Hi Tom!' })).json();
  await wait(150);
  assert.equal(app.state.messages.find(m => m.id === sent.result.id).status, 'read');
  const bad = await post(url, 'send', { contactId: c.id, text: '' });
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).error, 'Type a message.');
  assert.equal((await post(url, 'status', { messageId: sent.result.id, status: 'failed' })).status, 403);
  await app.flush();
  assert.ok(JSON.parse(fs.readFileSync(file, 'utf8')).contacts.some(x => x.phone === '447700900123'));
});

test('server-sent events announce changes', async t => {
  const app = createServer({ env: {}, dataFile: tmp(), simDelay: 0.02 });
  const url = await listen(app.server); t.after(() => app.server.close());
  const ctrl = new AbortController();
  const res = await fetch(url + '/api/events', { signal: ctrl.signal });
  const reader = res.body.getReader();
  await reader.read(); // initial version
  await post(url, 'markRead', { contactId: app.state.contacts[0].id });
  const { value } = await reader.read();
  assert.match(new TextDecoder().decode(value), /event: change/);
  ctrl.abort();
});

test('app password protects the UI and API but not the webhook', async t => {
  const app = createServer({ env: { APP_PASSWORD: 'pw', WA_VERIFY_TOKEN: 'v' }, dataFile: tmp() });
  const url = await listen(app.server); t.after(() => app.server.close());
  assert.equal((await fetch(url + '/api/state')).status, 401);
  assert.equal((await fetch(url + '/', { headers: { Authorization: 'Basic ' + Buffer.from('admin:pw').toString('base64') } })).status, 200);
  assert.equal(await (await fetch(url + '/webhook?hub.mode=subscribe&hub.verify_token=v&hub.challenge=123')).text(), '123');
});

test('live mode: signed webhook in, automation reply out through the Cloud API, statuses tracked', async t => {
  const calls = [];
  const graph = http.createServer((req, res) => { let b = ''; req.on('data', c => b += c); req.on('end', () => { calls.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(b) }); res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ messages: [{ id: 'wamid.OUT' + calls.length }] })); }); });
  const gurl = await listen(graph); t.after(() => graph.close());
  const env = { WA_TOKEN: 'tok', WA_PHONE_NUMBER_ID: '555', WA_API_BASE: gurl, WA_VERIFY_TOKEN: 'verify', WA_APP_SECRET: 'secret' };
  const app = createServer({ env, dataFile: tmp() });
  const url = await listen(app.server); t.after(() => app.server.close());

  assert.equal((await fetch(url + '/webhook?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=1')).status, 403);
  const hook = async body => { const raw = JSON.stringify(body); return fetch(url + '/webhook', { method: 'POST', body: raw, headers: { 'X-Hub-Signature-256': 'sha256=' + crypto.createHmac('sha256', 'secret').update(raw).digest('hex') } }); };
  const msg = { entry: [{ changes: [{ value: { contacts: [{ wa_id: '919000000001', profile: { name: 'Neha' } }], messages: [{ from: '919000000001', id: 'wamid.IN1', timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: 'what are the timings?' } }] } }] }] };
  assert.equal((await fetch(url + '/webhook', { method: 'POST', body: JSON.stringify(msg), headers: { 'X-Hub-Signature-256': 'sha256=00' } })).status, 401);
  assert.equal((await hook(msg)).status, 200);
  await wait(100);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/555/messages');
  assert.equal(calls[0].auth, 'Bearer tok');
  assert.equal(calls[0].body.to, '919000000001');
  assert.match(calls[0].body.text.body, /open Monday to Saturday/);
  const out = app.state.messages.find(m => m.waId === 'wamid.OUT1');
  assert.equal(out.status, 'sent');

  await hook({ entry: [{ changes: [{ value: { statuses: [{ id: 'wamid.OUT1', status: 'read' }] } }] }] });
  assert.equal(out.status, 'read');
  await hook(msg); // Meta retry
  assert.equal(app.state.messages.filter(m => m.waId === 'wamid.IN1').length, 1);

  const c = app.state.contacts.find(x => x.phone === '919000000001');
  const tpl = app.state.templates[0];
  await post(url, 'sendTemplate', { contactId: c.id, templateId: tpl.id, vars: ['{name}'] });
  await wait(100);
  assert.equal(calls[1].body.type, 'template');
  assert.equal(calls[1].body.template.name, 'welcome_offer');
  assert.deepEqual(calls[1].body.template.components[0].parameters, [{ type: 'text', text: 'Neha' }]);
  assert.equal((await post(url, 'inbound', { from: '911', text: 'x' })).status, 403); // no simulator in live mode
});

test('Cloud API errors mark the message failed with the reason', async t => {
  const graph = http.createServer((req, res) => { req.resume(); req.on('end', () => { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: { message: '(#131047) Re-engagement message', error_data: { details: 'More than 24 hours have passed since the customer last replied.' } } })); }); });
  const gurl = await listen(graph); t.after(() => graph.close());
  const app = createServer({ env: { WA_TOKEN: 't', WA_PHONE_NUMBER_ID: '1', WA_API_BASE: gurl }, dataFile: tmp() });
  const url = await listen(app.server); t.after(() => app.server.close());
  const c = app.state.contacts[0];
  const r = await (await post(url, 'sendTemplate', { contactId: c.id, templateId: app.state.templates[0].id, vars: ['x'] })).json();
  await wait(100);
  const m = app.state.messages.find(x => x.id === r.result.id);
  assert.equal(m.status, 'failed');
  assert.match(m.error, /More than 24 hours/);
});
