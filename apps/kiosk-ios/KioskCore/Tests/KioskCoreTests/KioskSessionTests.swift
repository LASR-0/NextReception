import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import Testing
@testable import KioskCore

// The kiosk between visitors (brief 6, K7), against a stand-in network.
// Every name and value is invented.

private let server = try! ServerAddress("https://reception.example.org")
private let token = String(repeating: "t", count: 43)
private let paired = Credentials(
    server: server.url, token: token, deviceName: "Front desk", siteName: "Example North"
)

private func checkIn(_ fingerprint: String?) -> StubTransport.Answer {
    let value = fingerprint.map { "\"\($0)\"" } ?? "null"
    return .status(200, json: #"{"publishedAt":"2026-12-16T01:02:03.456Z","configFingerprint":\#(value)}"#)
}

private func config(_ fingerprint: String) -> StubTransport.Answer {
    .status(200, json: sampleConfigJSON, headers: ["ETag": "\"\(fingerprint)\""])
}

private let offline = StubTransport.Answer.failure(URLError(.notConnectedToInternet))

@MainActor
private func session(
    _ transport: StubTransport,
    store: MemoryCredentialStore = MemoryCredentialStore(paired),
    managedServer: ServerAddress? = nil
) -> KioskSession {
    KioskSession(
        store: store,
        managedServer: managedServer,
        makeConnection: { KioskConnection(server: $0, token: $1, transport: transport) },
        report: { .init(appVersion: "1.0 (14)", batteryLevel: 0.8, isCharging: true) },
        now: { Date(timeIntervalSince1970: 1_797_382_923) }
    )
}

@Test("Unpaired, it shows the pairing screen; a code pairs it and fetches the setup")
@MainActor
func pairing() async throws {
    let transport = StubTransport(
        .status(200, json: #"{"token":"\#(token)","deviceName":"Front desk","siteName":"Example North"}"#),
        checkIn("fp-1"),
        config("fp-1")
    )
    let store = MemoryCredentialStore()
    let kiosk = session(transport, store: store)
    #expect(kiosk.screen == .pairing(problem: nil))

    await kiosk.pair(code: "123456", server: server)
    #expect(kiosk.screen == .ready)
    #expect(kiosk.config?.site.displayName == "Example North")
    #expect(kiosk.siteName == "Example North")
    #expect(store.load() == paired)
    #expect(transport.sent.map(\.request.path) == ["/api/kiosk/pair", "/api/kiosk/check-in", "/api/kiosk/config"])
    #expect(transport.sent[1].header("Authorization") == "Bearer \(token)")
}

@Test("A refused or paused pairing says why, and stays on the pairing screen")
@MainActor
func pairingRefused() async {
    let transport = StubTransport(
        .status(400, json: errorJSON("bad_request", "That code didn't work.", details: [("code", "pairing_code_not_valid")])),
        .status(429, json: errorJSON("too_many_requests", "Paused."), headers: ["Retry-After": "61"]),
        offline
    )
    let store = MemoryCredentialStore()
    let kiosk = session(transport, store: store)
    await kiosk.pair(code: "000000", server: server)
    #expect(kiosk.screen == .pairing(problem: "That code didn't work."))
    await kiosk.pair(code: "000000", server: server)
    #expect(kiosk.screen == .pairing(problem: "Pairing is paused after too many wrong codes. Try again in 2 minutes."))
    await kiosk.pair(code: "000000", server: server)
    #expect(kiosk.screen == .pairing(problem: "Can't reach the server. Check the address and the iPad's network."))
    #expect(store.load() == nil)
}

@Test("A check-in fetches the setup only when its fingerprint changes (D81)")
@MainActor
func refetchOnNewFingerprint() async {
    let transport = StubTransport(checkIn("fp-1"), config("fp-1"), checkIn("fp-1"), checkIn("fp-2"), config("fp-2"))
    let kiosk = session(transport)
    #expect(kiosk.screen == .starting)
    await kiosk.checkIn()
    #expect(kiosk.screen == .ready)
    await kiosk.checkIn()
    await kiosk.checkIn()
    #expect(transport.sent.map(\.request.path) == [
        "/api/kiosk/check-in", "/api/kiosk/config", "/api/kiosk/check-in",
        "/api/kiosk/check-in", "/api/kiosk/config",
    ])
    #expect(transport.sent[4].header("If-None-Match") == "fp-1")
    #expect(kiosk.nextCheckIn == .seconds(60))
}

