import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import Testing
@testable import KioskCore

// The kiosk's way to the server (brief 6, K4), against a stand-in network.
// Every name and value is invented.

private let server = try! ServerAddress("https://reception.example.org")

private func connection(_ transport: StubTransport, token: String? = "token-1") -> KioskConnection {
    KioskConnection(server: server, token: token, transport: transport)
}

private let report = Components.Schemas.KioskCheckInRequest(
    appVersion: "1.0 (14)",
    batteryLevel: 0.5,
    isCharging: true
)

@Test("A check-in sends the token, the configuration version and the report")
func checkInSends() async throws {
    let transport = StubTransport(.status(
        200,
        json: #"{"publishedAt":"2026-12-16T01:02:03.456Z","configFingerprint":"abc"}"#
    ))
    let answer = try await connection(transport).checkIn(report)

    #expect(answer.configFingerprint == "abc")
    // Dates with milliseconds, as the API writes them, to the millisecond.
    let published = try #require(answer.publishedAt)
    #expect(abs(published.timeIntervalSince1970 - 1_797_382_923.456) < 0.0005)

    let sent = try #require(transport.sent.first)
    #expect(sent.request.method == .post)
    #expect(sent.request.path == "/api/kiosk/check-in")
    #expect(sent.header("Authorization") == "Bearer token-1")
    #expect(sent.header("Kiosk-Config-Version") == "1")
    #expect(sent.body?.contains(#""appVersion":"1.0 (14)""#) == true)
}

@Test("Pairing sends no token")
func pairingSendsNoToken() async throws {
    let transport = StubTransport(.status(
        200,
        json: #"{"token":"t","deviceId":3,"name":"Front desk","siteId":1,"siteName":"Example North"}"#
    ))
    _ = try? await connection(transport, token: nil).pair(code: "123456")
    let sent = try #require(transport.sent.first)
    #expect(sent.header("Authorization") == nil)
    #expect(sent.body?.contains(#""code":"123456""#) == true)
}

@Test("A 401 means the iPad isn't paired any more (D70)")
func notPaired() async {
    let transport = StubTransport(.status(401, json: errorJSON("unauthenticated", "This iPad isn't paired.")))
    await #expect(throws: KioskFailure.notPaired) {
        try await connection(transport).checkIn(report)
    }
}

@Test("A 400 gives the server's message and each problem's place and rule")
func refused() async {
    let transport = StubTransport(.status(400, json: errorJSON(
        "bad_request",
        "\"Your name\" needs an answer.",
        details: [("answers", "answer_required"), ("answers[1].host", "host_not_found")]
    )))
    await #expect(throws: KioskFailure.refused(
        message: "\"Your name\" needs an answer.",
        problems: [.init(path: "answers", rule: "answer_required"), .init(path: "answers[1].host", rule: "host_not_found")]
    )) {
        try await connection(transport).signedIn()
    }
}

@Test("A 429 says how long to wait, from Retry-After")
func busy() async {
    let transport = StubTransport(
        .status(429, json: errorJSON("too_many_requests", "Slow down."), headers: ["Retry-After": "12"]),
        .status(429, json: errorJSON("too_many_requests", "Slow down."))
    )
    let kiosk = connection(transport)
    await #expect(throws: KioskFailure.busy(retryAfterSeconds: 12)) { try await kiosk.signedIn() }
    await #expect(throws: KioskFailure.busy(retryAfterSeconds: 60)) { try await kiosk.signedIn() }
}

@Test("Other errors: not found, conflict, the server's own, and one the contract doesn't name")
func otherErrors() async {
    let transport = StubTransport(
        .status(404, json: errorJSON("not_found", "This site's kiosk setup hasn't been published yet.")),
        .status(409, json: errorJSON("conflict", "A delivery isn't signed in.")),
        .status(500, json: errorJSON("internal_error", "Something went wrong.")),
        .status(502),
        .status(418)
    )
    let kiosk = connection(transport)
    await #expect(throws: KioskFailure.notFound(message: "This site's kiosk setup hasn't been published yet.")) {
        try await kiosk.config(ifChangedFrom: nil)
    }
    await #expect(throws: KioskFailure.conflict(message: "A delivery isn't signed in.")) {
        try await kiosk.signOut(visitId: 4)
    }
    await #expect(throws: KioskFailure.serverError) { try await kiosk.signedIn() }
    await #expect(throws: KioskFailure.serverError) { try await kiosk.signedIn() }
    await #expect(throws: KioskFailure.unexpected(status: 418)) { try await kiosk.signedIn() }
}

@Test("No answer at all is unreachable")
func unreachable() async {
    let transport = StubTransport(
        .failure(URLError(.notConnectedToInternet)),
        .failure(URLError(.timedOut)),
        .failure(URLError(.serverCertificateUntrusted))
    )
    let kiosk = connection(transport)
    for _ in 0..<3 {
        await #expect(throws: KioskFailure.unreachable) { try await kiosk.signedIn() }
    }
}

