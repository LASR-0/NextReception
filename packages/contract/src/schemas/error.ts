import { z } from "zod";

// Every failure from the API has this shape, whatever went wrong. The message
// is written for people and is safe to show; it never carries a stack trace
// or an internal detail. The request id ties it to the server's log lines.

export const ErrorCode = z
  .enum([
    "bad_request",
    "unauthenticated",
    "forbidden",
    "not_found",
    "conflict",
    "payload_too_large",
    "unsupported_media_type",
    "internal_error",
  ])
  .meta({ id: "ErrorCode" });
export type ErrorCode = z.infer<typeof ErrorCode>;

export const ErrorResponse = z
  .object({
    error: z.object({
      code: ErrorCode,
      message: z.string(),
      requestId: z.string(),
    }),
  })
  .meta({ id: "ErrorResponse" });
export type ErrorResponse = z.infer<typeof ErrorResponse>;
