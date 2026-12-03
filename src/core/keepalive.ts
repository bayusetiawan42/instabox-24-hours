import { InstaboxClient } from "./client";
import {
  DEFAULT_BUFFER_MINUTES,
  decideAction,
  runAgeMinutes,
  shouldCycle,
} from "./decision";
import { KeepaliveConfigError, toErrorInfo } from "./errors";
import type {
  CycleStage,
  FetchLike,
  Keepalive,
  KeepaliveConfig,
  KeepaliveResult,
  KeepaliveStatus,
  Machine,
  MachineState,
  MachineStatus,
} from "./types";

const DEFAULT_API_URL = "https://api.instabox.sh";
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;
const DEFAULT_POLL_INTERVAL_MS = 2_000;
const DEFAULT_CYCLE_TIMEOUT_MS = 45_000;

interface NormalizedConfig {
  bufferMinutes: number;
  pollIntervalMs: number;
  cycleTimeoutMs: number;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function positiveNumber(
  value: unknown,
  fallback: number,
  name: string,
  min: number,
): number {
  if (value === undefined) {
    return fallback;
  }

  if (typeof value !== "number" || !Number.isFinite(value) || value < min) {
    throw new KeepaliveConfigError(`${name} must be a finite number >= ${min}`);
  }

  return value;
}

function normalizeConfig(config: KeepaliveConfig): {
  apiKey: string;
  machineId: string;
  apiUrl: string;
  requestTimeoutMs: number;
  fetch: FetchLike;
  runtime: NormalizedConfig;
} {
  if (!config || typeof config !== "object") {
    throw new KeepaliveConfigError("config is required");
  }

  const apiKey = typeof config.apiKey === "string" ? config.apiKey.trim() : "";
  if (!apiKey) {
    throw new KeepaliveConfigError("apiKey is required");
  }

  const machineId =
    typeof config.machineId === "string" ? config.machineId.trim() : "";
  if (!machineId) {
    throw new KeepaliveConfigError("machineId is required");
  }

  const rawApiUrl = (config.apiUrl ?? DEFAULT_API_URL)
    .trim()
    .replace(/\/+$/, "");
  let parsedApiUrl: URL;
  try {
    parsedApiUrl = new URL(rawApiUrl);
  } catch {
    throw new KeepaliveConfigError("apiUrl must be a valid absolute URL");
  }

  if (parsedApiUrl.protocol !== "https:" && parsedApiUrl.protocol !== "http:") {
    throw new KeepaliveConfigError("apiUrl must use http or https");
  }

  const bufferMinutes = positiveNumber(
    config.bufferMinutes,
    DEFAULT_BUFFER_MINUTES,
    "bufferMinutes",
    1,
  );
  const requestTimeoutMs = positiveNumber(
    config.requestTimeoutMs,
    DEFAULT_REQUEST_TIMEOUT_MS,
    "requestTimeoutMs",
    1_000,
  );
  const pollIntervalMs = positiveNumber(
    config.pollIntervalMs,
    DEFAULT_POLL_INTERVAL_MS,
    "pollIntervalMs",
    100,
  );
  const cycleTimeoutMs = positiveNumber(
    config.cycleTimeoutMs,
    DEFAULT_CYCLE_TIMEOUT_MS,
    "cycleTimeoutMs",
    pollIntervalMs,
  );

  if (config.now !== undefined && typeof config.now !== "function") {
    throw new KeepaliveConfigError("now must be a function");
  }

  if (config.sleep !== undefined && typeof config.sleep !== "function") {
    throw new KeepaliveConfigError("sleep must be a function");
  }

  return {
    apiKey,
    machineId,
    apiUrl: rawApiUrl,
    requestTimeoutMs,
    fetch: (config.fetch ?? globalThis.fetch).bind(globalThis),
    runtime: {
      bufferMinutes,
      pollIntervalMs,
      cycleTimeoutMs,
      now: config.now ?? Date.now,
      sleep: config.sleep ?? defaultSleep,
    },
  };
}

function nullableString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function nullableNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function mapMachine(machine: Machine): MachineStatus {
  return {
    id: machine.id,
    name: nullableString(machine.name),
    state: machine.state,
    free: machine.free === true,
    autoSuspendAfterSeconds: nullableNumber(machine.autoSuspendAfterSeconds),
    maxRunMinutes: nullableNumber(machine.maxRunMinutes),
    cooldownUntil: nullableString(machine.cooldownUntil),
    autoSuspendedAt: nullableString(machine.autoSuspendedAt),
    runStartedAt: nullableString(machine.runStartedAt),
    updatedAt: nullableString(machine.updatedAt),
  };
}

function extractOperationId(
  body: Record<string, unknown> | null,
): string | null {
  if (!body) {
    return null;
  }

  const value = body.id ?? body.operationId;
  return typeof value === "string" ? value : null;
}

interface WaitResult {
  ok: boolean;
  error: KeepaliveResult["error"];
}

async function waitForState(
  client: InstaboxClient,
  config: NormalizedConfig,
  wanted: MachineState,
): Promise<WaitResult> {
  const deadline = config.now() + config.cycleTimeoutMs;
  let lastState: MachineState | null = null;

  while (config.now() < deadline) {
    await config.sleep(config.pollIntervalMs);

    try {
      const machine = await client.getMachine();
      lastState = machine.state;

      if (machine.state === wanted) {
        return { ok: true, error: null };
      }

      if (machine.state === "error" || machine.state === "deleted") {
        return {
          ok: false,
          error: {
            message: `Machine entered state "${machine.state}" while waiting for "${wanted}"`,
          },
        };
      }
    } catch (error) {
      return { ok: false, error: toErrorInfo(error) };
    }
  }

  return {
    ok: false,
    error: {
      message: `Timed out waiting for state "${wanted}" (last state: ${lastState ?? "unknown"})`,
    },
  };
}

async function cycleMachine(
  client: InstaboxClient,
  config: NormalizedConfig,
  machine: Machine,
): Promise<KeepaliveResult> {
  const age = runAgeMinutes(machine, config.now());
  const context = {
    action: "cycle" as const,
    reason: "preempt-max-run",
    runAgeMinutes: age === null ? null : Number(age.toFixed(1)),
    maxRunMinutes: machine.maxRunMinutes ?? null,
  };
  let stage: CycleStage = "suspend";

  try {
    const suspend = await client.postAction("suspend");
    stage = "suspend-wait";
    const suspended = await waitForState(client, config, "suspended");

    if (!suspended.ok) {
      return {
        ...context,
        ok: false,
        stage,
        status: suspend.status,
        error: suspended.error,
      };
    }

    stage = "resume";
    const resume = await client.postAction("resume");
    stage = "resume-wait";
    const running = await waitForState(client, config, "running");

    if (!running.ok) {
      return {
        ...context,
        ok: false,
        stage,
        status: resume.status,
        error: running.error,
      };
    }

    return {
      ...context,
      ok: true,
      stage: "done",
      status: resume.status,
      state: "running",
      error: null,
    };
  } catch (error) {
    return {
      ...context,
      ok: false,
      stage,
      error: toErrorInfo(error),
    };
  }
}

async function runOnce(
  client: InstaboxClient,
  config: NormalizedConfig,
): Promise<KeepaliveResult> {
  let action: KeepaliveResult["action"] = "get";
  let reason = "request-failed";

  try {
    const machine = await client.getMachine();
    const decision = decideAction(machine, config.now());

    if (decision.type === "skip") {
      return {
        ok: true,
        action: "skip",
        reason: decision.reason,
        state: machine.state,
        ...(decision.cooldownUntil
          ? { cooldownUntil: decision.cooldownUntil }
          : {}),
      };
    }

    if (shouldCycle(machine, config.now(), config.bufferMinutes)) {
      return cycleMachine(client, config, machine);
    }

    action = decision.type;
    reason = decision.reason;
    const result = await client.postAction(decision.type);

    return {
      ok: true,
      action,
      reason,
      status: result.status,
      state: machine.state,
      operationId: extractOperationId(result.body),
      error: null,
    };
  } catch (error) {
    return {
      ok: false,
      action,
      reason,
      error: toErrorInfo(error),
    };
  }
}

async function readStatus(
  client: InstaboxClient,
  config: NormalizedConfig,
): Promise<KeepaliveStatus> {
  const checkedAt = new Date(config.now()).toISOString();

  try {
    const machine = await client.getMachine();
    return {
      ok: true,
      checkedAt,
      machine: mapMachine(machine),
      error: null,
    };
  } catch (error) {
    return {
      ok: false,
      checkedAt,
      machine: null,
      error: toErrorInfo(error),
    };
  }
}

export function createKeepalive(config: KeepaliveConfig): Keepalive {
  const normalized = normalizeConfig(config);
  const client = new InstaboxClient({
    apiKey: normalized.apiKey,
    machineId: normalized.machineId,
    apiUrl: normalized.apiUrl,
    requestTimeoutMs: normalized.requestTimeoutMs,
    fetch: normalized.fetch,
  });

  return {
    runOnce: () => runOnce(client, normalized.runtime),
    status: () => readStatus(client, normalized.runtime),
    getMachine: () => client.getMachine(),
  };
}
