import Foundation
import OpenAPIRuntime

// The generated code is written beside this file, in Generated/ (not
// committed). Naming the configuration here fails the build if the
// contract stops describing it.
public typealias KioskConfiguration = Components.Schemas.KioskConfig

// Values the kiosk will build and read, written with the generated types
// (brief 3, lead 4). ContractRun checks each against the JSON in
// Examples/, which the contract's own tests read through its zod schemas,
// so the Swift client and the API agree on the shape sent.
public enum Examples {
    // A sign-in with an answer of every kind a question takes (E2, E3).
    public static let signInRequest = Components.Schemas.KioskSignInRequest(
        signInKey: "E621E1F8-C36C-495A-93FC-0C247A3E6E5F",
        buttonId: 1,
        answers: [
            .FULL_NAME(.init(_type: .FULL_NAME, fieldId: 1, value: "Sam Visitor")),
            .COMPANY(.init(_type: .COMPANY, fieldId: 2, value: "Example Pty Ltd")),
            .EMAIL(.init(_type: .EMAIL, fieldId: 3, value: "sam.visitor@example.com")),
            .PHONE(.init(_type: .PHONE, fieldId: 4, value: "0400 000 000")),
            .HOST(.init(_type: .HOST, fieldId: 5, host: .PERSON(.init(kind: .PERSON, personId: 7)))),
            .TEXT(.init(_type: .TEXT, fieldId: 6, value: "Here for the audit")),
            .YES_NO(.init(_type: .YES_NO, fieldId: 7, value: true)),
            .CHOICE(.init(_type: .CHOICE, fieldId: 8, value: "Truck")),
            .NUMBER(.init(_type: .NUMBER, fieldId: 9, value: 2.5)),
            .DATE(.init(_type: .DATE, fieldId: 10, value: "2026-11-30")),
            .COURIER(.init(_type: .COURIER, fieldId: 11, courierId: 3)),
            .HOST(.init(_type: .HOST, fieldId: 12, host: .DEPARTMENT(.init(kind: .DEPARTMENT, departmentId: 4)))),
            // A photo just taken (E3, D63), its bytes base64 in the JSON:
            // here only a JPEG's first four, so the check sees them decoded
            // exactly. A real sign-in has one photo answer or none.
            .PHOTO(.init(_type: .PHOTO, fieldId: 13, photo: .TAKEN(.init(kind: .TAKEN, jpeg: [0xFF, 0xD8, 0xFF, 0xE0])))),
            // A returning visitor's kept photo ("Use this photo", E4).
            .PHOTO(.init(_type: .PHOTO, fieldId: 14, photo: .KEPT(.init(kind: .KEPT)))),
        ]
    )

    // The request as the client sends it, with the configuration version
    // in its header. The device token is added by a middleware in the app,
    // as the generator leaves authentication to it.
    public static let signInInput = Operations.signIn.Input(
        headers: .init(Kiosk_hyphen_Config_hyphen_Version: "1"),
        body: .json(signInRequest)
    )

    // What the Thanks screen is given: "Alex has been told you're here"
    // (D94).
    public static let signIn = Components.Schemas.KioskSignIn(
        visitId: 42,
        hostName: "Alex Example",
        toldCount: 1,
        toldFirstName: "Alex"
    )

    // The API writes dates in UTC with milliseconds, so the app reads them
    // with this transcoder (in the client's Configuration): the default
    // one refuses them.
    public static let dateTranscoder: any DateTranscoder = .iso8601WithFractionalSeconds

    // "Is this you, Sam P.?" (E4, D65), and the lookup that finds nobody.
    public static let visitorLookup = Components.Schemas.KioskVisitorLookup(
        visitor: .init(
            shortName: "Sam P.",
            phoneEnding: "482",
            lastVisitAt: try! dateTranscoder.decode("2026-11-12T03:04:05.678Z"),
            lastHostName: "Alex E."
        )
    )
    public static let visitorNotFound = Components.Schemas.KioskVisitorLookup(visitor: nil)
    // When the example's date is, in milliseconds since 1970.
    public static let lastVisitAtMilliseconds: Int64 = 1_794_452_645_678

    // The sign-out screen (E5): who is signed in, and a goodbye.
    public static let signedIn = Components.Schemas.KioskSignedInList(
        visitors: [
            .init(
                visitId: 41,
                shortName: "Jordan K.",
                hostName: nil,
                buttonLabel: "Contractor",
                signedInAt: try! dateTranscoder.decode("2026-11-12T03:04:05.678Z")
            ),
            .init(
                visitId: 42,
                shortName: "Sam P.",
                hostName: "Alex E.",
                buttonLabel: "Here for a meeting",
                signedInAt: try! dateTranscoder.decode("2026-11-12T03:05:00.000Z")
            ),
        ]
    )
    public static let signOut = Components.Schemas.KioskSignOut(
        shortName: "Sam P.",
        alreadySignedOut: false
    )

    // "Yes, that's me": the details, with the last photo's bytes (D64).
    public static let returningVisitor = Components.Schemas.KioskReturningVisitor(
        visitor: .init(
            fullName: "Sam Person",
            company: nil,
            phone: "0400 000 482",
            photo: [0xFF, 0xD8, 0xFF, 0xE0],
            photoStatus: .KEPT
        )
    )
}
