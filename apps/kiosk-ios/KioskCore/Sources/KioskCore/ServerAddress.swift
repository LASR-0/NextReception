import Foundation

/// The server's address, as the iPad is given it: by its device management
/// (D119), or typed on the pairing screen.
public struct ServerAddress: Equatable, Sendable {
    public let url: URL

    /// Why an address can't be used, in words for the pairing screen.
    public enum Problem: Error, Equatable, Sendable {
        case notAnAddress
        case notHTTPS

        public var sentence: String {
            switch self {
            case .notAnAddress:
                return "That isn't a web address. It looks like https://reception.example.org"
            case .notHTTPS:
                return "The address needs to start with https://"
            }
        }
    }

    /// An address from text: https only, with a host and nothing after it
    /// but a slash. Plain http is allowed only when `allowingLocalHTTP`
    /// (development builds) and only to this network: localhost, a .local
    /// name or a private IPv4 address.
    public init(_ text: String, allowingLocalHTTP: Bool = false) throws(Problem) {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let components = URLComponents(string: trimmed),
              let scheme = components.scheme?.lowercased(),
              let host = components.host, !host.isEmpty,
              components.path.isEmpty || components.path == "/",
              components.query == nil, components.fragment == nil,
              components.user == nil, components.password == nil
        else { throw .notAnAddress }
        switch scheme {
        case "https":
            break
        case "http" where allowingLocalHTTP && Self.isLocal(host):
            break
        case "http":
            throw .notHTTPS
        default:
            throw .notAnAddress
        }
        var origin = URLComponents()
        origin.scheme = scheme
        origin.host = host.lowercased()
        origin.port = components.port
        guard let url = origin.url else { throw .notAnAddress }
        self.url = url
    }

    /// Whether a host is on this network.
    static func isLocal(_ host: String) -> Bool {
        let host = host.lowercased()
        if host == "localhost" || host.hasSuffix(".local") { return true }
        let parts = host.split(separator: ".", omittingEmptySubsequences: false).map { Int($0) }
        guard parts.count == 4, parts.allSatisfy({ $0.map { (0...255).contains($0) } ?? false }) else {
            return false
        }
        let octets = parts.compactMap { $0 }
        switch (octets[0], octets[1]) {
        case (10, _), (127, _), (192, 168): return true
        case (172, 16...31): return true
        default: return false
        }
    }
}
