import type { RoutingWarnings } from "@nextreception/contract";
import type { DatabaseClient } from "./db.js";
import { personSummarySelect, toPersonSummary } from "./people.js";
import { kioskDepartments, publishedSetup } from "./publish.js";
import {
  type RoutingDirectory,
  followChain,
  loadRoutingDirectory,
  recipientPeople,
  routeWithDirectory,
  unavailableBecause,
} from "./routing.js";

// Where routing would reach nobody now (brief 4, C3), for brief 5's People
// and Kiosk setup pages: worked out as the emails themselves are (D88),
// from HRT's people as synced, today's away periods and each site's
// published setup. Nothing here is written.

const byName = (a: { name: string }, b: { name: string }) =>
  a.name.localeCompare(b.name, "en-AU");

// Backup chains that come back round: each person has one backup at most,
// so each loop is found once, starting from its lowest id.
function backupLoops(directory: RoutingDirectory): number[][] {
  const loops: number[][] = [];
  const done = new Set<number>();
  for (const start of [...directory.people.keys()].sort((a, b) => a - b)) {
    const path: number[] = [];
    const onPath = new Map<number, number>();
    let id: number | null = start;
    while (id !== null && !done.has(id) && !onPath.has(id)) {
      onPath.set(id, path.length);
      path.push(id);
      id = directory.people.get(id)?.backupPersonId ?? null;
    }
    if (id !== null && onPath.has(id)) {
      const loop = path.slice(onPath.get(id));
      const first = loop.indexOf(Math.min(...loop));
      loops.push([...loop.slice(first), ...loop.slice(0, first)]);
    }
    for (const seen of path) done.add(seen);
  }
  return loops;
}

// Whether a department's managers at a location could be told now, each
// down their chain.
function departmentReachable(
  directory: RoutingDirectory,
  departmentId: number,
  locationId: number,
): boolean {
  const department = directory.departments.get(departmentId);
  return (department?.managers ?? []).some((id) => {
    const person = directory.people.get(id);
    return (
      person?.isActive === true &&
      person.locationId === locationId &&
      followChain(directory, id) !== null
    );
  });
}

export async function routingWarnings(
  client: DatabaseClient,
  now: Date,
): Promise<RoutingWarnings> {
  const directory = await loadRoutingDirectory(client, now);

  const loops = backupLoops(directory);
  const deadEnds = [...directory.people.values()].flatMap((person) => {
    const reason = unavailableBecause(person);
    return person.isActive &&
      reason !== null &&
      followChain(directory, person.id) === null
      ? [{ id: person.id, reason }]
      : [];
  });

  const summaryIds = [
    ...new Set([...loops.flat(), ...deadEnds.map((d) => d.id)]),
  ];
  const summaries = new Map(
    (
      await client.person.findMany({
        where: { id: { in: summaryIds } },
        select: {
          ...personSummarySelect,
          location: { select: { name: true, site: { select: { id: true } } } },
        },
      })
    ).map((row) => [
      row.id,
      { ...toPersonSummary(row), siteId: row.location.site?.id ?? null },
    ]),
  );
  const summary = (id: number) => {
    const found = summaries.get(id);
    if (found === undefined) throw new Error("A person read moments ago");
    return found;
  };

  const buttons: RoutingWarnings["buttons"] = [];
  const departments: RoutingWarnings["departments"] = [];
  const sites = await client.site.findMany({
    select: { id: true, displayName: true, locationId: true },
    orderBy: { displayName: "asc" },
  });
  for (const site of sites) {
    const setup = (await publishedSetup(client, site.id))?.setup;
    if (setup === undefined) continue;
    const active = setup.buttons.filter((b) => b.isActive);

    for (const button of active) {
      const buttonId = button.id;
      if (buttonId === undefined) continue;
      const couriers = button.couriers.filter((c) => c.isActive);
      const toList =
        button.type === "NOTIFY" ||
        (button.type === "DELIVERY" &&
          couriers.some((c) => c.routing === "DISPATCH"));
      const toHost =
        button.type === "CHECK_IN" ||
        (button.type === "DELIVERY" &&
          couriers.some((c) => c.routing === "RECIPIENT"));
      const warn = (problem: "REACHES_NOBODY" | "FALLBACK_REACHES_NOBODY") => {
        buttons.push({
          siteId: site.id,
          siteName: site.displayName,
          buttonId,
          label: button.label,
          problem,
        });
      };

      if (toList) {
        const route = routeWithDirectory(
          directory,
          {
            buttonType: button.type,
            hostPersonId: null,
            hostDepartmentId: null,
            courierRouting: "DISPATCH",
          },
          button,
          site.locationId,
        );
        if (route.recipients.length === 0) {
          warn("REACHES_NOBODY");
          continue;
        }
      }
      if (toHost) {
        const fallbackReachable = button.recipients
          .filter((r) => r.role === "FALLBACK")
          .some((recipient) =>
            recipientPeople(directory, recipient, site.locationId).some(
              (id) => {
                const person = directory.people.get(id);
                return (
                  person !== undefined && unavailableBecause(person) === null
                );
              },
            ),
          );
        if (!fallbackReachable) warn("FALLBACK_REACHES_NOBODY");
      }
    }

    // The departments a visitor can pick at this site: those on its kiosk,
    // if any active button lets visitors pick one.
    const picksDepartments = active.some(
      (b) =>
        (b.type === "CHECK_IN" || b.type === "DELIVERY") &&
        (b.hostScope === "DEPARTMENTS" || b.hostScope === "BOTH"),
    );
    if (!picksDepartments) continue;
    const hidden = new Set(
      setup.departments
        .filter((d) => d.hidden)
        .map((d) => d.name.toLocaleLowerCase("en-AU")),
    );
    const onKiosk = (await kioskDepartments(client, site.locationId))
      .filter((d) => !hidden.has(d.name.toLocaleLowerCase("en-AU")))
      .sort(byName);
    for (const department of onKiosk) {
      if (!departmentReachable(directory, department.id, site.locationId)) {
        departments.push({
          siteId: site.id,
          siteName: site.displayName,
          departmentId: department.id,
          name: department.name,
        });
      }
    }
  }

  return {
    loops: loops.map((ids) => ({ people: ids.map(summary) })),
    deadEnds: deadEnds
      .map(({ id, reason }) => ({ person: summary(id), reason }))
      .sort((a, b) => byName(a.person, b.person)),
    buttons,
    departments,
  };
}