@Test("A new setup waits for the visitor to finish")
@MainActor
func newSetupWaitsForTheVisitor() async {
    let transport = StubTransport(checkIn("fp-1"), config("fp-1"), checkIn("fp-2"), config("fp-2"))
    let kiosk = session(transport)
    await kiosk.checkIn()
    kiosk.visitStarted()
    await kiosk.checkIn()
    #expect(transport.sent.count == 3)
    await kiosk.visitEnded()
    #expect(transport.sent.count == 4)
    #expect(transport.sent[3].request.path == "/api/kiosk/config")
    #expect(!kiosk.visitInProgress)
}

@Test("Two failed check-ins in a row show the offline screen, which retries every 15 seconds (D125)")
@MainActor
func offlineAfterTwoCheckIns() async {
    let transport = StubTransport(checkIn("fp-1"), config("fp-1"), offline, .status(503), offline, checkIn("fp-1"))
    let kiosk = session(transport)
    await kiosk.checkIn()
    await kiosk.checkIn()
    #expect(!kiosk.isOffline)
    await kiosk.checkIn()
    #expect(kiosk.isOffline)
    #expect(kiosk.nextCheckIn == .seconds(15))
    await kiosk.tryAgain()
    #expect(kiosk.isOffline)
    #expect(kiosk.lastTriedAt == Date(timeIntervalSince1970: 1_797_382_923))
    await kiosk.checkIn()
    #expect(!kiosk.isOffline)
    #expect(kiosk.screen == .ready)
    #expect(kiosk.nextCheckIn == .seconds(60))
}

@Test("Unpaired in the dashboard, it forgets its token and goes back to pairing (D70)")
@MainActor
func unpairedByTheServer() async {
    let store = MemoryCredentialStore(paired)
    let transport = StubTransport(.status(401, json: errorJSON("unauthenticated", "Not paired.")))
    let kiosk = session(transport, store: store)
    await kiosk.checkIn()
    #expect(kiosk.screen == .pairing(problem: nil))
    #expect(store.load() == nil)
    #expect(kiosk.config == nil)
}

@Test("A 429 waits as long as Retry-After says")
@MainActor
func busyWaits() async {
    let transport = StubTransport(.status(429, json: errorJSON("too_many_requests", "Slow down."), headers: ["Retry-After": "90"]))
    let kiosk = session(transport)
    await kiosk.checkIn()
    #expect(kiosk.nextCheckIn == .seconds(90))
    #expect(!kiosk.isOffline)
}

@Test("A site never published says so, in the server's words")
@MainActor
func notPublished() async {
    let message = "This site's kiosk setup hasn't been published yet. Ask an admin to publish it."
    let transport = StubTransport(checkIn(nil), .status(404, json: errorJSON("not_found", message)))
    let kiosk = session(transport)
    await kiosk.checkIn()
    #expect(kiosk.screen == .notPublished(message))
}

@Test("A sign-in that can't be sent shows offline at once, and sending it again uses the same key (D76, D125)")
@MainActor
func signInRetry() async throws {
    let transport = StubTransport(
        checkIn("fp-1"), config("fp-1"),
        offline,
        .status(201, json: #"{"visitId":42,"hostName":"Alex Example","toldCount":1,"toldFirstName":"Alex"}"#)
    )
    let kiosk = session(transport)
    await kiosk.checkIn()
    let button = try #require(AskingButton(.NOTIFY(.init(
        _type: .NOTIFY, id: 3, label: "Contractor", description: "Here for work", iconPreset: nil,
        thanksHeader: "Thanks", thanksBody: "", returningVisitors: false, fields: []
    ))))
    let visit = Visit(button: button)

    await #expect(throws: KioskFailure.unreachable) { try await kiosk.signIn(visit) }
    #expect(kiosk.isOffline)
    let signedIn = try await kiosk.signIn(visit)
    #expect(signedIn.visitId == 42)
    #expect(!kiosk.isOffline)
    #expect(WhoWasTold(signedIn) == .one(firstName: "Alex"))
    let keys = transport.sent.suffix(2).compactMap(\.body).map { $0.contains(visit.signInKey) }
    #expect(keys == [true, true])
}

@Test("A server set by device management replaces one kept from before (D119)")
@MainActor
func managedServerWins() throws {
    let store = MemoryCredentialStore(paired)
    let other = try ServerAddress("https://other.example.org")
    let kiosk = session(StubTransport(), store: store, managedServer: other)
    #expect(kiosk.screen == .pairing(problem: nil))
    #expect(store.load() == nil)
    #expect(session(StubTransport(), store: MemoryCredentialStore(paired), managedServer: server).screen == .starting)
}
