import type { KeepaliveErrorInfo } from "./types";

export class KeepaliveConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "KeepaliveConfigError";
  }
}

export interface InstaboxApiErrorOptions {
  status: number;
  code?: string;
  retryable?: boolean;
  retryAfterSeconds?: number;
  requestId?: string;
}

export class InstaboxApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly retryable?: boolean;
  readonly retryAfterSeconds?: number;
  readonly requestId?: string;

  constructor(message: string, options: InstaboxApiErrorOptions) {
    super(message);
    this.name = "InstaboxApiError";
    this.status = options.status;
    this.code = options.code;
    this.retryable = options.retryable;
    this.retryAfterSeconds = options.retryAfterSeconds;
    this.requestId = options.requestId;
  }
}

export function toErrorInfo(error: unknown): KeepaliveErrorInfo {
  if (error instanceof InstaboxApiError) {
    return {
      ...(error.code ? { code: error.code } : {}),
      message: error.message.slice(0, 1000),
      status: error.status,
      ...(error.retryable !== undefined ? { retryable: error.retryable } : {}),
      ...(error.retryAfterSeconds !== undefined
        ? { retryAfterSeconds: error.retryAfterSeconds }
        : {}),
      ...(error.requestId ? { requestId: error.requestId } : {}),
    };
  }

  if (error instanceof Error) {
    return { message: error.message.slice(0, 1000) };
  }

  return { message: String(error).slice(0, 1000) };
}
