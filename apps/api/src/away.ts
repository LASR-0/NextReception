import { AWAY_DAYS_AHEAD, type AwayStatus } from "@nextreception/contract";
import { recordAudit } from "./audit.js";
import type { Database, DatabaseClient } from "./db.js";
import { dayIn } from "./routing.js";

// Away periods (brief 4, G1; D91): whole days, first to last inclusive, in
// the person's own site's zone, ending on their own. One per person:
// setting one replaces any other. While someone is away, routing passes
// them by for their backup (routing.ts reads the same row).

export interface AwayProblem {
  path: "firstDay" | "lastDay";
  rule: "away_in_past" | "last_before_first" | "too_far_ahead";
  message: string;
}

// The person's today, in their site's zone.
export async function todayFor(
  client: DatabaseClient,
  personId: number,
  now: Date,
): Promise<string | null> {
  const person = await client.person.findUnique({
    where: { id: personId },
    select: { isActive: true, location: { select: { timezone: true } } },
  });
  if (person?.isActive !== true) return null;
  return dayIn(person.location.timezone, now);
}

export const addDays = (day: string, days: number): string =>
  Temporal.PlainDate.from(day).add({ days }).toString();

export function awayProblem(
  firstDay: string,
  lastDay: string,
  today: string,
): AwayProblem | null {
  if (firstDay < today) {
    return {
      path: "firstDay",
      rule: "away_in_past",
      message: "An away period starts today or later.",
    };
  }
  if (lastDay < firstDay) {
    return {
      path: "lastDay",
      rule: "last_before_first",
      message: "The last day away can't be before the first.",
    };
  }
  if (lastDay > addDays(today, AWAY_DAYS_AHEAD)) {
    return {
      path: "lastDay",
      rule: "too_far_ahead",
      message: `The last day away can be at most ${String(AWAY_DAYS_AHEAD)} days from today.`,
    };
  }
  return null;
}

// A person's away period, unless it has ended.
export async function awayStatus(
  client: DatabaseClient,
  personId: number,
  today: string,
): Promise<AwayStatus> {
  const row = await client.awayPeriod.findUnique({
    where: { personId },
    select: { firstDay: true, lastDay: true, setVia: true, setBy: true },
  });
  return {
    personId,
    away: row === null || row.lastDay < today ? null : row,
  };
}

export type SetAwayResult =
  | { ok: true; status: AwayStatus }
  | { ok: false; problem: AwayProblem }
  | { ok: false; problem: null };

// Sets someone's away period, replacing any other, with an audit event.
// Not ok with no problem: no active person has that id.
export async function setAway(
  db: Database | DatabaseClient,
  {
    personId,
    firstDay,
    lastDay,
    setVia,
    setBy,
    now,
  }: {
    personId: number;
    firstDay: string;
    lastDay: string;
    setVia: "DASHBOARD" | "EMAIL_LINK";
    setBy: string;
    now: Date;
  },
): Promise<SetAwayResult> {
  const today = await todayFor(db, personId, now);
  if (today === null) return { ok: false, problem: null };
  const problem = awayProblem(firstDay, lastDay, today);
  if (problem !== null) return { ok: false, problem };
  const write = async (tx: DatabaseClient) => {
    const data = { firstDay, lastDay, setVia, setBy, createdAt: now };
    await tx.awayPeriod.upsert({
      where: { personId },
      create: { personId, ...data },
      update: data,
    });
    await recordAudit(tx, {
      actor: setBy,
      action: "person.away_set",
      entity: "Person",
      entityId: personId,
      summary: `Person ${String(personId)} set away from ${firstDay} to ${lastDay}`,
      details: { firstDay, lastDay, setVia },
    });
    return awayStatus(tx, personId, today);
  };
  const status =
    "$transaction" in db ? await db.$transaction(write) : await write(db);
  return { ok: true, status };
}

// Ends someone's away period now (or a coming one), with an audit event if
// there was one. Null: no active person has that id.
export async function endAway(
  db: Database,
  { personId, by, now }: { personId: number; by: string; now: Date },
): Promise<AwayStatus | null> {
  const today = await todayFor(db, personId, now);
  if (today === null) return null;
  return db.$transaction(async (tx) => {
    const { count } = await tx.awayPeriod.deleteMany({
      where: { personId, lastDay: { gte: today } },
    });
    if (count > 0) {
      await recordAudit(tx, {
        actor: by,
        action: "person.away_ended",
        entity: "Person",
        entityId: personId,
        summary: `Person ${String(personId)}'s away period ended`,
      });
    }
    return awayStatus(tx, personId, today);
  });
}
