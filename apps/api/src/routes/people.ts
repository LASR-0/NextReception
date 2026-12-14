import {
  BackupChoicesQuery,
  EmailChain,
  PeopleQuery,
  PeopleSearchResult,
  SitePeople,
} from "@nextreception/contract";
import { Router } from "express";
import { personForEmail } from "../claims.js";
import type { Database } from "../db.js";
import { HttpError } from "../errors.js";
import { requireAdmin, staffOf } from "../identity.js";
import { parseBody } from "../parse-body.js";
import { searchBackupChoices, searchPeople } from "../people.js";
import { sendValid } from "../respond.js";
import { emailChain, sitePeople } from "../site-people.js";
import { NO_SITE, pathId } from "./path-id.js";

const NO_PERSON = "There's no person with that id.";
const NOT_IN_HRT =
  "Only people in HRT get emails, and your email doesn't match anyone active there.";

// People (brief 2, D5; brief 5, D1). Searching for people to choose as
// recipients, a site's people for the People page and anyone's email chain
// are for admins (D45, D112); your own chain and people who could be your
// backup, for the You page (D109, D117), are for anyone in HRT. A query
// string is read through its schema as a body would be, so a problem is
// refused the same way.
export function peopleRoutes(
  db: Database,
  now: () => Date = () => new Date(),
): Router {
  const router = Router();

  router.get("/people", requireAdmin(), async (req, res) => {
    const { query, siteId } = parseBody(PeopleQuery, req.query);
    sendValid(res, PeopleSearchResult, await searchPeople(db, query, siteId));
  });

  router.get("/sites/:id/people", requireAdmin(), async (req, res) => {
    const people = await sitePeople(db, pathId(req, NO_SITE), now());
    if (people === null) throw new HttpError("not_found", NO_SITE);
    sendValid(res, SitePeople, people);
  });

  router.get("/people/:id/chain", requireAdmin(), async (req, res) => {
    const chain = await emailChain(db, pathId(req, NO_PERSON), now());
    if (chain === null) throw new HttpError("not_found", NO_PERSON);
    sendValid(res, EmailChain, chain);
  });

  const yourself = async (email: string) => {
    const personId = await personForEmail(db, email);
    if (personId === null) throw new HttpError("forbidden", NOT_IN_HRT);
    return personId;
  };

  router.get("/me/backup-choices", async (req, res) => {
    const personId = await yourself(staffOf(res).email);
    const { query } = parseBody(BackupChoicesQuery, req.query);
    sendValid(
      res,
      PeopleSearchResult,
      await searchBackupChoices(db, query, personId),
    );
  });

  router.get("/me/chain", async (_req, res) => {
    const personId = await yourself(staffOf(res).email);
    const chain = await emailChain(db, personId, now());
    if (chain === null) throw new Error("A person found moments ago");
    sendValid(res, EmailChain, chain);
  });

  return router;
}
