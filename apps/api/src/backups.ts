import type { BackupStatus } from "@nextreception/contract";
import { recordAudit } from "./audit.js";
import type { Database, DatabaseClient } from "./db.js";

// Backups (brief 4, G2; D88): one per person. Routing follows the chain
// when an email is sent, so a loop would only end in the fallback group:
// one is refused when it's set.

export interface BackupProblem {
  rule: "backup_not_found" | "backup_is_self" | "backup_loop";
  message: string;
}

const nameOf = (p: { firstName: string; lastName: string }) =>
  `${p.firstName} ${p.lastName}`;

export async function backupStatus(
  client: DatabaseClient,
  personId: number,
): Promise<BackupStatus | null> {
  const person = await client.person.findUnique({
    where: { id: personId },
    select: {
      isActive: true,
      backupPersonId: true,
      backupPerson: { select: { firstName: true, lastName: true } },
    },
  });
  if (person?.isActive !== true) return null;
  return {
    personId,
    backupPersonId: person.backupPersonId,
    backupName:
      person.backupPerson === null ? null : nameOf(person.backupPerson),
  };
}

export type SetBackupResult =
  | { ok: true; status: BackupStatus }
  | { ok: false; problem: BackupProblem }
  // No active person has the id.
  | { ok: false; problem: null };

export async function setBackup(
  db: Database,
  {
    personId,
    backupPersonId,
    by,
  }: { personId: number; backupPersonId: number; by: string },
): Promise<SetBackupResult> {
  return db.$transaction(async (tx): Promise<SetBackupResult> => {
    const person = await tx.person.findUnique({
      where: { id: personId },
      select: { isActive: true, firstName: true, lastName: true },
    });
    if (person?.isActive !== true) return { ok: false, problem: null };
    if (backupPersonId === personId) {
      return {
        ok: false,
        problem: {
          rule: "backup_is_self",
          message: "Someone can't be their own backup.",
        },
      };
    }
    const backup = await tx.person.findUnique({
      where: { id: backupPersonId },
      select: { isActive: true, firstName: true, lastName: true },
    });
    if (backup?.isActive !== true) {
      return {
        ok: false,
        problem: {
          rule: "backup_not_found",
          message: "There's no active person with that id.",
        },
      };
    }
    // Down the backup's own chain: back to this person is a loop.
    const seen = new Set<number>();
    let id: number | null = backupPersonId;
    while (id !== null && !seen.has(id)) {
      if (id === personId) {
        return {
          ok: false,
          problem: {
            rule: "backup_loop",
            message: `That makes a loop: ${nameOf(backup)}'s backups lead back to ${nameOf(person)}.`,
          },
        };
      }
      seen.add(id);
      id =
        (
          await tx.person.findUnique({
            where: { id },
            select: { backupPersonId: true },
          })
        )?.backupPersonId ?? null;
    }

    await tx.person.update({
      where: { id: personId },
      data: { backupPersonId },
    });
    await recordAudit(tx, {
      actor: by,
      action: "person.backup_set",
      entity: "Person",
      entityId: personId,
      summary: `Person ${String(personId)}'s backup set to person ${String(backupPersonId)}`,
      details: { backupPersonId },
    });
    const status = await backupStatus(tx, personId);
    if (status === null) throw new Error("The person was there a moment ago");
    return { ok: true, status };
  });
}

// Null: no active person has the id.
export async function removeBackup(
  db: Database,
  { personId, by }: { personId: number; by: string },
): Promise<BackupStatus | null> {
  return db.$transaction(async (tx) => {
    const { count } = await tx.person.updateMany({
      where: { id: personId, isActive: true, backupPersonId: { not: null } },
      data: { backupPersonId: null },
    });
    if (count > 0) {
      await recordAudit(tx, {
        actor: by,
        action: "person.backup_removed",
        entity: "Person",
        entityId: personId,
        summary: `Person ${String(personId)}'s backup removed`,
      });
    }
    return backupStatus(tx, personId);
  });
}
