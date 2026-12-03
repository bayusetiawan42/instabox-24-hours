# instabox-24-hours

Keep an [Instabox](https://instabox.sh) machine alive from an external cron host.

The package contains a small TypeScript core plus a Cloudflare Worker adapter. It does not host anything by itself: you deploy the worker (or call `runOnce()` from your own scheduler), and it keeps the machine active, resumes it after an idle or manual suspend, and cycles it before the free-plan max-run limit.

> **Honest limit:** a free Instabox machine cannot be truly zero-downtime 24/7. This package minimizes the free-plan pause to roughly **4 seconds every ~2 hours**. A paid plan with `autoSuspendAfterSeconds=0` and `maxRunMinutes=-1` removes the pause entirely and makes the worker unnecessary.

## Install

This package is distributed from GitHub, not the npm registry.

```bash
npm install github:bayusetiawan42/instabox-24-hours
```

The git install runs the `prepare` script and builds `dist` automatically. Node.js 20 or newer.

## Quick start (Node)

```ts
import { createKeepalive } from "instabox-24-hours";

const keepalive = createKeepalive({
  apiKey: process.env.INSTABOX_API_KEY!,
  machineId: process.env.INSTABOX_MACHINE_ID!,
});

const result = await keepalive.runOnce();
console.log(result);
// { ok: true, action: 'wake', reason: 'activity', status: 200, ... }
```

Run it from any scheduler that lives outside the machine, for example a cron job on another host, GitHub Actions, or a Cloudflare Worker.

## Quick start (Cloudflare Worker)

The fastest path is the example in [`examples/cloudflare-worker`](./examples/cloudflare-worker).

```bash
cd examples/cloudflare-worker
npm install
npx wrangler secret put INSTABOX_API_KEY
npx wrangler secret put INSTABOX_MACHINE_ID
npx wrangler deploy
```

The worker runs every five minutes:

```toml
[triggers]
crons = ["*/5 * * * *"]
```

Or create the worker yourself:

```ts
import { createCloudflareWorker } from "instabox-24-hours/cloudflare";

export default createCloudflareWorker({
  workerName: "my-instabox-keepalive",
  cron: "*/5 * * * *",
});
```

### Optional status endpoint

Set a `STATUS_TOKEN` secret to enable `GET /status`:

```bash
npx wrangler secret put STATUS_TOKEN
curl -H "Authorization: Bearer $STATUS_TOKEN" \
  https://<worker>.<subdomain>.workers.dev/status
```

Without `STATUS_TOKEN`, `/status` returns `404`. With the wrong token it returns `401`.

## Keys and configuration

| Variable                 | Required    | Used by       | Notes                                                                   |
| ------------------------ | ----------- | ------------- | ----------------------------------------------------------------------- |
| `INSTABOX_API_KEY`       | Yes         | Core / Worker | Instabox API key with `machines:write`. Do not grant `machines:delete`. |
| `INSTABOX_MACHINE_ID`    | Yes         | Core / Worker | Machine to keep alive, for example `m_agrdkrlp6dh7ilhrmbne642kzq`.      |
| `INSTABOX_API_URL`       | No          | Core / Worker | Defaults to `https://api.instabox.sh`.                                  |
| `MAX_RUN_BUFFER_MINUTES` | No          | Core / Worker | Minutes before max-run to cycle. Default `10`.                          |
| `STATUS_TOKEN`           | No          | Worker        | Enables the bearer-protected `/status` endpoint.                        |
| `CLOUDFLARE_API_TOKEN`   | Deploy only | Wrangler      | Account token with **Workers Scripts: Edit**.                           |
| `CLOUDFLARE_ACCOUNT_ID`  | Deploy only | Wrangler      | Cloudflare account ID.                                                  |

The API key belongs to one Instabox workspace. The machine must be in the same workspace. A restricted key with only `machines:write` is enough; this package never deletes machines.

## How it decides

`runOnce()` fetches the machine and picks one action:

| Machine state                                                            | Action                                               |
| ------------------------------------------------------------------------ | ---------------------------------------------------- |
| `running`                                                                | `wake` — records activity and resets the idle timer  |
| `suspended` with `autoSuspendedAt`                                       | `wake` — resumes an idle pause                       |
| `suspended` without `autoSuspendedAt`                                    | `resume` — resumes a manual pause                    |
| `stopped` or `error`                                                     | `start`                                              |
| `creating`, `starting`, `stopping`, `suspending`, `resuming`, `deleting` | skip and wait for the next run                       |
| `deleted`                                                                | skip                                                 |
| active `cooldownUntil`                                                   | skip; Instabox refuses writes during cooldown        |
| `running` and close to max-run                                           | `cycle` — suspend then resume to reset the run timer |

### Preemptive cycle

Free-plan runs are capped (`maxRunMinutes`, usually 120). When the cap is reached, Instabox starts a cooldown and refuses `wake`, `resume`, and `start` until it ends. To avoid that, the package cycles shortly before the cap:

```text
run age >= maxRunMinutes - bufferMinutes
```

The default buffer is 10 minutes. The cycle suspends the machine, waits for `suspended`, resumes it, and waits for `running`. A successful cycle takes a few seconds; the bot or service inside the machine keeps running because the filesystem and processes survive the pause.

## API

### `createKeepalive(config)`

```ts
const keepalive = createKeepalive({
  apiKey: "ibk_...",
  machineId: "m_...",
  apiUrl: "https://api.instabox.sh", // optional
  bufferMinutes: 10, // optional
  requestTimeoutMs: 15_000, // optional
  pollIntervalMs: 2_000, // optional
  cycleTimeoutMs: 45_000, // optional
});
```

Returns:

- `runOnce(): Promise<KeepaliveResult>` — one decision and action.
- `status(): Promise<KeepaliveStatus>` — read-only machine status.
- `getMachine(): Promise<Machine>` — raw normalized machine.

`runOnce()` never throws for API, network, or cycle failures. It returns `ok: false` with `error: { message, code?, status?, retryable?, retryAfterSeconds?, requestId? }`.

### Result

```ts
interface KeepaliveResult {
  ok: boolean;
  action: "wake" | "resume" | "start" | "cycle" | "skip" | "get";
  reason: string;
  state?: string | null;
  status?: number;
  cooldownUntil?: string | null;
  operationId?: string | null;
  runAgeMinutes?: number | null;
  maxRunMinutes?: number | null;
  stage?: "suspend" | "suspend-wait" | "resume" | "resume-wait" | "done";
  error?: KeepaliveErrorInfo | null;
}
```

### Cloudflare adapter

```ts
import {
  createCloudflareWorker,
  createScheduledHandler,
  createStatusHandler,
} from "instabox-24-hours/cloudflare";
```

- `createCloudflareWorker(options)` returns `{ scheduled, fetch }`.
- `createScheduledHandler(options)` returns the cron handler.
- `createStatusHandler(options)` returns the `/status` handler.
- `options.statusToken` overrides `env.STATUS_TOKEN`.
- `options.throwOnError` defaults to `true`, so Cloudflare records failed runs.
- `options.fetch` is injectable for tests and custom runtimes.

## Free plan vs paid plan

| Plan | Idle pause   | Max run                     | What this package does                          |
| ---- | ------------ | --------------------------- | ----------------------------------------------- |
| Free | 30 minutes   | 120 minutes, cooldown after | `wake` every run, preemptive cycle near the cap |
| Paid | Configurable | Configurable                | No worker needed if idle pause is disabled      |

For a paid machine:

```bash
instabox auto-suspend <machine> 0
instabox max-run <machine> -1
```

Or via the API: `PATCH /v1/machines/{id}` with `autoSuspendAfterSeconds: 0` and `maxRunMinutes: -1`.

## Reliability notes

- The worker must run **outside** the machine. A timer inside a suspended machine cannot wake itself.
- Discord gateway traffic and status reads do not count as Instabox activity; `wake` does.
- `wake` does not need an idempotency key. `resume`, `start`, and `suspend` do.
- During cooldown, Instabox returns `409 machine_cooldown`; the package skips instead of retrying in a loop.
- A failed cycle leaves a structured error. The next cron run sees the real state and recovers.
- Cron every five minutes is enough for the 30-minute idle window and the 10-minute cycle buffer.

## Development

```bash
npm install
npm run typecheck
npm test
npm run build
npm run format:check
```

Build output:

- `dist/index.js` / `dist/index.cjs` — core
- `dist/cloudflare.js` / `dist/cloudflare.cjs` — Cloudflare adapter
- `dist/*.d.ts` — types

## License

MIT © 2026 Bayu Setiawan
