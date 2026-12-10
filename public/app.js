// Relay web app. Talks to the Node server when there is one; otherwise (e.g. on GitHub Pages)
// it runs the same core logic in the browser and keeps data in localStorage.
import { dispatch, conversations, broadcastStats, windowOpen, lastInbound, templateVars, renderTemplate, fillName, STAGES, STAGE_NAMES, WINDOW_MS, contactById } from './lib/core.js';
import { seed } from './lib/seed.js';

const $ = s => document.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const LS = 'relay-demo-v1';
let S = null, META = { mode: 'demo', simulator: true, local: true };
const ui = { view: 'inbox', sel: null, filter: 'open', q: '' };

// ---------- data layer ----------
async function boot() {
  try {
    const r = await fetch('api/state', { cache: 'no-store' });
    if (!r.ok || !(r.headers.get('content-type') || '').includes('json')) throw new Error('no server');
    const j = await r.json();
    S = j.state; META = { mode: j.mode, simulator: j.simulator, local: false };
    const es = new EventSource('api/events');
    es.addEventListener('change', e => { if (+e.data !== S.version) refresh(); });
  } catch {
    try { S = JSON.parse(localStorage.getItem(LS)); } catch { S = null; }
    if (!S?.contacts) S = seed();
    META = { mode: 'demo', simulator: true, local: true };
  }
  const b = $('#banner');
  b.hidden = META.mode === 'live';
  b.textContent = META.local ? 'Demo running in your browser: messages are simulated and data stays on this device. Use "Customer says" in a chat to test automations.'
    : 'Demo mode: no WhatsApp credentials yet, so messages are simulated. Use "Customer says" in a chat to test automations.';
  route();
}
let refreshing = null;
function refresh() {
  if (refreshing) return refreshing;
  refreshing = fetch('api/state', { cache: 'no-store' }).then(r => r.json()).then(j => { S = j.state; update(); }).catch(() => {}).finally(() => { refreshing = null; });
  return refreshing;
}
const saveLocal = () => { try { localStorage.setItem(LS, JSON.stringify(S)); } catch {} };

async function act(type, payload) {
  if (!META.local) {
    const r = await fetch('api/action', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type, payload }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'Something went wrong.');
    await refresh();
    return j.result;
  }
  if (type === 'reset') { S = seed(); saveLocal(); update(); return true; }
  const { result, effects } = dispatch(S, type, payload);
  saveLocal(); update();
  for (const e of effects) { // simulated delivery
    const step = (t, ms, p) => setTimeout(() => { dispatch(S, t, p); saveLocal(); update(); }, ms);
    step('sent', 400, { messageId: e.messageId, waId: 'wamid.sim.' + e.messageId });
    step('status', 1200, { messageId: e.messageId, status: 'delivered' });
    step('status', 3500, { messageId: e.messageId, status: 'read' });
  }
  return result;
}
async function run(fn, ok) { try { const r = await fn(); if (ok) toast(typeof ok === 'function' ? ok(r) : ok); return r; } catch (e) { toast(e.message, true); } }

// ---------- helpers ----------
const toast = (m, err) => { const t = $('#toast'); t.textContent = m; t.className = 'on' + (err ? ' err' : ''); clearTimeout(toast.h); toast.h = setTimeout(() => t.className = '', err ? 4500 : 2600); };
const COLORS = ['#e2560c', '#0f7a52', '#2f5bd3', '#a1458f', '#b07d00', '#1d8a99', '#c0392b', '#5b6b2e'];
const avatar = (c, cls = '') => { let h = 0; for (const ch of c.name) h = (h * 31 + ch.charCodeAt(0)) >>> 0; const ini = c.name.replace(/^\+/, '').split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase(); return `<span class="av ${cls}" style="background:${COLORS[h % COLORS.length]}" aria-hidden="true">${esc(ini)}</span>`; };
const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();
const hm = t => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const when = t => { const d = Date.now() - t; return sameDay(t, Date.now()) ? hm(t) : d < 6 * 864e5 ? new Date(t).toLocaleDateString([], { weekday: 'short' }) : new Date(t).toLocaleDateString([], { day: 'numeric', month: 'short' }); };
const dayLabel = t => sameDay(t, Date.now()) ? 'Today' : sameDay(t, Date.now() - 864e5) ? 'Yesterday' : new Date(t).toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' });
const fmtPhone = p => /^91\d{10}$/.test(p) ? `+91 ${p.slice(2, 7)} ${p.slice(7)}` : '+' + p;
const money = n => '₹' + Math.round(n || 0).toLocaleString('en-IN');
const STATUS = { queued: 'Sending…', sent: 'Sent', delivered: 'Delivered', read: 'Read', failed: 'Failed' };
const typing = el => el.contains(document.activeElement) && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName);
const allTags = () => [...new Set(S.contacts.flatMap(c => c.tags))].sort();

