import { recordAudit } from "./audit.js";
import type { DatabaseClient } from "./db.js";

// Claiming a visit (brief 4, D3): someone says they're looking after the
// visitor. The first claim wins, as a claim is a promise to go down; once
// claimed, the claimer alone is responsible for the visit (D96). Everyone
// else told of the arrival is emailed that it's handled, in the same
// transaction, so a claim that commits always tells them.

export const VISIT_SIGNED_OUT =
  "The visitor has signed out, so there's nothing to claim.";

export type ClaimResult =
  | { outcome: "claimed"; siteId: number }
  // Claimed before, by them or someone else.
  | { outcome: "already"; byPersonId: number }
  | { outcome: "signedOut" }
  | { outcome: "noVisit" };

export interface ClaimRequest {
  visitId: number;
  personId: number;
  // Who did it, for the audit: their email.
  actor: string;
  via: "HOST_LINK" | "DASHBOARD";
  now: Date;
}

// Call inside a transaction.
export async function claimVisit(
  tx: DatabaseClient,
  { visitId, personId, actor, via, now }: ClaimRequest,
): Promise<ClaimResult> {
  const { count } = await tx.visit.updateMany({
    where: {
      id: visitId,
      claimedByPersonId: null,
      status: { not: "SIGNED_OUT" },
    },
    data: { claimedByPersonId: personId, claimedAt: now },
  });
  const visit = await tx.visit.findUnique({
    where: { id: visitId },
    select: { siteId: true, claimedByPersonId: true },
  });
  if (visit === null) return { outcome: "noVisit" };
  if (count === 0) {
    return visit.claimedByPersonId === null
      ? { outcome: "signedOut" }
      : { outcome: "already", byPersonId: visit.claimedByPersonId };
  }

  await recordAudit(tx, {
    actor,
    action: "visit.claimed",
    entity: "Visit",
    entityId: visitId,
    summary: `Visit ${String(visitId)} claimed ${
      via === "HOST_LINK" ? "from a link in an email" : "from the dashboard"
    }`,
    details: { siteId: visit.siteId, personId, via },
  });

  // Each other person told of the arrival, once, at the address they were
  // told at.
  const told = await tx.notification.findMany({
    where: { visitId, kind: "ARRIVAL", personId: { not: personId } },
    orderBy: { id: "asc" },
    select: { personId: true, toEmail: true },
  });
  const others = new Map<number, string>();
  for (const { personId: otherId, toEmail } of told) {
    if (otherId !== null && !others.has(otherId)) others.set(otherId, toEmail);
  }
  await tx.notification.createMany({
    data: [...others].map(([otherId, toEmail]) => ({
      kind: "HANDLED_BY_OTHER" as const,
      visitId,
      personId: otherId,
      toEmail,
      createdAt: now,
      nextAttemptAt: now,
    })),
  });
  return { outcome: "claimed", siteId: visit.siteId };
}

// The active HRT person a staff member is, by their email: the dashboard's
// override, else HRT's rule, as everywhere else. Null when none is.
export async function personForEmail(
  client: DatabaseClient,
  email: string,
): Promise<number | null> {
  const wanted = email.trim().toLowerCase();
  const candidates = await client.person.findMany({
    where: {
      isActive: true,
      OR: [{ derivedEmail: wanted }, { emailOverride: { not: null } }],
    },
    orderBy: { id: "asc" },
    select: { id: true, derivedEmail: true, emailOverride: true },
  });
  return (
    candidates.find(
      (p) =>
        (p.emailOverride ?? p.derivedEmail).trim().toLowerCase() === wanted,
    )?.id ?? null
  );
}
