import { z } from "zod";

// A person as configuration shows them: enough to tell people apart, and
// nothing more (no email, mobile or HRT details). Anyone can be a recipient
// or a contact (D49); someone the sync makes inactive stays listed,
// flagged, until an admin removes them.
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