// ---------- dialog ----------
let dlgSubmit = null;
function openDialog(title, body, okLabel, onSubmit, danger) {
  $('#dlgT').textContent = title; $('#dlgB').innerHTML = body; $('#dlgErr').textContent = '';
  const ok = $('#dlgOk'); ok.textContent = okLabel; ok.className = 'btn pri' + (danger ? ' danger' : ''); ok.style.background = danger ? 'var(--bad)' : ''; ok.style.borderColor = danger ? 'var(--bad)' : '';
  dlgSubmit = onSubmit; $('#dlg').showModal();
  $('#dlgB').querySelector('input,textarea,select')?.focus();
}
$('#dlgForm').addEventListener('submit', async e => {
  e.preventDefault(); const btn = $('#dlgOk'); btn.disabled = true;
  try { await dlgSubmit(new FormData(e.target), e.target); $('#dlg').close(); } catch (err) { $('#dlgErr').textContent = err.message; } finally { btn.disabled = false; }
});
document.addEventListener('click', e => { if (e.target.closest('[data-close]')) $('#dlg').close(); });

// ---------- inbox ----------
const FILTERS = [['open', 'Open'], ['unread', 'Unread'], ['closed', 'Closed'], ['all', 'All']];
const Inbox = {
  enter() {
    $('#convF').innerHTML = FILTERS.map(([k, n]) => `<button type="button" data-cf="${k}" aria-pressed="${k === ui.filter}">${n}</button>`).join('');
    $('#newSim').hidden = !META.simulator;
    if (!ui.sel) { const first = conversations(S).find(c => c.status === 'open'); if (first && innerWidth > 860) ui.sel = first.id; }
  },
  update() {
    const q = ui.q.toLowerCase();
    const list = conversations(S).filter(c => (ui.filter === 'all' || (ui.filter === 'unread' ? c.unread > 0 : c.status === ui.filter)) &&
      (!q || (c.name + ' ' + c.phone + ' ' + c.last.body).toLowerCase().includes(q)));
    $('#convs').innerHTML = list.map(c => `<button class="conv ${c.unread ? 'unread' : ''}" type="button" data-conv="${c.id}" aria-current="${c.id === ui.sel}">${avatar(c)}<b>${esc(c.name)}</b><span class="t">${when(c.last.at)}</span><span class="p">${c.last.dir === 'out' ? 'You: ' : ''}${esc(c.last.body)}</span>${c.unread ? `<span class="dot" style="grid-column:3;justify-self:end">${c.unread}</span>` : ''}</button>`).join('')
      || `<div class="empty">${ui.q ? 'No conversations match your search.' : ui.filter === 'unread' ? 'You are all caught up.' : 'No conversations here yet.'}</div>`;
    this.thread();
    if (!typing($('#side'))) this.side();
  },
  thread() {
    const c = contactById(S, ui.sel);
    $('#inbox').classList.toggle('open', !!c);
    $('#compose').hidden = !c; $('#sim').hidden = !c || !META.simulator;
    if (!c) { $('#thHead').innerHTML = ''; $('#msgs').innerHTML = `<div class="empty" style="margin:auto">Pick a conversation to start replying.</div>`; return; }
    const open = windowOpen(S, c.id), li = lastInbound(S, c.id);
    const left = li ? Math.max(0, WINDOW_MS - (Date.now() - li)) : 0;
    $('#thHead').innerHTML = `<button class="btn sm back" type="button" data-back aria-label="Back to conversations">‹ Back</button>${avatar(c)}<div class="who"><b>${esc(c.name)}</b><small class="num">${fmtPhone(c.phone)}</small></div>
      <span class="win ${open ? 'open' : ''}" title="WhatsApp lets you send free-form replies for 24 hours after the customer's last message">${open ? `Reply window: ${left > 36e5 ? Math.floor(left / 36e5) + 'h' : Math.ceil(left / 6e4) + 'm'} left` : 'Template only'}</span>
      <button class="btn sm" type="button" data-sidebtn>Details</button><button class="btn sm" type="button" data-status="${c.status === 'open' ? 'closed' : 'open'}">${c.status === 'open' ? 'Close chat' : 'Reopen'}</button>`;
    const box = $('#msgs'), atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80 || box.dataset.c !== c.id;
    const ms = S.messages.filter(m => m.contactId === c.id).sort((a, b) => a.at - b.at);
    let prev = 0;
    box.innerHTML = ms.map(m => { const day = !sameDay(prev, m.at) ? `<div class="day">${dayLabel(m.at)}</div>` : ''; prev = m.at;
      const lbl = m.auto ? `<span class="lbl">Automation · ${esc(m.auto)}</span>` : m.broadcastId ? `<span class="lbl">Broadcast · ${esc(m.template)}</span>` : m.type === 'template' ? `<span class="lbl">Template · ${esc(m.template)}</span>` : '';
      return day + `<div class="bub ${m.dir}">${lbl}${esc(m.body)}<div class="meta"><span>${hm(m.at)}</span>${m.dir === 'out' ? `<span class="${m.status}" title="${esc(m.error || '')}">${STATUS[m.status]}${m.error ? ': ' + esc(m.error) : ''}</span>` : ''}</div></div>`; }).join('')
      || `<div class="empty" style="margin:auto">No messages with ${esc(c.name)} yet. Start with a template.</div>`;
    if (atBottom) box.scrollTop = box.scrollHeight;
    box.dataset.c = c.id;
    $('#msgIn').disabled = !open; $('#sendBtn').disabled = !open;
    $('#tplBtn').className = open ? 'btn' : 'btn pri';
    const note = $('#winNote'); note.hidden = open;
    note.textContent = li ? `It's been more than 24 hours since ${c.name.split(' ')[0]} last wrote, so WhatsApp only allows an approved template until they reply.` : `${c.name.split(' ')[0]} hasn't messaged you yet. Start the conversation with an approved template.`;
    if (c.unread && document.visibilityState === 'visible') act('markRead', { contactId: c.id }).catch(() => {});
  },
  side() {
    const c = contactById(S, ui.sel), el = $('#side');
    if (!c) { el.innerHTML = ''; return; }
    el.innerHTML = `<div style="display:flex;gap:12px;align-items:center">${avatar(c, 'bigav')}<div><h2>${esc(c.name)}</h2><div class="mut num small">${fmtPhone(c.phone)}</div></div><button class="btn sm" type="button" data-sideclose style="margin-left:auto" aria-label="Close details">×</button></div>
      <form id="sideForm" style="display:grid;gap:12px" novalidate>
      <label>Name<input name="name" value="${esc(c.name)}"></label>
      <label>Tags<input name="tags" value="${esc(c.tags.join(', '))}" placeholder="lead, vip"></label>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px"><label>Stage<select name="stage">${STAGES.map(s => `<option value="${s}" ${s === c.stage ? 'selected' : ''}>${STAGE_NAMES[s]}</option>`).join('')}</select></label><label>Deal value (₹)<input name="value" type="number" min="0" step="100" value="${c.value || 0}"></label></div>
      <label style="display:flex;align-items:center;gap:10px"><span class="sw"><input type="checkbox" name="optIn" ${c.optIn ? 'checked' : ''}><span></span></span>Gets broadcasts</label>
      <label>Notes<textarea name="notes" placeholder="Anything the team should know">${esc(c.notes)}</textarea></label>
      <button class="btn pri" type="submit">Save details</button></form>
      <div class="small mut">Customer since ${new Date(c.createdAt).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' })}</div>`;
  },
};
$('#convQ').addEventListener('input', e => { ui.q = e.target.value; Inbox.update(); });
$('#compose').addEventListener('submit', e => { e.preventDefault(); const t = $('#msgIn'); const text = t.value; if (!text.trim()) return; run(async () => { await act('send', { contactId: ui.sel, text }); t.value = ''; t.style.height = ''; }); });
$('#msgIn').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('#compose').requestSubmit(); } });
$('#msgIn').addEventListener('input', e => { e.target.style.height = 'auto'; e.target.style.height = Math.min(160, e.target.scrollHeight) + 'px'; });
$('#simSend').addEventListener('click', () => { const i = $('#simIn'), c = contactById(S, ui.sel); if (!c || !i.value.trim()) return; const text = i.value; run(async () => { await act('inbound', { from: c.phone, text, name: c.name }); i.value = ''; }); });
$('#simIn').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); $('#simSend').click(); } });
$('#tplBtn').addEventListener('click', () => templateDialog(ui.sel));
$('#newSim').addEventListener('click', () => openDialog('Simulate a new customer', `<label>Name<input name="name" value="Neha Verma"></label><label>WhatsApp number<input name="phone" value="+91 99887 76655" inputmode="tel"></label><label>Their first message<textarea name="text">Hi, what are your prices?</textarea></label>`, 'Send as customer',
  async f => { const r = await act('inbound', { from: f.get('phone'), name: f.get('name'), text: f.get('text') }); ui.sel = r.contactId; ui.filter = 'open'; Inbox.enter(); Inbox.update(); }));
