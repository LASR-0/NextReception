import * as contract from "@nextreception/contract";
import { expect, test } from "vitest";
import * as database from "./generated/prisma/enums.js";

// The contract's enums (brief 2's B3, brief 3's visits) and the database's
// (schema.prisma) must list the same values, or the API would store a value
// it can't send, or refuse one it holds. Every enum in the database has one
// in the contract of the same name, except those only the API uses.
const API_ONLY = new Set([
  // Which kind of file a StoredFile row is; files are served by route, so
  // the kind is never sent.
  "StoredFileKind",
  // A notification's kind, channel, status and alert, a host link's action
  // and where an away period was set (brief 4) stay in the database until a
  // route sends one.
  "AdminAlertKind",
  "AwaySetVia",
  "HostLinkAction",
  "NotificationChannel",
  "NotificationKind",
  "NotificationStatus",
]);

// The generated module exports only the enums, each an object of its values.
const allDatabaseEnums = Object.entries(database).map(
  ([name, values]): [string, string[]] => [name, Object.values(values)],
);
const databaseEnums = allDatabaseEnums.filter(([name]) => !API_ONLY.has(name));

test("names only enums the database has as API-only", () => {
  const names = new Set(allDatabaseEnums.map(([name]) => name));
  expect([...API_ONLY].filter((name) => !names.has(name))).toEqual([]);
});

test("finds the database's enums", () => {
  expect(databaseEnums.map(([name]) => name).sort()).toEqual([
    "ButtonType",
    "CourierRouting",
    "FieldType",
    "HomeLayout",
    "HostScope",
    "ImageKind",
    "RecipientKind",
    "RecipientRole",
    "SignOutMethod",
    "ThemeMode",
    "VisitStatus",
  ]);
});

test.each(databaseEnums)(
  "%s lists the same values, in the same order",
  (name, values) => {
    const inContract: unknown = contract[name as keyof typeof contract];
    expect(inContract).toHaveProperty("options");
    expect((inContract as { options: string[] }).options).toEqual(values);
  },
);
