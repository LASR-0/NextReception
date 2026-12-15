import { Router } from "express";
import type { SignOutCookies } from "../config.js";

// POST /api/sign-out: clears the forward-auth service's session cookies in
// the browser (SIGN_OUT_COOKIES, for their domain), so the next page asks
// to sign in again. Only when they're set; any staff member may ask. The
// CSRF check in front of /api keeps another site from signing people out.
// Each is expired with the attributes it was set with (path /, Secure,
// HttpOnly), as a browser replaces a cookie only by name, domain and path.
export function signOutRoutes(cookies: SignOutCookies | null): Router {
  const router = Router();
  if (cookies === null) return router;
  router.post("/sign-out", (_req, res) => {
    for (const name of cookies.names) {
      res.clearCookie(name, {
        domain: cookies.domain,
        path: "/",
        secure: true,
        httpOnly: true,
        sameSite: "lax",
      });
    }
    res.status(204).end();
  });
  return router;
}
