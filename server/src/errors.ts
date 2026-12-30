import type { Context } from "hono";

export type ErrorCode =
  | "already_hatched"
  | "bad_request"
  | "conflict"
  | "cors_forbidden"
  | "internal_error"
  | "invalid_tribe"
  | "not_found"
  | "profile_required"
  | "rate_limited"
  | "tribe_locked"
  | "turnstile_failed"
  | "turnstile_unavailable"
  | "unauthorized";

export interface ErrorEnvelope {
  error: {
    code: ErrorCode;
    message: string;
  };
}

export function errorEnvelope(code: ErrorCode, message: string): ErrorEnvelope {
  return { error: { code, message } };
}

export function errorResponse(
  c: Context,
  status: 400 | 401 | 403 | 404 | 409 | 429 | 500 | 503,
  code: ErrorCode,
  message: string,
): Response {
  return c.json(errorEnvelope(code, message), status);
}
