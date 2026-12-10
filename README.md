# Relay: a small WhatsApp CRM

A self-hosted WhatsApp CRM for small businesses, built on the **official WhatsApp Cloud API**. It has a shared inbox, contacts with tags, a deal pipeline, message templates, broadcasts with delivery tracking, and keyword auto-replies.

No dependencies: it runs on Node 20+ with `npm start`. Without WhatsApp credentials it runs in **demo mode**, which simulates delivery and lets you message yourself as a customer, so you can try everything in a minute.

**Live demo:** _add your GitHub Pages link here_ (runs entirely in your browser)

![Inbox](docs/inbox.png)

## Features

- **Shared inbox.** Conversations with unread counts, search, open/closed filters, and Sent → Delivered → Read ticks that update live through server-sent events.
- **24-hour window built in.** WhatsApp only allows free-form replies for 24 hours after the customer's last message. Relay shows the time left and switches to template-only when it closes, so you never hit Meta's re-engagement error.
- **Contacts.** Tags, notes, broadcast opt-in, CSV import (it merges tags for existing numbers) and duplicate-number checks.
- **Pipeline.** A drag-and-drop board (Lead → Qualified → Proposal → Won/Lost) with deal values. A menu on each card does the same on phones and for keyboard users.
- **Templates.** Validated against WhatsApp's rules: lowercase names and `{{1}}`, `{{2}}` variables in order.
- **Broadcasts.** Send a template to everyone with a tag, personalised with `{name}`, with sent, delivered, read and failed counts.
- **Automations.** Keyword triggers (whole-word or exact match), new-contact welcomes and catch-all rules. They can reply, add a tag or move the deal forward, each with a per-person cooldown.
  - Each incoming message gets at most one automatic reply, so customers aren't spammed.
  - Automations never reopen won or lost deals.
- **Away message.** Sent outside opening hours, at most once every 12 hours per person.
- **STOP / START.** Unsubscribes and resubscribes people from broadcasts automatically.
- **Webhook done properly.** Verification handshake, `X-Hub-Signature-256` checks and de-duplication of Meta's retries. Status updates, buttons, list replies and media placeholders are all handled.

## Run it

```bash
git clone https://github.com/<you>/relay-whatsapp-crm
cd relay-whatsapp-crm
npm start              # http://localhost:3000, demo mode
npm test               # 19 tests: core rules, HTTP API, webhook signatures, Cloud API calls
```

In demo mode, open a chat and type in **Customer says** to play the customer. Try "what are your prices?" to see an automation fire.

## Connect real WhatsApp

1. Create an app at [developers.facebook.com](https://developers.facebook.com/), add the **WhatsApp** product, and note the **phone number ID** and an **access token** (use a permanent System User token for production).
2. Copy `.env.example` to `.env` and fill in `WA_TOKEN`, `WA_PHONE_NUMBER_ID`, `WA_APP_SECRET` and any random `WA_VERIFY_TOKEN`.
3. Deploy somewhere with HTTPS (Render, Railway, Fly.io, a VPS with Caddy) or use a tunnel such as `cloudflared tunnel --url http://localhost:3000` while testing.
4. In Meta's WhatsApp → Configuration, set the callback URL to `https://your-domain/webhook` with the same verify token, and subscribe to the **messages** field.
5. Create your templates in WhatsApp Manager and add them in Relay with the **same name** and text.

Set `APP_PASSWORD` to put the dashboard behind a password. The webhook stays open for Meta.

```bash
docker build -t relay . && docker run -p 3000:3000 --env-file .env -v relay-data:/app/data relay
```

## How it works

```
Meta webhook ──▶ server.js ──▶ public/lib/core.js ──▶ effects (messages to send)
                    ▲    │        pure functions          │
   browser (app.js) ┘    └── src/whatsapp.js ◀────────────┘  Cloud API, or the demo simulator
```

- All business rules live in `public/lib/core.js` as one `dispatch(state, action, payload, now)` function. It changes state and returns **effects**, the messages to deliver. The server sends them through the Cloud API and feeds delivery statuses back in as actions.
- Because the core has no I/O, the same file runs in the browser. That's how the GitHub Pages demo works with no server: `app.js` checks for `/api/state`, and if it isn't there it runs the core locally and saves to `localStorage`.
- Data is a single JSON file (`data/relay.json`), written atomically. That's fine for one small business; swap in SQLite or Postgres in `server.js` to scale.

| File | What it does |
|---|---|
| `public/lib/core.js` | Inbox, 24-hour window, contacts, pipeline, templates, broadcasts, automations, opt-out |
| `public/lib/seed.js` | Demo data for a fitness studio |
| `public/app.js`, `public/index.html` | The web app (vanilla JS, no build step) |
| `src/whatsapp.js` | Cloud API sender, webhook parser, signature check |
| `server.js` | HTTP server: API, webhook, server-sent events, static files, password |
| `test/` | `node:test` suites |

## Deploy the demo to GitHub Pages

The workflow in `.github/workflows/pages.yml` runs the tests and publishes the `public/` folder. In your repo, go to **Settings → Pages → Source: GitHub Actions**, then push to `main`.

## Limits

This is a basic version. It has one workspace and no per-agent logins. Media messages show as placeholders. Templates have body variables only, with no header or buttons.

MIT licensed.
