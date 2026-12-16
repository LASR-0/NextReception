import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import OpenAPIRuntime
import OpenAPIURLSession

/// The kiosk's way to the server (brief 6, K4): the client generated from
/// the contract (D124), with the server's address, the iPad's token and
/// the configuration version this app reads on every request that needs
/// it (D57), and every failure as a ``KioskFailure``. Nothing here keeps
/// or logs what a visitor typed.
public struct KioskConnection: Sendable {
    /// The configuration version this app reads (D57): the server leaves out
    /// anything newer.
    public static let configVersion = 1

    private let client: Client

    /// A connection through any transport: URLSession on the iPad, a stand-in
    /// in tests.
    public init(server: ServerAddress, token: String?, transport: any ClientTransport) {
        client = Client(
            serverURL: server.url,
            // The API writes dates in UTC with milliseconds, which the default
            // transcoder refuses (brief 3, lead 4). Requests are compact JSON,
            // as a photo is most of a sign-in.
            configuration: .init(
                dateTranscoder: .iso8601WithFractionalSeconds,
                jsonEncodingOptions: [.sortedKeys]
            ),
            transport: transport,
            middlewares: [FailureMiddleware(), TokenMiddleware(token: token)]
        )
    }

    /// A connection through URLSession, giving up on a request after
    /// `timeout` seconds without an answer.
    public init(server: ServerAddress, token: String?, timeout: TimeInterval = 15) {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = timeout
        configuration.urlCache = nil
        let session = URLSession(configuration: configuration)
        self.init(
            server: server,
            token: token,
            transport: URLSessionTransport(configuration: .init(session: session))
        )
    }

    private var version: String { String(Self.configVersion) }

    private func run<Value>(_ call: () async throws -> Value) async throws(KioskFailure) -> Value {
        do {
            return try await call()
        } catch {
            throw KioskFailure(error)
        }
    }

    /// Exchanges a pairing code from the dashboard for this iPad's token.
    public func pair(code: String) async throws(KioskFailure) -> Components.Schemas.KioskPairing {
        try await run {
            try await client.pairKiosk(.init(body: .json(.init(code: code)))).ok.body.json
        }
    }

    /// The check-in about once a minute: when the site's setup was published
    /// and its fingerprint (D81).
    public func checkIn(
        _ report: Components.Schemas.KioskCheckInRequest
    ) async throws(KioskFailure) -> Components.Schemas.KioskCheckIn {
        try await run {
            try await client.checkIn(.init(
                headers: .init(Kiosk_hyphen_Config_hyphen_Version: version),
                body: .json(report)
            )).ok.body.json
        }
    }

    /// What fetching the site's setup gave.
    public enum ConfigFetch: Sendable {
        /// The setup, and its fingerprint to send next time.
        case changed(Components.Schemas.KioskConfig, fingerprint: String)
        /// The same as the fingerprint sent.
        case unchanged
    }

    /// The site's published setup, or that it's unchanged since `fingerprint`.
    public func config(ifChangedFrom fingerprint: String?) async throws(KioskFailure) -> ConfigFetch {
        try await run {
            let output = try await client.getKioskConfig(.init(headers: .init(
                Kiosk_hyphen_Config_hyphen_Version: version,
                // Bare: the client percent-encodes header values, quotes
                // included, and the server takes a bare fingerprint.
                If_hyphen_None_hyphen_Match: fingerprint
            )))
            switch output {
            case let .ok(ok):
                return .changed(try ok.body.json, fingerprint: Self.unquoted(ok.headers.ETag))
            case .notModified:
                return .unchanged
            default:
                throw KioskFailure.unexpected(status: 0)
            }
        }
    }

    /// An ETag's value without its quotes or weak marker.
    static func unquoted(_ etag: String) -> String {
        var value = Substring(etag)
        if value.hasPrefix("W/") { value = value.dropFirst(2) }
        if value.count >= 2, value.hasPrefix("\""), value.hasSuffix("\"") {
            value = value.dropFirst().dropLast()
        }
        return String(value)
    }