$('#side').addEventListener('submit', e => { e.preventDefault(); const f = new FormData(e.target), c = contactById(S, ui.sel);
  run(() => act('saveContact', { id: c.id, phone: c.phone, name: f.get('name'), tags: f.get('tags'), stage: f.get('stage'), value: f.get('value'), optIn: f.get('optIn') === 'on', notes: f.get('notes') }).then(() => { document.activeElement?.blur(); Inbox.side(); }), 'Details saved'); });

function templateDialog(contactId) {
  const c = contactById(S, contactId); if (!c) return;
  if (!S.templates.length) { toast('Add a template first, on the Templates page.', true); return; }
  const fields = t => Array.from({ length: templateVars(t.body) }, (_, i) => `<label>Variable {{${i + 1}}}<input name="v${i}" value="${i === 0 ? '{name}' : ''}" data-tv></label>`).join('');
  openDialog(`Send a template to ${c.name}`, `<label>Template<select name="templateId" id="tdSel">${S.templates.map(t => `<option value="${t.id}">${esc(t.name)} (${t.category})</option>`).join('')}</select></label><div id="tdVars" style="display:grid;gap:10px"></div><div class="preview" id="tdPrev"></div><div class="small mut">{name} becomes ${esc(c.name.split(' ')[0])}.</div>`, 'Send template',
    async f => { const t = S.templates.find(x => x.id === f.get('templateId')); await act('sendTemplate', { contactId: c.id, templateId: t.id, vars: Array.from({ length: templateVars(t.body) }, (_, i) => f.get('v' + i)) }); toast('Template sent'); });
  const draw = () => { const t = S.templates.find(x => x.id === $('#tdSel').value); $('#tdVars').innerHTML = fields(t); prev(); };
  const prev = () => { const t = S.templates.find(x => x.id === $('#tdSel').value); $('#tdPrev').textContent = renderTemplate(t.body, [...document.querySelectorAll('[data-tv]')].map(i => fillName(i.value, c) || '…')); };
  $('#tdSel').addEventListener('change', draw); $('#tdVars').addEventListener('input', prev); draw();
}

