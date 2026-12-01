// Fields the API's own middleware puts on res.locals.
declare global {
  namespace Express {
    interface Locals {
      // Set first on every request; see app.ts.
      requestId: string;
    }
  }
}

export {};
