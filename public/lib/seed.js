// Demo data: a small fitness studio with a few weeks of WhatsApp history.
// Built through dispatch() so it follows exactly the same rules as live data.
import { emptyState, dispatch } from './core.js';

const MIN = 6e4, HOUR = 36e5, DAY = 864e5;

export function seed(now = Date.now()) {
  const s = emptyState();
  s.settings.businessName = 'Pulse Studio';
  const at = (d, h = 0) => now - d * DAY - h * HOUR;
  const run = (type, p, t) => {
    const r = dispatch(s, type, p, t);
    // pretend every outbound message was delivered, and older ones read
    for (const e of r.effects) { const m = s.messages.find(x => x.id === e.messageId); m.status = now - t > 2 * HOUR ? 'read' : 'delivered'; m.waId = 'wamid.demo' + m.id; }
    return r.result;
  };

  for (const t of [
    { name: 'welcome_offer', category: 'marketing', body: 'Hi {{1}}! Your first class at Pulse Studio is free. Reply BOOK and we will find you a slot this week.' },
    { name: 'class_reminder', category: 'utility', body: 'Hi {{1}}, a reminder that {{2}} starts at {{3}} today. Reply CANCEL if you cannot make it.' },
    { name: 'renewal_due', category: 'utility', body: 'Hi {{1}}, your membership ends on {{2}}. Renew any time this week to keep your slot.' },
  ]) run('saveTemplate', t, at(30));

  run('saveAutomation', { name: 'Prices', trigger: { type: 'keyword', keywords: ['price', 'prices', 'fees', 'cost', 'plans'] }, cooldownMin: 60,
    actions: [{ type: 'reply', text: 'Hi {name}! Memberships: ₹2,500/month for group classes, ₹4,000/month unlimited. The first class is free.' }, { type: 'tag', tag: 'pricing' }, { type: 'stage', stage: 'qualified' }] }, at(30));
  run('saveAutomation', { name: 'Timings', trigger: { type: 'keyword', keywords: ['timing', 'timings', 'open', 'hours', 'schedule'] }, cooldownMin: 60,
    actions: [{ type: 'reply', text: 'We are open Monday to Saturday, 6 am to 9 pm. Classes start every hour from 7 am.' }] }, at(30));
  run('saveAutomation', { name: 'Welcome new contacts', trigger: { type: 'new_contact' },
    actions: [{ type: 'reply', text: 'Welcome to Pulse Studio, {name}! Ask about prices, timings or book a free trial class.' }] }, at(30));
  s.settings.away.enabled = false; // keep history quiet; re-enabled below

  const people = [
    ['Riya Sharma', '919876543210', ['member'], 'won', 4000],
    ['Arjun Mehta', '919812345678', ['lead'], 'qualified', 2500],
    ['Sara Khan', '919898989898', ['member', 'yoga'], 'won', 2500],
    ['Kabir Singh', '919811122233', ['lead'], 'proposal', 4000],
    ['Meera Iyer', '919833344455', ['lead', 'yoga'], 'lead', 0],
    ['Dev Patel', '919844455566', ['member'], 'won', 4000],
    ['Anaya Gupta', '919855566677', ['lead'], 'lost', 0],
    ['Vikram Rao', '919866677788', ['member'], 'won', 2500],
  ];
  for (const [i, [name, phone, tags, stage, value]] of people.entries()) run('saveContact', { name, phone, tags, stage, value }, at(28 - i));

  const tpl = s.templates.find(t => t.name === 'welcome_offer');
  run('broadcast', { name: 'December free trial', templateId: tpl.id, tag: 'lead', vars: ['{name}'] }, at(6));
  s.messages.filter(m => m.broadcastId).forEach((m, i) => { if (i === 2) { m.status = 'failed'; m.error = 'Number is not on WhatsApp'; } else if (i % 2) m.status = 'delivered'; });

  const id = phone => s.contacts.find(c => c.phone === phone).id;
  const chat = [
    [5, 3, '919876543210', 'in', 'Hi, is the 7 am class on tomorrow?'],
    [5, 2.9, '919876543210', 'out', 'Yes Riya, 7 am strength class is on. See you there!'],
    [3, 5, '919812345678', 'in', 'What are your prices?'],
    [3, 4, '919812345678', 'out', 'Happy to set up a free trial whenever you like, Arjun.'],
    [2, 6, '919898989898', 'in', 'Can I bring a friend to yoga on Saturday?'],
    [2, 5.5, '919898989898', 'out', 'Of course! Friends get their first class free.'],
    [2, 5.3, '919898989898', 'in', 'Amazing, thank you!'],
    [0, 20, '919811122233', 'in', 'Hey, I saw your offer. Is the unlimited plan worth it if I come 3 times a week?'],
    [0, 19.5, '919811122233', 'out', 'At 3+ classes a week, unlimited works out cheaper. Want me to hold a spot?'],
    [0, 3, '919811122233', 'in', 'Ok sounds good, what are the timings in the evening?'],
    [0, 1.2, '919833344455', 'in', 'Hi! Do you have beginner yoga?'],
    [0, 0.4, '919898989898', 'in', 'Also, can I pause my membership for 2 weeks in January?'],
  ];
  for (const [d, h, phone, dir, text] of chat) {
    if (dir === 'in') run('inbound', { from: phone, text, waId: 'wamid.in' + s.seq }, at(d, h));
    else run('send', { contactId: id(phone), text }, at(d, h));
  }
  // conversations staff already handled are marked read
  for (const p of ['919876543210', '919812345678']) s.contacts.find(c => c.phone === p).unread = 0;
  s.contacts.find(c => c.phone === '919876543210').status = 'closed';

  s.settings.away.enabled = true;
  return s;
}
