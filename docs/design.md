# Design: instabox-24-hours

## Goal

Give Instabox users a small, typed building block that keeps a machine active from an external scheduler, without forcing them to understand the API's state machine, idempotency rules, or free-plan cooldown behavior.

The package must be easy to adopt:

```ts
const keepalive = createKeepalive({ apiKey, machineId });
await keepalive.runOnce();
```

and must also ship a ready-to-deploy Cloudflare Worker adapter.

## Non-goals

- Hosting the cron scheduler. A package cannot run outside the machine by itself.
- Guaranteeing zero downtime on the free plan. Instabox enforces max-run and cooldown server-side.
- Managing machines: create, delete, resize, or change billing.
- Storing secrets. Configuration is passed by the caller or environment.

## Architecture

```text
Cloudflare cron (or any scheduler)
        │
        ▼
createScheduledHandler()
        │
        ▼
createKeepalive() ──► InstaboxClient ──► https://api.instabox.sh
        │
        ├─ GET machine
        ├─ decideAction()
        ├─ shouldCycle()
        └─ wake / resume / start / suspend+resume

Browser / bot ──► GET /status ──► createStatusHandler() ──► status()
```

Two entry points:

- `instabox-24-hours` — core, runtime-agnostic.
- `instabox-24-hours/cloudflare` — thin adapter over the core.

The split keeps the core testable with an injected `fetch`, `now`, and `sleep`, and keeps Cloudflare-specific request/response code out of the decision engine.

## Decisions

### `runOnce()` returns errors instead of throwing

Schedulers need a result they can log. Throwing on a transient 503 or a cooldown makes cron noisy and can trigger unnecessary retries. The core catches API, network, validation, and cycle errors and returns `ok: false` with structured details.

The Cloudflare scheduled handler is the exception: it logs the result and rethrows by default so Cloudflare records failed invocations. `throwOnError: false` is available.

### Preemptive cycle instead of fighting cooldown

Free-plan machines have `maxRunMinutes` (typically 120). Once reached, the API refuses `wake`, `resume`, and `start` with `409 machine_cooldown` until the cooldown ends.

Waiting for the cooldown is correct but produces a long outage. The package instead suspends and immediately resumes shortly before the cap. That ends the run cleanly, resets the run timer, and avoids the cooldown entirely. The trade-off is a few seconds of downtime every cycle.

Buffer default: 10 minutes. Threshold:

```text
age >= maxRunMinutes - min(bufferMinutes, max(1, maxRunMinutes - 1))
```

The clamp guarantees a cycle is attempted before the cap even for very small `maxRunMinutes`.

### Wake vs resume

- `wake` on a running machine records activity and resets the idle timer.
- `wake` on an idle-suspended machine (`autoSuspendedAt` set) resumes it.
- `resume` is for a manual suspend, which `wake` intentionally does not undo.
- `start` is for `stopped` and `error`.

`wake` needs no idempotency key. `resume`, `start`, and `suspend` do.

### Skip transitional states

States such as `starting`, `suspending`, and `resuming` are already in motion. Sending another action can conflict or duplicate work, so the package skips and waits for the next cron run.

### Status endpoint is opt-in

`/status` exposes machine state and cooldown metadata. It is disabled unless `STATUS_TOKEN` is configured; wrong tokens get `401`, unknown paths get `404`. This keeps accidental public exposure out of the default setup.

## API shape

```ts
interface Keepalive {
  runOnce(): Promise<KeepaliveResult>;
  status(): Promise<KeepaliveStatus>;
  getMachine(): Promise<Machine>;
}
```

`KeepaliveResult` includes the chosen action, reason, HTTP status, operation id, run age, max-run, cycle stage, and optional error. `KeepaliveStatus` contains display-safe machine fields only.

## Configuration

| Option             | Default                   | Validation                 |
| ------------------ | ------------------------- | -------------------------- |
| `apiKey`           | required                  | non-empty string           |
| `machineId`        | required                  | non-empty string           |
| `apiUrl`           | `https://api.instabox.sh` | absolute http(s) URL       |
| `bufferMinutes`    | `10`                      | finite >= 1                |
| `requestTimeoutMs` | `15000`                   | finite >= 1000             |
| `pollIntervalMs`   | `2000`                    | finite >= 100              |
| `cycleTimeoutMs`   | `45000`                   | finite >= `pollIntervalMs` |

## Failure handling

| Failure                 | Behavior                                                    |
| ----------------------- | ----------------------------------------------------------- |
| Network error           | `ok: false`, action `get`                                   |
| Invalid machine payload | `ok: false`, message `invalid machine response`             |
| Cooldown                | `ok: true`, action `skip`, reason `cooldown`                |
| Suspend rejected        | `ok: false`, action `cycle`, stage `suspend`                |
| Suspend wait timeout    | `ok: false`, stage `suspend-wait`                           |
| Resume wait timeout     | `ok: false`, stage `resume-wait`                            |
| Status API failure      | `/status` returns `502`                                     |
| Missing config          | core throws `KeepaliveConfigError`; `/status` returns `500` |

## Testing

40 tests cover:

- every decision branch and state transition;
- cooldown handling;
- run-age math and buffer clamping;
- idempotency headers;
- successful and failed cycles;
- cycle timeouts with injected clock;
- network and payload errors;
- status endpoint auth, 404, 200, 502, 500;
- scheduled handler logging and error policy;
- config validation.

## Limitations

- Free plan: a cycle every ~2 hours causes a few seconds of downtime. This is the minimum the platform allows without upgrading.
- Paid plan: set `autoSuspendAfterSeconds=0` and `maxRunMinutes=-1`; the worker is then unnecessary.
- The Worker must remain outside the machine. Cloudflare Workers is one option; any external cron works.
- The status endpoint is read-only and does not expose secrets, but it should still be protected with a long random token.

## Future

- Optional adapters for other cron hosts.
- Metrics or structured hooks for cycle failures.
- A CLI for one-off checks.
- Timing-safe status token comparison.
