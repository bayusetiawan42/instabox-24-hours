export type MachineState =
  | "creating"
  | "starting"
  | "running"
  | "stopping"
  | "stopped"
  | "suspending"
  | "suspended"
  | "resuming"
  | "deleting"
  | "deleted"
  | "error"
  | (string & {});

export interface Machine {
  id: string;
  name?: string | null;
  state: MachineState;
  free?: boolean;
  autoSuspendAfterSeconds?: number | null;
  maxRunMinutes?: number | null;
  cooldownUntil?: string | null;
  autoSuspendedAt?: string | null;
  runStartedAt?: string | null;
  updatedAt?: string | null;
}

export interface MachineStatus {
  id: string;
  name: string | null;
  state: MachineState;
  free: boolean;
  autoSuspendAfterSeconds: number | null;
  maxRunMinutes: number | null;
  cooldownUntil: string | null;
  autoSuspendedAt: string | null;
  runStartedAt: string | null;
  updatedAt: string | null;
}

export type KeepaliveAction =
  "wake" | "resume" | "start" | "cycle" | "skip" | "get";

export interface KeepaliveErrorInfo {
  code?: string;
  message: string;
  status?: number;
  retryable?: boolean;
  retryAfterSeconds?: number;
  requestId?: string;
}

export type CycleStage =
  "suspend" | "suspend-wait" | "resume" | "resume-wait" | "done";

export interface KeepaliveResult {
  ok: boolean;
  action: KeepaliveAction;
  reason: string;
  state?: MachineState | null;
  status?: number;
  cooldownUntil?: string | null;
  operationId?: string | null;
  runAgeMinutes?: number | null;
  maxRunMinutes?: number | null;
  stage?: CycleStage;
  error?: KeepaliveErrorInfo | null;
}

export interface KeepaliveStatus {
  ok: boolean;
  checkedAt: string;
  machine: MachineStatus | null;
  error: KeepaliveErrorInfo | null;
}

export type FetchLike = (
  input: string | URL,
  init?: RequestInit,
) => Promise<Response>;

export interface KeepaliveConfig {
  apiKey: string;
  machineId: string;
  apiUrl?: string;
  bufferMinutes?: number;
  requestTimeoutMs?: number;
  pollIntervalMs?: number;
  cycleTimeoutMs?: number;
  fetch?: FetchLike;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export interface Keepalive {
  runOnce(): Promise<KeepaliveResult>;
  status(): Promise<KeepaliveStatus>;
  getMachine(): Promise<Machine>;
}
