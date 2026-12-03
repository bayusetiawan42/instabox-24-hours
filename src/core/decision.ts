import type { Machine } from "./types";

export const DEFAULT_BUFFER_MINUTES = 10;

const TRANSITIONAL_STATES = new Set([
  "creating",
  "starting",
  "stopping",
  "suspending",
  "resuming",
  "deleting",
]);

export type DecisionType = "wake" | "resume" | "start" | "skip";

export interface Decision {
  type: DecisionType;
  reason: string;
  cooldownUntil?: string;
}

export function runAgeMinutes(
  machine: Machine,
  now = Date.now(),
): number | null {
  const startedAt = Date.parse(machine.runStartedAt ?? "");

  if (!Number.isFinite(startedAt)) {
    return null;
  }

  return (now - startedAt) / 60_000;
}

export function decideAction(
  machine: Machine | null | undefined,
  now = Date.now(),
): Decision {
  if (!machine || typeof machine !== "object") {
    return { type: "skip", reason: "no-machine" };
  }

  if (machine.state === "deleted") {
    return { type: "skip", reason: "deleted" };
  }

  const cooldownUntil = machine.cooldownUntil
    ? Date.parse(machine.cooldownUntil)
    : NaN;
  if (Number.isFinite(cooldownUntil) && cooldownUntil > now) {
    return {
      type: "skip",
      reason: "cooldown",
      cooldownUntil: machine.cooldownUntil ?? undefined,
    };
  }

  if (machine.state === "running") {
    return { type: "wake", reason: "activity" };
  }

  if (machine.state === "suspended") {
    return machine.autoSuspendedAt
      ? { type: "wake", reason: "idle-suspend" }
      : { type: "resume", reason: "manual-suspend" };
  }

  if (machine.state === "stopped" || machine.state === "error") {
    return { type: "start", reason: machine.state };
  }

  if (TRANSITIONAL_STATES.has(machine.state)) {
    return { type: "skip", reason: `transition:${machine.state}` };
  }

  return { type: "skip", reason: `state:${machine.state || "unknown"}` };
}

export function shouldCycle(
  machine: Machine,
  now = Date.now(),
  bufferMinutes = DEFAULT_BUFFER_MINUTES,
): boolean {
  if (!machine || machine.state !== "running") {
    return false;
  }

  const maxRun = Number(machine.maxRunMinutes);
  if (!Number.isFinite(maxRun) || maxRun <= 0) {
    return false;
  }

  const age = runAgeMinutes(machine, now);
  if (age === null || age < 0) {
    return false;
  }

  const buffer = Number(bufferMinutes);
  const safeBuffer =
    Number.isFinite(buffer) && buffer > 0
      ? Math.min(buffer, Math.max(1, maxRun - 1))
      : DEFAULT_BUFFER_MINUTES;

  return age >= maxRun - safeBuffer;
}
