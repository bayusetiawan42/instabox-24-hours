import assert from "node:assert/strict";
import { test } from "node:test";
import { KeepaliveConfigError } from "../src/core/errors";
import { createKeepalive } from "../src/core/keepalive";
import type { KeepaliveConfig } from "../src/core/types";
import { header, jsonResponse, machine, sequenceFetch } from "./helpers";

const baseNow = Date.parse("2026-01-01T02:00:00Z");

function make(
  fetch: KeepaliveConfig["fetch"],
  overrides: Partial<KeepaliveConfig> = {},
) {
  return createKeepalive({
    apiKey: "ibk_test",
    machineId: "m_test",
    fetch,
    now: () => baseNow,
    sleep: async () => {},
    ...overrides,
  });
}

test("wake records activity without an idempotency key", async () => {
  const calls: Parameters<typeof sequenceFetch>[1] = [];
  const fetch = sequenceFetch(
    [
      jsonResponse(machine({ state: "running" })),
      jsonResponse({ ok: true }, 200),
    ],
    calls,
  );
  const result = await make(fetch).runOnce();

  assert.equal(result.ok, true);
  assert.equal(result.action, "wake");
  assert.equal(result.reason, "activity");
  assert.equal(result.status, 200);
  assert.equal(calls.length, 2);
  assert.equal(header(calls[1]?.init, "Idempotency-Key"), null);
});

test("manual suspend is resumed with an idempotency key", async () => {
  const calls: Parameters<typeof sequenceFetch>[1] = [];
  const fetch = sequenceFetch(
    [
      jsonResponse(machine({ state: "suspended", autoSuspendedAt: null })),
      jsonResponse({ id: "op_resume" }, 202),
    ],
    calls,
  );
  const result = await make(fetch).runOnce();

  assert.equal(result.ok, true);
  assert.equal(result.action, "resume");
  assert.equal(result.operationId, "op_resume");
  assert.ok(header(calls[1]?.init, "Idempotency-Key"));
});

test("stopped machine is started", async () => {
  const calls: Parameters<typeof sequenceFetch>[1] = [];
  const fetch = sequenceFetch(
    [
      jsonResponse(machine({ state: "stopped" })),
      jsonResponse({ id: "op_start" }, 202),
    ],
    calls,
  );
  const result = await make(fetch).runOnce();

  assert.equal(result.ok, true);
  assert.equal(result.action, "start");
  assert.equal(result.operationId, "op_start");
});

test("cooldown is skipped without a write call", async () => {
  const calls: Parameters<typeof sequenceFetch>[1] = [];
  const fetch = sequenceFetch(
    [jsonResponse(machine({ cooldownUntil: "2026-01-01T02:10:00Z" }))],
    calls,
  );
  const result = await make(fetch).runOnce();

  assert.equal(result.ok, true);
  assert.equal(result.action, "skip");
  assert.equal(result.reason, "cooldown");
  assert.equal(result.cooldownUntil, "2026-01-01T02:10:00Z");
  assert.equal(calls.length, 1);
});

test("preemptive cycle suspends and resumes before max run", async () => {
  const calls: Parameters<typeof sequenceFetch>[1] = [];
  const fetch = sequenceFetch(
    [
      jsonResponse(
        machine({
          state: "running",
          runStartedAt: new Date(baseNow - 111 * 60_000).toISOString(),
        }),
      ),
      jsonResponse({ id: "op_suspend" }, 202),
      jsonResponse(
        machine({
          state: "suspended",
          autoSuspendedAt: "2026-01-01T02:00:00Z",
        }),
      ),
      jsonResponse({ id: "op_resume" }, 202),
      jsonResponse(machine({ state: "running" })),
    ],
    calls,
  );
  const result = await make(fetch).runOnce();

  assert.equal(result.ok, true);
  assert.equal(result.action, "cycle");
  assert.equal(result.reason, "preempt-max-run");
  assert.equal(result.stage, "done");
  assert.equal(result.state, "running");
  assert.equal(calls.length, 5);
  assert.match(calls[1]?.url ?? "", /\/suspend$/);
  assert.match(calls[3]?.url ?? "", /\/resume$/);
  assert.ok(header(calls[1]?.init, "Idempotency-Key"));
  assert.ok(header(calls[3]?.init, "Idempotency-Key"));
});

