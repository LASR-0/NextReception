import { z } from "zod";

// Backups (brief 4, G2; D88): one per person, told in their place when they
// can't be (away, inactive in HRT, no address), and so on down the chain.
// A backup that would make a loop is refused. Anyone sets their own;
// admins set anyone's. NextReception's own: HRT's sync never changes it.

export const BackupStatus = z
  .object({
    personId: z.number().int(),
    backupPersonId: z
      .number()
      .int()
      .nullable()
      .describe("Their backup; null for none"),
    backupName: z
      .string()
      .nullable()
      .describe("The backup's name, as HRT has it"),
  })
  .meta({ id: "BackupStatus" });
export type BackupStatus = z.infer<typeof BackupStatus>;

export const SetBackupRequest = z
  .strictObject({
    backupPersonId: z
      .number()
      .int()
      .positive()
      .describe(
        "An active person, not themselves, whose chain doesn't lead back",
      ),
  })
  .meta({ id: "SetBackupRequest" });
export type SetBackupRequest = z.infer<typeof SetBackupRequest>;
