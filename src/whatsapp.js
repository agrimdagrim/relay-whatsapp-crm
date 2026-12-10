// WhatsApp Cloud API: sending messages and reading webhooks.
// https://developers.facebook.com/docs/whatsapp/cloud-api
import crypto from 'node:crypto';

export const isLive = env => !!(env.WA_TOKEN && env.WA_PHONE_NUMBER_ID);

// Sends one effect from core.dispatch(). Resolves to { ok, waId } or { ok: false, error }.
export async function send(effect, env) {
  const base = (env.WA_API_BASE || 'https://graph.facebook.com/v21.0').replace(/\/$/, '');
  const body = effect.kind === 'template'
    ? { messaging_product: 'whatsapp', to: effect.to, type: 'template',
        template: { name: effect.template, language: { code: effect.language || 'en' },
          components: effect.vars?.length ? [{ type: 'body', parameters: effect.vars.map(text => ({ type: 'text', text })) }] : [] } }
    : { messaging_product: 'whatsapp', to: effect.to, type: 'text', text: { body: effect.body, preview_url: true } };
  try {
    const r = await fetch(`${base}/${env.WA_PHONE_NUMBER_ID}/messages`, {
      method: 'POST', headers: { Authorization: `Bearer ${env.WA_TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return { ok: false, error: j.error?.error_data?.details || j.error?.message || `WhatsApp API error ${r.status}` };
    return { ok: true, waId: j.messages?.[0]?.id };
  } catch (e) {
    return { ok: false, error: 'Could not reach WhatsApp: ' + e.message };
  }
}

export function verifySignature(raw, header, secret) {
  if (!secret) return true;
  const expected = 'sha256=' + crypto.createHmac('sha256', secret).update(raw).digest('hex');
  const got = String(header || '');
  return got.length === expected.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(expected));
}

// Turns a webhook payload into { messages: [{from, name, text, waId, at}], statuses: [{waId, status, error}] }
export function parseWebhook(body) {
  const out = { messages: [], statuses: [] };
  for (const entry of body?.entry || []) for (const change of entry.changes || []) {
    const v = change.value || {};
    const names = Object.fromEntries((v.contacts || []).map(c => [c.wa_id, c.profile?.name]));
    for (const m of v.messages || []) {
      const text = m.type === 'text' ? m.text?.body
        : m.type === 'button' ? m.button?.text
        : m.type === 'interactive' ? (m.interactive?.button_reply?.title || m.interactive?.list_reply?.title)
        : m.type === 'location' ? `[Location] ${m.location?.name || ''} ${m.location?.latitude},${m.location?.longitude}`.trim()
        : `[${m.type}${m[m.type]?.caption ? ': ' + m[m.type].caption : ''}]`;
      out.messages.push({ from: m.from, name: names[m.from], text: text || `[${m.type}]`, waId: m.id, at: m.timestamp ? +m.timestamp * 1000 : undefined });
    }
    for (const st of v.statuses || []) out.statuses.push({ waId: st.id, status: st.status, error: st.errors?.[0]?.error_data?.details || st.errors?.[0]?.title });
  }
  return out;
}
