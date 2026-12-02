// Looks people up in the database the HRT sync filled, to check their
// derived emails against the real addresses (brief 1's acceptance check:
// at least 10 people, including a preferred name and a hyphen or
// apostrophe). It only reads; output goes to the terminal, never a file.
//
//   pnpm --filter @nextreception/api people smith "jo bloggs"
//     Everyone whose names contain each search (every word of it), with
//     the names the sync used, their location and derived email.
//
//   pnpm --filter @nextreception/api people --preferred
//     Everyone the sync gave a preferred name that differs from their legal
//     one: the people whose derived email depends on that rule.
//
//   pnpm --filter @nextreception/api people --mismatches
//     Everyone whose derived email differs from their HRT login. Asks HRT
//     for its users: 1 of the key's daily requests.
//
// Reads DATABASE_FILE, HRT_URL and HRT_API_KEY from apps/api/.env, as
// `pnpm dev` does.
import { z } from "zod";
import { openDatabase } from "../src/db.js";

const say = (text: string) => process.stdout.write(`${text}\n`);
const fail = (text: string): never => {
  process.stderr.write(`${text}\n`);
  process.exit(1);
};

const args = process.argv.slice(2);
if (args.length === 0) {
  fail(
    'Give one or more names to search for, e.g. `people smith "jo bloggs"`, or --preferred, or --mismatches.',
  );
}
const databaseFile = process.env.DATABASE_FILE ?? "";
if (databaseFile === "") fail("DATABASE_FILE isn't set (see apps/api/.env).");

// Lowercased, without accents, so "José" matches "jose".
const fold = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{Mn}/gu, "")
    .toLowerCase();

const db = await openDatabase(databaseFile);
try {
  const people = await db.person.findMany({
    include: { location: { select: { name: true } } },
    orderBy: [{ lastName: "asc" }, { firstName: "asc" }],
  });

  const show = (person: (typeof people)[number], extra = "") => {
    const legal = `${person.legalFirstName} ${person.legalLastName}`;
    const shown = `${person.firstName} ${person.lastName}`;
    const names = shown === legal ? shown : `${shown} (legal: ${legal})`;
    const status = person.isActive ? "" : ", inactive";
    say(`  ${names}, ${person.location.name}${status}`);
    say(`    derived: ${person.derivedEmail}${extra}`);
    if (person.emailOverride !== null) {
      say(`    override: ${person.emailOverride}`);
    }
  };

  if (args.includes("--preferred")) {
    const preferred = people.filter(
      (person) =>
        person.firstName !== person.legalFirstName ||
        person.lastName !== person.legalLastName,
    );
    say(
      `${String(preferred.length)} ${preferred.length === 1 ? "person has" : "people have"} a preferred name that differs from their legal one:`,
    );
    for (const person of preferred) show(person);
  } else if (args.includes("--mismatches")) {
    const url = process.env.HRT_URL ?? "";
    const key = process.env.HRT_API_KEY ?? "";
    if (url === "" || key === "") {
      fail("HRT_URL and HRT_API_KEY must be set (see apps/api/.env).");
    }
    say("Asking HRT for its users (1 of the key's daily requests)...");
    const response = await fetch(`${url.replace(/\/+$/, "")}/api/users`, {
      headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
      redirect: "manual",
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) {
      fail(`HRT answered ${String(response.status)}.`);
    }
    const users = z
      .array(z.object({ email: z.string(), employeeId: z.number().nullable() }))
      .parse(await response.json());
    const login = new Map(
      users
        .filter((user) => user.employeeId !== null)
        .map((user) => [user.employeeId, user.email.trim().toLowerCase()]),
    );
    let compared = 0;
    const differing = people.filter((person) => {
      const email = login.get(person.hrtId);
      if (email === undefined) return false;
      compared += 1;
      return email !== person.derivedEmail;
    });
    say(
      `${String(differing.length)} of ${String(compared)} people with an HRT login have a derived email that differs from it:`,
    );
    for (const person of differing) {
      show(person, `\n    HRT login: ${login.get(person.hrtId) ?? ""}`);
    }
  } else {
    for (const search of args) {
      const words = fold(search).split(/\s+/).filter(Boolean);
      const found = people.filter((person) => {
        const names = fold(
          [
            person.firstName,
            person.lastName,
            person.legalFirstName,
            person.legalLastName,
          ].join(" "),
        );
        return words.every((word) => names.includes(word));
      });
      say(`"${search}": ${String(found.length)} found`);
      for (const person of found) show(person);
    }
  }
} finally {
  await db.$disconnect();
}
