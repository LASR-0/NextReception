import {
  HOST_SEARCH,
  type HostScope,
  type KioskConfig,
  type KioskHostResult,
  type KioskHostSearch,
  type KioskHostSearchRequest,
} from "@nextreception/contract";
import type { DatabaseClient } from "./db.js";
import { HttpError } from "./errors.js";
import { refusal } from "./parse-body.js";
import { folded } from "./people.js";
import { NOT_SHOWN } from "./kiosk-config.js";
import { NOT_PUBLISHED, publishedKioskConfig } from "./publish.js";
import { readOnOffSetting } from "./settings.js";

// The kiosk's host search (brief 3, D2; D78). Anyone active can be picked
// as a host, at any site (sign-in.ts checks the same), so anyone active can
// be found: by any part of their preferred or legal names, as the admins'
// people search matches (people.ts). Departments are the ones the site's
// published configuration lets a visitor pick. HRT's people number in the
// hundreds, so they're matched here rather than in SQL. Nothing searched
// for is logged.

const byName = (a: { name: string }, b: { name: string }) =>
  a.name.localeCompare(b.name, "en-AU");

// The button's host scope, when it's in the configuration and asks who
// the visitor is here to see.
function hostScopeOf(config: KioskConfig, buttonId: number) {
  const button = config.buttons.find((b) => b.id === buttonId);
  if (button === undefined) {
    throw refusal([
      {
        path: "buttonId",
        rule: "button_not_found",
        sentence:
          "That button isn't on this kiosk any more. Go back to the start and choose again.",
      },
    ]);
  }
  const scope: HostScope | undefined =
    button.type === "CHECK_IN" || button.type === "DELIVERY"
      ? button.hostScope
      : undefined;
  const asksHost =
    button.type !== "SIGN_OUT" && button.fields.some((f) => f.type === "HOST");
  if (scope === undefined || !asksHost) {
    throw refusal([
      {
        path: "buttonId",
        rule: "no_host_question",
        sentence: "This button doesn't ask who you're here to see.",
      },
    ]);
  }
  return { scope, departments: config.departments };
}

// The kiosk's search: in the site's setup as published, for the version
// the iPad reads (D57, D59).
export async function searchHosts(
  client: DatabaseClient,
  siteId: number,
  request: KioskHostSearchRequest,
  version: number,
): Promise<KioskHostSearch> {
  const config = await publishedKioskConfig(client, siteId, NOT_SHOWN, version);
  if (config === null) throw new HttpError("not_found", NOT_PUBLISHED);
  return searchHostsIn(client, siteId, config, request);
}

// The search in a configuration: the published one an iPad reads, or the
// setup as it is now, for Kiosk setup's Try it (Luke, 15 Dec).
export async function searchHostsIn(
  client: DatabaseClient,
  siteId: number,
  config: KioskConfig,
  request: KioskHostSearchRequest,
): Promise<KioskHostSearch> {
  const { scope, departments } = hostScopeOf(config, request.buttonId);
  const words = folded(request.query)
    .split(/\s+/u)
    .filter((word) => word !== "");
  const matches = (names: string[]) => {
    const text = folded(names.join(" "));
    return words.every((word) => text.includes(word));
  };

  const people: KioskHostResult[] = [];
  if (scope !== "DEPARTMENTS") {
    const site = await client.site.findUniqueOrThrow({
      where: { id: siteId },
      select: { locationId: true },
    });
    const showTitles = await readOnOffSetting(client, "KIOSK_SHOW_JOB_TITLES");
    // Where someone is based: their location's site, if it has one.
    const siteNames = new Map(
      (
        await client.site.findMany({
          select: { locationId: true, displayName: true },
        })
      ).map((s) => [s.locationId, s.displayName]),
    );
    const found = (
      await client.person.findMany({
        where: { isActive: true },
        select: {
          id: true,
          firstName: true,
          lastName: true,
          legalFirstName: true,
          legalLastName: true,
          title: true,
          locationId: true,
          department: { select: { name: true } },
          location: { select: { name: true } },
        },
      })
    )
      .filter((p) =>
        matches([p.firstName, p.lastName, p.legalFirstName, p.legalLastName]),
      )
      .map((p) => ({
        own: p.locationId === site.locationId,
        result: {
          kind: "PERSON" as const,
          personId: p.id,
          name: `${p.firstName} ${p.lastName}`,
          title: showTitles && p.title.trim() !== "" ? p.title : null,
          departmentName: p.department.name,
          basedAt:
            p.locationId === site.locationId
              ? null
              : (siteNames.get(p.locationId) ?? p.location.name),
        },
      }))
      .sort(
        (a, b) =>
          Number(b.own) - Number(a.own) ||
          byName(a.result, b.result) ||
          a.result.personId - b.result.personId,
      );
    people.push(...found.map(({ result }) => result));
  }

  const pickable: KioskHostResult[] =
    scope === "PEOPLE"
      ? []
      : departments
          .filter((d) => matches([d.name]))
          .sort((a, b) => byName(a, b) || a.id - b.id)
          .map((d) => ({
            kind: "DEPARTMENT" as const,
            departmentId: d.id,
            name: d.name,
          }));

  const results = [...people, ...pickable];
  return {
    results: results.slice(0, HOST_SEARCH.results),
    more: results.length > HOST_SEARCH.results,
  };
}
