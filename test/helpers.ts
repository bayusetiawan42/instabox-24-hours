import assert from "node:assert/strict";
import type { FetchLike, Machine } from "../src/core/types";

export interface FetchCall {
  url: string;
  init?: RequestInit;
}

export type FakeResponse = Response | (() => Response | Promise<Response>);

export function jsonResponse(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

export function sequenceFetch(
  responses: FakeResponse[],
  calls: FetchCall[] = [],
): FetchLike {
  return async (input, init) => {
    calls.push({ url: String(input), init });
    const next = responses.shift();

    assert.ok(next, `unexpected fetch call: ${String(input)}`);
    return typeof next === "function" ? next() : next;
  };
}

export function header(
  init: RequestInit | undefined,
  name: string,
): string | null {
  return new Headers(init?.headers).get(name);
}

export function machine(overrides: Partial<Machine> = {}): Machine {
  return {
    id: "m_test",
    name: "test-machine",
    state: "running",
    free: true,
    autoSuspendAfterSeconds: 1800,
    maxRunMinutes: 120,
    cooldownUntil: null,
    autoSuspendedAt: null,
    runStartedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
}
