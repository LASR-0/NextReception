import { z } from "zod";
import { plainText } from "./shared.js";

// A person as configuration shows them: enough to tell people apart, and
// nothing more (no email, mobile or HRT details). Anyone can be a recipient
// (D49); someone the sync makes inactive stays listed, flagged, until an
// admin removes them.
export const PersonSummary = z
  .object({
    id: z.number().int(),
    name: z.string().describe("Preferred first and last name"),
    departmentName: z.string(),
    locationName: z.string(),
    isActive: z
      .boolean()
      .describe("False once HRT lists them as inactive or finished"),
  })
  .meta({ id: "PersonSummary" });
export type PersonSummary = z.infer<typeof PersonSummary>;

export const PEOPLE_SEARCH = {
  // The longest search text taken.
  queryMax: 60,
  // The most people one search gives.
  results: 20,
} as const;

// GET /api/people?query=&siteId=: people to choose as a button's recipients
// (brief 2, D5). Query parameters arrive as text,
// so siteId is read as a number.
export const PeopleQuery = z.strictObject({
  query: plainText({ max: PEOPLE_SEARCH.queryMax })
    .min(1)
    .describe(
      "Words from a person's preferred or legal name; each must be found in it",
    ),
  siteId: z.coerce
    .number()
    .int()
    .positive()
    .optional()
    .describe("The site whose own people come first"),
});
export type PeopleQuery = z.infer<typeof PeopleQuery>;

// GET /api/me/backup-choices?query=: people who could be the caller's
// backup (brief 5, D3; D117), for anyone HRT has.
export const BackupChoicesQuery = z.strictObject({
  query: plainText({ max: PEOPLE_SEARCH.queryMax })
    .min(1)
    .describe(
      "Words from a person's preferred or legal name; each must be found in it",
    ),
});
export type BackupChoicesQuery = z.infer<typeof BackupChoicesQuery>;

export const PeopleSearchResult = z
  .object({
    people: z
      .array(PersonSummary)
      .describe(
        "Active people first and inactive ones last; in each, the site's own first, then by name",
      ),
    more: z.boolean().describe("More people matched than are listed"),
  })
  .meta({ id: "PeopleSearchResult" });
export type PeopleSearchResult = z.infer<typeof PeopleSearchResult>;
