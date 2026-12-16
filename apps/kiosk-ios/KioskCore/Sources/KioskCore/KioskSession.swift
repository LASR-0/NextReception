import Foundation
import Observation

// The kiosk's life between visitors (brief 6, K7): paired or not, the
// site's setup and whether it's current, and whether the server can be
// reached. The screens read it; `run()` keeps it current. Every decision
// is made by the methods here, which the tests call directly, so the loop
// that waits between check-ins has nothing to get wrong.

/// What pairing keeps (in the Keychain on the iPad, this device only): the
/// server, the token, and what it was paired as.
public struct Credentials: Codable, Equatable, Sendable {
    public let server: URL
    public let token: String
    public let deviceName: String
    public let siteName: String

    public init(server: URL, token: String, deviceName: String, siteName: String) {
        self.server = server
        self.token = token
        self.deviceName = deviceName
        self.siteName = siteName
    }
}

/// Where the credentials are kept: the Keychain, this device only, on the
/// iPad (the app's own); memory in tests.
public protocol CredentialStore: Sendable {
    func load() -> Credentials?
    func save(_ credentials: Credentials)
    func clear()
}

/// Credentials kept in memory only.
public final class MemoryCredentialStore: CredentialStore, @unchecked Sendable {
    private let lock = NSLock()
    private var credentials: Credentials?

    public init(_ credentials: Credentials? = nil) {
        self.credentials = credentials
    }

    public func load() -> Credentials? { lock.withLock { credentials } }
    public func save(_ credentials: Credentials) { lock.withLock { self.credentials = credentials } }
    public func clear() { lock.withLock { credentials = nil } }
}

@MainActor
@Observable
public final class KioskSession {
    /// How often the iPad checks in while all is well (D77).
    public static let checkInInterval: Duration = .seconds(60)
    /// How often it tries again while offline (D125).
    public static let offlineRetryInterval: Duration = .seconds(15)
    /// Failed check-ins in a row before the offline screen (D125).
    public static let failuresBeforeOffline = 2

    /// What the screens show.
    public enum Screen: Equatable, Sendable {
        /// Not paired: the pairing screen, with the reason for the last
        /// attempt failing, if one did.
        case pairing(problem: String?)
        /// Paired, waiting for the site's setup.
        case starting
        /// The site has never been published: the server's words.
        case notPublished(String)
        /// The site's setup, ready for visitors.
        case ready
    }

    public private(set) var screen: Screen
    /// The site's setup, once fetched.
    public private(set) var config: Components.Schemas.KioskConfig?
    /// Whether the offline screen shows (D125), and when it last tried.
    public private(set) var isOffline = false
    public private(set) var lastTriedAt: Date?
    /// The server's address when device management sets it (D119): the
    /// pairing screen doesn't ask for it then.
    public let managedServer: ServerAddress?
    /// Whether a visitor is part way through: a new setup waits until
    /// they're done (D81).
    public private(set) var visitInProgress = false

    private let store: any CredentialStore
    private let makeConnection: @Sendable (ServerAddress, String?) -> KioskConnection
    private let report: @MainActor () -> Components.Schemas.KioskCheckInRequest
    private let now: @MainActor () -> Date
    private var credentials: Credentials?
    private var fingerprint: String?
    /// A setup newer than the one shown, waiting for the visitor to finish.
    private var waitingFingerprint: String?
    private var failedCheckIns = 0
    private var retryAfter: Duration?

    public init(
        store: any CredentialStore,
        managedServer: ServerAddress? = nil,
        makeConnection: @escaping @Sendable (ServerAddress, String?) -> KioskConnection,
        report: @escaping @MainActor () -> Components.Schemas.KioskCheckInRequest,
        now: @escaping @MainActor () -> Date = Date.init
    ) {
        self.store = store
        self.managedServer = managedServer
        self.makeConnection = makeConnection
        self.report = report
        self.now = now
        var kept = store.load()
        // A server set by device management wins over one kept from pairing:
        // a kept token for another server is for nothing (D119).
        if let stored = kept, let managedServer, stored.server != managedServer.url {
            store.clear()
            kept = nil
        }
        credentials = kept
        screen = kept == nil ? .pairing(problem: nil) : .starting
    }

    /// The site's name, as paired.
    public var siteName: String? { credentials?.siteName }

    private var connection: KioskConnection? {
        guard let credentials, let server = try? ServerAddress(credentials.server.absoluteString, allowingLocalHTTP: true)
        else { return nil }
        return makeConnection(server, credentials.token)
    }

    // MARK: Pairing

    /// Pairs with a code from the dashboard's Devices page, then fetches the
    /// site's setup.
    public func pair(code: String, server: ServerAddress) async {
        let address = managedServer ?? server
        do {
            let pairing = try await makeConnection(address, nil).pair(code: code)
            let kept = Credentials(
                server: address.url, token: pairing.token,
                deviceName: pairing.deviceName, siteName: pairing.siteName
            )
            store.save(kept)
            credentials = kept
            fingerprint = nil
            config = nil
            screen = .starting
            await checkIn()
        } catch {
            screen = .pairing(problem: Self.pairingProblem(error))
        }
    }

