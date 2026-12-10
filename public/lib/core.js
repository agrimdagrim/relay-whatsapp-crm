// Relay core: all business logic as plain functions over one state object.
// Used by the Node server and, in demo mode, directly by the browser.
// dispatch(state, type, payload, now) mutates state and returns { result, effects }.
// Effects are outbound WhatsApp messages; the caller delivers them (Cloud API or simulator)
// and reports back with the 'sent' and 'status' actions.

export const STAGES = ['lead', 'qualified', 'proposal', 'won', 'lost'];
export const STAGE_NAMES = { lead: 'Lead', qualified: 'Qualified', proposal: 'Proposal sent', won: 'Won', lost: 'Lost' };
export const WINDOW_MS = 24 * 3600e3;
const STATUS_RANK = { queued: 0, sent: 1, delivered: 2, read: 3 };

export class UserError extends Error {}
const fail = m => { throw new UserError(m); };

export const normPhone = p => { const d = String(p ?? '').replace(/\D/g, '').replace(/^00/, ''); return d.length >= 8 && d.length <= 15 ? d : null; };
export const firstName = n => String(n || '').trim().split(/\s+/)[0] || 'there';
export const fillName = (text, contact) => String(text).replace(/\{name\}/g, firstName(contact?.name));
export const templateVars = body => Math.max(0, ...[...String(body).matchAll(/\{\{(\d+)\}\}/g)].map(m => +m[1]));
export const renderTemplate = (body, vars = []) => String(body).replace(/\{\{(\d+)\}\}/g, (_, i) => vars[i - 1] ?? '');
const clean = s => String(s ?? '').trim();
const tagList = t => [...new Set((Array.isArray(t) ? t : String(t ?? '').split(/[,;]/)).map(x => clean(x).toLowerCase()).filter(Boolean))];

export function emptyState() {
  return {
    version: 0, seq: 0,
    settings: { businessName: 'My business', tzOffsetMin: 330, hours: { start: 9, end: 19, days: [1, 2, 3, 4, 5, 6] },
      away: { enabled: true, text: 'Thanks for your message, {name}! We are closed right now and will reply when we open.' } },
    contacts: [], messages: [], templates: [], broadcasts: [], automations: [],
  };
}
const newId = (s, p) => p + Date.now().toString(36).slice(-4) + (++s.seq).toString(36);
export const contactById = (s, id) => s.contacts.find(c => c.id === id);
const byPhone = (s, phone) => s.contacts.find(c => c.phone === phone);

export function lastInbound(s, contactId) {
  for (let i = s.messages.length - 1; i >= 0; i--) { const m = s.messages[i]; if (m.contactId === contactId && m.dir === 'in') return m.at; }
  return null;
}
export const windowOpen = (s, contactId, now = Date.now()) => { const t = lastInbound(s, contactId); return t != null && now - t < WINDOW_MS; };

export function inBusinessHours(settings, now = Date.now()) {
  const l = new Date(now + settings.tzOffsetMin * 6e4);
  const h = l.getUTCHours() + l.getUTCMinutes() / 60;
  return settings.hours.days.includes(l.getUTCDay()) && h >= settings.hours.start && h < settings.hours.end;
}

function queueOut(s, contact, fx, now, { body, template, vars, auto, broadcastId }) {
  const m = { id: newId(s, 'm'), contactId: contact.id, dir: 'out', type: template ? 'template' : 'text', body, status: 'queued', at: now };
  if (template) { m.template = template.name; m.vars = vars; }
  if (auto) m.auto = auto;
  if (broadcastId) m.broadcastId = broadcastId;
  s.messages.push(m);
  contact.lastAt = Math.max(contact.lastAt || 0, now);
  fx.push(template
    ? { kind: 'template', messageId: m.id, to: contact.phone, template: template.name, language: template.language, vars, body }
    : { kind: 'text', messageId: m.id, to: contact.phone, body });
  return m;
}

const kwHit = (text, kw, exact) => {
  const k = clean(kw).toLowerCase(); if (!k) return false;
  if (exact) return text === k;
  return new RegExp('(^|[^\\p{L}\\p{N}])' + k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '($|[^\\p{L}\\p{N}])', 'u').test(text);
};

