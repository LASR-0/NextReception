import type { PersonEmail } from "@nextreception/contract";
import { recordAudit } from "./audit.js";
import type { Database, DatabaseClient } from "./db.js";

// Email overrides (brief 4, G3), for admins: an address that replaces the
// one HRT's rule makes, where that's wrong. Routing, claims and reminders
// all use the override when there is one. HRT's sync never changes it.

const effective = (p: { emailOverride: string | null; derivedEmail: string }) =>
  (p.emailOverride ?? p.derivedEmail).trim().toLowerCase();

export async function personEmail(
  client: DatabaseClient,
  personId: number,
): Promise<PersonEmail | null> {
  const person = await client.person.findUnique({
    where: { id: personId },
    select: { isActive: true, derivedEmail: true, emailOverride: true },
  });
  if (person?.isActive !== true) return null;
  return {
    personId,
    derivedEmail: person.derivedEmail,
    emailOverride: person.emailOverride,
    email: effective(person),
  };
}

export type SetOverrideResult =
  | { ok: true; email: PersonEmail }
  // Another active person already has the address.
  | { ok: false; inUse: true }
  // No active person has the id.
  | { ok: false; inUse: false };

// Sets someone's override; one equal to their derived address clears it,
// as it would change nothing.
export async function setEmailOverride(
  db: Database,
  { personId, address, by }: { personId: number; address: string; by: string },
): Promise<SetOverrideResult> {
  const wanted = address.trim().toLowerCase();
  return db.$transaction(async (tx): Promise<SetOverrideResult> => {
    const person = await tx.person.findUnique({
      where: { id: personId },
      select: { isActive: true, derivedEmail: true },
    });
    if (person?.isActive !== true) return { ok: false, inUse: false };
    const others = await tx.person.findMany({
      where: {
        id: { not: personId },
        isActive: true,
        OR: [{ derivedEmail: wanted }, { emailOverride: { not: null } }],
      },
      select: { derivedEmail: true, emailOverride: true },
    });
    if (others.some((other) => effective(other) === wanted)) {
      return { ok: false, inUse: true };
    }
    const emailOverride =
      wanted === person.derivedEmail.trim().toLowerCase() ? null : wanted;
    await tx.person.update({
      where: { id: personId },
      data: { emailOverride },
    });
    await recordAudit(tx, {
      actor: by,
      action:
        emailOverride === null
          ? "person.email_override_cleared"
          : "person.email_override_set",
      entity: "Person",
      entityId: personId,
      summary:
        emailOverride === null
          ? `Person ${String(personId)}'s email override cleared`
          : `Person ${String(personId)}'s email override set`,
      ...(emailOverride === null ? {} : { details: { emailOverride } }),
    });
    const email = await personEmail(tx, personId);
    if (email === null) throw new Error("The person was there a moment ago");
    return { ok: true, email };
  });
}

// Null: no active person has the id.
export async function clearEmailOverride(
  db: Database,
  { personId, by }: { personId: number; by: string },
): Promise<PersonEmail | null> {
  return db.$transaction(async (tx) => {
    const { count } = await tx.person.updateMany({
      where: { id: personId, isActive: true, emailOverride: { not: null } },
      data: { emailOverride: null },
    });
    if (count > 0) {
      await recordAudit(tx, {
        actor: by,
        action: "person.email_override_cleared",
        entity: "Person",
        entityId: personId,
        summary: `Person ${String(personId)}'s email override cleared`,
      });
    }
    return personEmail(tx, personId);
  });
}
