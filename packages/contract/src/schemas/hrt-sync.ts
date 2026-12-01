import { z } from "zod";

// GET and POST /api/hrt-sync: whether the HRT sync is running, and how its
// last run went. The last run comes from the audit log, so it survives a
// restart.
export const HrtSyncStatus = z
  .object({
    running: z.boolean(),
    runningSince: z.iso.datetime().nullable(),
    lastSucceededAt: z.iso
      .datetime()
      .nullable()
      .describe("When a sync last succeeded; null if none has"),
    lastRun: z
      .object({
        at: z.iso.datetime(),
        succeeded: z.boolean(),
        by: z
          .string()
          .describe(
            'Who started it: a staff email, or "system" for the schedule',
          ),
        summary: z
          .string()
          .describe("What it did or why it failed, written for people"),
      })
      .nullable(),
  })
  .meta({ id: "HrtSyncStatus" });
export type HrtSyncStatus = z.infer<typeof HrtSyncStatus>;
