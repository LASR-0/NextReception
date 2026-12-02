import { SYSTEM_ACTOR, recordAudit } from "../audit.js";
import type { Database } from "../db.js";
import type { Prisma } from "../generated/prisma/client.js";
import { type Logger, errorFields } from "../logger.js";
import { readSetting, readStateTimeZones, writeSetting } from "../settings.js";
import { type HrtClient, HrtError } from "./client.js";
import { type SyncPlan, SyncProblem, planSync } from "./plan.js";

// The HRT sync (brief 1, work package E). HRT is read first, outside any
// transaction, so a slow or failing HRT never holds the database. Then the
// plan (plan.ts) is written in one transaction, with its audit event and the
// last success time: a failure part-way leaves yesterday's data as it was,
// and its own audit event, recorded after the rollback, says why.
//
// Rows copied from HRT are updated in place by HRT id and never deleted; one
// HRT stops returning is made inactive. The dashboard's own fields
// (emailOverride, backupPersonId) are never written. "Updated" counts only
// real changes, so a second run in a row reports none.

export interface SyncCounts {
  added: number;
  updated: number;
  deactivated: number;
}

export interface SyncSummary {
  locations: SyncCounts;
  departments: SyncCounts;
  people: SyncCounts;
  managersAdded: number;
  managersRemoved: number;
  locationsSkipped: number;
  statesSkipped: string[];
  peopleSkipped: number;
  managersUnlinked: number;
  emailsCompared: number;
  emailsDiffering: number;
  durationMs: number;
}

export type SyncFailureReason = HrtError["reason"] | "bad_data" | "internal";

export type SyncOutcome =
  | { ok: true; summary: SyncSummary; finishedAt: Date }
  | {
      ok: false;
      reason: SyncFailureReason;
      message: string;
      finishedAt: Date;
    };

export interface SyncDependencies {
  db: Database;
  client: HrtClient;
  logger: Logger;
  now?: () => Date;
  // Who started it, for the audit log: a staff email, or "system".
  actor?: string;
  // Tests only: runs inside the transaction just before it commits.
  beforeCommit?: () => void;
}

// A long sync mustn't be cut off by Prisma's 5-second default.
const TRANSACTION = { maxWait: 10_000, timeout: 120_000 };

export async function runHrtSync({
  db,
  client,
  logger,
  now = () => new Date(),
  actor = SYSTEM_ACTOR,
  beforeCommit,
}: SyncDependencies): Promise<SyncOutcome> {
  const started = now();
  const elapsed = () => now().getTime() - started.getTime();

  try {
    const snapshot = await client.fetchSnapshot();
    const plan = planSync(snapshot, {
      emailDomain: await readSetting(db, "EMAIL_DOMAIN"),
      stateTimeZones: await readStateTimeZones(db),
      now: started,
    });

    const summary = await db.$transaction(async (tx) => {
      const counts = await apply(tx, plan, started);
      const result: SyncSummary = { ...counts, durationMs: elapsed() };
      await recordAudit(tx, {
        actor,
        action: "hrt.sync.succeeded",
        summary: describe(result),
        details: {
          ...flatten(result),
          statesSkipped: result.statesSkipped.join(", "),
        },
      });
      await writeSetting(
        tx,
        "HRT_LAST_SYNC_SUCCEEDED_AT",
        started.toISOString(),
        SYSTEM_ACTOR,
      );
      beforeCommit?.();
      return result;
    }, TRANSACTION);

    // Not an alert: the map leaves these states out on purpose (D40). The
    // line is there so a typo in the map can be spotted.
    if (summary.locationsSkipped > 0) {
      logger.warn("HRT locations skipped: their states aren't in the map", {
        locations: summary.locationsSkipped,
        states: summary.statesSkipped.join(", "),
      });
    }
    logger.info("HRT sync finished", flatten(summary));
    return { ok: true, summary, finishedAt: now() };
  } catch (error) {
    const { reason, message } = explain(error);
    // The alert job (see the runbook) watches for this marker: until email
    // exists, a failed sync reaches the admins through it.
    const alert = "hrt_sync_failed";
    if (reason === "internal") {
      logger.error("HRT sync failed", { alert, reason, ...errorFields(error) });
    } else {
      logger.error("HRT sync failed", { alert, reason, message });
    }
    try {
      await recordAudit(db, {
        actor,
        action: "hrt.sync.failed",
        summary:
          `The HRT sync failed, so nothing was changed. ${message}`.slice(
            0,
            500,
          ),
        details: { reason, durationMs: elapsed() },
      });
    } catch (auditError) {
      logger.error(
        "Couldn't record the failed HRT sync",
        errorFields(auditError),
      );
    }
    return { ok: false, reason, message, finishedAt: now() };
  }
}

