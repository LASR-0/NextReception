import type { KioskSignOut, KioskSignedInList } from "@nextreception/contract";
import type { Database, DatabaseClient } from "./db.js";
import { HttpError } from "./errors.js";
import type { KioskDevice } from "./kiosk-auth.js";
import { shortHostName, shortName } from "./names.js";
import { DELIVERY_NOT_SIGNED_IN } from "./routes/path-id.js";

// The kiosk's sign-out screen (brief 3, E5). The device's site comes from
// its token: an iPad lists and signs out only its own site's visitors.

// Everyone still signed in at the site, earliest first, as the screen
// shows them. Deliveries are never signed in (D82), so never here.
export async function signedInVisitors(
  client: DatabaseClient,
  siteId: number,
): Promise<KioskSignedInList> {
  const visits = await client.visit.findMany({
    where: { siteId, status: "SIGNED_IN" },
    orderBy: [{ signedInAt: "asc" }, { id: "asc" }],
    select: {
      id: true,
      visitorName: true,
      hostName: true,
      hostDepartmentId: true,
      buttonLabel: true,
      signedInAt: true,
    },
  });
  return {
    visitors: visits.map((visit) => ({
      visitId: visit.id,
      shortName: shortName(visit.visitorName),
      hostName: shortHostName(visit),
      buttonLabel: visit.buttonLabel,
      signedInAt: visit.signedInAt.toISOString(),
    })),
  };
}

// Signs a visit at the device's site out, recording the device by name, as
// it's called then (the data model's signedOutBy). Signing out twice is
// harmless: the second time changes nothing and says so. A delivery is
// refused: it was never signed in (D82). No audit event:
// those record what staff do.
export async function signOutAtKiosk(
  db: Database,
  device: KioskDevice,
  visitId: number,
  now = new Date(),
): Promise<KioskSignOut> {
  return db.$transaction(async (tx) => {
    const visit = await tx.visit.findFirst({
      where: { id: visitId, siteId: device.siteId },
      select: { visitorName: true, status: true },
    });
    if (visit === null) {
      throw new HttpError(
        "not_found",
        "We can't find that visit. Go back and try again.",
      );
    }
    if (visit.status === "DELIVERED") {
      throw new HttpError("conflict", DELIVERY_NOT_SIGNED_IN, [
        { path: "visitId", rule: "delivery_not_signed_in" },
      ]);
    }
    const { name } = await tx.device.findUniqueOrThrow({
      where: { id: device.id },
      select: { name: true },
    });
    // Only one of two taps at once finds it still signed in.
    const { count } = await tx.visit.updateMany({
      where: { id: visitId, status: "SIGNED_IN" },
      data: {
        status: "SIGNED_OUT",
        signedOutAt: now,
        signOutMethod: "KIOSK",
        signedOutBy: name,
      },
    });
    return {
      shortName: shortName(visit.visitorName),
      alreadySignedOut: count === 0,
    };
  });
}
