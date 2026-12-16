import {
  OpenAPIRegistry,
  OpenApiGeneratorV31,
} from "@asteasolutions/zod-to-openapi";
import {
  Button,
  ButtonList,
  CopyButtonRequest,
  ReorderButtonsRequest,
  SaveButtonRequest,
} from "./schemas/button.js";
import { SiteDepartment, SiteDepartmentList } from "./schemas/department.js";
import {
  AddDeviceRequest,
  Device,
  DeviceList,
  DevicePairingCode,
  KioskCheckIn,
  KioskCheckInRequest,
  KioskPairing,
  KioskPairRequest,
  RenameDeviceRequest,
} from "./schemas/device.js";
import { ErrorResponse } from "./schemas/error.js";
import { UploadImageRequest, UploadedImage } from "./schemas/image.js";
import { HrtSyncStatus } from "./schemas/hrt-sync.js";
import {
  KioskHostSearch,
  KioskHostSearchRequest,
} from "./schemas/host-search.js";
import {
  KIOSK_CONFIG_VERSION_HEADER,
  KioskConfig,
  KioskConfigQuery,
  KioskConfigVersion,
} from "./schemas/kiosk-config.js";
import { Me } from "./schemas/me.js";
import { VisitEvent } from "./schemas/events.js";
import { Organisation } from "./schemas/organisation.js";
import {
  BackupChoicesQuery,
  PeopleQuery,
  PeopleSearchResult,
} from "./schemas/person.js";
import { EmailChain, SitePeople } from "./schemas/site-people.js";
import {
  KioskReturningVisitor,
  KioskVisitorLookup,
  KioskVisitorRequest,
} from "./schemas/returning-visitor.js";
import {
  KioskSignIn,
  KioskSignInRequest,
  SIGN_IN_BODY_LIMIT_BYTES,
} from "./schemas/sign-in.js";
import {
  KioskSignOut,
  KioskSignOutRequest,
  KioskSignedInList,
} from "./schemas/sign-out.js";
import { AwayStatus, SetAwayRequest } from "./schemas/away.js";
import { BackupStatus, SetBackupRequest } from "./schemas/backup.js";
import {
  PersonEmail,
  SetEmailOverrideRequest,
} from "./schemas/person-email.js";
import { RoutingWarnings } from "./schemas/routing-warnings.js";
import { Settings, UpdateSettingsRequest } from "./schemas/settings.js";
import {
  VisitDetail,
  VisitList,
  VisitClaim,
  VisitWindowRequest,
  VisitSignOut,
  VisitsQuery,
} from "./schemas/visit.js";
import {
  CreateSiteRequest,
  Site,
  SiteList,
  UpdateSiteRequest,
} from "./schemas/site.js";
import { z } from "zod";

// Builds the OpenAPI document from the schemas. Only the generator and the
// tests import this module, so the API never loads zod-to-openapi.
//
// OpenAPI 3.1.0, because swift-openapi-generator supports 3.0 and 3.1 but
// only part of 3.2.

const json = (schema: z.ZodType) => ({
  "application/json": { schema },
});

const errorResponses = {
  401: {
    description: "No signed-in identity reached the API",
    content: json(ErrorResponse),
  },
  500: {
    description: "Something went wrong on the server",
    content: json(ErrorResponse),
  },
};

// With a 429: how long to wait, which the kiosk reads.
const retryAfter = z.object({
  "Retry-After": z
    .string()
    .regex(/^\d+$/)
    .describe("How many seconds to wait before trying again"),
});

// Typed through the generator, since the document type lives in a package
// this one doesn't depend on directly.
type OpenApiDocument = ReturnType<OpenApiGeneratorV31["generateDocument"]>;

