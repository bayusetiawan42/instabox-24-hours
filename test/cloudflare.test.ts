import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createCloudflareWorker,
  createScheduledHandler,
  createStatusHandler,
  type CloudflareEnv,
} from "../src/adapters/cloudflare";
import { header, jsonResponse, machine, sequenceFetch } from "./helpers";

const env: CloudflareEnv = {
  INSTABOX_API_KEY: "ibk_test",
  INSTABOX_MACHINE_ID: "m_test",
  STATUS_TOKEN: "status-secret",
};

function statusRequest(path = "/status", token?: string): Request {
  return new Request(`https://worker.test${path}`, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
}

test("status endpoint is hidden when no token is configured", async () => {
  const handler = createStatusHandler({ fetch: sequenceFetch([]) });
  const response = await handler(statusRequest("/status", "anything"), {
    INSTABOX_API_KEY: "ibk_test",
    INSTABOX_MACHINE_ID: "m_test",
  });

  assert.equal(response.status, 404);
});

test("status endpoint rejects a wrong bearer token", async () => {
  const handler = createStatusHandler({ fetch: sequenceFetch([]) });
  const response = await handler(statusRequest("/status", "wrong"), env);

  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { error: "unauthorized" });
});

test("status endpoint returns machine state and worker metadata", async () => {
  const handler = createStatusHandler({
    workerName: "test-worker",
    cron: "*/5 * * * *",
    fetch: sequenceFetch([jsonResponse(machine({ state: "running" }))]),
  });
  const response = await handler(
    statusRequest("/status", "status-secret"),
    env,
  );

  assert.equal(response.status, 200);
  const body = (await response.json()) as {
    ok: boolean;
    worker: string;
    cron: string;
    machine: { state: string };
  };

  assert.equal(body.ok, true);
  assert.equal(body.worker, "test-worker");
  assert.equal(body.cron, "*/5 * * * *");
  assert.equal(body.machine.state, "running");
});

test("status token can come from options instead of env", async () => {
  const handler = createStatusHandler({
    statusToken: "option-secret",
    fetch: sequenceFetch([jsonResponse(machine())]),
  });
  const response = await handler(statusRequest("/status", "option-secret"), {
    INSTABOX_API_KEY: "ibk_test",
    INSTABOX_MACHINE_ID: "m_test",
  });

  assert.equal(response.status, 200);
});

test("status endpoint reports API failures as 502", async () => {
  const handler = createStatusHandler({
    fetch: sequenceFetch([
      jsonResponse({ error: { code: "unavailable" } }, 503),
    ]),
  });
  const response = await handler(
    statusRequest("/status", "status-secret"),
    env,
  );

  assert.equal(response.status, 502);
  const body = (await response.json()) as {
    ok: boolean;
    error: { status: number };
  };

  assert.equal(body.ok, false);
  assert.equal(body.error.status, 503);
});

test("status endpoint returns 500 for invalid config", async () => {
  const handler = createStatusHandler({ fetch: sequenceFetch([]) });
  const response = await handler(statusRequest("/status", "status-secret"), {
    STATUS_TOKEN: "status-secret",
  });

  assert.equal(response.status, 500);
});

test("unknown paths return 404", async () => {
  const handler = createStatusHandler({ fetch: sequenceFetch([]) });
  const response = await handler(statusRequest("/other", "status-secret"), env);

  assert.equal(response.status, 404);
});

test("scheduled handler runs the keepalive and logs JSON", async () => {
  const calls: Parameters<typeof sequenceFetch>[1] = [];
  const fetch = sequenceFetch(
    [jsonResponse(machine({ state: "running" })), jsonResponse({ ok: true })],
    calls,
  );
  const logs: string[] = [];
  const original = console.log;
  console.log = (message?: unknown) => {
    logs.push(String(message));
  };

  try {
    const handler = createScheduledHandler({ fetch });
    await handler({ cron: "*/5 * * * *", scheduledTime: Date.now() }, env);
  } finally {
    console.log = original;
  }

  assert.equal(calls.length, 2);
  assert.equal(header(calls[1]?.init, "Idempotency-Key"), null);
  assert.equal(logs.length, 1);

  const payload = JSON.parse(logs[0] ?? "{}") as {
    event: string;
    cron: string;
    ok: boolean;
    action: string;
  };

  assert.equal(payload.event, "instabox-24-hours");
  assert.equal(payload.cron, "*/5 * * * *");
  assert.equal(payload.ok, true);
  assert.equal(payload.action, "wake");
});

test("scheduled handler rethrows invalid config by default", async () => {
  const handler = createScheduledHandler({ fetch: sequenceFetch([]) });

  await assert.rejects(
    handler({ cron: "*/5 * * * *", scheduledTime: Date.now() }, {}),
    /apiKey is required/,
  );
});

test("scheduled handler can swallow invalid config", async () => {
  const handler = createScheduledHandler({
    fetch: sequenceFetch([]),
    throwOnError: false,
  });

  await handler({ cron: "*/5 * * * *", scheduledTime: Date.now() }, {});
});

test("combined worker exposes scheduled and fetch handlers", () => {
  const worker = createCloudflareWorker({ fetch: sequenceFetch([]) });

  assert.equal(typeof worker.scheduled, "function");
  assert.equal(typeof worker.fetch, "function");
});
