import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emptyState, dispatch, windowOpen, conversations, broadcastStats, normPhone, renderTemplate, UserError, inBusinessHours } from '../public/lib/core.js';
import { seed } from '../public/lib/seed.js';

const NOON_IST = Date.parse('2026-12-10T06:30:00Z'); // Thursday 12:00 IST
const NIGHT_IST = Date.parse('2026-12-10T17:30:00Z'); // Thursday 23:00 IST
const HOUR = 36e5;
const fresh = () => { const s = emptyState(); s.settings.away.enabled = false; return s; };
const inbound = (s, text, now = NOON_IST, from = '919876543210', extra = {}) => dispatch(s, 'inbound', { from, text, name: 'Riya Sharma', ...extra }, now);

test('phone numbers are normalised to digits with country code', () => {
  assert.equal(normPhone('+91 98765-43210'), '919876543210');
  assert.equal(normPhone('0044 7700 900123'), '447700900123');
  assert.equal(normPhone('12345'), null);
});

test('an inbound message creates a contact and an unread conversation', () => {
  const s = fresh();
  const { result } = inbound(s, 'Hello');
  const c = s.contacts[0];
  assert.equal(c.id, result.contactId);
  assert.equal(c.name, 'Riya Sharma');
  assert.deepEqual(c.tags, ['new']);
  assert.equal(c.unread, 1);
  assert.equal(conversations(s)[0].last.body, 'Hello');
});

test('webhook retries with the same WhatsApp id are ignored', () => {
  const s = fresh();
  inbound(s, 'Hello', NOON_IST, '919876543210', { waId: 'wamid.1' });
  const r = inbound(s, 'Hello', NOON_IST, '919876543210', { waId: 'wamid.1' });
  assert.equal(r.result.duplicate, true);
  assert.equal(s.messages.length, 1);
});

test('free-form replies only inside the 24-hour window; templates any time', () => {
  const s = fresh();
  inbound(s, 'Hi');
  const id = s.contacts[0].id;
  const r = dispatch(s, 'send', { contactId: id, text: 'Hello Riya' }, NOON_IST + HOUR);
  assert.equal(r.effects[0].kind, 'text');
  assert.equal(r.effects[0].to, '919876543210');
  assert.equal(windowOpen(s, id, NOON_IST + 25 * HOUR), false);
  assert.throws(() => dispatch(s, 'send', { contactId: id, text: 'Late' }, NOON_IST + 25 * HOUR), /24-hour reply window is closed/);
  const t = dispatch(s, 'saveTemplate', { name: 'renewal_due', body: 'Hi {{1}}, renew by {{2}}.' }).result;
  const r2 = dispatch(s, 'sendTemplate', { contactId: id, templateId: t.id, vars: ['{name}', '20 Dec'] }, NOON_IST + 25 * HOUR);
  assert.equal(r2.effects[0].kind, 'template');
  assert.deepEqual(r2.effects[0].vars, ['Riya', '20 Dec']);
  assert.equal(r2.result.body, 'Hi Riya, renew by 20 Dec.');
  assert.throws(() => dispatch(s, 'sendTemplate', { contactId: id, templateId: t.id, vars: ['Riya'] }), /Fill in all 2/);
});

test('delivery statuses only move forward, and failures are kept', () => {
  const s = fresh(); inbound(s, 'Hi');
  const { result: m } = dispatch(s, 'send', { contactId: s.contacts[0].id, text: 'Yo' }, NOON_IST);
  dispatch(s, 'sent', { messageId: m.id, waId: 'wamid.X' });
  dispatch(s, 'status', { waId: 'wamid.X', status: 'read' });
  dispatch(s, 'status', { waId: 'wamid.X', status: 'delivered' }); // arrives late
  assert.equal(m.status, 'read');
  dispatch(s, 'status', { waId: 'wamid.X', status: 'failed', error: 'Re-engagement message' });
  assert.equal(m.status, 'failed');
  assert.equal(m.error, 'Re-engagement message');
});

test('keyword automations reply, tag, move the deal forward and respect cooldown', () => {
  const s = fresh();
  dispatch(s, 'saveAutomation', { name: 'Prices', trigger: { type: 'keyword', keywords: ['price'] }, cooldownMin: 60,
    actions: [{ type: 'reply', text: 'Hi {name}, plans start at ₹2,500.' }, { type: 'tag', tag: 'Pricing' }, { type: 'stage', stage: 'qualified' }] });
  const r = inbound(s, 'What is the PRICE?');
  assert.equal(r.effects.length, 1);
  assert.equal(r.effects[0].body, 'Hi Riya, plans start at ₹2,500.');
  const c = s.contacts[0];
  assert.deepEqual(c.tags, ['new', 'pricing']);
  assert.equal(c.stage, 'qualified');
  assert.equal(inbound(s, 'price again?', NOON_IST + 10 * 6e4).effects.length, 0); // cooldown
  assert.equal(inbound(s, 'price?', NOON_IST + 61 * 6e4).effects.length, 1);
  assert.equal(inbound(s, 'priceless', NOON_IST + 200 * 6e4).effects.length, 0); // whole words only
  c.stage = 'won';
  inbound(s, 'price', NOON_IST + 300 * 6e4);
  assert.equal(c.stage, 'won'); // never reopens a won deal
});

