# Cloudflare Worker example

Minimal worker that keeps one Instabox machine alive every five minutes.

## Setup

```bash
npm install
npx wrangler secret put INSTABOX_API_KEY
npx wrangler secret put INSTABOX_MACHINE_ID
npx wrangler deploy
```

Optional status endpoint:

```bash
npx wrangler secret put STATUS_TOKEN
curl -H "Authorization: Bearer $STATUS_TOKEN" \
  https://<worker>.<subdomain>.workers.dev/status
```

For local development, copy `.dev.vars.example` to `.dev.vars` and fill it in.

## Notes

- `INSTABOX_API_KEY` needs `machines:write`; do not grant `machines:delete`.
- The cron runs every five minutes. Keep it outside the machine.
- Free-plan machines still have a short preemptive cycle every ~2 hours. See the root README.
