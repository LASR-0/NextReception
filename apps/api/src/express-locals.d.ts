import type { StaffMember } from "./identity.js";

// Fields the API's own middleware puts on res.locals.
declare global {
  namespace Express {
    interface Locals {
      // Set first on every request; see app.ts.
      requestId: string;
      // Set by requireStaff on /api routes; read it with staffOf().
      staff?: StaffMember;
    }
  }
}

export {};
