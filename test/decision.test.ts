import assert from "node:assert/strict";
import { test } from "node:test";
import { decideAction, runAgeMinutes, shouldCycle } from "../src/core/decision";
import { machine } from "./helpers";

const now = Date.parse("2026-01-01T02:00:00Z");

test("running machine is kept active with wake", () => {
  assert.deepEqual(decideAction(machine({ state: "running" }), now), {
    type: "wake",
    reason: "activity",
  });
});

test("idle-suspended machine is woken", () => {
  assert.deepEqual(
    decideAction(
      machine({ state: "suspended", autoSuspendedAt: "2026-01-01T01:30:00Z" }),
      now,
    ),
    { type: "wake", reason: "idle-suspend" },
  );
});

test("manually suspended machine is resumed", () => {
  assert.deepEqual(decideAction(machine({ state: "suspended" }), now), {
    type: "resume",
    reason: "manual-suspend",
  });
});

test("stopped machine is started", () => {
  assert.deepEqual(decideAction(machine({ state: "stopped" }), now), {
    type: "start",
    reason: "stopped",
  });
});

test("error machine is started", () => {
  assert.deepEqual(decideAction(machine({ state: "error" }), now), {
    type: "start",
    reason: "error",
  });
});

test("cooldown is skipped, not fought", () => {
  assert.deepEqual(
    decideAction(machine({ cooldownUntil: "2026-01-01T02:10:00Z" }), now),
    {
      type: "skip",
      reason: "cooldown",
      cooldownUntil: "2026-01-01T02:10:00Z",
    },
  );
});

test("expired cooldown does not block action", () => {
  assert.deepEqual(
    decideAction(machine({ cooldownUntil: "2026-01-01T01:00:00Z" }), now),
    {
      type: "wake",
      reason: "activity",
    },
  );
});

test("transitional states are skipped", () => {
  for (const state of [
    "starting",
    "stopping",
    "suspending",
    "resuming",
  ] as const) {
    assert.deepEqual(decideAction(machine({ state }), now), {
      type: "skip",
      reason: `transition:${state}`,
    });
  }
});

test("deleted machine is skipped", () => {
  assert.deepEqual(decideAction(machine({ state: "deleted" }), now), {
    type: "skip",
    reason: "deleted",
  });
});

test("unknown state is skipped", () => {
  assert.deepEqual(decideAction(machine({ state: "mystery" }), now), {
    type: "skip",
    reason: "state:mystery",
  });
});

test("run age is null without a valid runStartedAt", () => {
  assert.equal(runAgeMinutes(machine({ runStartedAt: null }), now), null);
});

test("cycle is due at maxRunMinutes minus buffer", () => {
  const current = machine({
    state: "running",
    maxRunMinutes: 120,
    runStartedAt: new Date(now - 110 * 60_000).toISOString(),
  });

  assert.equal(shouldCycle(current, now, 10), true);
});

test("cycle is not due before the threshold", () => {
  const current = machine({
    state: "running",
    maxRunMinutes: 120,
    runStartedAt: new Date(now - 109 * 60_000).toISOString(),
  });

  assert.equal(shouldCycle(current, now, 10), false);
});

test("unlimited max run never cycles", () => {
  const current = machine({
    state: "running",
    maxRunMinutes: -1,
    runStartedAt: new Date(now - 10_000 * 60_000).toISOString(),
  });

  assert.equal(shouldCycle(current, now, 10), false);
});

test("buffer is clamped so a cycle always happens before the cap", () => {
  const current = machine({
    state: "running",
    maxRunMinutes: 10,
    runStartedAt: new Date(now - 9 * 60_000).toISOString(),
  });

  assert.equal(shouldCycle(current, now, 999), true);
});

test("non-running machines never cycle", () => {
  assert.equal(
    shouldCycle(
      machine({
        state: "suspended",
        runStartedAt: new Date(now - 200 * 60_000).toISOString(),
      }),
      now,
      10,
    ),
    false,
  );
});
