import { createKeepalive } from "../core/keepalive";
import { toErrorInfo } from "../core/errors";
import type { FetchLike, KeepaliveConfig } from "../core/types";

export interface CloudflareEnv {
  INSTABOX_API_KEY?: string;
  INSTABOX_MACHINE_ID?: string;
  INSTABOX_API_URL?: string;
  MAX_RUN_BUFFER_MINUTES?: string;
  STATUS_TOKEN?: string;
}

export interface ScheduledController {
  cron: string;
  scheduledTime: number;
}

export interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException?(): void;
}

export interface CloudflareOptions {
  /** Used by the status endpoint; falls back to `env.STATUS_TOKEN`. */
  statusToken?: string;
  /** Optional metadata included in `/status` responses. */
  workerName?: string;
  /** Optional cron metadata included in `/status` responses. */
  cron?: string;
  /** Rethrow scheduled errors so Cloudflare records them. Defaults to true. */
  throwOnError?: boolean;
  /** Injection point for tests and custom runtimes. */
  fetch?: FetchLike;
}

export interface CloudflareWorker {
  scheduled(
    controller: ScheduledController,
    env: CloudflareEnv,
    context?: ExecutionContext,
  ): Promise<void>;
  fetch(
    request: Request,
    env: CloudflareEnv,
    context?: ExecutionContext,
  ): Promise<Response>;
}

function configFromEnv(
  env: CloudflareEnv,
  fetchImpl?: FetchLike,
): KeepaliveConfig {
  const buffer = env.MAX_RUN_BUFFER_MINUTES?.trim();

  return {
    apiKey: env.INSTABOX_API_KEY ?? "",
    machineId: env.INSTABOX_MACHINE_ID ?? "",
    ...(env.INSTABOX_API_URL ? { apiUrl: env.INSTABOX_API_URL } : {}),
    ...(buffer ? { bufferMinutes: Number(buffer) } : {}),
    ...(fetchImpl ? { fetch: fetchImpl } : {}),
  };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

export function createScheduledHandler(
  options: CloudflareOptions = {},
): CloudflareWorker["scheduled"] {
  return async (controller, env) => {
    try {
      const keepalive = createKeepalive(configFromEnv(env, options.fetch));
      const result = await keepalive.runOnce();

      console.log(
        JSON.stringify({
          event: "instabox-24-hours",
          cron: controller.cron,
          ...result,
        }),
      );
    } catch (error) {
      console.error(
        JSON.stringify({
          event: "instabox-24-hours",
          cron: controller.cron,
          error: toErrorInfo(error),
        }),
      );

      if (options.throwOnError !== false) {
        throw error;
      }
    }
  };
}

export function createStatusHandler(
  options: CloudflareOptions = {},
): CloudflareWorker["fetch"] {
  return async (request, env) => {
    const url = new URL(request.url);

    if (url.pathname !== "/status") {
      return json({ error: "not found" }, 404);
    }

    const token = options.statusToken ?? env.STATUS_TOKEN;
    if (!token) {
      return json({ error: "not found" }, 404);
    }

    if (request.headers.get("authorization") !== `Bearer ${token}`) {
      return json({ error: "unauthorized" }, 401);
    }

    try {
      const keepalive = createKeepalive(configFromEnv(env, options.fetch));
      const status = await keepalive.status();

      return json(
        {
          ...status,
          ...(options.workerName ? { worker: options.workerName } : {}),
          ...(options.cron ? { cron: options.cron } : {}),
        },
        status.ok ? 200 : 502,
      );
    } catch (error) {
      return json(
        {
          ok: false,
          checkedAt: new Date().toISOString(),
          machine: null,
          error: toErrorInfo(error),
        },
        500,
      );
    }
  };
}

export function createCloudflareWorker(
  options: CloudflareOptions = {},
): CloudflareWorker {
  return {
    scheduled: createScheduledHandler(options),
    fetch: createStatusHandler(options),
  };
}