// ---------- contacts ----------
const Contacts = {
  enter() {},
  update() {
    const sel = $('#ctTag'), cur = sel.value;
    if (!typing(sel.parentElement)) { sel.innerHTML = `<option value="">All tags</option>` + allTags().map(t => `<option ${t === cur ? 'selected' : ''}>${esc(t)}</option>`).join(''); }
    const q = $('#ctQ').value.toLowerCase(), tag = sel.value;
    const rows = S.contacts.filter(c => (!tag || c.tags.includes(tag)) && (!q || (c.name + c.phone).toLowerCase().includes(q))).sort((a, b) => b.lastAt - a.lastAt);
    $('#ctRows').innerHTML = rows.map(c => `<tr><td><b>${esc(c.name)}</b></td><td class="num">${fmtPhone(c.phone)}</td><td>${c.tags.map(t => `<span class="tag">${esc(t)}</span>`).join('')}</td><td>${STAGE_NAMES[c.stage]}</td><td>${c.optIn ? 'Subscribed' : '<span class="mut">Opted out</span>'}</td><td class="num">${when(c.lastAt)}</td>
      <td><div class="acts"><button class="btn sm" type="button" data-msg="${c.id}">Message</button><button class="btn sm" type="button" data-edit="${c.id}">Edit</button><button class="btn sm danger" type="button" data-del="${c.id}">Delete</button></div></td></tr>`).join('')
      || `<tr><td colspan="7" class="empty">${S.contacts.length ? 'No contacts match.' : 'No contacts yet. Add one or import a CSV.'}</td></tr>`;
  },
};
$('#ctQ').addEventListener('input', () => Contacts.update()); $('#ctTag').addEventListener('change', () => Contacts.update());
function contactDialog(c) {
  openDialog(c ? `Edit ${c.name}` : 'Add contact', `<label>Name<input name="name" value="${esc(c?.name || '')}"></label><label>WhatsApp number with country code<input name="phone" inputmode="tel" placeholder="+91 98765 43210" value="${c ? fmtPhone(c.phone) : ''}"></label><label>Tags<input name="tags" placeholder="lead, vip" value="${esc(c?.tags.join(', ') || '')}"></label>
    <label style="display:flex;align-items:center;gap:10px"><span class="sw"><input type="checkbox" name="optIn" ${!c || c.optIn ? 'checked' : ''}><span></span></span>Agreed to get WhatsApp broadcasts</label>`, c ? 'Save' : 'Add contact',
    async f => { await act('saveContact', { id: c?.id, name: f.get('name'), phone: f.get('phone'), tags: f.get('tags'), optIn: f.get('optIn') === 'on' }); toast(c ? 'Contact saved' : 'Contact added'); });
}
$('#addContact').addEventListener('click', () => contactDialog());
$('#importBtn').addEventListener('click', () => openDialog('Import contacts', `<label>One contact per line: name, phone, tags (separate tags with ;)<textarea name="csv" rows="7" placeholder="name,phone,tags&#10;Asha Rao,+91 98100 11122,lead;yoga&#10;Tom Hill,+44 7700 900456,member"></textarea></label><div class="small mut">Numbers already in your contacts are updated and their tags merged.</div>`, 'Import',
  async f => { const r = await act('importContacts', { csv: f.get('csv') }); toast(`${r.added} added, ${r.updated} updated${r.skipped.length ? `, line ${r.skipped.join(', ')} skipped` : ''}`); }));

