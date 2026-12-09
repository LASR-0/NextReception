import type {
  KioskReturningVisitor,
  KioskVisitorLookup,
  KioskVisitorRequest,
} from "@nextreception/contract";
import type { DatabaseClient } from "./db.js";
import { HttpError } from "./errors.js";
import { refusal } from "./parse-body.js";
import { keptPhoto } from "./photos.js";
import { NOT_PUBLISHED, publishedKioskConfig } from "./publish.js";

// Returning visitors at the kiosk (brief 3, E4; D64, D65). A visitor is
// remembered per site by email, when they sign in with a button that
// remembers visitors (sign-in.ts writes the record), for the site's
// returningVisitorDays after their last visit. The lookup gives only what
// "Is this you, Sam P.?" shows; confirming gives the rest, with the last
// photo while it's kept. Nothing typed is logged.

// A name as the kiosk shows someone not yet confirmed: the first word and
// the last word's initial, as "Sam P.". One word stays as it is.
export function shortName(fullName: string): string {
  const words = fullName.trim().split(/\s+/);
  const first = words[0] ?? "";
  const last = words.length > 1 ? words[words.length - 1] : undefined;
  const initial = last === undefined ? undefined : Array.from(last)[0];
  return initial === undefined
    ? first
    : `${first} ${initial.toLocaleUpperCase("en-AU")}.`;
}

// The last three digits of a phone number, as the kiosk shows it masked.
const phoneEnding = (phone: string): string =>
  phone.replace(/\D/g, "").slice(-3);

// Refused unless the button is on the kiosk, as published for the version
// it reads (D57, D59), and remembers visitors: no other button asks for
// email first, so no other can look anyone up.
async function checkButton(
  client: DatabaseClient,
  siteId: number,
  buttonId: number,
  version: number,
): Promise<void> {
  const config = await publishedKioskConfig(client, siteId, null, version);
  if (config === null) throw new HttpError("not_found", NOT_PUBLISHED);
  const button = config.buttons.find((b) => b.id === buttonId);
  if (button === undefined) {
    throw refusal([
      {
        path: "buttonId",
        rule: "button_not_found",
        sentence:
          "That button isn't on this kiosk any more. Go back to the start and choose again.",
      },
    ]);
  }
  if (button.type === "SIGN_OUT" || !button.returningVisitors) {
    throw refusal([
      {
        path: "buttonId",
        rule: "returning_visitors_off",
        sentence: "This button doesn't recognise returning visitors.",
      },
    ]);
  }
}

// The site's record for the email, while it's still remembered.
const remembered = (
  client: DatabaseClient,
  siteId: number,
  email: string,
  now: Date,
) =>
  client.visitor.findFirst({
    where: { siteId, email, deleteAfter: { gt: now } },
  });

// "Is this you?" (D65): a shortened name, the phone's last three digits,
// the last visit, and who it was to see.
export async function lookUpVisitor(
  client: DatabaseClient,
  siteId: number,
  request: KioskVisitorRequest,
  version: number,
  now = new Date(),
): Promise<KioskVisitorLookup> {
  await checkButton(client, siteId, request.buttonId, version);
  const visitor = await remembered(client, siteId, request.email, now);
  if (visitor === null) return { visitor: null };

  const last = await client.visit.findFirst({
    where: { visitorId: visitor.id },
    orderBy: [{ signedInAt: "desc" }, { id: "desc" }],
    select: { hostName: true, hostDepartmentId: true },
  });
  // A department by its name; a person, the visit's snapshot of their
  // name, shortened. A button that tells its own people has no host.
  const hostName = last?.hostName ?? null;
  const isDepartment = last !== null && last.hostDepartmentId !== null;
  return {
    visitor: {
      shortName: shortName(visitor.fullName),
      phoneEnding: visitor.phone === null ? null : phoneEnding(visitor.phone),
      lastVisitAt: visitor.lastVisitAt.toISOString(),
      lastHostName:
        hostName === null || isDepartment ? hostName : shortName(hostName),
    },
  };
}

// "Yes, that's me" (D65): their answers from last time, and their last
// photo while it's kept (D64), else null, which the kiosk calls expired.
export async function confirmVisitor(
  client: DatabaseClient,
  filesDir: string,
  siteId: number,
  request: KioskVisitorRequest,
  version: number,
  now = new Date(),
): Promise<KioskReturningVisitor> {
  await checkButton(client, siteId, request.buttonId, version);
  const visitor = await remembered(client, siteId, request.email, now);
  if (visitor === null) return { visitor: null };
  const photo = await keptPhoto(client, filesDir, visitor.lastPhotoFileId, now);
  return {
    visitor: {
      fullName: visitor.fullName,
      company: visitor.company,
      phone: visitor.phone,
      photo: photo === null ? null : photo.jpeg.toString("base64"),
    },
  };
}
