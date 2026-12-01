import { z } from "zod";

// GET /api/me: the staff member signed in through forward auth.
export const Me = z
  .object({
    email: z.email(),
    name: z
      .string()
      .nullable()
      .describe("Their name from HRT, or null if HRT doesn't know them"),
    isAdmin: z.boolean(),
  })
  .meta({ id: "Me" });
export type Me = z.infer<typeof Me>;
