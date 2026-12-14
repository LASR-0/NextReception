import { z } from "zod";
import { AwayPeriod } from "./away.js";
import { PersonSummary } from "./person.js";

// The People and You pages' reads (brief 5, D1). Apart from person.ts, which
// the button schemas import, as away.ts leads back to them.

// Why someone can't be told now (routing's order: inactive, then away, then
// no address). Not named: it's used nullable (swift-rules.ts).
const Unavailable = z.enum(["INACTIVE", "AWAY", "NO_EMAIL"]);

// GET /api/sites/{id}/people (brief 5, D1), admins only: a site's people
// for the People page, each with what decides where their emails go.
export const SitePerson = z
  .object({
    id: z.number().int(),
    name: z.string().describe("Preferred first and last name"),
    departmentName: z.string(),
    jobTitle: z.string().describe("HRT's job title"),
    isActive: z
      .boolean()
      .describe("False once HRT lists them as inactive or finished"),
    email: z
      .string()
      .describe("The address emails go to: the override, else the derived one"),
    derivedEmail: z.string().describe("The address HRT's rule makes"),
    emailOverridden: z
      .boolean()
      .describe("An override replaces the derived address"),
    away: AwayPeriod.nullable().describe(
      "Today's or a coming away period; null when there's none, or it has ended",
    ),
    unavailable: Unavailable.nullable().describe(
      "Why they can't be told now: INACTIVE in HRT, AWAY today, or NO_EMAIL (no usable address); null when they can",
    ),
    backupPersonId: z
      .number()
      .int()
      .nullable()
      .describe("Their backup; null for none"),
    backupName: z
      .string()
      .nullable()
      .describe("The backup's name, as HRT has it"),
  })
  .meta({ id: "SitePerson" });
export type SitePerson = z.infer<typeof SitePerson>;

export const SitePeople = z
  .object({
    siteId: z.number().int(),
    today: z
      .string()
      .describe(
        "Today at the site's location, YYYY-MM-DD: the day away periods are counted from",
      ),
    people: z
      .array(SitePerson)
      .describe(
        "Everyone HRT places at the site's location, active or not, by name",
      ),
  })
  .meta({ id: "SitePeople" });
export type SitePeople = z.infer<typeof SitePeople>;

// GET /api/people/{id}/chain and /api/me/chain (brief 5, D1): who gets
// someone's emails now, down their backup chain as routing follows it
// (D88).
export const ChainStep = z
  .object({
    person: PersonSummary,
    unavailable: Unavailable.nullable().describe(
      "Why they're passed by: INACTIVE in HRT, AWAY today or NO_EMAIL; null for the one told",
    ),
    awayUntil: z
      .string()
      .nullable()
      .describe("While away, their last day away, YYYY-MM-DD"),
  })
  .meta({ id: "ChainStep" });
export type ChainStep = z.infer<typeof ChainStep>;

export const EmailChain = z
  .object({
    personId: z.number().int(),
    steps: z
      .array(ChainStep)
      .describe(
        "The person, then each backup in turn, as far as the chain goes",
      ),
    end: z
      .enum(["TOLD", "LOOP", "RUNS_OUT"])
      .describe(
        "TOLD: the last step gets the email. LOOP: the last step's backup is someone already passed (loopsTo). RUNS_OUT: the last step has no backup. Either of the last two sends a visit's email to its button's fallback group instead",
      ),
    loopsTo: z
      .number()
      .int()
      .nullable()
      .describe("For a LOOP, the person the chain comes back to"),
  })
  .meta({ id: "EmailChain" });
export type EmailChain = z.infer<typeof EmailChain>;
