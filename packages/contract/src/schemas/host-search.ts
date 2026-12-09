import { z } from "zod";
import { plainText } from "./shared.js";

// The kiosk's host search (brief 3, D2; D78): "Who are you here to see?".
// People and departments together, as the HostSearch design shows them:
// active people at any site, by any part of their name, the site's own
// first and others flagged with where they're based; then the departments
// the visitor can pick. Never an email or a mobile. What the visitor types
// goes in the body, never the URL, so the request log never holds it.

export const HOST_SEARCH = {
  // The kiosk searches once the visitor has typed this many characters.
  queryMin: 2,
  queryMax: 60,
  // The most results one search gives.
  results: 20,
} as const;

// POST /api/kiosk/hosts/search.
export const KioskHostSearchRequest = z
  .strictObject({
    buttonId: z
      .number()
      .int()
      .positive()
      .describe(
        "The button the visitor chose, from the configuration: one asking who they're here to see",
      ),
    query: plainText({ max: HOST_SEARCH.queryMax })
      .min(
        HOST_SEARCH.queryMin,
        `Type at least ${String(HOST_SEARCH.queryMin)} letters to search.`,
      )
      .describe(
        "What the visitor has typed: any part of a name, case and accents ignored",
      ),
  })
  .meta({ id: "KioskHostSearchRequest" });
export type KioskHostSearchRequest = z.infer<typeof KioskHostSearchRequest>;

export const KioskHostPersonResult = z
  .object({
    kind: z.literal("PERSON"),
    personId: z
      .number()
      .int()
      .describe("To answer the host question with, as a PERSON pick"),
    name: z.string().describe("Preferred first and last name"),
    title: z
      .string()
      .nullable()
      .describe(
        "Their job title from HRT; null when they have none, or the organisation's settings hide titles",
      ),
    departmentName: z.string(),
    basedAt: z
      .string()
      .nullable()
      .describe(
        "Where they're based when it isn't this site, shown as \"Based at ...\": the other site's name, or their HRT location's if it has no site; null for this site's own people",
      ),
  })
  .meta({ id: "KioskHostPersonResult" });

export const KioskHostDepartmentResult = z
  .object({
    kind: z.literal("DEPARTMENT"),
    departmentId: z
      .number()
      .int()
      .describe("To answer the host question with, as a DEPARTMENT pick"),
    name: z.string(),
  })
  .meta({ id: "KioskHostDepartmentResult" });

export const KioskHostResult = z
  .discriminatedUnion("kind", [
    KioskHostPersonResult,
    KioskHostDepartmentResult,
  ])
  .meta({ id: "KioskHostResult" });
export type KioskHostResult = z.infer<typeof KioskHostResult>;

export const KioskHostSearch = z
  .object({
    results: z
      .array(KioskHostResult)
      .describe(
        "This site's people first, then other sites' people, then departments, each by name; at most 20, and only the kinds the button's host scope allows",
      ),
    more: z
      .boolean()
      .describe("More matched than are listed: the visitor can type more"),
  })
  .meta({ id: "KioskHostSearch" });
export type KioskHostSearch = z.infer<typeof KioskHostSearch>;