// ---------- pipeline ----------
const Pipeline = {
  enter() {},
  update() {
    const open = S.contacts.filter(c => !['won', 'lost'].includes(c.stage)).reduce((s, c) => s + (c.value || 0), 0);
    $('#pipeTotal').textContent = `${money(open)} in open deals`;
    $('#board').innerHTML = STAGES.map(st => { const cs = S.contacts.filter(c => c.stage === st).sort((a, b) => (b.value || 0) - (a.value || 0));
      return `<div class="col" data-stage="${st}"><h3>${STAGE_NAMES[st]}<span class="mut num">${cs.length}</span></h3><div class="sum num">${money(cs.reduce((s, c) => s + (c.value || 0), 0))}</div>
      ${cs.map(c => `<div class="card" draggable="true" data-card="${c.id}"><b>${esc(c.name)}</b><span class="small mut">${c.value ? money(c.value) + ' · ' : ''}${c.tags.slice(0, 3).map(esc).join(', ')}</span>
        <select aria-label="Move ${esc(c.name)}" data-move="${c.id}">${STAGES.map(s => `<option value="${s}" ${s === st ? 'selected' : ''}>${STAGE_NAMES[s]}</option>`).join('')}</select></div>`).join('') || '<div class="small mut" style="padding:4px">Drop a card here</div>'}</div>`; }).join('');
  },
};
const moveDeal = (id, stage) => { const c = contactById(S, id); if (c && c.stage !== stage) run(() => act('saveContact', { id, name: c.name, phone: c.phone, stage }), `${c.name} moved to ${STAGE_NAMES[stage]}`); };
$('#board').addEventListener('dragstart', e => { const card = e.target.closest('[data-card]'); if (!card) return; e.dataTransfer.setData('text/plain', card.dataset.card); e.dataTransfer.effectAllowed = 'move'; card.classList.add('drag'); });
$('#board').addEventListener('dragend', e => e.target.closest?.('[data-card]')?.classList.remove('drag'));
$('#board').addEventListener('dragover', e => { const col = e.target.closest('.col'); if (!col) return; e.preventDefault(); document.querySelectorAll('.col.over').forEach(x => x !== col && x.classList.remove('over')); col.classList.add('over'); });
$('#board').addEventListener('dragleave', e => { const col = e.target.closest('.col'); if (col && !col.contains(e.relatedTarget)) col.classList.remove('over'); });
$('#board').addEventListener('drop', e => { const col = e.target.closest('.col'); if (!col) return; e.preventDefault(); col.classList.remove('over'); moveDeal(e.dataTransfer.getData('text/plain'), col.dataset.stage); });
$('#board').addEventListener('change', e => { if (e.target.dataset.move) moveDeal(e.target.dataset.move, e.target.value); });