function runAutomations(s, contact, text, isNew, now, fx) {
  const t = clean(text).toLowerCase();
  let replied = false;
  if (t === 'stop' || t === 'unsubscribe') {
    contact.optIn = false; contact.tags = tagList([...contact.tags, 'opted-out']);
    queueOut(s, contact, fx, now, { body: 'You have been unsubscribed and will not get broadcasts from us. Reply START to subscribe again.', auto: 'Opt-out' });
    return;
  }
  if (t === 'start') {
    contact.optIn = true; contact.tags = contact.tags.filter(x => x !== 'opted-out');
    queueOut(s, contact, fx, now, { body: 'You are subscribed again. Welcome back!', auto: 'Opt-in' });
    return;
  }
  contact.autoLog ||= {};
  // At most one auto-reply per incoming message: keyword rules win, then the new-contact welcome, then catch-alls.
  // Tag and stage actions from every matching rule still apply.
  const rank = { keyword: 0, new_contact: 1, any_message: 2 };
  for (const a of [...s.automations].sort((x, y) => rank[x.trigger.type] - rank[y.trigger.type])) {
    if (!a.enabled) continue;
    const tr = a.trigger;
    const hit = tr.type === 'any_message' || (tr.type === 'new_contact' && isNew) || (tr.type === 'keyword' && tr.keywords.some(k => kwHit(t, k, tr.match === 'exact')));
    if (!hit) continue;
    const last = contact.autoLog[a.id];
    if (last != null && now - last < (a.cooldownMin || 0) * 6e4) continue;
    contact.autoLog[a.id] = now;
    a.runs = (a.runs || 0) + 1;
    for (const act of a.actions) {
      if (act.type === 'reply' && clean(act.text) && !replied) { queueOut(s, contact, fx, now, { body: fillName(act.text, contact), auto: a.name }); replied = true; }
      if (act.type === 'tag') contact.tags = tagList([...contact.tags, act.tag]);
      // automations only move a deal forward, and never reopen won or lost deals
      if (act.type === 'stage' && STAGES.includes(act.stage) && !['won', 'lost'].includes(contact.stage) && STAGES.indexOf(act.stage) > STAGES.indexOf(contact.stage)) contact.stage = act.stage;
    }
  }
  const away = s.settings.away;
  if (away.enabled && !replied && !inBusinessHours(s.settings, now) && (contact.awayAt == null || now - contact.awayAt > 12 * 3600e3)) {
    contact.awayAt = now;
    queueOut(s, contact, fx, now, { body: fillName(away.text, contact), auto: 'Away message' });
  }
}

function saveContact(s, p, now) {
  const phone = normPhone(p.phone) || fail('Enter a phone number with country code, like 919876543210.');
  const name = clean(p.name) || fail('Enter a name.');
  const clash = byPhone(s, phone);
  let c = p.id ? contactById(s, p.id) : null;
  if (p.id && !c) fail('That contact no longer exists.');
  if (clash && clash !== c) fail(`${clash.name} already has that number.`);
  if (!c) { c = { id: newId(s, 'c'), createdAt: now, lastAt: now, unread: 0, status: 'open', stage: 'lead', value: 0, tags: [], notes: '', optIn: true }; s.contacts.push(c); }
  Object.assign(c, { name, phone });
  if (p.tags !== undefined) c.tags = tagList(p.tags);
  if (p.notes !== undefined) c.notes = String(p.notes);
  if (p.optIn !== undefined) c.optIn = !!p.optIn;
  if (p.stage !== undefined) { if (!STAGES.includes(p.stage)) fail('Unknown stage.'); c.stage = p.stage; }
  if (p.value !== undefined) { const v = Number(p.value); if (!Number.isFinite(v) || v < 0) fail('Deal value must be a positive number.'); c.value = Math.round(v); }
  return c;
}