function explain(error: unknown): {
  reason: SyncFailureReason;
  message: string;
} {
  if (error instanceof HrtError)
    return { reason: error.reason, message: error.message };
  if (error instanceof SyncProblem)
    return { reason: "bad_data", message: error.message };
  return {
    reason: "internal",
    message:
      "Something went wrong while saving. The server's log has the details.",
  };
}

const counts = (): SyncCounts => ({ added: 0, updated: 0, deactivated: 0 });

// Whether any of these fields differ between a stored row and its plan.
const differs = <T extends object>(row: T, planned: Partial<T>) =>
  (Object.keys(planned) as (keyof T)[]).some(
    (key) => row[key] !== planned[key],
  );

async function apply(
  tx: Prisma.TransactionClient,
  plan: SyncPlan,
  at: Date,
): Promise<Omit<SyncSummary, "durationMs">> {
  // Locations.
  const locations = counts();
  const storedLocations = new Map(
    (await tx.location.findMany()).map((row) => [row.hrtId, row]),
  );
  for (const planned of plan.locations) {
    const row = storedLocations.get(planned.hrtId);
    if (row === undefined) {
      await tx.location.create({ data: { ...planned, syncedAt: at } });
      locations.added += 1;
    } else if (differs(row, planned)) {
      await tx.location.update({ where: { id: row.id }, data: planned });
      locations.updated += 1;
    }
  }
  const locationSeen = new Set(plan.locations.map((l) => l.hrtId));
  locations.deactivated = await deactivateMissing(
    [...storedLocations.values()],
    locationSeen,
    (ids) =>
      tx.location.updateMany({
        where: { id: { in: ids } },
        data: { isActive: false },
      }),
  );
  await tx.location.updateMany({
    where: { hrtId: { in: [...locationSeen] } },
    data: { syncedAt: at },
  });
  const locationId = new Map(
    (await tx.location.findMany({ select: { id: true, hrtId: true } })).map(
      (r) => [r.hrtId, r.id],
    ),
  );

  // Departments: first their own fields, then their parents, which need
  // every department's local id.
  const departments = counts();
  const updatedDepartments = new Set<number>();
  const storedDepartments = new Map(
    (await tx.department.findMany()).map((row) => [row.hrtId, row]),
  );
  for (const planned of plan.departments) {
    const fields = {
      hrtId: planned.hrtId,
      name: planned.name,
      level: planned.level,
      isActive: planned.isActive,
    };
    const row = storedDepartments.get(fields.hrtId);
    if (row === undefined) {
      await tx.department.create({ data: { ...fields, syncedAt: at } });
      departments.added += 1;
    } else if (differs(row, fields)) {
      await tx.department.update({ where: { id: row.id }, data: fields });
      updatedDepartments.add(row.id);
    }
  }
  const departmentRows = new Map(
    (await tx.department.findMany()).map((row) => [row.hrtId, row]),
  );
  for (const planned of plan.departments) {
    const row = departmentRows.get(planned.hrtId);
    const parentId =
      planned.parentHrtId === null
        ? null
        : (departmentRows.get(planned.parentHrtId)?.id ?? null);
    if (row !== undefined && row.parentId !== parentId) {
      await tx.department.update({ where: { id: row.id }, data: { parentId } });
      if (storedDepartments.has(planned.hrtId)) updatedDepartments.add(row.id);
    }
  }
  departments.updated = updatedDepartments.size;
  const departmentSeen = new Set(plan.departments.map((d) => d.hrtId));
  departments.deactivated = await deactivateMissing(
    [...storedDepartments.values()],
    departmentSeen,
    (ids) =>
      tx.department.updateMany({
        where: { id: { in: ids } },
        data: { isActive: false },
      }),
  );
  await tx.department.updateMany({
    where: { hrtId: { in: [...departmentSeen] } },
    data: { syncedAt: at },
  });

  // People. Only the fields HRT owns are written.
  const people = counts();
  const storedPeople = new Map(
    (await tx.person.findMany()).map((row) => [row.hrtId, row]),
  );
  for (const { departmentHrtId, locationHrtId, ...fields } of plan.people) {
    const departmentId = departmentRows.get(departmentHrtId)?.id;
    const placedAt = locationId.get(locationHrtId);
    if (departmentId === undefined || placedAt === undefined) {
      // planSync only keeps people whose department and location it kept.
      throw new Error("A planned person has no department or location");
    }
    const data = { ...fields, departmentId, locationId: placedAt };
    const row = storedPeople.get(fields.hrtId);
    if (row === undefined) {
      await tx.person.create({ data: { ...data, syncedAt: at } });
      people.added += 1;
    } else if (differs(row, data)) {
      await tx.person.update({ where: { id: row.id }, data });
      people.updated += 1;
    }
  }
  const personSeen = new Set(plan.people.map((p) => p.hrtId));
  people.deactivated = await deactivateMissing(
    [...storedPeople.values()],
    personSeen,
    (ids) =>
      tx.person.updateMany({
        where: { id: { in: ids } },
        data: { isActive: false },
      }),
  );
  await tx.person.updateMany({
    where: { hrtId: { in: [...personSeen] } },
    data: { syncedAt: at },
  });

  // Managers: HRT's list replaces ours.
  const personId = new Map(
    (await tx.person.findMany({ select: { id: true, hrtId: true } })).map(
      (r) => [r.hrtId, r.id],
    ),
  );
  const wanted = new Map<string, { departmentId: number; personId: number }>();
  for (const { departmentHrtId, personHrtId } of plan.managers) {
    const departmentId = departmentRows.get(departmentHrtId)?.id;
    const manager = personId.get(personHrtId);
    if (departmentId !== undefined && manager !== undefined) {
      wanted.set(`${String(departmentId)}:${String(manager)}`, {
        departmentId,
        personId: manager,
      });
    }
  }
  const storedManagers = await tx.departmentManager.findMany();
  const stale = storedManagers.filter(
    (row) => !wanted.has(`${String(row.departmentId)}:${String(row.personId)}`),
  );
  await tx.departmentManager.deleteMany({
    where: { id: { in: stale.map((r) => r.id) } },
  });
  const kept = new Set(
    storedManagers.map(
      (row) => `${String(row.departmentId)}:${String(row.personId)}`,
    ),
  );
  const toAdd = [...wanted.entries()].filter(([key]) => !kept.has(key));
  for (const [, link] of toAdd) {
    await tx.departmentManager.create({ data: { ...link, syncedAt: at } });
  }
  await tx.departmentManager.updateMany({ data: { syncedAt: at } });

  return {
    locations,
    departments,
    people,
    managersAdded: toAdd.length,
    managersRemoved: stale.length,
    locationsSkipped: plan.locationsSkipped,
    statesSkipped: plan.statesSkipped,
    peopleSkipped: plan.peopleSkipped,
    managersUnlinked: plan.managersUnlinked,
    emailsCompared: plan.emailsCompared,
    emailsDiffering: plan.emailsDiffering,
  };
}