// ---------- broadcasts ----------
const audience = tag => S.contacts.filter(c => c.optIn && (!tag || c.tags.includes(tag)));
const Broadcasts = {
  enter() {
    const tSel = $('#bcTpl'), gSel = $('#bcTag');
    tSel.innerHTML = S.templates.map(t => `<option value="${t.id}">${esc(t.name)} (${t.category})</option>`).join('') || '<option value="">Add a template first</option>';
    gSel.innerHTML = `<option value="">Everyone subscribed (${audience('').length})</option>` + allTags().filter(t => t !== 'opted-out').map(t => `<option value="${esc(t)}">Tagged ${esc(t)} (${audience(t).length})</option>`).join('');
    this.vars();
  },
  vars() {
    const t = S.templates.find(x => x.id === $('#bcTpl').value);
    $('#bcVars').innerHTML = t ? Array.from({ length: templateVars(t.body) }, (_, i) => `<label>Variable {{${i + 1}}}<input name="v${i}" value="${i === 0 ? '{name}' : ''}" data-bv></label>`).join('') : '';
    this.preview();
  },
  preview() {
    const t = S.templates.find(x => x.id === $('#bcTpl').value), who = audience($('#bcTag').value)[0];
    $('#bcPrev').textContent = !t ? 'Pick a template.' : !who ? 'Nobody in this audience yet.' : renderTemplate(t.body, [...document.querySelectorAll('[data-bv]')].map(i => fillName(i.value, who) || '…'));
    $('#bcSend').textContent = `Send to ${audience($('#bcTag').value).length} people`;
  },
  update() {
    $('#bcList').innerHTML = [...S.broadcasts].reverse().map(b => { const st = broadcastStats(S, b), pc = n => st.total ? Math.round(n / st.total * 100) : 0;
      return `<div class="bitem"><header><div><b>${esc(b.name)}</b><div class="small mut">${esc(b.template)} · ${b.tag ? 'tagged ' + esc(b.tag) : 'everyone'} · ${new Date(b.at).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</div></div><span class="num">${st.total} recipients</span></header>
      <div class="stats">${[['Sent', st.sent], ['Delivered', st.delivered], ['Read', st.read], ['Failed', st.failed]].map(([n, v]) => `<div class="stat"><b>${v}</b><span>${n} · ${pc(v)}%</span><div class="meter"><i style="width:${pc(v)}%;${n === 'Failed' ? 'background:var(--bad)' : ''}"></i></div></div>`).join('')}</div></div>`; }).join('')
      || '<div class="empty">No broadcasts yet.</div>';
  },
};
$('#bcTpl').addEventListener('change', () => Broadcasts.vars()); $('#bcTag').addEventListener('change', () => Broadcasts.preview()); $('#bcVars').addEventListener('input', () => Broadcasts.preview());
$('#bcForm').addEventListener('submit', e => {
  e.preventDefault(); const f = new FormData(e.target), t = S.templates.find(x => x.id === f.get('templateId'));
  if (!t) return toast('Add a template first.', true);
  const n = audience(f.get('tag')).length, payload = { name: f.get('name'), templateId: t.id, tag: f.get('tag'), vars: Array.from({ length: templateVars(t.body) }, (_, i) => f.get('v' + i)) };
  if (!String(payload.name).trim()) return toast('Give the broadcast a name.', true);
  openDialog('Send this broadcast?', `<p style="margin:0">${esc(t.name)} goes to <b>${n} ${n === 1 ? 'person' : 'people'}</b> now. This can't be undone.</p><div class="preview">${esc($('#bcPrev').textContent)}</div>`, 'Send now',
    async () => { await act('broadcast', payload); e.target.reset(); Broadcasts.enter(); toast(`Broadcast sent to ${n}`); });
});

// ---------- templates ----------
const Templates = {
  enter() {},
  update() {
    $('#tplList').innerHTML = S.templates.map(t => `<div class="bitem"><header><div><b>${esc(t.name)}</b> <span class="tag">${t.category}</span> <span class="tag">${esc(t.language)}</span></div><div class="acts"><button class="btn sm" type="button" data-tedit="${t.id}">Edit</button><button class="btn sm danger" type="button" data-tdel="${t.id}">Delete</button></div></header><div class="preview">${esc(t.body)}</div></div>`).join('')
      || '<div class="empty">No templates yet.</div>';
  },
};
$('#tplForm').addEventListener('submit', e => { e.preventDefault(); const f = new FormData(e.target);
  run(async () => { await act('saveTemplate', { id: f.get('id') || undefined, name: f.get('name'), category: f.get('category'), language: f.get('language'), body: f.get('body') }); e.target.reset(); $('#tplFormT').textContent = 'New template'; }, 'Template saved'); });
$('#tplReset').addEventListener('click', () => { $('#tplFormT').textContent = 'New template'; $('#tplForm').elements.id.value = ''; });

