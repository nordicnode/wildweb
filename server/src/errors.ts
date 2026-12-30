import type { Context } from "hono";

export type ErrorCode =
  | "bad_request"
  | "cors_forbidden"
  | "internal_error"
  | "not_found"
  | "rate_limited"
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
  status: 400 | 401 | 403 | 404 | 429 | 500 | 503,
  code: ErrorCode,
  message: string,
): Response {
  return c.json(errorEnvelope(code, message), status);
}