const H = {
  inbound(s, p, now, fx) {
    const phone = normPhone(p.from) || fail('Inbound message has no valid phone number.');
    const text = clean(p.text) || fail('Message is empty.');
    let c = byPhone(s, phone); const isNew = !c;
    if (!c) { c = { id: newId(s, 'c'), name: clean(p.name) || '+' + phone, phone, createdAt: now, lastAt: now, unread: 0, status: 'open', stage: 'lead', value: 0, tags: ['new'], notes: '', optIn: true }; s.contacts.push(c); }
    if (p.waId && s.messages.some(m => m.waId === p.waId)) return { duplicate: true, contactId: c.id }; // Meta retries webhooks
    const m = { id: newId(s, 'm'), contactId: c.id, dir: 'in', type: 'text', body: text, at: p.at || now };
    if (p.waId) m.waId = p.waId;
    s.messages.push(m);
    c.lastAt = Math.max(c.lastAt || 0, m.at); c.unread += 1; c.status = 'open';
    runAutomations(s, c, text, isNew, now, fx);
    return { contactId: c.id, messageId: m.id };
  },
  send(s, p, now, fx) {
    const c = contactById(s, p.contactId) || fail('Pick a conversation first.');
    const body = clean(p.text) || fail('Type a message.');
    if (!windowOpen(s, c.id, now)) fail('The 24-hour reply window is closed. Send an approved template instead.');
    c.unread = 0;
    return queueOut(s, c, fx, now, { body });
  },
  sendTemplate(s, p, now, fx) {
    const c = contactById(s, p.contactId) || fail('Pick a conversation first.');
    const t = s.templates.find(x => x.id === p.templateId) || fail('Pick a template.');
    const vars = (p.vars || []).map(v => fillName(clean(v), c));
    if (vars.length < templateVars(t.body) || vars.some(v => !v)) fail(`Fill in all ${templateVars(t.body)} template variables.`);
    c.unread = 0;
    return queueOut(s, c, fx, now, { body: renderTemplate(t.body, vars), template: t, vars });
  },
  sent(s, p) {
    const m = s.messages.find(x => x.id === p.messageId); if (!m) return null;
    if (p.waId) m.waId = p.waId;
    if (m.status === 'queued') m.status = 'sent';
    return m;
  },
  status(s, p) {
    const m = s.messages.find(x => (p.messageId && x.id === p.messageId) || (p.waId && x.waId === p.waId)); if (!m) return null;
    if (p.status === 'failed') { m.status = 'failed'; m.error = clean(p.error) || 'Delivery failed'; }
    else if (p.status in STATUS_RANK && m.status !== 'failed' && STATUS_RANK[p.status] > (STATUS_RANK[m.status] ?? -1)) m.status = p.status;
    return m;
  },
  markRead(s, p) { const c = contactById(s, p.contactId); if (c) c.unread = 0; return c; },
  setStatus(s, p) { const c = contactById(s, p.contactId) || fail('Unknown contact.'); if (!['open', 'closed'].includes(p.status)) fail('Unknown status.'); c.status = p.status; if (p.status === 'closed') c.unread = 0; return c; },
  saveContact(s, p, now) { return saveContact(s, p, now); },
  deleteContact(s, p) { const i = s.contacts.findIndex(c => c.id === p.id); if (i < 0) fail('Unknown contact.'); s.contacts.splice(i, 1); s.messages = s.messages.filter(m => m.contactId !== p.id); return true; },
  importContacts(s, p, now) {
    const out = { added: 0, updated: 0, skipped: [] };
    const rows = String(p.csv || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    if (!rows.length) fail('Paste at least one line: name, phone, tags');
    for (const [i, line] of rows.entries()) {
      const [name, phone, tags] = line.split(',').map(x => x?.trim());
      if (i === 0 && /phone/i.test(line) && !normPhone(phone)) continue; // header row
      const n = normPhone(phone);
      if (!n || !name) { out.skipped.push(i + 1); continue; }
      const ex = byPhone(s, n);
      saveContact(s, { id: ex?.id, name, phone: n, tags: ex ? [...ex.tags, ...tagList((tags || '').replace(/;/g, ','))] : (tags || '').replace(/;/g, ',') }, now);
      ex ? out.updated++ : out.added++;
    }
    return out;
  },
  saveTemplate(s, p) {
    const name = clean(p.name).toLowerCase();
    if (!/^[a-z0-9_]{1,512}$/.test(name)) fail('Template names use lowercase letters, numbers and underscores, like order_update.');
    const body = clean(p.body) || fail('Write the template text.');
    if (body.length > 1024) fail('Template text must be 1,024 characters or fewer.');
    const nums = [...body.matchAll(/\{\{(\d+)\}\}/g)].map(m => +m[1]);
    for (let i = 1; i <= Math.max(0, ...nums); i++) if (!nums.includes(i)) fail(`Variables must be numbered in order: {{${i}}} is missing.`);
    if (s.templates.some(t => t.name === name && t.id !== p.id)) fail('A template with that name exists.');
    let t = p.id ? s.templates.find(x => x.id === p.id) : null;
    if (!t) { t = { id: newId(s, 't') }; s.templates.push(t); }
    Object.assign(t, { name, body, language: clean(p.language) || 'en', category: ['marketing', 'utility', 'authentication'].includes(p.category) ? p.category : 'utility' });
    return t;
  },
  deleteTemplate(s, p) { s.templates = s.templates.filter(t => t.id !== p.id); return true; },
  broadcast(s, p, now, fx) {
    const t = s.templates.find(x => x.id === p.templateId) || fail('Pick a template.');
    const name = clean(p.name) || fail('Give the broadcast a name.');
    const tag = clean(p.tag).toLowerCase();
    const audience = s.contacts.filter(c => c.optIn && (!tag || c.tags.includes(tag)));
    if (!audience.length) fail(tag ? `No subscribed contacts are tagged "${tag}".` : 'There are no subscribed contacts.');
    const raw = p.vars || [];
    if (raw.length < templateVars(t.body) || raw.slice(0, templateVars(t.body)).some(v => !clean(v))) fail(`Fill in all ${templateVars(t.body)} template variables.`);
    const b = { id: newId(s, 'b'), name, templateId: t.id, template: t.name, tag, at: now, messageIds: [] };
    s.broadcasts.push(b);
    for (const c of audience) { const vars = raw.map(v => fillName(clean(v), c)); b.messageIds.push(queueOut(s, c, fx, now, { body: renderTemplate(t.body, vars), template: t, vars, broadcastId: b.id }).id); }
    return b;
  },
  saveAutomation(s, p) {
    const name = clean(p.name) || fail('Name the automation.');
    const type = p.trigger?.type;
    if (!['keyword', 'new_contact', 'any_message'].includes(type)) fail('Pick a trigger.');
    const keywords = (p.trigger.keywords || []).map(clean).filter(Boolean);
    if (type === 'keyword' && !keywords.length) fail('Add at least one keyword.');
    const actions = (p.actions || []).filter(a => (a.type === 'reply' && clean(a.text)) || (a.type === 'tag' && clean(a.tag)) || (a.type === 'stage' && STAGES.includes(a.stage)));
    if (!actions.length) fail('Add at least one action.');
    let a = p.id ? s.automations.find(x => x.id === p.id) : null;
    if (!a) { a = { id: newId(s, 'a'), enabled: true, runs: 0 }; s.automations.push(a); }
    Object.assign(a, { name, trigger: { type, keywords, match: p.trigger.match === 'exact' ? 'exact' : 'contains' }, actions, cooldownMin: Math.max(0, +p.cooldownMin || 0) });
    return a;
  },
  toggleAutomation(s, p) { const a = s.automations.find(x => x.id === p.id) || fail('Unknown automation.'); a.enabled = !!p.enabled; return a; },
  deleteAutomation(s, p) { s.automations = s.automations.filter(a => a.id !== p.id); return true; },
  saveSettings(s, p) {
    const st = s.settings;
    if (p.businessName !== undefined) st.businessName = clean(p.businessName) || st.businessName;
    if (p.hours) {
      const a = +p.hours.start, b = +p.hours.end;
      if (!(a >= 0 && a < 24 && b > a && b <= 24)) fail('Opening hours must be between 0 and 24, with closing after opening.');
      st.hours = { start: a, end: b, days: (p.hours.days || []).map(Number).filter(d => d >= 0 && d <= 6) };
    }
    if (p.away) st.away = { enabled: !!p.away.enabled, text: clean(p.away.text) || st.away.text };
    return st;
  },
};

export const ACTIONS = Object.keys(H);

export function dispatch(state, type, payload = {}, now = Date.now()) {
  const h = H[type]; if (!h) throw new UserError('Unknown action: ' + type);
  const effects = [];
  const result = h(state, payload || {}, now, effects);
  state.version++;
  return { result, effects };
}

// ---------- read models for the UI ----------
export function conversations(s) {
  return s.contacts.map(c => {
    let last = null; for (const m of s.messages) if (m.contactId === c.id && (!last || m.at >= last.at)) last = m;
    return { ...c, last };
  }).filter(c => c.last).sort((a, b) => b.lastAt - a.lastAt);
}
export function broadcastStats(s, b) {
  const ms = s.messages.filter(m => m.broadcastId === b.id);
  const n = k => ms.filter(m => m.status === k).length;
  return { total: ms.length, queued: n('queued'), sent: n('sent') + n('delivered') + n('read'), delivered: n('delivered') + n('read'), read: n('read'), failed: n('failed') };
}
