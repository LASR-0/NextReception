import { Me } from "@nextreception/contract";
import { Router } from "express";
import { staffOf } from "../identity.js";
import { sendValid } from "../respond.js";

// GET /api/me: who is signed in, and whether they're an admin. Any staff
// member may ask. The name comes from forward auth for now; once people are
// synced from HRT (work package E), it can come from there.
export function meRoutes(): Router {
  const router = Router();
  router.get("/me", (_req, res) => {
    sendValid(res, Me, staffOf(res));
  });
  return router;
}
