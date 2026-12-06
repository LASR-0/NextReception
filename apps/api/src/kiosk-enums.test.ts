import * as contract from "@nextreception/contract";
import { expect, test } from "vitest";
import * as database from "./generated/prisma/enums.js";

// The contract's configuration enums (brief 2's B3) and the database's
// (schema.prisma) must list the same values, or the API would store a value
// it can't send, or refuse one it holds. Every enum in the database has one
// in the contract of the same name.

// The generated module exports only the enums, each an object of its values.
const databaseEnums = Object.entries(database).map(
  ([name, values]): [string, string[]] => [name, Object.values(values)],
);

test("finds the database's enums", () => {
  expect(databaseEnums.map(([name]) => name).sort()).toEqual([
    "ButtonType",
    "CourierRouting",
    "FieldType",
    "HomeLayout",
    "HostScope",
    "RecipientRole",
    "ThemeMode",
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
