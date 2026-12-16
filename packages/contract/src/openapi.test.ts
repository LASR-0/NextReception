import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { buildOpenApiDocument, serialiseOpenApiDocument } from "./openapi.js";
import { FieldType } from "./schemas/kiosk-enums.js";

describe("the OpenAPI document", () => {
  const doc = buildOpenApiDocument();

  test("is OpenAPI 3.1.0, which swift-openapi-generator supports", () => {
    expect(doc.openapi).toBe("3.1.0");
  });

  test("names each schema as a component", () => {
    expect(Object.keys(doc.components?.schemas ?? {}).sort()).toEqual([
      "AddDeviceRequest",
      "AwayStatus",
      "BackupLoop",
      "BackupStatus",
      "Button",
      "ButtonField",
      "ButtonFieldInput",
      "ButtonList",
      "ButtonRecipient",
      "ButtonRoutingWarning",
      "ButtonType",
      "ChainStep",
      "CopyButtonRequest",
      "Courier",
      "CourierInput",
      "CourierRouting",
      "CreateSiteRequest",
      "DepartmentButtonRecipient",
      "DepartmentRecipientInput",
      "DepartmentRoutingWarning",
      "Device",
      "DeviceList",
      "DevicePairing",
      "DevicePairingCode",
      "DeviceSite",
      "EmailChain",
      "ErrorCode",
      "ErrorDetail",
      "ErrorResponse",
      "FieldType",
      "HomeLayout",
      "HostScope",
      "HrtSyncStatus",
      "IconPreset",
      "ImageKind",
      "JobTitleButtonRecipient",
      "JobTitleRecipientInput",
      "KioskAnswer",
      "KioskButton",
      "KioskCheckIn",
      "KioskCheckInButton",
      "KioskCheckInRequest",
      "KioskChoiceAnswer",
      "KioskChoiceField",
      "KioskConfig",
      "KioskCourier",
      "KioskCourierAnswer",
      "KioskDateAnswer",
      "KioskDeliveryButton",
      "KioskDepartment",
      "KioskEmailAnswer",
      "KioskField",
      "KioskHostAnswer",
      "KioskHostDepartment",
      "KioskHostDepartmentResult",
      "KioskHostPerson",
      "KioskHostPersonResult",
      "KioskHostPick",
      "KioskHostResult",
      "KioskHostSearch",
      "KioskHostSearchRequest",
      "KioskNameAnswer",
      "KioskNotifyButton",
      "KioskNumberAnswer",
      "KioskPairRequest",
      "KioskPairing",
      "KioskPhoneAnswer",
      "KioskPhotoAnswer",
      "KioskPhotoKept",
      "KioskPhotoPick",
      "KioskPhotoTaken",
      "KioskReturningVisitor",
      "KioskSignIn",
      "KioskSignInRequest",
      "KioskSignOut",
      "KioskSignOutButton",
      "KioskSignOutRequest",
      "KioskSignedInList",
      "KioskSignedInVisitor",
      "KioskSimpleField",
      "KioskSite",
      "KioskTextAnswer",
      "KioskTheme",
      "KioskThemeColours",
      "KioskVisitorLookup",
      "KioskVisitorRequest",
      "KioskYesNoAnswer",
      "Me",
      "Organisation",
      "PeopleSearchResult",
      "PersonButtonRecipient",
      "PersonEmail",
      "PersonRecipientInput",
      "PersonSummary",
      "RecipientDepartment",
      "RecipientInput",
      "RecipientRole",
      "RenameDeviceRequest",
      "ReorderButtonsRequest",
      "RoutingDeadEnd",
      "RoutingWarnings",
      "SaveButtonRequest",
      "SetAwayRequest",
      "SetBackupRequest",
      "SetEmailOverrideRequest",
      "Settings",
      "Site",
      "SiteChoice",
      "SiteDepartment",
      "SiteDepartmentList",
      "SiteList",
      "SiteLocation",
      "SitePeople",
      "SitePerson",
      "SiteSummary",
      "ThemeMode",
      "ToldEmail",
      "UpdateSettingsRequest",
      "UpdateSiteRequest",
      "UploadImageRequest",
      "UploadedImage",
      "VisitAnswerSummary",
      "VisitChange",
      "VisitClaim",
      "VisitDetail",
      "VisitEvent",
      "VisitList",
      "VisitSignOut",
      "VisitStatus",
      "VisitSummary",
      "VisitTold",
      "VisitWindowRequest",
      "WarnedPerson",
    ]);
  });

  test("describes the site routes by reference to their schemas", () => {
    const sites = doc.paths?.["/api/sites"];
    const ref = (name: string) => ({
      content: {
        "application/json": {
          schema: { $ref: `#/components/schemas/${name}` },
        },
      },
    });
    expect(sites?.get?.responses?.["200"]).toMatchObject(ref("SiteList"));
    expect(sites?.post?.requestBody).toMatchObject({
      required: true,
      ...ref("CreateSiteRequest"),
    });
    expect(sites?.post?.responses?.["201"]).toMatchObject(ref("Site"));
    const site = doc.paths?.["/api/sites/{id}"];
    expect(site?.get?.responses?.["200"]).toMatchObject(ref("Site"));
    expect(site?.patch?.requestBody).toMatchObject(ref("UpdateSiteRequest"));
    expect(site?.patch?.responses?.["200"]).toMatchObject(ref("Site"));
    expect(site?.patch?.parameters).toMatchObject([
      { name: "id", in: "path", required: true, schema: { type: "integer" } },
    ]);
    expect(site?.delete?.responses?.["204"]).toEqual({
      description: "The site is deleted",
    });
    expect(Object.keys(site?.delete?.responses ?? {}).sort()).toEqual([
      "204",
      "401",
      "403",
      "404",
      "409",
      "500",
    ]);
    expect(Object.keys(sites?.post?.responses ?? {}).sort()).toEqual([
      "201",
      "400",
      "401",
      "403",
      "409",
      "500",
    ]);
  });

  test("describes the button routes by reference to their schemas", () => {
    const ref = (name: string) => ({
      content: {
        "application/json": {
          schema: { $ref: `#/components/schemas/${name}` },
        },
      },
    });
    const forSite = doc.paths?.["/api/sites/{id}/buttons"];
    const one = doc.paths?.["/api/buttons/{id}"];
    expect(forSite?.get?.responses?.["200"]).toMatchObject(ref("ButtonList"));
    expect(forSite?.post?.requestBody).toMatchObject(ref("SaveButtonRequest"));
    expect(forSite?.post?.responses?.["201"]).toMatchObject(ref("Button"));
    expect(one?.get?.responses?.["200"]).toMatchObject(ref("Button"));
    expect(one?.put?.requestBody).toMatchObject(ref("SaveButtonRequest"));
    expect(one?.put?.responses?.["200"]).toMatchObject(ref("Button"));
    expect(Object.keys(one?.delete?.responses ?? {}).sort()).toEqual([
      "204",
      "401",
      "403",
      "404",
      "409",
      "500",
    ]);
    const reorder = doc.paths?.["/api/sites/{id}/buttons/order"]?.put;
    expect(reorder?.requestBody).toMatchObject(ref("ReorderButtonsRequest"));
    expect(reorder?.responses?.["200"]).toMatchObject(ref("ButtonList"));
    for (const action of ["deactivate", "reactivate"]) {
      const post = doc.paths?.[`/api/buttons/{id}/${action}`]?.post;
      expect(post?.requestBody).toBeUndefined();
      expect(post?.responses?.["200"]).toMatchObject(ref("Button"));
    }
    expect(
      doc.paths?.["/api/sites/{id}/departments"]?.get?.responses?.["200"],
    ).toMatchObject(ref("SiteDepartmentList"));
    // Custom contacts went with D84.
    expect(
      doc.paths?.["/api/sites/{id}/departments/{departmentId}/contacts"],
    ).toBeUndefined();
    for (const action of ["hide", "show"]) {
      const post =
        doc.paths?.[`/api/sites/{id}/departments/{departmentId}/${action}`]
          ?.post;
      expect(post?.requestBody).toBeUndefined();
      expect(post?.responses?.["200"]).toMatchObject(ref("SiteDepartment"));
    }
    const kiosk = doc.paths?.["/api/sites/{id}/kiosk-config"]?.get;
    expect(kiosk?.parameters).toMatchObject([
      { name: "id", in: "path" },
      { name: "version", in: "query", required: false },
      { name: "source", in: "query", required: false },
    ]);
    for (const action of ["publish", "discard"]) {
      const post = doc.paths?.[`/api/sites/{id}/${action}`]?.post;
      expect(post?.requestBody).toBeUndefined();
      expect(post?.responses?.["200"]).toMatchObject(ref("Site"));
    }
    expect(kiosk?.responses?.["200"]).toMatchObject(ref("KioskConfig"));
    const people = doc.paths?.["/api/people"]?.get;
    expect(people?.parameters).toMatchObject([
      { name: "query", in: "query", required: true },
      { name: "siteId", in: "query", required: false },
    ]);
    expect(people?.responses?.["200"]).toMatchObject(ref("PeopleSearchResult"));
    const copy = doc.paths?.["/api/buttons/{id}/copy"]?.post;
    expect(copy?.requestBody).toMatchObject(ref("CopyButtonRequest"));
    expect(copy?.responses?.["201"]).toMatchObject(ref("Button"));
  });

  test("describes the device routes by reference to their schemas", () => {
    const ref = (name: string) => ({
      content: {
        "application/json": {
          schema: { $ref: `#/components/schemas/${name}` },
        },
      },
    });
    const all = doc.paths?.["/api/devices"];
    const one = doc.paths?.["/api/devices/{id}"];
    expect(all?.get?.responses?.["200"]).toMatchObject(ref("DeviceList"));
    expect(all?.post?.requestBody).toMatchObject({
      required: true,
      ...ref("AddDeviceRequest"),
    });
    expect(all?.post?.responses?.["201"]).toMatchObject(
      ref("DevicePairingCode"),
    );
    expect(one?.patch?.requestBody).toMatchObject(ref("RenameDeviceRequest"));
    expect(one?.patch?.responses?.["200"]).toMatchObject(ref("Device"));
    expect(Object.keys(one?.delete?.responses ?? {}).sort()).toEqual([
      "204",
      "401",
      "403",
      "404",
      "409",
      "500",
    ]);
    const again = doc.paths?.["/api/devices/{id}/pair-again"]?.post;
    expect(again?.requestBody).toBeUndefined();
    expect(again?.responses?.["200"]).toMatchObject(ref("DevicePairingCode"));
    const unpair = doc.paths?.["/api/devices/{id}/unpair"]?.post;
    expect(unpair?.requestBody).toBeUndefined();
    expect(unpair?.responses?.["200"]).toMatchObject(ref("Device"));
  });

  test("describes kiosk pairing, which needs no sign-in", () => {
    const pair = doc.paths?.["/api/kiosk/pair"]?.post;
    expect(pair?.requestBody).toMatchObject({
      required: true,
      content: {
        "application/json": {
          schema: { $ref: "#/components/schemas/KioskPairRequest" },
        },
      },
    });
    expect(pair?.responses?.["200"]).toMatchObject({
      content: {
        "application/json": {
          schema: { $ref: "#/components/schemas/KioskPairing" },
        },
      },
    });
    expect(Object.keys(pair?.responses ?? {}).sort()).toEqual([
      "200",
      "400",
      "429",
      "500",
    ]);
  });

  test("describes the returning-visitor lookup and confirmation, with the email in the body", () => {
    for (const [path, response] of [
      ["/api/kiosk/visitors/lookup", "KioskVisitorLookup"],
      ["/api/kiosk/visitors/confirm", "KioskReturningVisitor"],
    ] as const) {
      const operation = doc.paths?.[path]?.post;
      expect(operation?.security).toEqual([{ deviceToken: [] }]);
      expect(operation?.parameters).toMatchObject([
        { name: "Kiosk-Config-Version", in: "header", required: true },
      ]);
      expect(operation?.requestBody).toMatchObject({
        required: true,
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/KioskVisitorRequest" },
          },
        },
      });
      expect(operation?.responses?.["200"]).toMatchObject({
        content: {
          "application/json": {
            schema: { $ref: `#/components/schemas/${response}` },
          },
        },
      });
      expect(Object.keys(operation?.responses ?? {}).sort()).toEqual([
        "200",
        "400",
        "401",
        "404",
        "429",
        "500",
      ]);
    }
  });

  test("describes the sign-in, with an answer for each question type", () => {
    const signIn = doc.paths?.["/api/kiosk/sign-in"]?.post;
    expect(signIn?.security).toEqual([{ deviceToken: [] }]);
    expect(signIn?.parameters).toMatchObject([
      { name: "Kiosk-Config-Version", in: "header", required: true },
    ]);
    expect(signIn?.requestBody).toMatchObject({
      required: true,
      content: {
        "application/json": {
          schema: { $ref: "#/components/schemas/KioskSignInRequest" },
        },
      },
    });
    expect(signIn?.responses?.["201"]).toMatchObject({
      content: {
        "application/json": {
          schema: { $ref: "#/components/schemas/KioskSignIn" },
        },
      },
    });
    expect(Object.keys(signIn?.responses ?? {}).sort()).toEqual([
      "201",
      "400",
      "401",
      "404",
      "413",
      "429",
      "500",
    ]);

    // Every question type has a case of its own.
    const answer = doc.components?.schemas?.KioskAnswer as {
      discriminator?: { propertyName: string; mapping: Record<string, string> };
    };
    expect(answer.discriminator?.propertyName).toBe("type");
    expect(Object.keys(answer.discriminator?.mapping ?? {}).sort()).toEqual(
      [...FieldType.options].sort(),
    );
  });

  test("describes the check-in, behind the device token", () => {
    expect(doc.components?.securitySchemes?.deviceToken).toMatchObject({
      type: "http",
      scheme: "bearer",
    });
    const checkIn = doc.paths?.["/api/kiosk/check-in"]?.post;
    expect(checkIn?.security).toEqual([{ deviceToken: [] }]);
    expect(checkIn?.parameters).toMatchObject([
      {
        name: "Kiosk-Config-Version",
        in: "header",
        required: true,
        schema: { type: "string", pattern: "^[1-9]\\d{0,3}$" },
      },
    ]);
    expect(checkIn?.requestBody).toMatchObject({
      required: true,
      content: {
        "application/json": {
          schema: { $ref: "#/components/schemas/KioskCheckInRequest" },
        },
      },
    });
    expect(checkIn?.responses?.["200"]).toMatchObject({
      content: {
        "application/json": {
          schema: { $ref: "#/components/schemas/KioskCheckIn" },
        },
      },
    });
    expect(Object.keys(checkIn?.responses ?? {}).sort()).toEqual([
      "200",
      "400",
      "401",
      "429",
      "500",
    ]);
    // Pairing is how a token is had, so it needs none.
    expect(doc.paths?.["/api/kiosk/pair"]?.post?.security).toBeUndefined();
  });

  test("describes what the kiosk reads, behind the device token", () => {
    const config = doc.paths?.["/api/kiosk/config"]?.get;
    expect(config?.security).toEqual([{ deviceToken: [] }]);
    expect(config?.parameters).toMatchObject([
      { name: "Kiosk-Config-Version", in: "header", required: true },
      { name: "If-None-Match", in: "header", required: false },
    ]);
    expect(config?.responses?.["200"]).toMatchObject({
      headers: { ETag: { schema: { type: "string" } } },
      content: {
        "application/json": {
          schema: { $ref: "#/components/schemas/KioskConfig" },
        },
      },
    });
    expect(Object.keys(config?.responses ?? {}).sort()).toEqual([
      "200",
      "304",
      "400",
      "401",
      "404",
      "429",
      "500",
    ]);
    const logo = doc.paths?.["/api/kiosk/logo"]?.get;
    expect(logo?.security).toEqual([{ deviceToken: [] }]);
    const ok = logo?.responses?.["200"] as
      { content?: Record<string, unknown> } | undefined;
    expect(Object.keys(ok?.content ?? {})).toContain("image/svg+xml");
  });

  test("describes GET /api/me by reference to the Me schema", () => {
    const getMe = doc.paths?.["/api/me"]?.get;
    expect(getMe?.operationId).toBe("getMe");
    expect(getMe?.responses?.["200"]).toMatchObject({
      content: {
        "application/json": { schema: { $ref: "#/components/schemas/Me" } },
      },
    });
  });

  test("describes GET /api/organisation by reference to its schema", () => {
    expect(
      doc.paths?.["/api/organisation"]?.get?.responses?.["200"],
    ).toMatchObject({
      content: {
        "application/json": {
          schema: { $ref: "#/components/schemas/Organisation" },
        },
      },
    });
  });

  test("describes the logo as an image in one of four types", () => {
    const ok = doc.paths?.["/api/organisation/logo"]?.get?.responses?.[
      "200"
    ] as { content?: Record<string, unknown> } | undefined;
    expect(Object.keys(ok?.content ?? {}).sort()).toEqual([
      "image/jpeg",
      "image/png",
      "image/svg+xml",
      "image/webp",
    ]);
  });

  test("gives every error response the ErrorResponse shape", () => {
    const operations = Object.entries(doc.paths ?? {}).flatMap(([path, item]) =>
      [item.get, item.post]
        .filter((op) => op !== undefined)
        .map((op) => [path, op.responses ?? {}] as const),
    );
    for (const [path, responses] of operations) {
      const errors = Object.keys(responses).filter((s) => Number(s) >= 400);
      // Pairing is the one route that needs no sign-in or token.
      if (path !== "/api/kiosk/pair") expect(errors, path).toContain("401");
      for (const status of errors) {
        expect(responses[status], `${path} ${status}`).toMatchObject({
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/ErrorResponse" },
            },
          },
        });
      }
    }
  });
});

// The drift check. The Swift client is generated from the committed file, so
// it must always match the schemas. Fixing a failure: run `pnpm openapi` and
// commit packages/contract/openapi.json.
test("every operation has its own id, as the Swift generator needs", () => {
  const ids = Object.values(buildOpenApiDocument().paths ?? {}).flatMap(
    (item) =>
      Object.values(item).flatMap((operation: unknown) =>
        typeof operation === "object" &&
        operation !== null &&
        "operationId" in operation
          ? [String(operation.operationId)]
          : [],
      ),
  );
  expect(ids.length).toBeGreaterThan(40);
  expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
});

test("the committed openapi.json matches the schemas", () => {
  const committed = readFileSync(
    new URL("../openapi.json", import.meta.url),
    "utf8",
  );
  expect(
    committed,
    "openapi.json is out of date: run `pnpm openapi` and commit it",
  ).toBe(serialiseOpenApiDocument());
});
