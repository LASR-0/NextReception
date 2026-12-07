import { PeopleQuery, PeopleSearchResult } from "@nextreception/contract";
import { Router } from "express";
import type { Database } from "../db.js";
import { requireAdmin } from "../identity.js";
import { parseBody } from "../parse-body.js";
import { searchPeople } from "../people.js";
import { sendValid } from "../respond.js";

// Searching for people to choose as recipients or contacts (brief 2, D5),
// for admins only (D45). The query string is read through its schema as a
// body would be, so a problem is refused the same way.
export function peopleRoutes(db: Database): Router {
  const router = Router();

  router.get("/people", requireAdmin(), async (req, res) => {
    const { query, siteId } = parseBody(PeopleQuery, req.query);
    sendValid(res, PeopleSearchResult, await searchPeople(db, query, siteId));
  });

  return router;
}
