import { SiteSetup } from "@nextreception/contract";
import type { Database } from "./db.js";
import { HttpError } from "./errors.js";
import { parseBody } from "./parse-body.js";
import { publishSite, publishState } from "./publish.js";
import { exportSiteSetup, importSiteSetup } from "./site-setup.js";
import { createSite, listSites } from "./sites.js";

// The site-setup command (brief 2, F3; D43): setting a site up from a file
// before the dashboard has pages for it. Files go through stdin and stdout,
// so the real sites' files stay wherever the admin keeps them, never in the
// repo or the container.

export const USAGE = `Usage:
  site-setup sites
      Lists the sites, and the locations without one, with their ids.
  site-setup add <location id> --as <admin email>
      Adds a site for a location, with the defaults.
  site-setup export <site id> > setup.json
      Writes the site's whole setup as a setup file.
  site-setup import <site id> --as <admin email> [--apply] < setup.json
      Replaces the site's setup with the file's. Without --apply, a dry run:
      says what would change and saves nothing. The kiosk keeps showing
      what was last published until the site is published.
  site-setup publish <site id> --as <admin email>
      Publishes the site's setup to its kiosk (D59).
The admin named with --as is recorded in the audit log, and must be one of
ADMIN_EMAILS.`;

export interface CommandIo {
  readStdin: () => Promise<string>;
  out: (text: string) => void;
  err: (text: string) => void;
}

// Runs the command, giving the exit code: 0 done, 1 refused or failed,
// 2 not understood.
export async function siteSetupCommand(
  args: readonly string[],
  { db, adminEmails }: { db: Database; adminEmails: ReadonlySet<string> },
  io: CommandIo,
): Promise<number> {
  const [command, idText, ...rest] = args;
  const usage = (problem: string) => {
    io.err(`${problem}\n\n${USAGE}`);
    return 2;
  };

  if (command === "sites") {
    if (args.length > 1) return usage("sites takes nothing more.");
    const { sites, locationsWithoutSite } = await listSites(db);
    io.out(sites.length === 0 ? "No sites yet." : "Sites:");
    for (const site of sites)
      io.out(`  ${String(site.id)}  ${site.displayName}`);
    if (locationsWithoutSite.length > 0) {
      io.out("Locations without a site:");
      for (const location of locationsWithoutSite) {
        io.out(`  ${String(location.id)}  ${location.name}`);
      }
    }
    return 0;
  }
  if (!["add", "export", "import", "publish"].includes(command ?? "")) {
    return usage("Say sites, add, export, import or publish.");
  }
  const id = /^[1-9]\d{0,9}$/.test(idText ?? "") ? Number(idText) : 0;
  if (id === 0) {
    return usage(
      `Give the ${command === "add" ? "location's" : "site's"} id (see \`site-setup sites\`).`,
    );
  }

  // --as <email> and, for import, --apply; nothing else.
  const asAt = rest.indexOf("--as");
  const actor = (asAt === -1 ? "" : (rest[asAt + 1] ?? "")).toLowerCase();
  const flags = rest.filter((_, i) => i !== asAt && i !== asAt + 1);
  const apply = flags.includes("--apply");

  try {
    if (command === "export") {
      if (rest.length > 0) return usage("export takes only the site's id.");
      io.out(JSON.stringify(await exportSiteSetup(db, id), null, 2));
      return 0;
    }

    const allowed = command === "import" ? ["--apply"] : [];
    if (flags.some((flag) => !allowed.includes(flag))) {
      return usage(
        command === "import"
          ? "import takes the site's id, --as and --apply."
          : `${String(command)} takes the ${command === "add" ? "location's" : "site's"} id and --as.`,
      );
    }
    if (actor === "") return usage("Name the admin with --as.");
    if (!adminEmails.has(actor)) {
      io.err(`${actor} isn't one of ADMIN_EMAILS, so can't change a site.`);
      return 1;
    }

    if (command === "add") {
      const site = await createSite(db, id, actor);
      io.out(`Added site ${String(site.id)}, "${site.displayName}".`);
      return 0;
    }

    if (command === "publish") {
      if (!(await publishState(db, id)).hasUnpublishedChanges) {
        io.out("Nothing to publish: the kiosk already shows this setup.");
        return 0;
      }
      await publishSite(db, id, actor);
      io.out("Published to the kiosk, with one audit event.");
      return 0;
    }

    let file: unknown;
    try {
      file = JSON.parse(await io.readStdin());
    } catch {
      io.err("The file on stdin isn't JSON.");
      return 1;
    }
    const setup = parseBody(SiteSetup, file);
    const { changes, saved } = await importSiteSetup(db, id, setup, actor, {
      apply,
    });
    if (changes.length === 0) {
      io.out("Nothing to change: the site's setup already matches the file.");
      return 0;
    }
    for (const line of changes) io.out(line);
    io.out(
      saved
        ? "Saved, with one audit event."
        : "Dry run: nothing saved. Run again with --apply to save.",
    );
    return 0;
  } catch (error) {
    if (!(error instanceof HttpError)) throw error;
    io.err(error.message);
    for (const { path, rule } of error.details ?? []) {
      io.err(`  ${path === "" ? "(the file)" : path}: ${rule}`);
    }
    return 1;
  }
}