test("suspend failure reports the API error and stage", async () => {
  const fetch = sequenceFetch([
    jsonResponse(
      machine({
        state: "running",
        runStartedAt: new Date(baseNow - 111 * 60_000).toISOString(),
      }),
    ),
    jsonResponse(
      {
        error: {
          code: "machine_cooldown",
          message: "machine is cooling down",
          retryable: true,
          retryAfterSeconds: 30,
        },
      },
      409,
    ),
  ]);
  const result = await make(fetch).runOnce();

  assert.equal(result.ok, false);
  assert.equal(result.action, "cycle");
  assert.equal(result.stage, "suspend");
  assert.equal(result.error?.code, "machine_cooldown");
  assert.equal(result.error?.retryAfterSeconds, 30);
  assert.equal(result.error?.retryable, true);
});

test("cycle timeout is reported instead of hanging", async () => {
  let clock = baseNow;
  const fetch = sequenceFetch([
    jsonResponse(
      machine({
        state: "running",
        runStartedAt: new Date(baseNow - 111 * 60_000).toISOString(),
      }),
    ),
    jsonResponse({ id: "op_suspend" }, 202),
    jsonResponse(machine({ state: "running" })),
    jsonResponse(machine({ state: "running" })),
    jsonResponse(machine({ state: "running" })),
    jsonResponse(machine({ state: "running" })),
  ]);
  const result = await make(fetch, {
    now: () => {
      clock += 25;
      return clock;
    },
    cycleTimeoutMs: 100,
    pollIntervalMs: 100,
  }).runOnce();

  assert.equal(result.ok, false);
  assert.equal(result.action, "cycle");
  assert.equal(result.stage, "suspend-wait");
  assert.match(result.error?.message ?? "", /Timed out/);
});

test("network failure is returned, not thrown", async () => {
  const result = await make(async () => {
    throw new Error("network down");
  }).runOnce();

  assert.equal(result.ok, false);
  assert.equal(result.action, "get");
  assert.equal(result.error?.message, "network down");
});

test("invalid machine payload is returned as an error", async () => {
  const result = await make(sequenceFetch([jsonResponse({})])).runOnce();

  assert.equal(result.ok, false);
  assert.match(result.error?.message ?? "", /invalid machine response/);
});

test("status returns only display fields", async () => {
  const result = await make(
    sequenceFetch([jsonResponse(machine({ name: "nexora", free: true }))]),
  ).status();

  assert.equal(result.ok, true);
  assert.equal(result.machine?.id, "m_test");
  assert.equal(result.machine?.name, "nexora");
  assert.equal(result.machine?.state, "running");
  assert.equal(result.machine?.free, true);
});

test("status reports API errors", async () => {
  const result = await make(
    sequenceFetch([
      jsonResponse({ error: { code: "invalid_key", message: "bad key" } }, 401),
    ]),
  ).status();

  assert.equal(result.ok, false);
  assert.equal(result.machine, null);
  assert.equal(result.error?.code, "invalid_key");
  assert.equal(result.error?.status, 401);
});

test("fetch is bound to the global scope", async () => {
  let observed: unknown = "unset";
  const fetch = function (this: unknown) {
    observed = this;
    return Promise.resolve(jsonResponse(machine({ state: "running" })));
  };

  const result = await make(fetch).status();

  assert.equal(result.ok, true);
  assert.equal(observed, globalThis);
});

test("config validation rejects missing credentials", () => {
  assert.throws(
    () =>
      createKeepalive({
        apiKey: "",
        machineId: "m_test",
      }),
    KeepaliveConfigError,
  );
  assert.throws(
    () =>
      createKeepalive({
        apiKey: "ibk_test",
        machineId: "",
      }),
    KeepaliveConfigError,
  );
});

test("config validation rejects invalid values", () => {
  assert.throws(
    () =>
      createKeepalive({
        apiKey: "ibk_test",
        machineId: "m_test",
        apiUrl: "not a url",
      }),
    KeepaliveConfigError,
  );
  assert.throws(
    () =>
      createKeepalive({
        apiKey: "ibk_test",
        machineId: "m_test",
        bufferMinutes: 0,
      }),
    KeepaliveConfigError,
  );
});
