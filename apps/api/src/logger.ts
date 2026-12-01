import { AsyncLocalStorage } from "node:async_hooks";

// Structured logs: one JSON object per line on stdout, which Docker collects
// and rotates. Every line inside a request carries its request id, so a
// person's error report and the server's lines for it can be matched up.
//
// Only what a call names is logged, and only as plain values (string,
// number, boolean, null), so a request body, a header bag or a whole object
// can't be dumped by accident. Never log the HRT key, mobile numbers or
// anything a visitor types. As a backstop, values under names that look
// sensitive are replaced.

export const LOG_LEVELS = ["debug", "info", "warn", "error"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

export type LogValue = string | number | boolean | null;
export type LogFields = Readonly<Record<string, LogValue>>;

// Plain functions, not methods: they don't use `this`, so they can be passed
// around (`const log = logger.info`).
export interface Logger {
  debug: (msg: string, fields?: LogFields) => void;
  info: (msg: string, fields?: LogFields) => void;
  warn: (msg: string, fields?: LogFields) => void;
  error: (msg: string, fields?: LogFields) => void;
}

const requestContext = new AsyncLocalStorage<{ requestId: string }>();

// Runs fn with requestId attached to every line logged inside it, including
// from awaited work it starts.
export function runWithRequestId<T>(requestId: string, fn: () => T): T {
  return requestContext.run({ requestId }, fn);
}

const SENSITIVE_NAME =
  /authori[sz]ation|cookie|password|secret|token|api.?key|mobile|phone/i;

// Fields every line has; a call can't overwrite them.
const RESERVED = new Set(["time", "level", "msg", "requestId"]);

export function createLogger({
  level,
  write = (line) => {
    process.stdout.write(line);
  },
}: {
  level: LogLevel;
  write?: (line: string) => void;
}): Logger {
  const threshold = LOG_LEVELS.indexOf(level);

  const at =
    (lineLevel: LogLevel) =>
    (msg: string, fields: LogFields = {}) => {
      if (LOG_LEVELS.indexOf(lineLevel) < threshold) return;

      const entry: Record<string, LogValue> = {
        time: new Date().toISOString(),
        level: lineLevel,
        msg,
      };
      const requestId = requestContext.getStore()?.requestId;
      if (requestId !== undefined) entry.requestId = requestId;

      for (const [name, value] of Object.entries(fields)) {
        if (RESERVED.has(name)) continue;
        // The types allow only plain values; checking the value as unknown
        // also catches an object smuggled in with a cast.
        const raw: unknown = value;
        entry[name] = SENSITIVE_NAME.test(name)
          ? "[removed]"
          : typeof raw === "object" && raw !== null
            ? "[not logged: object]"
            : value;
      }
      write(`${JSON.stringify(entry)}\n`);
    };

  return {
    debug: at("debug"),
    info: at("info"),
    warn: at("warn"),
    error: at("error"),
  };
}

// The fields for an unexpected error. The stack stays in the server's logs;
// it never reaches a client.
export function errorFields(error: unknown): LogFields {
  if (error instanceof Error) {
    return {
      errorName: error.name,
      errorMessage: error.message,
      stack: error.stack ?? null,
    };
  }
  return {
    errorMessage: typeof error === "string" ? error : "non-Error value thrown",
  };
}
