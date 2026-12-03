import { InstaboxApiError } from "./errors";
import type { FetchLike, Machine, MachineState } from "./types";

export interface InstaboxClientConfig {
  apiKey: string;
  machineId: string;
  apiUrl: string;
  requestTimeoutMs: number;
  fetch: FetchLike;
}

export interface ActionResponse {
  status: number;
  body: Record<string, unknown> | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function readRetryAfter(response: Response): number | undefined {
  const header = response.headers.get("retry-after");
  if (!header) {
    return undefined;
  }

  const value = Number(header);
  return Number.isFinite(value) ? value : undefined;
}

function readApiError(body: unknown, response: Response): InstaboxApiError {
  const record = isRecord(body) ? body : {};
  const nested = isRecord(record.error) ? record.error : record;
  const code = typeof nested.code === "string" ? nested.code : undefined;
  const message =
    typeof nested.message === "string" && nested.message.length > 0
      ? nested.message
      : `Instabox request failed with HTTP ${response.status}`;
  const retryable =
    typeof nested.retryable === "boolean" ? nested.retryable : undefined;
  const retryAfterSeconds =
    typeof nested.retryAfterSeconds === "number" &&
    Number.isFinite(nested.retryAfterSeconds)
      ? nested.retryAfterSeconds
      : readRetryAfter(response);
  const requestId =
    typeof nested.requestId === "string" ? nested.requestId : undefined;

  return new InstaboxApiError(message, {
    status: response.status,
    ...(code ? { code } : {}),
    ...(retryable !== undefined ? { retryable } : {}),
    ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
    ...(requestId ? { requestId } : {}),
  });
}

function parseMachine(body: unknown, fallbackId: string): Machine {
  if (!isRecord(body) || typeof body.state !== "string") {
    throw new InstaboxApiError(
      "Instabox returned an invalid machine response",
      { status: 200 },
    );
  }

  return {
    id:
      typeof body.id === "string" && body.id.length > 0 ? body.id : fallbackId,
    name: stringOrNull(body.name),
    state: body.state as MachineState,
    free: body.free === true,
    autoSuspendAfterSeconds: numberOrNull(body.autoSuspendAfterSeconds),
    maxRunMinutes: numberOrNull(body.maxRunMinutes),
    cooldownUntil: stringOrNull(body.cooldownUntil),
    autoSuspendedAt: stringOrNull(body.autoSuspendedAt),
    runStartedAt: stringOrNull(body.runStartedAt),
    updatedAt: stringOrNull(body.updatedAt),
  };
}

async function readBody(response: Response): Promise<unknown> {
  const text = await response.text();

  if (!text) {
    return null;
  }

  try {
    return JSON.parse(text);
  } catch {
    return { raw: text.slice(0, 500) };
  }
}

function randomId(): string {
  const cryptoApi = globalThis.crypto as Crypto | undefined;

  if (cryptoApi && typeof cryptoApi.randomUUID === "function") {
    return cryptoApi.randomUUID();
  }

  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export class InstaboxClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly machineId: string;
  private readonly requestTimeoutMs: number;
  private readonly fetchImpl: FetchLike;

  constructor(config: InstaboxClientConfig) {
    this.baseUrl = `${config.apiUrl}/v1/machines/${encodeURIComponent(config.machineId)}`;
    this.apiKey = config.apiKey;
    this.machineId = config.machineId;
    this.requestTimeoutMs = config.requestTimeoutMs;
    this.fetchImpl = config.fetch;
  }

  private async request(
    path: string,
    init: RequestInit = {},
  ): Promise<{ response: Response; body: unknown }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.requestTimeoutMs);
    const headers = new Headers(init.headers);
    headers.set("X-API-Key", this.apiKey);

    if (!headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }

    try {
      const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        ...init,
        headers,
        signal: controller.signal,
      });
      const body = await readBody(response);

      if (!response.ok) {
        throw readApiError(body, response);
      }

      return { response, body };
    } catch (error) {
      if (error instanceof InstaboxApiError) {
        throw error;
      }

      if (controller.signal.aborted) {
        throw new InstaboxApiError(
          `Instabox request timed out after ${this.requestTimeoutMs}ms`,
          {
            status: 0,
            code: "timeout",
            retryable: true,
          },
        );
      }

      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  async getMachine(): Promise<Machine> {
    const { body } = await this.request("", { method: "GET" });
    return parseMachine(body, this.machineId);
  }

  async postAction(
    action: "wake" | "resume" | "start" | "suspend",
  ): Promise<ActionResponse> {
    const headers: Record<string, string> = {};

    if (action !== "wake") {
      headers["Idempotency-Key"] = randomId();
    }

    const { response, body } = await this.request(`/${action}`, {
      method: "POST",
      headers,
    });

    return {
      status: response.status,
      body: isRecord(body) ? body : null,
    };
  }
}