@Test("An answer that doesn't match the contract is unexpected, not a crash")
func unreadable() async {
    let transport = StubTransport(.status(200, json: #"{"visitors":"not a list"}"#))
    await #expect(throws: KioskFailure.unexpected(status: 200)) {
        try await connection(transport).signedIn()
    }
}

/// A site's setup as the API sends it, with a field from a newer API.
private let configJSON = #"""
{
  "version": 1,
  "site": {
    "displayName": "Example North",
    "timezone": "Australia/Brisbane",
    "layout": "LOGO_TEXT",
    "logoUrl": "/api/kiosk/logo?v=abc",
    "welcomeText": "Welcome",
    "buttonScreenText": "What brings you in?",
    "startButtonLabel": "Sign in",
    "themeMode": "DARK",
    "collectionNotice": "We keep your name to know who is on site.",
    "showSignOutButton": true,
    "wakeEnabled": true,
    "idleTimeoutSeconds": 30,
    "receptionPhone": null,
    "somethingNewer": "ignored"
  },
  "buttons": [],
  "departments": [{ "id": 1, "name": "Workshop" }],
  "theme": {
    "light": { "fgColor-accent": "#7a3e9d" },
    "dark": {}
  }
}
"""#

@Test("The setup comes with its fingerprint, and the next fetch sends it back")
func configFetch() async throws {
    let transport = StubTransport(
        .status(200, json: configJSON, headers: ["ETag": "\"fp-1\""]),
        .status(304)
    )
    let kiosk = connection(transport)

    guard case let .changed(config, fingerprint) = try await kiosk.config(ifChangedFrom: nil) else {
        Issue.record("expected the setup")
        return
    }
    #expect(fingerprint == "fp-1")
    #expect(config.site.displayName == "Example North")
    #expect(config.site.themeMode == .DARK)
    #expect(config.theme.light.fgColor_hyphen_accent == "#7a3e9d")
    #expect(config.theme.dark.fgColor_hyphen_accent == nil)
    #expect(transport.sent[0].header("If-None-Match") == nil)

    guard case .unchanged = try await kiosk.config(ifChangedFrom: fingerprint) else {
        Issue.record("expected unchanged")
        return
    }
    #expect(transport.sent[1].header("If-None-Match") == "fp-1")
    #expect(transport.sent[1].header("Kiosk-Config-Version") == "1")
}

@Test("An ETag's quotes and weak marker are dropped")
func etags() {
    #expect(KioskConnection.unquoted("\"abc\"") == "abc")
    #expect(KioskConnection.unquoted("W/\"abc\"") == "abc")
    #expect(KioskConnection.unquoted("abc") == "abc")
}

@Test("A sign-in sends its key and answers, and gives who was told (D76, D94)")
func signIn() async throws {
    let transport = StubTransport(.status(
        201,
        json: #"{"visitId":42,"hostName":"Alex Example","toldCount":1,"toldFirstName":"Alex"}"#
    ))
    let answer = try await connection(transport).signIn(.init(
        signInKey: "E621E1F8-C36C-495A-93FC-0C247A3E6E5F",
        buttonId: 1,
        answers: [.FULL_NAME(.init(_type: .FULL_NAME, fieldId: 1, value: "Sam Visitor"))]
    ))
    #expect(answer.visitId == 42)
    #expect(answer.toldFirstName == "Alex")
    let sent = try #require(transport.sent.first)
    #expect(sent.header("Kiosk-Config-Version") == "1")
    #expect(sent.body?.contains("E621E1F8-C36C-495A-93FC-0C247A3E6E5F") == true)
}

@Test("Images by the addresses the setup gives")
func images() async throws {
    let png = Data([0x89, 0x50, 0x4E, 0x47])
    let transport = StubTransport(
        .bytes(png, contentType: "image/png"),
        .bytes(Data([0xFF, 0xD8]), contentType: "image/jpeg")
    )
    let kiosk = connection(transport)
    #expect(try await kiosk.image(at: "/api/kiosk/logo?v=abc") == .init(kind: .png, data: png))
    #expect(try await kiosk.image(at: "/api/kiosk/images/40").kind == .jpeg)
    #expect(transport.sent.map(\.request.path) == ["/api/kiosk/logo", "/api/kiosk/images/40"])
    await #expect(throws: KioskFailure.unexpected(status: 0)) {
        try await kiosk.image(at: "https://elsewhere.example.com/logo.png")
    }
    #expect(ImageReference("/api/kiosk/images/0") == nil)
    #expect(ImageReference("/api/kiosk/images/abc") == nil)
}
