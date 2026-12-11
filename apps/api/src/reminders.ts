import type { Database, DatabaseClient } from "./db.js";
import type { Logger } from "./logger.js";
import { siteClock } from "./publish.js";

// The daily reminder (brief 4, F3; D100): at a site's reminder time, one
// email to each person responsible for a visitor still signed in there,
// listing them, each with Sign out and Set when they'll leave. None when
// the site has no reminder time; never for deliveries, which aren't signed
// in.
//
// Responsible (D96): whoever claimed the visit; until someone does,
// everyone it was sent to. A visit from before NextReception sent emails
// has neither, so no reminder.
//
// It needs no record of its own: the reminder lists only visitors who
// signed in before the reminder time, and each reminder is dated at that
// time. So the first tick after it (within REMINDER_GRACE_MS, in case the
// API was down) queues them, and later ticks see they're queued; if
// nobody was signed in, nobody can be later either. The email is built
// when it's sent, from the visits still signed in then; if they've all
// left, it isn't sent (SKIPPED).

export const REMINDER_GRACE_MS = 60 * 60 * 1000;

// Today's reminder moment at a site, in its zone.
function reminderMoment(time: string, timeZone: string, now: Date): Date {
  const [hour, minute] = time.split(":").map(Number);
  return new Date(
    Temporal.Instant.fromEpochMilliseconds(now.getTime())
      .toZonedDateTimeISO(timeZone)
      .startOfDay()
      .with({ hour, minute }).epochMilliseconds,
  );
}

// A person's address as routing has it: the override, else HRT's rule;
// null when it isn't one.
const addressOf = (person: {
  emailOverride: string | null;
  derivedEmail: string;
}) => {
  const email = (person.emailOverride ?? person.derivedEmail)
    .trim()
    .toLowerCase();
  return email.includes("@") ? email : null;
};

// The visits a person is responsible for (D96), as a Prisma filter.
export const responsibleFor = (personId: number) => ({
  OR: [
    { claimedByPersonId: personId },
    {
      claimedByPersonId: null,
      notifications: { some: { kind: "ARRIVAL" as const, personId } },
    },
  ],
});

// Queues today's reminders for each site whose time has come. Returns how
// many were queued.
export async function queueReminders(db: Database, now: Date): Promise<number> {
  let queued = 0;
  const sites = await db.site.findMany({ select: { id: true } });
  for (const { id: siteId } of sites) {
    const clock = await siteClock(db, siteId);
    if (clock.signOutReminderAt === null) continue;
    const moment = reminderMoment(clock.signOutReminderAt, clock.timezone, now);
    const since = now.getTime() - moment.getTime();
    if (since < 0 || since >= REMINDER_GRACE_MS) continue;

    queued += await db.$transaction(async (tx) => {
      const already = await tx.notification.count({
        where: {
          kind: "SIGN_OUT_REMINDER",
          siteId,
          createdAt: { gte: moment },
        },
      });
      if (already > 0) return 0;
      const people = await responsiblePeople(tx, siteId, moment);
      await tx.notification.createMany({
        data: people.map((person) => ({
          kind: "SIGN_OUT_REMINDER" as const,
          siteId,
          personId: person.id,
          toEmail: person.email,
          createdAt: moment,
          nextAttemptAt: now,
        })),
      });
      return people.length;
    });
  }
  return queued;
}

// Everyone responsible for a visitor at the site still signed in who
// signed in before the moment, once each, with their address.
async function responsiblePeople(
  client: DatabaseClient,
  siteId: number,
  moment: Date,
): Promise<{ id: number; email: string }[]> {
  const visits = await client.visit.findMany({
    where: { siteId, status: "SIGNED_IN", signedInAt: { lt: moment } },
    select: {
      claimedByPersonId: true,
      notifications: {
        where: { kind: "ARRIVAL" },
        select: { personId: true },
      },
    },
  });
  const ids = new Set<number>();
  for (const visit of visits) {
    if (visit.claimedByPersonId !== null) {
      ids.add(visit.claimedByPersonId);
      continue;
    }
    for (const { personId } of visit.notifications) {
      if (personId !== null) ids.add(personId);
    }
  }
  const people = await client.person.findMany({
    where: { id: { in: [...ids] }, isActive: true },
    orderBy: { id: "asc" },
    select: { id: true, emailOverride: true, derivedEmail: true },
  });
  return people.flatMap((person) => {
    const email = addressOf(person);
    return email === null ? [] : [{ id: person.id, email }];
  });
}

export function reminderTask(
  db: Database,
  logger: Logger,
  onQueued: () => void,
) {
  return {
    name: "sign_out_reminders",
    run: async (now: Date) => {
      const queued = await queueReminders(db, now);
      if (queued > 0) {
        logger.info("Sign-out reminders queued", { count: queued });
        onQueued();
      }
    },
  };
}