export function buildOpenApiDocument(): OpenApiDocument {
  const registry = new OpenAPIRegistry();

  registry.registerPath({
    method: "get",
    path: "/api/me",
    operationId: "getMe",
    summary: "The signed-in staff member",
    responses: {
      200: { description: "Who you are signed in as", content: json(Me) },
      ...errorResponses,
    },
  });

  registry.registerPath({
    method: "get",
    path: "/api/organisation",
    operationId: "getOrganisation",
    summary: "The organisation's name and logo",
    responses: {
      200: {
        description: "The name, and where to fetch the logo",
        content: json(Organisation),
      },
      ...errorResponses,
    },
  });

  registry.registerPath({
    method: "post",
    path: "/api/sign-out",
    operationId: "signOutOfDashboard",
    summary: "Clear the sign-in's session cookies",
    description:
      "Only when SIGN_OUT_COOKIES is set (Organisation.signOutClearsCookies): expires those cookies for SIGN_OUT_COOKIE_DOMAIN, so the next page asks to sign in. The forward-auth service's record of the session lasts until it expires. Otherwise 404.",
    responses: {
      204: { description: "The cookies are cleared (Set-Cookie)" },
      ...errorResponses,
    },
  });

  // The image itself, in whichever of the four types the file is.
  const image = { schema: { type: "string" as const, format: "binary" } };
  registry.registerPath({
    method: "get",
    path: "/api/organisation/theme.css",
    operationId: "getOrganisationTheme",
    summary: "The organisation's colours over Primer's, as a stylesheet",
    description:
      "From ORGANISATION_THEME_FILE; an empty stylesheet when none is set. Revalidated by its ETag.",
    responses: {
      200: {
        description: "The stylesheet",
        content: { "text/css": { schema: { type: "string" } } },
      },
      304: { description: "Unchanged since the ETag sent" },
      ...errorResponses,
    },
  });

  registry.registerPath({
    method: "get",
    path: "/api/events",
    operationId: "getEvents",
    summary: "The live updates: a server-sent events stream",
    description:
      "Stays open. Sends `ready` once (data `{}`), `visit` for each change to a visit the caller may see (data a VisitEvent: ids and what happened, never what a visitor typed), and `heartbeat` every 25 seconds (data `{}`). No replay: after reconnecting, fetch the list again.",
    responses: {
      200: {
        description: "The stream; each `visit` message's data is a VisitEvent",
        content: { "text/event-stream": { schema: VisitEvent } },
      },
      429: {
        description: "Too many of the caller's pages have the stream open",
        content: json(ErrorResponse),
      },
      ...errorResponses,
    },
  });

  registry.registerPath({
    method: "get",
    path: "/api/organisation/logo",
    operationId: "getOrganisationLogo",
    summary: "The organisation's logo",
    responses: {
      200: {
        description: "The logo image",
        content: {
          "image/png": image,
          "image/jpeg": image,
          "image/webp": image,
          "image/svg+xml": image,
        },
      },
      404: {
        description: "No logo is set",
        content: json(ErrorResponse),
      },
      ...errorResponses,
    },
  });

  registry.registerPath({
    method: "get",
    path: "/api/hrt-sync",
    operationId: "getHrtSync",
    summary: "Whether the HRT sync is running, and how its last run went",
    responses: {
      200: { description: "The sync's status", content: json(HrtSyncStatus) },
      ...errorResponses,
    },
  });

  registry.registerPath({
    method: "post",
    path: "/api/hrt-sync",
    operationId: "startHrtSync",
    summary: "Start an HRT sync now (admins only)",
    description:
      "Answers at once; the sync runs in the background. Follow it with GET.",
    responses: {
      202: {
        description: "The sync has started",
        content: json(HrtSyncStatus),
      },
      403: {
        description: "Not an admin, or not from the dashboard's own pages",
        content: json(ErrorResponse),
      },
      409: {
        description: "A sync is already running",
        content: json(ErrorResponse),
      },
      ...errorResponses,
    },
  });

  // Brief 2: kiosk configuration, admins only. Changes must come from the
  // dashboard's own pages (the CSRF check), and each records an audit event.
  const adminOnly = {
    403: {
      description: "Not an admin, or not from the dashboard's own pages",
      content: json(ErrorResponse),
    },
  };

  registry.registerPath({
    method: "get",
    path: "/api/sites",
    operationId: "listSites",
    summary: "Every kiosk site, and the locations a new one can be made from",
    responses: {
      200: { description: "The sites", content: json(SiteList) },
      ...adminOnly,
      ...errorResponses,
    },
  });

  registry.registerPath({
    method: "post",
    path: "/api/sites",
    operationId: "createSite",
    summary: "Make a site from an HRT location, with the defaults",
    description:
      "The name and time zone come from the location. The location must be active and have no site yet.",
    request: {
      body: { required: true, content: json(CreateSiteRequest) },
    },
    responses: {
      201: { description: "The new site", content: json(Site) },
      400: {
        description:
          "The body isn't valid, or the location doesn't exist or isn't active (see details)",
        content: json(ErrorResponse),
      },
      ...adminOnly,
      409: {
        description: "The location already has a site",
        content: json(ErrorResponse),
      },
      ...errorResponses,
    },
  });

  const siteId = z.object({
    id: z.number().int().positive().describe("The site's id"),
  });
  const noSite = {
    404: { description: "No site has that id", content: json(ErrorResponse) },
  };

  registry.registerPath({
    method: "get",
    path: "/api/sites/{id}",
    operationId: "getSite",
    summary: "A site's settings",
    request: { params: siteId },
    responses: {
      200: { description: "The site", content: json(Site) },
      ...adminOnly,
      ...noSite,
      ...errorResponses,
    },
  });

  registry.registerPath({
    method: "patch",
    path: "/api/sites/{id}",
    operationId: "updateSite",
    summary: "Change a site's settings",
    description:
      "Only the fields sent change. A change records one audit event; one that changes nothing records none.",
    request: {
      params: siteId,
      body: { required: true, content: json(UpdateSiteRequest) },
    },
    responses: {
      200: { description: "The site, as saved", content: json(Site) },
      400: {
        description:
          "A field breaks a rule, or the change would leave no way to sign out (see details)",
        content: json(ErrorResponse),
      },
      ...adminOnly,
      ...noSite,
      ...errorResponses,
    },
  });

  registry.registerPath({
    method: "delete",
    path: "/api/sites/{id}",
    operationId: "deleteSite",
    summary: "Delete a site that has no visits, buttons or devices",
    description: "Its hidden departments and published setup go with it.",
    request: { params: siteId },
    responses: {
      204: { description: "The site is deleted" },
      ...adminOnly,
      ...noSite,
      409: {
        description:
          "The site still has visits or returning visitors on record (rule site_has_visits), buttons (rule site_has_buttons) or devices (rule site_has_devices)",
        content: json(ErrorResponse),
      },
      ...errorResponses,
    },
  });

  const buttonId = z.object({
    id: z.number().int().positive().describe("The button's id"),
  });
  const noButton = {
    404: { description: "No button has that id", content: json(ErrorResponse) },
  };
  const brokenRules = {
    400: {
      description:
        "The button breaks one or more rules: every one is in details, as a path and a rule",
      content: json(ErrorResponse),
    },
  };

  registry.registerPath({
    method: "get",
    path: "/api/sites/{id}/buttons",
    operationId: "listButtons",
    summary: "A site's buttons, in order, active or not",
    request: { params: siteId },
    responses: {
      200: { description: "The buttons", content: json(ButtonList) },
      ...adminOnly,
      ...noSite,
      ...errorResponses,
    },
  });

  registry.registerPath({
    method: "post",
    path: "/api/sites/{id}/buttons",
    operationId: "createButton",
    summary: "Add a button to the end of a site's list",
    description:
      "The whole button, with its questions, couriers and recipients. Questions and couriers are new, so have no id.",
    request: {
      params: siteId,
      body: { required: true, content: json(SaveButtonRequest) },
    },
    responses: {
      201: { description: "The new button", content: json(Button) },
      ...brokenRules,
      ...adminOnly,
      ...noSite,
      ...errorResponses,
    },
  });

  registry.registerPath({
    method: "get",
    path: "/api/buttons/{id}",
    operationId: "getButton",
    summary: "A button, with its questions, couriers and recipients",
    request: { params: buttonId },
    responses: {
      200: { description: "The button", content: json(Button) },
      ...adminOnly,
      ...noButton,
      ...errorResponses,
    },
  });

  registry.registerPath({
    method: "put",
    path: "/api/buttons/{id}",
    operationId: "saveButton",
    summary: "Save a whole button",
    description:
      "A question or courier sent with its id keeps it; one without is new; one left out is deleted. Recipients are replaced. Positions follow the order sent.",
    request: {
      params: buttonId,
      body: { required: true, content: json(SaveButtonRequest) },
    },
    responses: {
      200: { description: "The button, as saved", content: json(Button) },
      ...brokenRules,
      ...adminOnly,
      ...noButton,
      ...errorResponses,
    },
  });

  // The only active sign-out button, while the home screen's is hidden.
  const lastWayToSignOut = {
    409: {
      description:
        "It's the site's only way to sign out (rule needs_a_way_to_sign_out)",
      content: json(ErrorResponse),
    },
  };

  registry.registerPath({
    method: "get",
    path: "/api/sites/{id}/departments",
    operationId: "listSiteDepartments",
    summary: "A site's departments, with their HRT managers",
    description:
      "Every active department in HRT, in tree order, with its HRT managers, who are told when a visitor picks it (D84), and whether it's on this site's kiosk: a department with no active manager in HRT never is. Hidden ones too.",
    request: { params: siteId },
    responses: {
      200: {
        description: "The departments",
        content: json(SiteDepartmentList),
      },
      ...adminOnly,
      ...noSite,
      ...errorResponses,
    },
  });

  const departmentPath = {
    params: z.object({
      id: z.number().int().positive().describe("The site's id"),
      departmentId: z.number().int().positive().describe("The department's id"),
    }),
  };
  const noDepartment = {
    404: {
      description: "No site has that id, or no active department",
      content: json(ErrorResponse),
    },
  };

  for (const [action, summary, description] of [
    [
      "hide",
      "Leave a department off a site's kiosk",
      "Visitors there can't pick it (D48); it stays in the dashboard's list. Other sites are unchanged.",
    ],
    [
      "show",
      "Put a department back on a site's kiosk",
      "Undoes hide; other sites are unchanged.",
    ],
  ] as const) {
    registry.registerPath({
      method: "post",
      path: `/api/sites/{id}/departments/{departmentId}/${action}`,
      operationId: `${action}SiteDepartment`,
      summary,
      description,
      request: departmentPath,
      responses: {
        200: { description: "The department", content: json(SiteDepartment) },
        ...adminOnly,
        ...noDepartment,
        ...errorResponses,
      },
    });
  }

  for (const [action, summary, description] of [
    [
      "publish",
      "Publish a site's setup to its kiosk",
      "Stores the setup as it is now as what the kiosk shows (D59). With nothing changed since the last publish, changes nothing.",
    ],
    [
      "discard",
      "Discard a site's unpublished changes",
      "Puts the setup back as it was last published, buttons deleted since included, with their ids. With nothing changed, changes nothing.",
    ],
  ] as const) {
    registry.registerPath({
      method: "post",
      path: `/api/sites/{id}/${action}`,
      operationId: `${action}Site`,
      summary,
      description,
      request: { params: siteId },
      responses: {
        200: { description: "The site", content: json(Site) },
        ...adminOnly,
        ...noSite,
        ...(action === "discard"
          ? {
              409: {
                description:
                  "The site has never been published, or what was published can't be put back (see details)",
                content: json(ErrorResponse),
              },
            }
          : {}),
        ...errorResponses,
      },
    });
  }

  registry.registerPath({
    method: "get",
    path: "/api/sites/{id}/kiosk-config",
    operationId: "previewKioskConfig",
    summary: "Preview a site's kiosk configuration",
    description:
      "Built from the site's setup as it is now, for a kiosk reading the version asked for: anything newer is left out (D57). No email addresses, recipients or internal names.",
    request: { params: siteId, query: KioskConfigQuery },
    responses: {
      200: { description: "The configuration", content: json(KioskConfig) },
      400: {
        description: "A version this API doesn't build (see details)",
        content: json(ErrorResponse),
      },
      ...adminOnly,
      404: {
        description:
          "No site has that id, or (published) it hasn't been published",
        content: json(ErrorResponse),
      },
      ...errorResponses,
    },
  });

  registry.registerPath({
    method: "post",
    path: "/api/sites/{id}/hosts/search",
    operationId: "previewHostSearch",
    summary: "Search for a host as a site's kiosk would, from its setup now",
    description:
      "The kiosk's \"Who are you here to see?\" search (D78), for Kiosk setup's Try it: active people at any site by any part of their name, this site's first, then other sites' (with where they're based), then the departments a visitor can pick, as the button's host scope allows. From the site's setup as it is now, unpublished changes included, where the kiosk's own search reads the published setup. The search is in the body, never the URL.",
    request: {
      params: siteId,
      body: { required: true, content: json(KioskHostSearchRequest) },
    },
    responses: {
      200: {
        description: "What matched, at most 20",
        content: json(KioskHostSearch),
      },
      400: {
        description:
          "The body isn't valid (the search is under 2 characters, say), or the button isn't on the kiosk or doesn't ask who the visitor is here to see (see details)",
        content: json(ErrorResponse),
      },
      ...adminOnly,
      ...noSite,
      ...errorResponses,
    },
  });

  registry.registerPath({
    method: "put",
    path: "/api/sites/{id}/buttons/order",
    operationId: "reorderButtons",
    summary: "Put a site's buttons in a new order",
    description:
      "Every one of the site's buttons, active or not, each once. Positions become 0, 1, 2 and so on, in the order sent.",
    request: {
      params: siteId,
      body: { required: true, content: json(ReorderButtonsRequest) },
    },
    responses: {
      200: { description: "The buttons, in order", content: json(ButtonList) },
      400: {
        description:
          "The order repeats, leaves out or adds a button (see details)",
        content: json(ErrorResponse),
      },
      ...adminOnly,
      ...noSite,
      ...errorResponses,
    },
  });

  for (const [action, summary] of [
    ["deactivate", "Take a button off the kiosk, keeping it"],
    ["reactivate", "Put a button back on the kiosk"],
  ] as const) {
    registry.registerPath({
      method: "post",
      path: `/api/buttons/{id}/${action}`,
      operationId: `${action}Button`,
      summary,
      description: "Doing it to a button that's already so changes nothing.",
      request: { params: buttonId },
      responses: {
        200: { description: "The button", content: json(Button) },
        ...adminOnly,
        ...noButton,
        ...(action === "deactivate" ? lastWayToSignOut : {}),
        ...errorResponses,
      },
    });
  }

  registry.registerPath({
    method: "get",
    path: "/api/people",
    operationId: "searchPeople",
    summary: "Search for people to choose as recipients",
    description:
      "Anyone HRT lists, active or not (D49), matched on preferred and legal names, ignoring case, accents and punctuation. Names, department and location only.",
    request: { query: PeopleQuery },
    responses: {
      200: {
        description: "The people found, at most 20",
        content: json(PeopleSearchResult),
      },
      400: {
        description:
          "No search text or too much, or no site with that id (see details)",
        content: json(ErrorResponse),
      },
      ...adminOnly,
      ...errorResponses,
    },
  });

  registry.registerPath({
    method: "get",
    path: "/api/sites/{id}/people",
    operationId: "getSitePeople",
    summary: "A site's people, for the People page",
    description:
      "Everyone HRT places at the site's location, active or not, by name: their email (derived or overridden), today's or a coming away period, their backup, and why they can't be told now, worked out as routing does (D88).",
    request: {
      params: z.object({
        id: z.number().int().positive().describe("The site's id"),
      }),
    },
    responses: {
      200: { description: "The site's people", content: json(SitePeople) },
      ...adminOnly,
      ...noSite,
      ...errorResponses,
    },
  });

  registry.registerPath({
    method: "get",
    path: "/api/me/backup-choices",
    operationId: "searchMyBackupChoices",
    summary: "Search for someone to be your backup",
    description:
      "For anyone HRT has (D117): active people only, never yourself, matched on preferred and legal names as the admins' search is, your own location's people first. Names, department and location only.",
    request: { query: BackupChoicesQuery },
    responses: {
      200: {
        description: "The people found, at most 20",
        content: json(PeopleSearchResult),
      },
      400: {
        description: "No search text or too much (see details)",
        content: json(ErrorResponse),
      },
      403: {
        description: "Your email doesn't match anyone active in HRT",
        content: json(ErrorResponse),
      },
      ...errorResponses,
    },
  });

  const chainDescription =
    "Who gets the person's emails now: them, or down their backup chain past anyone inactive, away today or with no address, as routing follows it (D88). A chain that loops or runs out sends a visit's email to its button's fallback group instead.";
  registry.registerPath({
    method: "get",
    path: "/api/people/{id}/chain",
    operationId: "getPersonChain",
    summary: "Who gets someone's emails now",
    description: `${chainDescription} Anyone HRT lists, active or not.`,
    request: {
      params: z.object({
        id: z.number().int().positive().describe("The person's id"),
      }),
    },
    responses: {
      200: { description: "Their chain", content: json(EmailChain) },
      ...adminOnly,
      404: {
        description: "No person has that id",
        content: json(ErrorResponse),
      },
      ...errorResponses,
    },
  });
  registry.registerPath({
    method: "get",
    path: "/api/me/chain",
    operationId: "getMyChain",
    summary: "Who gets your emails now",
    description: chainDescription,
    responses: {
      200: { description: "Your chain", content: json(EmailChain) },
      403: {
        description: "Your email doesn't match anyone active in HRT",
        content: json(ErrorResponse),
      },
      ...errorResponses,
    },
  });

  registry.registerPath({
    method: "post",
    path: "/api/buttons/{id}/copy",
    operationId: "copyButton",
    summary: "Copy a button to the end of a site's list",
    description:
      "Its questions, couriers and recipients too, with new ids; active or not as it is. To the same site, a duplicate.",
    request: {
      params: buttonId,
      body: { required: true, content: json(CopyButtonRequest) },
    },
    responses: {
      201: { description: "The copy", content: json(Button) },
      400: {
        description:
          "The site doesn't exist, or already has a sign-out button (see details)",
        content: json(ErrorResponse),
      },
      ...adminOnly,
      ...noButton,
      ...errorResponses,
    },
  });

  registry.registerPath({
    method: "delete",
    path: "/api/buttons/{id}",
    operationId: "deleteButton",
    summary: "Delete a button, with its questions, couriers and recipients",
    description:
      "The buttons after it move up, so positions stay 0, 1, 2 and so on.",
    request: { params: buttonId },
    responses: {
      204: { description: "The button is deleted" },
      ...adminOnly,
      ...noButton,
      ...lastWayToSignOut,
      ...errorResponses,
    },
  });

  // Brief 3: kiosk iPads (D70), admins only, each change audited. A
  // pairing code is in the response that makes it, and nowhere else.
  const deviceId = z.object({
    id: z.number().int().positive().describe("The device's id"),
  });
  const noDevice = {
    404: { description: "No device has that id", content: json(ErrorResponse) },
  };

  // Visits (brief 3, F3), for any staff member, limited to what they may
  // see (D69): a visit they may not see is answered as if it didn't exist.
  const visitId = z.object({
    id: z.number().int().positive().describe("The visit's id"),
  });
  const noVisit = {
    404: {
      description: "No visit has that id, or the caller may not see it",
      content: json(ErrorResponse),
    },
  };
  registry.registerPath({
    method: "get",
    path: "/api/visits",
    operationId: "listVisits",
    summary: "A site's visits for a day",
    description:
      "Every visit on site at any time that day, in the site's time zone (signed in that day, or still there from before), that the caller may see, newest first. Admins see every visit, wardens and super users their own site's, people a site notifies all of its visits, and anyone else only the visits they're responsible for (D69).",
    request: { query: VisitsQuery },
    responses: {
      200: { description: "The visits", content: json(VisitList) },
      400: {
        description: "The query isn't valid (see details)",
        content: json(ErrorResponse),
      },
      404: {
        description: "No site has that id",
        content: json(ErrorResponse),
      },
      ...errorResponses,
    },
  });
  registry.registerPath({
    method: "get",
    path: "/api/visits/{id}",
    operationId: "getVisit",
    summary: "A visit, with its answers",
    request: { params: visitId },
    responses: {
      200: { description: "The visit", content: json(VisitDetail) },
      ...noVisit,
      ...errorResponses,
    },
  });
  registry.registerPath({
    method: "get",
    path: "/api/visits/{id}/photo",
    operationId: "getVisitPhoto",
    summary: "A visit's photo",
    description:
      "Anyone who may see the visit may see its photo (D69). Never cached.",
    request: { params: visitId },
    responses: {
      200: {
        description: "The photo",
        content: { "image/jpeg": image },
      },
      404: {
        description:
          "No visit has that id, the caller may not see it, or it has no photo (none was taken, or it has expired)",
        content: json(ErrorResponse),
      },
      ...errorResponses,
    },
  });

  registry.registerPath({
    method: "post",
    path: "/api/visits/{id}/sign-out",
    operationId: "signOutVisit",
    summary: "Sign a visitor out from the dashboard",
    description:
      "For anyone who may act on the visit (D69): admins, the site's wardens and super users, and those responsible for it. Records who did it and an audit event. Signing out a visit already signed out changes nothing and says so. A delivery is never signed in (D82), so it's refused.",
    request: { params: visitId },
    responses: {
      200: {
        description: "Signed out, now or before",
        content: json(VisitSignOut),
      },
      403: {
        description:
          "The caller may see the visit but not act on it, or the request isn't from the dashboard's own pages",
        content: json(ErrorResponse),
      },
      ...noVisit,
      409: {
        description:
          "The visit is a delivery, never signed in (rule delivery_not_signed_in)",
        content: json(ErrorResponse),
      },
      ...errorResponses,
    },
  });

  registry.registerPath({
    method: "post",
    path: "/api/visits/{id}/claim",
    operationId: "claimVisit",
    summary: "Claim a visit: say you're looking after the visitor",
    description:
      "For anyone who may act on the visit (D69) and is one of HRT's people, matched by email. The first claim wins; the others told about the visit are emailed that it's handled. Once claimed, the claimer alone is responsible for it (D96). A visit already claimed, by the caller or anyone else, changes nothing and says so, with who has it. A visitor who has signed out can't be claimed (brief 4, D3).",
    request: { params: visitId },
    responses: {
      200: {
        description: "Claimed, now or before",
        content: json(VisitClaim),
      },
      403: {
        description:
          "The caller may see the visit but not act on it, isn't one of HRT's people, or the request isn't from the dashboard's own pages",
        content: json(ErrorResponse),
      },
      ...noVisit,
      409: {
        description: "The visitor has signed out (rule visit_signed_out)",
        content: json(ErrorResponse),
      },
      ...errorResponses,
    },
  });

  registry.registerPath({
    method: "patch",
    path: "/api/visits/{id}/window",
    operationId: "setVisitWindow",
    summary: "Set when a visitor will leave",
    description:
      "For anyone who may act on the visit (D69). The time is today in the site's zone; it must be still to come and no later than the site's end-of-day sign-out. The visitor is signed out then (VISIT_WINDOW) unless they sign out first; it can be changed again until then. Records an audit event (brief 4, F1; D90).",
    request: {
      params: visitId,
      body: { content: json(VisitWindowRequest), required: true },
    },
    responses: {
      200: {
        description: "The visit, with its new window",
        content: json(VisitDetail),
      },
      400: {
        description:
          "The time isn't HH:MM (rule time_of_day), has passed (window_in_past), or is after the end-of-day sign-out (window_after_end_of_day)",
        content: json(ErrorResponse),
      },
      403: {
        description:
          "The caller may see the visit but not act on it, or the request isn't from the dashboard's own pages",
        content: json(ErrorResponse),
      },
      ...noVisit,
      409: {
        description:
          "The visitor has signed out (rule visit_signed_out), or it's a delivery, never signed in (delivery_not_signed_in)",
        content: json(ErrorResponse),
      },
      ...errorResponses,
    },
  });

  // The settings admins can change (brief 3, F1).
  registry.registerPath({
    method: "get",
    path: "/api/settings",
    operationId: "getSettings",
    summary: "The settings admins can change",
    responses: {
      200: { description: "The settings", content: json(Settings) },
      ...adminOnly,
      ...errorResponses,
    },
  });

  registry.registerPath({
    method: "patch",
    path: "/api/settings",
    operationId: "updateSettings",
    summary: "Change settings",
    description:
      "Changes the settings sent, each recording an audit event; sending what's already set changes nothing and records nothing. Records already written keep the deleteAfter they were given.",
    request: {
      body: { required: true, content: json(UpdateSettingsRequest) },
    },
    responses: {
      200: { description: "The settings, as changed", content: json(Settings) },
      400: {
        description: "The body isn't valid (see details)",
        content: json(ErrorResponse),
      },
      ...adminOnly,
      ...errorResponses,
    },
  });

  const awayErrors = {
    400: {
      description:
        "A date isn't YYYY-MM-DD (rule calendar_date), the first day has passed (away_in_past), the last is before the first (last_before_first), or the last is more than 90 days ahead (too_far_ahead)",
      content: json(ErrorResponse),
    },
  };
  const awayPaths = [
    {
      path: "/api/me/away",
      who: "your own",
      params: undefined,
      forbidden: {
        403: {
          description:
            "Your email doesn't match anyone active in HRT, or a change isn't from the dashboard's own pages",
          content: json(ErrorResponse),
        },
      },
      id: "My",
    },
    {
      path: "/api/people/{id}/away",
      who: "anyone's, for admins",
      params: z.object({
        id: z.number().int().positive().describe("The person's id"),
      }),
      forbidden: {
        ...adminOnly,
        404: {
          description: "No active person has that id",
          content: json(ErrorResponse),
        },
      },
      id: "Person",
    },
  ] as const;
  for (const { path, who, params, forbidden, id } of awayPaths) {
    const request = params === undefined ? {} : { params };
    registry.registerPath({
      method: "get",
      path,
      operationId: `get${id}Away`,
      summary: `An away period: ${who}`,
      description:
        "Today's or a coming away period (brief 4, D91), or none. One that has ended isn't given.",
      request,
      responses: {
        200: {
          description: "The away period, if any",
          content: json(AwayStatus),
        },
        ...forbidden,
        ...errorResponses,
      },
    });
    registry.registerPath({
      method: "put",
      path,
      operationId: `set${id}Away`,
      summary: `Set an away period: ${who}`,
      description:
        "Whole days, first to last inclusive, in the person's site's zone, from today up to 90 days ahead; it replaces any other. While away, their emails go down their backup chain (D88, D91). Recorded with an audit event.",
      request: {
        ...request,
        body: { content: json(SetAwayRequest), required: true },
      },
      responses: {
        200: { description: "Set", content: json(AwayStatus) },
        ...awayErrors,
        ...forbidden,
        ...errorResponses,
      },
    });
    registry.registerPath({
      method: "delete",
      path,
      operationId: `end${id}Away`,
      summary: `End an away period now: ${who}`,
      description:
        "Ends it, or a coming one, at once; with none, nothing changes. Recorded with an audit event when there was one.",
      request,
      responses: {
        200: {
          description: "Ended, or there was none",
          content: json(AwayStatus),
        },
        ...forbidden,
        ...errorResponses,
      },
    });
  }

  const backupPaths = [
    { path: "/api/me/backup", who: "your own", id: "My", params: undefined },
    {
      path: "/api/people/{id}/backup",
      who: "anyone's, for admins",
      id: "Person",
      params: z.object({
        id: z.number().int().positive().describe("The person's id"),
      }),
    },
  ] as const;
  for (const { path, who, id, params } of backupPaths) {
    const request = params === undefined ? {} : { params };
    const forbidden = {
      403: {
        description:
          params === undefined
            ? "Your email doesn't match anyone active in HRT, or a change isn't from the dashboard's own pages"
            : "Not an admin, or not from the dashboard's own pages",
        content: json(ErrorResponse),
      },
      ...(params === undefined
        ? {}
        : {
            404: {
              description: "No active person has that id",
              content: json(ErrorResponse),
            },
          }),
    };
    registry.registerPath({
      method: "get",
      path,
      operationId: `get${id}Backup`,
      summary: `A backup: ${who}`,
      description:
        "Who is told in the person's place when they can't be (away, inactive in HRT, no address), and so on down the chain (brief 4, G2; D88).",
      request,
      responses: {
        200: { description: "The backup, if any", content: json(BackupStatus) },
        ...forbidden,
        ...errorResponses,
      },
    });
    registry.registerPath({
      method: "put",
      path,
      operationId: `set${id}Backup`,
      summary: `Set a backup: ${who}`,
      description:
        "An active person, not themselves, whose own chain doesn't lead back to them. Recorded with an audit event.",
      request: {
        ...request,
        body: { content: json(SetBackupRequest), required: true },
      },
      responses: {
        200: { description: "Set", content: json(BackupStatus) },
        400: {
          description:
            "No active person has the backup's id (rule backup_not_found), it's themselves (backup_is_self), or it would make a loop (backup_loop)",
          content: json(ErrorResponse),
        },
        ...forbidden,
        ...errorResponses,
      },
    });
    registry.registerPath({
      method: "delete",
      path,
      operationId: `remove${id}Backup`,
      summary: `Remove a backup: ${who}`,
      description:
        "With none, nothing changes. Recorded with an audit event when there was one.",
      request,
      responses: {
        200: {
          description: "Removed, or there was none",
          content: json(BackupStatus),
        },
        ...forbidden,
        ...errorResponses,
      },
    });
  }

  const personEmailParams = z.object({
    id: z.number().int().positive().describe("The person's id"),
  });
  const noPerson = {
    404: {
      description: "No active person has that id",
      content: json(ErrorResponse),
    },
  };
  registry.registerPath({
    method: "get",
    path: "/api/people/{id}/email",
    operationId: "getPersonEmail",
    summary: "A person's email address, and any override",
    description:
      "For admins: the address HRT's rule makes, the override set in its place if any, and the one emails go to (brief 4, G3).",
    request: { params: personEmailParams },
    responses: {
      200: { description: "Their address", content: json(PersonEmail) },
      ...adminOnly,
      ...noPerson,
      ...errorResponses,
    },
  });
  registry.registerPath({
    method: "put",
    path: "/api/people/{id}/email",
    operationId: "setPersonEmailOverride",
    summary: "Set an email override",
    description:
      "For admins: emails go to this address instead of the one HRT's rule makes. One equal to that address clears the override. Recorded with an audit event.",
    request: {
      params: personEmailParams,
      body: { content: json(SetEmailOverrideRequest), required: true },
    },
    responses: {
      200: { description: "Set", content: json(PersonEmail) },
      ...adminOnly,
      ...noPerson,
      409: {
        description:
          "Another active person already has that address (rule email_in_use)",
        content: json(ErrorResponse),
      },
      ...errorResponses,
    },
  });
  registry.registerPath({
    method: "delete",
    path: "/api/people/{id}/email",
    operationId: "clearPersonEmailOverride",
    summary: "Clear an email override",
    description:
      "For admins: emails go back to the address HRT's rule makes. Recorded with an audit event when there was one.",
    request: { params: personEmailParams },
    responses: {
      200: {
        description: "Cleared, or there was none",
        content: json(PersonEmail),
      },
      ...adminOnly,
      ...noPerson,
      ...errorResponses,
    },
  });

  registry.registerPath({
    method: "get",
    path: "/api/routing-warnings",
    operationId: "getRoutingWarnings",
    summary: "Where emails would reach nobody now",
    description:
      "Backup loops, people who can't be told with nobody down their chain, and the published buttons and kiosk departments that could reach nobody, from HRT's people, today's away periods and each site's published setup (brief 4, D88).",
    responses: {
      200: { description: "The warnings", content: json(RoutingWarnings) },
      ...adminOnly,
      ...errorResponses,
    },
  });

  registry.registerPath({
    method: "get",
    path: "/api/devices",
    operationId: "listDevices",
    summary: "Every kiosk iPad, with its pairing and what it last reported",
    responses: {
      200: { description: "The devices", content: json(DeviceList) },
      ...adminOnly,
      ...errorResponses,
    },
  });

  const imageId = z.object({
    id: z.number().int().positive().describe("The image's id"),
  });

  registry.registerPath({
    method: "post",
    path: "/api/images",
    operationId: "uploadImage",
    summary:
      "Upload an image for the kiosk: a courier's logo or a directions photo",
    description:
      "A PNG, JPEG or WebP file up to 8 MB, base64. The server keeps its own re-encoding with no metadata: a logo as PNG at most 512 px on its longer side, a photo as JPEG at most 1600 px. Save it with a button by id (a courier's logoImageId, a delivery's directionsImageId); one nothing uses is deleted a day later. The body may be larger than other requests'.",
    request: {
      body: { required: true, content: json(UploadImageRequest) },
    },
    responses: {
      201: { description: "The image kept", content: json(UploadedImage) },
      400: {
        description:
          "The body isn't valid, or the file isn't a PNG, JPEG or WebP image, is too large or has too many pixels (see details)",
        content: json(ErrorResponse),
      },
      ...adminOnly,
      413: {
        description: "The body is larger than an upload's limit",
        content: json(ErrorResponse),
      },
      ...errorResponses,
    },
  });

  registry.registerPath({
    method: "get",
    path: "/api/images/{id}",
    operationId: "getImage",
    summary: "An uploaded image, for the dashboard",
    description: "As kept: never changes, so it may be cached for good.",
    request: { params: imageId },
    responses: {
      200: {
        description: "The image",
        content: { "image/png": image, "image/jpeg": image },
      },
      ...adminOnly,
      404: {
        description: "No image has that id",
        content: json(ErrorResponse),
      },
      ...errorResponses,
    },
  });

  registry.registerPath({
    method: "post",
    path: "/api/devices",
    operationId: "addDevice",
    summary: "Add a device to a site, with a code to pair an iPad",
    description:
      "The code works once, for 10 minutes, and is shown only in this response.",
    request: {
      body: { required: true, content: json(AddDeviceRequest) },
    },
    responses: {
      201: {
        description: "The new device and its code",
        content: json(DevicePairingCode),
      },
      400: {
        description:
          "The body isn't valid, or there's no site with that id (rule site_not_found)",
        content: json(ErrorResponse),
      },
      ...adminOnly,
      ...errorResponses,
    },
  });

  registry.registerPath({
    method: "patch",
    path: "/api/devices/{id}",
    operationId: "renameDevice",
    summary: "Rename a device",
    request: {
      params: deviceId,
      body: { required: true, content: json(RenameDeviceRequest) },
    },
    responses: {
      200: { description: "The device, as saved", content: json(Device) },
      400: {
        description: "The name isn't valid (see details)",
        content: json(ErrorResponse),
      },
      ...adminOnly,
      ...noDevice,
      ...errorResponses,
    },
  });

  registry.registerPath({
    method: "post",
    path: "/api/devices/{id}/pair-again",
    operationId: "pairDeviceAgain",
    summary: "A new pairing code for a device",
    description:
      "Revokes its token at once, if it has one, and replaces any code still waiting. The code works once, for 10 minutes, and is shown only in this response.",
    request: { params: deviceId },
    responses: {
      200: {
        description: "The device and its new code",
        content: json(DevicePairingCode),
      },
      ...adminOnly,
      ...noDevice,
      ...errorResponses,
    },
  });

  registry.registerPath({
    method: "post",
    path: "/api/devices/{id}/unpair",
    operationId: "unpairDevice",
    summary: "Revoke a device's token, and any code waiting",
    description:
      "The iPad is refused from its next request. The device stays, to be paired again. Unpairing a device that isn't paired and has no code changes nothing.",
    request: { params: deviceId },
    responses: {
      200: { description: "The device, unpaired", content: json(Device) },
      ...adminOnly,
      ...noDevice,
      ...errorResponses,
    },
  });

  registry.registerPath({
    method: "delete",
    path: "/api/devices/{id}",
    operationId: "deleteDevice",
    summary: "Delete a device no visit came from",
    request: { params: deviceId },
    responses: {
      204: { description: "The device is deleted" },
      ...adminOnly,
      ...noDevice,
      409: {
        description:
          "A visit came from the device (rule device_has_visits): unpair it instead",
        content: json(ErrorResponse),
      },
      ...errorResponses,
    },
  });

  // Brief 3: the kiosk API. Nothing there takes the dashboard's sign-in;
  // every route but pairing needs a device token.
  registry.registerPath({
    method: "post",
    path: "/api/kiosk/pair",
    operationId: "pairKiosk",
    summary: "Exchange a pairing code for this iPad's token",
    description:
      "A code works once, for 10 minutes. Ten wrong codes within 10 minutes, from any iPad, stop all pairing until they're 10 minutes old (D71).",
    request: {
      body: { required: true, content: json(KioskPairRequest) },
    },
    responses: {
      200: {
        description: "The token, shown this once, and what it's paired as",
        content: json(KioskPairing),
      },
      400: {
        description:
          "The body isn't valid, or the code is wrong, used or expired (rule pairing_code_not_valid)",
        content: json(ErrorResponse),
      },
      429: {
        description: "Pairing is stopped after too many wrong codes",
        headers: retryAfter,
        content: json(ErrorResponse),
      },
      500: errorResponses[500],
    },
  });

  // The routes after pairing: the device's token, and the device's rate
  // limit (D72).
  registry.registerComponent("securitySchemes", "deviceToken", {
    type: "http",
    scheme: "bearer",
    description:
      "The token from POST /api/kiosk/pair. Refused from the moment the device is unpaired",
  });
  const deviceToken = [{ deviceToken: [] }];
  const kioskErrors = {
    401: {
      description: "No token, or one that names no paired device",
      content: json(ErrorResponse),
    },
    429: {
      description: "Over the device's rate limit",
      headers: retryAfter,
      content: json(ErrorResponse),
    },
    500: errorResponses[500],
  };

  // The configuration version the kiosk reads (D57), on routes whose
  // answer depends on it.
  const versionHeader = z.object({
    [KIOSK_CONFIG_VERSION_HEADER]: KioskConfigVersion,
  });

  registry.registerPath({
    method: "post",
    path: "/api/kiosk/check-in",
    operationId: "checkIn",
    summary: "Report the iPad's state, about once a minute",
    description:
      "Records the time, app version and battery. The device counts as online while its check-ins keep coming (DEVICE_ONLINE_MINUTES).",
    security: deviceToken,
    request: {
      headers: versionHeader,
      body: { required: true, content: json(KioskCheckInRequest) },
    },
    responses: {
      200: {
        description:
          "When the site's setup was last published, and its configuration's fingerprint",
        content: json(KioskCheckIn),
      },
      400: {
        description:
          "The body isn't valid, or Kiosk-Config-Version is missing or not a version this server knows (see details)",
        content: json(ErrorResponse),
      },
      ...kioskErrors,
    },
  });

  registry.registerPath({
    method: "get",
    path: "/api/kiosk/config",
    operationId: "getKioskConfig",
    summary: "What this iPad's site shows, as last published",
    description:
      "Built for the version in Kiosk-Config-Version (D57). The ETag is the check-in's configFingerprint: send it back in If-None-Match to get a 304 when nothing has changed.",
    security: deviceToken,
    request: {
      headers: versionHeader.extend({
        "If-None-Match": z
          .string()
          .optional()
          .describe(
            "The ETag of the configuration the kiosk has, or its bare fingerprint (the Swift client percent-encodes header values, so it sends the fingerprint without quotes)",
          ),
      }),
    },
    responses: {
      200: {
        description: "The configuration",
        headers: z.object({
          ETag: z
            .string()
            .describe("The configuration's fingerprint, in double quotes"),
        }),
        content: json(KioskConfig),
      },
      304: { description: "Unchanged since the ETag sent" },
      400: {
        description:
          "Kiosk-Config-Version is missing or not a version this server knows",
        content: json(ErrorResponse),
      },
      404: {
        description: "The site hasn't been published yet",
        content: json(ErrorResponse),
      },
      ...kioskErrors,
    },
  });

  registry.registerPath({
    method: "post",
    path: "/api/kiosk/sign-in",
    operationId: "signIn",
    summary: "Sign a visitor in, or record a delivery",
    description:
      "Checked against the site's published setup, for the version in Kiosk-Config-Version (D57): the button is on it, each answer is to one of its questions and suits it, every required question is answered, and the host and courier are ones it offers. A photo just taken comes in the same request (D63) and is refused if it isn't a JPEG or is too large; a returning visitor can use the one kept from last time instead (D64), refused as photo_expired once it's gone. A sign-in refused for any reason saves nothing. A delivery is recorded as DELIVERED, never signed in (D82). Sent again with the same signInKey, it gives the first sign-in's answer and makes no second visit (D76).",
    security: deviceToken,
    request: {
      headers: versionHeader,
      body: { required: true, content: json(KioskSignInRequest) },
    },
    responses: {
      201: {
        description: "Signed in, now or by the first request with this key",
        content: json(KioskSignIn),
      },
      400: {
        description:
          "The body isn't valid, an answer doesn't fit the published setup, or Kiosk-Config-Version is missing or not a version this server knows (see details). Nothing is saved",
        content: json(ErrorResponse),
      },
      404: {
        description: "The site hasn't been published yet",
        content: json(ErrorResponse),
      },
      413: {
        description: `The request is over ${String(SIGN_IN_BODY_LIMIT_BYTES / 1024 / 1024)} MiB`,
        content: json(ErrorResponse),
      },
      ...kioskErrors,
    },
  });

  // The sign-out screen (E5).
  registry.registerPath({
    method: "get",
    path: "/api/kiosk/signed-in",
    operationId: "listSignedIn",
    summary: "Who is signed in at this site",
    description:
      "Every visit at the device's site still signed in, earliest first, with names shortened as the screen shows them. Deliveries are never signed in (D82), so never listed.",
    security: deviceToken,
    responses: {
      200: { description: "The list", content: json(KioskSignedInList) },
      ...kioskErrors,
    },
  });
  registry.registerPath({
    method: "post",
    path: "/api/kiosk/sign-out",
    operationId: "signOut",
    summary: "Sign a visitor out at the kiosk",
    description:
      "Signs out a visit at the device's site, recording the device. Signing out twice is harmless: the second time changes nothing and says so (alreadySignedOut). A delivery is never signed in (D82), so it's refused.",
    security: deviceToken,
    request: {
      body: { required: true, content: json(KioskSignOutRequest) },
    },
    responses: {
      200: {
        description: "Signed out, now or before",
        content: json(KioskSignOut),
      },
      400: {
        description: "The body isn't valid (see details)",
        content: json(ErrorResponse),
      },
      404: {
        description: "No such visit at this site",
        content: json(ErrorResponse),
      },
      409: {
        description:
          "The visit is a delivery, never signed in (rule delivery_not_signed_in)",
        content: json(ErrorResponse),
      },
      ...kioskErrors,
    },
  });

  // Returning visitors (D65): the lookup, then the details once confirmed.
  const visitorErrors = {
    400: {
      description:
        "The body isn't valid, the button isn't on the kiosk or doesn't remember visitors, or Kiosk-Config-Version is missing or not a version this server knows (see details)",
      content: json(ErrorResponse),
    },
    404: {
      description: "The site hasn't been published yet",
      content: json(ErrorResponse),
    },
    ...kioskErrors,
  };
  registry.registerPath({
    method: "post",
    path: "/api/kiosk/visitors/lookup",
    operationId: "lookUpVisitor",
    summary: "Look a returning visitor up by email",
    description:
      "Gives only what the \"Is this you?\" screen shows: a shortened name, the phone's last three digits, the last visit and who it was to see. A visitor is remembered per site, for the site's returningVisitorDays after their last visit. Counts against the lookup limit (D72).",
    security: deviceToken,
    request: {
      headers: versionHeader,
      body: { required: true, content: json(KioskVisitorRequest) },
    },
    responses: {
      200: {
        description: "The visitor, or null when the site doesn't know them",
        content: json(KioskVisitorLookup),
      },
      ...visitorErrors,
    },
  });
  registry.registerPath({
    method: "post",
    path: "/api/kiosk/visitors/confirm",
    operationId: "confirmVisitor",
    summary: "A returning visitor's details, once they confirm it's them",
    description:
      "Their answers from last time, to fill in the button's questions, and their last photo while it's kept (D64). Counts against the lookup limit (D72).",
    security: deviceToken,
    request: {
      headers: versionHeader,
      body: { required: true, content: json(KioskVisitorRequest) },
    },
    responses: {
      200: {
        description: "The visitor, or null when the site doesn't know them",
        content: json(KioskReturningVisitor),
      },
      ...visitorErrors,
    },
  });

  // Host search (D2, D78): "Who are you here to see?".
  registry.registerPath({
    method: "post",
    path: "/api/kiosk/hosts/search",
    operationId: "searchHosts",
    summary: "Search for the person or department a visitor is here to see",
    description:
      "Active people at any site by any part of their name, case and accents ignored, and the departments a visitor can pick, as the button's host scope allows: this site's people first, then other sites' (with where they're based), then departments. Never an email or a mobile. Counts against the search limit (D72).",
    security: deviceToken,
    request: {
      headers: versionHeader,
      body: { required: true, content: json(KioskHostSearchRequest) },
    },
    responses: {
      200: {
        description: "What matched, at most 20",
        content: json(KioskHostSearch),
      },
      400: {
        description:
          "The body isn't valid (the search is under 2 characters, say), the button isn't on the kiosk or doesn't ask who the visitor is here to see, or Kiosk-Config-Version is missing or not a version this server knows (see details)",
        content: json(ErrorResponse),
      },
      404: {
        description: "The site hasn't been published yet",
        content: json(ErrorResponse),
      },
      ...kioskErrors,
    },
  });

  registry.registerPath({
    method: "get",
    path: "/api/kiosk/images/{id}",
    operationId: "getKioskImage",
    summary: "An image the kiosk's configuration names",
    description:
      "A courier's logo or a delivery's directions photo, as the configuration's logoUrl or directionsPhotoUrl gives it: only an image the site's published setup uses. It never changes, so it may be kept.",
    security: deviceToken,
    request: { params: imageId },
    responses: {
      200: {
        description: "The image",
        content: { "image/png": image, "image/jpeg": image },
      },
      404: {
        description: "No image the site's published setup uses has that id",
        content: json(ErrorResponse),
      },
      ...kioskErrors,
    },
  });

  registry.registerPath({
    method: "get",
    path: "/api/kiosk/logo",
    operationId: "getKioskLogo",
    summary: "The organisation's logo, for the kiosk",
    security: deviceToken,
    responses: {
      200: {
        description: "The logo image",
        content: {
          "image/png": image,
          "image/jpeg": image,
          "image/webp": image,
          "image/svg+xml": image,
        },
      },
      404: { description: "No logo is set", content: json(ErrorResponse) },
      ...kioskErrors,
    },
  });

  return new OpenApiGeneratorV31([
    ...registry.definitions,
    { type: "schema", schema: KioskConfig },
  ]).generateDocument({
    openapi: "3.1.0",
    info: {
      title: "NextReception API",
      // Matches package.json. Versioning starts with the first release.
      version: "0.0.0",
    },
  });
}

// The exact text of openapi.json, so the file and the drift check agree.
export function serialiseOpenApiDocument(): string {
  return `${JSON.stringify(buildOpenApiDocument(), null, 2)}\n`;
}