    static func pairingProblem(_ failure: KioskFailure) -> String {
        switch failure {
        case let .refused(message, _) where !message.isEmpty:
            return message
        case let .busy(seconds):
            let minutes = max(1, (seconds + 59) / 60)
            return "Pairing is paused after too many wrong codes. Try again in \(minutes) \(minutes == 1 ? "minute" : "minutes")."
        case .unreachable:
            return "Can't reach the server. Check the address and the iPad's network."
        default:
            return "That didn't work. Try again, or ask an admin for a new code."
        }
    }

    /// Forgets the token and goes back to pairing: the iPad was unpaired
    /// in the dashboard (D70).
    public func unpair() {
        store.clear()
        credentials = nil
        config = nil
        fingerprint = nil
        waitingFingerprint = nil
        isOffline = false
        failedCheckIns = 0
        visitInProgress = false
        screen = .pairing(problem: nil)
    }

    // MARK: Staying current

    /// How long to wait before the next check-in.
    public var nextCheckIn: Duration {
        if let retryAfter { return retryAfter }
        return isOffline ? Self.offlineRetryInterval : Self.checkInInterval
    }

    /// Checks in, and fetches the site's setup when it has changed (D81),
    /// unless a visitor is part way through.
    public func checkIn() async {
        guard let connection else { return }
        lastTriedAt = now()
        retryAfter = nil
        do {
            let answer = try await connection.checkIn(report())
            reached()
            guard let latest = answer.configFingerprint else {
                // Never published: the setup route says so in its words.
                await fetchConfig()
                return
            }
            if latest != fingerprint || config == nil {
                if visitInProgress {
                    waitingFingerprint = latest
                } else {
                    await fetchConfig()
                }
            }
        } catch {
            failed(error, checkingIn: true)
        }
    }

    /// Fetches the site's setup if it has changed since the one shown.
    func fetchConfig() async {
        guard let connection else { return }
        do {
            switch try await connection.config(ifChangedFrom: config == nil ? nil : fingerprint) {
            case let .changed(newConfig, newFingerprint):
                config = newConfig
                fingerprint = newFingerprint
            case .unchanged:
                break
            }
            waitingFingerprint = nil
            reached()
            screen = config == nil ? .starting : .ready
        } catch .notFound(let message) {
            reached()
            config = nil
            fingerprint = nil
            screen = .notPublished(message)
        } catch {
            failed(error, checkingIn: true)
        }
    }

    private func reached() {
        failedCheckIns = 0
        isOffline = false
    }

    /// What a failure means for the kiosk. A visitor's request that can't
    /// reach the server shows the offline screen at once; check-ins only
    /// after two in a row (D125).
    private func failed(_ failure: KioskFailure, checkingIn: Bool) {
        switch failure {
        case .notPaired:
            unpair()
        case let .busy(seconds):
            retryAfter = .seconds(max(1, seconds))
        case .unreachable, .serverError:
            if checkingIn {
                failedCheckIns += 1
                if failedCheckIns >= Self.failuresBeforeOffline { isOffline = true }
            } else {
                isOffline = true
            }
        case .refused, .notFound, .conflict, .unexpected:
            break
        }
    }

    // MARK: Visitors

    /// A visitor has started: a new setup waits until they're done.
    public func visitStarted() {
        visitInProgress = true
    }

    /// The visitor is done, or the idle timeout cleared them: show a setup
    /// that came in meanwhile.
    public func visitEnded() async {
        visitInProgress = false
        if waitingFingerprint != nil {
            await fetchConfig()
        }
    }

    /// Runs a visitor's request: a 401 goes back to pairing, and no answer
    /// shows the offline screen at once (D125). The failure is passed on so
    /// the screen can keep the visitor's answers and say what happened.
    public func request<Value: Sendable>(
        _ call: @Sendable (KioskConnection) async throws(KioskFailure) -> Value
    ) async throws(KioskFailure) -> Value {
        guard let connection else { throw .notPaired }
        do {
            let value = try await call(connection)
            reached()
            return value
        } catch {
            lastTriedAt = now()
            failed(error, checkingIn: false)
            throw error
        }
    }

    /// Sends a visit's sign-in, with its own key, so sending it again after
    /// a failure makes no second visit (D76).
    public func signIn(_ visit: Visit) async throws(KioskFailure) -> Components.Schemas.KioskSignIn {
        let request = visit.signInRequest
        return try await self.request { connection async throws(KioskFailure) in
            try await connection.signIn(request)
        }
    }

    /// Try again, from the offline screen.
    public func tryAgain() async {
        await checkIn()
    }

    /// Checks in now and then for as long as the task runs: every minute,
    /// every 15 seconds while offline, or after a 429's Retry-After.
    public func run(clock: any Clock<Duration> = ContinuousClock()) async {
        while !Task.isCancelled {
            if credentials != nil { await checkIn() }
            do {
                try await clock.sleep(for: nextCheckIn, tolerance: nil)
            } catch {
                return
            }
        }
    }
}