test('new-contact welcome fires once; away message only outside hours, once per 12 hours', () => {
  const s = emptyState();
  dispatch(s, 'saveAutomation', { name: 'Welcome', trigger: { type: 'new_contact' }, actions: [{ type: 'reply', text: 'Welcome {name}!' }] });
  assert.equal(inbound(s, 'hi', NOON_IST).effects[0].body, 'Welcome Riya!');
  assert.equal(inbound(s, 'hello?', NOON_IST + HOUR).effects.length, 0); // in hours, no rule matches
  assert.equal(inBusinessHours(s.settings, NIGHT_IST), false);
  assert.match(inbound(s, 'anyone?', NIGHT_IST).effects[0].body, /closed right now/);
  assert.equal(inbound(s, 'still there?', NIGHT_IST + HOUR).effects.length, 0);
});

test('STOP unsubscribes from broadcasts and START resubscribes', () => {
  const s = fresh();
  inbound(s, 'hi');
  const t = dispatch(s, 'saveTemplate', { name: 'offer', category: 'marketing', body: 'Hi {{1}}' }).result;
  assert.match(inbound(s, 'STOP').effects[0].body, /unsubscribed/);
  assert.equal(s.contacts[0].optIn, false);
  assert.throws(() => dispatch(s, 'broadcast', { name: 'X', templateId: t.id, vars: ['{name}'] }), /no subscribed contacts/);
  inbound(s, 'start');
  assert.equal(s.contacts[0].optIn, true);
  assert.equal(dispatch(s, 'broadcast', { name: 'X', templateId: t.id, vars: ['{name}'] }).effects.length, 1);
});

test('broadcasts go to subscribed contacts with the tag, personalised', () => {
  const s = fresh();
  dispatch(s, 'saveContact', { name: 'Arjun Mehta', phone: '919812345678', tags: 'lead, gym' });
  dispatch(s, 'saveContact', { name: 'Sara Khan', phone: '919898989898', tags: 'member' });
  dispatch(s, 'saveContact', { name: 'Dev Patel', phone: '919844455566', tags: 'lead', optIn: false });
  const t = dispatch(s, 'saveTemplate', { name: 'offer', body: 'Hi {{1}}, {{2}}' }).result;
  const r = dispatch(s, 'broadcast', { name: 'Trial', templateId: t.id, tag: 'LEAD', vars: ['{name}', 'first class free'] });
  assert.deepEqual(r.effects.map(e => e.body), ['Hi Arjun, first class free']);
  dispatch(s, 'status', { messageId: r.effects[0].messageId, status: 'delivered' });
  assert.deepEqual(broadcastStats(s, r.result), { total: 1, queued: 0, sent: 1, delivered: 1, read: 0, failed: 0 });
});

test('contacts: duplicate numbers rejected, CSV import adds and merges', () => {
  const s = fresh();
  dispatch(s, 'saveContact', { name: 'Riya', phone: '+91 98765 43210', tags: ['vip'] });
  assert.throws(() => dispatch(s, 'saveContact', { name: 'Other', phone: '919876543210' }), /already has that number/);
  const r = dispatch(s, 'importContacts', { csv: 'name,phone,tags\nRiya S,919876543210,member\nKabir,+91 98111 22233,lead;gym\nbad row,123' }).result;
  assert.deepEqual(r, { added: 1, updated: 1, skipped: [4] });
  assert.deepEqual(s.contacts[0].tags, ['vip', 'member']);
  assert.deepEqual(s.contacts[1].tags, ['lead', 'gym']);
});

test('template validation matches WhatsApp rules', () => {
  const s = fresh();
  assert.throws(() => dispatch(s, 'saveTemplate', { name: 'Bad Name', body: 'x' }), /lowercase/);
  assert.throws(() => dispatch(s, 'saveTemplate', { name: 'gap', body: 'Hi {{1}} {{3}}' }), /\{\{2\}\} is missing/);
  assert.equal(renderTemplate('A {{1}} B {{2}}', ['x', 'y']), 'A x B y');
});

test('every action rejects bad input with a readable UserError', () => {
  const s = fresh();
  for (const [type, p] of [['send', {}], ['saveContact', { name: 'x', phone: '1' }], ['saveAutomation', { name: 'x', trigger: { type: 'keyword', keywords: [] } }], ['broadcast', {}], ['nope', {}]]) {
    assert.throws(() => dispatch(s, type, p), e => e instanceof UserError && e.message.length > 5, type);
  }
});

test('demo seed is consistent', () => {
  const s = seed(NOON_IST);
  assert.equal(s.contacts.length, 8);
  assert.ok(s.messages.every(m => s.contacts.some(c => c.id === m.contactId)));
  assert.equal(conversations(s)[0].name, 'Sara Khan');
  assert.equal(s.contacts.find(c => c.name === 'Sara Khan').stage, 'won');
});

test('only one auto-reply per incoming message, keyword rules first', () => {
  const s = fresh();
  dispatch(s, 'saveAutomation', { name: 'Welcome', trigger: { type: 'new_contact' }, actions: [{ type: 'reply', text: 'Welcome!' }, { type: 'tag', tag: 'welcomed' }] });
  dispatch(s, 'saveAutomation', { name: 'Hours', trigger: { type: 'keyword', keywords: ['timings'] }, actions: [{ type: 'reply', text: 'Open 6 am to 9 pm.' }] });
  const r = inbound(s, 'what are the timings?');
  assert.deepEqual(r.effects.map(e => e.body), ['Open 6 am to 9 pm.']);
  assert.ok(s.contacts[0].tags.includes('welcomed'));
});