// ---------- automations ----------
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const Automations = {
  enter() {
    const f = $('#awayForm'), st = S.settings;
    f.start.value = st.hours.start; f.end.value = st.hours.end; f.enabled.checked = st.away.enabled; f.text.value = st.away.text;
    $('#awayDays').innerHTML = DAYS.map((d, i) => `<label><input type="checkbox" name="day" value="${i}" ${st.hours.days.includes(i) ? 'checked' : ''}>${d}</label>`).join('');
  },
  update() {
    const trig = a => a.trigger.type === 'keyword' ? `Message ${a.trigger.match === 'exact' ? 'is exactly' : 'mentions'} ${a.trigger.keywords.map(k => `"${esc(k)}"`).join(' or ')}` : a.trigger.type === 'new_contact' ? 'First message from a new contact' : 'Any incoming message';
    const actn = x => x.type === 'reply' ? `Reply "${esc(x.text.length > 60 ? x.text.slice(0, 60) + '…' : x.text)}"` : x.type === 'tag' ? `Tag ${esc(x.tag)}` : `Move to ${STAGE_NAMES[x.stage]}`;
    $('#autoList').innerHTML = S.automations.map(a => `<div class="auto"><header><div><h3>${esc(a.name)}</h3><div class="small mut">Ran ${a.runs || 0} times${a.cooldownMin ? ` · at most once every ${a.cooldownMin} min per person` : ''}</div></div><label class="sw" title="On or off"><input type="checkbox" data-atog="${a.id}" ${a.enabled ? 'checked' : ''} aria-label="${esc(a.name)} on"><span></span></label></header>
      <div class="flow"><span>${trig(a)}</span>${a.actions.map(x => `<i>then</i><span>${actn(x)}</span>`).join('')}</div>
      <div class="acts"><button class="btn sm" type="button" data-aedit="${a.id}">Edit</button><button class="btn sm danger" type="button" data-adel="${a.id}">Delete</button></div></div>`).join('')
      + '<div class="small mut" style="margin-top:4px">Built in: anyone who replies STOP is unsubscribed from broadcasts, and START subscribes them again.</div>';
  },
};
function autoDialog(a) {
  const reply = a?.actions.find(x => x.type === 'reply')?.text || '', tag = a?.actions.find(x => x.type === 'tag')?.tag || '', stage = a?.actions.find(x => x.type === 'stage')?.stage || '';
  const type = a?.trigger.type || 'keyword';
  openDialog(a ? 'Edit automation' : 'New automation', `<label>Name<input name="name" value="${esc(a?.name || '')}" placeholder="Delivery questions"></label>
    <label>When<select name="type" id="adType"><option value="keyword" ${type === 'keyword' ? 'selected' : ''}>A message mentions a keyword</option><option value="new_contact" ${type === 'new_contact' ? 'selected' : ''}>A new contact sends their first message</option><option value="any_message" ${type === 'any_message' ? 'selected' : ''}>Any message arrives</option></select></label>
    <div id="adKw" style="display:grid;gap:12px"><label>Keywords, separated by commas<input name="keywords" value="${esc(a?.trigger.keywords.join(', ') || '')}" placeholder="delivery, shipping, courier"></label>
    <label>Match<select name="match"><option value="contains">Anywhere in the message, as a whole word</option><option value="exact" ${a?.trigger.match === 'exact' ? 'selected' : ''}>The whole message, exactly</option></select></label></div>
    <label>Reply with<textarea name="reply" placeholder="Hi {name}! We deliver in 2 to 3 days.">${esc(reply)}</textarea></label>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px"><label>Add tag<input name="tag" value="${esc(tag)}" placeholder="optional"></label><label>Move deal to<select name="stage"><option value="">Don't move</option>${STAGES.map(s => `<option value="${s}" ${s === stage ? 'selected' : ''}>${STAGE_NAMES[s]}</option>`).join('')}</select></label></div>
    <label>Wait before running again for the same person (minutes)<input name="cooldown" type="number" min="0" value="${a?.cooldownMin ?? 60}"></label>`, a ? 'Save' : 'Create automation',
    async f => { await act('saveAutomation', { id: a?.id, name: f.get('name'), cooldownMin: f.get('cooldown'), trigger: { type: f.get('type'), keywords: String(f.get('keywords') || '').split(','), match: f.get('match') },
      actions: [{ type: 'reply', text: f.get('reply') }, { type: 'tag', tag: f.get('tag') }, { type: 'stage', stage: f.get('stage') }] }); toast(a ? 'Automation saved' : 'Automation created'); });
  const sync = () => { $('#adKw').hidden = $('#adType').value !== 'keyword'; };
  $('#adType').addEventListener('change', sync); sync();
}
$('#newAuto').addEventListener('click', () => autoDialog());
$('#awayForm').addEventListener('submit', e => { e.preventDefault(); const f = new FormData(e.target);
  run(() => act('saveSettings', { hours: { start: f.get('start'), end: f.get('end'), days: f.getAll('day') }, away: { enabled: f.get('enabled') === 'on', text: f.get('text') } }), 'Hours saved'); });

