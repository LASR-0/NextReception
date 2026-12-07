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
    "too_many_requests",
    "internal_error",
  ])
  .meta({ id: "ErrorCode" });
export type ErrorCode = z.infer<typeof ErrorCode>;

// One problem with a request: where it is and which rule it breaks, so a page
// can mark the field (decided 3 Dec, brief 2's commit map, question 2).
export const ErrorDetail = z
  .object({
    path: z
      .string()
      .describe(
        'Where in the request body, e.g. "fields[2].options"; empty for the whole body',
      ),
    rule: z
      .string()
      .describe(
        'Which rule it breaks, a stable name, e.g. "required" or "choice_needs_two_options"',
      ),
  })
  .meta({ id: "ErrorDetail" });
export type ErrorDetail = z.infer<typeof ErrorDetail>;

export const ErrorResponse = z
  .object({
    error: z.object({
      code: ErrorCode,
      message: z.string(),
      requestId: z.string(),
      details: z
        .array(ErrorDetail)
        .optional()
        .describe(
          "For a refused request body: every problem found. The message describes the first",
        ),
    }),
  })
  .meta({ id: "ErrorResponse" });
export type ErrorResponse = z.infer<typeof ErrorResponse>;