// Makes inactive every stored row HRT didn't return that is still active;
// returns how many.
async function deactivateMissing(
  stored: { id: number; hrtId: number; isActive: boolean }[],
  seen: ReadonlySet<number>,
  deactivate: (ids: number[]) => Promise<unknown>,
): Promise<number> {
  const ids = stored
    .filter((row) => row.isActive && !seen.has(row.hrtId))
    .map((row) => row.id);
  if (ids.length > 0) await deactivate(ids);
  return ids.length;
}

// One line for people, for the audit log.
function describe(summary: SyncSummary): string {
  const part = (name: string, c: SyncCounts) =>
    `${name} ${String(c.added)} added, ${String(c.updated)} updated, ${String(c.deactivated)} made inactive`;
  const counts = `Synced from HRT: ${part("people", summary.people)}; ${part("departments", summary.departments)}; ${part("locations", summary.locations)}.`;
  const skipped =
    summary.locationsSkipped === 0
      ? ""
      : ` Left out ${String(summary.locationsSkipped)} ${summary.locationsSkipped === 1 ? "location" : "locations"} in states STATE_TIME_ZONES doesn't list (${statesInBrief(summary.statesSkipped)}), with their people.`;
  if (summary.emailsCompared === 0) return `${counts}${skipped}`;
  const matching = summary.emailsCompared - summary.emailsDiffering;
  return `${counts}${skipped} Derived emails match HRT logins for ${String(matching)} of ${String(summary.emailsCompared)} people.`;
}

// The states come from HRT, so the audit summary (at most 500 characters)
// names at most five, each cut short if it's long.
const STATES_NAMED = 5;
function statesInBrief(states: string[]): string {
  const named = states
    .slice(0, STATES_NAMED)
    .map((state) => (state.length > 20 ? `${state.slice(0, 19)}…` : state));
  const more = states.length - named.length;
  return more > 0
    ? `${named.join(", ")} and ${String(more)} more`
    : named.join(", ");
}

// The counts as plain named numbers, for the audit event and the log.
function flatten(summary: SyncSummary): Record<string, number> {
  const out: Record<string, number> = {};
  for (const name of ["locations", "departments", "people"] as const) {
    const c = summary[name];
    out[`${name}Added`] = c.added;
    out[`${name}Updated`] = c.updated;
    out[`${name}Deactivated`] = c.deactivated;
  }
  out.managersAdded = summary.managersAdded;
  out.managersRemoved = summary.managersRemoved;
  out.locationsSkipped = summary.locationsSkipped;
  out.peopleSkipped = summary.peopleSkipped;
  out.managersUnlinked = summary.managersUnlinked;
  out.emailsCompared = summary.emailsCompared;
  out.emailsDiffering = summary.emailsDiffering;
  out.durationMs = summary.durationMs;
  return out;
}
