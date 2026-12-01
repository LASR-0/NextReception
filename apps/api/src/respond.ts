import type { Response } from "express";
import type { z } from "zod";

// Sends a JSON response through its contract schema. Parsing drops any
// field the contract doesn't list, so nothing extra can leak, and a body
// that doesn't match becomes a logged 500 instead of a malformed response.
export function sendValid<Schema extends z.ZodType>(
  res: Response,
  schema: Schema,
  body: z.input<Schema>,
  status = 200,
): void {
  res.status(status).json(schema.parse(body));
}