    /// Signs a visitor in, or records a delivery. Sending the same key again
    /// gives the first answer and makes no second visit (D76).
    public func signIn(
        _ request: Components.Schemas.KioskSignInRequest
    ) async throws(KioskFailure) -> Components.Schemas.KioskSignIn {
        try await run {
            try await client.signIn(.init(
                headers: .init(Kiosk_hyphen_Config_hyphen_Version: version),
                body: .json(request)
            )).created.body.json
        }
    }

    /// Everyone signed in at the site, for the sign-out list.
    public func signedIn() async throws(KioskFailure) -> Components.Schemas.KioskSignedInList {
        try await run {
            try await client.listSignedIn(.init()).ok.body.json
        }
    }

    /// Signs a visitor out.
    public func signOut(visitId: Int) async throws(KioskFailure) -> Components.Schemas.KioskSignOut {
        try await run {
            try await client.signOut(.init(body: .json(.init(visitId: visitId)))).ok.body.json
        }
    }

    /// A returning visitor by email, shortened until they confirm (D65).
    public func lookUpVisitor(
        buttonId: Int,
        email: String
    ) async throws(KioskFailure) -> Components.Schemas.KioskVisitorLookup {
        try await run {
            try await client.lookUpVisitor(.init(
                headers: .init(Kiosk_hyphen_Config_hyphen_Version: version),
                body: .json(.init(buttonId: buttonId, email: email))
            )).ok.body.json
        }
    }

    /// A returning visitor's details, once they've said it's them.
    public func confirmVisitor(
        buttonId: Int,
        email: String
    ) async throws(KioskFailure) -> Components.Schemas.KioskReturningVisitor {
        try await run {
            try await client.confirmVisitor(.init(
                headers: .init(Kiosk_hyphen_Config_hyphen_Version: version),
                body: .json(.init(buttonId: buttonId, email: email))
            )).ok.body.json
        }
    }

    /// "Who are you here to see?" (D78).
    public func searchHosts(
        buttonId: Int,
        query: String
    ) async throws(KioskFailure) -> Components.Schemas.KioskHostSearch {
        try await run {
            try await client.searchHosts(.init(
                headers: .init(Kiosk_hyphen_Config_hyphen_Version: version),
                body: .json(.init(buttonId: buttonId, query: query))
            )).ok.body.json
        }
    }

    /// An image's bytes and type.
    public struct Image: Equatable, Sendable {
        public enum Kind: Sendable { case png, jpeg, webp, svg }
        public let kind: Kind
        public let data: Data
    }

    /// The most of an image that's read: the server's own upload limit.
    static let imageLimit = 8 * 1024 * 1024

    /// An image the setup names by address: the organisation's logo
    /// (`/api/kiosk/logo…`) or an uploaded one (`/api/kiosk/images/{id}`).
    public func image(at address: String) async throws(KioskFailure) -> Image {
        guard let reference = ImageReference(address) else {
            throw KioskFailure.unexpected(status: 0)
        }
        return try await run {
            switch reference {
            case .logo:
                switch try await client.getKioskLogo(.init()).ok.body {
                case let .png(body): return Image(kind: .png, data: try await Self.bytes(body))
                case let .jpeg(body): return Image(kind: .jpeg, data: try await Self.bytes(body))
                case let .image_webp(body): return Image(kind: .webp, data: try await Self.bytes(body))
                case let .image_svg_plus_xml(body): return Image(kind: .svg, data: try await Self.bytes(body))
                }
            case let .uploaded(id):
                switch try await client.getKioskImage(.init(path: .init(id: id))).ok.body {
                case let .png(body): return Image(kind: .png, data: try await Self.bytes(body))
                case let .jpeg(body): return Image(kind: .jpeg, data: try await Self.bytes(body))
                }
            }
        }
    }

    private static func bytes(_ body: HTTPBody) async throws -> Data {
        try await Data(collecting: body, upTo: imageLimit)
    }
}

/// Which image an address in the setup names.
enum ImageReference: Equatable {
    case logo
    case uploaded(id: Int)

    init?(_ address: String) {
        let path = address.split(separator: "?", maxSplits: 1).first.map(String.init) ?? ""
        if path == "/api/kiosk/logo" {
            self = .logo
            return
        }
        let prefix = "/api/kiosk/images/"
        guard path.hasPrefix(prefix),
              let id = Int(path.dropFirst(prefix.count)),
              id > 0
        else { return nil }
        self = .uploaded(id: id)
    }
}
