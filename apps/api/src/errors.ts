import type {
  ErrorCode,
  ErrorDetail,
  ErrorResponse,
} from "@nextreception/contract";
import type { ErrorRequestHandler } from "express";
import { type Logger, errorFields, runWithRequestId } from "./logger.js";

// One error shape for every failure (see the contract's ErrorResponse). The
// status follows from the code, and the message is ours, written for people:
// nothing from an exception, a library or a stack trace reaches the client.

const STATUS: Record<ErrorCode, number> = {
  bad_request: 400,
  unauthenticated: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  payload_too_large: 413,
  unsupported_media_type: 415,
  too_many_requests: 429,
  internal_error: 500,
};

const MESSAGE: Record<ErrorCode, string> = {
  bad_request: "The request couldn't be read.",
  unauthenticated: "You need to be signed in.",
  forbidden: "You don't have permission to do that.",
  not_found: "There's nothing here.",
  conflict: "Something else is already in progress. Try again shortly.",
  payload_too_large: "The request is too large.",
  unsupported_media_type: "Requests must send uncompressed JSON.",
  too_many_requests: "Too many requests. Wait a moment and try again.",
  internal_error: "Something went wrong on the server.",
};

// details: for a refused request body, every problem found (parse-body.ts).
export class HttpError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly details: ErrorDetail[] | undefined;

  constructor(
    code: ErrorCode,
    message: string = MESSAGE[code],
    details?: ErrorDetail[],
  ) {
    super(message);
    this.name = "HttpError";
    this.code = code;
    this.status = STATUS[code];
    this.details = details;
  }
}

// Express's body parser reports client mistakes as errors with a 4xx status
// (too large, bad JSON, unsupported encoding). Anything else is ours: a 500.
export function toHttpError(error: unknown): HttpError {
  if (error instanceof HttpError) return error;

  const status =
    typeof error === "object" && error !== null && "status" in error
      ? error.status
      : undefined;
  if (typeof status === "number" && status >= 400 && status < 500) {
    if (status === 404) return new HttpError("not_found");
    if (status === 413) return new HttpError("payload_too_large");
    if (status === 415) return new HttpError("unsupported_media_type");
    return new HttpError("bad_request");
  }
  return new HttpError("internal_error");
}

// onServerError is told of each 500, for the repeated-errors alert
// (error-alert.ts).
export function createErrorHandler(
  logger: Logger,
  onServerError: () => void = () => undefined,
): ErrorRequestHandler {
  return (error, _req, res, next) => {
    const { code, status, message, details } = toHttpError(error);

    // A client mistake shows in the request's own log line. A server fault
    // is logged here with its real cause, which the client never sees.
    if (code === "internal_error") {
      runWithRequestId(res.locals.requestId, () => {
        logger.error("Request failed", errorFields(error));
      });
      onServerError();
    }

    // Too late to send our shape; Express closes the connection.
    if (res.headersSent) {
      next(error);
      return;
    }
    const body: ErrorResponse = {
      error: {
        code,
        message,
        requestId: res.locals.requestId,
        ...(details === undefined ? {} : { details }),
      },
    };
    res.status(status).json(body);
  };
}