// ---------- settings ----------
const Settings = {
  enter() {
    $('#bizForm').businessName.value = S.settings.businessName;
    const live = META.mode === 'live';
    $('#conn').innerHTML = META.local
      ? `<dt>Status</dt><dd>Browser demo. Nothing is sent to WhatsApp.</dd><dt>Go live</dt><dd>Run the server (<code>npm start</code>) with <code>WA_TOKEN</code>, <code>WA_PHONE_NUMBER_ID</code>, <code>WA_VERIFY_TOKEN</code> and <code>WA_APP_SECRET</code> set. See the README.</dd>`
      : `<dt>Status</dt><dd>${live ? 'Connected to the WhatsApp Cloud API' : 'Demo mode: set WhatsApp credentials to go live'}</dd><dt>Webhook URL</dt><dd><code>${esc(location.origin)}/webhook</code></dd><dt>Verify token</dt><dd>The value of <code>WA_VERIFY_TOKEN</code> on the server</dd><dt>Subscribe to</dt><dd>The <code>messages</code> webhook field</dd>`;
    $('#dataNote').textContent = META.local ? 'Data is kept in this browser only.' : `Data is saved on the server in data/relay.json.`;
    $('#resetBtn').hidden = live;
  },
  update() {},
};
$('#bizForm').addEventListener('submit', e => { e.preventDefault(); run(() => act('saveSettings', { businessName: e.target.businessName.value }), 'Saved'); });
$('#exportBtn').addEventListener('click', async () => { const data = JSON.stringify(S, null, 2); try { await navigator.clipboard.writeText(data); toast('All data copied to the clipboard'); } catch { openDialog('Your data', `<textarea rows="12" readonly>${esc(data)}</textarea>`, 'Done', async () => {}); } });
$('#resetBtn').addEventListener('click', () => openDialog('Reset demo data?', '<p style="margin:0">This replaces everything with the sample studio data.</p>', 'Reset', async () => { await act('reset'); ui.sel = null; route(); toast('Demo data reset'); }, true));

// ---------- global clicks ----------
document.addEventListener('click', e => {
  const t = e.target.closest('button,[data-atog]'); if (!t) return;
  const d = t.dataset;
  if (d.cf) { ui.filter = d.cf; Inbox.enter(); Inbox.update(); }
  else if (d.conv) { ui.sel = d.conv; $('#inbox').classList.remove('withside'); Inbox.update(); $('#msgIn').disabled || innerWidth < 860 || $('#msgIn').focus(); }
  else if ('back' in d) { ui.sel = null; Inbox.update(); }
  else if ('sidebtn' in d) $('#inbox').classList.toggle('withside');
  else if ('sideclose' in d) $('#inbox').classList.remove('withside');
  else if (d.status) run(() => act('setStatus', { contactId: ui.sel, status: d.status }), d.status === 'closed' ? 'Conversation closed' : 'Conversation reopened');
  else if (d.msg) { ui.sel = d.msg; ui.filter = 'all'; location.hash = '#inbox'; }
  else if (d.edit) contactDialog(contactById(S, d.edit));
  else if (d.del) { const c = contactById(S, d.del); openDialog(`Delete ${c.name}?`, `<p style="margin:0">Their conversation history is deleted too. This can't be undone.</p>`, 'Delete', async () => { await act('deleteContact', { id: c.id }); if (ui.sel === c.id) ui.sel = null; toast('Contact deleted'); }, true); }
  else if (d.tedit) { const tp = S.templates.find(x => x.id === d.tedit), f = $('#tplForm'); f.elements.id.value = tp.id; f.elements.name.value = tp.name; f.elements.category.value = tp.category; f.elements.language.value = tp.language; f.elements.body.value = tp.body; $('#tplFormT').textContent = 'Edit ' + tp.name; f.elements.name.focus(); }
  else if (d.tdel) { const tp = S.templates.find(x => x.id === d.tdel); openDialog(`Delete ${tp.name}?`, '<p style="margin:0">Past messages keep their text.</p>', 'Delete', async () => { await act('deleteTemplate', { id: tp.id }); toast('Template deleted'); }, true); }
  else if (d.aedit) autoDialog(S.automations.find(x => x.id === d.aedit));
  else if (d.adel) { const a = S.automations.find(x => x.id === d.adel); openDialog(`Delete ${a.name}?`, '', 'Delete', async () => { await act('deleteAutomation', { id: a.id }); toast('Automation deleted'); }, true); }
});
document.addEventListener('change', e => { const d = e.target.dataset; if (d.atog) run(() => act('toggleAutomation', { id: d.atog, enabled: e.target.checked }), e.target.checked ? 'Automation on' : 'Automation off'); });

// ---------- routing ----------
const VIEWS = { inbox: Inbox, contacts: Contacts, pipeline: Pipeline, broadcasts: Broadcasts, templates: Templates, automations: Automations, settings: Settings };
function route() {
  ui.view = VIEWS[location.hash.slice(1)] ? location.hash.slice(1) : 'inbox';
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('on', v.id === 'v-' + ui.view));
  document.querySelectorAll('.rail a').forEach(a => a.getAttribute('href') === '#' + ui.view ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current'));
  document.title = `${S.settings.businessName} · Relay`;
  VIEWS[ui.view].enter(); update();
}
function update() {
  VIEWS[ui.view].update();
  const unread = S.contacts.reduce((n, c) => n + (c.status === 'open' && c.unread ? 1 : 0), 0);
  const dot = $('#unreadDot'); dot.hidden = !unread; dot.textContent = unread;
}
addEventListener('hashchange', route);
setInterval(() => ui.view === 'inbox' && Inbox.thread(), 60e3); // keep the reply-window countdown fresh
boot();
